import { z } from 'zod';

export const MUSCLE_IDS = [
  'chest',
  'lats',
  'mid_back',
  'quads',
  'hamstrings',
  'glutes',
  'front_delts',
  'side_delts',
  'rear_delts',
  'traps',
  'abs',
  'obliques',
  'adductors',
  'biceps',
  'triceps',
  'forearms',
  'calves',
  'tibialis',
] as const;

export const MuscleIdSchema = z.enum(MUSCLE_IDS);
export type MuscleId = z.infer<typeof MuscleIdSchema>;

export const MUSCLE_VIEWS = ['front', 'back', 'both'] as const;
export const MuscleViewSchema = z.enum(MUSCLE_VIEWS);
export type MuscleView = z.infer<typeof MuscleViewSchema>;

export const MUSCLE_CATEGORIES = ['large', 'medium', 'small'] as const;
export const MuscleCategorySchema = z.enum(MUSCLE_CATEGORIES);
export type MuscleCategory = z.infer<typeof MuscleCategorySchema>;

export const RADAR_AXES = [
  'upper_push',
  'upper_pull',
  'lower_strength',
  'core_functional',
  'aerobic_speed',
  'aerobic_endurance',
] as const;

export const RadarAxisSchema = z.enum(RADAR_AXES);
export type RadarAxis = z.infer<typeof RadarAxisSchema>;

export const WEIGHT_MODES = [
  'total',
  'per_hand',
  'bodyweight',
  'bodyweight_added',
  'assisted',
] as const;

export const WeightModeSchema = z.enum(WEIGHT_MODES);
export type WeightMode = z.infer<typeof WeightModeSchema>;

export const SET_TYPES = ['warmup', 'working', 'dropset', 'failure'] as const;
export const SetTypeSchema = z.enum(SET_TYPES);
export type SetType = z.infer<typeof SetTypeSchema>;

export const SPORT_SUBTYPES = [
  'run',
  'trail_run',
  'cycle',
  'row',
  'hike',
  'incline_walk',
  'hyrox',
  'other',
] as const;

export const SportSubtypeSchema = z.enum(SPORT_SUBTYPES);
export type SportSubtype = z.infer<typeof SportSubtypeSchema>;

export const ACWR_STATUSES = [
  'calibrating',
  'undertraining',
  'optimal',
  'caution',
  'danger',
] as const;

export const AcwrStatusSchema = z.enum(ACWR_STATUSES);
export type AcwrStatus = z.infer<typeof AcwrStatusSchema>;

export const TIER_IDS = [
  'iron',
  'bronze',
  'silver',
  'gold',
  'platinum',
  'diamond',
  'apex',
] as const;

export const TierIdSchema = z.enum(TIER_IDS);
export type TierId = z.infer<typeof TierIdSchema>;

export const SEX_OPTIONS = ['male', 'female', 'unspecified'] as const;
export const SexSchema = z.enum(SEX_OPTIONS);
export type Sex = z.infer<typeof SexSchema>;

export const CONFIDENCE_LEVELS = ['high', 'medium', 'low'] as const;
export const ConfidenceLevelSchema = z.enum(CONFIDENCE_LEVELS);
export type ConfidenceLevel = z.infer<typeof ConfidenceLevelSchema>;
