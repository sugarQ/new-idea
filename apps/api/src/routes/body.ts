import type { Prisma, PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  BodyLogsQuerySchema,
  BodyNutritionLogInputSchema,
  FREE_TIER_LIMITS,
  IsoTimestampSchema,
  LocalDateSchema,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import {
  addLocalDays,
  formatDbDate,
  formatLocalDate,
  isSupportedLocalDate,
  isSupportedTimestampMs,
  parseDbDate,
} from '../lib/date-time';
import { AppError } from '../lib/errors';
import {
  roundTo,
  safePositiveDecimal,
  serializeBodyLog,
} from '../lib/serializers';
import { vJson, vParam, vQuery } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import { JSON_MEDIA_TYPE_RE } from '../middlewares/null-byte-guard';
import { deriveProteinStatus } from './sync';
import type { AppEnvContext } from '../types';

const LocalDateParamSchema = z.object({
  localDate: LocalDateSchema,
});

const PutBodyLogSchema = BodyNutritionLogInputSchema.omit({ localDate: true }).extend({
  localDate: LocalDateSchema.optional(),
  clientUpdatedAt: IsoTimestampSchema.optional(),
});

const BODY_RANGE_DAYS: Record<'30d' | '90d' | '1y' | 'all', number | null> = {
  '30d': 30,
  '90d': 90,
  '1y': 365,
  all: null,
};

async function computeWeight7dMaKg(
  tx: Prisma.TransactionClient,
  userId: string,
  localDate: string,
  dbDate: Date,
): Promise<number | null> {
  const maRows = await tx.bodyNutritionLog.findMany({
    where: {
      userId,
      deletedAt: null,
      weightKg: { not: null },
      localDate: {
        gte: parseDbDate(addLocalDays(localDate, -6)),
        lte: dbDate,
      },
    },
    select: { weightKg: true },
  });
  const maWeights = maRows
    .map((r) => safePositiveDecimal(r.weightKg, 300))
    .filter((w): w is number => w !== null);
  return maWeights.length > 0
    ? roundTo(maWeights.reduce((acc, w) => acc + w, 0) / maWeights.length, 2)
    : null;
}

export function createBodyRoutes(
  env: AppEnv,
  prisma: PrismaClient,
  nowFn: () => number = Date.now,
) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  // GET /v1/body-logs?range=30d|90d|1y|all
  router.get('/', vQuery(BodyLogsQuerySchema), async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const requestedDays = BODY_RANGE_DAYS[query.range];

    const isFree = authUser.membershipTier === 'free';
    const limitedByFreeTier =
      isFree &&
      (requestedDays === null || requestedDays > FREE_TIER_LIMITS.bodyLogHistoryDays);
    const effectiveDays = limitedByFreeTier
      ? FREE_TIER_LIMITS.bodyLogHistoryDays
      : requestedDays;

    const nowMs = nowFn();
    const todayLocalDate = formatLocalDate(new Date(nowMs), authUser.row.timezone);
    const cutoffDate =
      effectiveDays !== null ? addLocalDays(todayLocalDate, -(effectiveDays - 1)) : null;
    // Fetch 6 preceding days so day 1 of the visible window has an accurate 7-day moving average
    const fetchFromDate = cutoffDate !== null ? addLocalDays(cutoffDate, -6) : null;

    const rows = await prisma.bodyNutritionLog.findMany({
      where: {
        userId: authUser.id,
        deletedAt: null,
        ...(fetchFromDate !== null
          ? { localDate: { gte: parseDbDate(fetchFromDate) } }
          : {}),
      },
      orderBy: { localDate: 'asc' },
    });

    const weightPoints = rows
      .map((r) => ({
        date: formatDbDate(r.localDate),
        weightKg: safePositiveDecimal(r.weightKg, 300),
      }))
      .filter((p): p is { date: string; weightKg: number } => p.weightKg !== null);

    const visibleRows = cutoffDate
      ? rows.filter((r) => formatDbDate(r.localDate) >= cutoffDate)
      : rows;

    const fallbackUserWeight = safePositiveDecimal(authUser.row.currentWeightKg, 300);
    const proteinTarget = Number(authUser.row.proteinTargetGPerKg);

    const items = visibleRows.map((row) => {
      const ld = formatDbDate(row.localDate);
      const maStart = addLocalDays(ld, -6);
      const windowWeights = weightPoints
        .filter((p) => p.date >= maStart && p.date <= ld)
        .map((p) => p.weightKg);
      const weight7dMaKg =
        windowWeights.length > 0
          ? roundTo(
              windowWeights.reduce((acc, w) => acc + w, 0) / windowWeights.length,
              2,
            )
          : null;

      const weightKg = safePositiveDecimal(row.weightKg, 300);
      const bodyFatPct = row.bodyFatPct === null ? null : Number(row.bodyFatPct);
      const leanMassKg =
        weightKg !== null && bodyFatPct !== null
          ? roundTo(weightKg * (1 - bodyFatPct / 100), 2)
          : null;
      const derivedProtein =
        (row.proteinStatus as 'low' | 'target' | 'high' | null) ??
        deriveProteinStatus(
          row.proteinGrams,
          weightKg ?? fallbackUserWeight,
          proteinTarget,
        );

      return serializeBodyLog(row, {
        weight7dMaKg,
        leanMassKg,
        proteinStatus: derivedProtein,
      });
    });

    return c.json({ items, limitedByFreeTier }, 200);
  });

  // PUT /v1/body-logs/:localDate
  router.put(
    '/:localDate',
    async (c, next) => {
      const contentType = c.req.header('content-type') ?? '';
      const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (!JSON_MEDIA_TYPE_RE.test(mediaType)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Content-Type must be application/json',
        );
      }
      await next();
    },
    vParam(LocalDateParamSchema),
    vJson(PutBodyLogSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const { localDate } = c.req.valid('param');
      const body = c.req.valid('json');

      if (body.localDate !== undefined && body.localDate !== localDate) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Body localDate must match URL path localDate',
        );
      }

      if (!isSupportedLocalDate(localDate)) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'localDate must be between 1970-01-01 and 2099-12-31',
        );
      }

      const dbDate = parseDbDate(localDate);
      const clientUpdatedAt = body.clientUpdatedAt
        ? new Date(body.clientUpdatedAt)
        : new Date(nowFn());
      if (body.clientUpdatedAt !== undefined && !isSupportedTimestampMs(clientUpdatedAt.getTime())) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'clientUpdatedAt must be between 1970-01-01 and 2099-12-31',
        );
      }

      let weightKg: number | null = null;
      if (body.weightKg !== undefined) {
        const rounded = roundTo(body.weightKg, 2);
        if (!Number.isFinite(rounded) || rounded < 0.01 || rounded > 300) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'weightKg must be between 0.01 and 300',
          );
        }
        weightKg = rounded;
      }

      const result = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<
          Array<{ id: string; current_weight_kg: string | null; protein_target_g_per_kg: string }>
        >`
          SELECT "id", "current_weight_kg", "protein_target_g_per_kg"
          FROM "users"
          WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
          FOR UPDATE
        `;
        const lockedUser = locked[0];
        if (!lockedUser) {
          throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
        }

        const existing = await tx.bodyNutritionLog.findUnique({
          where: { userId_localDate: { userId: authUser.id, localDate: dbDate } },
        });
        if (body.clientUpdatedAt !== undefined && existing) {
          const existingMs = existing.clientUpdatedAt.getTime();
          const incomingMs = clientUpdatedAt.getTime();
          if (incomingMs < existingMs || (incomingMs === existingMs && existing.deletedAt !== null)) {
            throw new AppError(
              409,
              'CONFLICT',
              'Body log has a newer server update',
              { details: { serverRecord: serializeBodyLog(existing) } },
            );
          }
          if (incomingMs === existingMs && existing.deletedAt === null) {
            const existingWeightKg = safePositiveDecimal(existing.weightKg, 300);
            const existingBodyFatPct =
              existing.bodyFatPct === null ? null : Number(existing.bodyFatPct);
            const weight7dMaKg = await computeWeight7dMaKg(
              tx,
              authUser.id,
              localDate,
              dbDate,
            );
            return serializeBodyLog(existing, {
              weight7dMaKg,
              leanMassKg:
                existingWeightKg !== null && existingBodyFatPct !== null
                  ? roundTo(existingWeightKg * (1 - existingBodyFatPct / 100), 2)
                  : null,
              proteinStatus:
                (existing.proteinStatus as 'low' | 'target' | 'high' | null) ??
                deriveProteinStatus(
                  existing.proteinGrams,
                  existingWeightKg ?? safePositiveDecimal(lockedUser.current_weight_kg, 300),
                  Number(lockedUser.protein_target_g_per_kg),
                ),
            });
          }
        }

        const clearedExistingWeight =
          weightKg === null &&
          existing !== null &&
          existing.deletedAt === null &&
          existing.weightKg !== null;
        let shouldUpdateUserWeight = false;
        let nextUserWeightKg: number | null = null;
        let fallbackWeight = weightKg ?? safePositiveDecimal(lockedUser.current_weight_kg, 300);

        if (weightKg !== null) {
          const newerWeight = await tx.bodyNutritionLog.findFirst({
            where: {
              userId: authUser.id,
              deletedAt: null,
              weightKg: { not: null },
              localDate: { gt: dbDate },
            },
            select: { id: true },
          });
          if (!newerWeight) {
            shouldUpdateUserWeight = true;
            nextUserWeightKg = weightKg;
          }
        } else if (clearedExistingWeight) {
          const newerWeight = await tx.bodyNutritionLog.findFirst({
            where: {
              userId: authUser.id,
              deletedAt: null,
              weightKg: { not: null },
              localDate: { gt: dbDate },
            },
            select: { id: true },
          });
          if (!newerWeight) {
            const latestOtherWeightLog = await tx.bodyNutritionLog.findFirst({
              where: {
                userId: authUser.id,
                deletedAt: null,
                weightKg: { not: null },
                localDate: { lt: dbDate },
              },
              orderBy: { localDate: 'desc' },
              select: { weightKg: true },
            });
            const revertedWeight = latestOtherWeightLog
              ? safePositiveDecimal(latestOtherWeightLog.weightKg, 300)
              : null;
            shouldUpdateUserWeight = true;
            nextUserWeightKg = revertedWeight;
            fallbackWeight = revertedWeight;
          }
        }

        const bodyFatPct = body.bodyFatPct !== undefined ? roundTo(body.bodyFatPct, 1) : null;
        const proteinGrams = body.proteinGrams ?? null;
        const proteinStatus =
          body.proteinStatus ??
          deriveProteinStatus(
            proteinGrams,
            fallbackWeight,
            Number(lockedUser.protein_target_g_per_kg),
          );

        const saved = await tx.bodyNutritionLog.upsert({
          where: { userId_localDate: { userId: authUser.id, localDate: dbDate } },
          create: {
            userId: authUser.id,
            localDate: dbDate,
            weightKg,
            bodyFatPct,
            proteinGrams,
            proteinStatus,
            source: body.source,
            clientUpdatedAt,
          },
          update: {
            weightKg,
            bodyFatPct,
            proteinGrams,
            proteinStatus,
            source: body.source,
            clientUpdatedAt,
            deletedAt: null,
          },
        });

        if (shouldUpdateUserWeight) {
          await tx.user.update({
            where: { id: authUser.id },
            data: { currentWeightKg: nextUserWeightKg },
          });
        }

        const weight7dMaKg = await computeWeight7dMaKg(
          tx,
          authUser.id,
          localDate,
          dbDate,
        );

        return serializeBodyLog(saved, {
          weight7dMaKg,
          leanMassKg:
            weightKg !== null && bodyFatPct !== null
              ? roundTo(weightKg * (1 - bodyFatPct / 100), 2)
              : null,
          proteinStatus,
        });
      });

      return c.json(result, 200);
    },
  );

  return router;
}
