import { describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import {
  ExerciseRecordSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  TodayInsightsResponseSchema,
  createCursorPageSchema,
  type ExerciseDefinition,
  type StrengthSetInput,
} from '@forgestride/shared-types';
import {
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEffectiveWeight,
  computeEfficiencyFactor,
  computeEpleyE1RM,
  computeHexagonRadar,
  computeMuscleRecoverySnapshot,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  computeVDOT,
  evaluateInterferenceRules,
  stepEwmaLoad,
} from '@forgestride/science-engine';
import { apiRequest, assertRequestId, assertSchema } from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import {
  GOLDEN_A_PROFILE,
  GOLDEN_A_RUN_INPUT,
  GOLDEN_B_PROFILE,
  GOLDEN_B_RUN_INPUT,
  buildExerciseMap,
  buildGoldenALegSets,
  buildGoldenBUpperSets,
  uniqueClientId,
} from '../helpers/test-data';

const exerciseMap = buildExerciseMap(seedData as ExerciseDefinition[]);
const HOUR_MS = 3600 * 1000;

describe('Tier 4 — Real-World Athlete Scenarios (1–3: Golden A, Golden B, HYROX Prep)', () => {
  it('Scenario 1: Golden A — 75kg male hybrid athlete week (Wed legs -> Thu 10km tempo -> INT_01 danger -> Gold 62.93)', async () => {
    const legSets = buildGoldenALegSets();
    const strFatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, GOLDEN_A_PROFILE.bodyweightKg);
    const strLoad = computeStrengthSessionLoad(60, legSets, 8.5);
    const cardioLoad = computeCardioSessionLoad(GOLDEN_A_RUN_INPUT, GOLDEN_A_PROFILE);
    const runFatigue = computeCardioMuscleFatigue(GOLDEN_A_RUN_INPUT, GOLDEN_A_PROFILE);

    expect(strLoad.value).toBeCloseTo(88.12, 2);
    expect(cardioLoad.value).toBeCloseTo(68.77, 1);

    // Pure-engine check uses deterministic reference timestamps
    const wedEndMs = Date.parse('2026-11-04T11:00:00Z');
    const thuRunMs = wedEndMs + 18 * HOUR_MS;
    const postRun = computeMuscleRecoverySnapshot(
      [
        { id: 'wed', title: '下肢力量课', source: 'strength', endedAtMs: wedEndMs, fatigueByMuscle: strFatigue.fatigueByMuscle },
        { id: 'thu', title: '10km 节奏跑', source: 'cardio', endedAtMs: thuRunMs, fatigueByMuscle: runFatigue.fatigueByMuscle },
      ],
      thuRunMs
    );
    expect(postRun.quads.recoveryPct).toBeCloseTo(10.21, 1);
    expect(postRun.quads.band.id).toBe('depleted');

    const wedEwma = stepEwmaLoad({ prevAtl: 58, prevCtl: 46, dailyTotalLoadAu: strLoad.value, daysSinceFirstWorkout: 30 });
    const thuEwma = stepEwmaLoad({ prevAtl: wedEwma.atl, prevCtl: wedEwma.ctl, dailyTotalLoadAu: cardioLoad.value, daysSinceFirstWorkout: 31 });
    expect(thuEwma.status).toBe('caution');

    const warnings = evaluateInterferenceRules({
      acwrStatus: thuEwma.status,
      rawAcwr: thuEwma.rawAcwr,
      last3DaysTotalLoadAu: strLoad.value + cardioLoad.value,
      recentHeavyLowerSession: { hoursAgo: 18, maxQuadOrHamInitialFatigue: strFatigue.fatigueByMuscle.quads ?? 0 },
      highIntensityRun: { hrr: cardioLoad.breakdown.hrr ?? undefined, distanceKm: 10, intensityFactor: runFatigue.intensityFactor },
    });
    expect(warnings.some((w) => w.ruleId === 'INT_01_LEG_HI_RUN' && w.severity === 'danger')).toBe(true);

    const radar = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      upperPullE1rmKg: 97.5,
      lowerStrengthE1rmKg: 120,
      coreFunctionalTotalKg: 65,
      bestVdot: computeVDOT(10_000, 48)!,
      longestRunKm: 14,
      weeklyAvgCardioAu: 185,
      bestEfficiencyFactor: computeEfficiencyFactor(10_000, 48, 162)!,
    });
    expect(radar.totalScore).toBeCloseTo(62.93, 2);
    expect(radar.tier?.id).toBe('gold');

    // Full live API replay — wall-clock relative timestamps so 24h INT_01 rule fires on any date (B-11)
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(91001));
    const profilePatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { sex: 'male', currentWeightKg: 75, hrRest: 58, hrMax: 192 },
    });
    expect(profilePatch.status).toBe(200);

    const now = Date.now();
    const liveLegEndMs = now - 18 * HOUR_MS;
    const liveRunEndMs = now - 1 * HOUR_MS;

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('sc1-str'),
            clientUpdatedAt: new Date(liveLegEndMs + 60_000).toISOString(),
            payload: {
              clientId: uniqueClientId('sc1-str-s'),
              title: '下肢力量课',
              startedAt: new Date(liveLegEndMs - HOUR_MS).toISOString(),
              endedAt: new Date(liveLegEndMs).toISOString(),
              durationMin: 60,
              sessionRpe: 8.5,
              sets: legSets,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('sc1-run'),
            clientUpdatedAt: new Date(liveRunEndMs + 60_000).toISOString(),
            payload: {
              ...GOLDEN_A_RUN_INPUT,
              clientId: uniqueClientId('sc1-run-s'),
              startedAt: new Date(liveRunEndMs - 48 * 60_000).toISOString(),
              endedAt: new Date(liveRunEndMs).toISOString(),
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Scenario 1 sync');

    const todayRes = await apiRequest('GET', '/v1/insights/today', {
      token: session.accessToken,
    });
    expect(todayRes.status).toBe(200);
    assertRequestId(todayRes, 'Scenario 1 GET /v1/insights/today');
    const today = assertSchema(TodayInsightsResponseSchema, todayRes.data, 'Scenario 1 today');
    expect(
      today.activeWarnings.some(
        (w) => w.ruleId === 'INT_01_LEG_HI_RUN' && w.severity === 'danger'
      )
    ).toBe(true);
  });

  it('Scenario 2: Golden B — 55kg female beginner cold-start week (day 6 calibrating, green light, 0 warnings)', () => {
    const upperSets = buildGoldenBUpperSets();
    expect(computeEffectiveWeight(10, 'per_hand', 55, 0)).toBe(20);
    expect(computeEffectiveWeight(15, 'assisted', 55, 1.0)).toBe(40);
    expect(computeEffectiveWeight(0, 'bodyweight', 55, 0.65)).toBeCloseTo(35.75, 2);

    const strLoad = computeStrengthSessionLoad(45, upperSets, 7.5);
    expect(strLoad.value).toBeCloseTo(60.39, 2);

    const strFatigue = computeStrengthMuscleFatigue(upperSets, exerciseMap, GOLDEN_B_PROFILE.bodyweightKg);
    const t0 = Date.parse('2026-11-01T10:00:00Z');
    const preRun = computeMuscleRecoverySnapshot(
      [{ id: 'b-upper', title: '上肢推拉', source: 'strength', endedAtMs: t0, fatigueByMuscle: strFatigue.fatigueByMuscle }],
      t0 + 20 * HOUR_MS
    );
    expect(preRun.chest.recoveryPct).toBeCloseTo(65.43, 1);
    expect(preRun.lats.recoveryPct).toBeCloseTo(76.2, 1);

    const runLoad = computeCardioSessionLoad(GOLDEN_B_RUN_INPUT, GOLDEN_B_PROFILE);
    expect(runLoad.value).toBeCloseTo(29.14, 1);
    expect(computeVDOT(5000, 35)).toBeCloseTo(25.57, 2);

    const ewma = stepEwmaLoad({ prevAtl: 20, prevCtl: 15, dailyTotalLoadAu: runLoad.value, daysSinceFirstWorkout: 6 });
    expect(ewma.status).toBe('calibrating');
    expect(ewma.acwrDisplay).toBeNull();

    const warnings = evaluateInterferenceRules({
      acwrStatus: ewma.status,
      rawAcwr: ewma.rawAcwr,
      last3DaysTotalLoadAu: 90,
      recentHeavyLowerSession: { hoursAgo: 20, maxQuadOrHamInitialFatigue: 0 },
      highIntensityRun: { hrr: runLoad.breakdown.hrr ?? undefined, distanceKm: 5, intensityFactor: 0.85 },
    });
    expect(warnings).toHaveLength(0);
  });

  it('Scenario 3: HYROX station prep week (farmers_carry, sled_push, wall_ball + hyrox cardio subtype)', async () => {
    const hyroxSets: StrengthSetInput[] = [
      { exerciseId: 'farmers_carry', setIndex: 1, setType: 'working', weightInputKg: 32.5, reps: 1, rpe: 8.5, isCompleted: true },
      { exerciseId: 'sled_push', setIndex: 1, setType: 'working', weightInputKg: 102, reps: 1, rpe: 9, isCompleted: true },
      { exerciseId: 'wall_ball', setIndex: 1, setType: 'working', weightInputKg: 6, reps: 15, rpe: 8.5, isCompleted: true },
    ];
    const carryDef = exerciseMap.get('farmers_carry')!;
    const carryWeff = computeEffectiveWeight(32.5, carryDef.weightMode, 75, carryDef.bodyweightFactor);
    expect(carryWeff).toBe(65);
    expect(computeEpleyE1RM(6, 15, 'working').value).toBeCloseTo(9, 4);

    const hyroxCardio = computeCardioMuscleFatigue(
      { sportSubtype: 'hyrox', durationMin: 50, avgHr: 168 },
      GOLDEN_A_PROFILE
    );
    expect(hyroxCardio.baseImpact).toBeGreaterThan(70);

    const { session } = await loginWithSmsMock(makeUniqueCnPhone(93001));
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('sc3-str'),
            clientUpdatedAt: '2026-11-06T10:00:00Z',
            payload: {
              clientId: uniqueClientId('sc3-str-s'),
              title: 'HYROX 站台专项',
              startedAt: '2026-11-06T09:00:00Z',
              endedAt: '2026-11-06T09:50:00Z',
              durationMin: 50,
              sets: hyroxSets,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('sc3-hyx'),
            clientUpdatedAt: '2026-11-07T08:00:00Z',
            payload: {
              clientId: uniqueClientId('sc3-hyx-s'),
              title: 'HYROX 模拟赛',
              sportSubtype: 'hyrox',
              source: 'manual',
              startedAt: '2026-11-07T07:00:00Z',
              endedAt: '2026-11-07T07:50:00Z',
              durationMin: 50,
              avgHr: 168,
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const parsed = assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Scenario 3 sync');
    expect(parsed.results.every((r) => r.status === 'accepted')).toBe(true);
    const strServerId = parsed.results[0]?.serverId;
    const hyxServerId = parsed.results[1]?.serverId;
    expect(strServerId).toBeTruthy();
    expect(hyxServerId).toBeTruthy();

    const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);
    const listRes = await apiRequest('GET', '/v1/sessions', { token: session.accessToken });
    expect(listRes.status).toBe(200);
    assertRequestId(listRes, 'Scenario 3 GET /v1/sessions');
    const page = assertSchema(SessionPageSchema, listRes.data, 'Scenario 3 GET /v1/sessions');
    expect(page.items.some((s) => s.id === strServerId && s.sessionType === 'strength')).toBe(true);
    expect(
      page.items.some(
        (s) => s.id === hyxServerId && s.sessionType === 'cardio' && s.sportSubtype === 'hyrox'
      )
    ).toBe(true);

    const exListRes = await apiRequest('GET', '/v1/exercises', { token: session.accessToken });
    expect(exListRes.status).toBe(200);
    const rawEx = Array.isArray(exListRes.data)
      ? exListRes.data
      : (exListRes.data as { items?: unknown[] })?.items;
    expect(Array.isArray(rawEx)).toBe(true);
    const catalog = (rawEx as unknown[]).map((item, idx) =>
      assertSchema(ExerciseRecordSchema, item, `Scenario 3 exercises[${idx}]`)
    );
    const slugToId = new Map(catalog.filter((e) => e.slug).map((e) => [e.slug!, e.id]));

    const strDetailRes = await apiRequest('GET', `/v1/sessions/${strServerId}`, {
      token: session.accessToken,
    });
    expect(strDetailRes.status).toBe(200);
    const strDetail = assertSchema(SessionDetailSchema, strDetailRes.data, 'Scenario 3 strength detail');
    expect(strDetail.strengthSets).toHaveLength(3);
    const persistedExIds = new Set(strDetail.strengthSets.map((s) => s.exerciseId));
    for (const slug of ['farmers_carry', 'sled_push', 'wall_ball'] as const) {
      const expectedId = slugToId.get(slug);
      expect(expectedId, `Missing built-in exercise "${slug}" in GET /v1/exercises`).toBeTruthy();
      expect(persistedExIds.has(expectedId!), `Missing "${slug}" set in persisted strength session`).toBe(true);
    }

    const hyxDetailRes = await apiRequest('GET', `/v1/sessions/${hyxServerId}`, {
      token: session.accessToken,
    });
    expect(hyxDetailRes.status).toBe(200);
    const hyxDetail = assertSchema(SessionDetailSchema, hyxDetailRes.data, 'Scenario 3 hyrox cardio detail');
    expect(hyxDetail.sessionType).toBe('cardio');
    expect(hyxDetail.sportSubtype).toBe('hyrox');
    expect(hyxDetail.durationSec).toBe(3000);
  });
});
