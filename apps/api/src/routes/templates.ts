import type { Prisma, PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  CreateTemplateSchema,
  UpdateTemplateSchema,
  UuidSchema,
  type MembershipTier,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { AppError } from '../lib/errors';
import { resolveTemplateExercises } from '../lib/exercise-resolver';
import { serializeTemplate } from '../lib/serializers';
import { truncateUtf16Safe, vJson, vParam } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import { getMaxTemplatesForTier } from '../services/entitlement';
import type { AppEnvContext } from '../types';

const TemplateIdParamSchema = z.object({ id: UuidSchema });
const PG_INT_MAX = 2_147_483_647;
const PG_SMALLINT_MAX = 32_767;

function validateTemplateDbBounds(
  val: { sortOrder?: number; exercises?: ReadonlyArray<{ orderIndex: number }> },
  ctx: z.RefinementCtx,
): void {
  if (val.sortOrder !== undefined && val.sortOrder > PG_INT_MAX) {
    ctx.addIssue({
      code: 'custom',
      path: ['sortOrder'],
      message: `sortOrder must be <= ${PG_INT_MAX}`,
    });
  }
  if (val.exercises !== undefined) {
    val.exercises.forEach((item, idx) => {
      if (item.orderIndex > PG_SMALLINT_MAX) {
        ctx.addIssue({
          code: 'custom',
          path: ['exercises', idx, 'orderIndex'],
          message: `orderIndex must be <= ${PG_SMALLINT_MAX}`,
        });
      }
    });
  }
}

const CreateTemplateWithBoundsSchema =
  CreateTemplateSchema.superRefine(validateTemplateDbBounds);
const UpdateTemplateWithBoundsSchema =
  UpdateTemplateSchema.superRefine(validateTemplateDbBounds);

const templateInclude = {
  exercises: {
    orderBy: { orderIndex: 'asc' as const },
    include: {
      exercise: {
        select: { slug: true, nameZh: true, nameEn: true },
      },
    },
  },
};

const SessionIdParamSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
});

const CreateTemplateFromSessionSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(1000).nullable().optional(),
    targetType: z.enum(['strength', 'hybrid']).optional(),
    sortOrder: z.number().int().min(0).max(PG_INT_MAX).optional(),
  })
  .optional()
  .default({});

export function createTemplateRoutes(env: AppEnv, prisma: PrismaClient) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  router.get('/', async (c) => {
    const authUser = c.get('authUser');
    const rows = await prisma.workoutTemplate.findMany({
      where: { userId: authUser.id, deletedAt: null },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      include: templateInclude,
    });
    return c.json({ items: rows.map(serializeTemplate) }, 200);
  });

  router.post('/', vJson(CreateTemplateWithBoundsSchema), async (c) => {
    const authUser = c.get('authUser');
    const body = c.req.valid('json');

    const created = await prisma.$transaction(async (tx) => {
      // Serialize concurrent free-tier template creation against the user row lock
      const lockedUsers = await tx.$queryRaw<Array<{ id: string; membership_tier: string }>>`
        SELECT "id", "membership_tier"
        FROM "users"
        WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
        FOR UPDATE
      `;
      const lockedUser = lockedUsers[0];
      if (!lockedUser) {
        throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
      }

      const maxTemplates = getMaxTemplatesForTier(lockedUser.membership_tier as MembershipTier);
      if (maxTemplates !== null) {
        const activeCount = await tx.workoutTemplate.count({
          where: { userId: authUser.id, deletedAt: null },
        });
        if (activeCount >= maxTemplates) {
          throw new AppError(
            403,
            'TEMPLATE_LIMIT_REACHED',
            `Free tier allows up to ${maxTemplates} active workout templates`,
          );
        }
      }

      const resolved = await resolveTemplateExercises(tx, authUser.id, body.exercises);

      return tx.workoutTemplate.create({
        data: {
          userId: authUser.id,
          name: body.name,
          description: body.description ?? null,
          targetType: body.targetType,
          sortOrder: body.sortOrder,
          exercises: {
            create: resolved.map(({ input, resolvedExerciseId }) => ({
              exerciseId: resolvedExerciseId,
              orderIndex: input.orderIndex,
              supersetGroupId: input.supersetGroupId ?? null,
              targetSets: input.targetSets ?? null,
              targetRepMin: input.targetRepMin ?? null,
              targetRepMax: input.targetRepMax ?? null,
              restSec: input.restSec ?? null,
              notes: input.notes ?? null,
            })),
          },
        },
        include: templateInclude,
      });
    });

    return c.json(serializeTemplate(created), 201);
  });

  router.patch(
    '/:id',
    vParam(TemplateIdParamSchema),
    vJson(UpdateTemplateWithBoundsSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const { id } = c.req.valid('param');
      const body = c.req.valid('json');

      const updated = await prisma.$transaction(async (tx) => {
        const lockedRows = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "workout_templates"
          WHERE "id" = ${id}::uuid AND "user_id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
          FOR UPDATE
        `;
        if (lockedRows.length === 0) {
          throw new AppError(404, 'NOT_FOUND', 'Template not found');
        }

        if (body.exercises !== undefined) {
          const resolved = await resolveTemplateExercises(tx, authUser.id, body.exercises);
          await tx.workoutTemplateExercise.deleteMany({
            where: { templateId: id },
          });
          await tx.workoutTemplateExercise.createMany({
            data: resolved.map(({ input, resolvedExerciseId }) => ({
              templateId: id,
              exerciseId: resolvedExerciseId,
              orderIndex: input.orderIndex,
              supersetGroupId: input.supersetGroupId ?? null,
              targetSets: input.targetSets ?? null,
              targetRepMin: input.targetRepMin ?? null,
              targetRepMax: input.targetRepMax ?? null,
              restSec: input.restSec ?? null,
              notes: input.notes ?? null,
            })),
          });
        }

        const data: Prisma.WorkoutTemplateUpdateInput = {
          updatedAt: new Date(),
        };
        if (body.name !== undefined) data.name = body.name;
        if (body.description !== undefined) data.description = body.description;
        if (body.targetType !== undefined) data.targetType = body.targetType;
        if (body.sortOrder !== undefined) data.sortOrder = body.sortOrder;

        return tx.workoutTemplate.update({
          where: { id },
          data,
          include: templateInclude,
        });
      });

      return c.json(serializeTemplate(updated), 200);
    },
  );

  router.delete('/:id', vParam(TemplateIdParamSchema), async (c) => {
    const authUser = c.get('authUser');
    const { id } = c.req.valid('param');

    const result = await prisma.workoutTemplate.updateMany({
      where: { id, userId: authUser.id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    if (result.count === 0) {
      throw new AppError(404, 'NOT_FOUND', 'Template not found');
    }

    return c.body(null, 204);
  });

  router.post(
    '/from-session/:sessionId',
    vParam(SessionIdParamSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const { sessionId } = c.req.valid('param');

      let bodyOverrides: z.infer<typeof CreateTemplateFromSessionSchema> = {};
      const rawBody = await c.req.text();
      if (rawBody.trim().length > 0) {
        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawBody);
        } catch {
          throw new AppError(400, 'INVALID_JSON', 'Malformed JSON request body');
        }
        const parsed = CreateTemplateFromSessionSchema.safeParse(parsedJson);
        if (!parsed.success) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            parsed.error.issues[0]?.message ?? 'Invalid request payload',
            { details: parsed.error.issues },
          );
        }
        bodyOverrides = parsed.data;
      }

      const created = await prisma.$transaction(async (tx) => {
        const lockedUsers = await tx.$queryRaw<Array<{ id: string; membership_tier: string }>>`
          SELECT "id", "membership_tier"
          FROM "users"
          WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
          FOR UPDATE
        `;
        const lockedUser = lockedUsers[0];
        if (!lockedUser) {
          throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
        }

        const maxTemplates = getMaxTemplatesForTier(
          lockedUser.membership_tier as MembershipTier,
        );
        if (maxTemplates !== null) {
          const activeCount = await tx.workoutTemplate.count({
            where: { userId: authUser.id, deletedAt: null },
          });
          if (activeCount >= maxTemplates) {
            throw new AppError(
              403,
              'TEMPLATE_LIMIT_REACHED',
              `Free tier allows up to ${maxTemplates} active workout templates`,
            );
          }
        }

        const isUuid = UuidSchema.safeParse(sessionId).success;
        const session = await tx.workoutSession.findFirst({
          where: {
            userId: authUser.id,
            deletedAt: null,
            ...(isUuid ? { id: sessionId.toLowerCase() } : { clientId: sessionId }),
          },
          include: {
            strengthSets: {
              orderBy: [{ orderIndex: 'asc' }, { setIndex: 'asc' }],
              include: {
                exercise: {
                  select: { id: true, defaultRestSec: true, isArchived: true },
                },
              },
            },
          },
        });

        if (!session) {
          throw new AppError(404, 'NOT_FOUND', 'Session not found');
        }
        if (session.sessionType !== 'strength') {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Only strength sessions can be saved as workout templates',
          );
        }

        // Group contiguous sets by exerciseId, skipping archived exercises
        const groups: Array<{
          exerciseId: string;
          supersetGroupId: string | null;
          sets: number;
          minReps: number;
          maxReps: number;
          restSec: number;
        }> = [];
        for (const st of session.strengthSets) {
          if (st.exercise.isArchived) continue;
          const prev = groups[groups.length - 1];
          if (
            prev &&
            prev.exerciseId === st.exerciseId &&
            prev.supersetGroupId === st.supersetGroupId
          ) {
            prev.sets = Math.min(30, prev.sets + 1);
            prev.minReps = Math.min(prev.minReps, Math.min(200, st.reps));
            prev.maxReps = Math.max(prev.maxReps, Math.min(200, st.reps));
          } else {
            const clampedReps = Math.min(200, Math.max(1, st.reps));
            groups.push({
              exerciseId: st.exerciseId,
              supersetGroupId: st.supersetGroupId,
              sets: 1,
              minReps: clampedReps,
              maxReps: clampedReps,
              restSec: Math.min(600, Math.max(15, st.exercise.defaultRestSec)),
            });
          }
        }

        if (groups.length === 0) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Session has no active exercises to save as a template',
          );
        }
        if (groups.length > 50) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'Template cannot exceed 50 exercise entries',
          );
        }

        return tx.workoutTemplate.create({
          data: {
            userId: authUser.id,
            name: bodyOverrides.name ?? session.title,
            description:
              bodyOverrides.description !== undefined
                ? bodyOverrides.description
                : session.notes !== null
                  ? truncateUtf16Safe(session.notes, 1000)
                  : null,
            targetType: bodyOverrides.targetType ?? 'strength',
            sortOrder: bodyOverrides.sortOrder ?? 0,
            exercises: {
              create: groups.map((g, idx) => ({
                exerciseId: g.exerciseId,
                orderIndex: idx,
                supersetGroupId: g.supersetGroupId,
                targetSets: g.sets,
                targetRepMin: g.minReps,
                targetRepMax: g.maxReps,
                restSec: g.restSec,
              })),
            },
          },
          include: templateInclude,
        });
      });

      return c.json(serializeTemplate(created), 201);
    },
  );

  return router;
}
