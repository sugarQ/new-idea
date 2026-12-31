import type { PrismaClient } from '@prisma/client';
import type { Context, MiddlewareHandler } from 'hono';
import type { MembershipTier } from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { parseBearerToken, verifyAccessToken } from '../lib/crypto';
import { AppError, jsonError } from '../lib/errors';
import type { AppEnvContext, AuthenticatedUser } from '../types';

export async function authenticateRequest(
  c: Context<AppEnvContext>,
  env: AppEnv,
  prisma: PrismaClient,
): Promise<AuthenticatedUser> {
  const token = parseBearerToken(c.req.header('authorization'));
  if (!token) {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or malformed Bearer token');
  }

  let sub: string;
  try {
    const verified = await verifyAccessToken(token, env);
    sub = verified.sub;
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired access token');
  }

  const user = await prisma.user.findFirst({
    where: { id: sub, deletedAt: null },
  });
  if (!user) {
    throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
  }

  // Always enforce authoritative DB membership tier rather than stale JWT claim
  return {
    id: user.id,
    membershipTier: user.membershipTier as MembershipTier,
    row: user,
  };
}

export function createJwtAuthMiddleware(
  env: AppEnv,
  prisma: PrismaClient,
): MiddlewareHandler<AppEnvContext> {
  return async (c, next) => {
    try {
      const authUser = await authenticateRequest(c, env, prisma);
      c.set('authUser', authUser);
      await next();
    } catch (err) {
      if (err instanceof AppError) {
        return jsonError(c, err.status, err.code, err.message);
      }
      throw err;
    }
  };
}

export async function resolveOptionalAuth(
  c: Context<AppEnvContext>,
  env: AppEnv,
  prisma: PrismaClient,
): Promise<AuthenticatedUser | null> {
  const header = c.req.header('authorization');
  if (header === undefined) {
    return null;
  }
  return authenticateRequest(c, env, prisma);
}
