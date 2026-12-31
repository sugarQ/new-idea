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
  'swim',
  'elliptical',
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

export const PERSONAL_RECORD_TYPES = [
  'e1rm',
  'max_weight',
  'session_volume',
  'cardio_5k',
  'cardio_10k',
  'cardio_half',
  'cardio_ef',
] as const;
export const PersonalRecordTypeSchema = z.enum(PERSONAL_RECORD_TYPES);
export type PersonalRecordType = z.infer<typeof PersonalRecordTypeSchema>;

export const SESSION_TYPES = ['strength', 'cardio'] as const;
export const SessionTypeSchema = z.enum(SESSION_TYPES);
export type SessionType = z.infer<typeof SessionTypeSchema>;

export const WORKOUT_SOURCES = [
  'manual',
  'healthkit',
  'fit_file',
  'gpx_file',
] as const;
export const WorkoutSourceSchema = z.enum(WORKOUT_SOURCES);
export type WorkoutSource = z.infer<typeof WorkoutSourceSchema>;

export const TEMPLATE_TARGET_TYPES = ['strength', 'hybrid'] as const;
export const TemplateTargetTypeSchema = z.enum(TEMPLATE_TARGET_TYPES);
export type TemplateTargetType = z.infer<typeof TemplateTargetTypeSchema>;

export const PROTEIN_STATUSES = ['low', 'target', 'high'] as const;
export const ProteinStatusSchema = z.enum(PROTEIN_STATUSES);
export type ProteinStatus = z.infer<typeof ProteinStatusSchema>;

export const THEME_MODES = ['dark', 'light'] as const;
export const ThemeModeSchema = z.enum(THEME_MODES);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const ANALYTICS_EVENT_NAMES = [
  'onboarding_completed',
  'healthkit_permission_result',
  'workout_started',
  'workout_completed',
  'cardio_imported',
  'muscle_detail_opened',
  'interference_warning_viewed',
  'traceability_drawer_opened',
  'hexagon_card_viewed',
  'poster_exported',
  'body_nutrition_logged',
] as const;
export const AnalyticsEventNameSchema = z.enum(ANALYTICS_EVENT_NAMES);
export type AnalyticsEventName = z.infer<typeof AnalyticsEventNameSchema>;

export const POSTER_TYPES = [
  'strength_session',
  'cardio_session',
  'hybrid_recap',
  'hexagon_card',
] as const;
export const PosterTypeSchema = z.enum(POSTER_TYPES);
export type PosterType = z.infer<typeof PosterTypeSchema>;

export const POSTER_SKINS = [
  'cyber_dark',
  'swiss_editorial',
  'transparent_overlay',
] as const;
export const PosterSkinSchema = z.enum(POSTER_SKINS);
export type PosterSkin = z.infer<typeof PosterSkinSchema>;

export const POSTER_RATIOS = ['3:4', '9:16', '1:1'] as const;
export const PosterRatioSchema = z.enum(POSTER_RATIOS);
export type PosterRatio = z.infer<typeof PosterRatioSchema>;

export const POSTER_RATIO_DIMENSIONS: Record<
  PosterRatio,
  { widthPx: number; heightPx: number }
> = {
  '3:4': { widthPx: 1242, heightPx: 1656 },
  '9:16': { widthPx: 1080, heightPx: 1920 },
  '1:1': { widthPx: 1080, heightPx: 1080 },
};

export const POSTER_TEXT_COLORS = ['white', 'black', 'lime'] as const;
export const PosterTextColorSchema = z.enum(POSTER_TEXT_COLORS);
export type PosterTextColor = z.infer<typeof PosterTextColorSchema>;

export const HEATMAP_VIEWS = [
  'combined',
  'strength_only',
  'cardio_only',
] as const;
export const HeatmapViewSchema = z.enum(HEATMAP_VIEWS);
export type HeatmapView = z.infer<typeof HeatmapViewSchema>;

export const SYNC_MUTATION_STATUSES = [
  'accepted',
  'conflict',
  'rejected',
] as const;
export const SyncMutationStatusSchema = z.enum(SYNC_MUTATION_STATUSES);
export type SyncMutationStatus = z.infer<typeof SyncMutationStatusSchema>;

export const MEMBERSHIP_PROVIDERS = [
  'founding_grant',
  'apple_iap',
  'wechat_pay',
  'promo',
] as const;
export const MembershipProviderSchema = z.enum(MEMBERSHIP_PROVIDERS);
export type MembershipProvider = z.infer<typeof MembershipProviderSchema>;

export const ENTITLEMENT_STATUSES = [
  'active',
  'expired',
  'revoked',
  'refunded',
] as const;
export const EntitlementStatusSchema = z.enum(ENTITLEMENT_STATUSES);
export type EntitlementStatus = z.infer<typeof EntitlementStatusSchema>;
