import type {
  CardioSessionInput,
  MuscleId,
  Sex,
  UserPhysiologyProfile,
} from '@forgestride/shared-types';
import type { MuscleFatigueMap, TraceableResult } from './types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function getBanisterParams(sex: Sex): { bSex: number; cSex: number; defaultThresholdPaceSecPerKm: number } {
  switch (sex) {
    case 'male':
      return { bSex: 1.92, cSex: 0.65, defaultThresholdPaceSecPerKm: 285 }; // 4:45/km
    case 'female':
      return { bSex: 1.67, cSex: 0.78, defaultThresholdPaceSecPerKm: 335 }; // 5:35/km
    case 'unspecified':
      return { bSex: 1.8, cSex: 0.71, defaultThresholdPaceSecPerKm: 310 }; // 5:10/km
  }
}

export function computeHRR(avgHr: number, hrRest: number, hrMax: number): number {
  const reserve = hrMax - hrRest;
  if (reserve <= 0) return 0;
  return clamp((avgHr - hrRest) / reserve, 0, 1);
}

export function computeCardioIntensityFactor(hrr?: number, rpe?: number): number {
  if (typeof hrr === 'number') {
    if (hrr < 0.7) return 0.85;
    if (hrr < 0.77) return 1.05;
    if (hrr < 0.89) return 1.25;
    return 1.45;
  }
  const effectiveRpe = rpe ?? 6.5;
  return clamp(0.6 + 0.08 * effectiveRpe, 0.75, 1.45);
}

export interface CardioMuscleFatigueResult {
  baseImpact: number;
  fatigueByMuscle: MuscleFatigueMap;
  intensityFactor: number;
  hrr: number | null;
}

const RUN_SHARES: ReadonlyArray<readonly [MuscleId, number]> = [
  ['calves', 0.3],
  ['quads', 0.25],
  ['hamstrings', 0.2],
  ['glutes', 0.15],
  ['tibialis', 0.1],
];

const CYCLE_SHARES: ReadonlyArray<readonly [MuscleId, number]> = [
  ['quads', 0.5],
  ['glutes', 0.25],
  ['hamstrings', 0.15],
  ['calves', 0.1],
];

const ROW_SHARES: ReadonlyArray<readonly [MuscleId, number]> = [
  ['quads', 0.25],
  ['hamstrings', 0.2],
  ['glutes', 0.15],
  ['lats', 0.2],
  ['mid_back', 0.1],
  ['forearms', 0.1],
];

export function computeCardioMuscleFatigue(
  input: Pick<
    CardioSessionInput,
    'sportSubtype' | 'durationMin' | 'distanceM' | 'elevationGainM' | 'avgHr' | 'rpe'
  >,
  profile: Pick<UserPhysiologyProfile, 'hrRest' | 'hrMax'>
): CardioMuscleFatigueResult {
  const hrr =
    typeof input.avgHr === 'number'
      ? computeHRR(input.avgHr, profile.hrRest, profile.hrMax)
      : null;
  const intensityFactor = computeCardioIntensityFactor(hrr ?? undefined, input.rpe);
  const distanceKm = (input.distanceM ?? 0) / 1000;
  const elevationM = input.elevationGainM ?? 0;

  let baseImpact = 0;
  let shares: ReadonlyArray<readonly [MuscleId, number]> = RUN_SHARES;

  switch (input.sportSubtype) {
    case 'run':
    case 'trail_run': {
      const effectiveDistKm = distanceKm > 0 ? distanceKm : input.durationMin / 6;
      baseImpact =
        effectiveDistKm * 14.0 * intensityFactor * (1 + (elevationM / 1000) * 0.6);
      shares = RUN_SHARES;
      break;
    }
    case 'hike':
    case 'incline_walk': {
      const effectiveDistKm = distanceKm > 0 ? distanceKm : input.durationMin / 12;
      baseImpact =
        effectiveDistKm * 7.5 * intensityFactor * (1 + (elevationM / 1000) * 1.0);
      shares = RUN_SHARES;
      break;
    }
    case 'cycle': {
      baseImpact =
        (input.durationMin / 60) *
        100 *
        0.45 *
        intensityFactor *
        (1 + (elevationM / 1000) * 0.4);
      shares = CYCLE_SHARES;
      break;
    }
    case 'row': {
      baseImpact = (input.durationMin / 60) * 120 * intensityFactor;
      shares = ROW_SHARES;
      break;
    }
    case 'hyrox':
    case 'other': {
      baseImpact = (input.durationMin / 60) * 90 * intensityFactor;
      shares = [
        ['quads', 0.25],
        ['glutes', 0.2],
        ['hamstrings', 0.15],
        ['calves', 0.15],
        ['lats', 0.1],
        ['abs', 0.1],
        ['forearms', 0.05],
      ];
      break;
    }
  }

  const fatigueByMuscle: MuscleFatigueMap = {};
  for (const [muscleId, share] of shares) {
    fatigueByMuscle[muscleId] = Math.min(100, baseImpact * share);
  }

  return { baseImpact, fatigueByMuscle, intensityFactor, hrr };
}

export type CardioLoadMethod =
  | 'banister_trimp_samples'
  | 'banister_trimp_avg'
  | 'edwards_zones'
  | 'rtss_lite'
  | 'srpe_cardio';

export interface CardioLoadBreakdown {
  method: CardioLoadMethod;
  trimpScore: number | null;
  hrr: number | null;
  bSex?: number;
  cSex?: number;
  intensityFactor?: number;
  effectiveRpe?: number;
}

export function computeCardioSessionLoad(
  input: Pick<
    CardioSessionInput,
    'durationMin' | 'distanceM' | 'avgHr' | 'hrSamples' | 'hrZonesSec' | 'rpe'
  >,
  profile: Pick<UserPhysiologyProfile, 'sex' | 'hrRest' | 'hrMax' | 'thresholdPaceSecPerKm'>
): TraceableResult<number, CardioLoadBreakdown> {
  const { bSex, cSex, defaultThresholdPaceSecPerKm } = getBanisterParams(profile.sex);

  // Tier 1A (samples): cumulative segmented Banister TRIMP
  if (input.hrSamples && input.hrSamples.length > 0) {
    let trimp = 0;
    let totalSec = 0;
    let weightedHr = 0;
    for (const sample of input.hrSamples) {
      const sampleHrr = computeHRR(sample.hr, profile.hrRest, profile.hrMax);
      const dtMin = sample.durationSec / 60;
      trimp += dtMin * sampleHrr * 0.64 * Math.exp(bSex * sampleHrr);
      totalSec += sample.durationSec;
      weightedHr += sample.hr * sample.durationSec;
    }
    const avgHrFromSamples = totalSec > 0 ? weightedHr / totalSec : 0;
    const hrr = computeHRR(avgHrFromSamples, profile.hrRest, profile.hrMax);
    const loadAu = Math.min(250, trimp * cSex);
    return {
      value: loadAu,
      formulaId: 'BANISTER_TRIMP_SAMPLES_V1',
      formulaText: 'L_cardio = min(250, Σ(Δt × HRR × 0.64 × e^(b_sex × HRR)) × c_sex)',
      confidence: 'high',
      breakdown: { method: 'banister_trimp_samples', trimpScore: trimp, hrr, bSex, cSex },
    };
  }

  // Tier 1A (average HR): Banister TRIMP
  if (typeof input.avgHr === 'number') {
    const hrr = computeHRR(input.avgHr, profile.hrRest, profile.hrMax);
    const trimp = input.durationMin * hrr * 0.64 * Math.exp(bSex * hrr);
    const loadAu = Math.min(250, trimp * cSex);
    return {
      value: loadAu,
      formulaId: 'BANISTER_TRIMP_AVG_V1',
      formulaText: 'L_cardio = min(250, t_min × HRR × 0.64 × e^(b_sex × HRR) × c_sex)',
      confidence: 'high',
      breakdown: { method: 'banister_trimp_avg', trimpScore: trimp, hrr, bSex, cSex },
    };
  }

  // Tier 1B: Edwards 5-zone weighting
  if (input.hrZonesSec) {
    const z = input.hrZonesSec;
    const trimpEdwards =
      (1 * z.z1 + 2 * z.z2 + 3 * z.z3 + 4 * z.z4 + 5 * z.z5) / 60;
    const loadAu = Math.min(250, trimpEdwards * 0.42);
    return {
      value: loadAu,
      formulaId: 'EDWARDS_TRIMP_V1',
      formulaText: 'L_cardio = min(250, (1·tZ1 + 2·tZ2 + 3·tZ3 + 4·tZ4 + 5·tZ5) × 0.42)',
      confidence: 'high',
      breakdown: { method: 'edwards_zones', trimpScore: trimpEdwards, hrr: null },
    };
  }

  // Tier 2: pace-based rTSS-lite
  if (typeof input.distanceM === 'number' && input.distanceM > 0 && input.durationMin > 0) {
    const thresholdPaceSec =
      profile.thresholdPaceSecPerKm ?? defaultThresholdPaceSecPerKm;
    const vThresholdMPerMin = 1000 / (thresholdPaceSec / 60);
    const vActualMPerMin = input.distanceM / input.durationMin;
    const intensityFactor = clamp(vActualMPerMin / vThresholdMPerMin, 0.5, 1.3);
    const loadAu = Math.min(
      250,
      (input.durationMin / 60) * intensityFactor * intensityFactor * 100
    );
    return {
      value: loadAu,
      formulaId: 'RTSS_LITE_V1',
      formulaText: 'L_cardio = min(250, (t_min / 60) × IF² × 100)',
      confidence: 'medium',
      breakdown: {
        method: 'rtss_lite',
        trimpScore: null,
        hrr: null,
        intensityFactor,
      },
    };
  }

  // Tier 3: manual duration + RPE
  const effectiveRpe = input.rpe ?? 6.5;
  const loadAu = Math.min(250, input.durationMin * effectiveRpe * 0.16);
  return {
    value: loadAu,
    formulaId: 'SRPE_CARDIO_V1',
    formulaText: 'L_cardio = min(250, t_min × RPE × 0.16)',
    confidence: 'low',
    breakdown: {
      method: 'srpe_cardio',
      trimpScore: null,
      hrr: null,
      effectiveRpe,
    },
  };
}

export function computeEfficiencyFactor(
  distanceM: number,
  durationMin: number,
  avgHr: number
): number | null {
  if (distanceM <= 0 || durationMin <= 0 || avgHr <= 0) return null;
  return distanceM / durationMin / avgHr;
}

export function isEligibleForEfPR(durationMin: number, hrr: number): boolean {
  return durationMin >= 20 && hrr >= 0.55 && hrr <= 0.78;
}
