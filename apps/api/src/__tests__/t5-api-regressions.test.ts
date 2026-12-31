import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  ExerciseRecordSchema,
  HexagonInsightsResponseSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  UndoMergeResponseSchema,
} from '@forgestride/shared-types';
import {
  authHeader,
  createTestHarness,
  jsonHeaders,
  loginViaSms,
} from './helpers';
import { z } from 'zod';

const SessionListResponseSchema = z.object({
  items: z.array(SessionSummarySchema),
  nextCursor: z.string().nullable(),
});

describe('Tier 5 API white-box bug regressions', () => {
  const harness = createTestHarness({
    envOverrides: { MOCK_OTP_CODE: '223344' },
  });
  const { app, prisma } = harness;

  afterEach(async () => {
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('T5-1: exact cardio dedup returns conflict DUPLICATE_EXTERNAL_ID instead of hijacking an existing clientId', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    // Seed session A (ext-A) and session B (ext-B) with distinct clientIds
    const seedRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-1-a',
            clientUpdatedAt: '2026-11-10T07:00:00Z',
            payload: {
              clientId: 'client-a',
              title: 'Morning Run A',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'ext-a',
              startedAt: '2026-11-10T05:00:00Z',
              endedAt: '2026-11-10T05:30:00Z',
              durationMin: 30,
              distanceM: 5000,
              avgHr: 150,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-1-b',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'client-b',
              title: 'Evening Run B',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'ext-b',
              startedAt: '2026-11-10T07:00:00Z',
              endedAt: '2026-11-10T07:40:00Z',
              durationMin: 40,
              distanceM: 7000,
              avgHr: 155,
            },
          },
        ],
      }),
    });
    expect(seedRes.status).toBe(200);
    const seed = SyncMutationsResponseSchema.parse(await seedRes.json());
    const idA = seed.results[0]!.serverId!;
    const idB = seed.results[1]!.serverId!;
    expect(idA).not.toBe(idB);

    // Attempt to update client-b to reuse ext-a (newer clientUpdatedAt) -> MUST conflict, NOT hijack to idA
    const collideRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-1-collide',
            clientUpdatedAt: '2026-11-10T09:00:00Z',
            payload: {
              clientId: 'client-b',
              title: 'Mutated B colliding with A',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'ext-a',
              startedAt: '2026-11-10T07:00:00Z',
              endedAt: '2026-11-10T07:40:00Z',
              durationMin: 40,
              distanceM: 7000,
              avgHr: 155,
            },
          },
        ],
      }),
    });
    expect(collideRes.status).toBe(200);
    const collide = SyncMutationsResponseSchema.parse(await collideRes.json());
    expect(collide.results[0]).toMatchObject({
      mutationId: 't5-1-collide',
      status: 'conflict',
      clientId: 'client-b',
      serverId: idB,
      errorCode: 'DUPLICATE_EXTERNAL_ID',
    });
    expect(collide.results[0]?.errorMessage).toBeTruthy();
    const collideServerRecord = SessionDetailSchema.parse(collide.results[0]?.serverRecord);
    expect(collideServerRecord.id).toBe(idB);
    expect(collideServerRecord.clientId).toBe('client-b');
    expect(collideServerRecord.title).toBe('Evening Run B');
    expect(collideServerRecord.externalId).toBe('ext-b');

    // Verify client-b and client-a are both intact and un-rebound
    const detailB = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/client-b', { headers: h })).json(),
    );
    expect(detailB.id).toBe(idB);
    expect(detailB.title).toBe('Evening Run B');
    expect(detailB.externalId).toBe('ext-b');

    // Fresh insert (no existing clientId) matching ext-a still silently deduplicates
    const freshDupRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-1-fresh-dup',
            clientUpdatedAt: '2026-11-10T09:10:00Z',
            payload: {
              clientId: 'client-fresh-dup',
              title: 'Re-imported A',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'ext-a',
              startedAt: '2026-11-10T05:00:00Z',
              endedAt: '2026-11-10T05:30:00Z',
              durationMin: 30,
              distanceM: 5000,
            },
          },
        ],
      }),
    });
    const freshDup = SyncMutationsResponseSchema.parse(await freshDupRes.json());
    expect(freshDup.results[0]?.status).toBe('accepted');
    expect(freshDup.results[0]?.serverId).toBe(idA);
  });

  it('T5-2: PATCH /v1/exercises/:id rejects biomechanics edits with 409 EXERCISE_IN_USE once sets are logged', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    const createRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        nameZh: '自定义负重撑体',
        nameEn: 'Custom Weighted Dip',
        aliases: ['zdyct'],
        category: 'push',
        equipment: 'bodyweight',
        mechanics: 'compound',
        isUnilateral: false,
        weightMode: 'bodyweight_added',
        bodyweightFactor: 1.0,
        primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
        secondaryMuscles: [{ muscleId: 'triceps', weight: 0.5 }],
        defaultRestSec: 90,
      }),
    });
    expect(createRes.status).toBe(201);
    const ex = ExerciseRecordSchema.parse(await createRes.json());

    // Before logging sets, changing weightMode + bodyweightFactor succeeds (200)
    const unrefPatch = await app.request(`/v1/exercises/${ex.id}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ weightMode: 'bodyweight', bodyweightFactor: 0.8 }),
    });
    expect(unrefPatch.status).toBe(200);

    // Log a working set referencing the custom exercise
    const syncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 't5-2-log',
            clientUpdatedAt: '2026-11-10T09:00:00Z',
            payload: {
              clientId: 't5-2-sess',
              title: 'Push',
              startedAt: '2026-11-10T08:00:00Z',
              endedAt: '2026-11-10T08:45:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: ex.id,
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 0,
                  reps: 10,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    expect(SyncMutationsResponseSchema.parse(await syncRes.json()).results[0]?.status).toBe('accepted');

    // Biomechanics changes must now return 409 EXERCISE_IN_USE
    for (const body of [
      { weightMode: 'bodyweight_added', bodyweightFactor: 1.0 },
      { bodyweightFactor: 0.5 },
      { primaryMuscles: [{ muscleId: 'triceps', weight: 1.0 }], secondaryMuscles: [{ muscleId: 'chest', weight: 0.5 }] },
      { secondaryMuscles: [{ muscleId: 'front_delts', weight: 0.4 }] },
    ]) {
      const res = await app.request(`/v1/exercises/${ex.id}`, {
        method: 'PATCH',
        headers: h,
        body: JSON.stringify(body),
      });
      expect(res.status).toBe(409);
      const errJson = (await res.json()) as { error: { code: string } };
      expect(errJson.error.code).toBe('EXERCISE_IN_USE');
    }

    // Non-biomechanics edits (rename, defaultRestSec, archive) and no-op muscle order still return 200
    const safePatch = await app.request(`/v1/exercises/${ex.id}`, {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({
        nameZh: '自定义负重撑体 V2',
        defaultRestSec: 120,
        isArchived: true,
        primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
      }),
    });
    expect(safePatch.status).toBe(200);
    const updated = ExerciseRecordSchema.parse(await safePatch.json());
    expect(updated.nameZh).toBe('自定义负重撑体 V2');
    expect(updated.defaultRestSec).toBe(120);
    expect(updated.isArchived).toBe(true);
  });

  it('T5-3: computeHexagonForUser excludes ineligible short/non-run efficiencyFactor from aerobic_endurance', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    await app.request('/v1/users/me', {
      method: 'PATCH',
      headers: h,
      body: JSON.stringify({ sex: 'male', currentWeightKg: 75, hrRest: 58, hrMax: 192, timezone: 'UTC' }),
    });

    // 5-min cycle + 1-min run: neither meets running steady-state EF rule (>=20min, 0.55<=HRR<=0.78)
    const syncShort = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-3-cycle',
            clientUpdatedAt: '2026-11-10T06:00:00Z',
            payload: {
              clientId: 't5-3-c',
              title: 'Short Bike',
              sportSubtype: 'cycle',
              source: 'manual',
              startedAt: '2026-11-10T05:00:00Z',
              endedAt: '2026-11-10T05:05:00Z',
              durationMin: 5,
              distanceM: 2500,
              avgHr: 145,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-3-run',
            clientUpdatedAt: '2026-11-10T07:00:00Z',
            payload: {
              clientId: 't5-3-r',
              title: 'Tiny Jog',
              sportSubtype: 'run',
              source: 'manual',
              startedAt: '2026-11-10T06:30:00Z',
              endedAt: '2026-11-10T06:31:00Z',
              durationMin: 1,
              distanceM: 200,
              avgHr: 145,
            },
          },
        ],
      }),
    });
    expect(syncShort.status).toBe(200);

    const hexBefore = HexagonInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/hexagon', { headers: authHeader(auth.accessToken) })).json(),
    );
    expect(hexBefore.radar.axisScores.aerobic_endurance).toBeUndefined();

    // Add a valid steady-state 30-min run (HRR = (150 - 58) / (192 - 58) = 0.6866 in [0.55, 0.78])
    await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-3-valid-run',
            clientUpdatedAt: '2026-11-10T09:00:00Z',
            payload: {
              clientId: 't5-3-vr',
              title: 'Steady Run',
              sportSubtype: 'run',
              source: 'manual',
              startedAt: '2026-11-10T08:00:00Z',
              endedAt: '2026-11-10T08:30:00Z',
              durationMin: 30,
              distanceM: 5000,
              avgHr: 150,
            },
          },
        ],
      }),
    });

    const hexAfter = HexagonInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/hexagon', { headers: authHeader(auth.accessToken) })).json(),
    );
    expect(hexAfter.radar.axisScores.aerobic_endurance).toBeGreaterThan(0);
  });

  it('T5-4a: 3-way fuzzy dedup across >300s gap unmerges A instead of chaining A -> C', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    // A: manual at 06:00:00Z (lowest priority)
    // B: apple_health at 06:04:00Z (240s after A -> A merges into B)
    // C: fit_file with HR at 06:08:00Z (240s after B, 480s after A -> B merges into C, A MUST be unmerged!)
    const r1 = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4a-1',
                clientUpdatedAt: '2026-11-10T07:00:00Z',
                payload: {
                  clientId: 'chain-a',
                  title: 'Run A',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '2026-11-10T06:00:00Z',
                  endedAt: '2026-11-10T06:30:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4a-2',
                clientUpdatedAt: '2026-11-10T07:05:00Z',
                payload: {
                  clientId: 'chain-b',
                  title: 'Run B',
                  sportSubtype: 'run',
                  source: 'healthkit',
                  externalId: 'hk-b',
                  startedAt: '2026-11-10T06:04:00Z',
                  endedAt: '2026-11-10T06:34:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4a-3',
                clientUpdatedAt: '2026-11-10T07:10:00Z',
                payload: {
                  clientId: 'chain-c',
                  title: 'Run C',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'fit-c',
                  startedAt: '2026-11-10T06:08:00Z',
                  endedAt: '2026-11-10T06:38:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                  avgHr: 155,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(r1.results.every((res) => res.status === 'accepted')).toBe(true);
    const idA = r1.results[0]!.serverId!;
    const idB = r1.results[1]!.serverId!;
    const idC = r1.results[2]!.serverId!;

    const rowA = await prisma.workoutSession.findUniqueOrThrow({ where: { id: idA } });
    const rowB = await prisma.workoutSession.findUniqueOrThrow({ where: { id: idB } });
    const rowC = await prisma.workoutSession.findUniqueOrThrow({ where: { id: idC } });
    expect(rowA.mergedIntoSessionId).toBeNull();
    expect(rowB.mergedIntoSessionId).toBe(idC);
    expect(rowC.mergedIntoSessionId).toBeNull();

    // Updating C.title later must NOT alter A
    await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 't5-4a-edit-c',
            clientUpdatedAt: '2026-11-10T08:00:00Z',
            payload: {
              clientId: 'chain-c',
              title: 'Run C Renamed',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: 'fit-c',
              startedAt: '2026-11-10T06:08:00Z',
              endedAt: '2026-11-10T06:38:00Z',
              durationMin: 30,
              distanceM: 5000,
              avgHr: 155,
            },
          },
        ],
      }),
    });

    const listAfter = SessionListResponseSchema.parse(
      await (await app.request('/v1/sessions', { headers: authHeader(auth.accessToken) })).json(),
    );
    expect(listAfter.items.map((i) => i.id).sort()).toEqual([idA, idC].sort());
  });

  it('T5-4b: undo-merge on winner with 2 merged losers restores both and surfaces restoredLoserSessionIds', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    // D (manual) and E (apple_health) both within 300s of winner F (fit_file with HR)
    const r = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4b-f',
                clientUpdatedAt: '2026-11-10T07:00:00Z',
                payload: {
                  clientId: 'multi-f',
                  title: 'Winner F',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'fit-f',
                  startedAt: '2026-11-10T06:02:00Z',
                  endedAt: '2026-11-10T06:32:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                  avgHr: 155,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4b-d',
                clientUpdatedAt: '2026-11-10T07:01:00Z',
                payload: {
                  clientId: 'multi-d',
                  title: 'Loser D',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '2026-11-10T06:00:00Z',
                  endedAt: '2026-11-10T06:30:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4b-e',
                clientUpdatedAt: '2026-11-10T07:02:00Z',
                payload: {
                  clientId: 'multi-e',
                  title: 'Loser E',
                  sportSubtype: 'run',
                  source: 'healthkit',
                  externalId: 'hk-e',
                  startedAt: '2026-11-10T06:04:00Z',
                  endedAt: '2026-11-10T06:34:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                },
              },
            ],
          }),
        })
      ).json(),
    );

    expect(r.results.every((res) => res.status === 'accepted')).toBe(true);
    const idF = r.results[0]!.serverId!;
    const idD = r.results[1]!.serverId!;
    const idE = r.results[2]!.serverId!;

    const undoRes = await app.request(`/v1/sessions/${idF}/undo-merge`, {
      method: 'POST',
      headers: authHeader(auth.accessToken),
    });
    expect(undoRes.status).toBe(200);
    const undone = UndoMergeResponseSchema.parse(await undoRes.json());
    expect(undone.restoredWinnerSessionId).toBe(idF);
    expect([idD, idE]).toContain(undone.restoredLoserSessionId);
    expect([...(undone.restoredLoserSessionIds ?? [])].sort()).toEqual([idD, idE].sort());

    const listAfter = SessionListResponseSchema.parse(
      await (await app.request('/v1/sessions', { headers: authHeader(auth.accessToken) })).json(),
    );
    expect(listAfter.items.map((i) => i.id).sort()).toEqual([idD, idE, idF].sort());
  });

  it('T5-4c: winner-edit unmerge adds unmerged child IDs to mutatedSessionIds so restored cardio PRs appear in newPRs', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    // Seed manual 20:00 5K child, then fit_file winner within 300s that merges the child
    const seed = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4c-child',
                clientUpdatedAt: '2026-11-10T07:00:00Z',
                payload: {
                  clientId: 'unmerge-child',
                  title: 'Child 5K',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '2026-11-10T06:00:00Z',
                  endedAt: '2026-11-10T06:20:00Z',
                  durationMin: 20,
                  distanceM: 5000,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4c-winner',
                clientUpdatedAt: '2026-11-10T07:05:00Z',
                payload: {
                  clientId: 'unmerge-winner',
                  title: 'Winner 5K',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'fit-unmerge-w',
                  startedAt: '2026-11-10T06:02:00Z',
                  endedAt: '2026-11-10T06:22:00Z',
                  durationMin: 20,
                  distanceM: 5000,
                  avgHr: 155,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    const childId = seed.results[0]!.serverId!;
    const winnerId = seed.results[1]!.serverId!;
    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childId } })).mergedIntoSessionId).toBe(winnerId);

    // Edit winner off-window and shorten distance to 3K -> unmerges child, which reclaims cardio_5k PR
    const edit = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 't5-4c-edit-winner',
                clientUpdatedAt: '2026-11-10T08:00:00Z',
                payload: {
                  clientId: 'unmerge-winner',
                  title: 'Winner Moved 3K',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'fit-unmerge-w',
                  startedAt: '2026-11-10T09:00:00Z',
                  endedAt: '2026-11-10T09:20:00Z',
                  durationMin: 20,
                  distanceM: 3000,
                  avgHr: 155,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(edit.results[0]?.status).toBe('accepted');
    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childId } })).mergedIntoSessionId).toBeNull();
    expect(
      edit.newPRs.some((pr) => pr.sessionId === childId && pr.recordType === 'cardio_5k' && pr.value === 1200),
    ).toBe(true);
  });
});
