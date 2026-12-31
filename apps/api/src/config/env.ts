import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { z } from 'zod';

const HEX_64_RE = /^[0-9a-fA-F]{64}$/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64URL_RE = /^[A-Za-z0-9\-_]+={0,2}$/;

const FORBIDDEN_PROD_MARKERS = [
  'dev-only',
  'changeme',
  'replace-me',
  'placeholder',
  '0123456789abcdef0123456789abcdef',
];

function decode32ByteKey(raw: string): Buffer | null {
  const trimmed = raw.trim();
  if (HEX_64_RE.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'hex');
    return buf.length === 32 ? buf : null;
  }
  if (BASE64_RE.test(trimmed) && trimmed.length % 4 === 0) {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 32 && buf.toString('base64') === trimmed) {
      return buf;
    }
  }
  return null;
}

function decode32ByteSecretCandidate(secret: string): Buffer | null {
  const strict = decode32ByteKey(secret);
  if (strict) return strict;

  const trimmed = secret.trim();
  if (!BASE64URL_RE.test(trimmed)) return null;

  const hasPadding = trimmed.includes('=');
  if (hasPadding && trimmed.length % 4 !== 0) return null;
  const unpadded = trimmed.replace(/=+$/, '');
  const expectedPadLen = (4 - (unpadded.length % 4)) % 4;
  if (expectedPadLen === 3) return null;
  if (hasPadding && trimmed.length - unpadded.length !== expectedPadLen) return null;

  const buf = Buffer.from(unpadded, 'base64url');
  if (buf.length === 32 && buf.toString('base64url') === unpadded) {
    return buf;
  }
  return null;
}

function matchesPhoneKey(secret: string, rawPhoneKey: string, phoneKeyBytes: Buffer): boolean {
  const s = secret.trim();
  const raw = rawPhoneKey.trim();
  if (s === raw) return true;
  if (s.toLowerCase() === phoneKeyBytes.toString('hex')) return true;
  if (s === phoneKeyBytes.toString('base64')) return true;
  if (s === phoneKeyBytes.toString('base64url')) return true;
  if (s === `${phoneKeyBytes.toString('base64url')}=`) return true;
  if (Buffer.from(secret, 'utf8').equals(phoneKeyBytes)) return true;
  if (Buffer.from(s, 'utf8').equals(phoneKeyBytes)) return true;
  const decodedSecret = decode32ByteSecretCandidate(secret);
  if (decodedSecret && decodedSecret.equals(phoneKeyBytes)) return true;
  return false;
}

function secretsMatch(a: string, b: string): boolean {
  const ta = a.trim();
  const tb = b.trim();
  if (ta === tb) return true;
  const da = decode32ByteSecretCandidate(ta);
  const db = decode32ByteSecretCandidate(tb);
  if (da && db && da.equals(db)) return true;
  if (da && (Buffer.from(b, 'utf8').equals(da) || Buffer.from(tb, 'utf8').equals(da))) return true;
  if (db && (Buffer.from(a, 'utf8').equals(db) || Buffer.from(ta, 'utf8').equals(db))) return true;
  return false;
}

const strictBool = (defaultValue: boolean) =>
  z.preprocess((val) => {
    if (val === undefined || val === '') return defaultValue;
    if (val === 'true' || val === true) return true;
    if (val === 'false' || val === false) return false;
    return val;
  }, z.boolean());

const rawEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    POSTGRES_PORT: z.coerce.number().int().min(1).max(65535).optional(),
    DATABASE_URL: z
      .string()
      .min(1)
      .refine((v) => v.startsWith('postgres://') || v.startsWith('postgresql://'), {
        message: 'DATABASE_URL must start with postgres:// or postgresql://',
      }),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    JWT_ISSUER: z.string().min(1).default('forgestride-api'),
    JWT_AUDIENCE: z.string().min(1).default('forgestride-mobile'),
    ACCESS_TOKEN_TTL_SEC: z.coerce.number().int().min(60).max(3600).default(900),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    PHONE_ENCRYPTION_KEY: z.string().min(1),
    PHONE_HASH_SECRET: z.string().min(32).optional(),
    OTP_HASH_SECRET: z.string().min(32).optional(),
    APPLE_BUNDLE_ID: z.string().min(1).default('com.forgestride.app'),
    APPLE_JWKS_URL: z
      .string()
      .url()
      .refine((v) => v.startsWith('https://'), {
        message: 'APPLE_JWKS_URL must use https://',
      })
      .default('https://appleid.apple.com/auth/keys'),
    ALLOW_AUTH_MOCKS: strictBool(false),
    MOCK_OTP_CODE: z
      .string()
      .regex(/^\d{6}$/, 'MOCK_OTP_CODE must be exactly 6 digits')
      .optional(),
    TRUST_PROXY: strictBool(false),
    LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  })
  .superRefine((env, ctx) => {
    const phoneKeyBytes = decode32ByteKey(env.PHONE_ENCRYPTION_KEY);
    if (!phoneKeyBytes) {
      ctx.addIssue({
        code: 'custom',
        path: ['PHONE_ENCRYPTION_KEY'],
        message: 'PHONE_ENCRYPTION_KEY must be a 64-char hex or base64 string decoding to exactly 32 bytes',
      });
    } else if (matchesPhoneKey(env.JWT_SECRET, env.PHONE_ENCRYPTION_KEY, phoneKeyBytes)) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must not reuse PHONE_ENCRYPTION_KEY',
      });
    }

    if (env.NODE_ENV === 'production') {
      if (env.ALLOW_AUTH_MOCKS) {
        ctx.addIssue({
          code: 'custom',
          path: ['ALLOW_AUTH_MOCKS'],
          message: 'ALLOW_AUTH_MOCKS cannot be enabled when NODE_ENV=production',
        });
      }
      if (env.MOCK_OTP_CODE !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['MOCK_OTP_CODE'],
          message: 'MOCK_OTP_CODE cannot be set when NODE_ENV=production',
        });
      }
      if (!env.PHONE_HASH_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['PHONE_HASH_SECRET'],
          message: 'PHONE_HASH_SECRET is required when NODE_ENV=production',
        });
      }
      if (!env.OTP_HASH_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['OTP_HASH_SECRET'],
          message: 'OTP_HASH_SECRET is required when NODE_ENV=production',
        });
      }

      const secretFields: Array<[keyof typeof env, string | undefined]> = [
        ['JWT_SECRET', env.JWT_SECRET],
        ['PHONE_ENCRYPTION_KEY', env.PHONE_ENCRYPTION_KEY],
        ['PHONE_HASH_SECRET', env.PHONE_HASH_SECRET],
        ['OTP_HASH_SECRET', env.OTP_HASH_SECRET],
      ];
      for (const [field, value] of secretFields) {
        if (!value) continue;
        const lower = value.toLowerCase();
        if (FORBIDDEN_PROD_MARKERS.some((marker) => lower.includes(marker))) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `${String(field)} cannot use a placeholder/dev value in production`,
          });
        }
      }

      if (phoneKeyBytes) {
        if (env.PHONE_HASH_SECRET && matchesPhoneKey(env.PHONE_HASH_SECRET, env.PHONE_ENCRYPTION_KEY, phoneKeyBytes)) {
          ctx.addIssue({
            code: 'custom',
            path: ['PHONE_HASH_SECRET'],
            message: 'PHONE_HASH_SECRET must not reuse PHONE_ENCRYPTION_KEY in production',
          });
        }
        if (env.OTP_HASH_SECRET && matchesPhoneKey(env.OTP_HASH_SECRET, env.PHONE_ENCRYPTION_KEY, phoneKeyBytes)) {
          ctx.addIssue({
            code: 'custom',
            path: ['OTP_HASH_SECRET'],
            message: 'OTP_HASH_SECRET must not reuse PHONE_ENCRYPTION_KEY in production',
          });
        }
      }

      const distinctPairs: Array<[keyof typeof env, string | undefined, keyof typeof env, string | undefined]> = [
        ['JWT_SECRET', env.JWT_SECRET, 'PHONE_HASH_SECRET', env.PHONE_HASH_SECRET],
        ['JWT_SECRET', env.JWT_SECRET, 'OTP_HASH_SECRET', env.OTP_HASH_SECRET],
        ['PHONE_HASH_SECRET', env.PHONE_HASH_SECRET, 'OTP_HASH_SECRET', env.OTP_HASH_SECRET],
      ];
      for (const [fieldA, valA, fieldB, valB] of distinctPairs) {
        if (valA && valB && secretsMatch(valA, valB)) {
          ctx.addIssue({
            code: 'custom',
            path: [fieldB],
            message: `${String(fieldB)} must not reuse ${String(fieldA)} in production`,
          });
        }
      }
    }
  });

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  postgresPort?: number;
  databaseUrl: string;
  jwtSecretBytes: Uint8Array;
  jwtIssuer: string;
  jwtAudience: string;
  accessTokenTtlSec: number;
  refreshTokenTtlDays: number;
  phoneEncryptionKeyBytes: Buffer;
  phoneHashKeyBytes: Buffer;
  otpHashKeyBytes: Buffer;
  appleBundleId: string;
  appleJwksUrl: string;
  allowAuthMocks: boolean;
  mockOtpCode?: string;
  trustProxy: boolean;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
}

function deriveSubkey(masterKey: Buffer, label: string): Buffer {
  return createHmac('sha256', masterKey).update(label, 'utf8').digest();
}

export function loadEnvFileIfDev(envPath = '.env'): void {
  if (process.env.NODE_ENV === 'production') return;
  if (!existsSync(envPath)) return;
  if (typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

export function loadConfig(rawEnv: Record<string, string | undefined> = process.env): AppEnv {
  const parsed = rawEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const v = parsed.data;
  const phoneEncryptionKeyBytes = decode32ByteKey(v.PHONE_ENCRYPTION_KEY);
  if (!phoneEncryptionKeyBytes) {
    throw new Error('PHONE_ENCRYPTION_KEY failed 32-byte decode');
  }

  const phoneHashKeyBytes = v.PHONE_HASH_SECRET
    ? Buffer.from(v.PHONE_HASH_SECRET, 'utf8')
    : deriveSubkey(phoneEncryptionKeyBytes, 'forgestride:phone_hash:v1');
  const otpHashKeyBytes = v.OTP_HASH_SECRET
    ? Buffer.from(v.OTP_HASH_SECRET, 'utf8')
    : deriveSubkey(phoneEncryptionKeyBytes, 'forgestride:otp_hash:v1');

  return {
    nodeEnv: v.NODE_ENV,
    port: v.PORT,
    postgresPort: v.POSTGRES_PORT,
    databaseUrl: v.DATABASE_URL,
    jwtSecretBytes: Buffer.from(v.JWT_SECRET, 'utf8'),
    jwtIssuer: v.JWT_ISSUER,
    jwtAudience: v.JWT_AUDIENCE,
    accessTokenTtlSec: v.ACCESS_TOKEN_TTL_SEC,
    refreshTokenTtlDays: v.REFRESH_TOKEN_TTL_DAYS,
    phoneEncryptionKeyBytes,
    phoneHashKeyBytes,
    otpHashKeyBytes,
    appleBundleId: v.APPLE_BUNDLE_ID,
    appleJwksUrl: v.APPLE_JWKS_URL,
    allowAuthMocks: v.ALLOW_AUTH_MOCKS,
    mockOtpCode: v.MOCK_OTP_CODE,
    trustProxy: v.TRUST_PROXY,
    logLevel: v.LOG_LEVEL,
  };
}
