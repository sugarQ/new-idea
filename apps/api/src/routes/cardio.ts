import type { PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { CardioDuplicateCheckRequestSchema } from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { isSupportedTimestampMs } from '../lib/date-time';
import { AppError } from '../lib/errors';
import { vJson } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import { checkCardioDuplicate } from '../services/dedup';
import type { AppEnvContext } from '../types';

export function createCardioRoutes(env: AppEnv, prisma: PrismaClient) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  router.post(
    '/check-duplicate',
    vJson(CardioDuplicateCheckRequestSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const body = c.req.valid('json');
      if (!isSupportedTimestampMs(Date.parse(body.startedAt))) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'startedAt must be between 1970-01-01 and 2099-12-31',
        );
      }
      const result = await checkCardioDuplicate(prisma, authUser.id, body);
      return c.json(result, 200);
    },
  );

  return router;
}
