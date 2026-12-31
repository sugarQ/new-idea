import { z } from 'zod';
import { SetTypeSchema, SexSchema, SportSubtypeSchema } from './muscles';

export const UserPhysiologyProfileSchema = z.object({
  sex: SexSchema,
  bodyweightKg: z.number().positive(),
  hrRest: z.number().int().min(30).max(120),
  hrMax: z.number().int().min(120).max(230),
  thresholdPaceSecPerKm: z.number().positive().optional(),
  proteinTargetGPerKg: z.number().min(0.8).max(3.5).default(1.8),
});
export type UserPhysiologyProfile = z.infer<typeof UserPhysiologyProfileSchema>;

export const StrengthSetInputSchema = z.object({
  clientId: z.string().min(1).optional(),
  exerciseId: z.string().min(1),
  setIndex: z.number().int().min(1),
  setType: SetTypeSchema,
  weightInputKg: z.number().min(0),
  reps: z.number().int().min(1),
  rpe: z.number().min(1).max(10).optional(),
  isCompleted: z.boolean().default(true),
  supersetGroupId: z.string().min(1).optional(),
});
export type StrengthSetInput = z.infer<typeof StrengthSetInputSchema>;

export const StrengthSessionInputSchema = z.object({
  clientId: z.string().min(1),
  title: z.string().min(1),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  durationMin: z.number().positive(),
  sessionRpe: z.number().min(1).max(10).optional(),
  sets: z.array(StrengthSetInputSchema).min(1),
  notes: z.string().optional(),
});
export type StrengthSessionInput = z.infer<typeof StrengthSessionInputSchema>;

export const CardioHrSampleSchema = z.object({
  hr: z.number().min(30).max(235),
  durationSec: z.number().positive(),
});
export type CardioHrSample = z.infer<typeof CardioHrSampleSchema>;

export const CardioHrZonesSecSchema = z.object({
  z1: z.number().min(0),
  z2: z.number().min(0),
  z3: z.number().min(0),
  z4: z.number().min(0),
  z5: z.number().min(0),
});
export type CardioHrZonesSec = z.infer<typeof CardioHrZonesSecSchema>;

export const CardioSessionInputSchema = z.object({
  clientId: z.string().min(1),
  title: z.string().min(1),
  sportSubtype: SportSubtypeSchema,
  source: z.enum(['manual', 'healthkit', 'fit_file', 'gpx_file']).default('manual'),
  externalId: z.string().min(1).optional(),
  startedAt: z.string().min(1),
  endedAt: z.string().min(1),
  durationMin: z.number().positive(),
  distanceM: z.number().min(0).optional(),
  elevationGainM: z.number().min(0).optional(),
  avgHr: z.number().min(30).max(235).optional(),
  maxHr: z.number().min(30).max(235).optional(),
  hrSamples: z.array(CardioHrSampleSchema).optional(),
  hrZonesSec: CardioHrZonesSecSchema.optional(),
  rpe: z.number().min(1).max(10).optional(),
  routePolyline: z.string().optional(),
});
export type CardioSessionInput = z.infer<typeof CardioSessionInputSchema>;

export const BodyNutritionLogInputSchema = z.object({
  localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weightKg: z.number().positive().max(300).optional(),
  bodyFatPct: z.number().min(2).max(70).optional(),
  proteinGrams: z.number().int().min(0).max(600).optional(),
  proteinStatus: z.enum(['low', 'target', 'high']).optional(),
  source: z.enum(['manual', 'healthkit']).default('manual'),
});
export type BodyNutritionLogInput = z.infer<typeof BodyNutritionLogInputSchema>;

export const SyncMutationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('upsert_strength_session'),
    mutationId: z.string().min(1),
    clientUpdatedAt: z.string().min(1),
    payload: StrengthSessionInputSchema,
  }),
  z.object({
    kind: z.literal('upsert_cardio_session'),
    mutationId: z.string().min(1),
    clientUpdatedAt: z.string().min(1),
    payload: CardioSessionInputSchema,
  }),
  z.object({
    kind: z.literal('delete_session'),
    mutationId: z.string().min(1),
    clientUpdatedAt: z.string().min(1),
    payload: z.object({ clientId: z.string().min(1) }),
  }),
  z.object({
    kind: z.literal('upsert_body_log'),
    mutationId: z.string().min(1),
    clientUpdatedAt: z.string().min(1),
    payload: BodyNutritionLogInputSchema,
  }),
]);
export type SyncMutation = z.infer<typeof SyncMutationSchema>;

export const MEMBERSHIP_TIERS = ['founding_free', 'free', 'pro'] as const;
export const MembershipTierSchema = z.enum(MEMBERSHIP_TIERS);
export type MembershipTier = z.infer<typeof MembershipTierSchema>;

export const FEATURE_KEYS = [
  'unlimited_templates',
  'full_cardio_history_hrv',
  'heatmap_three_views',
  'heatmap_recovery_curve',
  'dual_load_90d_history',
  'deep_interference_advice',
  'hexagon_history_compare',
  'poster_all_skins_stickers',
  'poster_remove_watermark',
  'body_nutrition_unlimited',
  'archive_full_export',
] as const;

export const FeatureKeySchema = z.enum(FEATURE_KEYS);
export type FeatureKey = z.infer<typeof FeatureKeySchema>;

const PRO_ONLY_FEATURES = new Set<FeatureKey>(FEATURE_KEYS);

/**
 * Unified entitlement gate matching PRD Section 5.1.
 * V1.0 beta grants `founding_free` which unlocks all features.
 */
export function canAccessFeature(
  tier: MembershipTier,
  featureKey: FeatureKey
): boolean {
  if (tier === 'founding_free' || tier === 'pro') {
    return true;
  }
  return !PRO_ONLY_FEATURES.has(featureKey);
}
