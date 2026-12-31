import {
  AuthTokenResponseSchema,
  UserProfileSchema,
  type AuthTokenResponse,
  type UserProfile,
} from '@forgestride/shared-types';
import { expect } from 'vitest';
import { apiRequest, assertRequestId, assertSchema, type ApiResponse } from './api-client';

export type AuthUserDTO = UserProfile;
export type AuthSessionDTO = AuthTokenResponse;

/**
 * NOTE: packages/shared-types/src/api.ts:193-246 defines RefreshRequestSchema and
 * AuthTokenResponseSchema (with isNewUser) but does NOT define a standalone
 * RefreshResponseSchema or a refreshExpiresAt field; optional fields below reflect that.
 */
export interface RefreshResponseDTO {
  accessToken: string;
  refreshToken: string;
  expiresInSec?: number;
  refreshExpiresAt?: string;
  user?: UserProfile;
}

export type RevokedRouteCheck = readonly ['GET' | 'POST' | 'PATCH', string, unknown?];

export function buildRevokedRouteChecks(mutationId: string): RevokedRouteCheck[] {
  const nowIso = new Date().toISOString();
  return [
    ['GET', '/v1/users/me'],
    ['PATCH', '/v1/users/me', { nickname: 'RevokedAttempt' }],
    ['GET', '/v1/exercises'],
    ['GET', '/v1/sessions'],
    ['GET', '/v1/templates'],
    ['GET', '/v1/insights/today'],
    ['GET', '/v1/insights/prs'],
    ['GET', '/v1/insights/hexagon'],
    ['GET', '/v1/insights/load-series'],
    ['GET', '/v1/insights/muscle-volume'],
    ['GET', '/v1/body-logs'],
    [
      'POST',
      '/v1/cardio/check-duplicate',
      {
        source: 'manual',
        sportSubtype: 'run',
        startedAt: nowIso,
        durationSec: 1800,
      },
    ],
    [
      'POST',
      '/v1/analytics/events',
      {
        events: [
          {
            eventName: 'hexagon_card_viewed',
            occurredAt: nowIso,
            properties: {},
          },
        ],
      },
    ],
    [
      'POST',
      '/v1/sync/mutations',
      {
        mutations: [
          {
            kind: 'delete_session',
            mutationId,
            clientUpdatedAt: nowIso,
            payload: { clientId: 'nonexistent' },
          },
        ],
      },
    ],
    ['GET', '/v1/export/archive?format=json'],
  ];
}

let phoneCounter = 0;

export function makeUniqueCnPhone(seed?: number): string {
  phoneCounter += 1;
  const randBuf = new Uint32Array(1);
  crypto.getRandomValues(randBuf);
  const randPart = (randBuf[0] ?? 0) % 100_000; // 5 random digits per call across runs
  const timePart = Date.now() % 10_000;
  const seqPart = phoneCounter % 1_000; // unique within process for up to 1000 calls
  const high5 = (randPart + timePart + (seed ?? 0) * 13) % 100_000;
  const suffix = `${String(high5).padStart(5, '0')}${String(seqPart).padStart(3, '0')}`;
  return `+86139${suffix}`;
}

export function getMockOtpCode(): string {
  return process.env.E2E_MOCK_OTP ?? '123456';
}

export async function requestSmsOtp(
  phone: string,
  headers?: Record<string, string>
): Promise<ApiResponse<Record<string, unknown>>> {
  return apiRequest<Record<string, unknown>>('POST', '/v1/auth/sms/send', {
    body: { phone },
    headers,
  });
}

export async function verifySmsOtp(
  phone: string,
  code: string
): Promise<ApiResponse<AuthSessionDTO>> {
  return apiRequest<AuthSessionDTO>('POST', '/v1/auth/sms/verify', {
    body: { phone, code },
  });
}

export async function loginWithSmsMock(phone = makeUniqueCnPhone()): Promise<{
  phone: string;
  session: AuthSessionDTO;
}> {
  const sendRes = await requestSmsOtp(phone);
  if (sendRes.status !== 200) {
    throw new Error(
      `POST /v1/auth/sms/send expected 200, got ${sendRes.status}: ${sendRes.rawText}`
    );
  }
  assertRequestId(sendRes, 'POST /v1/auth/sms/send');

  const verifyRes = await verifySmsOtp(phone, getMockOtpCode());
  if (verifyRes.status !== 200) {
    throw new Error(
      `POST /v1/auth/sms/verify expected 200, got ${verifyRes.status}: ${verifyRes.rawText}`
    );
  }
  assertRequestId(verifyRes, 'POST /v1/auth/sms/verify');
  const session = assertSchema(
    AuthTokenResponseSchema,
    verifyRes.data,
    'POST /v1/auth/sms/verify (AuthTokenResponseSchema)'
  );
  return { phone, session };
}

export async function loginWithAppleMock(
  identityToken: string,
  nickname?: string
): Promise<ApiResponse<AuthSessionDTO>> {
  return apiRequest<AuthSessionDTO>('POST', '/v1/auth/apple', {
    body: nickname ? { identityToken, nickname } : { identityToken },
  });
}

export async function refreshSession(
  refreshToken: string
): Promise<ApiResponse<RefreshResponseDTO>> {
  return apiRequest<RefreshResponseDTO>('POST', '/v1/auth/refresh', {
    body: { refreshToken },
  });
}

export async function logoutSession(
  refreshToken: string,
  accessToken?: string
): Promise<ApiResponse> {
  return apiRequest('POST', '/v1/auth/logout', {
    token: accessToken,
    body: { refreshToken },
  });
}

export async function deleteCurrentUser(accessToken: string): Promise<ApiResponse> {
  return apiRequest('DELETE', '/v1/users/me', {
    token: accessToken,
  });
}

function splitAndValidateJwt(jwt: string): [string, string, string] {
  const parts = jwt.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    throw new Error(
      `Invalid JWT format (expected 3 non-empty dot-separated parts): ${jwt.slice(0, 64)}`
    );
  }
  return [parts[0], parts[1], parts[2]];
}

function decodeBase64UrlJson(segment: string, label: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new Error(`Invalid base64url characters in JWT ${label}`);
  }
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const parsed: unknown = JSON.parse(decoded);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`JWT ${label} must decode to a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function decodeJwtHeader(jwt: string): Record<string, unknown> {
  const [headerB64] = splitAndValidateJwt(jwt);
  return decodeBase64UrlJson(headerB64, 'header');
}

export function decodeJwtPayload(jwt: string): Record<string, unknown> {
  const [, payloadB64] = splitAndValidateJwt(jwt);
  return decodeBase64UrlJson(payloadB64, 'payload');
}

export function encodeBase64UrlJson(obj: Record<string, unknown>): string {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function assertValidHs256Jwt(
  jwt: string,
  expectedTtlSec = 900
): { header: Record<string, unknown>; payload: Record<string, unknown>; signature: string } {
  const [, , signature] = splitAndValidateJwt(jwt);
  const header = decodeJwtHeader(jwt);
  const payload = decodeJwtPayload(jwt);
  expect(header.alg, 'JWT header.alg must be HS256').toBe('HS256');
  expect(
    /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(signature),
    `JWT HS256 signature must be canonical 43-char unpadded base64url (32 bytes / 256 bits, 2 zero pad bits), got "${signature}"`
  ).toBe(true);
  expect(Number.isInteger(payload.iat), 'JWT payload.iat must be an integer').toBe(true);
  expect(Number.isInteger(payload.exp), 'JWT payload.exp must be an integer').toBe(true);
  const nowSec = Math.floor(Date.now() / 1000);
  expect(
    Math.abs(Number(payload.iat) - nowSec),
    'JWT payload.iat must be within ±120s of current wall clock'
  ).toBeLessThanOrEqual(120);
  expect(Number(payload.exp) - Number(payload.iat), 'JWT TTL mismatch').toBe(expectedTtlSec);
  return { header, payload, signature };
}

export function assertValidUserProfile(value: unknown, context: string): UserProfile {
  return assertSchema(UserProfileSchema, value, context);
}
