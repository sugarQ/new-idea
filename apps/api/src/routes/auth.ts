import { randomUUID } from 'node:crypto';
import type { PrismaClient, User } from '@prisma/client';
import { Hono } from 'hono';
import {
  AppleAuthRequestSchema,
  LogoutRequestSchema,
  RefreshRequestSchema,
  SmsSendRequestSchema,
  SmsVerifyRequestSchema,
  type AuthTokenResponse,
  type MembershipTier,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import {
  computePhoneHash,
  encryptPhone,
  generateOtpCode,
  generateRefreshToken,
  hashOtpCode,
  maskPhone,
  parseBearerToken,
  sha256Hex,
  signAccessToken,
  verifyAccessTokenForLogout,
  verifyOtpHash,
} from '../lib/crypto';
import { AppError, jsonError } from '../lib/errors';
import { serializeUser } from '../lib/serializers';
import {
  formatZodError,
  inspectJsonHygiene,
  jsonHygieneErrorMessage,
  vJson,
} from '../lib/validation';
import { resolveOptionalAuth } from '../middlewares/jwt-auth';
import { createIpRateLimiter, type ClientIpResolver } from '../middlewares/rate-limit';
import type { AppleAuthVerifier } from '../services/apple-auth';
import type { SmsProvider } from '../services/sms-provider';
import type { AppEnvContext } from '../types';

const OTP_TTL_SEC = 300;
const OTP_COOLDOWN_SEC = 60;
const OTP_MAX_ATTEMPTS = 5;
const OTP_HOURLY_PHONE_CAP = 5;
const OTP_DAILY_PHONE_CAP = 10;
const OTP_HOURLY_IP_CAP = 20;

export interface AuthRateLimitOverrides {
  smsSendBurstMax?: number;
  smsSendHourlyMax?: number;
  smsVerifyMax?: number;
  appleMax?: number;
  refreshMax?: number;
  logoutMax?: number;
}

export interface AuthRoutesDeps {
  env: AppEnv;
  prisma: PrismaClient;
  smsProvider: SmsProvider;
  appleAuthVerifier: AppleAuthVerifier;
  resolveClientIp: ClientIpResolver;
  rateLimits?: AuthRateLimitOverrides;
  nowFn?: () => number;
}

type TxErrorSentinel = {
  kind: 'err';
  status: 401 | 403 | 409 | 429;
  code: string;
  message: string;
  details?: unknown;
  headers?: Record<string, string>;
};

async function issueAuthResponse(
  user: User,
  rawRefreshToken: string,
  isNewUser: boolean,
  env: AppEnv,
): Promise<AuthTokenResponse> {
  const accessToken = await signAccessToken(
    { id: user.id, membershipTier: user.membershipTier as MembershipTier },
    env,
  );
  return {
    accessToken,
    refreshToken: rawRefreshToken,
    expiresInSec: env.accessTokenTtlSec,
    user: serializeUser(user),
    isNewUser,
  };
}

export function createAuthRoutes(deps: AuthRoutesDeps) {
  const { env, prisma, smsProvider, appleAuthVerifier, resolveClientIp, rateLimits } = deps;
  const nowFn = deps.nowFn ?? Date.now;
  const router = new Hono<AppEnvContext>();

  const smsSendBurstLimiter = createIpRateLimiter({
    windowMs: 60_000,
    max: rateLimits?.smsSendBurstMax ?? 10,
    resolveIp: resolveClientIp,
    nowFn,
  });
  const smsSendHourlyLimiter = createIpRateLimiter({
    windowMs: 3_600_000,
    max: rateLimits?.smsSendHourlyMax ?? 20,
    resolveIp: resolveClientIp,
    nowFn,
  });
  const smsVerifyLimiter = createIpRateLimiter({
    windowMs: 15 * 60_000,
    max: rateLimits?.smsVerifyMax ?? 30,
    resolveIp: resolveClientIp,
    nowFn,
  });
  const appleLimiter = createIpRateLimiter({
    windowMs: 15 * 60_000,
    max: rateLimits?.appleMax ?? 30,
    resolveIp: resolveClientIp,
    nowFn,
  });
  const refreshLimiter = createIpRateLimiter({
    windowMs: 15 * 60_000,
    max: rateLimits?.refreshMax ?? 60,
    resolveIp: resolveClientIp,
    nowFn,
  });
  const logoutLimiter = createIpRateLimiter({
    windowMs: 15 * 60_000,
    max: rateLimits?.logoutMax ?? 60,
    resolveIp: resolveClientIp,
    nowFn,
  });

  // POST /v1/auth/sms/send
  router.post(
    '/sms/send',
    smsSendBurstLimiter,
    smsSendHourlyLimiter,
    vJson(SmsSendRequestSchema),
    async (c) => {
      const { phone } = c.req.valid('json');
      const requestIp = resolveClientIp(c);
      const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
      const nowMs = nowFn();
      const now = new Date(nowMs);
      const cooldownSince = new Date(nowMs - OTP_COOLDOWN_SEC * 1000);
      const hourAgo = new Date(nowMs - 3_600_000);
      const dayAgo = new Date(nowMs - 86_400_000);

      const useMockCode =
        env.allowAuthMocks && env.nodeEnv !== 'production' && env.mockOtpCode !== undefined;
      const code = useMockCode ? (env.mockOtpCode as string) : generateOtpCode();
      const challengeId = randomUUID();
      const codeHash = hashOtpCode(challengeId, phoneHash, code, env.otpHashKeyBytes);
      const expiresAt = new Date(nowMs + OTP_TTL_SEC * 1000);

      const txResult = await prisma.$transaction(async (tx): Promise<
        { kind: 'ok' } | TxErrorSentinel
      > => {
        // Serialize concurrent sends for the same phone number
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${phoneHash}, 0))`;

        const recent = await tx.smsOtpCode.findFirst({
          where: { phoneHash, createdAt: { gt: cooldownSince } },
          orderBy: { createdAt: 'desc' },
          select: { createdAt: true },
        });
        if (recent) {
          const elapsedMs = nowMs - recent.createdAt.getTime();
          const retryAfterSec = Math.max(1, Math.ceil((OTP_COOLDOWN_SEC * 1000 - elapsedMs) / 1000));
          return {
            kind: 'err',
            status: 429,
            code: 'OTP_COOLDOWN',
            message: 'Please wait before requesting another verification code',
            details: { retryAfterSec },
            headers: { 'Retry-After': String(retryAfterSec) },
          };
        }

        const hourlyPhoneCount = await tx.smsOtpCode.count({
          where: { phoneHash, createdAt: { gt: hourAgo } },
        });
        if (hourlyPhoneCount >= OTP_HOURLY_PHONE_CAP) {
          return {
            kind: 'err',
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Hourly SMS verification limit reached for this phone number',
            headers: { 'Retry-After': '3600' },
          };
        }

        const dailyPhoneCount = await tx.smsOtpCode.count({
          where: { phoneHash, createdAt: { gt: dayAgo } },
        });
        if (dailyPhoneCount >= OTP_DAILY_PHONE_CAP) {
          return {
            kind: 'err',
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Daily SMS verification limit reached for this phone number',
            headers: { 'Retry-After': '3600' },
          };
        }

        const hourlyIpCount = await tx.smsOtpCode.count({
          where: { requestIp, createdAt: { gt: hourAgo } },
        });
        if (hourlyIpCount >= OTP_HOURLY_IP_CAP) {
          return {
            kind: 'err',
            status: 429,
            code: 'RATE_LIMITED',
            message: 'Hourly SMS verification limit reached for this IP address',
            headers: { 'Retry-After': '3600' },
          };
        }

        await tx.smsOtpCode.updateMany({
          where: { phoneHash, consumedAt: null },
          data: { consumedAt: now },
        });

        await tx.smsOtpCode.create({
          data: {
            id: challengeId,
            phoneHash,
            codeHash,
            attempts: 0,
            requestIp,
            expiresAt,
            createdAt: now,
          },
        });

        return { kind: 'ok' };
      });

      if (txResult.kind === 'err') {
        return jsonError(c, txResult.status, txResult.code, txResult.message, {
          details: txResult.details,
          headers: txResult.headers,
        });
      }

      try {
        await smsProvider.sendOtp(phone, code);
      } catch {
        // Best-effort delete so transient provider outages do not trigger a 60s cooldown or burn caps
        await prisma.smsOtpCode
          .deleteMany({
            where: { id: challengeId },
          })
          .catch(() => undefined);
        throw new AppError(502, 'SMS_PROVIDER_ERROR', 'Failed to send verification code');
      }

      // Never return raw phone or OTP code in response
      return c.json(
        {
          sent: true,
          cooldownSec: OTP_COOLDOWN_SEC,
          expiresInSec: OTP_TTL_SEC,
        },
        200,
      );
    },
  );

  // POST /v1/auth/sms/verify
  router.post(
    '/sms/verify',
    smsVerifyLimiter,
    vJson(SmsVerifyRequestSchema),
    async (c) => {
      const { phone, code, nickname } = c.req.valid('json');
      const phoneHash = computePhoneHash(phone, env.phoneHashKeyBytes);
      const nowMs = nowFn();
      const now = new Date(nowMs);
      const rawRefresh = generateRefreshToken();
      const refreshHash = sha256Hex(rawRefresh);
      const refreshExpiresAt = new Date(nowMs + env.refreshTokenTtlDays * 86_400_000);

      const txResult = await prisma.$transaction(async (tx): Promise<
        { kind: 'ok'; user: User; isNewUser: boolean } | TxErrorSentinel
      > => {
        // Serialize concurrent brute-force attempts for the same phone number
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${phoneHash}, 0))`;

        const rows = await tx.$queryRaw<
          Array<{ id: string; code_hash: string; attempts: number; expires_at: Date }>
        >`
          SELECT "id", "code_hash", "attempts", "expires_at"
          FROM "sms_otp_codes"
          WHERE "phone_hash" = ${phoneHash} AND "consumed_at" IS NULL
          ORDER BY "created_at" DESC
          LIMIT 1
          FOR UPDATE
        `;
        const challenge = rows[0];
        if (!challenge || challenge.expires_at.getTime() <= nowMs) {
          return {
            kind: 'err',
            status: 401,
            code: 'OTP_INVALID_OR_EXPIRED',
            message: 'Verification code is invalid or expired',
          };
        }

        if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
          return {
            kind: 'err',
            status: 429,
            code: 'OTP_LOCKED',
            message: 'Verification code locked after too many failed attempts',
          };
        }

        const isMatch = verifyOtpHash(
          challenge.code_hash,
          challenge.id,
          phoneHash,
          code,
          env.otpHashKeyBytes,
        );
        if (!isMatch) {
          const nextAttempts = challenge.attempts + 1;
          await tx.smsOtpCode.updateMany({
            where: { id: challenge.id, attempts: { lt: OTP_MAX_ATTEMPTS } },
            data: { attempts: nextAttempts },
          });
          // Return sentinel (do NOT throw) so PG commits the incremented attempt count!
          if (nextAttempts >= OTP_MAX_ATTEMPTS) {
            return {
              kind: 'err',
              status: 429,
              code: 'OTP_LOCKED',
              message: 'Verification code locked after too many failed attempts',
            };
          }
          return {
            kind: 'err',
            status: 401,
            code: 'OTP_INVALID',
            message: 'Verification code is incorrect',
          };
        }

        const consumed = await tx.smsOtpCode.updateMany({
          where: {
            id: challenge.id,
            consumedAt: null,
            attempts: { lt: OTP_MAX_ATTEMPTS },
            expiresAt: { gt: now },
          },
          data: { consumedAt: now },
        });
        if (consumed.count !== 1) {
          return {
            kind: 'err',
            status: 401,
            code: 'OTP_INVALID_OR_EXPIRED',
            message: 'Verification code is invalid or expired',
          };
        }

        let user = await tx.user.findUnique({ where: { phoneHash } });
        if (user && user.deletedAt !== null) {
          return {
            kind: 'err',
            status: 403,
            code: 'ACCOUNT_DELETED',
            message: 'This account has been scheduled for deletion',
          };
        }

        let isNewUser = false;
        if (!user) {
          isNewUser = true;
          const phoneEncrypted = encryptPhone(phone, env.phoneEncryptionKeyBytes);
          const phoneMasked = maskPhone(phone);
          const userId = randomUUID();
          user = await tx.user.create({
            data: {
              id: userId,
              phoneHash,
              phoneEncrypted,
              phoneMasked,
              nickname: nickname ?? `铁步用户${phone.slice(-4)}`,
              membershipTier: 'founding_free',
            },
          });
          await tx.entitlementLedger.create({
            data: {
              userId: user.id,
              provider: 'founding_grant',
              productId: 'founding_beta_v1',
              status: 'active',
              externalTxId: `founding:${user.id}`,
              startsAt: now,
              expiresAt: null,
            },
          });
        }

        await tx.authRefreshToken.create({
          data: {
            userId: user.id,
            tokenHash: refreshHash,
            familyId: randomUUID(),
            expiresAt: refreshExpiresAt,
          },
        });

        return { kind: 'ok', user, isNewUser };
      });

      if (txResult.kind === 'err') {
        return jsonError(c, txResult.status, txResult.code, txResult.message, {
          details: txResult.details,
          headers: txResult.headers,
        });
      }

      const payload = await issueAuthResponse(txResult.user, rawRefresh, txResult.isNewUser, env);
      return c.json(payload, 200);
    },
  );

  // POST /v1/auth/apple
  router.post(
    '/apple',
    appleLimiter,
    vJson(AppleAuthRequestSchema),
    async (c) => {
      const authUser = await resolveOptionalAuth(c, env, prisma);
      const { identityToken, nonce, nickname } = c.req.valid('json');
      const verified = await appleAuthVerifier.verifyIdentityToken(identityToken, nonce);

      const nowMs = nowFn();
      const now = new Date(nowMs);
      const rawRefresh = generateRefreshToken();
      const refreshHash = sha256Hex(rawRefresh);
      const refreshExpiresAt = new Date(nowMs + env.refreshTokenTtlDays * 86_400_000);

      const txResult = await prisma.$transaction(async (tx): Promise<
        { kind: 'ok'; user: User; isNewUser: boolean } | TxErrorSentinel
      > => {
        if (authUser) {
          // Account-binding mode
          const existingBySub = await tx.user.findUnique({
            where: { appleSub: verified.sub },
            select: { id: true },
          });
          if (existingBySub && existingBySub.id !== authUser.id) {
            return {
              kind: 'err',
              status: 409,
              code: 'APPLE_SUB_ALREADY_LINKED',
              message: 'This Apple ID is already linked to another account',
            };
          }

          const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "users"
            WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
            FOR UPDATE
          `;
          if (lockedRows.length === 0) {
            return {
              kind: 'err',
              status: 401,
              code: 'UNAUTHORIZED',
              message: 'Account not found or deleted',
            };
          }

          const current = await tx.user.findUnique({
            where: { id: authUser.id },
          });
          if (!current || current.deletedAt !== null) {
            return {
              kind: 'err',
              status: 401,
              code: 'UNAUTHORIZED',
              message: 'Account not found or deleted',
            };
          }

          if (current.appleSub !== null && current.appleSub !== verified.sub) {
            return {
              kind: 'err',
              status: 409,
              code: 'APPLE_ALREADY_LINKED',
              message: 'This account is already linked to a different Apple ID',
            };
          }

          const user =
            current.appleSub === verified.sub
              ? current
              : await tx.user.update({
                  where: { id: authUser.id },
                  data: { appleSub: verified.sub },
                });

          await tx.authRefreshToken.create({
            data: {
              userId: user.id,
              tokenHash: refreshHash,
              familyId: randomUUID(),
              expiresAt: refreshExpiresAt,
            },
          });
          return { kind: 'ok', user, isNewUser: false };
        }

        // Login / auto-signup mode
        let user = await tx.user.findUnique({ where: { appleSub: verified.sub } });
        if (user && user.deletedAt !== null) {
          return {
            kind: 'err',
            status: 403,
            code: 'ACCOUNT_DELETED',
            message: 'This account has been scheduled for deletion',
          };
        }

        let isNewUser = false;
        if (!user) {
          isNewUser = true;
          const userId = randomUUID();
          user = await tx.user.create({
            data: {
              id: userId,
              appleSub: verified.sub,
              nickname: nickname ?? '铁步用户',
              membershipTier: 'founding_free',
            },
          });
          await tx.entitlementLedger.create({
            data: {
              userId: user.id,
              provider: 'founding_grant',
              productId: 'founding_beta_v1',
              status: 'active',
              externalTxId: `founding:${user.id}`,
              startsAt: now,
              expiresAt: null,
            },
          });
        }

        await tx.authRefreshToken.create({
          data: {
            userId: user.id,
            tokenHash: refreshHash,
            familyId: randomUUID(),
            expiresAt: refreshExpiresAt,
          },
        });

        return { kind: 'ok', user, isNewUser };
      });

      if (txResult.kind === 'err') {
        return jsonError(c, txResult.status, txResult.code, txResult.message);
      }

      const payload = await issueAuthResponse(txResult.user, rawRefresh, txResult.isNewUser, env);
      return c.json(payload, 200);
    },
  );

  // POST /v1/auth/refresh
  router.post(
    '/refresh',
    refreshLimiter,
    vJson(RefreshRequestSchema),
    async (c) => {
      const { refreshToken } = c.req.valid('json');
      const tokenHash = sha256Hex(refreshToken);
      const nowMs = nowFn();
      const now = new Date(nowMs);
      const nextRawRefresh = generateRefreshToken();
      const nextRefreshHash = sha256Hex(nextRawRefresh);
      const nextExpiresAt = new Date(nowMs + env.refreshTokenTtlDays * 86_400_000);

      const txResult = await prisma.$transaction(async (tx): Promise<
        { kind: 'ok'; user: User } | TxErrorSentinel
      > => {
        const existing = await tx.authRefreshToken.findUnique({
          where: { tokenHash },
          include: { user: true },
        });
        if (!existing) {
          return {
            kind: 'err',
            status: 401,
            code: 'INVALID_REFRESH_TOKEN',
            message: 'Invalid refresh token',
          };
        }

        // Atomic single-use claim prevents concurrent refresh double-issuance
        const claimed = await tx.authRefreshToken.updateMany({
          where: {
            id: existing.id,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: { revokedAt: now },
        });

        if (claimed.count === 0) {
          const fresh = await tx.authRefreshToken.findUnique({
            where: { id: existing.id },
            select: { revokedAt: true },
          });
          if (fresh && fresh.revokedAt !== null) {
            // Reuse attack (or concurrent replay): revoke entire token family and commit!
            await tx.authRefreshToken.updateMany({
              where: { familyId: existing.familyId, revokedAt: null },
              data: { revokedAt: now },
            });
            return {
              kind: 'err',
              status: 401,
              code: 'REFRESH_TOKEN_REUSED',
              message: 'Refresh token has already been used; session family revoked',
            };
          }
          return {
            kind: 'err',
            status: 401,
            code: 'REFRESH_TOKEN_EXPIRED',
            message: 'Refresh token has expired',
          };
        }

        if (existing.user.deletedAt !== null) {
          await tx.authRefreshToken.updateMany({
            where: { familyId: existing.familyId, revokedAt: null },
            data: { revokedAt: now },
          });
          return {
            kind: 'err',
            status: 401,
            code: 'ACCOUNT_DELETED',
            message: 'Account has been deleted',
          };
        }

        await tx.authRefreshToken.create({
          data: {
            userId: existing.userId,
            tokenHash: nextRefreshHash,
            familyId: existing.familyId,
            expiresAt: nextExpiresAt,
          },
        });

        return { kind: 'ok', user: existing.user };
      });

      if (txResult.kind === 'err') {
        return jsonError(c, txResult.status, txResult.code, txResult.message);
      }

      const payload = await issueAuthResponse(txResult.user, nextRawRefresh, false, env);
      return c.json(payload, 200);
    },
  );

  // POST /v1/auth/logout
  router.post('/logout', logoutLimiter, async (c) => {
    const rawText = await c.req.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Malformed JSON request body');
      }
      const hygiene = inspectJsonHygiene(parsedJson);
      if (hygiene) {
        throw new AppError(400, 'INVALID_INPUT', jsonHygieneErrorMessage(hygiene));
      }
    }

    const bodyResult = LogoutRequestSchema.safeParse(parsedJson);
    if (!bodyResult.success) {
      const formatted = formatZodError(bodyResult.error);
      return jsonError(c, 400, 'VALIDATION_ERROR', formatted.message, {
        details: formatted.issues,
      });
    }

    const body = bodyResult.data;
    const authorization = c.req.header('authorization');
    let authUserId: string | null = null;
    let tokenExpired = false;

    if (authorization !== undefined) {
      const token = parseBearerToken(authorization);
      if (!token) {
        throw new AppError(401, 'UNAUTHORIZED', 'Missing or malformed Bearer token');
      }
      let verified: Awaited<ReturnType<typeof verifyAccessTokenForLogout>>;
      try {
        verified = await verifyAccessTokenForLogout(token, env);
      } catch {
        throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
      }
      const user = await prisma.user.findFirst({
        where: { id: verified.payload.sub, deletedAt: null },
        select: { id: true },
      });
      if (!user) {
        throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
      }
      authUserId = user.id;
      tokenExpired = verified.expired;
    }

    const now = new Date(nowFn());

    if (body.allDevices === true) {
      if (!authUserId || tokenExpired) {
        throw new AppError(401, 'UNAUTHORIZED', 'Authentication required to log out all devices');
      }
      await prisma.authRefreshToken.updateMany({
        where: { userId: authUserId, revokedAt: null },
        data: { revokedAt: now },
      });
      return c.body(null, 204);
    }

    if (tokenExpired && !body.refreshToken) {
      throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
    }

    if (body.refreshToken) {
      const tokenHash = sha256Hex(body.refreshToken);
      const existing = await prisma.authRefreshToken.findUnique({
        where: { tokenHash },
        select: { userId: true, familyId: true },
      });
      if (existing) {
        if (authUserId && existing.userId !== authUserId) {
          throw new AppError(403, 'FORBIDDEN', 'Cannot revoke another user session');
        }
        await prisma.authRefreshToken.updateMany({
          where: { familyId: existing.familyId, revokedAt: null },
          data: { revokedAt: now },
        });
      }
    }

    return c.body(null, 204);
  });

  return router;
}
