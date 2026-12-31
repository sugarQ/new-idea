import { describe, expect, it } from 'vitest';
import type { ExerciseDefinition } from '@forgestride/shared-types';
import seedData from '../../../shared-types/data/exercises.seed.json' with { type: 'json' };
import {
  classifyAcwrStatus,
  computeCardioIntensityFactor,
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEffectiveWeight,
  computeEpleyE1RM,
  computeEwmaSeries,
  computeHexagonRadar,
  computeMuscleRecoverySnapshot,
  computeRpeAdjustedE1RM,
  computeRpeMultiplier,
  computeStrengthSessionLoad,
  computeVDOT,
  decodePolyline,
  detectStrengthPRs,
  encodePolyline,
  evaluateInterferenceRules,
  getHeatmapBand,
  interpolateLinear,
  isEligibleForEfPR,
  MUSCLE_METADATA,
  RPE_MULTIPLIER_ANCHORS,
  simplifyTrackDouglasPeucker,
  stepEwmaLoad,
} from '../index';

const exerciseMap = new Map<string, ExerciseDefinition>(
  (seedData as ExerciseDefinition[]).map((ex) => [ex.id, ex])
);

describe('strength edge cases', () => {
  it('excludes warmup sets and reps > 15 from official e1RM and uses default RPEs', () => {
    expect(computeRpeMultiplier('warmup', 10)).toBe(0);
    expect(computeRpeMultiplier('working')).toBe(1.0);
    expect(computeRpeMultiplier('dropset')).toBeCloseTo(1.16, 3);
    expect(computeRpeMultiplier('failure')).toBe(1.2);
    expect(computeEpleyE1RM(100, 1, 'working').value).toBe(100);
    expect(computeEpleyE1RM(100, 16, 'working').value).toBeNull();
    expect(computeEpleyE1RM(100, 5, 'warmup').value).toBeNull();
    expect(computeEffectiveWeight(40, 'assisted', 30, 1.0)).toBe(0);
  });

  it('detects e1rm, max_weight, and session_volume PRs respecting tolerance', () => {
    const prs = detectStrengthPRs(
      [
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 1,
          setType: 'working',
          weightInputKg: 80,
          reps: 5,
          isCompleted: true,
        },
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 2,
          setType: 'working',
          weightInputKg: 85,
          reps: 5,
          isCompleted: true,
        },
      ],
      exerciseMap,
      75,
      {
        barbell_bench_press: { e1rmKg: 99.1, maxWeightKg: 85.0, sessionVolumeKg: 700 },
      }
    );
    expect(prs.map((p) => p.recordType)).toEqual(['session_volume']);
    expect(prs[0]?.value).toBe(825);
  });
});

describe('cardio 4-tier fallback and sport subtypes', () => {
  const maleProfile = { sex: 'male' as const, hrRest: 55, hrMax: 190 };

  it('uses segmented HR samples, Edwards zones, rTSS-lite, and sRPE fallbacks in order', () => {
    const sampled = computeCardioSessionLoad(
      {
        durationMin: 30,
        hrSamples: [
          { hr: 140, durationSec: 900 },
          { hr: 170, durationSec: 900 },
        ],
      },
      maleProfile
    );
    expect(sampled.breakdown.method).toBe('banister_trimp_samples');
    expect(sampled.confidence).toBe('high');

    const edwards = computeCardioSessionLoad(
      {
        durationMin: 50,
        hrZonesSec: { z1: 600, z2: 1200, z3: 600, z4: 600, z5: 0 },
      },
      maleProfile
    );
    expect(edwards.breakdown.method).toBe('edwards_zones');
    expect(edwards.confidence).toBe('high');
    expect(edwards.value).toBeCloseTo((10 + 40 + 30 + 40) * 0.42, 2);

    const rtss = computeCardioSessionLoad(
      { durationMin: 60, distanceM: 12631.58 },
      maleProfile
    );
    expect(rtss.breakdown.method).toBe('rtss_lite');
    expect(rtss.confidence).toBe('medium');
    expect(rtss.value).toBeCloseTo(100, 0);

    const srpe = computeCardioSessionLoad({ durationMin: 40, rpe: 6 }, maleProfile);
    expect(srpe.breakdown.method).toBe('srpe_cardio');
    expect(srpe.confidence).toBe('low');
    expect(srpe.value).toBeCloseTo(40 * 6 * 0.16, 2);
  });

  it('handles cycle, row, hike impact profiles and EF PR eligibility', () => {
    const cycle = computeCardioMuscleFatigue(
      { sportSubtype: 'cycle', durationMin: 60, elevationGainM: 500, avgHr: 145 },
      maleProfile
    );
    expect(cycle.fatigueByMuscle.quads).toBeGreaterThan(0);
    expect(cycle.fatigueByMuscle.tibialis).toBeUndefined();

    const row = computeCardioMuscleFatigue(
      { sportSubtype: 'row', durationMin: 30, avgHr: 160 },
      maleProfile
    );
    expect(row.fatigueByMuscle.lats).toBeGreaterThan(0);
    expect(row.fatigueByMuscle.forearms).toBeGreaterThan(0);

    expect(isEligibleForEfPR(19, 0.65)).toBe(false);
    expect(isEligibleForEfPR(30, 0.85)).toBe(false);
    expect(isEligibleForEfPR(30, 0.65)).toBe(true);
  });
});

describe('recovery decay, ACWR boundaries, and all 5 interference rules', () => {
  it('decays fatigue to exactly 10% residual (90% recovered) after T_rec hours', () => {
    const t0 = Date.parse('2026-11-01T00:00:00Z');
    const snapshot = computeMuscleRecoverySnapshot(
      [
        {
          id: 's1',
          title: 'chest',
          source: 'strength',
          endedAtMs: t0,
          fatigueByMuscle: { chest: 100 },
        },
      ],
      t0 + MUSCLE_METADATA.chest.recoveryHours * 3600 * 1000
    );
    expect(snapshot.chest.residualFatigue).toBeCloseTo(10, 5);
    expect(snapshot.chest.recoveryPct).toBeCloseTo(90, 5);
    expect(snapshot.chest.hoursToReady90).toBe(0);
    expect(getHeatmapBand(90).id).toBe('ready');
    expect(getHeatmapBand(70).id).toBe('good');
    expect(getHeatmapBand(40).id).toBe('fatigued');
    expect(getHeatmapBand(39).id).toBe('depleted');
  });

  it('respects recovery view filter (strength_only vs cardio_only)', () => {
    const now = Date.parse('2026-11-02T00:00:00Z');
    const events = [
      { id: '1', title: 's', source: 'strength' as const, endedAtMs: now, fatigueByMuscle: { quads: 50 } },
      { id: '2', title: 'c', source: 'cardio' as const, endedAtMs: now, fatigueByMuscle: { quads: 30 } },
    ];
    expect(computeMuscleRecoverySnapshot(events, now, 'combined').quads.recoveryPct).toBeCloseTo(20, 2);
    expect(computeMuscleRecoverySnapshot(events, now, 'strength_only').quads.recoveryPct).toBeCloseTo(50, 2);
    expect(computeMuscleRecoverySnapshot(events, now, 'cardio_only').quads.recoveryPct).toBeCloseTo(70, 2);
  });

  it('enforces ACWR CTL floor of 25 and status boundaries', () => {
    expect(stepEwmaLoad({ prevAtl: 0, prevCtl: 0, dailyTotalLoadAu: 40, daysSinceFirstWorkout: 14 }).rawAcwr).toBeCloseTo(10 / 25, 4);
    expect(stepEwmaLoad({ prevAtl: 40, prevCtl: 50, dailyTotalLoadAu: 40, daysSinceFirstWorkout: 20 }).status).toBe('optimal');
    const series = computeEwmaSeries([
      { localDate: '2026-11-01', totalLoadAu: 50, daysSinceFirstWorkout: 13 },
      { localDate: '2026-11-02', totalLoadAu: 50, daysSinceFirstWorkout: 14 },
    ]);
    expect(series[0]?.status).toBe('calibrating');
    expect(series[1]?.status).not.toBe('calibrating');
  });

  it('triggers INT_02, INT_03, INT_04, and INT_05 sorted by severity', () => {
    const warnings = evaluateInterferenceRules({
      acwrStatus: 'danger',
      rawAcwr: 1.56,
      last3DaysTotalLoadAu: 260,
      recentHeavyRunBeforeLegs: {
        hoursAgo: 12,
        baseRunImpact: 160,
        upcomingPrimaryLegSession: true,
      },
      last14DaysCardioRatio: 0.8,
      maxMainLiftE1rmDropPct4w: 4.2,
      hasSameDayDoubleSession: true,
    });
    expect(warnings.map((w) => w.ruleId)).toEqual([
      'INT_02_OVERREACH',
      'INT_03_HI_RUN_BEFORE_LEG',
      'INT_04_CARDIO_CROWDING',
      'INT_05_SAME_DAY_DOUBLE',
    ]);
  });
});

describe('radar edge cases and polyline encoding', () => {
  it('handles missing domains, provisional scoring, balance bonus and penalty', () => {
    expect(computeVDOT(2500, 12)).toBeNull();

    const strengthOnly = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
    });
    expect(strengthOnly.isEligibleForHybridTier).toBe(false);
    expect(strengthOnly.totalScore).toBeNull();

    const provisional = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90, // 70
      bestVdot: 45, // 70
    });
    expect(provisional.isProvisional).toBe(true);
    expect(provisional.balanceModifier).toBe(0);
    expect(provisional.totalScore).toBeCloseTo(70, 2);

    const balanced = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90, // 70
      upperPullE1rmKg: 101.25, // 70
      lowerStrengthE1rmKg: 127.5, // 70
      coreFunctionalTotalKg: 75, // 70
      bestVdot: 45, // 70
      longestRunKm: 21.1, // 75
      weeklyAvgCardioAu: 220, // 70
      bestEfficiencyFactor: 1.5, // 70
    });
    expect(balanced.balanceModifier).toBe(2.0);
    expect(balanced.tier?.id).toBe('platinum');

    const skewed = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 138.75, // 100
      upperPullE1rmKg: 142.5, // 100
      lowerStrengthE1rmKg: 195, // 100
      coreFunctionalTotalKg: 116.25, // 100
      bestVdot: 22, // 0
      longestRunKm: 2, // 0
      weeklyAvgCardioAu: 0, // 0
      bestEfficiencyFactor: 0.9, // 0
    });
    expect(skewed.balanceModifier).toBe(-8.0);
  });

  it('simplifies tracks and round-trips Google precision-5 polylines', () => {
    const line = [
      { lat: 31.2304, lon: 121.4737 },
      { lat: 31.23041, lon: 121.4757 }, // virtually collinear
      { lat: 31.23042, lon: 121.4777 },
      { lat: 31.23342, lon: 121.4777 }, // sharp 90° turn
    ];
    const simplified = simplifyTrackDouglasPeucker(line, 8, 300);
    expect(simplified.length).toBe(3);

    const encoded = encodePolyline(simplified);
    const decoded = decodePolyline(encoded);
    expect(decoded).toHaveLength(simplified.length);
    expect(decoded[0]?.lat).toBeCloseTo(line[0]!.lat, 5);
    expect(decoded[2]?.lon).toBeCloseTo(line[3]!.lon, 5);
  });
});

describe('Tier 5 direct-caller NaN/Infinity/negative guards', () => {
  it('sanitizes strength helpers against NaN, Infinity, and negative durationMin', () => {
    expect(interpolateLinear(Number.NaN, RPE_MULTIPLIER_ANCHORS)).toBe(0.45);
    expect(computeRpeMultiplier('working', Number.NaN)).toBe(1.0);
    expect(computeRpeMultiplier('working', Number.POSITIVE_INFINITY)).toBe(1.0);
    expect(computeRpeAdjustedE1RM(100, 6, Number.NaN, 'working')).toBeNull();
    expect(computeRpeAdjustedE1RM(100, Number.NaN, 8, 'working')).toBeNull();
    expect(computeEpleyE1RM(Number.NaN, 5, 'working').value).toBeNull();

    const negDurLoad = computeStrengthSessionLoad(-30, [], 8);
    expect(negDurLoad.value).toBe(0);
    expect(negDurLoad.breakdown.durationMin).toBe(0);

    const nanLoad = computeStrengthSessionLoad(Number.NaN, [], Number.NaN);
    expect(Number.isFinite(nanLoad.value)).toBe(true);
    expect(nanLoad.value).toBe(0);
  });

  it('sanitizes cardio helpers against NaN/negative HR, zones, and durationMin', () => {
    const profile = { sex: 'male' as const, hrRest: 58, hrMax: 192 };
    expect(computeCardioIntensityFactor(Number.NaN)).toBeCloseTo(1.12, 4);
    expect(computeCardioIntensityFactor(undefined, Number.NaN)).toBeCloseTo(1.12, 4);

    const badAvgHrFallback = computeCardioSessionLoad(
      { durationMin: 30, avgHr: Number.NaN, distanceM: 5000 },
      profile
    );
    expect(badAvgHrFallback.breakdown.method).toBe('rtss_lite');
    expect(badAvgHrFallback.value).toBeGreaterThan(0);

    const badSamplesFallback = computeCardioSessionLoad(
      {
        durationMin: 30,
        hrSamples: [{ hr: 150, durationSec: -120 }],
        rpe: 6,
      },
      profile
    );
    expect(badSamplesFallback.breakdown.method).toBe('srpe_cardio');
    expect(badSamplesFallback.value).toBeCloseTo(30 * 6 * 0.16, 2);

    const negZones = computeCardioSessionLoad(
      {
        durationMin: 20,
        hrZonesSec: { z1: -600, z2: 600, z3: Number.NaN, z4: 0, z5: 0 },
      },
      profile
    );
    expect(negZones.breakdown.method).toBe('edwards_zones');
    expect(negZones.value).toBeCloseTo(20 * 0.42, 2);

    const negDur = computeCardioSessionLoad({ durationMin: -20, rpe: 8 }, profile);
    expect(negDur.value).toBe(0);
  });

  it('sanitizes hybrid-load ACWR/EWMA/interference and computeVDOT against invalid inputs', () => {
    expect(classifyAcwrStatus(Number.NaN, 30)).toBe('calibrating');
    expect(classifyAcwrStatus(Number.POSITIVE_INFINITY, 30)).toBe('calibrating');
    expect(classifyAcwrStatus(-0.5, 30)).toBe('calibrating');

    const badEwma = stepEwmaLoad({
      prevAtl: Number.NaN,
      prevCtl: Number.NEGATIVE_INFINITY,
      dailyTotalLoadAu: Number.NaN,
      daysSinceFirstWorkout: 30,
    });
    expect(Number.isFinite(badEwma.atl)).toBe(true);
    expect(Number.isFinite(badEwma.ctl)).toBe(true);
    expect(badEwma.atl).toBe(0);
    expect(badEwma.ctl).toBe(0);

    const futureWarnings = evaluateInterferenceRules({
      acwrStatus: 'optimal',
      rawAcwr: 1.1,
      last3DaysTotalLoadAu: 150,
      recentHeavyLowerSession: { hoursAgo: -5, maxQuadOrHamInitialFatigue: 80 },
      highIntensityRun: { hrr: 0.85 },
      recentHeavyRunBeforeLegs: {
        hoursAgo: -2,
        baseRunImpact: 180,
        upcomingPrimaryLegSession: true,
      },
    });
    expect(futureWarnings).toEqual([]);

    expect(computeVDOT(Number.NaN, 20)).toBeNull();
    expect(computeVDOT(5000, Number.POSITIVE_INFINITY)).toBeNull();
    expect(computeVDOT(3000, 10_000)).toBeNull();
  });
});

