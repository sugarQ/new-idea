import { z } from 'zod';
import { MuscleIdSchema, RadarAxisSchema, WeightModeSchema } from './muscles';

export const EXERCISE_CATEGORIES = [
  'push',
  'pull',
  'lower',
  'core',
  'functional',
] as const;
export const ExerciseCategorySchema = z.enum(EXERCISE_CATEGORIES);
export type ExerciseCategory = z.infer<typeof ExerciseCategorySchema>;

export const EXERCISE_EQUIPMENTS = [
  'barbell',
  'dumbbell',
  'cable',
  'machine',
  'kettlebell',
  'bodyweight',
  'smith',
  'erg',
] as const;
export const ExerciseEquipmentSchema = z.enum(EXERCISE_EQUIPMENTS);
export type ExerciseEquipment = z.infer<typeof ExerciseEquipmentSchema>;

export const EXERCISE_MECHANICS = ['compound', 'isolation'] as const;
export const ExerciseMechanicsSchema = z.enum(EXERCISE_MECHANICS);
export type ExerciseMechanics = z.infer<typeof ExerciseMechanicsSchema>;

export const PrimaryMuscleWeightSchema = z.object({
  muscleId: MuscleIdSchema,
  weight: z.literal(1.0),
});

export const SecondaryMuscleWeightSchema = z.object({
  muscleId: MuscleIdSchema,
  weight: z.number().min(0.3).max(0.5),
});

export const ExerciseDefinitionSchema = z
  .object({
    id: z.string().min(1).regex(/^[a-z0-9_]+$/),
    nameZh: z.string().min(1),
    nameEn: z.string().min(1),
    aliases: z.array(z.string().min(1)),
    category: ExerciseCategorySchema,
    equipment: ExerciseEquipmentSchema,
    mechanics: ExerciseMechanicsSchema,
    isUnilateral: z.boolean(),
    weightMode: WeightModeSchema,
    bodyweightFactor: z.number().min(0).max(1),
    primaryMuscles: z.array(PrimaryMuscleWeightSchema).min(1),
    secondaryMuscles: z.array(SecondaryMuscleWeightSchema),
    defaultRestSec: z.number().int().min(15).max(600),
    radarAxis: RadarAxisSchema.nullable(),
    radarBenchmarkRatio: z.number().positive().optional(),
  })
  .superRefine((ex, ctx) => {
    const primaryIds = new Set<string>();
    for (const item of ex.primaryMuscles) {
      if (primaryIds.has(item.muscleId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate primary muscle "${item.muscleId}" in exercise "${ex.id}"`,
          path: ['primaryMuscles'],
        });
      }
      primaryIds.add(item.muscleId);
    }

    const secondaryIds = new Set<string>();
    for (const item of ex.secondaryMuscles) {
      if (secondaryIds.has(item.muscleId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate secondary muscle "${item.muscleId}" in exercise "${ex.id}"`,
          path: ['secondaryMuscles'],
        });
      }
      if (primaryIds.has(item.muscleId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Muscle "${item.muscleId}" appears in both primaryMuscles and secondaryMuscles in exercise "${ex.id}"`,
          path: ['secondaryMuscles'],
        });
      }
      secondaryIds.add(item.muscleId);
    }

    const requiresBodyweight =
      ex.weightMode === 'bodyweight' ||
      ex.weightMode === 'bodyweight_added' ||
      ex.weightMode === 'assisted';

    if (requiresBodyweight && ex.bodyweightFactor <= 0) {
      ctx.addIssue({
        code: 'custom',
        message: `bodyweightFactor must be > 0 when weightMode is "${ex.weightMode}" in exercise "${ex.id}"`,
        path: ['bodyweightFactor'],
      });
    }
  });

export type ExerciseDefinition = z.infer<typeof ExerciseDefinitionSchema>;

export const ExerciseSeedListSchema = z
  .array(ExerciseDefinitionSchema)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((ex, index) => {
      if (seen.has(ex.id)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate exercise id "${ex.id}"`,
          path: [index, 'id'],
        });
      }
      seen.add(ex.id);
    });
  });
