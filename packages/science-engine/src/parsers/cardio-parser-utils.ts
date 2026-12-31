import type {
  CardioHrSample,
  CardioSplit,
  SportSubtype,
} from '@forgestride/shared-types';
import type { CardioTrackPoint } from '../cardio';
import { utf8ByteLength } from '@forgestride/shared-types';
import {
  encodePolyline,
  type GeoPoint,
  isValidGeoPoint,
  simplifyTrackDouglasPeucker,
} from './polyline';

export const MAX_PAUSE_GAP_SEC = 300;
export const DEFAULT_ELEVATION_DEADBAND_M = 3.0;
export const DEFAULT_MAX_POLYLINE_BYTES = 4096;
export const DEFAULT_MAX_HR_SAMPLES = 86400;
export const DEFAULT_MAX_SPLITS = 500;
export const DEFAULT_MIN_TRAILING_SPLIT_M = 50;
export const MAX_FINITE_ELEVATION_GAIN_M = 1_000_000;

export function safeAddElevationGainM(acc: number, delta: number): number {
  const base =
    Number.isFinite(acc) && acc > 0 ? Math.min(acc, MAX_FINITE_ELEVATION_GAIN_M) : 0;
  if (!Number.isFinite(delta) || delta <= 0) return base;
  const next = base + delta;
  if (!Number.isFinite(next) || next > MAX_FINITE_ELEVATION_GAIN_M) {
    return MAX_FINITE_ELEVATION_GAIN_M;
  }
  return next;
}

export function clampElevationGainM(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  const clamped = Math.min(MAX_FINITE_ELEVATION_GAIN_M, value);
  const rounded = Math.round(clamped * 10) / 10;
  return Number.isFinite(rounded) && rounded >= 0 ? rounded : 0;
}

export interface ParsedTrackPoint extends CardioTrackPoint {
  elapsedSec: number;
  timestampIso?: string;
  lat?: number;
  lon?: number;
  elevationM?: number;
  hr?: number;
  cadence?: number;
  speedMps?: number;
}

export interface ParsedCardioActivity {
  source: 'fit_file' | 'gpx_file';
  externalId: string;
  title: string;
  sportSubtype: SportSubtype;
  startedAt: string;
  endedAt: string;
  durationSec: number;
  durationMin: number;
  distanceM?: number;
  elevationGainM?: number;
  avgHr?: number;
  maxHr?: number;
  avgPaceSecPerKm?: number;
  avgCadence?: number;
  caloriesKcal?: number;
  hrSamples: CardioHrSample[];
  hrZonesSec?: { z1: number; z2: number; z3: number; z4: number; z5: number };
  splits: CardioSplit[];
  routePolyline?: string;
  trackPoints: ParsedTrackPoint[];
}

export interface CardioSplitStep {
  distM: number;
  dtSec: number;
  hr?: number;
  elevGainM?: number;
}

export const SPORT_DEFAULT_TITLE_ZH: Record<SportSubtype, string> = {
  run: '跑步训练',
  trail_run: '越野跑',
  cycle: '骑行训练',
  row: '划船训练',
  hike: '徒步训练',
  incline_walk: '爬坡走训练',
  hyrox: 'HYROX 体能',
  swim: '游泳训练',
  elliptical: '椭圆机训练',
  other: '有氧训练',
};

const ISO_TS_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?([zZ]|[+-]\d{2}:\d{2}|[+-]\d{4}|[+-]\d{2})?$/;

export interface IsoTimestampParseOptions {
  /** When true, rejects timestamps lacking an explicit Z or ±HH(:MM) offset. */
  requireTimezone?: boolean;
  /** When false, rejects compact offsets (+0800, +08) and lowercase 'z' to match Zod IsoTimestampSchema. Default true. */
  allowCompactOffset?: boolean;
}

/**
 * Validates and normalizes ISO-8601 timestamps so compact offsets like +0800
 * or +08 become +08:00 and pass shared-types IsoTimestampSchema.
 */
export function normalizeIsoTimestamp(
  raw: string,
  options?: IsoTimestampParseOptions
): { iso: string; ms: number } | null {
  const allowCompact = options?.allowCompactOffset ?? true;
  const candidate = allowCompact ? raw.trim() : raw;
  const match = ISO_TS_RE.exec(candidate);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const frac = match[7] ?? '';
  const tzRaw = match[8];

  if (options?.requireTimezone === true && tzRaw === undefined) {
    return null;
  }
  if (!allowCompact && tzRaw === 'z') {
    return null;
  }

  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;

  const checkDate = new Date(0);
  checkDate.setUTCFullYear(year, month - 1, day);
  if (
    checkDate.getUTCFullYear() !== year ||
    checkDate.getUTCMonth() !== month - 1 ||
    checkDate.getUTCDate() !== day
  ) {
    return null;
  }

  let tzNorm = 'Z';
  if (tzRaw !== undefined && tzRaw !== 'z' && tzRaw !== 'Z') {
    if (tzRaw.length === 3) {
      if (!allowCompact) return null;
      const offH = Number(tzRaw.slice(1, 3));
      if (offH > 23) return null;
      tzNorm = `${tzRaw}:00`;
    } else if (tzRaw.length === 5) {
      if (!allowCompact) return null;
      const offH = Number(tzRaw.slice(1, 3));
      const offM = Number(tzRaw.slice(3, 5));
      if (offH > 23 || offM > 59) return null;
      tzNorm = `${tzRaw.slice(0, 3)}:${tzRaw.slice(3, 5)}`;
    } else if (tzRaw.length === 6) {
      const offH = Number(tzRaw.slice(1, 3));
      const offM = Number(tzRaw.slice(4, 6));
      if (offH > 23 || offM > 59) return null;
      tzNorm = tzRaw;
    } else {
      return null;
    }
  }

  const iso = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}${frac}${tzNorm}`;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return { iso, ms };
}

/**
 * Strict ISO-8601 timestamp parser returning epoch milliseconds, or null when
 * malformed or representing an invalid calendar date (e.g. 2026-02-30).
 */
export function parseStrictIsoTimestampMs(
  raw: string,
  options?: IsoTimestampParseOptions
): number | null {
  const normalized = normalizeIsoTimestamp(raw, options);
  return normalized !== null ? normalized.ms : null;
}

/** Rounds a strictly positive duration in seconds to minutes while keeping > 0. */
export function roundPositiveDurationMin(durationSec: number): number {
  return Math.max(0.001, Math.round((durationSec / 60) * 1000) / 1000);
}

/** Maps bilingual sport names/hints to one of the 10 canonical SportSubtypes. */
export function mapSportHintToSubtype(hint: string): SportSubtype {
  const norm = hint.trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (norm.length === 0) return 'other';

  if (/\bhyrox\b|\bfunctional fitness\b|混合体能|功能性体能/.test(norm)) {
    return 'hyrox';
  }
  if (/\belliptical\b|\bcross train(?:er|ing)?\b|椭圆机|交叉训练机/.test(norm)) {
    return 'elliptical';
  }
  if (/\bswim(?:ming)?\b|\bpool\b|\bopen water\b|游泳|泳池|公开水域/.test(norm)) {
    return 'swim';
  }
  if (/\brow(?:ing)?\b|\bindoor rowing\b|\bergometer\b|划船|赛艇/.test(norm)) {
    return 'row';
  }
  // Match cycling terms before generic 越野/爬坡 so 越野骑行/爬坡骑行/越野山地车 stay 'cycle'.
  if (
    /\bcycl(?:e|ing)\b|\bbik(?:e|ing)\b|\bride\b|\bmtb\b|\bgravel\b|\bspin(?:ning)?\b|骑行|公路车|山地车|单车|动感单车/.test(
      norm
    )
  ) {
    return 'cycle';
  }
  if (/\btrail run(?:ning)?\b|\bmountain run(?:ning)?\b|越野跑|越野|山地跑/.test(norm)) {
    return 'trail_run';
  }
  if (
    /\bincline walk(?:ing)?\b|\bstair climb(?:ing)?\b|爬坡走|坡度走|跑步机坡度|爬楼机|爬坡/.test(
      norm
    )
  ) {
    return 'incline_walk';
  }
  if (
    /\bhik(?:e|ing)\b|\btrek(?:king)?\b|\bwalk(?:ing)?\b|\bmountaineer(?:ing)?\b|徒步|登山|健走|步行|散步/.test(
      norm
    )
  ) {
    return 'hike';
  }
  if (
    /\brun(?:ning)?\b|\bjog(?:ging)?\b|\btreadmill\b|\bmarathon\b|\btempo\b|\beasy run\b|跑步|慢跑|节奏跑|间歇跑|长距离|马拉松|路跑|跑步机|操场跑|晨跑|夜跑/.test(
      norm
    )
  ) {
    return 'run';
  }
  return 'other';
}

export function isRunningCadenceDoubledSport(sportSubtype: SportSubtype): boolean {
  return (
    sportSubtype === 'run' ||
    sportSubtype === 'trail_run' ||
    sportSubtype === 'hike' ||
    sportSubtype === 'incline_walk'
  );
}

export function clampTitle(raw: string | undefined, fallback: string): string {
  const trimmed = (raw ?? '').trim();
  const base = trimmed.length > 0 ? trimmed : fallback;
  if (base.length <= 120) return base;
  let end = 120;
  const lastCode = base.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return base.slice(0, end).trimEnd();
}

export function isValidHrBpm(hr: number | undefined): hr is number {
  return typeof hr === 'number' && Number.isFinite(hr) && hr >= 30 && hr <= 235;
}

export function sanitizeHrBounds(
  avgHrRaw?: number,
  maxHrRaw?: number
): { avgHr?: number; maxHr?: number } {
  const avgHr = isValidHrBpm(avgHrRaw)
    ? Math.max(30, Math.min(235, Math.round(avgHrRaw)))
    : undefined;
  let maxHr = isValidHrBpm(maxHrRaw)
    ? Math.max(30, Math.min(235, Math.round(maxHrRaw)))
    : undefined;

  if (avgHr !== undefined && maxHr !== undefined && maxHr < avgHr) {
    maxHr = avgHr;
  }
  return { avgHr, maxHr };
}

export function buildBoundedHrSamples(
  samples: ReadonlyArray<CardioHrSample>,
  maxSamples = DEFAULT_MAX_HR_SAMPLES
): CardioHrSample[] {
  const valid = samples.filter(
    (s) =>
      isValidHrBpm(s.hr) && Number.isFinite(s.durationSec) && s.durationSec > 0
  );
  if (valid.length <= maxSamples) return valid;

  const bucketSize = Math.ceil(valid.length / maxSamples);
  const out: CardioHrSample[] = [];
  for (let i = 0; i < valid.length; i += bucketSize) {
    let totalDur = 0;
    let weightedHr = 0;
    const end = Math.min(valid.length, i + bucketSize);
    for (let j = i; j < end; j++) {
      const s = valid[j]!;
      totalDur += s.durationSec;
      weightedHr += s.hr * s.durationSec;
    }
    if (totalDur > 0) {
      const avgHr = Math.max(30, Math.min(235, weightedHr / totalDur));
      out.push({ hr: avgHr, durationSec: totalDur });
    }
  }
  return out;
}

export function buildCardioSplits(
  steps: ReadonlyArray<CardioSplitStep>,
  minTrailingSplitM = DEFAULT_MIN_TRAILING_SPLIT_M,
  maxSplits = DEFAULT_MAX_SPLITS
): CardioSplit[] {
  const splits: CardioSplit[] = [];
  let km = 1;
  let bucketDistM = 0;
  let bucketDurSec = 0;
  let bucketHrWeighted = 0;
  let bucketHrDurSec = 0;
  let bucketElevGainM = 0;
  let hasElevData = false;

  const resetBucket = (): void => {
    bucketDistM = 0;
    bucketDurSec = 0;
    bucketHrWeighted = 0;
    bucketHrDurSec = 0;
    bucketElevGainM = 0;
    hasElevData = false;
  };

  const flushSplit = (): void => {
    if (splits.length >= maxSplits || bucketDistM <= 0 || bucketDurSec <= 0) {
      resetBucket();
      return;
    }
    const rawPaceSecPerKm = bucketDurSec / (bucketDistM / 1000);
    if (!Number.isFinite(rawPaceSecPerKm) || rawPaceSecPerKm <= 0) {
      resetBucket();
      return;
    }

    const distanceM = Math.round(bucketDistM * 100) / 100;
    const durationSec = Math.round(bucketDurSec * 100) / 100;
    const paceSecPerKm = Math.round(rawPaceSecPerKm * 100) / 100;
    if (
      !Number.isFinite(distanceM) ||
      distanceM <= 0 ||
      !Number.isFinite(durationSec) ||
      durationSec <= 0 ||
      !Number.isFinite(paceSecPerKm) ||
      paceSecPerKm <= 0
    ) {
      resetBucket();
      return;
    }

    const avgHr =
      bucketHrDurSec > 0
        ? Math.max(30, Math.min(235, Math.round(bucketHrWeighted / bucketHrDurSec)))
        : null;
    const elevationGainM = hasElevData
      ? clampElevationGainM(bucketElevGainM)
      : null;

    splits.push({
      km,
      distanceM,
      durationSec,
      paceSecPerKm,
      avgHr,
      elevationGainM,
    });
    km += 1;
    resetBucket();
  };

  for (const step of steps) {
    if (splits.length >= maxSplits) break;
    const distM = Number.isFinite(step.distM) && step.distM > 0 ? step.distM : 0;
    const dtSec = Number.isFinite(step.dtSec) && step.dtSec > 0 ? step.dtSec : 0;
    const elev =
      typeof step.elevGainM === 'number' &&
      Number.isFinite(step.elevGainM) &&
      step.elevGainM > 0
        ? Math.min(step.elevGainM, MAX_FINITE_ELEVATION_GAIN_M)
        : 0;
    const validHr = isValidHrBpm(step.hr) ? step.hr : undefined;
    if (distM > 0 && dtSec <= 0) {
      continue;
    }
    const stepHasElev =
      typeof step.elevGainM === 'number' && Number.isFinite(step.elevGainM);
    if (stepHasElev) {
      hasElevData = true;
    }

    if (distM === 0) {
      if (dtSec > 0) {
        bucketDurSec += dtSec;
        if (validHr !== undefined) {
          bucketHrWeighted += validHr * dtSec;
          bucketHrDurSec += dtSec;
        }
      }
      if (elev > 0) {
        bucketElevGainM = safeAddElevationGainM(bucketElevGainM, elev);
      }
      continue;
    }

    let remDist = distM;
    let remDur = dtSec;
    let remElev = elev;

    while (remDist > 0 && splits.length < maxSplits) {
      const needed = 1000 - bucketDistM;
      if (needed <= 0) {
        flushSplit();
        if (1000 - bucketDistM <= 0) break;
        continue;
      }
      if (stepHasElev) {
        hasElevData = true;
      }
      if (remDist < needed) {
        bucketDistM += remDist;
        bucketDurSec += remDur;
        if (validHr !== undefined && remDur > 0) {
          bucketHrWeighted += validHr * remDur;
          bucketHrDurSec += remDur;
        }
        bucketElevGainM = safeAddElevationGainM(bucketElevGainM, remElev);
        remDist = 0;
        remDur = 0;
        remElev = 0;
      } else {
        if (bucketDistM === 0 && remDist >= 1000) {
          const fullChunkDur = remDur * (1000 / remDist);
          if (
            !Number.isFinite(fullChunkDur) ||
            Math.round(fullChunkDur * 100) / 100 <= 0
          ) {
            break;
          }
        }
        const frac = needed / remDist;
        const sliceDur = remDur * frac;
        const sliceElev = remElev * frac;
        bucketDistM += needed;
        bucketDurSec += sliceDur;
        if (validHr !== undefined && sliceDur > 0) {
          bucketHrWeighted += validHr * sliceDur;
          bucketHrDurSec += sliceDur;
        }
        bucketElevGainM = safeAddElevationGainM(bucketElevGainM, sliceElev);
        const prevRemDist = remDist;
        remDist -= needed;
        remDur = Math.max(0, remDur - sliceDur);
        remElev = Math.max(0, remElev - sliceElev);
        flushSplit();
        if (remDist >= prevRemDist) break;
      }
    }
  }

  if (
    splits.length < maxSplits &&
    bucketDistM >= minTrailingSplitM &&
    bucketDurSec > 0
  ) {
    flushSplit();
  }

  return splits;
}

export function buildBoundedPolyline(
  points: ReadonlyArray<GeoPoint>,
  options?: {
    epsilonMeters?: number;
    maxPoints?: number;
    maxBytes?: number;
  }
): string | undefined {
  const valid = points.filter(isValidGeoPoint);
  if (valid.length < 2) return undefined;

  let epsilon = options?.epsilonMeters ?? 8;
  let maxPoints = Math.min(options?.maxPoints ?? 300, 340);
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_POLYLINE_BYTES;

  for (let attempt = 0; attempt < 8; attempt++) {
    const simplified = simplifyTrackDouglasPeucker(valid, epsilon, maxPoints);
    if (simplified.length < 2) return undefined;
    const encoded = encodePolyline(simplified);
    if (utf8ByteLength(encoded) < maxBytes) {
      return encoded;
    }
    maxPoints = Math.max(2, Math.floor(maxPoints * 0.75));
    epsilon *= 1.8;
  }

  const fallback = encodePolyline([valid[0]!, valid[valid.length - 1]!]);
  return utf8ByteLength(fallback) < maxBytes ? fallback : undefined;
}

export function hasPositiveHrZones(
  zones: { z1: number; z2: number; z3: number; z4: number; z5: number }
): boolean {
  return zones.z1 + zones.z2 + zones.z3 + zones.z4 + zones.z5 > 0;
}

export class ElevationGainTracker {
  private anchorEle: number | null = null;
  private totalGainM = 0;
  private readonly deadbandM: number;

  constructor(deadbandM = DEFAULT_ELEVATION_DEADBAND_M) {
    this.deadbandM =
      Number.isFinite(deadbandM) && deadbandM >= 0
        ? deadbandM
        : DEFAULT_ELEVATION_DEADBAND_M;
  }

  resetSegment(): void {
    this.anchorEle = null;
  }

  push(elevationM: number | undefined): number {
    if (typeof elevationM !== 'number' || !Number.isFinite(elevationM)) {
      return 0;
    }
    if (this.anchorEle === null) {
      this.anchorEle = elevationM;
      return 0;
    }
    const diff = elevationM - this.anchorEle;
    if (!Number.isFinite(diff)) {
      this.anchorEle = elevationM;
      return 0;
    }
    if (diff >= this.deadbandM) {
      if (diff > MAX_FINITE_ELEVATION_GAIN_M) {
        this.anchorEle = elevationM;
        return 0;
      }
      const prevTotal = this.totalGainM;
      this.totalGainM = safeAddElevationGainM(prevTotal, diff);
      this.anchorEle = elevationM;
      return Math.max(0, this.totalGainM - prevTotal);
    }
    if (diff <= -this.deadbandM) {
      this.anchorEle = elevationM;
    }
    return 0;
  }

  getTotalGainM(): number {
    return this.totalGainM;
  }
}
