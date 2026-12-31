import type { Exercise, Prisma, PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  CreateCustomExerciseSchema,
  ExerciseIdOrSlugSchema,
  ExerciseListQuerySchema,
  UpdateCustomExerciseSchema,
  UuidSchema,
  validateExerciseMusclesAndWeightMode,
  type ExerciseEquipment,
  type PrimaryMuscleWeight,
  type RadarAxis,
  type SecondaryMuscleWeight,
  type WeightMode,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { sha256Hex } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { serializeExercise } from '../lib/serializers';
import { vJson, vParam, vQuery } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import type { AppEnvContext } from '../types';

const ExerciseParamSchema = z.object({ id: ExerciseIdOrSlugSchema });

const MergedExerciseRuleSchema = z
  .object({
    equipment: z.string(),
    isUnilateral: z.boolean(),
    weightMode: z.string(),
    bodyweightFactor: z.number(),
    primaryMuscles: z.array(z.object({ muscleId: z.string(), weight: z.number() })),
    secondaryMuscles: z.array(z.object({ muscleId: z.string(), weight: z.number() })),
    radarAxis: z.string().nullable(),
    radarBenchmarkRatio: z.number().nullable(),
  })
  .superRefine((val, ctx) => {
    validateExerciseMusclesAndWeightMode(
      {
        equipment: val.equipment as ExerciseEquipment,
        isUnilateral: val.isUnilateral,
        weightMode: val.weightMode as WeightMode,
        bodyweightFactor: val.bodyweightFactor,
        primaryMuscles: val.primaryMuscles as PrimaryMuscleWeight[],
        secondaryMuscles: val.secondaryMuscles as SecondaryMuscleWeight[],
        radarAxis: val.radarAxis as RadarAxis | null,
        radarBenchmarkRatio: val.radarBenchmarkRatio,
      },
      ctx,
    );
  });

const MAX_EXERCISE_ALIASES = 100;
const MIN_POSITIVE_DECIMAL_3 = 0.001;
const RFC9110_ETAG_RE = /^(?:W\/)?"[\x21\x23-\x7E\x80-\xFF]*"$/;

function validateExerciseDbBounds(
  val: {
    aliases?: readonly string[];
    bodyweightFactor?: number;
    radarBenchmarkRatio?: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (
    val.bodyweightFactor !== undefined &&
    val.bodyweightFactor > 0 &&
    val.bodyweightFactor < MIN_POSITIVE_DECIMAL_3
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['bodyweightFactor'],
      message: 'bodyweightFactor must be 0 or >= 0.001',
    });
  }
  if (
    val.radarBenchmarkRatio !== undefined &&
    val.radarBenchmarkRatio !== null &&
    val.radarBenchmarkRatio > 0 &&
    val.radarBenchmarkRatio < MIN_POSITIVE_DECIMAL_3
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['radarBenchmarkRatio'],
      message: 'radarBenchmarkRatio must be >= 0.001',
    });
  }
  if (val.aliases !== undefined && val.aliases.length > MAX_EXERCISE_ALIASES) {
    ctx.addIssue({
      code: 'custom',
      path: ['aliases'],
      message: `aliases cannot contain more than ${MAX_EXERCISE_ALIASES} entries`,
    });
  }
}

const CreateCustomExerciseWithBoundsSchema =
  CreateCustomExerciseSchema.superRefine(validateExerciseDbBounds);

const UpdateCustomExerciseWithBoundsSchema =
  UpdateCustomExerciseSchema.superRefine(validateExerciseDbBounds);

function trimOws(value: string): string {
  return value.replace(/^[ \t]+|[ \t]+$/g, '');
}

function extractOpaqueTag(tag: string): string | null {
  if (!RFC9110_ETAG_RE.test(tag)) return null;
  return tag.startsWith('W/') ? tag.slice(2) : tag;
}

function splitIfNoneMatchList(header: string): string[] | null {
  const parts: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < header.length; i += 1) {
    const ch = header[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ',' && !inQuotes) {
      parts.push(trimOws(header.slice(start, i)));
      start = i + 1;
    }
  }
  if (inQuotes) return null;
  parts.push(trimOws(header.slice(start)));
  return parts;
}

function matchesIfNoneMatch(header: string | undefined, currentEtag: string): boolean {
  if (!header) return false;
  const trimmed = trimOws(header);
  if (trimmed.length === 0) return false;
  if (trimmed === '*') return true;

  const currentOpaque = extractOpaqueTag(currentEtag);
  if (!currentOpaque) return false;

  const parts = splitIfNoneMatchList(trimmed);
  if (!parts || parts.length === 0) return false;

  let matched = false;
  for (const part of parts) {
    const opaque = extractOpaqueTag(part);
    if (!opaque) return false;
    if (opaque === currentOpaque) {
      matched = true;
    }
  }
  return matched;
}

function scoreExerciseSearch(row: Exercise, needle: string): number | null {
  const nameZh = row.nameZh.toLowerCase();
  const nameEn = row.nameEn.toLowerCase();
  const slug = (row.slug ?? '').toLowerCase();
  const aliases = (row.aliases as string[]).map((a) => a.toLowerCase());

  if (
    nameZh === needle ||
    nameEn === needle ||
    (slug.length > 0 && slug === needle) ||
    aliases.some((a) => a === needle)
  ) {
    return 0;
  }
  if (
    nameZh.startsWith(needle) ||
    nameEn.startsWith(needle) ||
    (slug.length > 0 && slug.startsWith(needle)) ||
    aliases.some((a) => a.startsWith(needle))
  ) {
    return 1;
  }
  if (
    nameZh.includes(needle) ||
    nameEn.includes(needle) ||
    (slug.length > 0 && slug.includes(needle)) ||
    aliases.some((a) => a.includes(needle))
  ) {
    return 2;
  }
  return null;
}

export function createExerciseRoutes(env: AppEnv, prisma: PrismaClient) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  router.get('/', vQuery(ExerciseListQuerySchema), async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const includeArchived = query.includeArchived === true;

    const where: Prisma.ExerciseWhereInput = {
      OR: [{ ownerUserId: null }, { ownerUserId: authUser.id }],
      ...(includeArchived ? {} : { isArchived: false }),
      ...(query.category ? { category: query.category } : {}),
      ...(query.equipment ? { equipment: query.equipment } : {}),
    };

    const rows = await prisma.exercise.findMany({ where });

    let filtered = rows;
    if (query.muscle) {
      filtered = filtered.filter((row) => {
        const primaries = row.primaryMuscles as PrimaryMuscleWeight[];
        return primaries.some((p) => p.muscleId === query.muscle);
      });
    }

    const normalizedQ = (query.q ?? '').trim().toLowerCase();
    if (normalizedQ.length > 0) {
      const scored: Array<{ row: Exercise; score: number }> = [];
      for (const row of filtered) {
        const score = scoreExerciseSearch(row, normalizedQ);
        if (score !== null) {
          scored.push({ row, score });
        }
      }
      scored.sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        const aBuiltIn = a.row.ownerUserId === null ? 0 : 1;
        const bBuiltIn = b.row.ownerUserId === null ? 0 : 1;
        if (aBuiltIn !== bBuiltIn) return aBuiltIn - bBuiltIn;
        return a.row.nameZh.localeCompare(b.row.nameZh, 'zh-CN');
      });
      filtered = scored.map((s) => s.row);
    } else {
      filtered.sort((a, b) => {
        const aBuiltIn = a.ownerUserId === null ? 0 : 1;
        const bBuiltIn = b.ownerUserId === null ? 0 : 1;
        if (aBuiltIn !== bBuiltIn) return aBuiltIn - bBuiltIn;
        return a.nameZh.localeCompare(b.nameZh, 'zh-CN');
      });
    }

    const etagPayload = JSON.stringify({
      v: 1,
      userId: authUser.id,
      q: normalizedQ,
      muscle: query.muscle ?? '',
      equipment: query.equipment ?? '',
      category: query.category ?? '',
      includeArchived,
      items: filtered.map((r) => [r.id, r.updatedAt.toISOString(), r.isArchived]),
    });
    const etag = `W/"${sha256Hex(etagPayload).slice(0, 32)}"`;

    c.header('ETag', etag);
    c.header('Vary', 'Authorization');
    c.header('Cache-Control', 'private, must-revalidate');

    if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
      return c.body(null, 304);
    }

    return c.json({ items: filtered.map(serializeExercise) }, 200);
  });

  router.post('/', vJson(CreateCustomExerciseWithBoundsSchema), async (c) => {
    const authUser = c.get('authUser');
    const body = c.req.valid('json');

    const created = await prisma.exercise.create({
      data: {
        slug: null,
        ownerUserId: authUser.id,
        nameZh: body.nameZh,
        nameEn: body.nameEn,
        aliases: body.aliases,
        category: body.category,
        equipment: body.equipment,
        mechanics: body.mechanics,
        isUnilateral: body.isUnilateral,
        weightMode: body.weightMode,
        bodyweightFactor: body.bodyweightFactor,
        primaryMuscles: body.primaryMuscles,
        secondaryMuscles: body.secondaryMuscles,
        defaultRestSec: body.defaultRestSec,
        radarAxis: body.radarAxis,
        radarBenchmarkRatio: body.radarBenchmarkRatio ?? null,
        isArchived: false,
      },
    });

    return c.json(serializeExercise(created), 201);
  });

  router.patch(
    '/:id',
    vParam(ExerciseParamSchema),
    vJson(UpdateCustomExerciseWithBoundsSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const { id } = c.req.valid('param');
      const patch = c.req.valid('json');

      const isUuid = UuidSchema.safeParse(id).success;

      const updated = await prisma.$transaction(async (tx) => {
        const userLocked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "users"
          WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
          FOR UPDATE
        `;
        if (userLocked.length === 0) {
          throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
        }

        const lockedRows = isUuid
          ? await tx.$queryRaw<Array<{ id: string; owner_user_id: string | null }>>`
              SELECT "id", "owner_user_id" FROM "exercises"
              WHERE "id" = ${id}::uuid
              FOR UPDATE
            `
          : await tx.$queryRaw<Array<{ id: string; owner_user_id: string | null }>>`
              SELECT "id", "owner_user_id" FROM "exercises"
              WHERE "slug" = ${id}
              FOR UPDATE
            `;

        const locked = lockedRows[0];
        if (!locked) {
          throw new AppError(404, 'NOT_FOUND', 'Exercise not found');
        }
        if (locked.owner_user_id === null) {
          throw new AppError(
            403,
            'BUILTIN_EXERCISE_IMMUTABLE',
            'Built-in standard exercises cannot be modified',
          );
        }
        if (locked.owner_user_id !== authUser.id) {
          // Return 404 (not 403) to avoid leaking existence of another tenant's exercise
          throw new AppError(404, 'NOT_FOUND', 'Exercise not found');
        }

        const existing = await tx.exercise.findUniqueOrThrow({
          where: { id: locked.id },
        });

        const merged = {
          equipment: patch.equipment ?? existing.equipment,
          isUnilateral: patch.isUnilateral ?? existing.isUnilateral,
          weightMode: patch.weightMode ?? existing.weightMode,
          bodyweightFactor: patch.bodyweightFactor ?? Number(existing.bodyweightFactor),
          primaryMuscles: patch.primaryMuscles ?? (existing.primaryMuscles as PrimaryMuscleWeight[]),
          secondaryMuscles:
            patch.secondaryMuscles ?? (existing.secondaryMuscles as SecondaryMuscleWeight[]),
          radarAxis: patch.radarAxis !== undefined ? patch.radarAxis : existing.radarAxis,
          radarBenchmarkRatio:
            patch.radarBenchmarkRatio !== undefined
              ? patch.radarBenchmarkRatio
              : existing.radarBenchmarkRatio === null
                ? null
                : Number(existing.radarBenchmarkRatio),
        };

        const check = MergedExerciseRuleSchema.safeParse(merged);
        if (!check.success) {
          const first = check.error.issues[0];
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            first?.message ?? 'Merged exercise violates domain invariants',
            { details: check.error.issues },
          );
        }

        const normalizeMuscleWeights = (
          list: ReadonlyArray<{ muscleId: string; weight: number }>,
        ) =>
          [...list]
            .sort((a, b) => a.muscleId.localeCompare(b.muscleId))
            .map((entry) => ({ muscleId: entry.muscleId, weight: Number(entry.weight) }));

        const sameMuscleWeights = (
          a: ReadonlyArray<{ muscleId: string; weight: number }>,
          b: ReadonlyArray<{ muscleId: string; weight: number }>,
        ): boolean => {
          const na = normalizeMuscleWeights(a);
          const nb = normalizeMuscleWeights(b);
          if (na.length !== nb.length) return false;
          return na.every(
            (item, idx) =>
              item.muscleId === nb[idx]?.muscleId &&
              Math.abs(item.weight - (nb[idx]?.weight ?? NaN)) <= 1e-9,
          );
        };

        const biomechanicsChanged =
          (patch.weightMode !== undefined && patch.weightMode !== existing.weightMode) ||
          (patch.bodyweightFactor !== undefined &&
            Math.abs(patch.bodyweightFactor - Number(existing.bodyweightFactor)) > 1e-9) ||
          (patch.primaryMuscles !== undefined &&
            !sameMuscleWeights(
              patch.primaryMuscles,
              existing.primaryMuscles as PrimaryMuscleWeight[],
            )) ||
          (patch.secondaryMuscles !== undefined &&
            !sameMuscleWeights(
              patch.secondaryMuscles,
              existing.secondaryMuscles as SecondaryMuscleWeight[],
            ));

        if (biomechanicsChanged) {
          const inUse = await tx.strengthSet.findFirst({
            where: {
              exerciseId: existing.id,
              session: {
                userId: authUser.id,
                deletedAt: null,
              },
            },
            select: { id: true },
          });
          if (inUse) {
            throw new AppError(
              409,
              'EXERCISE_IN_USE',
              'Biomechanics fields (weightMode, bodyweightFactor, primaryMuscles, secondaryMuscles) cannot be changed once sets have been logged; archive this exercise and create a new one instead.',
            );
          }
        }

        const data: Prisma.ExerciseUpdateInput = {};
        if (patch.nameZh !== undefined) data.nameZh = patch.nameZh;
        if (patch.nameEn !== undefined) data.nameEn = patch.nameEn;
        if (patch.aliases !== undefined) data.aliases = patch.aliases;
        if (patch.category !== undefined) data.category = patch.category;
        if (patch.equipment !== undefined) data.equipment = patch.equipment;
        if (patch.mechanics !== undefined) data.mechanics = patch.mechanics;
        if (patch.isUnilateral !== undefined) data.isUnilateral = patch.isUnilateral;
        if (patch.weightMode !== undefined) data.weightMode = patch.weightMode;
        if (patch.bodyweightFactor !== undefined) data.bodyweightFactor = patch.bodyweightFactor;
        if (patch.primaryMuscles !== undefined) data.primaryMuscles = patch.primaryMuscles;
        if (patch.secondaryMuscles !== undefined) data.secondaryMuscles = patch.secondaryMuscles;
        if (patch.defaultRestSec !== undefined) data.defaultRestSec = patch.defaultRestSec;
        if (patch.radarAxis !== undefined) data.radarAxis = patch.radarAxis;
        if (patch.radarBenchmarkRatio !== undefined) {
          data.radarBenchmarkRatio = patch.radarBenchmarkRatio;
        }
        if (patch.isArchived !== undefined) data.isArchived = patch.isArchived;

        return Object.keys(data).length === 0
          ? existing
          : tx.exercise.update({
              where: { id: existing.id },
              data,
            });
      });

      return c.json(serializeExercise(updated), 200);
    },
  );

  return router;
}
