import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { SignJWT, decodeProtectedHeader, errors as joseErrors, jwtVerify } from 'jose';
import {
  MembershipTierSchema,
  UuidSchema,
  type MembershipTier,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';

const PHONE_ENC_VERSION = 'v1';
const PHONE_ENC_AAD = Buffer.from('forgestride:phone:v1', 'utf8');
const BEARER_RE = /^Bearer ([A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+)$/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const BASE64URL_PAD4_LAST_RE = /[AQgw]$/;
const BASE64URL_PAD2_LAST_RE = /[AEIMQUYcgkosw048]$/;
const HS256_CANONICAL_SIG_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

function assertCanonicalBase64UrlSegment(segment: string, label: string): void {
  if (!BASE64URL_SEGMENT_RE.test(segment)) {
    throw new Error(`Invalid base64url JWT ${label}`);
  }
  const rem = segment.length % 4;
  if (rem === 1) {
    throw new Error(`Invalid base64url length for JWT ${label}`);
  }
  if (rem === 2 && !BASE64URL_PAD4_LAST_RE.test(segment)) {
    throw new Error(`Non-canonical trailing padding bits in JWT ${label}`);
  }
  if (rem === 3 && !BASE64URL_PAD2_LAST_RE.test(segment)) {
    throw new Error(`Non-canonical trailing padding bits in JWT ${label}`);
  }
}

function assertCanonicalJwtEncoding(token: string): void {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed JWT segment count');
  }
  const [header, payload, signature] = parts;
  assertCanonicalBase64UrlSegment(header ?? '', 'header');
  assertCanonicalBase64UrlSegment(payload ?? '', 'payload');
  if (!HS256_CANONICAL_SIG_RE.test(signature ?? '')) {
    throw new Error('Non-canonical JWT signature encoding');
  }
}

const TWO_DIGIT_COUNTRY_CODES = new Set([
  '20', '27', '30', '31', '32', '33', '34', '36', '39', '40', '41', '43', '44',
  '45', '46', '47', '48', '49', '51', '52', '53', '54', '55', '56', '57', '58',
  '60', '61', '62', '63', '64', '65', '66', '81', '82', '84', '86', '90', '91',
  '92', '93', '94', '95', '98',
]);

export interface AccessTokenPayload {
  sub: string;
  tier: MembershipTier;
}

export async function signAccessToken(
  user: { id: string; membershipTier: MembershipTier },
  env: Pick<AppEnv, 'jwtSecretBytes' | 'jwtIssuer' | 'jwtAudience' | 'accessTokenTtlSec'>,
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({ tier: user.membershipTier })
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
    .setSubject(user.id)
    .setIssuer(env.jwtIssuer)
    .setAudience(env.jwtAudience)
    .setJti(randomUUID())
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + env.accessTokenTtlSec)
    .sign(env.jwtSecretBytes);
}

export async function verifyAccessToken(
  token: string,
  env: Pick<AppEnv, 'jwtSecretBytes' | 'jwtIssuer' | 'jwtAudience'>,
): Promise<AccessTokenPayload> {
  assertCanonicalJwtEncoding(token);
  const { payload, protectedHeader } = await jwtVerify(token, env.jwtSecretBytes, {
    algorithms: ['HS256'],
    issuer: env.jwtIssuer,
    audience: env.jwtAudience,
    typ: 'JWT',
    requiredClaims: ['exp', 'iat', 'sub'],
    clockTolerance: 5,
  });

  if (protectedHeader.alg !== 'HS256' || protectedHeader.typ !== 'JWT') {
    throw new Error('Unexpected JWT header');
  }

  const subParsed = UuidSchema.safeParse(payload.sub);
  const tierParsed = MembershipTierSchema.safeParse(payload.tier);
  if (!subParsed.success || !tierParsed.success) {
    throw new Error('Invalid JWT claims');
  }

  return { sub: subParsed.data, tier: tierParsed.data };
}

/**
 * Verifies an access token for single-device logout where a validly signed,
 * issuer/audience/type-matching token that failed ONLY on `exp` may still
 * identify the caller so they can revoke their submitted refresh token.
 */
export async function verifyAccessTokenForLogout(
  token: string,
  env: Pick<AppEnv, 'jwtSecretBytes' | 'jwtIssuer' | 'jwtAudience'>,
): Promise<{ payload: AccessTokenPayload; expired: boolean }> {
  assertCanonicalJwtEncoding(token);
  try {
    const payload = await verifyAccessToken(token, env);
    return { payload, expired: false };
  } catch (err) {
    if (err instanceof joseErrors.JWTExpired && err.claim === 'exp') {
      const protectedHeader = decodeProtectedHeader(token);
      if (protectedHeader.alg !== 'HS256' || protectedHeader.typ !== 'JWT') {
        throw new Error('Unexpected JWT header');
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (typeof err.payload.nbf === 'number' && err.payload.nbf > nowSec + 5) {
        throw err;
      }
      const subParsed = UuidSchema.safeParse(err.payload.sub);
      const tierParsed = MembershipTierSchema.safeParse(err.payload.tier);
      if (!subParsed.success || !tierParsed.success) {
        throw new Error('Invalid expired JWT claims');
      }
      return { payload: { sub: subParsed.data, tier: tierParsed.data }, expired: true };
    }
    throw err;
  }
}

export function parseBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const match = BEARER_RE.exec(authHeader);
  return match?.[1] ?? null;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function computePhoneHash(phoneE164: string, key: Buffer): string {
  return createHmac('sha256', key).update(phoneE164, 'utf8').digest('hex');
}

export function encryptPhone(phoneE164: string, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be 32 bytes');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  cipher.setAAD(PHONE_ENC_AAD);
  const ct = Buffer.concat([cipher.update(phoneE164, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PHONE_ENC_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

function decodeStrictBase64(b64: string, allowEmpty = false): Buffer {
  if (allowEmpty && b64.length === 0) {
    return Buffer.alloc(0);
  }
  if (b64.length === 0 || b64.length % 4 !== 0 || !STRICT_BASE64_RE.test(b64)) {
    throw new Error('Invalid base64 encoding');
  }
  const buf = Buffer.from(b64, 'base64');
  if (buf.toString('base64') !== b64) {
    throw new Error('Non-canonical base64 encoding');
  }
  return buf;
}

export function decryptPhone(ciphertext: string, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('AES-256-GCM key must be 32 bytes');
  }
  const parts = ciphertext.split(':');
  if (parts.length !== 4 || parts[0] !== PHONE_ENC_VERSION) {
    throw new Error('Invalid encrypted phone format');
  }
  const [, ivB64, tagB64, ctB64] = parts;
  if (!ivB64 || !tagB64 || ctB64 === undefined) {
    throw new Error('Invalid encrypted phone components');
  }
  const iv = decodeStrictBase64(ivB64);
  const tag = decodeStrictBase64(tagB64);
  const ct = decodeStrictBase64(ctB64, true);
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error('Invalid AES-GCM IV or tag length');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(PHONE_ENC_AAD);
  decipher.setAuthTag(tag);
  const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
  return pt.toString('utf8');
}

export function maskPhone(phoneE164: string): string {
  const cnMatch = /^\+86(\d{3})\d{4}(\d{4})$/.exec(phoneE164);
  if (cnMatch?.[1] && cnMatch[2]) {
    return `+86 ${cnMatch[1]}****${cnMatch[2]}`;
  }

  const digits = phoneE164.startsWith('+') ? phoneE164.slice(1) : phoneE164;
  let ccLen = 3;
  if (digits.startsWith('1') || digits.startsWith('7')) {
    ccLen = 1;
  } else if (TWO_DIGIT_COUNTRY_CODES.has(digits.slice(0, 2))) {
    ccLen = 2;
  }
  if (ccLen >= digits.length - 3) {
    ccLen = Math.max(1, digits.length - 4);
  }

  const cc = digits.slice(0, ccLen);
  const national = digits.slice(ccLen);
  if (national.length <= 4) {
    const first = national.slice(0, 1);
    const last = national.slice(-1);
    const result = `+${cc} ${first}**${last}`;
    return result.slice(0, 20);
  }
  const prefixLen = Math.min(3, Math.max(1, national.length - 6));
  const suffixLen = Math.min(4, Math.max(2, national.length - prefixLen - 2));
  const prefix = national.slice(0, prefixLen);
  const suffix = national.slice(-suffixLen);
  const masked = `+${cc} ${prefix}****${suffix}`;
  return masked.length <= 20 ? masked : `+${cc} ${prefix.slice(0, 2)}****${suffix.slice(-3)}`.slice(0, 20);
}

export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function generateOtpCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, '0');
}

export function hashOtpCode(
  challengeId: string,
  phoneHash: string,
  code: string,
  key: Buffer,
): string {
  return createHmac('sha256', key)
    .update(`${challengeId}:${phoneHash}:${code}`, 'utf8')
    .digest('hex');
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function verifyOtpHash(
  expectedHash: string,
  challengeId: string,
  phoneHash: string,
  code: string,
  key: Buffer,
): boolean {
  const actualHash = hashOtpCode(challengeId, phoneHash, code, key);
  return timingSafeEqualStr(expectedHash, actualHash);
}
