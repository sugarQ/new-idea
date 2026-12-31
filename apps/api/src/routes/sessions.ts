import type { Prisma, PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  IsoTimestampSchema,
  MarkHealthKitExportedSchema,
  SessionListQuerySchema,
  UuidSchema,
  type UndoMergeResponse,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { formatLocalDate, isSupportedTimestampMs } from '../lib/date-time';
import { AppError } from '../lib/errors';
import {
  serializeSessionDetail,
  serializeSessionSummary,
} from '../lib/serializers';
import { vParam, vQuery } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import { undoSessionMerge } from '../services/dedup';
import { computeEarliestDate, recomputeUserFromDate } from '../services/recompute-engine';
import type { AppEnvContext } from '../types';

const SessionIdParamSchema = z.object({
  id: z.string().trim().min(1).max(128),
});

const CursorPayloadSchema = z.object({
  startedAt: IsoTimestampSchema,
  id: UuidSchema,
});

function encodeCursor(startedAt: Date, id: string): string {
  const raw = JSON.stringify({ startedAt: startedAt.toISOString(), id });
  return Buffer.from(raw, 'utf8').toString('base64url');
}

const BASE64URL_RE = /^[A-Za-z0-9\-_]+$/;

function decodeCursor(cursor: string): { startedAt: Date; id: string } {
  if (!BASE64URL_RE.test(cursor)) {
    throw new AppError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
  }
  let decoded: unknown;
  try {
    const rawBytes = Buffer.from(cursor, 'base64url');
    if (rawBytes.toString('base64url') !== cursor) {
      throw new AppError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
    }
    const json = rawBytes.toString('utf8');
    decoded = JSON.parse(json);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(400, 'INVALID_CURSOR', 'Malformed pagination cursor');
  }
  const parsed = CursorPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor');
  }
  const startedAt = new Date(parsed.data.startedAt);
  if (!Number.isFinite(startedAt.getTime())) {
    throw new AppError(400, 'INVALID_CURSOR', 'Invalid pagination cursor timestamp');
  }
  return { startedAt, id: parsed.data.id.toLowerCase() };
}

export function createSessionRoutes(
  env: AppEnv,
  prisma: PrismaClient,
  nowFn: () => number = Date.now,
) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  router.get(
    '/',
    async (c, next) => {
      const rawCursor = c.req.query('cursor');
      if (rawCursor !== undefined && rawCursor !== rawCursor.trim()) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'cursor must not contain leading or trailing whitespace',
        );
      }
      await next();
    },
    vQuery(SessionListQuerySchema),
    async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const limit = query.limit;

    const where: Prisma.WorkoutSessionWhereInput = {
      userId: authUser.id,
      deletedAt: null,
      mergedIntoSessionId: null,
      ...(query.type ? { sessionType: query.type } : {}),
    };

    if (query.cursor) {
      const { startedAt, id } = decodeCursor(query.cursor);
      where.OR = [
        { startedAt: { lt: startedAt } },
        { startedAt, id: { lt: id } },
      ];
    }

    const rows = await prisma.workoutSession.findMany({
      where,
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: {
        strengthSets: {
          select: {
            weightEffectiveKg: true,
            reps: true,
            isCompleted: true,
            setType: true,
          },
        },
        cardioMetrics: {
          select: { distanceM: true, avgHr: true },
        },
        _count: {
          select: { personalRecords: true },
        },
      },
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const lastRow = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && lastRow ? encodeCursor(lastRow.startedAt, lastRow.id) : null;

    return c.json(
      {
        items: pageRows.map(serializeSessionSummary),
        nextCursor,
        hasMore,
      },
      200,
    );
  });

  router.get('/:id', vParam(SessionIdParamSchema), async (c) => {
    const authUser = c.get('authUser');
    const { id } = c.req.valid('param');
    const isUuid = UuidSchema.safeParse(id).success;

    const row = await prisma.workoutSession.findFirst({
      where: {
        userId: authUser.id,
        deletedAt: null,
        ...(isUuid ? { id: id.toLowerCase() } : { clientId: id }),
      },
      include: {
        strengthSets: {
          orderBy: [{ orderIndex: 'asc' }, { setIndex: 'asc' }],
          include: {
            exercise: { select: { slug: true, nameZh: true, nameEn: true } },
          },
        },
        cardioMetrics: true,
        personalRecords: {
          orderBy: [{ achievedAt: 'asc' }],
          include: {
            exercise: { select: { slug: true, nameZh: true, nameEn: true } },
          },
        },
      },
    });

    if (!row) {
      throw new AppError(404, 'NOT_FOUND', 'Session not found');
    }

    return c.json(serializeSessionDetail(row), 200);
  });

  router.post(
    '/:id/healthkit-exported',
    vParam(SessionIdParamSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const { id } = c.req.valid('param');

      let explicitExportedAt: Date | null = null;
      const rawText = await c.req.text();
      if (rawText.trim().length > 0) {
        let rawJson: unknown;
        try {
          rawJson = JSON.parse(rawText);
        } catch {
          throw new AppError(400, 'INVALID_JSON', 'Malformed JSON request body');
        }
        const parsed = MarkHealthKitExportedSchema.safeParse(rawJson);
        if (!parsed.success) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            parsed.error.issues[0]?.message ?? 'Invalid exportedAt payload',
            { details: parsed.error.issues },
          );
        }
        if (parsed.data.exportedAt) {
          const candidate = new Date(parsed.data.exportedAt);
          if (!isSupportedTimestampMs(candidate.getTime())) {
            throw new AppError(
              400,
              'VALIDATION_ERROR',
              'exportedAt must be between 1970-01-01 and 2099-12-31',
            );
          }
          explicitExportedAt = candidate;
        }
      }

      const isUuid = UuidSchema.safeParse(id).success;
      const hasExplicitExportedAt = explicitExportedAt !== null;
      const updated = await prisma.$transaction(async (tx) => {
        const lockedUsers = await tx.$queryRaw<
          Array<{ id: string; healthkit_write_enabled: boolean }>
        >`
          SELECT "id", "healthkit_write_enabled"
          FROM "users"
          WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
          FOR UPDATE
        `;
        const userRow = lockedUsers[0];
        if (!userRow) {
          throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
        }

        // Check ownership/existence before opt-in toggle to avoid leaking opt-in status on 404 probes
        const existing = await tx.workoutSession.findFirst({
          where: {
            userId: authUser.id,
            deletedAt: null,
            mergedIntoSessionId: null,
            ...(isUuid ? { id: id.toLowerCase() } : { clientId: id }),
          },
          select: { id: true, sessionType: true },
        });
        if (!existing) {
          throw new AppError(404, 'NOT_FOUND', 'Session not found');
        }

        if (!userRow.healthkit_write_enabled) {
          throw new AppError(
            403,
            'HEALTHKIT_WRITE_DISABLED',
            'HealthKit writeback must be enabled before marking a session exported',
          );
        }

        if (existing.sessionType !== 'strength') {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Only strength sessions can be marked as HealthKit exported',
          );
        }

        const now = new Date(nowFn());
        const exportedAt = explicitExportedAt ?? now;
        const updatedRows = hasExplicitExportedAt
          ? await tx.$queryRaw<Array<{ id: string; healthkit_exported_at: Date }>>`
              UPDATE "workout_sessions"
              SET "healthkit_exported_at" = ${exportedAt}, "updated_at" = ${now}
              WHERE "user_id" = ${authUser.id}::uuid
                AND "id" = ${existing.id}::uuid
                AND "deleted_at" IS NULL
                AND "merged_into_session_id" IS NULL
                AND "session_type" = 'strength'
              RETURNING "id", "healthkit_exported_at"
            `
          : await tx.$queryRaw<Array<{ id: string; healthkit_exported_at: Date }>>`
              UPDATE "workout_sessions"
              SET "healthkit_exported_at" = COALESCE("healthkit_exported_at", ${exportedAt}),
                  "updated_at" = CASE WHEN "healthkit_exported_at" IS NULL THEN ${now} ELSE "updated_at" END
              WHERE "user_id" = ${authUser.id}::uuid
                AND "id" = ${existing.id}::uuid
                AND "deleted_at" IS NULL
                AND "merged_into_session_id" IS NULL
                AND "session_type" = 'strength'
              RETURNING "id", "healthkit_exported_at"
            `;
        const row = updatedRows[0];
        if (!row) {
          throw new AppError(404, 'NOT_FOUND', 'Session not found');
        }
        return row;
      });

      return c.json(
        {
          id: updated.id,
          healthkitExportedAt: updated.healthkit_exported_at.toISOString(),
        },
        200,
      );
    },
  );

  router.post('/:id/undo-merge', vParam(SessionIdParamSchema), async (c) => {
    const authUser = c.get('authUser');
    const { id } = c.req.valid('param');
    const isUuid = UuidSchema.safeParse(id).success;

    const response: UndoMergeResponse = await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "users"
        WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
      }
      const user = await tx.user.findUniqueOrThrow({ where: { id: authUser.id } });

      const target = await tx.workoutSession.findFirst({
        where: {
          userId: authUser.id,
          deletedAt: null,
          ...(isUuid ? { id: id.toLowerCase() } : { clientId: id }),
        },
        select: { id: true },
      });
      if (!target) {
        throw new AppError(404, 'NOT_FOUND', 'Session not found');
      }

      const undone = await undoSessionMerge(tx, authUser.id, target.id);
      let earliest: string | undefined;
      for (const s of undone.affectedSessions) {
        earliest = computeEarliestDate(
          earliest,
          formatLocalDate(s.startedAt, user.timezone),
        );
      }

      const recomputed = await recomputeUserFromDate(tx, authUser.id, {
        earliestLocalDate: earliest,
        recomputePrs: true,
        affectedExerciseIds: [],
        recomputeCardioPrs: true,
        nowMs: nowFn(),
        userRow: user,
      });

      return {
        restoredWinnerSessionId: undone.restoredWinnerSessionId,
        restoredLoserSessionId: undone.restoredLoserSessionId,
        restoredLoserSessionIds: undone.restoredLoserSessionIds,
        dailyLoadDelta: recomputed.dailyLoadDelta,
      };
    });

    return c.json(response, 200);
  });

  return router;
}
