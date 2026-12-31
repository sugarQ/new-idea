import { z } from 'zod';
import {
  type PosterSkin,
  ProteinStatusSchema,
  SetTypeSchema,
  SexSchema,
  SportSubtypeSchema,
  WorkoutSourceSchema,
} from './muscles';

/** Pure-TS UTF-8 byte length counter with zero Node/DOM/RN global dependencies. */
export function utf8ByteLength(str: string): number {
  let bytes = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export const UserPhysiologyProfileSchema = z
  .object({
    sex: SexSchema,
    bodyweightKg: z.number().positive(),
    hrRest: z.number().int().min(30).max(120),
    hrMax: z.number().int().min(120).max(230),
    thresholdPaceSecPerKm: z.number().int().min(120).max(900).optional(),
    proteinTargetGPerKg: z.number().min(0.8).max(3.5).default(1.8),
  })
  .superRefine((profile, ctx) => {
    if (profile.hrMax <= profile.hrRest) {
      ctx.addIssue({
        code: 'custom',
        message: 'hrMax must be greater than hrRest',
        path: ['hrMax'],
      });
    }
  });
export type UserPhysiologyProfile = z.infer<typeof UserPhysiologyProfileSchema>;

export const StrengthSetInputSchema = z.object({
  clientId: z.string().trim().min(1).optional(),
  exerciseId: z.string().trim().min(1),
  setIndex: z.number().int().min(1),
  setType: SetTypeSchema,
  weightInputKg: z.number().min(0),
  reps: z.number().int().min(1),
  rpe: z.number().min(1).max(10).optional(),
  isCompleted: z.boolean().default(true),
  supersetGroupId: z.string().trim().min(1).optional(),
});
export type StrengthSetInput = z.infer<typeof StrengthSetInputSchema>;

export const StrengthSessionInputSchema = z
  .object({
    clientId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(120),
    startedAt: z.iso.datetime({ offset: true }),
    endedAt: z.iso.datetime({ offset: true }),
    durationMin: z.number().positive(),
    sessionRpe: z.number().min(1).max(10).optional(),
    templateId: z.string().trim().min(1).optional(),
    isOfflineCreated: z.boolean().optional(),
    sets: z.array(StrengthSetInputSchema).min(1),
    notes: z.string().optional(),
  })
  .superRefine((session, ctx) => {
    if (Date.parse(session.endedAt) < Date.parse(session.startedAt)) {
      ctx.addIssue({
        code: 'custom',
        message: 'endedAt must be greater than or equal to startedAt',
        path: ['endedAt'],
      });
    }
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

export const CardioSplitSchema = z.object({
  km: z.number().int().min(1),
  distanceM: z.number().positive(),
  durationSec: z.number().positive(),
  paceSecPerKm: z.number().positive(),
  avgHr: z.number().min(30).max(235).nullable().optional(),
  elevationGainM: z.number().min(0).nullable().optional(),
});
export type CardioSplit = z.infer<typeof CardioSplitSchema>;

export const CardioSessionInputSchema = z
  .object({
    clientId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(120),
    sportSubtype: SportSubtypeSchema,
    source: WorkoutSourceSchema.default('manual'),
    externalId: z.string().trim().min(1).max(160).optional(),
    startedAt: z.iso.datetime({ offset: true }),
    endedAt: z.iso.datetime({ offset: true }),
    durationMin: z.number().positive(),
    distanceM: z.number().min(0).optional(),
    elevationGainM: z.number().min(0).optional(),
    avgHr: z.number().int().min(30).max(235).optional(),
    maxHr: z.number().int().min(30).max(235).optional(),
    avgCadence: z.number().int().min(0).max(300).optional(),
    caloriesKcal: z.number().int().min(0).max(20000).optional(),
    hrSamples: z.array(CardioHrSampleSchema).max(86400).optional(),
    hrZonesSec: CardioHrZonesSecSchema.optional(),
    splits: z.array(CardioSplitSchema).max(500).optional(),
    rpe: z.number().min(1).max(10).optional(),
    routePolyline: z
      .string()
      .max(16384)
      .refine((s) => utf8ByteLength(s) <= 16384, {
        message: 'routePolyline must not exceed 16384 UTF-8 bytes',
      })
      .optional(),
  })
  .superRefine((session, ctx) => {
    if (Date.parse(session.endedAt) < Date.parse(session.startedAt)) {
      ctx.addIssue({
        code: 'custom',
        message: 'endedAt must be greater than or equal to startedAt',
        path: ['endedAt'],
      });
    }

    if (
      session.avgHr !== undefined &&
      session.maxHr !== undefined &&
      session.maxHr < session.avgHr
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'maxHr must be greater than or equal to avgHr',
        path: ['maxHr'],
      });
    }

    if (session.splits !== undefined) {
      const seenKm = new Set<number>();
      session.splits.forEach((split, index) => {
        if (seenKm.has(split.km)) {
          ctx.addIssue({
            code: 'custom',
            message: `Duplicate split km ${split.km}`,
            path: ['splits', index, 'km'],
          });
        }
        seenKm.add(split.km);
      });
    }
  });
export type CardioSessionInput = z.infer<typeof CardioSessionInputSchema>;

export const BodyNutritionLogInputSchema = z.object({
  localDate: z.iso.date(),
  weightKg: z.number().positive().max(300).optional(),
  bodyFatPct: z.number().min(2).max(70).optional(),
  proteinGrams: z.number().int().min(0).max(600).optional(),
  proteinStatus: ProteinStatusSchema.optional(),
  source: z.enum(['manual', 'healthkit']).default('manual'),
});
export type BodyNutritionLogInput = z.infer<typeof BodyNutritionLogInputSchema>;

export const SyncMutationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('upsert_strength_session'),
    mutationId: z.string().trim().min(1),
    clientUpdatedAt: z.iso.datetime({ offset: true }),
    payload: StrengthSessionInputSchema,
  }),
  z.object({
    kind: z.literal('upsert_cardio_session'),
    mutationId: z.string().trim().min(1),
    clientUpdatedAt: z.iso.datetime({ offset: true }),
    payload: CardioSessionInputSchema,
  }),
  z.object({
    kind: z.literal('delete_session'),
    mutationId: z.string().trim().min(1),
    clientUpdatedAt: z.iso.datetime({ offset: true }),
    payload: z.object({ clientId: z.string().trim().min(1) }),
  }),
  z.object({
    kind: z.literal('upsert_body_log'),
    mutationId: z.string().trim().min(1),
    clientUpdatedAt: z.iso.datetime({ offset: true }),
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

export const FREE_TIER_LIMITS = {
  maxTemplates: 3,
  loadHistoryDays: 7,
  bodyLogHistoryDays: 30,
  watermarkLocked: true,
  posterSkins: ['cyber_dark'] as const satisfies readonly PosterSkin[],
} as const;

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
