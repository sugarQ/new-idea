import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { ExerciseSeedListSchema } from '@forgestride/shared-types';

const require = createRequire(import.meta.url);

export interface SeedResult {
  totalCount: number;
  builtInCount: number;
}

export async function seedExercises(prisma: PrismaClient): Promise<SeedResult> {
  const seedPath = require.resolve('@forgestride/shared-types/exercises.seed.json');
  const raw = JSON.parse(readFileSync(seedPath, 'utf8')) as unknown;
  const exercises = ExerciseSeedListSchema.parse(raw);

  if (exercises.length !== 150) {
    throw new Error(`Expected 150 standard exercises in seed file, found ${exercises.length}`);
  }

  const squat = exercises.find((e) => e.id === 'barbell_back_squat');
  if (!squat || !squat.aliases.includes('glsd') || squat.aliases.includes('gldd')) {
    throw new Error('barbell_back_squat seed integrity check failed (aliases must contain "glsd" and not "gldd")');
  }

  const legPress = exercises.find((e) => e.id === 'leg_press');
  if (
    !legPress ||
    legPress.radarAxis !== 'lower_strength' ||
    legPress.radarBenchmarkRatio !== 0.55
  ) {
    throw new Error('leg_press seed integrity check failed (expected lower_strength / 0.55)');
  }

  await prisma.$transaction(
    async (tx) => {
      for (const ex of exercises) {
        const existing = await tx.exercise.findUnique({
          where: { slug: ex.id },
          select: { id: true, ownerUserId: true },
        });
        if (existing && existing.ownerUserId !== null) {
          throw new Error(`Seed slug collision with custom exercise: ${ex.id}`);
        }

        const data = {
          slug: ex.id,
          ownerUserId: null,
          nameZh: ex.nameZh,
          nameEn: ex.nameEn,
          aliases: ex.aliases,
          category: ex.category,
          equipment: ex.equipment,
          mechanics: ex.mechanics,
          isUnilateral: ex.isUnilateral,
          weightMode: ex.weightMode,
          bodyweightFactor: ex.bodyweightFactor,
          primaryMuscles: ex.primaryMuscles,
          secondaryMuscles: ex.secondaryMuscles,
          radarAxis: ex.radarAxis,
          radarBenchmarkRatio: ex.radarBenchmarkRatio ?? null,
          defaultRestSec: ex.defaultRestSec,
          isArchived: false,
        };

        await tx.exercise.upsert({
          where: { slug: ex.id },
          create: data,
          update: data,
        });
      }

      const builtInCount = await tx.exercise.count({
        where: { ownerUserId: null },
      });
      if (builtInCount !== 150) {
        throw new Error(`Post-seed built-in count mismatch: expected 150, got ${builtInCount}`);
      }
    },
    { timeout: 30_000 },
  );

  const builtInCount = await prisma.exercise.count({ where: { ownerUserId: null } });
  return { totalCount: exercises.length, builtInCount };
}

const isDirectRun =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  const prisma = new PrismaClient();
  try {
    const result = await seedExercises(prisma);
    console.log(
      `[seed] Seeded ${result.totalCount} standard exercises idempotently (built-in total in DB: ${result.builtInCount}).`,
    );
  } finally {
    await prisma.$disconnect();
  }
}
