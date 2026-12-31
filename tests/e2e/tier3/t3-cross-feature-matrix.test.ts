import { describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import {
  ExerciseRecordSchema,
  ExerciseTrendResponseSchema,
  LoadSeriesResponseSchema,
  MuscleVolumeResponseSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  TemplateRecordSchema,
  TodayInsightsResponseSchema,
  UndoMergeResponseSchema,
  canAccessFeature,
  createCursorPageSchema,
  type ExerciseDefinition,
} from '@forgestride/shared-types';
import {
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEffectiveWeight,
  computeMuscleRecoverySnapshot,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  detectStrengthPRs,
  evaluateInterferenceRules,
  stepEwmaLoad,
} from '@forgestride/science-engine';
import { apiRequest, assertRequestId, assertSchema, expectErrorEnvelope } from '../helpers/api-client';
import {
  buildRevokedRouteChecks,
  deleteCurrentUser,
  loginWithSmsMock,
  makeUniqueCnPhone,
  refreshSession,
} from '../helpers/auth';
import { loadSharedTypes, requirePublicValue } from '../helpers/public-exports';
import { readRepoText } from '../helpers/repo-paths';
import {
  EXPECTED_FEATURE_KEYS,
  EXPECTED_FREE_TIER_LIMITS,
  GOLDEN_A_PROFILE,
  GOLDEN_A_RUN_INPUT,
  buildExerciseMap,
  buildGoldenALegSets,
  formatDateInTimeZone,
  uniqueClientId,
} from '../helpers/test-data';
import { contrastRatio, parseTokenObjectFromSource } from '../helpers/wcag';

const exerciseMap = buildExerciseMap(seedData as ExerciseDefinition[]);
const HOUR_MS = 3600 * 1000;
const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);

describe('Tier 3 — Cross-Feature Pairwise Matrix (8 Combinations)', () => {
  it('Pair 1: Offline strength sync -> PR detection -> server recompute -> 18h heatmap recovery decay', async () => {
    const legSets = buildGoldenALegSets();
    const localFatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, GOLDEN_A_PROFILE.bodyweightKg);
    const localLoad = computeStrengthSessionLoad(60, legSets, 8.5);
    const localPrs = detectStrengthPRs(legSets, exerciseMap, GOLDEN_A_PROFILE.bodyweightKg, {});
    expect(localPrs.length).toBeGreaterThanOrEqual(3);

    const wedEndMs = Date.parse('2026-11-04T11:00:00Z');
    const preRun = computeMuscleRecoverySnapshot(
      [
        {
          id: 'offline-wed',
          title: '地下室下肢',
          source: 'strength',
          endedAtMs: wedEndMs,
          fatigueByMuscle: localFatigue.fatigueByMuscle,
        },
      ],
      wedEndMs + 18 * HOUR_MS
    );
    expect(preRun.quads.recoveryPct).toBeCloseTo(56.06, 1);

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(81001));
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('p1-m'),
            clientUpdatedAt: '2026-11-04T11:05:00Z',
            payload: {
              clientId: uniqueClientId('p1-s'),
              title: '地下室下肢',
              startedAt: '2026-11-04T10:00:00Z',
              endedAt: '2026-11-04T11:00:00Z',
              durationMin: 60,
              sessionRpe: 8.5,
              sets: legSets,
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertRequestId(syncRes, 'Pair 1 sync');
    const syncParsed = assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Pair 1 sync');
    expect(syncParsed.results[0]?.status).toBe('accepted');
    expect(syncParsed.newPRs.length).toBeGreaterThan(0);
    const day = syncParsed.dailyLoadDelta.find((d) => d.localDate === '2026-11-04');
    expect(day?.totalLoadAu).toBeCloseTo(localLoad.value, 1);
  });

  it('Pair 2: HealthKit + FIT fuzzy dedup merges load once -> undo-merge restores both sessions and recalculates load', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(82001));
    const profilePatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { sex: 'male', currentWeightKg: 75, hrRest: 58, hrMax: 192 },
    });
    expect(profilePatch.status).toBe(200);

    // Date relative to now so load-series?range=7d always contains it
    const targetDay = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const hkRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('p2-hk'),
            clientUpdatedAt: `${targetDay}T06:00:00Z`,
            payload: {
              ...GOLDEN_A_RUN_INPUT,
              clientId: uniqueClientId('p2-hk-s'),
              source: 'healthkit',
              externalId: uniqueClientId('hk-ext'),
              startedAt: `${targetDay}T05:00:00Z`,
              endedAt: `${targetDay}T05:48:00Z`,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('p2-fit'),
            clientUpdatedAt: `${targetDay}T06:02:00Z`,
            payload: {
              ...GOLDEN_A_RUN_INPUT,
              clientId: uniqueClientId('p2-fit-s'),
              source: 'fit_file',
              externalId: uniqueClientId('fit-ext'),
              startedAt: `${targetDay}T05:01:00Z`,
              endedAt: `${targetDay}T05:49:00Z`,
            },
          },
        ],
      },
    });
    expect(hkRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, hkRes.data, 'Pair 2 sync');

    const singleCardioLoad = computeCardioSessionLoad(GOLDEN_A_RUN_INPUT, GOLDEN_A_PROFILE).value;
    expect(singleCardioLoad).toBeCloseTo(68.77, 1);

    const loadMergedRes = await apiRequest('GET', '/v1/insights/load-series', {
      token: session.accessToken,
      query: { range: '7d' },
    });
    expect(loadMergedRes.status).toBe(200);
    const loadMerged = assertSchema(
      LoadSeriesResponseSchema,
      loadMergedRes.data,
      'Pair 2 load-series (merged)'
    );
    const mergedRow = loadMerged.series.find((r) => r.localDate === targetDay);
    expect(mergedRow).toBeDefined();
    expect(mergedRow!.cardioLoadAu).toBeCloseTo(singleCardioLoad, 1);
    expect(mergedRow!.totalLoadAu).toBeCloseTo(singleCardioLoad, 1);

    const sessionsMergedRes = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(sessionsMergedRes.status).toBe(200);
    const sessionsMerged = assertSchema(
      SessionPageSchema,
      sessionsMergedRes.data,
      'Pair 2 sessions (merged)'
    );
    expect(sessionsMerged.items).toHaveLength(1);
    expect(sessionsMerged.items[0]!.source).toBe('fit_file');

    const undoRes = await apiRequest('POST', `/v1/sessions/${sessionsMerged.items[0]!.id}/undo-merge`, {
      token: session.accessToken,
    });
    expect(undoRes.status).toBe(200);
    assertSchema(UndoMergeResponseSchema, undoRes.data, 'Pair 2 undo-merge');

    const sessionsSplitRes = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(sessionsSplitRes.status).toBe(200);
    const sessionsSplit = assertSchema(
      SessionPageSchema,
      sessionsSplitRes.data,
      'Pair 2 sessions (restored)'
    );
    expect(sessionsSplit.items).toHaveLength(2);

    // Load MUST be recalculated to include both restored sessions (~2x singleCardioLoad)
    const loadAfterUndoRes = await apiRequest('GET', '/v1/insights/load-series', {
      token: session.accessToken,
      query: { range: '7d' },
    });
    expect(loadAfterUndoRes.status).toBe(200);
    const loadAfterUndo = assertSchema(
      LoadSeriesResponseSchema,
      loadAfterUndoRes.data,
      'Pair 2 load-series (after undo-merge)'
    );
    const restoredRow = loadAfterUndo.series.find((r) => r.localDate === targetDay);
    expect(restoredRow).toBeDefined();
    expect(restoredRow!.cardioLoadAu).toBeCloseTo(singleCardioLoad * 2, 1);
    expect(restoredRow!.totalLoadAu).toBeCloseTo(singleCardioLoad * 2, 1);
  });

  it('Pair 3: Heavy leg session + 10km tempo run within 18h triggers INT_01 danger alert in both engine and /insights/today', async () => {
    const legSets = buildGoldenALegSets();
    const legFatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, GOLDEN_A_PROFILE.bodyweightKg);
    const runFatigue = computeCardioMuscleFatigue(GOLDEN_A_RUN_INPUT, GOLDEN_A_PROFILE);
    const runLoad = computeCardioSessionLoad(GOLDEN_A_RUN_INPUT, GOLDEN_A_PROFILE);
    const ewma = stepEwmaLoad({ prevAtl: 65.53, prevCtl: 48.9, dailyTotalLoadAu: runLoad.value, daysSinceFirstWorkout: 31 });
    const warnings = evaluateInterferenceRules({
      acwrStatus: ewma.status,
      rawAcwr: ewma.rawAcwr,
      last3DaysTotalLoadAu: 88.12 + runLoad.value,
      recentHeavyLowerSession: { hoursAgo: 18, maxQuadOrHamInitialFatigue: legFatigue.fatigueByMuscle.quads ?? 0 },
      highIntensityRun: { hrr: runLoad.breakdown.hrr ?? undefined, distanceKm: 10, intensityFactor: runFatigue.intensityFactor },
    });
    expect(warnings.some((w) => w.ruleId === 'INT_01_LEG_HI_RUN' && w.severity === 'danger')).toBe(true);

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(83001));
    const profilePatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { sex: 'male', currentWeightKg: 75, hrRest: 58, hrMax: 192 },
    });
    expect(profilePatch.status).toBe(200);

    // Wall-clock relative timestamps so live GET /v1/insights/today 24h INT_01 rule fires on any date (B-11)
    const now = Date.now();
    const legEndMs = now - 18 * HOUR_MS;
    const runEndMs = now - 1 * HOUR_MS;

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('p3-leg'),
            clientUpdatedAt: new Date(legEndMs + 60_000).toISOString(),
            payload: {
              clientId: uniqueClientId('p3-leg-s'),
              title: '下肢力量',
              startedAt: new Date(legEndMs - HOUR_MS).toISOString(),
              endedAt: new Date(legEndMs).toISOString(),
              durationMin: 60,
              sessionRpe: 8.5,
              sets: legSets,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('p3-run'),
            clientUpdatedAt: new Date(runEndMs + 60_000).toISOString(),
            payload: {
              ...GOLDEN_A_RUN_INPUT,
              clientId: uniqueClientId('p3-run-s'),
              startedAt: new Date(runEndMs - 48 * 60_000).toISOString(),
              endedAt: new Date(runEndMs).toISOString(),
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Pair 3 sync');

    const todayRes = await apiRequest('GET', '/v1/insights/today', {
      token: session.accessToken,
      query: { view: 'combined' },
    });
    expect(todayRes.status).toBe(200);
    assertRequestId(todayRes, 'Pair 3 GET /v1/insights/today');
    const today = assertSchema(TodayInsightsResponseSchema, todayRes.data, 'Pair 3 today');
    expect(
      today.activeWarnings.some(
        (w) => w.ruleId === 'INT_01_LEG_HI_RUN' && w.severity === 'danger'
      )
    ).toBe(true);
  });

  it('Pair 4: Profile bodyweight update preserves historical bodyweight-session weight_effective_kg snapshot', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(84001));
    const patch80 = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { currentWeightKg: 80 },
    });
    expect(patch80.status).toBe(200);

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('p4-m'),
            clientUpdatedAt: '2026-11-01T10:00:00Z',
            payload: {
              clientId: uniqueClientId('p4-s'),
              title: '自重俯卧撑快照',
              startedAt: '2026-11-01T09:00:00Z',
              endedAt: '2026-11-01T09:30:00Z',
              durationMin: 30,
              sets: [
                {
                  clientId: uniqueClientId('p4-set'),
                  exerciseId: 'push_up',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 0,
                  reps: 15,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const syncParsed = assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Pair 4 sync');
    const serverId = syncParsed.results[0]!.serverId!;
    const expectedOldWeff = computeEffectiveWeight(0, 'bodyweight', 80, 0.65);

    // Now athlete loses 10kg
    const patch70 = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { currentWeightKg: 70 },
    });
    expect(patch70.status).toBe(200);

    const detailRes = await apiRequest('GET', `/v1/sessions/${serverId}`, {
      token: session.accessToken,
    });
    expect(detailRes.status).toBe(200);
    const detail = assertSchema(SessionDetailSchema, detailRes.data, 'Pair 4 session detail');
    expect(detail.strengthSets).toHaveLength(1);
    expect(detail.strengthSets[0]!.weightEffectiveKg).toBeCloseTo(expectedOldWeff, 2);
  });

  it('Pair 5: Custom exercise -> template -> synced session -> muscle volume -> exercise trend chain', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(85001));
    const exRes = await apiRequest<{ id: string }>('POST', '/v1/exercises', {
      token: session.accessToken,
      body: {
        nameZh: '地雷管深蹲',
        nameEn: 'Landmine Squat Custom',
        aliases: ['dlg'],
        category: 'lower',
        equipment: 'barbell',
        mechanics: 'compound',
        isUnilateral: false,
        weightMode: 'total',
        bodyweightFactor: 0,
        primaryMuscles: [{ muscleId: 'quads', weight: 1.0 }],
        secondaryMuscles: [{ muscleId: 'glutes', weight: 0.4 }],
        defaultRestSec: 120,
      },
    });
    expect(exRes.status).toBe(201);
    assertRequestId(exRes, 'Pair 5 POST /v1/exercises');
    const createdEx = assertSchema(ExerciseRecordSchema, exRes.data, 'Pair 5 POST /v1/exercises');
    const exId = createdEx.id;

    const tplRes = await apiRequest('POST', '/v1/templates', {
      token: session.accessToken,
      body: {
        name: '自定义下肢链',
        exercises: [{ exerciseId: exId, orderIndex: 1, targetSets: 3, targetRepMin: 8, targetRepMax: 10, restSec: 120 }],
      },
    });
    expect(tplRes.status).toBe(201);
    const tpl = assertSchema(TemplateRecordSchema, tplRes.data, 'Pair 5 template');
    expect(tpl.exercises.some((e) => e.exerciseId === exId)).toBe(true);

    // Anchor safely at yesterday 12:00-13:00 Asia/Shanghai (04:00-05:00Z UTC) so start & end
    // never straddle midnight / ISO weeks and never fall past Date.now().
    const sessionLocalDate = formatDateInTimeZone(Date.now() - 86_400_000, 'Asia/Shanghai');

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('p5-m'),
            clientUpdatedAt: `${sessionLocalDate}T13:05:00+08:00`,
            payload: {
              clientId: uniqueClientId('p5-s'),
              title: '自定义训练',
              startedAt: `${sessionLocalDate}T12:00:00+08:00`,
              endedAt: `${sessionLocalDate}T13:00:00+08:00`,
              durationMin: 60,
              sets: [{ clientId: uniqueClientId('p5-set'), exerciseId: exId, setIndex: 1, setType: 'working', weightInputKg: 60, reps: 10, isCompleted: true }],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const syncParsed = assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Pair 5 sync');
    const sessionId = syncParsed.results[0]!.serverId!;

    const volRes = await apiRequest('GET', '/v1/insights/muscle-volume', {
      token: session.accessToken,
      query: { week: sessionLocalDate },
    });
    expect(volRes.status).toBe(200);
    const vol = assertSchema(MuscleVolumeResponseSchema, volRes.data, 'Pair 5 muscle-volume');
    const quads = vol.items.find((i) => i.muscleId === 'quads')!;
    expect(quads.strengthEffectiveSets).toBeGreaterThanOrEqual(1);
    expect(quads.topContributors.some((c) => c.sessionId === sessionId)).toBe(true);

    const trendRes = await apiRequest('GET', `/v1/insights/exercises/${exId}/trend`, {
      token: session.accessToken,
      query: { range: '1M' },
    });
    expect(trendRes.status).toBe(200);
    const trend = assertSchema(ExerciseTrendResponseSchema, trendRes.data, 'Pair 5 trend');
    expect(trend.exercise.id).toBe(exId);
    expect(trend.points.length).toBeGreaterThanOrEqual(1);
    expect(trend.points.some((p) => p.sessionId === sessionId)).toBe(true);
  });

  it('Pair 6: Free vs founding_free entitlement contract constants (FREE_TIER_LIMITS & 11 FEATURE_KEYS)', async () => {
    const shared = await loadSharedTypes();
    const limits = requirePublicValue<typeof EXPECTED_FREE_TIER_LIMITS>(
      shared,
      '@forgestride/shared-types',
      'FREE_TIER_LIMITS'
    );
    expect(limits).toEqual(EXPECTED_FREE_TIER_LIMITS);
    for (const key of EXPECTED_FEATURE_KEYS) {
      expect(canAccessFeature('founding_free', key)).toBe(true);
      expect(canAccessFeature('free', key)).toBe(false);
    }
  });

  it('Pair 7: Dark Tactical & Swiss Light token key parity and primary/secondary/muted WCAG >= 4.5:1 readability', () => {
    const tokensSrc = readRepoText('apps', 'mobile', 'src', 'theme', 'tokens.ts');
    const dark = parseTokenObjectFromSource(tokensSrc, 'DARK_TOKENS');
    const light = parseTokenObjectFromSource(tokensSrc, 'LIGHT_TOKENS');

    expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort());
    for (const [mode, palette] of [['dark', dark], ['light', light]] as const) {
      expect(contrastRatio(palette.textPrimary!, palette.bgCanvas!), `${mode} textPrimary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(palette.textSecondary!, palette.bgSurface!), `${mode} textSecondary`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(palette.textMuted!, palette.bgElevated!), `${mode} textMuted on bgElevated`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('Pair 8: Deleting account immediately revokes profile, data/write routes, refresh token, and export', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(88001));
    const delRes = await deleteCurrentUser(session.accessToken);
    expect([200, 204]).toContain(delRes.status);

    for (const [method, path, body] of buildRevokedRouteChecks(uniqueClientId('p8-revoked'))) {
      const res = await apiRequest(method, path, { token: session.accessToken, body });
      expectErrorEnvelope(res, 401, `Pair 8 ${method} ${path} after deletion`);
    }
    expectErrorEnvelope(
      await refreshSession(session.refreshToken),
      401,
      'Pair 8 POST /v1/auth/refresh after deletion'
    );
  });
});
