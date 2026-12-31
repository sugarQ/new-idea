import {
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEfficiencyFactor,
  computeHexagonRadar,
  computeMuscleRecoverySnapshot,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  computeVDOT,
  evaluateInterferenceRules,
  stepEwmaLoad,
} from '@forgestride/science-engine';
import type { ExerciseDefinition, StrengthSetInput } from '@forgestride/shared-types';
import seedData from '@forgestride/shared-types/exercises.seed.json';

export const SEED_EXERCISES = seedData as ExerciseDefinition[];

const exerciseMap = new Map<string, ExerciseDefinition>(
  SEED_EXERCISES.map((ex) => [ex.id, ex])
);

const HOUR_MS = 3600 * 1000;

export function buildGoldenDemoSnapshot() {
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

  const wedEndMs = Date.parse('2026-11-04T11:00:00Z');
  const thuRunMs = wedEndMs + 18 * HOUR_MS;

  const strFatigue = computeStrengthMuscleFatigue(legSets, exerciseMap, profile.bodyweightKg);
  const strLoad = computeStrengthSessionLoad(60, legSets, 8.5);
  const wedEwma = stepEwmaLoad({
    prevAtl: 58.0,
    prevCtl: 46.0,
    dailyTotalLoadAu: strLoad.value,
    daysSinceFirstWorkout: 30,
  });

  const runInput = {
    sportSubtype: 'run' as const,
    durationMin: 48,
    distanceM: 10000,
    elevationGainM: 80,
    avgHr: 162,
  };
  const cardioLoad = computeCardioSessionLoad(runInput, profile);
  const cardioFatigue = computeCardioMuscleFatigue(runInput, profile);

  const thuEwma = stepEwmaLoad({
    prevAtl: wedEwma.atl,
    prevCtl: wedEwma.ctl,
    dailyTotalLoadAu: cardioLoad.value,
    daysSinceFirstWorkout: 31,
  });

  const recovery = computeMuscleRecoverySnapshot(
    [
      {
        id: 'wed-legs',
        title: '下肢力量课（深蹲+RDL+腿举）',
        source: 'strength',
        endedAtMs: wedEndMs,
        fatigueByMuscle: strFatigue.fatigueByMuscle,
      },
      {
        id: 'thu-tempo',
        title: '10km 节奏跑',
        source: 'cardio',
        endedAtMs: thuRunMs,
        fatigueByMuscle: cardioFatigue.fatigueByMuscle,
      },
    ],
    thuRunMs
  );

  const warnings = evaluateInterferenceRules({
    acwrStatus: thuEwma.status,
    rawAcwr: thuEwma.rawAcwr,
    last3DaysTotalLoadAu: strLoad.value + cardioLoad.value,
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
      intensityFactor: cardioFatigue.intensityFactor,
    },
  });

  const vdot = computeVDOT(10000, 48) ?? 0;
  const ef = computeEfficiencyFactor(10000, 48, 162) ?? 0;
  const radar = computeHexagonRadar({
    sex: 'male',
    bodyweightKg: 75,
    upperPushE1rmKg: 90,
    upperPullE1rmKg: 97.5,
    lowerStrengthE1rmKg: 120,
    coreFunctionalTotalKg: 65,
    bestVdot: vdot,
    longestRunKm: 14,
    weeklyAvgCardioAu: 185,
    bestEfficiencyFactor: ef,
  });

  return {
    strLoad,
    cardioLoad,
    ewma: thuEwma,
    recovery,
    warnings,
    radar,
    vdot,
    ef,
  };
}

export const GOLDEN_DEMO = buildGoldenDemoSnapshot();
