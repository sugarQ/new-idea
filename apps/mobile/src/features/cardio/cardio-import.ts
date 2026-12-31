import {
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  detectCardioPRs,
  normalizeIsoTimestamp,
  parseFitFile,
  parseGpxFile,
  sha256Hex,
  type CardioPriorBests,
  type DetectedCardioPR,
  type ParsedFitActivity,
  type ParsedGpxActivity,
} from '@forgestride/science-engine';
import type {
  CardioDuplicateCheckResponse,
  CardioSessionInput,
  Sex,
  SportSubtype,
} from '@forgestride/shared-types';
import { enqueueMutation, type OutboxRow } from '@/db/outbox';
import type { SqliteDatabase } from '@/db/sqlite-adapter';
import type { ApiClient } from '@/services/api-client';
import { defaultCryptoAdapter, type CryptoAdapter } from '@/services/crypto-adapter';
import { DEDUP_MERGE_TOAST_MESSAGE } from '@/services/sync-engine';

export type ParsedCardioFile = ParsedFitActivity | ParsedGpxActivity;

export interface CardioPhysiologyContext {
  sex: Sex;
  hrRest: number;
  hrMax: number;
  thresholdPaceSecPerKm?: number;
}

export interface CardioPreviewSummary {
  activity: ParsedCardioFile;
  payload: CardioSessionInput;
  estimatedLoadAu: number;
  loadFormulaId: string;
  loadConfidence: 'high' | 'medium' | 'low';
  fatigueByMuscle: Partial<Record<string, number>>;
  detectedPrs: DetectedCardioPR[];
  pointCount: number;
}

export const SPORT_SUBTYPE_LABELS_ZH: Readonly<Record<SportSubtype, string>> = {
  run: '路跑',
  trail_run: '越野跑',
  cycle: '骑行',
  row: '划船',
  hike: '徒步',
  incline_walk: '坡度快走',
  hyrox: 'HYROX 混合',
  swim: '游泳',
  elliptical: '椭圆机',
  other: '其他有氧',
};

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function detectFileExtension(fileName: string): 'fit' | 'gpx' | 'unknown' {
  const lower = fileName.trim().toLowerCase();
  if (lower.endsWith('.fit')) return 'fit';
  if (lower.endsWith('.gpx')) return 'gpx';
  return 'unknown';
}

const MANUAL_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-](\d{2}):(\d{2}))?$/i;

function formatLocalOffset(offsetMinutesWest: number): string {
  // JS Date.getTimezoneOffset() returns UTC - local (e.g. -480 for UTC+08:00).
  const sign = offsetMinutesWest <= 0 ? '+' : '-';
  const absMin = Math.abs(Math.round(offsetMinutesWest));
  const hh = String(Math.floor(absMin / 60)).padStart(2, '0');
  const mm = String(absMin % 60).padStart(2, '0');
  return `${sign}${hh}:${mm}`;
}

/**
 * Formats a `Date` in local calendar time as `YYYY-MM-DDTHH:mm` so manual
 * cardio defaults match the local-time input label and parser across timezones.
 */
export function formatLocalDateTimeInput(date: Date = new Date()): string {
  const safeDate = Number.isFinite(date.getTime()) ? date : new Date();
  const year = String(safeDate.getFullYear()).padStart(4, '0');
  const month = String(safeDate.getMonth() + 1).padStart(2, '0');
  const day = String(safeDate.getDate()).padStart(2, '0');
  const hour = String(safeDate.getHours()).padStart(2, '0');
  const minute = String(safeDate.getMinutes()).padStart(2, '0');
  return `${year}-${month}-${day}T${hour}:${minute}`;
}

/**
 * Strictly parses manual local/ISO datetime input:
 * `YYYY-MM-DD[T ]HH:mm(:ss(.sss)?)?(Z|[+-]HH:MM)?`
 * - Validates real calendar dates (rejects Feb 30, Apr 31, month 13, etc.).
 * - Inserts `:00` before timezone offset when seconds are omitted.
 * - Appends explicit device local `±HH:MM` offset when omitted.
 * - Never falls back to `new Date().toISOString()`.
 */
export function parseManualLocalIsoDateTime(raw: string): string {
  const trimmed = raw.trim();
  const match = MANUAL_DATETIME_REGEX.exec(trimmed);
  if (!match) {
    throw new Error('开始时间格式无效，请使用 YYYY-MM-DDTHH:mm（可附带秒与时区偏移）');
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  const msPart = match[7] !== undefined ? match[7].padEnd(3, '0') : null;
  const tzPart = match[8];
  const tzHour = match[9] !== undefined ? Number(match[9]) : 0;
  const tzMin = match[10] !== undefined ? Number(match[10]) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    throw new Error('开始时间包含无效的日期或时间数值');
  }

  // Verify calendar day without JS rollover (e.g. rejects 2026-02-30).
  const calendarCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new Error('开始日期不存在，请检查年/月/日是否正确');
  }

  if (tzPart && tzPart.toUpperCase() !== 'Z') {
    if (tzHour > 23 || tzMin > 59) {
      throw new Error('开始时间的时区偏移无效');
    }
  }

  const secStr = String(second).padStart(2, '0');
  const fracStr = msPart !== null ? `.${msPart}` : '';
  let offsetStr: string;
  if (tzPart) {
    offsetStr = tzPart.toUpperCase() === 'Z' ? 'Z' : tzPart;
  } else {
    const localDate = new Date(year, month - 1, day, hour, minute, second);
    offsetStr = formatLocalOffset(localDate.getTimezoneOffset());
  }

  const isoCandidate = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${secStr}${fracStr}${offsetStr}`;
  const parsedMs = Date.parse(isoCandidate);
  if (!Number.isFinite(parsedMs)) {
    throw new Error('开始时间无法解析为有效时间戳');
  }
  return new Date(parsedMs).toISOString();
}

export function parseStrictRequiredNumber(raw: string, label: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`请输入${label}`);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new Error(`${label}必须为有效数字`);
  }
  return value;
}

export function parseStrictOptionalNumber(raw: string, label: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    throw new Error(`${label}必须为有效数字`);
  }
  return value;
}

export function buildCardioPayloadFromParsed(
  parsed: ParsedCardioFile,
  crypto: CryptoAdapter = defaultCryptoAdapter
): CardioSessionInput {
  const startedNorm = normalizeIsoTimestamp(parsed.startedAt);
  const endedNorm = normalizeIsoTimestamp(parsed.endedAt);
  if (!startedNorm || !endedNorm) {
    throw new Error('有氧文件包含无效的时间戳');
  }
  const startedAt = startedNorm.iso;
  const endedAt = endedNorm.iso;

  return {
    clientId: crypto.randomUuid(),
    title: parsed.title.slice(0, 120) || SPORT_SUBTYPE_LABELS_ZH[parsed.sportSubtype],
    sportSubtype: parsed.sportSubtype,
    source: parsed.source,
    externalId: parsed.externalId,
    startedAt,
    endedAt,
    durationMin: round2(Math.max(0.01, parsed.durationMin)),
    ...(parsed.distanceM !== undefined ? { distanceM: round1(parsed.distanceM) } : {}),
    ...(parsed.elevationGainM !== undefined
      ? { elevationGainM: Math.min(99999.9, round1(parsed.elevationGainM)) }
      : {}),
    ...(parsed.avgHr !== undefined ? { avgHr: Math.round(parsed.avgHr) } : {}),
    ...(parsed.maxHr !== undefined ? { maxHr: Math.round(parsed.maxHr) } : {}),
    ...(parsed.avgCadence !== undefined ? { avgCadence: Math.round(parsed.avgCadence) } : {}),
    ...(parsed.caloriesKcal !== undefined ? { caloriesKcal: Math.round(parsed.caloriesKcal) } : {}),
    ...(parsed.hrSamples.length > 0 ? { hrSamples: parsed.hrSamples } : {}),
    ...(parsed.hrZonesSec ? { hrZonesSec: parsed.hrZonesSec } : {}),
    ...(parsed.splits.length > 0 ? { splits: parsed.splits } : {}),
    ...(parsed.routePolyline ? { routePolyline: parsed.routePolyline } : {}),
  };
}

export function parseCardioFileForPreview(params: {
  fileName: string;
  bytes?: Uint8Array;
  text?: string;
  profile: CardioPhysiologyContext;
  priorBests?: CardioPriorBests;
  crypto?: CryptoAdapter;
}): CardioPreviewSummary {
  const ext = detectFileExtension(params.fileName);
  const crypto = params.crypto ?? defaultCryptoAdapter;
  let activity: ParsedCardioFile;

  if (ext === 'fit') {
    if (!params.bytes) {
      throw new Error('缺少 .fit 二进制文件内容');
    }
    activity = parseFitFile(params.bytes, {
      hrRest: params.profile.hrRest,
      hrMax: params.profile.hrMax,
    });
  } else if (ext === 'gpx') {
    const input = params.text ?? params.bytes;
    if (!input) {
      throw new Error('缺少 .gpx XML 文件内容');
    }
    activity = parseGpxFile(input, {
      hrRest: params.profile.hrRest,
      hrMax: params.profile.hrMax,
    });
  } else if (params.text && params.text.trimStart().startsWith('<')) {
    activity = parseGpxFile(params.text, {
      hrRest: params.profile.hrRest,
      hrMax: params.profile.hrMax,
    });
  } else if (params.bytes) {
    activity = parseFitFile(params.bytes, {
      hrRest: params.profile.hrRest,
      hrMax: params.profile.hrMax,
    });
  } else {
    throw new Error('仅支持 .fit 或 .gpx 文件格式');
  }

  // Ensure externalId always uses SHA-256 fingerprint of raw bytes/text.
  const fingerprint = params.bytes
    ? sha256Hex(params.bytes)
    : params.text
      ? sha256Hex(params.text)
      : activity.externalId;
  activity = { ...activity, externalId: fingerprint };

  const payload = buildCardioPayloadFromParsed(activity, crypto);
  const load = computeCardioSessionLoad(payload, params.profile);
  const fatigue = computeCardioMuscleFatigue(payload, params.profile);
  const detectedPrs = detectCardioPRs(
    {
      sportSubtype: activity.sportSubtype,
      durationMin: activity.durationMin,
      durationSec: activity.durationSec,
      distanceM: activity.distanceM,
      avgHr: activity.avgHr,
      hrRest: params.profile.hrRest,
      hrMax: params.profile.hrMax,
      trackPoints: activity.trackPoints,
      splits: activity.splits,
    },
    params.priorBests
  );

  return {
    activity,
    payload,
    estimatedLoadAu: round2(load.value),
    loadFormulaId: load.formulaId,
    loadConfidence: load.confidence,
    fatigueByMuscle: fatigue.fatigueByMuscle,
    detectedPrs,
    pointCount: activity.trackPoints.length,
  };
}

export interface DuplicatePrecheckOutcome {
  checkedOnline: boolean;
  response: CardioDuplicateCheckResponse | null;
}

/**
 * Calls `POST /v1/cardio/check-duplicate` pre-import; gracefully falls back to
 * offline queueing when unreachable so gym/trail imports never fail offline.
 */
export async function precheckCardioDuplicate(
  apiClient: Pick<ApiClient, 'checkCardioDuplicate'> | null,
  payload: CardioSessionInput
): Promise<DuplicatePrecheckOutcome> {
  if (!apiClient) {
    return { checkedOnline: false, response: null };
  }
  try {
    const response = await apiClient.checkCardioDuplicate({
      source: payload.source,
      ...(payload.externalId ? { externalId: payload.externalId } : {}),
      sportSubtype: payload.sportSubtype,
      startedAt: payload.startedAt,
      durationSec: Math.max(1, Math.round(payload.durationMin * 60)),
      hasHr: payload.avgHr !== undefined || (payload.hrSamples?.length ?? 0) > 0,
      hasPolyline: Boolean(payload.routePolyline),
      ...(payload.hrSamples ? { hrSampleCount: payload.hrSamples.length } : {}),
    });
    return { checkedOnline: true, response };
  } catch {
    return { checkedOnline: false, response: null };
  }
}

export function enqueueCardioMutation(
  db: SqliteDatabase,
  payload: CardioSessionInput,
  options: { nowMs?: number; crypto?: CryptoAdapter } = {}
): OutboxRow {
  const crypto = options.crypto ?? defaultCryptoAdapter;
  const nowMs = Math.floor(options.nowMs ?? Date.now());
  return enqueueMutation(db, {
    mutationId: crypto.randomUuid(),
    kind: 'upsert_cardio_session',
    entityClientId: payload.clientId,
    payload,
    clientUpdatedAt: new Date(nowMs).toISOString(),
    nowMs,
  });
}

export interface ManualCardioFormInput {
  sportSubtype: SportSubtype;
  title?: string;
  startedAtIso: string;
  durationMin: number;
  distanceKm?: number;
  elevationGainM?: number;
  avgHr?: number;
  maxHr?: number;
  rpe?: number;
}

const MAX_MANUAL_DURATION_MIN = 10_080; // 7 days
const MAX_MANUAL_DISTANCE_KM = 1_000;

export function buildManualCardioPayload(
  input: ManualCardioFormInput,
  crypto: CryptoAdapter = defaultCryptoAdapter
): CardioSessionInput {
  if (!Number.isFinite(input.durationMin) || input.durationMin < 0.01) {
    throw new Error('运动时长必须至少为 0.01 分钟');
  }
  if (input.durationMin > MAX_MANUAL_DURATION_MIN) {
    throw new Error('单次运动时长不能超过 10080 分钟（7 天）');
  }
  const durationMin = round2(input.durationMin);
  if (durationMin < 0.01) {
    throw new Error('运动时长必须至少为 0.01 分钟');
  }

  const startedAt = parseManualLocalIsoDateTime(input.startedAtIso);
  const startMs = Date.parse(startedAt);
  const durationMs = Math.round(durationMin * 60 * 1000);
  const endedAt = new Date(startMs + durationMs).toISOString();

  if (input.avgHr !== undefined) {
    if (!Number.isInteger(input.avgHr) || input.avgHr < 30 || input.avgHr > 235) {
      throw new Error('平均心率需为 30–235 bpm 之间的整数');
    }
  }
  if (input.maxHr !== undefined) {
    if (!Number.isInteger(input.maxHr) || input.maxHr < 30 || input.maxHr > 235) {
      throw new Error('最大心率需为 30–235 bpm 之间的整数');
    }
  }
  if (input.avgHr !== undefined && input.maxHr !== undefined && input.maxHr < input.avgHr) {
    throw new Error('最大心率不能低于平均心率');
  }

  if (input.rpe !== undefined) {
    if (!Number.isFinite(input.rpe) || input.rpe < 1 || input.rpe > 10) {
      throw new Error('体感 RPE 需在 1–10 之间');
    }
  }

  if (input.distanceKm !== undefined) {
    if (!Number.isFinite(input.distanceKm) || input.distanceKm < 0) {
      throw new Error('距离必须为非负数字');
    }
    if (input.distanceKm > MAX_MANUAL_DISTANCE_KM) {
      throw new Error('单次运动距离不能超过 1000 km');
    }
  }

  if (input.elevationGainM !== undefined) {
    if (!Number.isFinite(input.elevationGainM) || input.elevationGainM < 0) {
      throw new Error('爬升必须为非负数字');
    }
  }

  const rpe = input.rpe !== undefined ? round1(input.rpe) : undefined;
  const distanceM = input.distanceKm !== undefined ? round1(input.distanceKm * 1000) : undefined;
  const elevationGainM =
    input.elevationGainM !== undefined
      ? Math.min(99999.9, round1(input.elevationGainM))
      : undefined;

  const label = SPORT_SUBTYPE_LABELS_ZH[input.sportSubtype];
  const title = (input.title?.trim() || `${label}记录`).slice(0, 120);

  return {
    clientId: crypto.randomUuid(),
    title,
    sportSubtype: input.sportSubtype,
    source: 'manual',
    startedAt,
    endedAt,
    durationMin,
    ...(distanceM !== undefined ? { distanceM } : {}),
    ...(elevationGainM !== undefined ? { elevationGainM } : {}),
    ...(input.avgHr !== undefined ? { avgHr: input.avgHr } : {}),
    ...(input.maxHr !== undefined ? { maxHr: input.maxHr } : {}),
    ...(rpe !== undefined ? { rpe } : {}),
  };
}

export { DEDUP_MERGE_TOAST_MESSAGE };
