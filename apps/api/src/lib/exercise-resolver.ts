import type { Exercise, Prisma, PrismaClient } from '@prisma/client';
import {
  ExerciseIdOrSlugSchema,
  UuidSchema,
  type TemplateExerciseInput,
} from '@forgestride/shared-types';
import { AppError } from './errors';

type DbClient = Prisma.TransactionClient | PrismaClient;

export async function resolveExercisesByRef(
  db: DbClient,
  userId: string,
  refs: ReadonlyArray<string>,
): Promise<Map<string, Exercise>> {
  const uuids = new Set<string>();
  const slugs = new Set<string>();

  for (const rawRef of refs) {
    const ref = rawRef.trim();
    if (!ExerciseIdOrSlugSchema.safeParse(ref).success) {
      continue;
    }
    if (UuidSchema.safeParse(ref).success) {
      uuids.add(ref.toLowerCase());
    } else {
      slugs.add(ref);
    }
  }

  const orFilters: Prisma.ExerciseWhereInput[] = [];
  if (uuids.size > 0) orFilters.push({ id: { in: [...uuids] } });
  if (slugs.size > 0) orFilters.push({ slug: { in: [...slugs] } });

  const found =
    orFilters.length === 0
      ? []
      : await db.exercise.findMany({
          where: {
            AND: [
              { OR: [{ ownerUserId: null }, { ownerUserId: userId }] },
              { OR: orFilters },
            ],
          },
        });

  const byId = new Map<string, Exercise>();
  const bySlug = new Map<string, Exercise>();
  for (const ex of found) {
    byId.set(ex.id.toLowerCase(), ex);
    if (ex.slug) {
      bySlug.set(ex.slug, ex);
    }
  }

  const result = new Map<string, Exercise>();
  for (const rawRef of refs) {
    const ref = rawRef.trim();
    const isUuid = UuidSchema.safeParse(ref).success;
    const match = isUuid ? byId.get(ref.toLowerCase()) : bySlug.get(ref);
    if (match) {
      result.set(rawRef, match);
    }
  }
  return result;
}

export async function resolveSingleExerciseByRef(
  db: DbClient,
  userId: string,
  ref: string,
): Promise<Exercise | null> {
  const trimmed = ref.trim();
  if (!ExerciseIdOrSlugSchema.safeParse(trimmed).success) {
    return null;
  }
  const isUuid = UuidSchema.safeParse(trimmed).success;
  return db.exercise.findFirst({
    where: {
      AND: [
        { OR: [{ ownerUserId: null }, { ownerUserId: userId }] },
        isUuid ? { id: trimmed.toLowerCase() } : { slug: trimmed },
      ],
    },
  });
}

export async function resolveTemplateExercises(
  tx: Prisma.TransactionClient,
  userId: string,
  items: TemplateExerciseInput[],
): Promise<Array<{ input: TemplateExerciseInput; resolvedExerciseId: string }>> {
  const refs = items.map((item) => item.exerciseId);
  const resolvedMap = await resolveExercisesByRef(tx, userId, refs);

  return items.map((input) => {
    const match = resolvedMap.get(input.exerciseId);
    if (!match) {
      throw new AppError(
        400,
        'INVALID_EXERCISE_REF',
        `Referenced exercise is unavailable: ${input.exerciseId}`,
      );
    }
    if (match.isArchived) {
      throw new AppError(
        400,
        'EXERCISE_ARCHIVED',
        `Archived exercise cannot be added to a template: ${input.exerciseId}`,
      );
    }
    return { input, resolvedExerciseId: match.id };
  });
}
