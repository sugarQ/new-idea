import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { AuthTokenResponseSchema, type AuthTokenResponse } from '@forgestride/shared-types';
import { createApp } from '../app';
import { loadConfig, type AppEnv } from '../config/env';
import { createPrismaClient } from '../db/prisma';
import { computePhoneHash } from '../lib/crypto';
import type { AuthRateLimitOverrides } from '../routes/auth';
import { createMockAppleAuthVerifier } from '../services/apple-auth';
import { createMockSmsProvider } from '../services/sms-provider';

export const TEST_DATABASE_URL =
  process.env.DATABASE_URL ??
  'postgresql://forgestride:forgestride_dev@127.0.0.1:5432/forgestride?schema=public';

export const TEST_RAW_ENV_BASE: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3000',
  DATABASE_URL: TEST_DATABASE_URL,
  JWT_SECRET: 'test-jwt-secret-key-with-plenty-of-entropy-1234567890',
  JWT_ISSUER: 'forgestride-api',
  JWT_AUDIENCE: 'forgestride-mobile',
  ACCESS_TOKEN_TTL_SEC: '900',
  REFRESH_TOKEN_TTL_DAYS: '30',
  PHONE_ENCRYPTION_KEY: 'a'.repeat(64),
  PHONE_HASH_SECRET: 'test-phone-hash-secret-with-plenty-of-entropy-9876543210',
  OTP_HASH_SECRET: 'test-otp-hash-secret-with-plenty-of-entropy-1122334455',
  APPLE_BUNDLE_ID: 'com.forgestride.app',
  APPLE_JWKS_URL: 'https://appleid.apple.com/auth/keys',
  ALLOW_AUTH_MOCKS: 'true',
  TRUST_PROXY: 'false',
};

export function createTestEnv(overrides: Record<string, string | undefined> = {}): AppEnv {
  return loadConfig({
    ...TEST_RAW_ENV_BASE,
    ...overrides,
  });
}

export function randomTestPhone(seedSuffix?: string): string {
  // Valid CN 11-digit mobile +86139XXXXXXXX unlikely to collide across tests
  const digits =
    seedSuffix && /^\d{8}$/.test(seedSuffix)
      ? seedSuffix
      : String(randomBytes(4).readUInt32BE(0) % 100_000_000).padStart(8, '0');
  return `+86139${digits}`;
}

export function randomTestIp(): string {
  const b = randomBytes(2);
  return `10.20.${b[0] ?? 1}.${b[1] ?? 1}`;
}

export interface TestHarness {
  env: AppEnv;
  prisma: PrismaClient;
  smsProvider: ReturnType<typeof createMockSmsProvider>;
  appleAuthVerifier: ReturnType<typeof createMockAppleAuthVerifier>;
  app: ReturnType<typeof createApp>;
  ipState: { current: string };
  clock: { offsetMs: number };
  trackedUserIds: Set<string>;
  trackedPhoneHashes: Set<string>;
  trackedRequestIps: Set<string>;
  resetTrackers: () => Promise<void>;
  dispose: () => Promise<void>;
}

export function createTestHarness(options?: {
  envOverrides?: Record<string, string | undefined>;
  rateLimits?: AuthRateLimitOverrides;
}): TestHarness {
  const env = createTestEnv(options?.envOverrides);
  const prisma = createPrismaClient(env.databaseUrl);
  const smsProvider = createMockSmsProvider(env);
  const appleAuthVerifier = createMockAppleAuthVerifier(env);
  const ipState = { current: randomTestIp() };
  const clock = { offsetMs: 0 };

  const trackedUserIds = new Set<string>();
  const trackedPhoneHashes = new Set<string>();
  const trackedRequestIps = new Set<string>();

  const app = createApp({
    env,
    prisma,
    smsProvider,
    appleAuthVerifier,
    getClientIp: () => {
      trackedRequestIps.add(ipState.current);
      return ipState.current;
    },
    rateLimits: options?.rateLimits,
    nowFn: () => Date.now() + clock.offsetMs,
  });

  const resetTrackers = async () => {
    const userIds = [...trackedUserIds];
    const phoneHashes = [...trackedPhoneHashes];
    const requestIps = [...trackedRequestIps];

    if (userIds.length > 0) {
      // Explicit dependency-safe cleanup respecting Restrict FKs
      const userSessions = await prisma.workoutSession.findMany({
        where: { userId: { in: userIds } },
        select: { id: true },
      });
      const sessionIds = userSessions.map((s) => s.id);
      if (sessionIds.length > 0) {
        await prisma.strengthSet.deleteMany({ where: { sessionId: { in: sessionIds } } });
        await prisma.personalRecord.deleteMany({ where: { sessionId: { in: sessionIds } } });
        await prisma.cardioMetric.deleteMany({ where: { sessionId: { in: sessionIds } } });
      }
      await prisma.personalRecord.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.workoutSession.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.workoutTemplateExercise.deleteMany({
        where: { template: { userId: { in: userIds } } },
      });
      await prisma.workoutTemplate.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.exercise.deleteMany({ where: { ownerUserId: { in: userIds } } });
      await prisma.dailyLoadSnapshot.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.bodyNutritionLog.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.entitlementLedger.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.authRefreshToken.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.analyticsEvent.deleteMany({ where: { userId: { in: userIds } } });
      await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    }

    if (phoneHashes.length > 0) {
      await prisma.smsOtpCode.deleteMany({ where: { phoneHash: { in: phoneHashes } } });
    }
    if (requestIps.length > 0) {
      await prisma.smsOtpCode.deleteMany({ where: { requestIp: { in: requestIps } } });
    }

    trackedUserIds.clear();
    trackedPhoneHashes.clear();
    trackedRequestIps.clear();
    smsProvider.deliveries.length = 0;
    clock.offsetMs = 0;
  };

  const dispose = async () => {
    await resetTrackers();
    await prisma.$disconnect();
  };

  return {
    env,
    prisma,
    smsProvider,
    appleAuthVerifier,
    app,
    ipState,
    clock,
    trackedUserIds,
    trackedPhoneHashes,
    trackedRequestIps,
    resetTrackers,
    dispose,
  };
}

export async function loginViaSms(
  harness: TestHarness,
  phone: string = randomTestPhone(),
  nickname?: string,
): Promise<{ phone: string; auth: AuthTokenResponse }> {
  harness.ipState.current = randomTestIp();
  harness.trackedRequestIps.add(harness.ipState.current);
  harness.trackedPhoneHashes.add(computePhoneHash(phone, harness.env.phoneHashKeyBytes));

  const sendRes = await harness.app.request('/v1/auth/sms/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ phone }),
  });
  if (sendRes.status !== 200) {
    throw new Error(`Expected SMS send 200, got ${sendRes.status}: ${await sendRes.text()}`);
  }
  const code = harness.smsProvider.getLastCodeFor(phone);
  if (!code) {
    throw new Error(`No mock SMS code recorded for ${phone}`);
  }

  const verifyRes = await harness.app.request('/v1/auth/sms/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(nickname ? { phone, code, nickname } : { phone, code }),
  });
  if (verifyRes.status !== 200) {
    throw new Error(`Expected SMS verify 200, got ${verifyRes.status}: ${await verifyRes.text()}`);
  }
  const json = await verifyRes.json();
  const auth = AuthTokenResponseSchema.parse(json);
  harness.trackedUserIds.add(auth.user.id);
  return { phone, auth };
}

export function authHeader(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

export function jsonHeaders(token?: string): Record<string, string> {
  return token
    ? { 'content-type': 'application/json', authorization: `Bearer ${token}` }
    : { 'content-type': 'application/json' };
}
