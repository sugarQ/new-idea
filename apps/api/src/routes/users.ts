import type { Prisma, PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import {
  UpdateUserProfileSchema,
  type DeleteUserResponse,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { AppError } from '../lib/errors';
import { roundTo, serializeUser } from '../lib/serializers';
import { vJson } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import { recomputeUserFromDate } from '../services/recompute-engine';
import type { AppEnvContext } from '../types';

export function createUserRoutes(
  env: AppEnv,
  prisma: PrismaClient,
  nowFn: () => number = Date.now,
) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  router.get('/me', (c) => {
    const authUser = c.get('authUser');
    return c.json(serializeUser(authUser.row), 200);
  });

  router.patch('/me', vJson(UpdateUserProfileSchema), async (c) => {
    const authUser = c.get('authUser');
    const patch = c.req.valid('json');

    const updated = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          hr_rest: number;
          hr_max: number;
          threshold_pace_sec_per_km: number | null;
          sex: string;
          timezone: string;
        }>
      >`
        SELECT "id", "hr_rest", "hr_max", "threshold_pace_sec_per_km", "sex", "timezone"
        FROM "users"
        WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
        FOR UPDATE
      `;
      const current = locked[0];
      if (!current) {
        throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
      }

      const mergedHrRest = patch.hrRest ?? current.hr_rest;
      const mergedHrMax = patch.hrMax ?? current.hr_max;
      if (mergedHrMax <= mergedHrRest) {
        throw new AppError(400, 'VALIDATION_ERROR', 'hrMax must be greater than hrRest', {
          details: [
            {
              path: ['hrMax'],
              message: `hrMax (${mergedHrMax}) must be greater than hrRest (${mergedHrRest})`,
            },
          ],
        });
      }

      const data: Prisma.UserUpdateInput = {};
      if (patch.nickname !== undefined) data.nickname = patch.nickname;
      // Never server-fetch avatarUrl — store validated string verbatim
      if (patch.avatarUrl !== undefined) data.avatarUrl = patch.avatarUrl;
      if (patch.sex !== undefined) data.sex = patch.sex;
      if (patch.birthYear !== undefined) data.birthYear = patch.birthYear;
      if (patch.heightCm !== undefined) data.heightCm = patch.heightCm;
      if (patch.currentWeightKg !== undefined) {
        if (patch.currentWeightKg === null) {
          data.currentWeightKg = null;
        } else {
          const rounded = roundTo(patch.currentWeightKg, 2);
          if (!Number.isFinite(rounded) || rounded < 0.01 || rounded > 300) {
            throw new AppError(
              400,
              'VALIDATION_ERROR',
              'currentWeightKg must be between 0.01 and 300',
            );
          }
          data.currentWeightKg = rounded;
        }
      }
      if (patch.hrRest !== undefined) data.hrRest = patch.hrRest;
      if (patch.hrMax !== undefined) data.hrMax = patch.hrMax;
      if (patch.thresholdPaceSecPerKm !== undefined) {
        data.thresholdPaceSecPerKm = patch.thresholdPaceSecPerKm;
      }
      if (patch.proteinTargetGPerKg !== undefined) {
        data.proteinTargetGPerKg = patch.proteinTargetGPerKg;
      }
      if (patch.timezone !== undefined) data.timezone = patch.timezone;
      if (patch.healthkitWriteEnabled !== undefined) {
        data.healthkitWriteEnabled = patch.healthkitWriteEnabled;
      }
      if (patch.themeMode !== undefined) data.themeMode = patch.themeMode;
      if (patch.watermarkDefault !== undefined) data.watermarkDefault = patch.watermarkDefault;

      if (Object.keys(data).length === 0) {
        return tx.user.findUniqueOrThrow({ where: { id: authUser.id } });
      }

      const savedUser = await tx.user.update({
        where: { id: authUser.id },
        data,
      });

      const cardioPhysiologyChanged =
        savedUser.hrRest !== current.hr_rest ||
        savedUser.hrMax !== current.hr_max ||
        savedUser.thresholdPaceSecPerKm !== current.threshold_pace_sec_per_km ||
        savedUser.sex !== current.sex;
      const timezoneChanged = savedUser.timezone !== current.timezone;

      if (cardioPhysiologyChanged || timezoneChanged) {
        // Recompute cardio metrics & snapshots (strength bodyweight_snapshot_kg is NEVER rewritten)
        await recomputeUserFromDate(tx, authUser.id, {
          recomputeAllCardioSessions: cardioPhysiologyChanged,
          recomputePrs: cardioPhysiologyChanged,
          affectedExerciseIds: [],
          recomputeCardioPrs: cardioPhysiologyChanged,
          nowMs: nowFn(),
          userRow: savedUser,
        });
      }

      return savedUser;
    });

    return c.json(serializeUser(updated), 200);
  });

  router.delete('/me', async (c) => {
    const authUser = c.get('authUser');
    const now = new Date();
    const purgeAfterAt = new Date(now.getTime() + 30 * 86_400_000);

    await prisma.$transaction(async (tx) => {
      const deleted = await tx.user.updateMany({
        where: { id: authUser.id, deletedAt: null },
        data: { deletedAt: now },
      });
      if (deleted.count === 0) {
        throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
      }
      await tx.authRefreshToken.updateMany({
        where: { userId: authUser.id, revokedAt: null },
        data: { revokedAt: now },
      });
    });

    const response: DeleteUserResponse = {
      deleted: true,
      deletionScheduledAt: now.toISOString(),
      purgeAfterAt: purgeAfterAt.toISOString(),
    };
    return c.json(response, 200);
  });

  return router;
}
