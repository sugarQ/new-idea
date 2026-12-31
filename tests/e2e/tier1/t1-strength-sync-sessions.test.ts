import { describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import {
  IsoTimestampSchema,
  LoadSeriesResponseSchema,
  PrArchiveResponseSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationSchema,
  SyncMutationsResponseSchema,
  UserProfileSchema,
  WEIGHT_MODES,
  createCursorPageSchema,
  type ExerciseDefinition,
} from '@forgestride/shared-types';
import {
  computeEffectiveWeight,
  computeEpleyE1RM,
  computeRpeAdjustedE1RM,
  computeRpeMultiplier,
  computeSetVolume,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  detectStrengthPRs,
  getDefaultRpeForSetType,
} from '@forgestride/science-engine';
import {
  apiRequest,
  assertRequestId,
  assertSchema,
  expectErrorEnvelope,
} from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import {
  listFilesRecursive,
  readRepoFileByAbsPath,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import {
  GOLDEN_A_PROFILE,
  buildExerciseMap,
  buildGoldenALegSets,
  uniqueClientId,
} from '../helpers/test-data';

const exerciseMap = buildExerciseMap(seedData as ExerciseDefinition[]);
const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);

describe('Tier 1 — Strength Logging, Sync, Recompute & Sessions (F-17..F-27, F-29, F-61)', () => {
  it('[F-17][F-18] Mobile active-workout store, draft persistence, and live logger screens exist (M5)', () => {
    const mobileFiles = listFilesRecursive(repoPath('apps', 'mobile'));
    const liveFile = mobileFiles.find((f) => {
      const lower = f.toLowerCase();
      return lower.includes('workout') && lower.includes('live') && lower.endsWith('.tsx');
    });
    expect(liveFile, 'Missing apps/mobile/app/workout/live.tsx (pending M5)').toBeTruthy();
    const liveSrc = stripCodeComments(readRepoFileByAbsPath(liveFile!), liveFile!);
    expect(liveSrc).toMatch(/export\s+default\s+function/);
    expect(liveSrc).toMatch(/set|Set/);

    const storeFile = mobileFiles.find((f) => {
      const lower = f.toLowerCase();
      return lower.includes('store') && lower.includes('workout') && lower.endsWith('.ts');
    });
    expect(
      storeFile,
      'Missing activeWorkout Zustand store under apps/mobile/src/store/ (pending M5)'
    ).toBeTruthy();
    const storeSrc = stripCodeComments(readRepoFileByAbsPath(storeFile!), storeFile!);
    expect(storeSrc).toMatch(/create|useActiveWorkout|activeWorkout/);
  });

  it.each([
    { setType: 'warmup' as const, expectedDefault: 0, expectedMult: 0 },
    { setType: 'working' as const, expectedDefault: 8.0, expectedMult: 1.0 },
    { setType: 'dropset' as const, expectedDefault: 9.5, expectedMult: 1.16 },
    { setType: 'failure' as const, expectedDefault: 10.0, expectedMult: 1.2 },
  ])('[F-19] Set type $setType default RPE=$expectedDefault and multiplier=$expectedMult', ({ setType, expectedDefault, expectedMult }) => {
    expect(getDefaultRpeForSetType(setType)).toBe(expectedDefault);
    expect(computeRpeMultiplier(setType)).toBeCloseTo(expectedMult, 6);
  });

  it('[F-20] Superset group UUID persists through POST /v1/sync/mutations and GET /v1/sessions/:id strengthSets', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(20002));
    const supersetId = crypto.randomUUID();
    const clientId = uniqueClientId('ss-sess');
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
              title: '超级组胸背训练',
              startedAt: '2026-11-04T09:00:00Z',
              endedAt: '2026-11-04T09:50:00Z',
              durationMin: 50,
              sessionRpe: 8,
              sets: [
                {
                  clientId: uniqueClientId('s'),
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                  isCompleted: true,
                  supersetGroupId: supersetId,
                },
                {
                  clientId: uniqueClientId('s'),
                  exerciseId: 'barbell_row',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 70,
                  reps: 8,
                  isCompleted: true,
                  supersetGroupId: supersetId,
                },
              ],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertRequestId(syncRes, 'POST /v1/sync/mutations ([F-20])');
    const parsedSync = assertSchema(
      SyncMutationsResponseSchema,
      syncRes.data,
      'POST /v1/sync/mutations ([F-20])'
    );
    const serverId = parsedSync.results[0]?.serverId;
    expect(serverId).toBeTruthy();

    const detail = await apiRequest('GET', `/v1/sessions/${serverId}`, {
      token: session.accessToken,
    });
    expect(detail.status).toBe(200);
    assertRequestId(detail, `GET /v1/sessions/${serverId}`);
    const sessionDetail = assertSchema(SessionDetailSchema, detail.data, 'GET /v1/sessions/:id');
    expect(sessionDetail.strengthSets).toHaveLength(2);
    expect(sessionDetail.strengthSets.every((s) => s.supersetGroupId === supersetId)).toBe(true);
  });

  it.each([
    { mode: 'total' as const, w: 100, bw: 75, f: 0, reps: 5, expectedW: 100, expectedVol: 500 },
    { mode: 'per_hand' as const, w: 10, bw: 55, f: 0, reps: 10, expectedW: 20, expectedVol: 200 },
    { mode: 'bodyweight' as const, w: 0, bw: 55, f: 0.65, reps: 12, expectedW: 35.75, expectedVol: 429 },
    { mode: 'bodyweight_added' as const, w: 15, bw: 75, f: 1.0, reps: 8, expectedW: 90, expectedVol: 720 },
    { mode: 'assisted' as const, w: 15, bw: 55, f: 1.0, reps: 8, expectedW: 40, expectedVol: 320 },
  ])('[F-21] Weight mode $mode computes exact effective weight & volume', ({ mode, w, bw, f, reps, expectedW, expectedVol }) => {
    expect(WEIGHT_MODES).toContain(mode);
    const wEff = computeEffectiveWeight(w, mode, bw, f);
    expect(wEff).toBeCloseTo(expectedW, 4);
    expect(computeSetVolume(wEff, reps)).toBeCloseTo(expectedVol, 4);
  });

  it.each([
    { rpe: 6.0, expectedMult: 0.65 },
    { rpe: 7.0, expectedMult: 0.85 },
    { rpe: 7.5, expectedMult: 0.925 },
    { rpe: 8.0, expectedMult: 1.0 },
    { rpe: 8.5, expectedMult: 1.06 },
    { rpe: 9.0, expectedMult: 1.12 },
    { rpe: 10.0, expectedMult: 1.2 },
  ])('[F-22] RPE=$rpe maps to linear-interpolated multiplier $expectedMult and adjusted e1RM', ({ rpe, expectedMult }) => {
    expect(computeRpeMultiplier('working', rpe)).toBeCloseTo(expectedMult, 6);
    const adj = computeRpeAdjustedE1RM(100, 6, rpe, 'working');
    expect(adj).not.toBeNull();
    const expectedAdj = 100 * (1 + (6 + (10 - rpe)) / 30);
    expect(adj!).toBeCloseTo(expectedAdj, 6);
  });

  it('[F-23] Mobile notification adapter & rest timer module exist with schedule/cancel API (M5)', () => {
    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const notifFile = serviceFiles.find((f) => f.toLowerCase().includes('notif'));
    expect(notifFile, 'Missing apps/mobile/src/services/*notif* adapter (pending M5)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(notifFile!), notifFile!);
    expect(src).toMatch(/scheduleRestTimer/);
    expect(src).toMatch(/cancelRestTimer/);
  });

  it('[F-24] Mobile expo-sqlite DDL defines the 4 required tables including outbox_mutations FIFO queue (M5)', () => {
    const dbFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'db'));
    expect(dbFiles.length, 'Missing apps/mobile/src/db/* SQLite layer (pending M5)').toBeGreaterThan(0);
    const combined = dbFiles
      .filter((f) => f.endsWith('.ts'))
      .map((f) => stripCodeComments(readRepoFileByAbsPath(f), f))
      .join('\n');
    for (const table of ['draft_sessions', 'outbox_mutations', 'cached_exercises', 'sync_kv']) {
      expect(combined, `Missing SQLite table ${table}`).toContain(table);
    }
    expect(combined).toMatch(/AUTOINCREMENT/i);
  });

  it('[F-25] POST /v1/sync/mutations validates all 4 SyncMutation kinds and is idempotent on replay', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(25001));
    const strengthClientId = uniqueClientId('sync-str');
    const cardioClientId = uniqueClientId('sync-crd');
    const nowIso = '2026-11-04T12:00:00Z';

    const strengthMut = {
      kind: 'upsert_strength_session' as const,
      mutationId: uniqueClientId('m-str'),
      clientUpdatedAt: nowIso,
      payload: {
        clientId: strengthClientId,
        title: '周三下肢力量',
        startedAt: '2026-11-04T10:00:00Z',
        endedAt: '2026-11-04T11:00:00Z',
        durationMin: 60,
        sessionRpe: 8.5,
        sets: buildGoldenALegSets(),
      },
    };
    const cardioMut = {
      kind: 'upsert_cardio_session' as const,
      mutationId: uniqueClientId('m-crd'),
      clientUpdatedAt: '2026-11-04T12:01:00Z',
      payload: {
        clientId: cardioClientId,
        title: '临时恢复慢跑',
        sportSubtype: 'run' as const,
        source: 'manual' as const,
        startedAt: '2026-11-04T07:00:00Z',
        endedAt: '2026-11-04T07:30:00Z',
        durationMin: 30,
        distanceM: 5000,
        rpe: 5,
      },
    };
    const bodyMut = {
      kind: 'upsert_body_log' as const,
      mutationId: uniqueClientId('m-body'),
      clientUpdatedAt: '2026-11-04T12:02:00Z',
      payload: {
        localDate: '2026-11-04',
        weightKg: 75,
        bodyFatPct: 14.5,
        proteinGrams: 140,
        source: 'manual' as const,
      },
    };
    const deleteMut = {
      kind: 'delete_session' as const,
      mutationId: uniqueClientId('m-del'),
      clientUpdatedAt: '2026-11-04T12:03:00Z',
      payload: {
        clientId: cardioClientId,
      },
    };
    for (const mut of [strengthMut, cardioMut, bodyMut, deleteMut]) {
      expect(SyncMutationSchema.safeParse(mut).success).toBe(true);
    }

    const res1 = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: { mutations: [strengthMut, cardioMut, bodyMut, deleteMut] },
    });
    expect(res1.status).toBe(200);
    assertRequestId(res1, 'POST /v1/sync/mutations (4 kinds)');
    const parsed1 = assertSchema(
      SyncMutationsResponseSchema,
      res1.data,
      'POST /v1/sync/mutations (4 kinds)'
    );
    expect(parsed1.results).toHaveLength(4);
    expect(parsed1.results.every((r) => r.status === 'accepted')).toBe(true);
    expect(parsed1.newPRs.length).toBeGreaterThan(0);

    // Deleted cardio session must be hidden from GET /v1/sessions
    const cardioList = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(cardioList.status).toBe(200);
    const cardioPage = assertSchema(SessionPageSchema, cardioList.data, 'GET /v1/sessions?type=cardio');
    expect(cardioPage.items.some((s) => s.clientId === cardioClientId)).toBe(false);

    const prsBeforeReplayRes = await apiRequest('GET', '/v1/insights/prs', {
      token: session.accessToken,
    });
    expect(prsBeforeReplayRes.status).toBe(200);
    const prsBeforeReplay = assertSchema(
      PrArchiveResponseSchema,
      prsBeforeReplayRes.data,
      'GET /v1/insights/prs before replay ([F-25])'
    );

    // Replay same mutationId/clientId -> idempotent, no duplicate session or PR rows
    const res2 = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: { mutations: [strengthMut] },
    });
    expect(res2.status).toBe(200);
    const parsed2 = assertSchema(
      SyncMutationsResponseSchema,
      res2.data,
      'POST /v1/sync/mutations (replay)'
    );
    expect(parsed2.results[0]?.status).toBe('accepted');
    expect(parsed2.results[0]?.serverId).toBe(parsed1.results[0]?.serverId);
    expect(parsed2.newPRs).toHaveLength(0);

    const prsAfterReplayRes = await apiRequest('GET', '/v1/insights/prs', {
      token: session.accessToken,
    });
    expect(prsAfterReplayRes.status).toBe(200);
    const prsAfterReplay = assertSchema(
      PrArchiveResponseSchema,
      prsAfterReplayRes.data,
      'GET /v1/insights/prs after replay ([F-25])'
    );
    expect(prsAfterReplay.current).toHaveLength(prsBeforeReplay.current.length);
    expect(prsAfterReplay.history).toHaveLength(prsBeforeReplay.history.length);
  });

  it('[F-26] Server recompute engine produces Golden A L_str=88.12 AU and persists in load-series', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(26001));
    const profilePatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: {
        sex: GOLDEN_A_PROFILE.sex,
        currentWeightKg: GOLDEN_A_PROFILE.bodyweightKg,
        hrRest: GOLDEN_A_PROFILE.hrRest,
        hrMax: GOLDEN_A_PROFILE.hrMax,
      },
    });
    expect(profilePatch.status).toBe(200);
    assertSchema(UserProfileSchema, profilePatch.data, 'PATCH /v1/users/me ([F-26])');

    // Use a date 2 days before now so GET /v1/insights/load-series?range=7d always contains it.
    const targetDay = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const startedAt = `${targetDay}T10:00:00Z`;
    const endedAt = `${targetDay}T11:00:00Z`;

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('m-ga'),
            clientUpdatedAt: `${targetDay}T11:05:00Z`,
            payload: {
              clientId: uniqueClientId('ga-str'),
              title: 'Golden A Lower',
              startedAt,
              endedAt,
              durationMin: 60,
              sessionRpe: 8.5,
              sets: buildGoldenALegSets(),
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const syncParsed = assertSchema(
      SyncMutationsResponseSchema,
      syncRes.data,
      'POST /v1/sync/mutations ([F-26])'
    );
    const localMatch = computeStrengthSessionLoad(60, buildGoldenALegSets(), 8.5);
    expect(localMatch.value).toBeCloseTo(88.12, 2);
    const dayRow = syncParsed.dailyLoadDelta.find((r) => r.localDate === targetDay);
    expect(dayRow).toBeDefined();
    expect(dayRow!.totalLoadAu).toBeCloseTo(88.12, 1);

    // Verify persisted strengthLoadAu via GET /v1/insights/load-series
    const loadRes = await apiRequest('GET', '/v1/insights/load-series', {
      token: session.accessToken,
      query: { range: '7d' },
    });
    expect(loadRes.status).toBe(200);
    assertRequestId(loadRes, 'GET /v1/insights/load-series ([F-26])');
    const loadBody = assertSchema(LoadSeriesResponseSchema, loadRes.data, 'GET /v1/insights/load-series');
    const persistedRow = loadBody.series.find((r) => r.localDate === targetDay);
    expect(persistedRow).toBeDefined();
    expect(persistedRow!.strengthLoadAu).toBeCloseTo(88.12, 1);
    expect(persistedRow!.totalLoadAu).toBeCloseTo(88.12, 1);
  });

  it('[F-27] Optimistic local post-workout summary computes fatigue, e1RM, load, and strength PRs purely in TS', () => {
    const legSets = buildGoldenALegSets();
    const fatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, GOLDEN_A_PROFILE.bodyweightKg);
    const load = computeStrengthSessionLoad(60, legSets, 8.5);
    const prs = detectStrengthPRs(legSets, exerciseMap, GOLDEN_A_PROFILE.bodyweightKg, {});

    expect(computeEpleyE1RM(100, 6, 'working').value).toBeCloseTo(120, 2);
    expect(load.value).toBeCloseTo(88.12, 2);
    expect(fatigue.fatigueByMuscle.quads).toBeCloseTo(78.13, 1);
    expect(prs.some((p) => p.exerciseId === 'barbell_back_squat' && p.recordType === 'e1rm')).toBe(true);
    expect(prs.some((p) => p.exerciseId === 'leg_press' && p.recordType === 'max_weight')).toBe(true);
    expect(prs.some((p) => p.exerciseId === 'barbell_rdl' && p.recordType === 'session_volume')).toBe(true);
  });

  it('[F-29] POST /v1/sessions/:id/healthkit-exported enforces opt-in toggle and marks ISO timestamp idempotently', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(29001));
    const optOutPatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { healthkitWriteEnabled: false },
    });
    expect(optOutPatch.status).toBe(200);

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('m-hk'),
            clientUpdatedAt: new Date().toISOString(),
            payload: {
              clientId: uniqueClientId('hk-str'),
              title: '上肢力量',
              startedAt: '2026-11-04T10:00:00Z',
              endedAt: '2026-11-04T10:45:00Z',
              durationMin: 45,
              sets: [
                {
                  clientId: uniqueClientId('s'),
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 5,
                  isCompleted: true,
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
      'POST /v1/sync/mutations ([F-29])'
    );
    const serverId = syncParsed.results[0]?.serverId;
    expect(serverId).toBeTruthy();

    // Opted-out user must be rejected
    const rejectedOptOut = await apiRequest(
      'POST',
      `/v1/sessions/${serverId}/healthkit-exported`,
      { token: session.accessToken }
    );
    expectErrorEnvelope(
      rejectedOptOut,
      [400, 403],
      'POST /v1/sessions/:id/healthkit-exported when opted out'
    );

    // Enable opt-in and verify idempotent valid ISO timestamp
    const optInPatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { healthkitWriteEnabled: true },
    });
    expect(optInPatch.status).toBe(200);

    const exp1 = await apiRequest<{ healthkitExportedAt: string }>(
      'POST',
      `/v1/sessions/${serverId}/healthkit-exported`,
      { token: session.accessToken }
    );
    expect(exp1.status).toBe(200);
    assertRequestId(exp1, 'POST /v1/sessions/:id/healthkit-exported (1st)');
    const ts1 = assertSchema(
      IsoTimestampSchema,
      exp1.data?.healthkitExportedAt,
      'healthkitExportedAt ISO timestamp'
    );

    const exp2 = await apiRequest<{ healthkitExportedAt: string }>(
      'POST',
      `/v1/sessions/${serverId}/healthkit-exported`,
      { token: session.accessToken }
    );
    expect(exp2.status).toBe(200);
    expect(exp2.data.healthkitExportedAt).toBe(ts1);
  });

  it('[F-61] GET /v1/sessions supports cursor pagination (limit/type) and detail returns full SessionDetailSchema', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(61001));
    const mutations = Array.from({ length: 3 }, (_, idx) => ({
      kind: 'upsert_strength_session' as const,
      mutationId: uniqueClientId(`m-pg-${idx}`),
      clientUpdatedAt: new Date(Date.parse('2026-11-01T10:00:00Z') + idx * 86_400_000).toISOString(),
      payload: {
        clientId: uniqueClientId(`pg-str-${idx}`),
        title: `力量课 #${idx + 1}`,
        startedAt: new Date(Date.parse('2026-11-01T09:00:00Z') + idx * 86_400_000).toISOString(),
        endedAt: new Date(Date.parse('2026-11-01T10:00:00Z') + idx * 86_400_000).toISOString(),
        durationMin: 60,
        sets: [
          {
            clientId: uniqueClientId(`s-${idx}`),
            exerciseId: 'barbell_back_squat',
            setIndex: 1,
            setType: 'working' as const,
            weightInputKg: 100 + idx * 5,
            reps: 5,
            isCompleted: true,
          },
        ],
      },
    }));
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: { mutations },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'POST /v1/sync/mutations ([F-61])');

    const page1 = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { limit: 2, type: 'strength' },
    });
    expect(page1.status).toBe(200);
    assertRequestId(page1, 'GET /v1/sessions page1');
    const p1 = assertSchema(SessionPageSchema, page1.data, 'GET /v1/sessions page1');
    expect(p1.items).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).toBeTruthy();

    const page2 = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { limit: 2, type: 'strength', cursor: p1.nextCursor! },
    });
    expect(page2.status).toBe(200);
    assertRequestId(page2, 'GET /v1/sessions page2');
    const p2 = assertSchema(SessionPageSchema, page2.data, 'GET /v1/sessions page2');
    expect(p2.items).toHaveLength(1);
    expect(p2.hasMore).toBe(false);
    expect(p2.nextCursor).toBeNull();

    const allIds = [...p1.items, ...p2.items].map((x) => x.id);
    expect(new Set(allIds).size).toBe(3);

    const detailRes = await apiRequest('GET', `/v1/sessions/${allIds[0]}`, {
      token: session.accessToken,
    });
    expect(detailRes.status).toBe(200);
    const detail = assertSchema(SessionDetailSchema, detailRes.data, 'GET /v1/sessions/:id ([F-61])');
    expect(detail.strengthSets).toHaveLength(1);
    expect(detail.cardioMetrics).toBeNull();
  });
});
