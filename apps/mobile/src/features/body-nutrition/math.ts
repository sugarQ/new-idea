import type {
  BodyLogRecord,
  LoadSeriesPoint,
  ProteinStatus,
} from '@forgestride/shared-types';

const DAY_MS = 86_400_000;

export function roundTo(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

export function computeLeanMassKg(
  weightKg: number | null | undefined,
  bodyFatPct: number | null | undefined
): number | null {
  if (
    typeof weightKg !== 'number' ||
    !Number.isFinite(weightKg) ||
    weightKg <= 0 ||
    typeof bodyFatPct !== 'number' ||
    !Number.isFinite(bodyFatPct) ||
    bodyFatPct < 2 ||
    bodyFatPct > 70
  ) {
    return null;
  }
  return roundTo(weightKg * (1 - bodyFatPct / 100), 2);
}

export interface WeightMaInput {
  localDate: string;
  weightKg: number | null;
}

export interface WeightMaOutput extends WeightMaInput {
  weight7dMaKg: number | null;
}

export function parseLocalDateUtcMs(localDate: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);
  if (!m) return Number.NaN;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return Number.NaN;
  const ms = Date.UTC(year, month - 1, day);
  const d = new Date(ms);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return Number.NaN;
  }
  return ms;
}

export function isValidIsoCalendarDate(localDate: string): boolean {
  return Number.isFinite(parseLocalDateUtcMs(localDate));
}

function deduplicateByDateLastWins<T extends { localDate: string }>(
  logs: ReadonlyArray<T>
): T[] {
  const byDate = new Map<string, T>();
  for (const entry of logs) {
    byDate.set(entry.localDate, entry);
  }
  return [...byDate.values()].sort((a, b) => a.localDate.localeCompare(b.localDate));
}

/**
 * Computes inclusive 7-calendar-day moving average ending on each log's `localDate`.
 * Strictly rejects invalid calendar dates (e.g. `2026-02-30`), deduplicates same-date
 * rows (last write wins), and skips missing days and null weights matching server `body.ts`.
 */
export function computeWeight7dMovingAverage<T extends WeightMaInput>(
  logs: ReadonlyArray<T>
): Array<T & { weight7dMaKg: number | null }> {
  const deduped = deduplicateByDateLastWins(logs);
  const withMs = deduped.map((entry) => ({
    entry,
    ms: parseLocalDateUtcMs(entry.localDate),
  }));
  return withMs.map(({ entry, ms: endMs }) => {
    if (!Number.isFinite(endMs)) {
      return { ...entry, weight7dMaKg: null };
    }
    const startMs = endMs - 6 * DAY_MS;
    let sum = 0;
    let count = 0;
    for (const candidate of withMs) {
      if (!Number.isFinite(candidate.ms)) continue;
      if (candidate.ms < startMs || candidate.ms > endMs) continue;
      const w = candidate.entry.weightKg;
      if (typeof w === 'number' && Number.isFinite(w) && w > 0) {
        sum += w;
        count += 1;
      }
    }
    return {
      ...entry,
      weight7dMaKg: count > 0 ? roundTo(sum / count, 2) : null,
    };
  });
}

export interface ProteinTargetRange {
  minG: number;
  recommendedG: number;
  maxG: number;
  lowThresholdG: number;
  highThresholdG: number;
}

export function computeProteinTargetRange(
  weightKg: number,
  proteinTargetGPerKg = 1.8
): ProteinTargetRange {
  const safeWeight = Number.isFinite(weightKg) && weightKg > 0 ? weightKg : 70;
  const safeFactor =
    Number.isFinite(proteinTargetGPerKg) && proteinTargetGPerKg > 0 ? proteinTargetGPerKg : 1.8;
  const recommendedG = Math.round(safeWeight * safeFactor);
  return {
    minG: Math.round(safeWeight * 1.6),
    recommendedG,
    maxG: Math.round(safeWeight * 2.0),
    lowThresholdG: Math.round(safeWeight * safeFactor * 0.9),
    highThresholdG: Math.round(safeWeight * safeFactor * 1.1),
  };
}

/**
 * Exact 1:1 parity on valid finite inputs with `deriveProteinStatus` in `apps/api/src/routes/sync.ts`,
 * returning `null` safely on `NaN`, non-finite, or negative inputs.
 */
export function classifyProteinStatus(
  proteinGrams: number | null,
  weightKg: number | null,
  proteinTargetGPerKg = 1.8
): ProteinStatus | null {
  if (
    proteinGrams === null ||
    weightKg === null ||
    !Number.isFinite(proteinGrams) ||
    !Number.isFinite(weightKg) ||
    !Number.isFinite(proteinTargetGPerKg) ||
    proteinGrams < 0 ||
    weightKg <= 0 ||
    proteinTargetGPerKg <= 0
  ) {
    return null;
  }
  const target = weightKg * proteinTargetGPerKg;
  if (!Number.isFinite(target) || target <= 0) return null;
  if (proteinGrams < target * 0.9) return 'low';
  if (proteinGrams > target * 1.1) return 'high';
  return 'target';
}

export const PROTEIN_STATUS_LABELS_ZH: Readonly<Record<ProteinStatus, string>> = {
  low: '偏低',
  target: '达标',
  high: '充足',
};

export interface BodyLogPatchFields {
  weightKg?: number | null;
  bodyFatPct?: number | null;
  proteinGrams?: number | null;
  proteinStatus?: ProteinStatus | null;
  source?: 'manual' | 'healthkit';
}

export interface MergedBodyLogPayload {
  localDate: string;
  weightKg?: number;
  bodyFatPct?: number;
  proteinGrams?: number;
  proteinStatus?: ProteinStatus;
  source: 'manual' | 'healthkit';
}

function resolveFiniteField(
  patchVal: number | null | undefined,
  existingVal: number | null | undefined,
  predicate: (v: number) => boolean
): number | null {
  if (patchVal === null) return null;
  if (patchVal !== undefined) {
    if (typeof patchVal === 'number' && Number.isFinite(patchVal) && predicate(patchVal)) {
      return patchVal;
    }
    return typeof existingVal === 'number' && Number.isFinite(existingVal) && predicate(existingVal)
      ? existingVal
      : null;
  }
  return typeof existingVal === 'number' && Number.isFinite(existingVal) && predicate(existingVal)
    ? existingVal
    : null;
}

/**
 * Prevents `PUT /v1/body-logs/:localDate` full-replacement semantics from wiping omitted fields to null,
 * while honoring explicit `null` clears and rejecting non-finite/negative numeric patches.
 */
export function mergeBodyLogPatch(
  localDate: string,
  existing: Partial<Pick<BodyLogRecord, 'weightKg' | 'bodyFatPct' | 'proteinGrams' | 'proteinStatus' | 'source'>> | null | undefined,
  patch: BodyLogPatchFields,
  proteinTargetGPerKg = 1.8
): MergedBodyLogPayload {
  const weightKg = resolveFiniteField(patch.weightKg, existing?.weightKg, (v) => v > 0 && v <= 300);
  const bodyFatPct = resolveFiniteField(patch.bodyFatPct, existing?.bodyFatPct, (v) => v >= 2 && v <= 70);
  const proteinGrams = resolveFiniteField(patch.proteinGrams, existing?.proteinGrams, (v) => v >= 0 && v <= 600);

  let proteinStatus: ProteinStatus | null = null;
  if (patch.proteinStatus === null) {
    proteinStatus = null;
  } else if (patch.proteinStatus !== undefined) {
    proteinStatus = patch.proteinStatus;
  } else if (patch.weightKg === null || patch.proteinGrams === null) {
    proteinStatus = classifyProteinStatus(proteinGrams, weightKg, proteinTargetGPerKg);
  } else if (proteinGrams !== null && weightKg !== null) {
    proteinStatus = classifyProteinStatus(proteinGrams, weightKg, proteinTargetGPerKg);
  } else {
    proteinStatus = existing?.proteinStatus ?? null;
  }

  const out: MergedBodyLogPayload = {
    localDate,
    source: patch.source ?? existing?.source ?? 'manual',
  };
  if (weightKg !== null) out.weightKg = roundTo(weightKg, 2);
  if (bodyFatPct !== null) out.bodyFatPct = roundTo(bodyFatPct, 1);
  if (proteinGrams !== null) out.proteinGrams = Math.round(proteinGrams);
  if (proteinStatus !== null) out.proteinStatus = proteinStatus;
  return out;
}

export interface WeeklyCorrelationPoint {
  weekStart: string;
  label: string;
  weeklyLoadAu: number;
  avgWeight7dMaKg: number | null;
  proteinAttainmentPct: number | null;
  logDays: number;
}

function getIsoMondayDate(localDate: string): string | null {
  const ms = parseLocalDateUtcMs(localDate);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  return d.toISOString().slice(0, 10);
}

export function correlateBodyWithWeeklyLoad(
  bodyLogs: ReadonlyArray<Pick<BodyLogRecord, 'localDate' | 'weightKg' | 'weight7dMaKg' | 'proteinGrams' | 'proteinStatus'>>,
  loadSeries: ReadonlyArray<Pick<LoadSeriesPoint, 'localDate' | 'totalLoadAu'>>,
  proteinTargetGPerKg = 1.8
): WeeklyCorrelationPoint[] {
  const dedupedLogs = deduplicateByDateLastWins(bodyLogs);
  const precomputedByDate = new Map<string, number | null>();
  for (const row of dedupedLogs) {
    precomputedByDate.set(row.localDate, row.weight7dMaKg ?? null);
  }
  const logsWithMa = computeWeight7dMovingAverage(dedupedLogs);

  const weekMap = new Map<
    string,
    {
      loadAu: number;
      maWeights: number[];
      proteinEvaluated: number;
      proteinMet: number;
      logDays: number;
    }
  >();

  const ensureBucket = (weekStart: string) => {
    let bucket = weekMap.get(weekStart);
    if (!bucket) {
      bucket = {
        loadAu: 0,
        maWeights: [],
        proteinEvaluated: 0,
        proteinMet: 0,
        logDays: 0,
      };
      weekMap.set(weekStart, bucket);
    }
    return bucket;
  };

  for (const pt of loadSeries) {
    const weekStart = getIsoMondayDate(pt.localDate);
    if (!weekStart) continue;
    const loadVal =
      typeof pt.totalLoadAu === 'number' && Number.isFinite(pt.totalLoadAu) && pt.totalLoadAu >= 0
        ? pt.totalLoadAu
        : 0;
    ensureBucket(weekStart).loadAu += loadVal;
  }

  for (const log of logsWithMa) {
    const weekStart = getIsoMondayDate(log.localDate);
    if (!weekStart) continue;
    const bucket = ensureBucket(weekStart);
    bucket.logDays += 1;
    const precomputed = precomputedByDate.get(log.localDate);
    const maVal =
      typeof precomputed === 'number' && Number.isFinite(precomputed) && precomputed > 0
        ? precomputed
        : typeof log.weight7dMaKg === 'number' && Number.isFinite(log.weight7dMaKg) && log.weight7dMaKg > 0
          ? log.weight7dMaKg
          : typeof log.weightKg === 'number' && Number.isFinite(log.weightKg) && log.weightKg > 0
            ? log.weightKg
            : null;
    if (maVal !== null && Number.isFinite(maVal) && maVal > 0) {
      bucket.maWeights.push(maVal);
    }
    const derivedStatus =
      log.proteinStatus ??
      classifyProteinStatus(log.proteinGrams ?? null, log.weightKg ?? null, proteinTargetGPerKg);
    if (derivedStatus !== null) {
      bucket.proteinEvaluated += 1;
      if (derivedStatus === 'target' || derivedStatus === 'high') {
        bucket.proteinMet += 1;
      }
    }
  }

  return [...weekMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([weekStart, bucket]) => ({
      weekStart,
      label: weekStart.slice(5),
      weeklyLoadAu: roundTo(bucket.loadAu, 1),
      avgWeight7dMaKg:
        bucket.maWeights.length > 0
          ? roundTo(
              bucket.maWeights.reduce((acc, v) => acc + v, 0) / bucket.maWeights.length,
              2
            )
          : null,
      proteinAttainmentPct:
        bucket.proteinEvaluated > 0
          ? Math.round((bucket.proteinMet / bucket.proteinEvaluated) * 100)
          : null,
      logDays: bucket.logDays,
    }));
}
