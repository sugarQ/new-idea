import {
  ApiErrorResponseSchema,
  AuthTokenResponseSchema,
  CardioDuplicateCheckResponseSchema,
  DeleteUserResponseSchema,
  ExerciseRecordSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  TemplateRecordSchema,
  UndoMergeResponseSchema,
  UserProfileSchema,
  createCursorPageSchema,
  type AppleAuthRequest,
  type AuthTokenResponse,
  type CardioDuplicateCheckRequest,
  type CardioDuplicateCheckResponse,
  type CreateCustomExercise,
  type CreateTemplate,
  type CursorPage,
  type DeleteUserResponse,
  type ExerciseListQuery,
  type ExerciseRecord,
  type LogoutRequest,
  type SessionDetail,
  type SessionListQuery,
  type SessionSummary,
  type SmsSendRequest,
  type SmsVerifyRequest,
  type SyncMutationsRequest,
  type SyncMutationsResponse,
  type TemplateRecord,
  type UndoMergeResponse,
  type UpdateCustomExercise,
  type UpdateTemplate,
  type UpdateUserProfile,
  type UserProfile,
} from '@forgestride/shared-types';
import { defaultCryptoAdapter, type CryptoAdapter } from './crypto-adapter';
import type { StoredTokens, TokenStorageAdapter } from './secure-storage';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId: string;
  readonly isNetworkError: boolean;
  readonly isTimeout: boolean;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
    isNetworkError?: boolean;
    isTimeout?: boolean;
  }) {
    super(params.message);
    this.name = 'ApiClientError';
    this.status = params.status;
    this.code = params.code;
    this.details = params.details;
    this.requestId = params.requestId;
    this.isNetworkError = Boolean(params.isNetworkError);
    this.isTimeout = Boolean(params.isTimeout);
  }
}

export interface SmsSendResponse {
  sent: boolean;
  cooldownSec: number;
  expiresInSec: number;
}

export interface SaveSessionAsTemplateInput {
  name?: string;
  description?: string | null;
  targetType?: 'strength' | 'hybrid';
  sortOrder?: number;
}

export interface MarkHealthKitExportedResponse {
  id: string;
  healthkitExportedAt: string;
}

export type ExerciseListResult =
  | { notModified: true; etag: string | null }
  | { notModified: false; items: ExerciseRecord[]; etag: string | null };

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface ApiClientConfig {
  baseUrl?: string;
  tokenStorage: TokenStorageAdapter;
  fetchImpl?: FetchLike;
  crypto?: CryptoAdapter;
  timeoutMs?: number;
  onAuthExpired?: () => void;
  onTokensUpdated?: (tokens: StoredTokens) => void;
}

interface InternalRequestOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  sendEmptyJsonObject?: boolean;
  headers?: Record<string, string>;
  auth?: 'required' | 'optional' | 'none';
  skipRefresh?: boolean;
  allowEmpty204?: boolean;
  allowNotModified304?: boolean;
  retriedAfterRefresh?: boolean;
}

interface RefreshFlightResult {
  tokens: StoredTokens;
  authResponse: AuthTokenResponse | null;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const SessionCursorPageSchema = createCursorPageSchema(SessionSummarySchema);

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function getDefaultBaseUrl(): string {
  const envUrl =
    typeof process !== 'undefined' && process.env
      ? process.env.EXPO_PUBLIC_API_BASE_URL
      : undefined;
  return normalizeBaseUrl(envUrl && envUrl.trim().length > 0 ? envUrl : 'http://localhost:3000');
}

function buildQueryString(
  query?: Record<string, string | number | boolean | undefined | null>
): string {
  if (!query) return '';
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
  }
  return pairs.length > 0 ? `?${pairs.join('&')}` : '';
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const lower = name.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

function parseSmsSendResponse(data: unknown, requestId: string, status: number): SmsSendResponse {
  if (!data || typeof data !== 'object') {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: '验证码接口返回格式无效',
      requestId,
    });
  }
  const obj = data as Record<string, unknown>;
  if (
    typeof obj.sent !== 'boolean' ||
    typeof obj.cooldownSec !== 'number' ||
    typeof obj.expiresInSec !== 'number'
  ) {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: '验证码接口字段缺失',
      requestId,
    });
  }
  return {
    sent: obj.sent,
    cooldownSec: obj.cooldownSec,
    expiresInSec: obj.expiresInSec,
  };
}

function parseExerciseListResponse(
  data: unknown,
  requestId: string,
  status: number
): ExerciseRecord[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items)) {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: '动作列表返回格式无效',
      requestId,
    });
  }
  const itemsRaw = (data as { items: unknown[] }).items;
  const parsed: ExerciseRecord[] = [];
  for (const item of itemsRaw) {
    const result = ExerciseRecordSchema.safeParse(item);
    if (!result.success) {
      throw new ApiClientError({
        status,
        code: 'INVALID_RESPONSE',
        message: '动作数据校验失败',
        details: result.error.issues,
        requestId,
      });
    }
    parsed.push(result.data);
  }
  return parsed;
}

function parseTemplateListResponse(
  data: unknown,
  requestId: string,
  status: number
): TemplateRecord[] {
  if (!data || typeof data !== 'object' || !Array.isArray((data as { items?: unknown }).items)) {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: '训练模板列表返回格式无效',
      requestId,
    });
  }
  const itemsRaw = (data as { items: unknown[] }).items;
  const parsed: TemplateRecord[] = [];
  for (const item of itemsRaw) {
    const result = TemplateRecordSchema.safeParse(item);
    if (!result.success) {
      throw new ApiClientError({
        status,
        code: 'INVALID_RESPONSE',
        message: '训练模板校验失败',
        details: result.error.issues,
        requestId,
      });
    }
    parsed.push(result.data);
  }
  return parsed;
}

function parseHealthKitExportedResponse(
  data: unknown,
  requestId: string,
  status: number
): MarkHealthKitExportedResponse {
  if (!data || typeof data !== 'object') {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: 'HealthKit 回写响应格式无效',
      requestId,
    });
  }
  const obj = data as Record<string, unknown>;
  if (typeof obj.id !== 'string' || typeof obj.healthkitExportedAt !== 'string') {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: 'HealthKit 回写响应缺少必要字段',
      requestId,
    });
  }
  return {
    id: obj.id,
    healthkitExportedAt: obj.healthkitExportedAt,
  };
}

function parseWithSchema<T>(
  schema: {
    safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: { issues: unknown } };
  },
  data: unknown,
  requestId: string,
  status: number,
  label: string
): T {
  const result = schema.safeParse(data);
  if (!result.success) {
    throw new ApiClientError({
      status,
      code: 'INVALID_RESPONSE',
      message: `${label}响应校验失败`,
      details: result.error.issues,
      requestId,
    });
  }
  return result.data;
}

export interface ApiClient {
  getBaseUrl(): string;
  setBaseUrl(url: string): void;
  bumpAuthEpoch(): number;
  sendSmsOtp(input: SmsSendRequest): Promise<SmsSendResponse>;
  verifySmsOtp(input: SmsVerifyRequest): Promise<AuthTokenResponse>;
  signInWithApple(input: AppleAuthRequest, options?: { bindToCurrentUser?: boolean }): Promise<AuthTokenResponse>;
  refreshTokens(explicitRefreshToken?: string): Promise<AuthTokenResponse>;
  logout(input?: LogoutRequest): Promise<void>;
  getMe(): Promise<UserProfile>;
  updateMe(patch: UpdateUserProfile): Promise<UserProfile>;
  deleteMe(): Promise<DeleteUserResponse>;
  getExercises(query?: ExerciseListQuery, cachedEtag?: string | null): Promise<ExerciseListResult>;
  createExercise(input: CreateCustomExercise): Promise<ExerciseRecord>;
  updateExercise(idOrSlug: string, patch: UpdateCustomExercise): Promise<ExerciseRecord>;
  getTemplates(): Promise<TemplateRecord[]>;
  createTemplate(input: CreateTemplate): Promise<TemplateRecord>;
  updateTemplate(id: string, patch: UpdateTemplate): Promise<TemplateRecord>;
  deleteTemplate(id: string): Promise<void>;
  saveSessionAsTemplate(
    sessionIdOrClientId: string,
    input?: SaveSessionAsTemplateInput
  ): Promise<TemplateRecord>;
  syncMutations(request: SyncMutationsRequest): Promise<SyncMutationsResponse>;
  getSessions(query?: Partial<SessionListQuery>): Promise<CursorPage<SessionSummary>>;
  getSession(idOrClientId: string): Promise<SessionDetail>;
  markSessionHealthKitExported(
    idOrClientId: string,
    exportedAt?: string
  ): Promise<MarkHealthKitExportedResponse>;
  undoSessionMerge(idOrClientId: string): Promise<UndoMergeResponse>;
  checkCardioDuplicate(input: CardioDuplicateCheckRequest): Promise<CardioDuplicateCheckResponse>;
}

/**
 * Typed HTTP client implementing:
 * - `Authorization: Bearer <accessToken>` + `X-Request-Id`
 * - `ETag` / `If-None-Match` (`304`) for exercises
 * - Empty `204` / `304` handling without `res.json()`
 * - `Content-Type: application/json` + `{}` on optional-body POSTs
 * - **Single-flight refresh mutex** shared across 401 retries and explicit `refreshTokens()`
 * - Monotonic `authEpoch` preventing logout resurrection and cross-user Bearer substitution
 * - Transient refresh failures preserve Keychain tokens instead of forcing logout
 */
export function createApiClient(config: ApiClientConfig): ApiClient {
  let baseUrl = normalizeBaseUrl(config.baseUrl ?? getDefaultBaseUrl());
  const fetchImpl = config.fetchImpl ?? fetch;
  const crypto = config.crypto ?? defaultCryptoAdapter;
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const { tokenStorage } = config;

  // Monotonic generation bumped on logout / explicit clear / account switch / 401-403 refresh rejection.
  let authEpoch = 0;
  // Monotonic generation bumped ONLY on explicit auth transitions (bumpAuthEpoch, logout, login starts).
  // Not bumped on background 401/403 refresh expiry so an old session's late expiry cannot abort a fresh login.
  let explicitAuthEpoch = 0;
  // Single-flight promise shared by concurrent 401 callers and explicit refreshTokens().
  let refreshInFlight: Promise<RefreshFlightResult | null> | null = null;
  let refreshInFlightExplicit = false;
  let refreshInFlightEpoch: number | null = null;

  async function executeRefreshSingleFlight(
    failedAccessToken: string | null,
    expectedEpoch: number,
    explicitRefreshToken?: string
  ): Promise<RefreshFlightResult | null> {
    while (refreshInFlight) {
      if (
        !explicitRefreshToken &&
        !refreshInFlightExplicit &&
        refreshInFlightEpoch === expectedEpoch
      ) {
        return refreshInFlight;
      }
      await refreshInFlight.catch(() => null);
    }

    const epochAtStart = authEpoch;
    if (expectedEpoch !== epochAtStart) {
      return null;
    }

    const flight = (async (): Promise<RefreshFlightResult | null> => {
      let expectedRefreshToken: string | null = explicitRefreshToken ?? null;
      try {
        const stored = explicitRefreshToken
          ? { accessToken: '', refreshToken: explicitRefreshToken }
          : await tokenStorage.getTokens();

        if (epochAtStart !== authEpoch) {
          return null;
        }

        if (!stored?.refreshToken) {
          if (!explicitRefreshToken && epochAtStart === authEpoch) {
            authEpoch += 1;
            config.onAuthExpired?.();
          }
          return null;
        }

        expectedRefreshToken = stored.refreshToken;

        // Another request may have already rotated tokens before this 401 returned.
        if (failedAccessToken !== null && stored.accessToken !== failedAccessToken) {
          return { tokens: stored, authResponse: null };
        }

        const response = await requestRaw({
          method: 'POST',
          path: '/v1/auth/refresh',
          body: { refreshToken: stored.refreshToken },
          auth: 'none',
          skipRefresh: true,
        });

        // Never resurrect a logged-out session or overwrite a newly logged-in user's tokens.
        if (epochAtStart !== authEpoch) {
          return null;
        }

        const parsed = parseWithSchema(
          AuthTokenResponseSchema,
          response.data,
          response.requestId,
          response.status,
          '刷新登录态'
        );

        const nextTokens: StoredTokens = {
          accessToken: parsed.accessToken,
          refreshToken: parsed.refreshToken,
        };

        if (epochAtStart !== authEpoch) {
          return null;
        }

        const shouldCommit = () => epochAtStart === authEpoch;
        let committed = false;
        if (tokenStorage.setTokensIfMatch) {
          committed = await tokenStorage.setTokensIfMatch(expectedRefreshToken, nextTokens, {
            shouldCommit,
          });
        } else {
          await tokenStorage.setTokens(nextTokens, { shouldCommit });
          committed = shouldCommit();
        }
        if (!committed || epochAtStart !== authEpoch) {
          // If logout/switch raced right during setTokens, avoid stale callback.
          return null;
        }
        config.onTokensUpdated?.(nextTokens);
        return { tokens: nextTokens, authResponse: parsed };
      } catch (err) {
        if (epochAtStart !== authEpoch) {
          return null;
        }
        // Only clear credentials when the refresh endpoint explicitly rejects with 401 or 403.
        if (err instanceof ApiClientError && (err.status === 401 || err.status === 403)) {
          if (explicitRefreshToken) {
            // Let transient Keychain read errors propagate without wiping tokens or firing onAuthExpired.
            const currentStored = await tokenStorage.getTokens();
            if (epochAtStart !== authEpoch) {
              return null;
            }
            if (!currentStored || currentStored.refreshToken !== explicitRefreshToken) {
              return null;
            }
          }
          if (epochAtStart !== authEpoch) {
            return null;
          }
          const expireEpoch = ++authEpoch;
          const shouldCommit = () => authEpoch === expireEpoch;
          try {
            if (expectedRefreshToken !== null && tokenStorage.clearTokensIfMatch) {
              await tokenStorage.clearTokensIfMatch(expectedRefreshToken, { shouldCommit });
            } else if (authEpoch === expireEpoch) {
              await tokenStorage.clearTokens();
            }
          } finally {
            if (authEpoch === expireEpoch) {
              config.onAuthExpired?.();
            }
          }
          return null;
        }
        // Transient failures (429, 5xx, network, timeout, malformed/empty 200, Keychain I/O)
        // MUST preserve stored tokens and propagate to caller.
        throw err;
      }
    })();

    refreshInFlight = flight;
    refreshInFlightExplicit = Boolean(explicitRefreshToken);
    refreshInFlightEpoch = epochAtStart;
    try {
      return await flight;
    } finally {
      if (refreshInFlight === flight) {
        refreshInFlight = null;
        refreshInFlightExplicit = false;
        refreshInFlightEpoch = null;
      }
    }
  }

  async function requestRaw(opts: InternalRequestOptions): Promise<{
    status: number;
    data: unknown;
    headers: Headers;
    requestId: string;
  }> {
    const requestId = crypto.randomUuid();
    const requestAuthEpoch = authEpoch;
    const headers: Record<string, string> = {
      'X-Request-Id': requestId,
      ...(opts.headers ?? {}),
    };

    let accessTokenUsed: string | null = null;
    if (opts.auth !== 'none') {
      const tokens = await tokenStorage.getTokens();
      if (requestAuthEpoch !== authEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId,
        });
      }
      if (tokens?.accessToken) {
        accessTokenUsed = tokens.accessToken;
        if (!hasHeaderCaseInsensitive(headers, 'Authorization')) {
          headers.Authorization = `Bearer ${tokens.accessToken}`;
        }
      } else if (opts.auth === 'required') {
        throw new ApiClientError({
          status: 401,
          code: 'UNAUTHORIZED',
          message: '请先登录后再继续操作',
          requestId,
        });
      }
    }

    const shouldSendBody = opts.body !== undefined || opts.sendEmptyJsonObject === true;
    if (shouldSendBody && !hasHeaderCaseInsensitive(headers, 'Content-Type')) {
      headers['Content-Type'] = 'application/json';
    }

    const url = `${baseUrl}${opts.path}${buildQueryString(opts.query)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let res: Response;
    let responseRequestId = requestId;
    let text = '';
    let shouldRetryAfter401 = false;

    try {
      res = await fetchImpl(url, {
        method: opts.method,
        headers,
        body: shouldSendBody ? JSON.stringify(opts.body ?? {}) : undefined,
        signal: controller.signal,
      });

      responseRequestId = res.headers.get('x-request-id') ?? requestId;

      if (res.status === 304 && opts.allowNotModified304) {
        return { status: 304, data: null, headers: res.headers, requestId: responseRequestId };
      }

      if (res.status === 204 && opts.allowEmpty204) {
        return { status: 204, data: null, headers: res.headers, requestId: responseRequestId };
      }

      if (
        res.status === 401 &&
        opts.auth !== 'none' &&
        !opts.skipRefresh &&
        !opts.retriedAfterRefresh &&
        !opts.path.startsWith('/v1/auth/')
      ) {
        shouldRetryAfter401 = true;
      } else {
        // Keep AbortController timer active through response body reading.
        text = await res.text();
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        throw err;
      }
      const timedOut = isAbortError(err);
      throw new ApiClientError({
        status: 0,
        code: timedOut ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
        message: timedOut ? '请求超时，请检查网络连接' : '网络连接不可用，已离线暂存',
        requestId: responseRequestId,
        isNetworkError: !timedOut,
        isTimeout: timedOut,
      });
    } finally {
      clearTimeout(timer);
    }

    if (shouldRetryAfter401) {
      if (requestAuthEpoch !== authEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: responseRequestId,
        });
      }

      const refreshed = await executeRefreshSingleFlight(accessTokenUsed, requestAuthEpoch);
      if (refreshed && requestAuthEpoch === authEpoch) {
        return requestRaw({
          ...opts,
          retriedAfterRefresh: true,
        });
      }
      throw new ApiClientError({
        status: 401,
        code: 'AUTH_EXPIRED',
        message: '登录状态已过期，请重新登录',
        requestId: responseRequestId,
      });
    }

    let jsonBody: unknown = null;
    if (text.trim().length > 0) {
      try {
        jsonBody = JSON.parse(text) as unknown;
      } catch {
        if (res.ok) {
          throw new ApiClientError({
            status: res.status,
            code: 'INVALID_JSON',
            message: '服务端返回了无法解析的响应',
            requestId: responseRequestId,
          });
        }
      }
    } else if (res.ok) {
      throw new ApiClientError({
        status: res.status,
        code: 'INVALID_RESPONSE',
        message: '服务端返回了空响应',
        requestId: responseRequestId,
      });
    }

    if (!res.ok) {
      const envelope = ApiErrorResponseSchema.safeParse(jsonBody);
      if (envelope.success) {
        throw new ApiClientError({
          status: res.status,
          code: envelope.data.error.code,
          message: envelope.data.error.message,
          details: envelope.data.error.details,
          requestId: envelope.data.error.requestId,
        });
      }
      throw new ApiClientError({
        status: res.status,
        code: `HTTP_${res.status}`,
        message: `请求失败（HTTP ${res.status}）`,
        details: jsonBody ?? text,
        requestId: responseRequestId,
      });
    }

    return {
      status: res.status,
      data: jsonBody,
      headers: res.headers,
      requestId: responseRequestId,
    };
  }

  return {
    getBaseUrl() {
      return baseUrl;
    },
    setBaseUrl(url: string) {
      baseUrl = normalizeBaseUrl(url);
    },
    bumpAuthEpoch() {
      authEpoch += 1;
      explicitAuthEpoch += 1;
      return authEpoch;
    },

    async sendSmsOtp(input) {
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/auth/sms/send',
        body: input,
        auth: 'none',
        skipRefresh: true,
      });
      return parseSmsSendResponse(res.data, res.requestId, res.status);
    },

    async verifySmsOtp(input) {
      const loginExplicitEpoch = ++explicitAuthEpoch;
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/auth/sms/verify',
        body: input,
        auth: 'none',
        skipRefresh: true,
      });
      if (explicitAuthEpoch !== loginExplicitEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: res.requestId,
        });
      }
      const parsed = parseWithSchema(
        AuthTokenResponseSchema,
        res.data,
        res.requestId,
        res.status,
        '短信登录'
      );
      const tokens: StoredTokens = {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
      };
      if (explicitAuthEpoch !== loginExplicitEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: res.requestId,
        });
      }
      const loginEpoch = ++authEpoch;
      const shouldCommit = () =>
        authEpoch === loginEpoch && explicitAuthEpoch === loginExplicitEpoch;
      await tokenStorage.setTokens(tokens, { shouldCommit });
      if (authEpoch !== loginEpoch || explicitAuthEpoch !== loginExplicitEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重新登录',
          requestId: res.requestId,
        });
      }
      config.onTokensUpdated?.(tokens);
      return parsed;
    },

    async signInWithApple(input, options) {
      const isBind = Boolean(options?.bindToCurrentUser);
      const epochAtStart = authEpoch;
      const loginExplicitEpoch = isBind ? explicitAuthEpoch : ++explicitAuthEpoch;
      let boundRefreshToken: string | null = null;
      if (isBind) {
        boundRefreshToken = (await tokenStorage.getTokens())?.refreshToken ?? null;
        if (epochAtStart !== authEpoch) {
          throw new ApiClientError({
            status: 401,
            code: 'AUTH_EXPIRED',
            message: '登录状态已变更，请重新绑定 Apple 账号',
            requestId: crypto.randomUuid(),
          });
        }
      }
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/auth/apple',
        body: input,
        auth: isBind ? 'required' : 'none',
        skipRefresh: true,
      });
      if (!isBind && explicitAuthEpoch !== loginExplicitEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: res.requestId,
        });
      }
      const parsed = parseWithSchema(
        AuthTokenResponseSchema,
        res.data,
        res.requestId,
        res.status,
        'Apple 登录'
      );
      const tokens: StoredTokens = {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
      };
      if (isBind) {
        if (epochAtStart !== authEpoch) {
          throw new ApiClientError({
            status: 401,
            code: 'AUTH_EXPIRED',
            message: '登录状态已变更，请重新绑定 Apple 账号',
            requestId: res.requestId,
          });
        }
        const shouldCommit = () => epochAtStart === authEpoch;
        let committed = false;
        if (boundRefreshToken !== null && tokenStorage.setTokensIfMatch) {
          committed = await tokenStorage.setTokensIfMatch(boundRefreshToken, tokens, {
            shouldCommit,
          });
        } else {
          await tokenStorage.setTokens(tokens, { shouldCommit });
          committed = shouldCommit();
        }
        if (!committed || epochAtStart !== authEpoch) {
          throw new ApiClientError({
            status: 401,
            code: 'AUTH_EXPIRED',
            message: '登录状态已变更，请重新绑定 Apple 账号',
            requestId: res.requestId,
          });
        }
        config.onTokensUpdated?.(tokens);
        return parsed;
      }
      if (explicitAuthEpoch !== loginExplicitEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: res.requestId,
        });
      }
      const loginEpoch = ++authEpoch;
      const shouldCommit = () =>
        authEpoch === loginEpoch && explicitAuthEpoch === loginExplicitEpoch;
      await tokenStorage.setTokens(tokens, { shouldCommit });
      if (authEpoch !== loginEpoch || explicitAuthEpoch !== loginExplicitEpoch) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重新登录',
          requestId: res.requestId,
        });
      }
      config.onTokensUpdated?.(tokens);
      return parsed;
    },

    async refreshTokens(explicitRefreshToken) {
      const epoch = authEpoch;
      if (!explicitRefreshToken) {
        const stored = await tokenStorage.getTokens();
        if (epoch !== authEpoch) {
          throw new ApiClientError({
            status: 401,
            code: 'AUTH_EXPIRED',
            message: '登录状态已变更，请重试',
            requestId: crypto.randomUuid(),
          });
        }
        if (!stored?.refreshToken) {
          throw new ApiClientError({
            status: 401,
            code: 'NO_REFRESH_TOKEN',
            message: '缺少刷新令牌',
            requestId: crypto.randomUuid(),
          });
        }
      }

      const result = await executeRefreshSingleFlight(null, epoch, explicitRefreshToken);
      if (!result) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已过期，请重新登录',
          requestId: crypto.randomUuid(),
        });
      }
      if (result.authResponse) {
        return result.authResponse;
      }

      // If a concurrent 401 took the stale-token shortcut (authResponse === null),
      // re-enter the shared single-flight mutex rather than bypassing it.
      const freshResult = await executeRefreshSingleFlight(null, epoch);
      if (!freshResult || !freshResult.authResponse) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已过期，请重新登录',
          requestId: crypto.randomUuid(),
        });
      }
      return freshResult.authResponse;
    },

    async logout(input = {}) {
      const logoutEpoch = ++authEpoch;
      const logoutExplicitEpoch = ++explicitAuthEpoch;
      const stored = await tokenStorage.getTokens();
      if (authEpoch !== logoutEpoch || explicitAuthEpoch !== logoutExplicitEpoch) {
        return;
      }
      const body: LogoutRequest = {
        ...input,
        ...(input.refreshToken === undefined && stored?.refreshToken && !input.allDevices
          ? { refreshToken: stored.refreshToken }
          : {}),
      };
      await requestRaw({
        method: 'POST',
        path: '/v1/auth/logout',
        body,
        headers: stored?.accessToken ? { Authorization: `Bearer ${stored.accessToken}` } : undefined,
        sendEmptyJsonObject: true,
        auth: 'none',
        skipRefresh: true,
        allowEmpty204: true,
      });
    },

    async getMe() {
      const res = await requestRaw({
        method: 'GET',
        path: '/v1/users/me',
        auth: 'required',
      });
      return parseWithSchema(UserProfileSchema, res.data, res.requestId, res.status, '用户档案');
    },

    async updateMe(patch) {
      const res = await requestRaw({
        method: 'PATCH',
        path: '/v1/users/me',
        body: patch,
        auth: 'required',
      });
      return parseWithSchema(UserProfileSchema, res.data, res.requestId, res.status, '更新档案');
    },

    async deleteMe() {
      const res = await requestRaw({
        method: 'DELETE',
        path: '/v1/users/me',
        auth: 'required',
      });
      return parseWithSchema(DeleteUserResponseSchema, res.data, res.requestId, res.status, '注销账号');
    },

    async getExercises(query = {}, cachedEtag = null) {
      const headers: Record<string, string> = {};
      if (cachedEtag) {
        headers['If-None-Match'] = cachedEtag;
      }
      const res = await requestRaw({
        method: 'GET',
        path: '/v1/exercises',
        query: {
          q: query.q,
          muscle: query.muscle,
          equipment: query.equipment,
          category: query.category,
          includeArchived: query.includeArchived,
        },
        headers,
        auth: 'required',
        allowNotModified304: true,
      });
      const etag = res.headers.get('etag');
      if (res.status === 304) {
        return { notModified: true, etag: etag ?? cachedEtag };
      }
      return {
        notModified: false,
        items: parseExerciseListResponse(res.data, res.requestId, res.status),
        etag,
      };
    },

    async createExercise(input) {
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/exercises',
        body: input,
        auth: 'required',
      });
      return parseWithSchema(ExerciseRecordSchema, res.data, res.requestId, res.status, '创建动作');
    },

    async updateExercise(idOrSlug, patch) {
      const res = await requestRaw({
        method: 'PATCH',
        path: `/v1/exercises/${encodeURIComponent(idOrSlug)}`,
        body: patch,
        auth: 'required',
      });
      return parseWithSchema(ExerciseRecordSchema, res.data, res.requestId, res.status, '更新动作');
    },

    async getTemplates() {
      const res = await requestRaw({
        method: 'GET',
        path: '/v1/templates',
        auth: 'required',
      });
      return parseTemplateListResponse(res.data, res.requestId, res.status);
    },

    async createTemplate(input) {
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/templates',
        body: input,
        auth: 'required',
      });
      return parseWithSchema(TemplateRecordSchema, res.data, res.requestId, res.status, '创建模板');
    },

    async updateTemplate(id, patch) {
      const res = await requestRaw({
        method: 'PATCH',
        path: `/v1/templates/${encodeURIComponent(id)}`,
        body: patch,
        auth: 'required',
      });
      return parseWithSchema(TemplateRecordSchema, res.data, res.requestId, res.status, '更新模板');
    },

    async deleteTemplate(id) {
      await requestRaw({
        method: 'DELETE',
        path: `/v1/templates/${encodeURIComponent(id)}`,
        auth: 'required',
        allowEmpty204: true,
      });
    },

    async saveSessionAsTemplate(sessionIdOrClientId, input = {}) {
      const res = await requestRaw({
        method: 'POST',
        path: `/v1/templates/from-session/${encodeURIComponent(sessionIdOrClientId)}`,
        body: input,
        sendEmptyJsonObject: true,
        auth: 'required',
      });
      return parseWithSchema(TemplateRecordSchema, res.data, res.requestId, res.status, '另存为模板');
    },

    async syncMutations(request) {
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/sync/mutations',
        body: request,
        auth: 'required',
      });
      return parseWithSchema(
        SyncMutationsResponseSchema,
        res.data,
        res.requestId,
        res.status,
        '同步队列'
      );
    },

    async getSessions(query = {}) {
      const res = await requestRaw({
        method: 'GET',
        path: '/v1/sessions',
        query: {
          cursor: query.cursor,
          limit: query.limit,
          type: query.type,
        },
        auth: 'required',
      });
      return parseWithSchema(
        SessionCursorPageSchema,
        res.data,
        res.requestId,
        res.status,
        '训练历史'
      );
    },

    async getSession(idOrClientId) {
      const res = await requestRaw({
        method: 'GET',
        path: `/v1/sessions/${encodeURIComponent(idOrClientId)}`,
        auth: 'required',
      });
      return parseWithSchema(SessionDetailSchema, res.data, res.requestId, res.status, '训练详情');
    },

    async markSessionHealthKitExported(idOrClientId, exportedAt) {
      const res = await requestRaw({
        method: 'POST',
        path: `/v1/sessions/${encodeURIComponent(idOrClientId)}/healthkit-exported`,
        body: exportedAt ? { exportedAt } : {},
        sendEmptyJsonObject: true,
        auth: 'required',
      });
      return parseHealthKitExportedResponse(res.data, res.requestId, res.status);
    },

    async undoSessionMerge(idOrClientId) {
      const res = await requestRaw({
        method: 'POST',
        path: `/v1/sessions/${encodeURIComponent(idOrClientId)}/undo-merge`,
        body: {},
        sendEmptyJsonObject: true,
        auth: 'required',
      });
      return parseWithSchema(UndoMergeResponseSchema, res.data, res.requestId, res.status, '撤销合并');
    },

    async checkCardioDuplicate(input) {
      const res = await requestRaw({
        method: 'POST',
        path: '/v1/cardio/check-duplicate',
        body: input,
        auth: 'required',
      });
      return parseWithSchema(
        CardioDuplicateCheckResponseSchema,
        res.data,
        res.requestId,
        res.status,
        '有氧去重检查'
      );
    },
  };
}
