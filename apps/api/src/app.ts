import type { PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import type { AppEnv } from './config/env';
import { bodyLimitMiddleware } from './middlewares/body-limit';
import { handleError, handleNotFound } from './middlewares/error-handler';
import { nullByteGuardMiddleware } from './middlewares/null-byte-guard';
import { createClientIpResolver, type ClientIpResolver } from './middlewares/rate-limit';
import { requestIdMiddleware } from './middlewares/request-id';
import { securityHeadersMiddleware } from './middlewares/security-headers';
import { createAnalyticsRoutes } from './routes/analytics';
import { createAuthRoutes, type AuthRateLimitOverrides } from './routes/auth';
import { createBodyRoutes } from './routes/body';
import { createCardioRoutes } from './routes/cardio';
import { createExerciseRoutes } from './routes/exercises';
import { createExportRoutes } from './routes/export';
import { createHealthRoutes } from './routes/health';
import { createInsightRoutes } from './routes/insights';
import { createSessionRoutes } from './routes/sessions';
import { createSyncRoutes } from './routes/sync';
import { createTemplateRoutes } from './routes/templates';
import { createUserRoutes } from './routes/users';
import { createDefaultAppleAuthVerifier, type AppleAuthVerifier } from './services/apple-auth';
import { createDefaultSmsProvider, type SmsProvider } from './services/sms-provider';
import type { AppEnvContext } from './types';

export interface CreateAppDeps {
  env: AppEnv;
  prisma: PrismaClient;
  smsProvider?: SmsProvider;
  appleAuthVerifier?: AppleAuthVerifier;
  getClientIp?: ClientIpResolver;
  rateLimits?: AuthRateLimitOverrides;
  nowFn?: () => number;
}

export function createApp(deps: CreateAppDeps) {
  const { env, prisma } = deps;
  const app = new Hono<AppEnvContext>();

  const smsProvider = deps.smsProvider ?? createDefaultSmsProvider(env);
  const appleAuthVerifier = deps.appleAuthVerifier ?? createDefaultAppleAuthVerifier(env);
  const resolveClientIp = createClientIpResolver(env.trustProxy, deps.getClientIp);

  // Middleware order matters: requestId -> security headers -> bodyLimit -> null-byte/depth hygiene
  app.use('*', requestIdMiddleware);
  app.use('*', securityHeadersMiddleware);
  app.use('*', bodyLimitMiddleware);
  app.use('*', nullByteGuardMiddleware);

  app.onError(handleError);
  app.notFound(handleNotFound);

  // Health endpoints at /health and /v1/health
  app.route('/', createHealthRoutes(prisma));

  // M2 Core API routes under /v1
  app.route(
    '/v1/auth',
    createAuthRoutes({
      env,
      prisma,
      smsProvider,
      appleAuthVerifier,
      resolveClientIp,
      rateLimits: deps.rateLimits,
      nowFn: deps.nowFn,
    }),
  );
  const nowFn = deps.nowFn ?? Date.now;
  app.route('/v1/users', createUserRoutes(env, prisma, nowFn));
  app.route('/v1/exercises', createExerciseRoutes(env, prisma));
  app.route('/v1/templates', createTemplateRoutes(env, prisma));

  // M4 Sync, Sessions, Cardio Dedup, Insights, Body Logs, Export & Analytics routes
  app.route('/v1/sync', createSyncRoutes(env, prisma, nowFn));
  app.route('/v1/sessions', createSessionRoutes(env, prisma, nowFn));
  app.route('/v1/cardio', createCardioRoutes(env, prisma));
  app.route('/v1/insights', createInsightRoutes(env, prisma, nowFn));
  app.route('/v1/body-logs', createBodyRoutes(env, prisma, nowFn));
  app.route('/v1/export', createExportRoutes(env, prisma, nowFn));
  app.route('/v1/analytics', createAnalyticsRoutes(env, prisma));

  return app;
}
