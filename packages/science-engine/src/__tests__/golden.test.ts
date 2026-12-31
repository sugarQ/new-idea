import { describe, expect, it } from 'vitest';
import type { ExerciseDefinition, StrengthSetInput } from '@forgestride/shared-types';
import seedData from '../../../shared-types/data/exercises.seed.json' with { type: 'json' };
import {
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEffectiveWeight,
  computeEfficiencyFactor,
  computeEpleyE1RM,
  computeHexagonRadar,
  computeMuscleRecoverySnapshot,
  computeRpeAdjustedE1RM,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  computeVDOT,
  evaluateInterferenceRules,
  stepEwmaLoad,
} from '../index';

const exerciseMap = new Map<string, ExerciseDefinition>(
  (seedData as ExerciseDefinition[]).map((ex) => [ex.id, ex])
);

const HOUR_MS = 3600 * 1000;

describe('Golden Fixture A — 75kg male hybrid athlete (interference alert)', () => {
  const profile = {
    sex: 'male' as const,
    bodyweightKg: 75,
    hrRest: 58,
    hrMax: 192,
  };

  const legSets: StrengthSetInput[] = [
    ...Array.from({ length: 4 }, (_, i) => ({
      exerciseId: 'barbell_back_squat',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 100,
      reps: 6,
      rpe: 8.5,
      isCompleted: true,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      exerciseId: 'barbell_rdl',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 80,
      reps: 8,
      rpe: 8.0,
      isCompleted: true,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      exerciseId: 'leg_press',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 180,
      reps: 10,
      rpe: 9.0,
      isCompleted: true,
    })),
  ];

  it('reproduces Wednesday strength metrics, fatigue, load, and EWMA ACWR', () => {
    expect(computeEpleyE1RM(100, 6, 'working').value).toBeCloseTo(120.0, 2);
    expect(computeRpeAdjustedE1RM(100, 6, 8.5, 'working')).toBeCloseTo(125.0, 2);
    expect(computeEpleyE1RM(80, 8, 'working').value).toBeCloseTo(101.33, 2);
    expect(computeEpleyE1RM(180, 10, 'working').value).toBeCloseTo(240.0, 2);

    const strFatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, profile.bodyweightKg);
    expect(strFatigue.totalEffectiveSets).toBeCloseTo(11.6, 2);
    expect(strFatigue.effectiveSetsByMuscle.quads).toBeCloseTo(7.6, 2);
    expect(strFatigue.effectiveSetsByMuscle.glutes).toBeCloseTo(7.8, 2);
    expect(strFatigue.effectiveSetsByMuscle.hamstrings).toBeCloseTo(5.27, 2);
    expect(strFatigue.effectiveSetsByMuscle.adductors).toBeCloseTo(2.7, 2);
    expect(strFatigue.effectiveSetsByMuscle.abs).toBeCloseTo(1.27, 2);

    expect(strFatigue.fatigueByMuscle.quads).toBeCloseTo(78.13, 1);
    expect(strFatigue.fatigueByMuscle.glutes).toBeCloseTo(78.99, 1);
    expect(strFatigue.fatigueByMuscle.hamstrings).toBeCloseTo(65.16, 1);
    expect(strFatigue.fatigueByMuscle.adductors).toBeCloseTo(44.84, 1);
    expect(strFatigue.fatigueByMuscle.abs).toBeCloseTo(24.41, 1);

    const strLoad = computeStrengthSessionLoad(60, legSets, 8.5);
    expect(strLoad.value).toBeCloseTo(88.12, 2);

    const wedEwma = stepEwmaLoad({
      prevAtl: 58.0,
      prevCtl: 46.0,
      dailyTotalLoadAu: strLoad.value,
      daysSinceFirstWorkout: 30,
    });
    expect(wedEwma.atl).toBeCloseTo(65.53, 2);
    expect(wedEwma.ctl).toBeCloseTo(48.9, 1);
    expect(wedEwma.rawAcwr).toBeCloseTo(1.34, 2);
    expect(wedEwma.status).toBe('caution');
  });

  it('reproduces Thursday pre-run recovery, 10km tempo run, post-run recovery, and INT_01 danger alert', () => {
    const wedEndMs = Date.parse('2026-11-04T11:00:00Z');
    const thuRunMs = wedEndMs + 18 * HOUR_MS;
    const strFatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, profile.bodyweightKg);

    const preRun = computeMuscleRecoverySnapshot(
      [
        {
          id: 'wed-legs',
          title: '下肢力量课',
          source: 'strength',
          endedAtMs: wedEndMs,
          fatigueByMuscle: strFatigue.fatigueByMuscle,
        },
      ],
      thuRunMs
    );
    expect(preRun.quads.recoveryPct).toBeCloseTo(56.06, 1);
    expect(preRun.quads.band.id).toBe('fatigued');
    expect(preRun.glutes.recoveryPct).toBeCloseTo(55.58, 1);
    expect(preRun.hamstrings.recoveryPct).toBeCloseTo(63.36, 1);
    expect(preRun.adductors.recoveryPct).toBeCloseTo(81.09, 1);
    expect(preRun.abs.recoveryPct).toBeCloseTo(89.71, 1);

    const runInput = {
      sportSubtype: 'run' as const,
      durationMin: 48,
      distanceM: 10000,
      elevationGainM: 80,
      avgHr: 162,
    };
    const cardioLoad = computeCardioSessionLoad(runInput, profile);
    expect(cardioLoad.confidence).toBe('high');
    expect(cardioLoad.breakdown.hrr).toBeCloseTo(0.7761, 4);
    expect(cardioLoad.breakdown.trimpScore).toBeCloseTo(105.81, 1);
    expect(cardioLoad.value).toBeCloseTo(68.77, 1);

    const wedEwma = stepEwmaLoad({
      prevAtl: 58.0,
      prevCtl: 46.0,
      dailyTotalLoadAu: computeStrengthSessionLoad(60, legSets, 8.5).value,
      daysSinceFirstWorkout: 30,
    });
    const thuEwma = stepEwmaLoad({
      prevAtl: wedEwma.atl,
      prevCtl: wedEwma.ctl,
      dailyTotalLoadAu: cardioLoad.value,
      daysSinceFirstWorkout: 31,
    });
    expect(thuEwma.atl).toBeCloseTo(66.34, 1);
    expect(thuEwma.ctl).toBeCloseTo(50.28, 1);
    expect(thuEwma.rawAcwr).toBeCloseTo(1.32, 2);
    expect(thuEwma.status).toBe('caution');

    const runFatigue = computeCardioMuscleFatigue(runInput, profile);
    expect(runFatigue.intensityFactor).toBe(1.25);
    expect(runFatigue.baseImpact).toBeCloseTo(183.4, 1);

    const postRun = computeMuscleRecoverySnapshot(
      [
        {
          id: 'wed-legs',
          title: '下肢力量课',
          source: 'strength',
          endedAtMs: wedEndMs,
          fatigueByMuscle: strFatigue.fatigueByMuscle,
        },
        {
          id: 'thu-tempo',
          title: '10km 节奏跑',
          source: 'cardio',
          endedAtMs: thuRunMs,
          fatigueByMuscle: runFatigue.fatigueByMuscle,
        },
      ],
      thuRunMs
    );
    expect(postRun.calves.recoveryPct).toBeCloseTo(44.98, 1);
    expect(postRun.quads.recoveryPct).toBeCloseTo(10.21, 1);
    expect(postRun.quads.band.id).toBe('depleted');
    expect(postRun.hamstrings.recoveryPct).toBeCloseTo(26.68, 1);
    expect(postRun.glutes.recoveryPct).toBeCloseTo(28.07, 1);
    expect(postRun.tibialis.recoveryPct).toBeCloseTo(81.66, 1);

    const warnings = evaluateInterferenceRules({
      acwrStatus: thuEwma.status,
      rawAcwr: thuEwma.rawAcwr,
      last3DaysTotalLoadAu: 88.12 + 68.77,
      recentHeavyLowerSession: {
        hoursAgo: 18,
        maxQuadOrHamInitialFatigue: Math.max(
          strFatigue.fatigueByMuscle.quads ?? 0,
          strFatigue.fatigueByMuscle.hamstrings ?? 0
        ),
      },
      highIntensityRun: {
        hrr: cardioLoad.breakdown.hrr ?? undefined,
        distanceKm: 10,
        intensityFactor: runFatigue.intensityFactor,
      },
    });
    expect(warnings.some((w) => w.ruleId === 'INT_01_LEG_HI_RUN' && w.severity === 'danger')).toBe(true);
  });

  it('reproduces Golden A Hexagon Radar score (62.93, Gold)', () => {
    const vdot = computeVDOT(10000, 48);
    expect(vdot).toBeCloseTo(41.97, 2);

    const ef = computeEfficiencyFactor(10000, 48, 162);
    expect(ef).toBeCloseTo(1.286, 3);

    const radar = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      upperPullE1rmKg: 97.5,
      lowerStrengthE1rmKg: 120,
      coreFunctionalTotalKg: 65,
      bestVdot: vdot!,
      longestRunKm: 14,
      weeklyAvgCardioAu: 185,
      bestEfficiencyFactor: ef!,
    });
    expect(radar.axisScores.upper_push).toBeCloseTo(70.0, 2);
    expect(radar.axisScores.upper_pull).toBeCloseTo(65.0, 2);
    expect(radar.axisScores.lower_strength).toBeCloseTo(64.29, 2);
    expect(radar.axisScores.core_functional).toBeCloseTo(59.33, 2);
    expect(radar.axisScores.aerobic_speed).toBeCloseTo(61.35, 2);
    expect(radar.axisScores.aerobic_endurance).toBeCloseTo(57.64, 2);
    expect(radar.balanceModifier).toBe(0);
    expect(radar.totalScore).toBeCloseTo(62.93, 2);
    expect(radar.tier?.id).toBe('gold');
    expect(radar.tier?.nameZh).toBe('黄金');
    expect(radar.isProvisional).toBe(false);
  });
});

describe('Golden Fixture B — 55kg female hybrid athlete (cold start + green light)', () => {
  const profile = {
    sex: 'female' as const,
    bodyweightKg: 55,
    hrRest: 62,
    hrMax: 194,
  };

  const upperSets: StrengthSetInput[] = [
    ...Array.from({ length: 3 }, (_, i) => ({
      exerciseId: 'incline_db_press',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 10,
      reps: 10,
      rpe: 7.5,
      isCompleted: true,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      exerciseId: 'assisted_pull_up',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 15,
      reps: 8,
      rpe: 8.0,
      isCompleted: true,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      exerciseId: 'push_up',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 0,
      reps: 12,
      rpe: 7.0,
      isCompleted: true,
    })),
  ];

  it('reproduces female W_eff, e1RM, upper fatigue, 5km Z2 easy run, and calibrating status', () => {
    const inclineW = computeEffectiveWeight(10, 'per_hand', 55, 0);
    const assistedW = computeEffectiveWeight(15, 'assisted', 55, 1.0);
    const pushUpW = computeEffectiveWeight(0, 'bodyweight', 55, 0.65);

    expect(inclineW).toBe(20);
    expect(assistedW).toBe(40);
    expect(pushUpW).toBeCloseTo(35.75, 2);

    expect(computeEpleyE1RM(inclineW, 10, 'working').value).toBeCloseTo(26.67, 2);
    expect(computeEpleyE1RM(assistedW, 8, 'working').value).toBeCloseTo(50.67, 2);
    expect(computeEpleyE1RM(pushUpW, 12, 'working').value).toBeCloseTo(50.05, 2);

    const strLoad = computeStrengthSessionLoad(45, upperSets, 7.5);
    expect(strLoad.breakdown.totalEffectiveSets).toBeCloseTo(8.325, 3);
    expect(strLoad.value).toBeCloseTo(60.39, 2);

    const strFatigue = computeStrengthMuscleFatigue(upperSets, exerciseMap, profile.bodyweightKg);
    const t0 = Date.parse('2026-11-01T10:00:00Z');
    const t20 = t0 + 20 * HOUR_MS;
    const preRun = computeMuscleRecoverySnapshot(
      [
        {
          id: 'upper-b',
          title: '上肢推拉',
          source: 'strength',
          endedAtMs: t0,
          fatigueByMuscle: strFatigue.fatigueByMuscle,
        },
      ],
      t20
    );
    expect(preRun.chest.recoveryPct).toBeCloseTo(65.43, 1);
    expect(preRun.lats.recoveryPct).toBeCloseTo(76.2, 1);
    expect(preRun.front_delts.recoveryPct).toBeCloseTo(84.25, 1);
    expect(preRun.triceps.recoveryPct).toBeCloseTo(88.51, 1);
    expect(preRun.biceps.recoveryPct).toBeCloseTo(91.3, 1);

    const runInput = {
      sportSubtype: 'run' as const,
      durationMin: 35,
      distanceM: 5000,
      elevationGainM: 20,
      avgHr: 142,
    };
    const cardioLoad = computeCardioSessionLoad(runInput, profile);
    expect(cardioLoad.breakdown.hrr).toBeCloseTo(0.6061, 4);
    expect(cardioLoad.breakdown.trimpScore).toBeCloseTo(37.35, 1);
    expect(cardioLoad.value).toBeCloseTo(29.14, 1);
    expect(computeEfficiencyFactor(5000, 35, 142)).toBeCloseTo(1.006, 3);
    expect(computeVDOT(5000, 35)).toBeCloseTo(25.57, 2);

    const runFatigue = computeCardioMuscleFatigue(runInput, profile);
    expect(runFatigue.baseImpact).toBeCloseTo(60.21, 1);
    expect(100 - (runFatigue.fatigueByMuscle.calves ?? 0)).toBeCloseTo(81.94, 1);
    expect(100 - (runFatigue.fatigueByMuscle.quads ?? 0)).toBeCloseTo(84.95, 1);
    expect(100 - (runFatigue.fatigueByMuscle.hamstrings ?? 0)).toBeCloseTo(87.96, 1);

    const ewma = stepEwmaLoad({
      prevAtl: 20,
      prevCtl: 15,
      dailyTotalLoadAu: cardioLoad.value,
      daysSinceFirstWorkout: 6,
    });
    expect(ewma.status).toBe('calibrating');
    expect(ewma.acwrDisplay).toBeNull();

    const warnings = evaluateInterferenceRules({
      acwrStatus: ewma.status,
      rawAcwr: ewma.rawAcwr,
      last3DaysTotalLoadAu: 90,
      recentHeavyLowerSession: {
        hoursAgo: 20,
        maxQuadOrHamInitialFatigue: 0,
      },
      highIntensityRun: {
        hrr: cardioLoad.breakdown.hrr ?? undefined,
        distanceKm: 5,
        intensityFactor: runFatigue.intensityFactor,
      },
    });
    expect(warnings).toHaveLength(0);
  });
});
