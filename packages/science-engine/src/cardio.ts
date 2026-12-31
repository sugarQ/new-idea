import type {
  CardioHrZonesSec,
  CardioSessionInput,
  CardioSplit,
  MuscleId,
  Sex,
  SportSubtype,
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
  if (!Number.isFinite(avgHr) || !Number.isFinite(hrRest) || !Number.isFinite(hrMax)) {
    return 0;
  }
  const reserve = hrMax - hrRest;
  if (reserve <= 0) return 0;
  return clamp((avgHr - hrRest) / reserve, 0, 1);
}

export function computeCardioIntensityFactor(hrr?: number, rpe?: number): number {
  if (typeof hrr === 'number' && Number.isFinite(hrr)) {
    if (hrr < 0.7) return 0.85;
    if (hrr < 0.77) return 1.05;
    if (hrr < 0.89) return 1.25;
    return 1.45;
  }
  const effectiveRpe =
    typeof rpe === 'number' && Number.isFinite(rpe) ? rpe : 6.5;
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

const HYROX_SHARES: ReadonlyArray<readonly [MuscleId, number]> = [
  ['quads', 0.25],
  ['glutes', 0.2],
  ['hamstrings', 0.15],
  ['calves', 0.15],
  ['lats', 0.1],
  ['abs', 0.1],
  ['forearms', 0.05],
];

const SWIM_SHARES: ReadonlyArray<readonly [MuscleId, number]> = [
  ['lats', 0.3],
  ['mid_back', 0.15],
  ['front_delts', 0.2],
  ['triceps', 0.1],
  ['abs', 0.1],
  ['quads', 0.1],
  ['calves', 0.05],
];

const ELLIPTICAL_SHARES: ReadonlyArray<readonly [MuscleId, number]> = [
  ['quads', 0.35],
  ['glutes', 0.25],
  ['hamstrings', 0.2],
  ['calves', 0.15],
  ['front_delts', 0.05],
];

export const CARDIO_MUSCLE_SHARES = {
  run: RUN_SHARES,
  trail_run: RUN_SHARES,
  hike: RUN_SHARES,
  incline_walk: RUN_SHARES,
  cycle: CYCLE_SHARES,
  row: ROW_SHARES,
  hyrox: HYROX_SHARES,
  other: HYROX_SHARES,
  swim: SWIM_SHARES,
  elliptical: ELLIPTICAL_SHARES,
} satisfies Record<SportSubtype, ReadonlyArray<readonly [MuscleId, number]>>;

export function computeCardioMuscleFatigue(
  input: Pick<
    CardioSessionInput,
    'sportSubtype' | 'durationMin' | 'distanceM' | 'elevationGainM' | 'avgHr' | 'rpe'
  >,
  profile: Pick<UserPhysiologyProfile, 'hrRest' | 'hrMax'>
): CardioMuscleFatigueResult {
  const hrr =
    typeof input.avgHr === 'number' && Number.isFinite(input.avgHr)
      ? computeHRR(input.avgHr, profile.hrRest, profile.hrMax)
      : null;
  const safeRpe =
    typeof input.rpe === 'number' && Number.isFinite(input.rpe)
      ? input.rpe
      : undefined;
  const intensityFactor = computeCardioIntensityFactor(hrr ?? undefined, safeRpe);
  const safeDurationMin = Number.isFinite(input.durationMin)
    ? Math.max(0, input.durationMin)
    : 0;
  const distanceKm =
    typeof input.distanceM === 'number' && Number.isFinite(input.distanceM)
      ? Math.max(0, input.distanceM) / 1000
      : 0;
  const safeElevationM =
    typeof input.elevationGainM === 'number' && Number.isFinite(input.elevationGainM)
      ? Math.max(0, input.elevationGainM)
      : 0;

  let baseImpact = 0;
  let shares: ReadonlyArray<readonly [MuscleId, number]>;

  switch (input.sportSubtype) {
    case 'run':
    case 'trail_run': {
      const effectiveDistKm = distanceKm > 0 ? distanceKm : safeDurationMin / 6;
      baseImpact =
        effectiveDistKm * 14.0 * intensityFactor * (1 + (safeElevationM / 1000) * 0.6);
      shares = CARDIO_MUSCLE_SHARES[input.sportSubtype];
      break;
    }
    case 'hike':
    case 'incline_walk': {
      const effectiveDistKm = distanceKm > 0 ? distanceKm : safeDurationMin / 12;
      baseImpact =
        effectiveDistKm * 7.5 * intensityFactor * (1 + (safeElevationM / 1000) * 1.0);
      shares = CARDIO_MUSCLE_SHARES[input.sportSubtype];
      break;
    }
    case 'cycle': {
      baseImpact =
        (safeDurationMin / 60) *
        100 *
        0.45 *
        intensityFactor *
        (1 + (safeElevationM / 1000) * 0.4);
      shares = CARDIO_MUSCLE_SHARES.cycle;
      break;
    }
    case 'row': {
      baseImpact = (safeDurationMin / 60) * 120 * intensityFactor;
      shares = CARDIO_MUSCLE_SHARES.row;
      break;
    }
    case 'swim': {
      baseImpact = (safeDurationMin / 60) * 85 * intensityFactor;
      shares = CARDIO_MUSCLE_SHARES.swim;
      break;
    }
    case 'elliptical': {
      baseImpact = (safeDurationMin / 60) * 65 * intensityFactor;
      shares = CARDIO_MUSCLE_SHARES.elliptical;
      break;
    }
    case 'hyrox':
    case 'other': {
      baseImpact = (safeDurationMin / 60) * 90 * intensityFactor;
      shares = CARDIO_MUSCLE_SHARES[input.sportSubtype];
      break;
    }
    default: {
      const _exhaustive: never = input.sportSubtype;
      throw new Error(`Unsupported sportSubtype: ${String(_exhaustive)}`);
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
  const safeDurationMin = Number.isFinite(input.durationMin)
    ? Math.max(0, input.durationMin)
    : 0;

  // Tier 1A (samples): cumulative segmented Banister TRIMP
  if (input.hrSamples && input.hrSamples.length > 0) {
    let trimp = 0;
    let totalSec = 0;
    let weightedHr = 0;
    for (const sample of input.hrSamples) {
      if (
        !Number.isFinite(sample.hr) ||
        sample.hr <= 0 ||
        !Number.isFinite(sample.durationSec) ||
        sample.durationSec <= 0
      ) {
        continue;
      }
      const sampleHrr = computeHRR(sample.hr, profile.hrRest, profile.hrMax);
      const dtMin = sample.durationSec / 60;
      trimp += dtMin * sampleHrr * 0.64 * Math.exp(bSex * sampleHrr);
      totalSec += sample.durationSec;
      weightedHr += sample.hr * sample.durationSec;
    }
    if (totalSec > 0) {
      const avgHrFromSamples = weightedHr / totalSec;
      const hrr = computeHRR(avgHrFromSamples, profile.hrRest, profile.hrMax);
      const loadAu = Math.min(250, Math.max(0, trimp * cSex));
      return {
        value: loadAu,
        formulaId: 'BANISTER_TRIMP_SAMPLES_V1',
        formulaText: 'L_cardio = min(250, Σ(Δt × HRR × 0.64 × e^(b_sex × HRR)) × c_sex)',
        confidence: 'high',
        breakdown: { method: 'banister_trimp_samples', trimpScore: trimp, hrr, bSex, cSex },
      };
    }
  }

  // Tier 1A (average HR): Banister TRIMP
  if (typeof input.avgHr === 'number' && Number.isFinite(input.avgHr) && input.avgHr > 0) {
    const hrr = computeHRR(input.avgHr, profile.hrRest, profile.hrMax);
    const trimp = safeDurationMin * hrr * 0.64 * Math.exp(bSex * hrr);
    const loadAu = Math.min(250, Math.max(0, trimp * cSex));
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
    const z1 = Number.isFinite(z.z1) && z.z1 > 0 ? z.z1 : 0;
    const z2 = Number.isFinite(z.z2) && z.z2 > 0 ? z.z2 : 0;
    const z3 = Number.isFinite(z.z3) && z.z3 > 0 ? z.z3 : 0;
    const z4 = Number.isFinite(z.z4) && z.z4 > 0 ? z.z4 : 0;
    const z5 = Number.isFinite(z.z5) && z.z5 > 0 ? z.z5 : 0;
    const trimpEdwards = (1 * z1 + 2 * z2 + 3 * z3 + 4 * z4 + 5 * z5) / 60;
    const loadAu = Math.min(250, Math.max(0, trimpEdwards * 0.42));
    return {
      value: loadAu,
      formulaId: 'EDWARDS_TRIMP_V1',
      formulaText: 'L_cardio = min(250, (1·tZ1 + 2·tZ2 + 3·tZ3 + 4·tZ4 + 5·tZ5) × 0.42)',
      confidence: 'high',
      breakdown: { method: 'edwards_zones', trimpScore: trimpEdwards, hrr: null },
    };
  }

  // Tier 2: pace-based rTSS-lite
  if (
    typeof input.distanceM === 'number' &&
    Number.isFinite(input.distanceM) &&
    input.distanceM > 0 &&
    safeDurationMin > 0
  ) {
    const thresholdPaceSec =
      typeof profile.thresholdPaceSecPerKm === 'number' &&
      Number.isFinite(profile.thresholdPaceSecPerKm) &&
      profile.thresholdPaceSecPerKm > 0
        ? profile.thresholdPaceSecPerKm
        : defaultThresholdPaceSecPerKm;
    const vThresholdMPerMin = 1000 / (thresholdPaceSec / 60);
    const vActualMPerMin = input.distanceM / safeDurationMin;
    const intensityFactor = clamp(vActualMPerMin / vThresholdMPerMin, 0.5, 1.3);
    const loadAu = Math.min(
      250,
      Math.max(0, (safeDurationMin / 60) * intensityFactor * intensityFactor * 100)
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
  const effectiveRpe =
    typeof input.rpe === 'number' && Number.isFinite(input.rpe)
      ? clamp(input.rpe, 0, 10)
      : 6.5;
  const loadAu = Math.min(250, Math.max(0, safeDurationMin * effectiveRpe * 0.16));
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
  if (
    !Number.isFinite(distanceM) ||
    !Number.isFinite(durationMin) ||
    !Number.isFinite(avgHr) ||
    distanceM <= 0 ||
    durationMin <= 0 ||
    avgHr <= 0
  ) {
    return null;
  }
  return distanceM / durationMin / avgHr;
}

export function isEligibleForEfPR(durationMin: number, hrr: number): boolean {
  return (
    Number.isFinite(durationMin) &&
    Number.isFinite(hrr) &&
    durationMin >= 20 &&
    hrr >= 0.55 &&
    hrr <= 0.78
  );
}

export interface HrZoneSampleInput {
  hr: number;
  /** Explicit sample duration in seconds (takes priority when provided). */
  durationSec?: number;
  /** Optional epoch ms timestamp (derives dt from adjacent sorted samples when durationSec is omitted). */
  timestampMs?: number;
}

export interface BinHrZonesOptions {
  /** Optional pause-gap ceiling in seconds for timestamp-derived dt (deltas > maxGapSec are skipped). */
  maxGapSec?: number;
}

function isValidHrBpm(hr: number): boolean {
  return Number.isFinite(hr) && hr >= 30 && hr <= 235;
}

function addHrToZone(
  zones: CardioHrZonesSec,
  hr: number,
  durationSec: number,
  hrRest: number,
  hrMax: number
): void {
  if (!isValidHrBpm(hr) || !Number.isFinite(durationSec) || durationSec <= 0) {
    return;
  }
  const hrr = clamp((hr - hrRest) / (hrMax - hrRest), 0, 1);
  if (hrr < 0.6) {
    zones.z1 += durationSec;
  } else if (hrr < 0.7) {
    zones.z2 += durationSec;
  } else if (hrr < 0.8) {
    zones.z3 += durationSec;
  } else if (hrr < 0.9) {
    zones.z4 += durationSec;
  } else {
    zones.z5 += durationSec;
  }
}

/**
 * Bins HR samples into 5 Karvonen HRR zones (seconds):
 * z1 <0.60, z2 [0.60, 0.70), z3 [0.70, 0.80), z4 [0.80, 0.90), z5 >=0.90.
 */
export function binHrSamplesIntoZones(
  samples: ReadonlyArray<HrZoneSampleInput>,
  hrRest: number,
  hrMax: number,
  options?: BinHrZonesOptions
): CardioHrZonesSec {
  const zones: CardioHrZonesSec = { z1: 0, z2: 0, z3: 0, z4: 0, z5: 0 };
  if (
    samples.length === 0 ||
    !Number.isFinite(hrRest) ||
    !Number.isFinite(hrMax) ||
    hrMax <= hrRest
  ) {
    return zones;
  }

  const maxGapSec =
    typeof options?.maxGapSec === 'number' &&
    Number.isFinite(options.maxGapSec) &&
    options.maxGapSec > 0
      ? options.maxGapSec
      : undefined;

  const timestamped: Array<{ hr: number; timestampMs: number }> = [];
  for (const sample of samples) {
    if (typeof sample.durationSec === 'number') {
      addHrToZone(zones, sample.hr, sample.durationSec, hrRest, hrMax);
    } else if (
      typeof sample.timestampMs === 'number' &&
      Number.isFinite(sample.timestampMs)
    ) {
      // Preserve invalid-HR timestamps so dropouts do not inflate prior dt.
      timestamped.push({ hr: sample.hr, timestampMs: sample.timestampMs });
    }
  }

  if (timestamped.length >= 2) {
    timestamped.sort((a, b) => a.timestampMs - b.timestampMs);
    for (let i = 0; i < timestamped.length - 1; i++) {
      const curr = timestamped[i]!;
      const next = timestamped[i + 1]!;
      const dtSec = (next.timestampMs - curr.timestampMs) / 1000;
      if (!Number.isFinite(dtSec) || dtSec <= 0) continue;
      if (maxGapSec !== undefined && dtSec > maxGapSec) continue;
      addHrToZone(zones, curr.hr, dtSec, hrRest, hrMax);
    }
  }

  return zones;
}

export const CARDIO_MILESTONE_TARGETS = [
  { recordType: 'cardio_5k', priorKey: 'cardio5kSec', distanceM: 5000 },
  { recordType: 'cardio_10k', priorKey: 'cardio10kSec', distanceM: 10000 },
  { recordType: 'cardio_half', priorKey: 'cardioHalfSec', distanceM: 21097.5 },
] as const;

export const CARDIO_MILESTONE_TOLERANCE_RATIO = 0.005;
export const CARDIO_TIME_PR_TOLERANCE_SEC = 0.01;
export const CARDIO_EF_PR_TOLERANCE = 0.001;
export const CARDIO_MAX_TRACK_SPEED_MPS = 12;

export interface CardioTrackPoint {
  /** Cumulative distance from session start in meters. */
  distanceM: number;
  /** Elapsed time from session start in seconds (preferred when finite). */
  elapsedSec?: number;
  /** Epoch ms timestamp (used when elapsedSec is omitted). */
  timestampMs?: number;
}

export interface CardioPrCandidate {
  sportSubtype: SportSubtype;
  durationMin: number;
  /** Optional exact duration in seconds (overrides durationMin * 60 when finite & > 0). */
  durationSec?: number;
  distanceM?: number | null;
  avgHr?: number | null;
  /** Optional raw precomputed HRR (not clamped before eligibility check). */
  hrr?: number | null;
  hrRest?: number;
  hrMax?: number;
  efficiencyFactor?: number | null;
  trackPoints?: ReadonlyArray<CardioTrackPoint>;
  splits?: ReadonlyArray<CardioSplit>;
}

export interface CardioPriorBests {
  cardio5kSec?: number | null;
  cardio10kSec?: number | null;
  cardioHalfSec?: number | null;
  cardioEf?: number | null;
}

export interface DetectedCardioPR {
  recordType: 'cardio_5k' | 'cardio_10k' | 'cardio_half' | 'cardio_ef';
  value: number;
  previousValue: number | null;
  source?: 'whole_run' | 'track_window' | 'splits' | 'session_ef';
}

function finitePos(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function finiteNonNeg(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

interface DistanceTimePoint {
  d: number;
  t: number;
}

function solveMinElapsedForDistance(
  segments: ReadonlyArray<ReadonlyArray<DistanceTimePoint>>,
  targetM: number
): number | null {
  let bestSec: number | null = null;

  for (const pts of segments) {
    const n = pts.length;
    if (n < 2) continue;
    const first = pts[0]!;
    const last = pts[n - 1]!;
    if (last.d - first.d < targetM) continue;

    // Direction 1: fix end breakpoint s + T = pts[j].d
    let left = 0;
    for (let j = 1; j < n; j++) {
      const endPt = pts[j]!;
      const startD = endPt.d - targetM;
      if (startD < first.d) continue;
      while (left + 1 < j && pts[left + 1]!.d <= startD) {
        left++;
      }
      const p0 = pts[left]!;
      const p1 = pts[left + 1]!;
      let startT: number;
      if (startD === p0.d || p1.d === p0.d) {
        startT = p0.t;
      } else {
        const frac = (startD - p0.d) / (p1.d - p0.d);
        startT = p0.t + frac * (p1.t - p0.t);
      }
      const elapsed = endPt.t - startT;
      if (Number.isFinite(elapsed) && elapsed > 0) {
        if (bestSec === null || elapsed < bestSec) bestSec = elapsed;
      }
    }

    // Direction 2: fix start breakpoint s = pts[i].d
    let right = 1;
    for (let i = 0; i < n - 1; i++) {
      const startPt = pts[i]!;
      const endD = startPt.d + targetM;
      if (endD > last.d) break;
      if (right <= i) right = i + 1;
      while (right < n - 1 && pts[right]!.d < endD) {
        right++;
      }
      const p1 = pts[right]!;
      if (p1.d < endD) break;
      const p0 = pts[right - 1]!;
      let endT: number;
      if (endD === p0.d || p1.d === p0.d) {
        endT = p0.t;
      } else {
        const frac = (endD - p0.d) / (p1.d - p0.d);
        endT = p0.t + frac * (p1.t - p0.t);
      }
      const elapsed = endT - startPt.t;
      if (Number.isFinite(elapsed) && elapsed > 0) {
        if (bestSec === null || elapsed < bestSec) bestSec = elapsed;
      }
    }
  }

  return bestSec;
}

function buildTrackSegments(
  trackPoints: ReadonlyArray<CardioTrackPoint>
): { segments: DistanceTimePoint[][]; totalDistanceM: number } {
  let validElapsedCount = 0;
  let validTsCount = 0;
  let minTs = Infinity;

  for (const p of trackPoints) {
    if (finiteNonNeg(p.distanceM) === null) continue;
    if (typeof p.elapsedSec === 'number' && Number.isFinite(p.elapsedSec)) {
      validElapsedCount++;
    }
    if (typeof p.timestampMs === 'number' && Number.isFinite(p.timestampMs)) {
      validTsCount++;
      if (p.timestampMs < minTs) minTs = p.timestampMs;
    }
  }

  const useElapsed = validElapsedCount > 0 && validElapsedCount >= validTsCount;
  const rawPts: Array<{ d: number; t: number; idx: number }> = [];

  trackPoints.forEach((p, idx) => {
    const d = finiteNonNeg(p.distanceM);
    if (d === null) return;
    if (useElapsed) {
      if (typeof p.elapsedSec !== 'number' || !Number.isFinite(p.elapsedSec)) return;
      rawPts.push({ d, t: p.elapsedSec, idx });
    } else {
      if (typeof p.timestampMs !== 'number' || !Number.isFinite(p.timestampMs)) return;
      rawPts.push({ d, t: (p.timestampMs - minTs) / 1000, idx });
    }
  });

  if (rawPts.length === 0) {
    return { segments: [], totalDistanceM: 0 };
  }

  rawPts.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.idx - b.idx));

  const segments: DistanceTimePoint[][] = [];
  let current: DistanceTimePoint[] = [];
  let totalDistanceM = 0;

  for (const pt of rawPts) {
    const prev = current[current.length - 1];
    if (!prev) {
      current.push({ d: pt.d, t: pt.t });
      continue;
    }
    const dt = pt.t - prev.t;
    const rawDd = pt.d - prev.d;
    if (dt === 0 && rawDd === 0) {
      continue;
    }
    if (dt === 0 && rawDd > 0) {
      if (current.length >= 2) segments.push(current);
      current = [{ d: pt.d, t: pt.t }];
      continue;
    }
    if (dt > 0 && rawDd > 0 && rawDd / dt > CARDIO_MAX_TRACK_SPEED_MPS) {
      if (current.length >= 2) segments.push(current);
      current = [{ d: pt.d, t: pt.t }];
      continue;
    }
    if (rawDd > 0) {
      totalDistanceM += rawDd;
    }
    const monoD = Math.max(prev.d, pt.d);
    current.push({ d: monoD, t: pt.t });
  }

  if (current.length >= 2) {
    segments.push(current);
  }

  return { segments, totalDistanceM };
}

function buildSplitSegments(
  splits: ReadonlyArray<CardioSplit>
): DistanceTimePoint[][] {
  const valid = splits
    .filter(
      (s) =>
        Number.isInteger(s.km) &&
        s.km >= 1 &&
        Number.isFinite(s.distanceM) &&
        s.distanceM > 0 &&
        Number.isFinite(s.durationSec) &&
        s.durationSec > 0
    )
    .sort((a, b) => a.km - b.km);

  const segments: DistanceTimePoint[][] = [];
  let current: DistanceTimePoint[] = [];
  let prevKm: number | null = null;
  let cumD = 0;
  let cumT = 0;

  for (const split of valid) {
    if (prevKm === null || split.km !== prevKm + 1) {
      if (current.length >= 2) segments.push(current);
      cumD = 0;
      cumT = 0;
      current = [{ d: 0, t: 0 }];
    }
    cumD += split.distanceM;
    cumT += split.durationSec;
    current.push({ d: cumD, t: cumT });
    prevKm = split.km;
  }

  if (current.length >= 2) segments.push(current);
  return segments;
}

/**
 * Detects cardio milestone PRs (5k/10k/half for run & trail_run, lower is better)
 * and aerobic efficiency factor PR (cardio_ef, higher is better).
 */
export function detectCardioPRs(
  candidate: CardioPrCandidate,
  priorBests: CardioPriorBests = {}
): DetectedCardioPR[] {
  const prs: DetectedCardioPR[] = [];
  const effectiveDurationSec =
    finitePos(candidate.durationSec) ??
    (finitePos(candidate.durationMin) !== null ? candidate.durationMin * 60 : null);
  const effectiveDurationMin =
    effectiveDurationSec !== null ? effectiveDurationSec / 60 : null;

  const hasTrackPoints =
    Array.isArray(candidate.trackPoints) && candidate.trackPoints.length > 0;
  const trackData = hasTrackPoints
    ? buildTrackSegments(candidate.trackPoints!)
    : { segments: [], totalDistanceM: 0 };

  const effectiveDistanceM =
    finiteNonNeg(candidate.distanceM) ??
    (trackData.totalDistanceM > 0 ? trackData.totalDistanceM : null);

  const splitSegments =
    trackData.segments.length === 0 &&
    Array.isArray(candidate.splits) &&
    candidate.splits.length > 0
      ? buildSplitSegments(candidate.splits)
      : [];

  const isRunningMilestoneEligible =
    candidate.sportSubtype === 'run' || candidate.sportSubtype === 'trail_run';

  if (isRunningMilestoneEligible) {
    for (const target of CARDIO_MILESTONE_TARGETS) {
      let bestSec: number | null = null;
      let bestSource: 'whole_run' | 'track_window' | 'splits' | undefined;

      if (
        effectiveDistanceM !== null &&
        effectiveDistanceM > 0 &&
        effectiveDurationSec !== null &&
        Math.abs(effectiveDistanceM - target.distanceM) / target.distanceM <=
          CARDIO_MILESTONE_TOLERANCE_RATIO
      ) {
        bestSec = effectiveDurationSec;
        bestSource = 'whole_run';
      }

      if (trackData.segments.length > 0) {
        const windowSec = solveMinElapsedForDistance(
          trackData.segments,
          target.distanceM
        );
        if (windowSec !== null && (bestSec === null || windowSec < bestSec)) {
          bestSec = windowSec;
          bestSource = 'track_window';
        }
      } else if (splitSegments.length > 0) {
        const splitSec = solveMinElapsedForDistance(splitSegments, target.distanceM);
        if (splitSec !== null && (bestSec === null || splitSec < bestSec)) {
          bestSec = splitSec;
          bestSource = 'splits';
        }
      }

      if (bestSec === null || !Number.isFinite(bestSec) || bestSec <= 0) {
        continue;
      }

      const rawPrior = priorBests[target.priorKey];
      if (rawPrior === Number.POSITIVE_INFINITY) {
        continue;
      }
      const validPrior = finitePos(rawPrior);
      if (validPrior === null || bestSec < validPrior - CARDIO_TIME_PR_TOLERANCE_SEC) {
        prs.push({
          recordType: target.recordType,
          value: bestSec,
          previousValue: validPrior,
          source: bestSource,
        });
      }
    }
  }

  let hrr: number | null = null;
  if (typeof candidate.hrr === 'number' && Number.isFinite(candidate.hrr)) {
    hrr = candidate.hrr;
  } else if (
    finitePos(candidate.avgHr) !== null &&
    typeof candidate.hrRest === 'number' &&
    typeof candidate.hrMax === 'number' &&
    Number.isFinite(candidate.hrRest) &&
    Number.isFinite(candidate.hrMax) &&
    candidate.hrMax > candidate.hrRest
  ) {
    hrr = computeHRR(candidate.avgHr!, candidate.hrRest, candidate.hrMax);
  }

  if (
    effectiveDurationMin !== null &&
    hrr !== null &&
    isEligibleForEfPR(effectiveDurationMin, hrr)
  ) {
    const ef =
      finitePos(candidate.efficiencyFactor) ??
      (effectiveDistanceM !== null && finitePos(candidate.avgHr) !== null
        ? computeEfficiencyFactor(
            effectiveDistanceM,
            effectiveDurationMin,
            candidate.avgHr!
          )
        : null);

    if (ef !== null && Number.isFinite(ef) && ef > 0) {
      const rawPriorEf = priorBests.cardioEf;
      if (rawPriorEf !== Number.POSITIVE_INFINITY) {
        const validPriorEf = finitePos(rawPriorEf);
        if (
          validPriorEf === null ||
          ef - validPriorEf > CARDIO_EF_PR_TOLERANCE + 1e-12
        ) {
          prs.push({
            recordType: 'cardio_ef',
            value: ef,
            previousValue: validPriorEf,
            source: 'session_ef',
          });
        }
      }
    }
  }

  return prs;
}
