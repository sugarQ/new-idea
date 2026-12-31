import type {
  SessionType,
  SportSubtype,
  WorkoutSource,
} from '@forgestride/shared-types';
import { parseStrictIsoTimestampMs } from './parsers/cardio-parser-utils';

export interface CardioDedupCandidate {
  id: string;
  /** Defaults to 'cardio' when omitted; non-'cardio' never matches. */
  sessionType?: SessionType;
  source: WorkoutSource;
  externalId?: string | null;
  sportSubtype: SportSubtype;
  /** ISO-8601 timestamp string or epoch ms. */
  startedAt: string | number;
  durationSec: number;
  hasHr?: boolean;
  avgHr?: number | null;
  hrSampleCount?: number | null;
  hasPolyline?: boolean;
  routePolyline?: string | null;
}

export interface FuzzyCardioDedupOptions {
  /** Default 300 seconds (5 minutes) per PROJECT.md §3 #12. */
  maxStartDiffSec?: number;
  /** Default 0.05 (5%) per PROJECT.md §3 #12. */
  maxDurationDiffRatio?: number;
  /** Default false per PROJECT.md §3 #12; set true for cross-source-only matching. */
  requireDifferentSource?: boolean;
}

export interface FuzzyCardioDedupResult {
  isMatch: boolean;
  startDiffSec: number;
  durationDiffRatio: number;
  reason: string;
}

export interface CardioDedupWinnerResult<
  T extends CardioDedupCandidate = CardioDedupCandidate,
> {
  winner: T;
  loser: T;
  reason: string;
}

export interface CardioDedupEvaluation<
  T extends CardioDedupCandidate = CardioDedupCandidate,
> {
  matchType: 'exact' | 'fuzzy' | 'none';
  isDuplicate: boolean;
  startDiffSec: number;
  durationDiffRatio: number;
  winner: T | null;
  loser: T | null;
  reason: string;
}

export const DEFAULT_FUZZY_MAX_START_DIFF_SEC = 300;
export const DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO = 0.05;

export function buildExactDedupKey(
  source: WorkoutSource,
  externalId?: string | null
): string | null {
  if (typeof externalId !== 'string') return null;
  const trimmed = externalId.trim();
  if (trimmed.length === 0) return null;
  return `${source}:${trimmed}`;
}

export function isExactCardioDuplicate(
  a: Pick<CardioDedupCandidate, 'source' | 'externalId'>,
  b: Pick<CardioDedupCandidate, 'source' | 'externalId'>
): boolean {
  const keyA = buildExactDedupKey(a.source, a.externalId);
  const keyB = buildExactDedupKey(b.source, b.externalId);
  return keyA !== null && keyA === keyB;
}

function parseTimestampMs(value: string | number): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NaN;
  }
  const ms = parseStrictIsoTimestampMs(value, { requireTimezone: true });
  return ms !== null ? ms : Number.NaN;
}

export function compareFuzzyCardioDuplicate(
  a: CardioDedupCandidate,
  b: CardioDedupCandidate,
  options?: FuzzyCardioDedupOptions
): FuzzyCardioDedupResult {
  const typeA = a.sessionType ?? 'cardio';
  const typeB = b.sessionType ?? 'cardio';
  if (typeA !== 'cardio' || typeB !== 'cardio') {
    return {
      isMatch: false,
      startDiffSec: 0,
      durationDiffRatio: 0,
      reason: 'not_cardio',
    };
  }

  if (options?.requireDifferentSource === true && a.source === b.source) {
    return {
      isMatch: false,
      startDiffSec: 0,
      durationDiffRatio: 0,
      reason: 'same_source',
    };
  }

  if (a.sportSubtype !== b.sportSubtype) {
    return {
      isMatch: false,
      startDiffSec: 0,
      durationDiffRatio: 0,
      reason: 'sport_mismatch',
    };
  }

  const msA = parseTimestampMs(a.startedAt);
  const msB = parseTimestampMs(b.startedAt);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) {
    return {
      isMatch: false,
      startDiffSec: 0,
      durationDiffRatio: 0,
      reason: 'invalid_timestamp',
    };
  }

  const maxStartDiffSec =
    typeof options?.maxStartDiffSec === 'number' &&
    Number.isFinite(options.maxStartDiffSec) &&
    options.maxStartDiffSec >= 0
      ? options.maxStartDiffSec
      : DEFAULT_FUZZY_MAX_START_DIFF_SEC;

  const maxDurationDiffRatio =
    typeof options?.maxDurationDiffRatio === 'number' &&
    Number.isFinite(options.maxDurationDiffRatio) &&
    options.maxDurationDiffRatio >= 0
      ? options.maxDurationDiffRatio
      : DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO;

  const startDiffSec = Math.abs(msA - msB) / 1000;
  if (startDiffSec > maxStartDiffSec) {
    return {
      isMatch: false,
      startDiffSec,
      durationDiffRatio: 0,
      reason: 'start_diff_exceeded',
    };
  }

  if (
    !Number.isFinite(a.durationSec) ||
    !Number.isFinite(b.durationSec) ||
    a.durationSec < 0 ||
    b.durationSec < 0
  ) {
    return {
      isMatch: false,
      startDiffSec,
      durationDiffRatio: 0,
      reason: 'invalid_duration',
    };
  }

  const maxDuration = Math.max(a.durationSec, b.durationSec);
  if (maxDuration <= 0) {
    return {
      isMatch: false,
      startDiffSec,
      durationDiffRatio: 0,
      reason: 'zero_duration',
    };
  }

  const durationDiffSec = Math.abs(a.durationSec - b.durationSec);
  const durationDiffRatio = durationDiffSec / maxDuration;
  if (
    durationDiffSec >
    maxDuration * maxDurationDiffRatio + maxDuration * 1e-12
  ) {
    return {
      isMatch: false,
      startDiffSec,
      durationDiffRatio,
      reason: 'duration_diff_exceeded',
    };
  }

  return {
    isMatch: true,
    startDiffSec,
    durationDiffRatio,
    reason: 'fuzzy_match',
  };
}

export function isFuzzyCardioDuplicate(
  a: CardioDedupCandidate,
  b: CardioDedupCandidate,
  options?: FuzzyCardioDedupOptions
): boolean {
  return compareFuzzyCardioDuplicate(a, b, options).isMatch;
}

function getHrSampleCount(c: CardioDedupCandidate): number {
  return typeof c.hrSampleCount === 'number' &&
    Number.isFinite(c.hrSampleCount) &&
    c.hrSampleCount > 0
    ? Math.floor(c.hrSampleCount)
    : 0;
}

function hasAvgHrValue(c: CardioDedupCandidate): boolean {
  return typeof c.avgHr === 'number' && Number.isFinite(c.avgHr) && c.avgHr > 0;
}

function hasHrSignal(c: CardioDedupCandidate): boolean {
  if (typeof c.avgHr === 'number' && (!Number.isFinite(c.avgHr) || c.avgHr <= 0)) {
    return getHrSampleCount(c) > 0;
  }
  return c.hasHr === true || getHrSampleCount(c) > 0 || hasAvgHrValue(c);
}

function hasPolylineSignal(c: CardioDedupCandidate): boolean {
  return (
    c.hasPolyline === true ||
    (typeof c.routePolyline === 'string' && c.routePolyline.trim().length > 0)
  );
}

function getSourcePrecedenceRank(c: CardioDedupCandidate): number {
  switch (c.source) {
    case 'fit_file':
      return 3;
    case 'healthkit':
      return hasHrSignal(c) ? 3 : 1;
    case 'gpx_file':
      return 2;
    case 'manual':
      return 0;
  }
}

const SOURCE_TIEBREAK_PRIORITY: Record<WorkoutSource, number> = {
  fit_file: 3,
  healthkit: 2,
  gpx_file: 1,
  manual: 0,
};

/**
 * Picks the canonical winner between two duplicate cardio records.
 * Precedence: fit_file / healthkit(w/ HR) > gpx_file > healthkit(no HR) > manual.
 * Tie-break: hasPolyline -> hrSampleCount -> HR/avgHr present -> fit_file > healthkit -> keep first.
 */
export function selectCardioDedupWinner<T extends CardioDedupCandidate>(
  a: T,
  b: T
): CardioDedupWinnerResult<T> {
  const rankA = getSourcePrecedenceRank(a);
  const rankB = getSourcePrecedenceRank(b);
  if (rankA !== rankB) {
    const winner = rankA > rankB ? a : b;
    const loser = rankA > rankB ? b : a;
    const loserTag =
      loser.source === 'healthkit' && !hasHrSignal(loser)
        ? 'healthkit_no_hr'
        : loser.source;
    const winnerTag =
      winner.source === 'healthkit' && hasHrSignal(winner)
        ? 'healthkit_with_hr'
        : winner.source;
    return {
      winner,
      loser,
      reason: `source_precedence:${winnerTag}>${loserTag}`,
    };
  }

  const polyA = hasPolylineSignal(a);
  const polyB = hasPolylineSignal(b);
  if (polyA !== polyB) {
    return polyA
      ? { winner: a, loser: b, reason: 'tie_break:has_polyline' }
      : { winner: b, loser: a, reason: 'tie_break:has_polyline' };
  }

  const samplesA = getHrSampleCount(a);
  const samplesB = getHrSampleCount(b);
  if (samplesA !== samplesB) {
    return samplesA > samplesB
      ? { winner: a, loser: b, reason: 'tie_break:hr_sample_count' }
      : { winner: b, loser: a, reason: 'tie_break:hr_sample_count' };
  }

  const hrA = hasHrSignal(a);
  const hrB = hasHrSignal(b);
  if (hrA !== hrB) {
    return hrA
      ? { winner: a, loser: b, reason: 'tie_break:hr_present' }
      : { winner: b, loser: a, reason: 'tie_break:hr_present' };
  }

  const prioA = SOURCE_TIEBREAK_PRIORITY[a.source];
  const prioB = SOURCE_TIEBREAK_PRIORITY[b.source];
  if (prioA !== prioB) {
    const winner = prioA > prioB ? a : b;
    const loser = prioA > prioB ? b : a;
    return {
      winner,
      loser,
      reason: `tie_break:${winner.source}>${loser.source}`,
    };
  }

  return { winner: a, loser: b, reason: 'tie_break:keep_first' };
}

export function evaluateCardioDedup<T extends CardioDedupCandidate>(
  candidate: T,
  existing: T,
  options?: FuzzyCardioDedupOptions
): CardioDedupEvaluation<T> {
  if (isExactCardioDuplicate(candidate, existing)) {
    const msA = parseTimestampMs(candidate.startedAt);
    const msB = parseTimestampMs(existing.startedAt);
    const startDiffSec =
      Number.isFinite(msA) && Number.isFinite(msB) ? Math.abs(msA - msB) / 1000 : 0;
    const maxDur = Math.max(candidate.durationSec, existing.durationSec);
    const durationDiffRatio =
      Number.isFinite(maxDur) && maxDur > 0
        ? Math.abs(candidate.durationSec - existing.durationSec) / maxDur
        : 0;
    return {
      matchType: 'exact',
      isDuplicate: true,
      startDiffSec,
      durationDiffRatio,
      winner: existing,
      loser: candidate,
      reason: 'exact_external_id',
    };
  }

  const fuzzy = compareFuzzyCardioDuplicate(candidate, existing, options);
  if (!fuzzy.isMatch) {
    return {
      matchType: 'none',
      isDuplicate: false,
      startDiffSec: fuzzy.startDiffSec,
      durationDiffRatio: fuzzy.durationDiffRatio,
      winner: null,
      loser: null,
      reason: fuzzy.reason,
    };
  }

  const decision = selectCardioDedupWinner(existing, candidate);
  return {
    matchType: 'fuzzy',
    isDuplicate: true,
    startDiffSec: fuzzy.startDiffSec,
    durationDiffRatio: fuzzy.durationDiffRatio,
    winner: decision.winner,
    loser: decision.loser,
    reason: decision.reason,
  };
}
