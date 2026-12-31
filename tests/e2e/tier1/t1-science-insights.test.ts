import { describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import {
  ExerciseTrendResponseSchema,
  HexagonInsightsResponseSchema,
  LoadSeriesResponseSchema,
  MUSCLE_IDS,
  MuscleVolumeResponseSchema,
  PersonalRecordTypeSchema,
  PrArchiveResponseSchema,
  RADAR_AXES,
  SyncMutationsResponseSchema,
  TIER_IDS,
  TodayInsightsResponseSchema,
  UuidSchema,
  type ExerciseDefinition,
} from '@forgestride/shared-types';
import {
  MUSCLE_METADATA,
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEfficiencyFactor,
  computeHexagonRadar,
  computeMuscleRecoverySnapshot,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  computeVDOT,
  evaluateInterferenceRules,
  getHeatmapBand,
  resolveTier,
  stepEwmaLoad,
} from '@forgestride/science-engine';
import { apiRequest, assertRequestId, assertSchema } from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import { loadScienceEngine, requirePublicFn } from '../helpers/public-exports';
import {
  listFilesRecursive,
  readRepoFileByAbsPath,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import {
  EXPECTED_RECORD_TYPES,
  GOLDEN_A_PROFILE,
  GOLDEN_A_RUN_INPUT,
  buildExerciseMap,
  buildGoldenALegSets,
  formatDateInTimeZone,
  uniqueClientId,
} from '../helpers/test-data';

const exerciseMap = buildExerciseMap(seedData as ExerciseDefinition[]);

describe('Tier 1 — Science Engine, Heatmap, Load, Interference, Radar & PRs (F-36..F-54)', () => {
  it('[F-36] MUSCLE_METADATA covers all 18 anatomical muscles with front/back/both views and mobile SVG binds them', () => {
    expect(MUSCLE_IDS).toHaveLength(18);
    for (const id of MUSCLE_IDS) {
      const meta = MUSCLE_METADATA[id];
      expect(meta.recoveryHours).toBeGreaterThan(0);
      expect(meta.tauHours).toBeCloseTo(meta.recoveryHours / Math.LN10, 6);
      expect(['front', 'back', 'both']).toContain(meta.view);
    }
    expect(MUSCLE_METADATA.side_delts.view).toBe('both');
    expect(MUSCLE_METADATA.forearms.view).toBe('both');

    const componentFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'components'));
    const heatmapFile = componentFiles.find((f) => f.toLowerCase().includes('heatmap'));
    expect(heatmapFile, 'Missing MuscleHeatmapSvg component (pending M6)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(heatmapFile!), heatmapFile!);
    for (const id of MUSCLE_IDS) {
      expect(src, `Heatmap SVG missing muscle id "${id}"`).toContain(id);
    }
  });

  it('[F-37] GET /v1/insights/today supports combined, strength_only, and cardio_only heatmap views with distinct recovery maps', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(37001));
    const profilePatch = await apiRequest('PATCH', '/v1/users/me', {
      token: session.accessToken,
      body: { sex: 'male', currentWeightKg: 75, hrRest: 58, hrMax: 192 },
    });
    expect(profilePatch.status).toBe(200);

    // Relative to Date.now() so 14d decay & 24h rules always observe both sessions
    const now = Date.now();
    const legEndMs = now - 18 * 3600_000;
    const runEndMs = now - 1 * 3600_000;

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('f37-str'),
            clientUpdatedAt: new Date(legEndMs + 60_000).toISOString(),
            payload: {
              clientId: uniqueClientId('f37-str-s'),
              title: '下肢力量课',
              startedAt: new Date(legEndMs - 3600_000).toISOString(),
              endedAt: new Date(legEndMs).toISOString(),
              durationMin: 60,
              sessionRpe: 8.5,
              sets: buildGoldenALegSets(),
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('f37-run'),
            clientUpdatedAt: new Date(runEndMs + 60_000).toISOString(),
            payload: {
              ...GOLDEN_A_RUN_INPUT,
              clientId: uniqueClientId('f37-run-s'),
              startedAt: new Date(runEndMs - 48 * 60_000).toISOString(),
              endedAt: new Date(runEndMs).toISOString(),
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'POST /v1/sync/mutations ([F-37])');

    const results: Record<
      'combined' | 'strength_only' | 'cardio_only',
      ReturnType<typeof TodayInsightsResponseSchema.parse>
    > = {} as never;
    for (const view of ['combined', 'strength_only', 'cardio_only'] as const) {
      const res = await apiRequest('GET', '/v1/insights/today', {
        token: session.accessToken,
        query: { view },
      });
      expect(res.status).toBe(200);
      assertRequestId(res, `GET /v1/insights/today?view=${view}`);
      const parsed = assertSchema(
        TodayInsightsResponseSchema,
        res.data,
        `GET /v1/insights/today?view=${view}`
      );
      expect(parsed.view).toBe(view);
      results[view] = parsed;
    }

    // Running taxes tibialis; Golden A leg strength exercises do not.
    expect(results.strength_only.recoveryByMuscle.tibialis.recoveryPct).toBe(100);
    expect(results.cardio_only.recoveryByMuscle.tibialis.recoveryPct).toBeLessThan(100);
    expect(results.combined.recoveryByMuscle.quads.recoveryPct).toBeLessThan(
      results.strength_only.recoveryByMuscle.quads.recoveryPct
    );
    expect(results.combined.recoveryByMuscle.quads.recoveryPct).toBeLessThan(
      results.cardio_only.recoveryByMuscle.quads.recoveryPct
    );
  });

  it.each([
    { subtype: 'run', expectedBase: 147, expectedTopMuscle: 'calves', expectedShare: 0.3 },
    { subtype: 'cycle', expectedBase: 47.25, expectedTopMuscle: 'quads', expectedShare: 0.5 },
    { subtype: 'row', expectedBase: 126, expectedTopMuscle: 'quads', expectedShare: 0.25 },
    { subtype: 'hike', expectedBase: 39.375, expectedTopMuscle: 'calves', expectedShare: 0.3 },
    { subtype: 'hyrox', expectedBase: 94.5, expectedTopMuscle: 'quads', expectedShare: 0.25 },
    { subtype: 'swim', expectedBase: 89.25, expectedTopMuscle: 'lats', expectedShare: 0.3 },
    { subtype: 'elliptical', expectedBase: 68.25, expectedTopMuscle: 'quads', expectedShare: 0.35 },
  ])('[F-38] Cardio muscle fatigue allocation for $subtype (60m, HRR=0.75, γ=1.05)', ({ subtype, expectedBase, expectedTopMuscle, expectedShare }) => {
    const result = computeCardioMuscleFatigue(
      {
        sportSubtype: subtype as 'run',
        durationMin: 60,
        avgHr: 158.5, // HRR = (158.5-58)/(192-58) = 0.75
      },
      GOLDEN_A_PROFILE
    );
    expect(result.intensityFactor).toBe(1.05);
    expect(result.baseImpact).toBeCloseTo(expectedBase, 2);
    const totalAllocated = Object.values(result.fatigueByMuscle).reduce(
      (sum, v) => sum + (v ?? 0),
      0
    );
    expect(totalAllocated).toBeCloseTo(expectedBase, 2);
    const muscleVal = result.fatigueByMuscle[expectedTopMuscle as keyof typeof result.fatigueByMuscle];
    expect(muscleVal).toBeCloseTo(expectedBase * expectedShare, 2);
  });

  it('[F-39] 14d exponential decay recovery, 4-band colors, and hoursToReady90 (>0 at t=0 and t=18h)', () => {
    const nowMs = Date.parse('2026-11-10T12:00:00Z');
    const hourMs = 3600 * 1000;
    const snap = computeMuscleRecoverySnapshot(
      [
        {
          id: 'fresh-ham',
          title: '硬拉 t=0',
          source: 'strength',
          endedAtMs: nowMs,
          fatigueByMuscle: { hamstrings: 100 },
        },
        {
          id: 'mid-glutes',
          title: '臀推 t=18h',
          source: 'strength',
          endedAtMs: nowMs - 18 * hourMs,
          fatigueByMuscle: { glutes: 100 },
        },
        {
          id: 'recent-quad',
          title: '深蹲 t=72h',
          source: 'strength',
          endedAtMs: nowMs - 72 * hourMs, // exact T_rec for large muscle quads
          fatigueByMuscle: { quads: 100 },
        },
        {
          id: 'expired-chest',
          title: '两周前卧推',
          source: 'strength',
          endedAtMs: nowMs - 14.1 * 24 * hourMs,
          fatigueByMuscle: { chest: 100 },
        },
      ],
      nowMs
    );
    expect(snap.hamstrings.hoursToReady90).toBeCloseTo(72, 2);
    expect(snap.glutes.hoursToReady90).toBeCloseTo(54, 2);
    expect(snap.quads.residualFatigue).toBeCloseTo(10, 4);
    expect(snap.quads.recoveryPct).toBeCloseTo(90, 4);
    expect(snap.quads.hoursToReady90).toBe(0);
    expect(snap.quads.band.id).toBe('ready');
    expect(snap.chest.residualFatigue).toBe(0);
    expect(snap.chest.recoveryPct).toBe(100);

    expect(getHeatmapBand(90).id).toBe('ready');
    expect(getHeatmapBand(70).id).toBe('good');
    expect(getHeatmapBand(40).id).toBe('fatigued');
    expect(getHeatmapBand(39.9).id).toBe('depleted');
  });

  it('[F-40][F-53] computeWeeklyMuscleVolume returns MEV/MAV/MRV, zoneStatus, formulaId, cardioEquivSets=round1(sum/20), and sorted top 3 contributors', async () => {
    const engine = await loadScienceEngine();
    const computeWeeklyMuscleVolume = requirePublicFn<
      (
        events: ReadonlyArray<Record<string, unknown>>,
        options?: { weekStartMs?: number; weekEndMs?: number }
      ) => Array<Record<string, unknown>>
    >(engine, '@forgestride/science-engine', 'computeWeeklyMuscleVolume');

    const items = computeWeeklyMuscleVolume(
      [
        {
          sessionId: 'c4',
          title: 'Easy Run',
          sessionType: 'cardio',
          startedAt: '2026-11-05T09:00:00Z',
          cardioImpactByMuscle: { quads: 10, calves: 10 },
        },
        {
          sessionId: 'c2',
          title: 'Leg Press',
          sessionType: 'strength',
          startedAt: '2026-11-04T10:00:00Z',
          effectiveSetsByMuscle: { quads: 4 },
        },
        {
          sessionId: 'c1',
          title: 'Squat',
          sessionType: 'strength',
          startedAt: '2026-11-04T09:00:00Z',
          effectiveSetsByMuscle: { quads: 6, calves: 4 },
        },
        {
          sessionId: 'c3',
          title: 'Tempo Run',
          sessionType: 'cardio',
          startedAt: '2026-11-05T08:00:00Z',
          cardioImpactByMuscle: { quads: 30, calves: 23 },
        },
      ],
      {
        weekStartMs: Date.parse('2026-11-02T00:00:00Z'),
        weekEndMs: Date.parse('2026-11-09T00:00:00Z'),
      }
    );
    expect(items).toHaveLength(18);
    const byMuscle = new Map(items.map((item) => [String(item.muscleId), item]));
    const quads = byMuscle.get('quads')!;
    expect(quads.strengthEffectiveSets).toBe(10);
    expect(quads.cardioEquivSets).toBe(2.0);
    expect(quads.totalEquivSets).toBe(12.0);
    expect(quads.mev).toBe(MUSCLE_METADATA.quads.mev);
    expect(quads.mavMin).toBe(MUSCLE_METADATA.quads.mavMin);
    expect(quads.mavMax).toBe(MUSCLE_METADATA.quads.mavMax);
    expect(quads.mrv).toBe(MUSCLE_METADATA.quads.mrv);
    expect(quads.formulaId).toBe('CARDIO_EQUIV_SETS_V1');
    expect(quads.zoneStatus).toBe('optimal');

    const top = quads.topContributors as Array<{ sessionId: string; totalEquivSets: number }>;
    expect(top).toHaveLength(3);
    expect(top[0]!.totalEquivSets).toBeGreaterThanOrEqual(top[1]!.totalEquivSets);
    expect(top[1]!.totalEquivSets).toBeGreaterThanOrEqual(top[2]!.totalEquivSets);
    expect(top.map((c) => c.sessionId)).toEqual(['c1', 'c2', 'c3']);
    expect(top.some((c) => c.sessionId === 'c4')).toBe(false);

    const calves = byMuscle.get('calves')!;
    expect(calves.strengthEffectiveSets).toBe(4);
    expect(calves.cardioEquivSets).toBe(1.7); // round1(33/20 = 1.65 -> 1.7)
    expect(calves.formulaId).toBe('CARDIO_EQUIV_SETS_V1');
  });

  it('[F-41] Strength load AU and 4-tier cardio load chain (Banister samples -> avg -> Edwards -> rTSS-lite -> sRPE)', () => {
    const strLoad = computeStrengthSessionLoad(60, buildGoldenALegSets(), 8.5);
    expect(strLoad.value).toBeCloseTo(88.12, 2);

    const t1Samples = computeCardioSessionLoad(
      { durationMin: 30, hrSamples: [{ hr: 160, durationSec: 1800 }] },
      GOLDEN_A_PROFILE
    );
    expect(t1Samples.breakdown.method).toBe('banister_trimp_samples');
    expect(t1Samples.confidence).toBe('high');
    expect(t1Samples.value).toBeCloseTo(40.97, 2);

    const t1Avg = computeCardioSessionLoad({ durationMin: 48, avgHr: 162 }, GOLDEN_A_PROFILE);
    expect(t1Avg.breakdown.method).toBe('banister_trimp_avg');
    expect(t1Avg.value).toBeCloseTo(68.77, 1);

    const t1Edwards = computeCardioSessionLoad(
      { durationMin: 50, hrZonesSec: { z1: 600, z2: 1200, z3: 600, z4: 600, z5: 0 } },
      GOLDEN_A_PROFILE
    );
    expect(t1Edwards.breakdown.method).toBe('edwards_zones');
    expect(t1Edwards.breakdown.trimpScore).toBeCloseTo(120, 4);
    expect(t1Edwards.value).toBeCloseTo(50.4, 4);

    const t2Rtss = computeCardioSessionLoad({ durationMin: 48, distanceM: 10_000 }, GOLDEN_A_PROFILE);
    expect(t2Rtss.breakdown.method).toBe('rtss_lite');
    expect(t2Rtss.confidence).toBe('medium');
    expect(t2Rtss.value).toBeCloseTo(78.34, 2);

    const t3Srpe = computeCardioSessionLoad({ durationMin: 60 }, GOLDEN_A_PROFILE);
    expect(t3Srpe.breakdown.method).toBe('srpe_cardio');
    expect(t3Srpe.confidence).toBe('low');
    expect(t3Srpe.value).toBeCloseTo(62.4, 4); // 60 * 6.5 * 0.16
  });

  it.each(['7d', '28d', '90d'] as const)('[F-42] GET /v1/insights/load-series?range=%s validates LoadSeriesResponseSchema, non-empty series, and strict chronological order', async (range) => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(42001));
    const sessionLocalDate = formatDateInTimeZone(Date.now() - 86_400_000, 'Asia/Shanghai');
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId(`f42-${range}`),
            clientUpdatedAt: `${sessionLocalDate}T13:05:00+08:00`,
            payload: {
              clientId: uniqueClientId(`f42-s-${range}`),
              title: '负荷序列验证课',
              startedAt: `${sessionLocalDate}T12:00:00+08:00`,
              endedAt: `${sessionLocalDate}T13:00:00+08:00`,
              durationMin: 60,
              sessionRpe: 8,
              sets: [
                {
                  clientId: uniqueClientId(`f42-set-${range}`),
                  exerciseId: 'barbell_back_squat',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 100,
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
    assertSchema(SyncMutationsResponseSchema, syncRes.data, `POST /v1/sync/mutations ([F-42] ${range})`);

    const res = await apiRequest('GET', '/v1/insights/load-series', {
      token: session.accessToken,
      query: { range },
    });
    expect(res.status).toBe(200);
    assertRequestId(res, `GET /v1/insights/load-series?range=${range}`);
    const body = assertSchema(
      LoadSeriesResponseSchema,
      res.data,
      `GET /v1/insights/load-series?range=${range}`
    );
    expect(body.range).toBe(range);
    expect(body.series.length).toBeGreaterThanOrEqual(1);
    expect(body.series.some((p) => p.localDate === sessionLocalDate)).toBe(true);
    for (let i = 1; i < body.series.length; i++) {
      expect(
        body.series[i]!.localDate > body.series[i - 1]!.localDate,
        `Expected strictly ascending dates without duplicates: ${body.series[i - 1]!.localDate} vs ${body.series[i]!.localDate}`
      ).toBe(true);
    }
  });

  it('[F-43] EWMA ACWR calibrating guard suppresses status before day 14 and classifies after day 14', () => {
    const day6 = stepEwmaLoad({ prevAtl: 20, prevCtl: 15, dailyTotalLoadAu: 40, daysSinceFirstWorkout: 6 });
    expect(day6.status).toBe('calibrating');
    expect(day6.acwrDisplay).toBeNull();

    const day30 = stepEwmaLoad({ prevAtl: 58, prevCtl: 46, dailyTotalLoadAu: 88.12, daysSinceFirstWorkout: 30 });
    expect(day30.status).toBe('caution');
    expect(day30.acwrDisplay).not.toBeNull();
    expect(day30.rawAcwr).toBeCloseTo(1.34, 2);
  });

  it('[F-44][F-45] evaluateInterferenceRules emits all 5 rules sorted danger -> caution -> info', () => {
    const warnings = evaluateInterferenceRules({
      acwrStatus: 'danger',
      rawAcwr: 1.55,
      last3DaysTotalLoadAu: 260,
      recentHeavyLowerSession: { hoursAgo: 18, maxQuadOrHamInitialFatigue: 78 },
      highIntensityRun: { hrr: 0.78, distanceKm: 10, intensityFactor: 1.25 },
      recentHeavyRunBeforeLegs: { hoursAgo: 12, baseRunImpact: 160, upcomingPrimaryLegSession: true },
      last14DaysCardioRatio: 0.8,
      maxMainLiftE1rmDropPct4w: 4.0,
      hasSameDayDoubleSession: true,
    });
    expect(warnings.map((w) => w.ruleId)).toEqual([
      'INT_01_LEG_HI_RUN',
      'INT_02_OVERREACH',
      'INT_03_HI_RUN_BEFORE_LEG',
      'INT_04_CARDIO_CROWDING',
      'INT_05_SAME_DAY_DOUBLE',
    ]);
    expect(warnings[0]!.severity).toBe('danger');
    expect(warnings[1]!.severity).toBe('danger');
    expect(warnings[2]!.severity).toBe('caution');
    expect(warnings[3]!.severity).toBe('caution');
    expect(warnings[4]!.severity).toBe('info');
    expect(warnings[4]!.adviceZh).toMatch(/6h|6 小时|间隔/);
  });

  it('[F-46] Daniels/Gilbert VDOT matches Golden A (41.97) and Golden B (25.57)', () => {
    expect(computeVDOT(10_000, 48)).toBeCloseTo(41.97, 2);
    expect(computeVDOT(5_000, 35)).toBeCloseTo(25.57, 2);
    expect(computeEfficiencyFactor(10_000, 48, 162)).toBeCloseTo(1.286, 3);
  });

  it('[F-47][F-48][F-49] Hexagon radar 6-axis scoring, balance modifier, 7 tiers, and progressive unlock', () => {
    expect(RADAR_AXES).toHaveLength(6);
    expect(TIER_IDS).toHaveLength(7);

    const full = computeHexagonRadar({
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
    expect(full.isProvisional).toBe(false);
    expect(full.totalScore).toBeCloseTo(62.93, 2);
    expect(full.tier?.id).toBe('gold');
    expect(resolveTier(62.93).id).toBe('gold');

    const provisional = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      bestVdot: 42,
    });
    expect(provisional.isProvisional).toBe(true);
    expect(provisional.isEligibleForHybridTier).toBe(true);
    expect(provisional.missingAxes).toHaveLength(4);

    const strengthOnly = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      lowerStrengthE1rmKg: 120,
    });
    expect(strengthOnly.isEligibleForHybridTier).toBe(false);
    expect(strengthOnly.tier).toBeNull();
  });

  it('[F-50] GET /v1/insights/hexagon validates HexagonInsightsResponseSchema with diagnosis and 2-3 promotion targets', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(50002));
    const res = await apiRequest('GET', '/v1/insights/hexagon', {
      token: session.accessToken,
    });
    expect(res.status).toBe(200);
    assertRequestId(res, 'GET /v1/insights/hexagon');
    const body = assertSchema(
      HexagonInsightsResponseSchema,
      res.data,
      'GET /v1/insights/hexagon'
    );
    const unlocked = body.radar.unlockedAxes;
    const missing = body.radar.missingAxes;
    const unlockedSet = new Set(unlocked);
    const missingSet = new Set(missing);
    expect(unlockedSet.size, 'unlockedAxes must not contain duplicates').toBe(unlocked.length);
    expect(missingSet.size, 'missingAxes must not contain duplicates').toBe(missing.length);
    expect(
      unlocked.every((axis) => !missingSet.has(axis)),
      'unlockedAxes and missingAxes must be disjoint'
    ).toBe(true);
    const union = new Set([...unlocked, ...missing]);
    expect(union.size).toBe(RADAR_AXES.length);
    for (const axis of RADAR_AXES) {
      expect(union.has(axis), `Axis "${axis}" missing from unlocked ∪ missing`).toBe(true);
    }
    expect(
      body.imbalanceDiagnosisZh.trim().length,
      'imbalanceDiagnosisZh must be non-trivial diagnosis text (>= 6 chars)'
    ).toBeGreaterThanOrEqual(6);
    expect(body.promotionTargets.length).toBeGreaterThanOrEqual(2);
    expect(body.promotionTargets.length).toBeLessThanOrEqual(3);
    for (const target of body.promotionTargets) {
      expect(
        target.actionZh.trim().length,
        `promotionTargets[${target.axis}].actionZh must be non-trivial (>= 6 chars)`
      ).toBeGreaterThanOrEqual(6);
    }
  });

  it('[F-51] detectCardioPRs detects cardio_5k, cardio_10k, cardio_half (±0.5%) and cardio_ef with exact sources/values', async () => {
    const engine = await loadScienceEngine();
    const detectCardioPRs = requirePublicFn<
      (
        candidate: Record<string, unknown>,
        priorBests?: Record<string, unknown>
      ) => Array<{
        recordType: string;
        value: number;
        previousValue?: number | null;
        source?: string;
      }>
    >(engine, '@forgestride/science-engine', 'detectCardioPRs');

    const candidates = [
      {
        sportSubtype: 'run',
        distanceM: 5000,
        durationMin: 24,
        avgHr: 155,
        hrr: 0.72,
      },
      {
        sportSubtype: 'run',
        distanceM: 10020,
        durationMin: 48,
        avgHr: 162,
        hrr: 0.77,
      },
      {
        sportSubtype: 'run',
        distanceM: 21097.5,
        durationMin: 110,
        avgHr: 158,
        hrr: 0.74,
      },
    ];
    const prs = candidates.flatMap((candidate) => detectCardioPRs(candidate, {}));
    const types = new Set(prs.map((p) => p.recordType));
    for (const expected of ['cardio_5k', 'cardio_10k', 'cardio_half', 'cardio_ef']) {
      expect(types.has(expected), `Missing cardio PR type "${expected}"`).toBe(true);
    }

    const pr5k = prs.find((p) => p.recordType === 'cardio_5k');
    const pr10k = prs.find((p) => p.recordType === 'cardio_10k');
    const prHalf = prs.find((p) => p.recordType === 'cardio_half');
    const efPrs = prs.filter((p) => p.recordType === 'cardio_ef');
    expect(pr5k?.value).toBeCloseTo(1440, 3);
    expect(pr5k?.source).toBe('whole_run');
    expect(pr5k?.previousValue).toBeNull();
    expect(pr10k?.value).toBeCloseTo(2880, 3);
    expect(pr10k?.source).toBe('whole_run');
    expect(pr10k?.previousValue).toBeNull();
    expect(prHalf?.value).toBeCloseTo(6600, 3);
    expect(prHalf?.source).toBe('whole_run');
    expect(prHalf?.previousValue).toBeNull();
    expect(efPrs.length).toBeGreaterThanOrEqual(1);
    expect(efPrs.every((p) => p.source === 'session_ef')).toBe(true);
    expect(Math.max(...efPrs.map((p) => p.value))).toBeCloseTo(5000 / 24 / 155, 6);

    // track_window extraction (slow 1km warmup, fast 5km in 1200s, cool down 1km)
    const trackPrs = detectCardioPRs(
      {
        sportSubtype: 'run',
        durationMin: 40,
        distanceM: 7000,
        trackPoints: [
          { distanceM: 0, elapsedSec: 0 },
          { distanceM: 1000, elapsedSec: 600 },
          { distanceM: 6000, elapsedSec: 1800 },
          { distanceM: 7000, elapsedSec: 2400 },
        ],
      },
      { cardio5kSec: 1205 }
    );
    expect(trackPrs).toHaveLength(1);
    expect(trackPrs[0]?.recordType).toBe('cardio_5k');
    expect(trackPrs[0]?.value).toBeCloseTo(1200, 3);
    expect(trackPrs[0]?.previousValue).toBe(1205);
    expect(trackPrs[0]?.source).toBe('track_window');

    // splits fallback (contiguous 1km splits, no trackPoints)
    const splitPrs = detectCardioPRs(
      {
        sportSubtype: 'run',
        durationMin: 26,
        distanceM: 6000,
        splits: [
          { km: 1, distanceM: 1000, durationSec: 360, paceSecPerKm: 360 },
          { km: 2, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
          { km: 3, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
          { km: 4, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
          { km: 5, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
          { km: 6, distanceM: 1000, durationSec: 240, paceSecPerKm: 240 },
        ],
      },
      {}
    );
    expect(splitPrs).toHaveLength(1);
    expect(splitPrs[0]?.recordType).toBe('cardio_5k');
    expect(splitPrs[0]?.value).toBeCloseTo(1200, 3);
    expect(splitPrs[0]?.previousValue).toBeNull();
    expect(splitPrs[0]?.source).toBe('splits');

    expect(EXPECTED_RECORD_TYPES).toHaveLength(7);
  });

  it('[F-52][F-54] Single-exercise trend (slug & UUID), PR archive, and session-week muscle-volume match Golden A values', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(52001));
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

    // Anchor safely at yesterday 12:00-13:00 Asia/Shanghai (04:00-05:00Z UTC) so both
    // Asia/Shanghai and UTC agree on the exact same calendar day & ISO week, never past now.
    const sessionLocalDate = formatDateInTimeZone(Date.now() - 86_400_000, 'Asia/Shanghai');
    const legSets = buildGoldenALegSets();
    const expectedFatigue = computeStrengthMuscleFatigue(
      legSets,
      exerciseMap,
      GOLDEN_A_PROFILE.bodyweightKg
    );
    const expectedQuadsEffectiveSets = expectedFatigue.effectiveSetsByMuscle.quads!;

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('m-trend'),
            clientUpdatedAt: `${sessionLocalDate}T13:05:00+08:00`,
            payload: {
              clientId: uniqueClientId('trend-s'),
              title: '深蹲趋势测试',
              startedAt: `${sessionLocalDate}T12:00:00+08:00`,
              endedAt: `${sessionLocalDate}T13:00:00+08:00`,
              durationMin: 60,
              sessionRpe: 8.5,
              sets: legSets,
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    const syncParsed = assertSchema(
      SyncMutationsResponseSchema,
      syncRes.data,
      'POST /v1/sync/mutations ([F-52])'
    );
    const sessionServerId = syncParsed.results[0]?.serverId;
    expect(sessionServerId).toBeTruthy();

    // Query trend by slug
    const trendSlugRes = await apiRequest('GET', '/v1/insights/exercises/barbell_back_squat/trend', {
      token: session.accessToken,
      query: { range: '3M' },
    });
    expect(trendSlugRes.status).toBe(200);
    assertRequestId(trendSlugRes, 'GET /v1/insights/exercises/barbell_back_squat/trend');
    const trendSlug = assertSchema(
      ExerciseTrendResponseSchema,
      trendSlugRes.data,
      'GET /v1/insights/exercises/barbell_back_squat/trend'
    );
    expect(trendSlug.exercise.slug).toBe('barbell_back_squat');
    expect(trendSlug.points.length).toBeGreaterThanOrEqual(1);
    const squatPoint = trendSlug.points.find((p) => p.sessionId === sessionServerId);
    expect(squatPoint, `Missing trend point for sessionId ${sessionServerId}`).toBeDefined();
    expect(squatPoint!.bestE1rmKg).toBeCloseTo(120, 2);
    expect(squatPoint!.maxWeightKg).toBe(100);
    expect(squatPoint!.sessionVolumeKg).toBeCloseTo(2400, 2);
    expect(squatPoint!.sets).toHaveLength(4);
    const squatUuid = assertSchema(UuidSchema, trendSlug.exercise.id, 'barbell_back_squat UUID');

    // Query trend by UUID — must return equivalent exercise & points
    const trendUuidRes = await apiRequest('GET', `/v1/insights/exercises/${squatUuid}/trend`, {
      token: session.accessToken,
      query: { range: '3M' },
    });
    expect(trendUuidRes.status).toBe(200);
    const trendUuid = assertSchema(
      ExerciseTrendResponseSchema,
      trendUuidRes.data,
      'GET /v1/insights/exercises/:uuid/trend'
    );
    expect(trendUuid.exercise.id).toBe(squatUuid);
    expect(trendUuid.points).toHaveLength(trendSlug.points.length);

    // PR archive: locked { current, history } shape + exact Golden A squat e1RM PR (~120)
    const prsRes = await apiRequest('GET', '/v1/insights/prs', { token: session.accessToken });
    expect(prsRes.status).toBe(200);
    assertRequestId(prsRes, 'GET /v1/insights/prs');
    const prsBody = assertSchema(PrArchiveResponseSchema, prsRes.data, 'GET /v1/insights/prs');
    expect(prsBody.current.length).toBeGreaterThan(0);
    for (const pr of [...prsBody.current, ...prsBody.history]) {
      expect(PersonalRecordTypeSchema.safeParse(pr.recordType).success).toBe(true);
      expect(pr.value).toBeGreaterThan(0);
    }
    const squatE1rmPr = prsBody.current.find(
      (pr) => pr.recordType === 'e1rm' && pr.exerciseId === squatUuid
    );
    expect(squatE1rmPr, 'Missing current barbell_back_squat e1rm PR').toBeDefined();
    expect(squatE1rmPr!.value).toBeCloseTo(120, 2);

    // Session-week muscle volume (avoids Monday midnight rollover vs week=current)
    const volRes = await apiRequest('GET', '/v1/insights/muscle-volume', {
      token: session.accessToken,
      query: { week: sessionLocalDate },
    });
    expect(volRes.status).toBe(200);
    assertRequestId(volRes, 'GET /v1/insights/muscle-volume');
    const volBody = assertSchema(
      MuscleVolumeResponseSchema,
      volRes.data,
      'GET /v1/insights/muscle-volume'
    );
    expect(volBody.items).toHaveLength(18);
    const quadsVol = volBody.items.find((i) => i.muscleId === 'quads');
    expect(quadsVol).toBeDefined();
    expect(quadsVol!.strengthEffectiveSets).toBeCloseTo(expectedQuadsEffectiveSets, 1);
    expect(quadsVol!.formulaId).toBe('CARDIO_EQUIV_SETS_V1');
  });
});
