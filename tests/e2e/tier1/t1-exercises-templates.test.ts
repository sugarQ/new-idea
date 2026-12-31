import { beforeAll, describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import {
  EXERCISE_CATEGORIES,
  EXERCISE_EQUIPMENTS,
  ExerciseRecordSchema,
  ExerciseSeedListSchema,
  SyncMutationsResponseSchema,
  TemplateRecordSchema,
  type ExerciseDefinition,
  type ExerciseRecord,
  type TemplateRecord,
} from '@forgestride/shared-types';
import { apiRequest, assertRequestId, assertSchema, expectErrorEnvelope } from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import { EXPECTED_MUSCLE_IDS, uniqueClientId } from '../helpers/test-data';

const exercises = seedData as ExerciseDefinition[];

function parseExerciseListResponse(data: unknown, context: string): ExerciseRecord[] {
  const rawItems = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)
      ? (data as { items: unknown[] }).items
      : null;
  if (rawItems === null) {
    throw new Error(`${context}: expected ExerciseRecord[] or { items: ExerciseRecord[] }`);
  }
  return rawItems.map((item, idx) =>
    assertSchema(ExerciseRecordSchema, item, `${context}[${idx}]`)
  );
}

function parseTemplateListResponse(data: unknown, context: string): TemplateRecord[] {
  const rawItems = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)
      ? (data as { items: unknown[] }).items
      : null;
  if (rawItems === null) {
    throw new Error(`${context}: expected TemplateRecord[] or { items: TemplateRecord[] }`);
  }
  return rawItems.map((item, idx) =>
    assertSchema(TemplateRecordSchema, item, `${context}[${idx}]`)
  );
}

describe('Tier 1 — Exercises Library & Workout Templates (F-11..F-16)', () => {
  it('[F-11] exercises.seed.json validates strictly via ExerciseSeedListSchema', () => {
    const parsed = ExerciseSeedListSchema.safeParse(seedData);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
  });

  it('[F-11] Seed library is expanded to ~150 bilingual exercises covering 5 categories, 8 equipments, 18 primary muscles, and HYROX', () => {
    expect(exercises.length).toBeGreaterThanOrEqual(140);
    expect(exercises.length).toBeLessThanOrEqual(180);

    const categories = new Set(exercises.map((e) => e.category));
    for (const cat of EXERCISE_CATEGORIES) {
      expect(categories.has(cat), `Missing category "${cat}" in seed`).toBe(true);
    }

    const equipments = new Set(exercises.map((e) => e.equipment));
    for (const eq of EXERCISE_EQUIPMENTS) {
      expect(equipments.has(eq), `Missing equipment "${eq}" in seed`).toBe(true);
    }

    const primaryMuscles = new Set(
      exercises.flatMap((e) => e.primaryMuscles.map((m) => m.muscleId))
    );
    for (const muscle of EXPECTED_MUSCLE_IDS) {
      expect(primaryMuscles.has(muscle), `Missing primary muscle "${muscle}" in seed`).toBe(true);
    }

    const ids = new Set(exercises.map((e) => e.id));
    expect(ids.has('farmers_carry')).toBe(true);
    expect(ids.has('sled_push')).toBe(true);
    expect(ids.has('wall_ball')).toBe(true);
  });

  it('[F-11] Known W1 seed defects are fixed: "gldd" -> "glsd" on barbell_back_squat and leg_press.radarAxis === "lower_strength"', () => {
    const squat = exercises.find((e) => e.id === 'barbell_back_squat');
    expect(squat).toBeDefined();
    expect(squat?.aliases).not.toContain('gldd');
    expect(squat?.aliases).toContain('glsd');

    const legPress = exercises.find((e) => e.id === 'leg_press');
    expect(legPress).toBeDefined();
    expect(legPress?.radarAxis).toBe('lower_strength');
    expect(legPress?.radarBenchmarkRatio).toBe(0.55);
  });

  describe('Read-only exercise search & filter queries (F-12, F-13)', () => {
    let readOnlyToken = '';

    beforeAll(async () => {
      const { session } = await loginWithSmsMock(makeUniqueCnPhone(12000));
      readOnlyToken = session.accessToken;
    });

    it.each([
      { query: '杠铃深蹲', expectedId: 'barbell_back_squat' },
      { query: 'squat', expectedId: 'barbell_back_squat' },
      { query: '颈后深蹲', expectedId: 'barbell_back_squat' },
      { query: 'sd', expectedId: 'barbell_back_squat' },
      { query: 'glsd', expectedId: 'barbell_back_squat' },
    ])('[F-12] GET /v1/exercises?q=$query matches $expectedId and supports ETag / 304', async ({ query, expectedId }) => {
      const res = await apiRequest('GET', '/v1/exercises', {
        token: readOnlyToken,
        query: { q: query },
      });
      expect(res.status).toBe(200);
      assertRequestId(res, `GET /v1/exercises?q=${query}`);
      const items = parseExerciseListResponse(res.data, `GET /v1/exercises?q=${query}`);
      const matched = items.find((ex) => ex.slug === expectedId);
      expect(matched, `Expected slug "${expectedId}" in search results for "${query}"`).toBeDefined();

      const qLower = query.toLowerCase();
      for (const ex of items) {
        const hay = [ex.nameZh, ex.nameEn, ex.slug ?? '', ...ex.aliases].map((s) => s.toLowerCase());
        expect(
          hay.some((s) => s.includes(qLower)),
          `Result "${ex.slug ?? ex.id}" (${ex.nameZh}/${ex.nameEn}) does not match query "${query}"`
        ).toBe(true);
      }

      const etag = res.headers.get('etag');
      expect(etag).toBeTruthy();

      const cached = await apiRequest('GET', '/v1/exercises', {
        token: readOnlyToken,
        query: { q: query },
        headers: { 'If-None-Match': etag! },
      });
      expect(cached.status).toBe(304);
    });

    it.each([
      { filter: { muscle: 'quads' }, label: 'muscle=quads', expectedSlug: 'barbell_back_squat' },
      { filter: { muscle: 'lats' }, label: 'muscle=lats', expectedSlug: 'pull_up' },
      { filter: { muscle: 'calves' }, label: 'muscle=calves' },
      { filter: { equipment: 'barbell' }, label: 'equipment=barbell', expectedSlug: 'barbell_bench_press' },
      { filter: { equipment: 'dumbbell' }, label: 'equipment=dumbbell' },
      { filter: { equipment: 'smith' }, label: 'equipment=smith' },
      { filter: { equipment: 'erg' }, label: 'equipment=erg' },
      { filter: { equipment: 'kettlebell' }, label: 'equipment=kettlebell' },
      { filter: { category: 'push' }, label: 'category=push', expectedSlug: 'barbell_bench_press' },
      { filter: { category: 'pull' }, label: 'category=pull' },
      { filter: { category: 'core' }, label: 'category=core' },
      { filter: { category: 'functional' }, label: 'category=functional', expectedSlug: 'farmers_carry' },
      {
        filter: { muscle: 'chest', equipment: 'barbell', category: 'push' },
        label: 'combined chest+barbell+push',
        expectedSlug: 'barbell_bench_press',
      },
    ])('[F-13] GET /v1/exercises supports filtering ($label)', async ({ filter, label, expectedSlug }) => {
      const res = await apiRequest('GET', '/v1/exercises', {
        token: readOnlyToken,
        query: filter,
      });
      expect(res.status).toBe(200);
      assertRequestId(res, `GET /v1/exercises (${label})`);
      const items = parseExerciseListResponse(res.data, `GET /v1/exercises (${label})`);
      expect(items.length).toBeGreaterThan(0);
      for (const ex of items) {
        if (filter.category) expect(ex.category).toBe(filter.category);
        if (filter.equipment) expect(ex.equipment).toBe(filter.equipment);
        if (filter.muscle) {
          expect(ex.primaryMuscles.some((m) => m.muscleId === filter.muscle)).toBe(true);
        }
      }
      if (expectedSlug) {
        expect(items.some((ex) => ex.slug === expectedSlug)).toBe(true);
      }
    });
  });

  it('[F-14] Custom exercise create, edit, and archive lifecycle via POST/PATCH /v1/exercises', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(14001));
    const createRes = await apiRequest('POST', '/v1/exercises', {
      token: session.accessToken,
      body: {
        nameZh: '单腿保加利亚深蹲变式',
        nameEn: 'Rear Foot Elevated Split Squat Custom',
        aliases: ['bjly'],
        category: 'lower',
        equipment: 'dumbbell',
        mechanics: 'compound',
        isUnilateral: true,
        weightMode: 'per_hand',
        bodyweightFactor: 0,
        primaryMuscles: [{ muscleId: 'quads', weight: 1.0 }],
        secondaryMuscles: [{ muscleId: 'glutes', weight: 0.4 }],
        defaultRestSec: 90,
      },
    });
    expect(createRes.status).toBe(201);
    assertRequestId(createRes, 'POST /v1/exercises');
    const created = assertSchema(ExerciseRecordSchema, createRes.data, 'POST /v1/exercises');
    expect(created.slug).toBeNull();
    expect(created.ownerUserId).toBe(session.user.id);
    const customId = created.id;

    const patchRes = await apiRequest('PATCH', `/v1/exercises/${customId}`, {
      token: session.accessToken,
      body: { nameZh: '自定义保加利亚深蹲', isArchived: true },
    });
    expect(patchRes.status).toBe(200);
    assertRequestId(patchRes, `PATCH /v1/exercises/${customId}`);
    const patched = assertSchema(ExerciseRecordSchema, patchRes.data, 'PATCH /v1/exercises/:id');
    expect(patched.nameZh).toBe('自定义保加利亚深蹲');
    expect(patched.isArchived).toBe(true);

    // Archived custom exercises should be hidden from default list
    const listRes = await apiRequest('GET', '/v1/exercises', { token: session.accessToken });
    expect(listRes.status).toBe(200);
    const items = parseExerciseListResponse(listRes.data, 'GET /v1/exercises default');
    expect(items.some((e) => e.id === customId)).toBe(false);

    // And visible when includeArchived=true
    const archivedListRes = await apiRequest('GET', '/v1/exercises', {
      token: session.accessToken,
      query: { includeArchived: true },
    });
    expect(archivedListRes.status).toBe(200);
    const archivedItems = parseExerciseListResponse(
      archivedListRes.data,
      'GET /v1/exercises?includeArchived=true'
    );
    expect(archivedItems.some((e) => e.id === customId && e.isArchived)).toBe(true);

    // Cross-user ownership enforcement: User B MUST NOT edit User A's custom exercise
    const { session: userB } = await loginWithSmsMock(makeUniqueCnPhone(14002));
    const crossUserPatch = await apiRequest('PATCH', `/v1/exercises/${customId}`, {
      token: userB.accessToken,
      body: { nameZh: '越权修改尝试' },
    });
    expectErrorEnvelope(
      crossUserPatch,
      [403, 404],
      `User B PATCH User A custom exercise ${customId}`
    );
  });

  it('[F-15] Workout template CRUD accepts built-in slug IDs, preserves UUID superset groups, and deletes cleanly', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(15001));
    const supersetHingeId = crypto.randomUUID();
    const createRes = await apiRequest('POST', '/v1/templates', {
      token: session.accessToken,
      body: {
        name: '推拉下肢 A',
        sortOrder: 1,
        exercises: [
          {
            exerciseId: 'barbell_back_squat',
            orderIndex: 1,
            targetSets: 4,
            targetRepMin: 5,
            targetRepMax: 8,
            restSec: 180,
          },
          {
            exerciseId: 'barbell_rdl',
            orderIndex: 2,
            targetSets: 3,
            targetRepMin: 8,
            targetRepMax: 10,
            restSec: 120,
            supersetGroupId: supersetHingeId,
          },
        ],
      },
    });
    expect(createRes.status).toBe(201);
    assertRequestId(createRes, 'POST /v1/templates');
    const created = assertSchema(TemplateRecordSchema, createRes.data, 'POST /v1/templates');
    const templateId = created.id;
    expect(created.exercises).toHaveLength(2);
    const exercisesRes = await apiRequest('GET', '/v1/exercises', { token: session.accessToken });
    expect(exercisesRes.status).toBe(200);
    const catalog = parseExerciseListResponse(exercisesRes.data, 'GET /v1/exercises ([F-15] map)');
    const slugToId = new Map(catalog.filter((e) => e.slug).map((e) => [e.slug!, e.id]));
    const squatId = slugToId.get('barbell_back_squat');
    const rdlId = slugToId.get('barbell_rdl');
    expect(squatId).toBeTruthy();
    expect(rdlId).toBeTruthy();

    const createdEx1 = created.exercises.find((e) => e.orderIndex === 1);
    const createdEx2 = created.exercises.find((e) => e.orderIndex === 2);
    expect(createdEx1?.exerciseId).toBe(squatId);
    expect(createdEx2?.exerciseId).toBe(rdlId);
    if (createdEx1?.exerciseSlug != null) {
      expect(createdEx1.exerciseSlug).toBe('barbell_back_squat');
    }
    if (createdEx2?.exerciseSlug != null) {
      expect(createdEx2.exerciseSlug).toBe('barbell_rdl');
    }
    expect(createdEx1?.targetSets).toBe(4);
    expect(createdEx1?.targetRepMin).toBe(5);
    expect(createdEx1?.targetRepMax).toBe(8);
    expect(createdEx1?.restSec).toBe(180);
    expect(createdEx2?.targetSets).toBe(3);
    expect(createdEx2?.targetRepMin).toBe(8);
    expect(createdEx2?.targetRepMax).toBe(10);
    expect(createdEx2?.restSec).toBe(120);
    expect(createdEx2?.supersetGroupId).toBe(supersetHingeId);

    const listRes = await apiRequest('GET', '/v1/templates', { token: session.accessToken });
    expect(listRes.status).toBe(200);
    assertRequestId(listRes, 'GET /v1/templates');
    const templates = parseTemplateListResponse(listRes.data, 'GET /v1/templates');
    const found = templates.find((t) => t.id === templateId);
    expect(found).toBeDefined();
    const foundEx1 = found!.exercises.find((e) => e.orderIndex === 1);
    const foundEx2 = found!.exercises.find((e) => e.orderIndex === 2);
    expect(foundEx1?.targetSets).toBe(4);
    expect(foundEx1?.targetRepMin).toBe(5);
    expect(foundEx1?.targetRepMax).toBe(8);
    expect(foundEx1?.restSec).toBe(180);
    expect(foundEx2?.targetSets).toBe(3);
    expect(foundEx2?.targetRepMin).toBe(8);
    expect(foundEx2?.targetRepMax).toBe(10);
    expect(foundEx2?.restSec).toBe(120);
    expect(foundEx2?.supersetGroupId).toBe(supersetHingeId);

    const patchRes = await apiRequest('PATCH', `/v1/templates/${templateId}`, {
      token: session.accessToken,
      body: { name: '下肢力量进阶 A' },
    });
    expect(patchRes.status).toBe(200);
    const patched = assertSchema(TemplateRecordSchema, patchRes.data, 'PATCH /v1/templates/:id');
    expect(patched.name).toBe('下肢力量进阶 A');

    const delRes = await apiRequest('DELETE', `/v1/templates/${templateId}`, {
      token: session.accessToken,
    });
    expect([200, 204]).toContain(delRes.status);

    // Template must be absent after DELETE
    const listAfterDel = await apiRequest('GET', '/v1/templates', { token: session.accessToken });
    expect(listAfterDel.status).toBe(200);
    const remaining = parseTemplateListResponse(listAfterDel.data, 'GET /v1/templates after DELETE');
    expect(remaining.some((t) => t.id === templateId)).toBe(false);
  });

  it('[F-16] One-tap save historical strength session as template via POST /v1/templates/from-session/:sessionId', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(16001));
    const supersetUpperId = crypto.randomUUID();
    const clientId = uniqueClientId('tpl-src');
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('mut'),
            clientUpdatedAt: new Date().toISOString(),
            payload: {
              clientId,
              title: '模板来源力量课',
              startedAt: '2026-11-04T10:00:00Z',
              endedAt: '2026-11-04T11:00:00Z',
              durationMin: 60,
              sessionRpe: 8,
              sets: [
                {
                  clientId: uniqueClientId('set'),
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                  rpe: 8,
                  isCompleted: true,
                  supersetGroupId: supersetUpperId,
                },
                {
                  clientId: uniqueClientId('set'),
                  exerciseId: 'barbell_row',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 70,
                  reps: 10,
                  rpe: 8,
                  isCompleted: true,
                  supersetGroupId: supersetUpperId,
                },
              ],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const syncParsed = assertSchema(
      SyncMutationsResponseSchema,
      syncRes.data,
      'POST /v1/sync/mutations ([F-16])'
    );
    const serverId = syncParsed.results[0]?.serverId;
    expect(serverId).toBeTruthy();

    const tplRes = await apiRequest('POST', `/v1/templates/from-session/${serverId}`, {
      token: session.accessToken,
    });
    expect(tplRes.status).toBe(201);
    assertRequestId(tplRes, 'POST /v1/templates/from-session/:sessionId');
    const tpl = assertSchema(
      TemplateRecordSchema,
      tplRes.data,
      'POST /v1/templates/from-session/:sessionId'
    );
    expect(tpl.exercises).toHaveLength(2);
    const exercisesRes = await apiRequest('GET', '/v1/exercises', { token: session.accessToken });
    expect(exercisesRes.status).toBe(200);
    const catalog = parseExerciseListResponse(exercisesRes.data, 'GET /v1/exercises ([F-16] map)');
    const slugToId = new Map(catalog.filter((e) => e.slug).map((e) => [e.slug!, e.id]));
    const benchId = slugToId.get('barbell_bench_press');
    const rowId = slugToId.get('barbell_row');
    expect(benchId).toBeTruthy();
    expect(rowId).toBeTruthy();

    const exIds = new Set(tpl.exercises.map((e) => e.exerciseId));
    expect(exIds.has(benchId!)).toBe(true);
    expect(exIds.has(rowId!)).toBe(true);
    for (const item of tpl.exercises) {
      if (item.exerciseSlug != null) {
        expect(['barbell_bench_press', 'barbell_row']).toContain(item.exerciseSlug);
      }
    }
    expect(tpl.exercises.every((e) => e.supersetGroupId === supersetUpperId)).toBe(true);
  });
});
