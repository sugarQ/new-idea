import {
  AnalyticsEventsBatchRequestSchema,
  AnalyticsEventsResponseSchema,
  ApiErrorResponseSchema,
  BodyLogRecordSchema,
  ExerciseTrendResponseSchema,
  HexagonInsightsResponseSchema,
  LoadSeriesResponseSchema,
  MuscleVolumeResponseSchema,
  PrArchiveResponseSchema,
  TodayInsightsResponseSchema,
  type AnalyticsEventInput,
  type AnalyticsEventsResponse,
  type BodyLogRecord,
  type BodyNutritionLogInput,
  type ExerciseTrendResponse,
  type HeatmapView,
  type HexagonInsightsResponse,
  type LoadSeriesResponse,
  type MuscleVolumeResponse,
  type PrArchiveResponse,
  type TodayInsightsResponse,
} from '@forgestride/shared-types';
import { ApiClientError, type ApiClient } from './api-client';
import { defaultCryptoAdapter, type CryptoAdapter } from './crypto-adapter';
import type { TokenStorageAdapter } from './secure-storage';

export type LoadSeriesRange = '7d' | '28d' | '90d';
export type ExerciseTrendRange = '1M' | '3M' | '6M' | '1Y' | 'ALL' | '90d';
export type BodyLogsRange = '30d' | '90d' | '1y' | 'all';
export type ExportArchiveFormat = 'json' | 'csv';

export interface BodyLogsResponse {
  items: BodyLogRecord[];
  limitedByFreeTier: boolean;
}

export interface UpsertBodyLogInput extends Omit<BodyNutritionLogInput, 'localDate' | 'source'> {
  localDate?: string;
  source?: 'manual' | 'healthkit';
  clientUpdatedAt?: string;
}

export interface ExportArchiveResult {
  format: ExportArchiveFormat;
  contentType: string;
  filename: string;
  rawText: string;
  byteLength: number;
}

export const INSIGHTS_QUERY_KEYS = {
  today: (view: HeatmapView = 'combined') => ['insights', 'today', view] as const,
  loadSeries: (range: LoadSeriesRange) => ['insights', 'load-series', range] as const,
  muscleVolume: (week: string = 'current') => ['insights', 'muscle-volume', week] as const,
  hexagon: () => ['insights', 'hexagon'] as const,
  exerciseTrend: (idOrSlug: string, range: ExerciseTrendRange) =>
    ['insights', 'exercise-trend', idOrSlug, range] as const,
  prs: () => ['insights', 'prs'] as const,
  bodyLogs: (range: BodyLogsRange) => ['insights', 'bodyLogs', range] as const,
} as const;

export interface InsightsApiDeps {
  getBaseUrl: () => string;
  tokenStorage: TokenStorageAdapter;
  refreshTokens: () => Promise<{ accessToken: string }>;
  getAuthEpoch?: () => number;
  getCurrentUserId?: () => string | null;
  fetchImpl?: typeof fetch;
  crypto?: CryptoAdapter;
  timeoutMs?: number;
}

export interface InsightsApi {
  getTodayInsights(view?: HeatmapView): Promise<TodayInsightsResponse>;
  getLoadSeries(range?: LoadSeriesRange): Promise<LoadSeriesResponse>;
  getMuscleVolume(week?: string): Promise<MuscleVolumeResponse>;
  getHexagonInsights(): Promise<HexagonInsightsResponse>;
  getExerciseTrend(idOrSlug: string, range?: ExerciseTrendRange): Promise<ExerciseTrendResponse>;
  getPrArchive(): Promise<PrArchiveResponse>;
  getBodyLogs(range?: BodyLogsRange): Promise<BodyLogsResponse>;
  upsertBodyLog(localDate: string, input: UpsertBodyLogInput): Promise<BodyLogRecord>;
  exportUserArchive(format: ExportArchiveFormat): Promise<ExportArchiveResult>;
  postAnalyticsEvents(events: AnalyticsEventInput[]): Promise<AnalyticsEventsResponse>;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

function decodeBase64UrlToBytes(segment: string): Uint8Array | null {
  if (!segment || !/^[A-Za-z0-9\-_]+={0,2}$/.test(segment)) {
    return null;
  }
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (normalized.length % 4 === 1) {
    return null;
  }
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    const idx = BASE64_ALPHABET.indexOf(normalized[i]!);
    if (idx < 0) return null;
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function decodeUtf8Bytes(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  }
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 1) {
    encoded += `%${bytes[i]!.toString(16).padStart(2, '0')}`;
  }
  return decodeURIComponent(encoded);
}

/**
 * Pure base64url JWT `sub` claim decoder safe for Hermes/RN and malformed tokens.
 */
export function decodeJwtSub(token: string | null | undefined): string | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const bytes = decodeBase64UrlToBytes(parts[1]);
    if (!bytes) return null;
    const jsonText = decodeUtf8Bytes(bytes);
    const payload = JSON.parse(jsonText) as unknown;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const sub = (payload as Record<string, unknown>).sub;
      return typeof sub === 'string' && sub.length > 0 ? sub : null;
    }
    return null;
  } catch {
    return null;
  }
}

export function isValidArchiveFilename(name: string): boolean {
  if (!name || name.length > 128) return false;
  if (name === '.' || name === '..' || name.startsWith('.') || name.includes('..')) {
    return false;
  }
  if (/[\x00-\x1f\x7f\\/"']/.test(name)) {
    return false;
  }
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name);
}

function sanitizeCandidateFilename(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /[\x00-\x1f\x7f"']/.test(trimmed)) return null;
  // Reject explicit traversal or nested directory paths to fall back safely.
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return null;
  }
  const base = trimmed.replace(/^.*[\\/]/, '');
  return isValidArchiveFilename(base) ? base : null;
}

function parseContentDispositionFilename(
  headerValue: string | null,
  fallbackFormat: ExportArchiveFormat
): string {
  if (headerValue) {
    const utf8Match = /filename\*=UTF-8''([^;\r\n]+)/i.exec(headerValue);
    if (utf8Match?.[1]) {
      try {
        const decoded = decodeURIComponent(utf8Match[1].trim());
        const safe = sanitizeCandidateFilename(decoded);
        if (safe) return safe;
      } catch {
        // Fallback below.
      }
    }
    const quotedMatch = /filename="([^"\r\n]+)"/i.exec(headerValue);
    if (quotedMatch?.[1]) {
      const safe = sanitizeCandidateFilename(quotedMatch[1]);
      if (safe) return safe;
    }
    const plainMatch = /filename=([^\s;\r\n]+)/i.exec(headerValue);
    if (plainMatch?.[1]) {
      const safe = sanitizeCandidateFilename(plainMatch[1]);
      if (safe) return safe;
    }
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  return `forgestride-archive-${todayIso}.${fallbackFormat}`;
}

function parseBodyLogsPayload(raw: unknown): BodyLogsResponse {
  if (Array.isArray(raw)) {
    return {
      items: raw.map((item) => BodyLogRecordSchema.parse(item)),
      limitedByFreeTier: false,
    };
  }
  if (raw !== null && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    const rawItems = Array.isArray(obj.items) ? obj.items : null;
    if (rawItems) {
      return {
        items: rawItems.map((item) => BodyLogRecordSchema.parse(item)),
        limitedByFreeTier: obj.limitedByFreeTier === true,
      };
    }
  }
  throw new Error('Invalid /v1/body-logs response shape');
}

function computeUtf8ByteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length;
}

interface RefreshFlightEntry {
  promise: Promise<string>;
  epoch: number | undefined;
  sub: string | null;
  userId: string | null | undefined;
}

export function createInsightsApi(deps: InsightsApiDeps): InsightsApi {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const crypto = deps.crypto ?? defaultCryptoAdapter;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let refreshInFlight: RefreshFlightEntry | null = null;

  const createSupersededError = (requestId: string): ApiClientError =>
    new ApiClientError({
      status: 401,
      code: 'AUTH_SUPERSEDED',
      message: '会话已变更，请重试',
      requestId,
    });

  const assertSameSession = (
    initialEpoch: number | undefined,
    initialUserId: string | null | undefined,
    initialSub: string | null,
    candidateAccessToken: string | null,
    requestId: string
  ): void => {
    if (initialEpoch !== undefined && deps.getAuthEpoch?.() !== initialEpoch) {
      throw createSupersededError(requestId);
    }
    if (initialUserId !== undefined && deps.getCurrentUserId?.() !== initialUserId) {
      throw createSupersededError(requestId);
    }
    if (initialSub !== null && decodeJwtSub(candidateAccessToken) !== initialSub) {
      throw createSupersededError(requestId);
    }
  };

  const ensureRefreshedAccessToken = async (
    failedAccessToken: string,
    initialEpoch: number | undefined,
    initialUserId: string | null | undefined,
    initialSub: string | null,
    requestId: string
  ): Promise<string> => {
    const current = await deps.tokenStorage.getTokens();
    if (!current?.accessToken) {
      throw createSupersededError(requestId);
    }
    const currentAccessToken = current.accessToken;
    assertSameSession(initialEpoch, initialUserId, initialSub, currentAccessToken, requestId);

    if (currentAccessToken !== failedAccessToken) {
      // Fail closed if identity cannot be verified via epoch, userId, or JWT sub.
      if (initialEpoch === undefined && initialUserId == null && initialSub === null) {
        throw createSupersededError(requestId);
      }
      return currentAccessToken;
    }

    const canReuseFlight =
      refreshInFlight !== null &&
      refreshInFlight.epoch === initialEpoch &&
      refreshInFlight.userId === initialUserId &&
      refreshInFlight.sub === initialSub;

    let flight: RefreshFlightEntry;
    if (canReuseFlight && refreshInFlight) {
      flight = refreshInFlight;
    } else {
      const nextFlight: RefreshFlightEntry = {
        epoch: initialEpoch,
        userId: initialUserId,
        sub: initialSub,
        promise: Promise.resolve('')
          .then(() => deps.refreshTokens())
          .then(async (res) => {
            const returnedToken =
              typeof res?.accessToken === 'string' && res.accessToken.trim().length > 0
                ? res.accessToken
                : null;
            if (!returnedToken) {
              throw createSupersededError(requestId);
            }
            const latestStored = await deps.tokenStorage.getTokens();
            if (!latestStored?.accessToken) {
              throw createSupersededError(requestId);
            }
            const latestAccessToken = latestStored.accessToken;
            assertSameSession(initialEpoch, initialUserId, initialSub, returnedToken, requestId);
            if (
              latestAccessToken !== failedAccessToken &&
              initialEpoch === undefined &&
              initialUserId == null &&
              initialSub === null
            ) {
              throw createSupersededError(requestId);
            }
            // Abort if storage rotated to a third distinct token (e.g. concurrent account switch).
            if (
              latestAccessToken !== failedAccessToken &&
              latestAccessToken !== returnedToken
            ) {
              throw createSupersededError(requestId);
            }
            return returnedToken;
          })
          .finally(() => {
            if (refreshInFlight === nextFlight) {
              refreshInFlight = null;
            }
          }),
      };
      refreshInFlight = nextFlight;
      flight = nextFlight;
    }

    const refreshedAccessToken = await flight.promise;
    assertSameSession(initialEpoch, initialUserId, initialSub, refreshedAccessToken, requestId);
    return refreshedAccessToken;
  };

  const buildErrorFromResponse = async (
    res: Response,
    fallbackRequestId: string
  ): Promise<ApiClientError> => {
    const requestId = res.headers.get('x-request-id') ?? fallbackRequestId;
    const text = await res.text().catch(() => '');
    try {
      const json = JSON.parse(text) as unknown;
      const parsed = ApiErrorResponseSchema.safeParse(json);
      if (parsed.success) {
        return new ApiClientError({
          status: res.status,
          code: parsed.data.error.code,
          message: parsed.data.error.message,
          details: parsed.data.error.details,
          requestId: parsed.data.error.requestId,
        });
      }
    } catch {
      // Non-JSON error body; fall through.
    }
    return new ApiClientError({
      status: res.status,
      code: `HTTP_${res.status}`,
      message: `请求失败（HTTP ${res.status}）`,
      requestId,
    });
  };

  const executeRequest = async <T>(
    path: string,
    init: { method?: 'GET' | 'PUT' | 'POST'; body?: unknown; accept?: string },
    consumeResponse: (res: Response, requestId: string) => Promise<T>,
    allowRefresh = true,
    overrideAccessToken?: string
  ): Promise<T> => {
    const requestId = crypto.randomUuid();
    const initialEpoch = deps.getAuthEpoch?.();
    const initialUserId = deps.getCurrentUserId?.();
    const tokens = overrideAccessToken === undefined ? await deps.tokenStorage.getTokens() : null;
    if (
      overrideAccessToken === undefined &&
      ((initialEpoch !== undefined && deps.getAuthEpoch?.() !== initialEpoch) ||
        (initialUserId !== undefined && deps.getCurrentUserId?.() !== initialUserId))
    ) {
      throw createSupersededError(requestId);
    }
    const accessToken =
      overrideAccessToken !== undefined ? overrideAccessToken : (tokens?.accessToken ?? null);
    const initialSub = accessToken ? decodeJwtSub(accessToken) : null;
    const url = `${stripTrailingSlash(deps.getBaseUrl())}${path}`;

    const headers: Record<string, string> = {
      'X-Request-Id': requestId,
      Accept: init.accept ?? 'application/json',
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    let serializedBody: string | undefined;
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(init.body);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let retryAccessToken: string | null = null;
    try {
      const res = await fetchImpl(url, {
        method: init.method ?? 'GET',
        headers,
        body: serializedBody,
        signal: controller.signal,
      });

      if (res.status === 401 && allowRefresh && accessToken) {
        retryAccessToken = await ensureRefreshedAccessToken(
          accessToken,
          initialEpoch,
          initialUserId,
          initialSub,
          requestId
        );
      } else if (!res.ok) {
        throw await buildErrorFromResponse(res, requestId);
      } else {
        return await consumeResponse(res, requestId);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        throw err;
      }
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      throw new ApiClientError({
        status: 0,
        code: isTimeout ? 'TIMEOUT' : 'NETWORK_ERROR',
        message: isTimeout ? '请求超时，请检查网络连接' : '网络连接失败，请稍后重试',
        requestId,
        isNetworkError: !isTimeout,
        isTimeout,
      });
    } finally {
      clearTimeout(timer);
    }

    return executeRequest(path, init, consumeResponse, false, retryAccessToken);
  };

  const requestJson = async (
    path: string,
    init: { method?: 'GET' | 'PUT' | 'POST'; body?: unknown } = {}
  ): Promise<{ data: unknown; requestId: string }> =>
    executeRequest(path, init, async (res, requestId) => {
      const text = await res.text();
      try {
        return { data: JSON.parse(text) as unknown, requestId };
      } catch {
        throw new ApiClientError({
          status: res.status,
          code: 'INVALID_JSON',
          message: '服务器返回了无效的 JSON 数据',
          requestId,
        });
      }
    });

  const parseOrThrow = <T>(
    schema: {
      safeParse: (
        input: unknown
      ) => { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } };
    },
    data: unknown,
    requestId: string
  ): T => {
    const parsed = schema.safeParse(data);
    if (!parsed.success) {
      throw new ApiClientError({
        status: 500,
        code: 'INVALID_RESPONSE',
        message: parsed.error.issues[0]?.message ?? '响应数据格式不匹配',
        requestId,
      });
    }
    return parsed.data;
  };

  return {
    async getTodayInsights(view = 'combined') {
      const { data, requestId } = await requestJson(
        `/v1/insights/today?view=${encodeURIComponent(view)}`
      );
      return parseOrThrow(TodayInsightsResponseSchema, data, requestId);
    },

    async getLoadSeries(range = '28d') {
      const { data, requestId } = await requestJson(
        `/v1/insights/load-series?range=${encodeURIComponent(range)}`
      );
      return parseOrThrow(LoadSeriesResponseSchema, data, requestId);
    },

    async getMuscleVolume(week = 'current') {
      const { data, requestId } = await requestJson(
        `/v1/insights/muscle-volume?week=${encodeURIComponent(week)}`
      );
      return parseOrThrow(MuscleVolumeResponseSchema, data, requestId);
    },

    async getHexagonInsights() {
      const { data, requestId } = await requestJson('/v1/insights/hexagon');
      return parseOrThrow(HexagonInsightsResponseSchema, data, requestId);
    },

    async getExerciseTrend(idOrSlug, range = '90d') {
      const { data, requestId } = await requestJson(
        `/v1/insights/exercises/${encodeURIComponent(idOrSlug)}/trend?range=${encodeURIComponent(range)}`
      );
      return parseOrThrow(ExerciseTrendResponseSchema, data, requestId);
    },

    async getPrArchive() {
      const { data, requestId } = await requestJson('/v1/insights/prs');
      return parseOrThrow(PrArchiveResponseSchema, data, requestId);
    },

    async getBodyLogs(range = '90d') {
      const { data, requestId } = await requestJson(
        `/v1/body-logs?range=${encodeURIComponent(range)}`
      );
      try {
        return parseBodyLogsPayload(data);
      } catch (err) {
        throw new ApiClientError({
          status: 500,
          code: 'INVALID_RESPONSE',
          message: err instanceof Error ? err.message : '身体记录数据格式无效',
          requestId,
        });
      }
    },

    async upsertBodyLog(localDate, input) {
      const payload = {
        ...input,
        localDate: input.localDate ?? localDate,
        source: input.source ?? 'manual',
      };
      const { data, requestId } = await requestJson(
        `/v1/body-logs/${encodeURIComponent(localDate)}`,
        {
          method: 'PUT',
          body: payload,
        }
      );
      return parseOrThrow(BodyLogRecordSchema, data, requestId);
    },

    async exportUserArchive(format) {
      const accept = format === 'csv' ? 'text/csv' : 'application/json';
      return executeRequest(
        `/v1/export/archive?format=${encodeURIComponent(format)}`,
        { accept },
        async (res) => {
          let rawText: string;
          let byteLength: number;
          if (typeof res.arrayBuffer === 'function') {
            const bytes = new Uint8Array(await res.arrayBuffer());
            rawText = decodeUtf8Bytes(bytes);
            byteLength = bytes.byteLength;
          } else {
            rawText = await res.text();
            byteLength = computeUtf8ByteLength(rawText);
          }
          const contentType =
            res.headers.get('content-type') ??
            (format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json; charset=utf-8');
          const filename = parseContentDispositionFilename(
            res.headers.get('content-disposition'),
            format
          );
          return {
            format,
            contentType,
            filename,
            rawText,
            byteLength,
          };
        }
      );
    },

    async postAnalyticsEvents(events) {
      const validatedBody = AnalyticsEventsBatchRequestSchema.parse({ events });
      const { data, requestId } = await requestJson('/v1/analytics/events', {
        method: 'POST',
        body: validatedBody,
      });
      return parseOrThrow(AnalyticsEventsResponseSchema, data, requestId);
    },
  };
}

export function createInsightsApiFromClient(deps: {
  apiClient: Pick<ApiClient, 'getBaseUrl' | 'refreshTokens'>;
  tokenStorage: TokenStorageAdapter;
  getAuthEpoch?: () => number;
  getCurrentUserId?: () => string | null;
}): InsightsApi {
  return createInsightsApi({
    getBaseUrl: () => deps.apiClient.getBaseUrl(),
    tokenStorage: deps.tokenStorage,
    refreshTokens: () => deps.apiClient.refreshTokens(),
    getAuthEpoch: deps.getAuthEpoch,
    getCurrentUserId: deps.getCurrentUserId,
  });
}
