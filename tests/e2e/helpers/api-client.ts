import { ApiErrorResponseSchema } from '@forgestride/shared-types';
import { expect } from 'vitest';

export const DEFAULT_HTTP_TIMEOUT_MS = 8_000;

export function getApiBaseUrl(): string {
  return (process.env.API_BASE_URL ?? 'http://127.0.0.1:3000').trim().replace(/\/+$/, '');
}

export function isJsonMediaType(contentType: string): boolean {
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || /^application\/[^/\s]+\+json$/.test(mediaType);
}

export interface ApiRequestOptions {
  token?: string;
  headers?: Record<string, string>;
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined>;
  requestId?: string;
  timeoutMs?: number;
}

export interface ApiResponse<T = unknown> {
  status: number;
  ok: boolean;
  headers: Headers;
  rawText: string;
  data: T;
  requestId: string;
}

export interface ApiErrorEnvelope {
  error: {
    code: string;
    message: string;
    details?: unknown;
    requestId: string;
  };
}

export interface SafeParseSchema<T> {
  safeParse(
    value: unknown
  ): { success: true; data: T } | { success: false; error: { issues: unknown } };
}

export function buildApiUrl(
  path: string,
  query?: Record<string, string | number | boolean | undefined>
): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const url = new URL(`${getApiBaseUrl()}${normalized}`);
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined) {
        url.searchParams.set(k, String(v));
      }
    }
  }
  return url.toString();
}

export async function apiRequest<T = unknown>(
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  path: string,
  options: ApiRequestOptions = {}
): Promise<ApiResponse<T>> {
  const requestId = options.requestId ?? crypto.randomUUID();
  const headers = new Headers(options.headers);
  headers.set('X-Request-Id', requestId);
  if (options.token) {
    headers.set('Authorization', `Bearer ${options.token}`);
  }
  if (options.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const url = buildApiUrl(path, options.query);
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `API request failed (${method} ${url}) — ensure @forgestride/api is running or set API_BASE_URL. Underlying error: ${detail}`
    );
  }

  const rawText = await res.text();
  let data: unknown = undefined;
  const contentType = res.headers.get('content-type') ?? '';
  if (rawText.length > 0 && isJsonMediaType(contentType)) {
    try {
      data = JSON.parse(rawText);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const preview = rawText.slice(0, 200);
      throw new Error(
        `Invalid JSON response (${method} ${url}, status=${res.status}, content-type="${contentType}"): ${detail}. Body preview: ${JSON.stringify(preview)}`
      );
    }
  } else if (rawText.length > 0) {
    data = rawText;
  }

  return {
    status: res.status,
    ok: res.ok,
    headers: res.headers,
    rawText,
    data: data as T,
    requestId,
  };
}

export function isErrorEnvelope(value: unknown): value is ApiErrorEnvelope {
  return ApiErrorResponseSchema.safeParse(value).success;
}

export function assertRequestId(res: ApiResponse<unknown>, context = 'API response'): void {
  expect(res.headers.get('x-request-id'), `${context} missing/mismatched X-Request-Id header`).toBe(
    res.requestId
  );
}

export function assertSchema<T>(
  schema: SafeParseSchema<T>,
  value: unknown,
  context: string
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const preview =
      typeof value === 'string'
        ? value.slice(0, 200)
        : JSON.stringify(value)?.slice(0, 400);
    throw new Error(
      `Schema validation failed for ${context}: ${JSON.stringify(parsed.error.issues)}. Received: ${preview}`
    );
  }
  return parsed.data;
}

export function expectErrorEnvelope(
  res: ApiResponse<unknown>,
  expectedStatuses: number | ReadonlyArray<number>,
  context = 'Error response'
): ApiErrorEnvelope {
  const allowed = Array.isArray(expectedStatuses) ? expectedStatuses : [expectedStatuses];
  expect(
    allowed,
    `${context}: expected HTTP status in [${allowed.join(', ')}], got ${res.status} (${res.rawText.slice(0, 200)})`
  ).toContain(res.status);
  assertRequestId(res, context);
  const parsed = assertSchema(ApiErrorResponseSchema, res.data, `${context} (ApiErrorResponseSchema)`);
  expect(parsed.error.requestId, `${context}: error.requestId must match X-Request-Id`).toBe(
    res.requestId
  );
  return parsed;
}
