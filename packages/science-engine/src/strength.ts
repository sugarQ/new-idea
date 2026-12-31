import type {
  ExerciseDefinition,
  MuscleId,
  SetType,
  StrengthSetInput,
  WeightMode,
} from '@forgestride/shared-types';
import { MUSCLE_METADATA } from './muscles';
import type { MuscleFatigueMap, TraceableResult } from './types';

export const RPE_MULTIPLIER_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [5.0, 0.45],
  [6.0, 0.65],
  [7.0, 0.85],
  [8.0, 1.0],
  [9.0, 1.12],
  [10.0, 1.2],
];

const PR_E1RM_TOLERANCE_KG = 0.1;

export function interpolateLinear(
  value: number,
  anchors: ReadonlyArray<readonly [number, number]>
): number {
  const first = anchors[0];
  const last = anchors[anchors.length - 1];
  if (!first || !last) return 0;
  if (value <= first[0]) return first[1];
  if (value >= last[0]) return last[1];

  for (let i = 0; i < anchors.length - 1; i++) {
    const p0 = anchors[i];
    const p1 = anchors[i + 1];
    if (!p0 || !p1) continue;
    if (value >= p0[0] && value <= p1[0]) {
      const ratio = (value - p0[0]) / (p1[0] - p0[0]);
      return p0[1] + ratio * (p1[1] - p0[1]);
    }
  }
  return last[1];
}

export function computeEffectiveWeight(
  weightInputKg: number,
  weightMode: WeightMode,
  bodyweightKg: number,
  bodyweightFactor: number
): number {
  switch (weightMode) {
    case 'total':
      return weightInputKg;
    case 'per_hand':
      return 2 * weightInputKg;
    case 'bodyweight':
      return bodyweightKg * bodyweightFactor;
    case 'bodyweight_added':
      return bodyweightKg * bodyweightFactor + weightInputKg;
    case 'assisted':
      return Math.max(0, bodyweightKg * bodyweightFactor - weightInputKg);
  }
}

export function computeSetVolume(weightEffectiveKg: number, reps: number): number {
  return weightEffectiveKg * reps;
}

export function computeEpleyE1RM(
  weightEffectiveKg: number,
  reps: number,
  setType: SetType
): TraceableResult<number | null, {
  weightEffectiveKg: number;
  reps: number;
  setType: SetType;
  eligible: boolean;
}> {
  const eligible = setType === 'working' && reps >= 1 && reps <= 15 && weightEffectiveKg >= 0;
  if (!eligible) {
    return {
      value: null,
      formulaId: 'EPLEY_1RM_V1',
      formulaText: '仅 working 组且 1 ≤ reps ≤ 15 计入官方 e1RM',
      confidence: 'high',
      breakdown: { weightEffectiveKg, reps, setType, eligible: false },
    };
  }

  const value = reps === 1 ? weightEffectiveKg : weightEffectiveKg * (1 + reps / 30);
  return {
    value,
    formulaId: 'EPLEY_1RM_V1',
    formulaText: 'e1RM = W_eff × (1 + reps / 30)  (reps = 1 时等于 W_eff)',
    confidence: 'high',
    breakdown: { weightEffectiveKg, reps, setType, eligible: true },
  };
}

export function computeRpeAdjustedE1RM(
  weightEffectiveKg: number,
  reps: number,
  rpe: number,
  setType: SetType
): number | null {
  if (setType !== 'working' || reps < 1 || reps > 15 || rpe < 6 || rpe > 10) {
    return null;
  }
  const effectiveReps = Math.min(15, reps + (10 - rpe));
  return weightEffectiveKg * (1 + effectiveReps / 30);
}

export function getDefaultRpeForSetType(setType: SetType): number {
  switch (setType) {
    case 'warmup':
      return 0;
    case 'working':
      return 8.0;
    case 'dropset':
      return 9.5;
    case 'failure':
      return 10.0;
  }
}

export function computeRpeMultiplier(setType: SetType, rpe?: number): number {
  if (setType === 'warmup') {
    return 0;
  }
  const effectiveRpe = rpe ?? getDefaultRpeForSetType(setType);
  return interpolateLinear(effectiveRpe, RPE_MULTIPLIER_ANCHORS);
}

export interface StrengthMuscleFatigueResult {
  effectiveSetsByMuscle: MuscleFatigueMap;
  fatigueByMuscle: MuscleFatigueMap;
  totalEffectiveSets: number;
  breakdown: Record<MuscleId, { effectiveSets: number; saturationK: number; fatigue: number }>;
}

export function computeStrengthMuscleFatigue(
  sets: ReadonlyArray<StrengthSetInput>,
  exerciseMap: ReadonlyMap<string, ExerciseDefinition>,
  _bodyweightKg: number
): StrengthMuscleFatigueResult {
  const effectiveSetsByMuscle: MuscleFatigueMap = {};
  let totalEffectiveSets = 0;

  for (const set of sets) {
    if (!set.isCompleted) continue;
    const exercise = exerciseMap.get(set.exerciseId);
    if (!exercise) continue;

    const mRpe = computeRpeMultiplier(set.setType, set.rpe);
    if (mRpe === 0) continue;

    totalEffectiveSets += mRpe;

    for (const primary of exercise.primaryMuscles) {
      effectiveSetsByMuscle[primary.muscleId] =
        (effectiveSetsByMuscle[primary.muscleId] ?? 0) + mRpe * primary.weight;
    }
    for (const secondary of exercise.secondaryMuscles) {
      effectiveSetsByMuscle[secondary.muscleId] =
        (effectiveSetsByMuscle[secondary.muscleId] ?? 0) + mRpe * secondary.weight;
    }
  }

  const fatigueByMuscle: MuscleFatigueMap = {};
  const breakdown = {} as Record<
    MuscleId,
    { effectiveSets: number; saturationK: number; fatigue: number }
  >;

  for (const [muscleIdRaw, sEff] of Object.entries(effectiveSetsByMuscle)) {
    const muscleId = muscleIdRaw as MuscleId;
    if (typeof sEff !== 'number' || sEff <= 0) continue;
    const { saturationK } = MUSCLE_METADATA[muscleId];
    const fatigue = Math.min(100, 100 * (1 - Math.exp(-saturationK * sEff)));
    fatigueByMuscle[muscleId] = fatigue;
    breakdown[muscleId] = { effectiveSets: sEff, saturationK, fatigue };
  }

  return {
    effectiveSetsByMuscle,
    fatigueByMuscle,
    totalEffectiveSets,
    breakdown,
  };
}

export function computeStrengthSessionLoad(
  durationMin: number,
  sets: ReadonlyArray<StrengthSetInput>,
  sessionRpe?: number
): TraceableResult<number, {
  durationMin: number;
  effectiveSessionRpe: number;
  totalEffectiveSets: number;
  durationComponent: number;
  volumeComponent: number;
  usedDefaultRpe: boolean;
}> {
  const activeSets = sets.filter((s) => s.isCompleted && s.setType !== 'warmup');
  let totalEffectiveSets = 0;
  const rpesWithValues: number[] = [];

  for (const set of activeSets) {
    totalEffectiveSets += computeRpeMultiplier(set.setType, set.rpe);
    if (typeof set.rpe === 'number') {
      rpesWithValues.push(set.rpe);
    }
  }

  const avgSetRpe =
    rpesWithValues.length > 0
      ? rpesWithValues.reduce((sum, v) => sum + v, 0) / rpesWithValues.length
      : undefined;

  const effectiveSessionRpe = sessionRpe ?? avgSetRpe ?? 8.0;
  const usedDefaultRpe = sessionRpe === undefined && avgSetRpe === undefined;
  const durationComponent = durationMin * effectiveSessionRpe * 0.1;
  const volumeComponent = totalEffectiveSets * 3.2;
  const value = Math.min(200, durationComponent + volumeComponent);

  return {
    value,
    formulaId: 'HYBRID_STRENGTH_LOAD_V1',
    formulaText: 'L_str = min(200, durationMin × sessionRPE × 0.10 + S_total × 3.2)',
    confidence: usedDefaultRpe ? 'medium' : 'high',
    breakdown: {
      durationMin,
      effectiveSessionRpe,
      totalEffectiveSets,
      durationComponent,
      volumeComponent,
      usedDefaultRpe,
    },
  };
}

export interface StrengthPriorBest {
  e1rmKg?: number;
  maxWeightKg?: number;
  sessionVolumeKg?: number;
}

export interface DetectedStrengthPR {
  exerciseId: string;
  recordType: 'e1rm' | 'max_weight' | 'session_volume';
  value: number;
  previousValue: number | null;
}

export function detectStrengthPRs(
  sets: ReadonlyArray<StrengthSetInput>,
  exerciseMap: ReadonlyMap<string, ExerciseDefinition>,
  bodyweightKg: number,
  priorBests: Readonly<Record<string, StrengthPriorBest>>
): DetectedStrengthPR[] {
  const sessionStats = new Map<
    string,
    { bestE1rm: number | null; bestWeight: number | null; totalVolume: number }
  >();

  for (const set of sets) {
    if (!set.isCompleted || set.setType === 'warmup') continue;
    const exercise = exerciseMap.get(set.exerciseId);
    if (!exercise) continue;

    const wEff = computeEffectiveWeight(
      set.weightInputKg,
      exercise.weightMode,
      bodyweightKg,
      exercise.bodyweightFactor
    );
    const vol = computeSetVolume(wEff, set.reps);
    const stat = sessionStats.get(set.exerciseId) ?? {
      bestE1rm: null,
      bestWeight: null,
      totalVolume: 0,
    };

    stat.totalVolume += vol;

    if (set.setType === 'working') {
      if (stat.bestWeight === null || wEff > stat.bestWeight) {
        stat.bestWeight = wEff;
      }
      const e1rm = computeEpleyE1RM(wEff, set.reps, set.setType).value;
      if (e1rm !== null && (stat.bestE1rm === null || e1rm > stat.bestE1rm)) {
        stat.bestE1rm = e1rm;
      }
    }

    sessionStats.set(set.exerciseId, stat);
  }

  const prs: DetectedStrengthPR[] = [];
  for (const [exerciseId, stat] of sessionStats.entries()) {
    const prior = priorBests[exerciseId];
    if (
      stat.bestE1rm !== null &&
      stat.bestE1rm > (prior?.e1rmKg ?? 0) + PR_E1RM_TOLERANCE_KG
    ) {
      prs.push({
        exerciseId,
        recordType: 'e1rm',
        value: stat.bestE1rm,
        previousValue: prior?.e1rmKg ?? null,
      });
    }
    if (
      stat.bestWeight !== null &&
      stat.bestWeight > (prior?.maxWeightKg ?? 0) + PR_E1RM_TOLERANCE_KG
    ) {
      prs.push({
        exerciseId,
        recordType: 'max_weight',
        value: stat.bestWeight,
        previousValue: prior?.maxWeightKg ?? null,
      });
    }
    if (
      stat.totalVolume > 0 &&
      stat.totalVolume > (prior?.sessionVolumeKg ?? 0) + PR_E1RM_TOLERANCE_KG
    ) {
      prs.push({
        exerciseId,
        recordType: 'session_volume',
        value: stat.totalVolume,
        previousValue: prior?.sessionVolumeKg ?? null,
      });
    }
  }

  return prs;
}
