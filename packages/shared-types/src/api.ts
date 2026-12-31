import { z } from 'zod';
import {
  ExerciseCategorySchema,
  ExerciseEquipmentSchema,
  ExerciseMechanicsSchema,
  PrimaryMuscleWeightSchema,
  SecondaryMuscleWeightSchema,
  validateExerciseMuscleOverlap,
  validateExerciseMusclesAndWeightMode,
} from './exercises';
import {
  AcwrStatusSchema,
  type AnalyticsEventName,
  ConfidenceLevelSchema,
  HeatmapViewSchema,
  MuscleIdSchema,
  PersonalRecordTypeSchema,
  PosterRatioSchema,
  PosterSkinSchema,
  PosterTextColorSchema,
  PosterTypeSchema,
  ProteinStatusSchema,
  RadarAxisSchema,
  SessionTypeSchema,
  SetTypeSchema,
  SexSchema,
  SportSubtypeSchema,
  SyncMutationStatusSchema,
  TemplateTargetTypeSchema,
  ThemeModeSchema,
  TierIdSchema,
  WeightModeSchema,
  WorkoutSourceSchema,
} from './muscles';
import {
  CardioHrZonesSecSchema,
  CardioSplitSchema,
  MembershipTierSchema,
  SyncMutationSchema,
  utf8ByteLength,
} from './workouts';

// ---------------------------------------------------------------------------
// Reusable scalar & query helpers (pure Zod v4, zero Node/DOM/RN imports)
// ---------------------------------------------------------------------------

export const LocalDateSchema = z.iso.date();
export type LocalDate = z.infer<typeof LocalDateSchema>;

export const IsoTimestampSchema = z.iso.datetime({ offset: true });
export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;

/** Accepts RFC UUIDs (v1–v8, nil) as well as synthetic PG 8-4-4-4-12 hex UUIDs. */
export const UuidSchema = z.guid();
export type Uuid = z.infer<typeof UuidSchema>;

export const ExerciseIdOrSlugSchema = z.union([
  UuidSchema,
  z.string().regex(/^[a-z0-9_]{1,80}$/),
]);
export type ExerciseIdOrSlug = z.infer<typeof ExerciseIdOrSlugSchema>;

export const PhoneE164Schema = z.string().regex(/^\+[1-9]\d{6,14}$/);
export type PhoneE164 = z.infer<typeof PhoneE164Schema>;

export function emptyToUndefined(value: unknown): unknown {
  return value === '' || value === null ? undefined : value;
}

export const LimitQueryParamSchema = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
  }
  return value;
}, z.number().int().min(1).max(100).default(20));

export function isValidIanaTimezone(tz: string): boolean {
  if (!tz || tz.trim() !== tz) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export const IanaTimezoneSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidIanaTimezone, { message: 'Invalid IANA timezone' });

export function isValidIsoWeek(weekStr: string): boolean {
  const match = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/.exec(weekStr);
  if (!match) return false;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week <= 52) return true;
  // ISO week 53 exists iff Jan 1 or Dec 31 of that year is Thursday (4).
  const jan1 = new Date(0);
  jan1.setUTCFullYear(year, 0, 1);
  const dec31 = new Date(0);
  dec31.setUTCFullYear(year, 11, 31);
  return jan1.getUTCDay() === 4 || dec31.getUTCDay() === 4;
}

export const QueryBoolSchema = z.preprocess((value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}, z.boolean());

export function createTraceableResultSchema<
  TValue extends z.ZodType,
  TBreakdown extends z.ZodType,
>(valueSchema: TValue, breakdownSchema: TBreakdown) {
  return z.object({
    value: valueSchema,
    formulaId: z.string().min(1),
    formulaText: z.string().min(1),
    confidence: ConfidenceLevelSchema,
    breakdown: breakdownSchema,
  });
}

// ---------------------------------------------------------------------------
// Envelopes & Health
// ---------------------------------------------------------------------------

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
    details: z.unknown().optional(),
    requestId: z.string().min(1),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export function createCursorPageSchema<T extends z.ZodType>(itemSchema: T) {
  return z.object({
    items: z.array(itemSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
  });
}

export const HealthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string().min(1),
  db: z.enum(['up', 'down']).optional(),
  uptimeSec: z.number().nonnegative().optional(),
  timestamp: IsoTimestampSchema,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

// ---------------------------------------------------------------------------
// Auth & User DTOs
// ---------------------------------------------------------------------------

export const SmsSendRequestSchema = z.object({
  phone: PhoneE164Schema,
  captchaToken: z.string().trim().min(1).max(2048).optional(),
});
export type SmsSendRequest = z.infer<typeof SmsSendRequestSchema>;

export const SmsVerifyRequestSchema = z.object({
  phone: PhoneE164Schema,
  code: z.string().regex(/^\d{6}$/),
  nickname: z.string().trim().min(1).max(64).optional(),
});
export type SmsVerifyRequest = z.infer<typeof SmsVerifyRequestSchema>;

export const AppleAuthRequestSchema = z.object({
  identityToken: z.string().trim().min(1),
  authorizationCode: z.string().trim().min(1).optional(),
  nonce: z.string().trim().min(1).optional(),
  nickname: z.string().trim().min(1).max(64).optional(),
});
export type AppleAuthRequest = z.infer<typeof AppleAuthRequestSchema>;

export const RefreshRequestSchema = z.object({
  refreshToken: z.string().trim().min(1),
});
export type RefreshRequest = z.infer<typeof RefreshRequestSchema>;

export const LogoutRequestSchema = z.object({
  refreshToken: z.string().trim().min(1).optional(),
  allDevices: z.boolean().optional(),
});
export type LogoutRequest = z.infer<typeof LogoutRequestSchema>;

export const UserProfileSchema = z
  .object({
    id: UuidSchema,
    phoneMasked: z.string().max(20).nullable(),
    appleLinked: z.boolean(),
    nickname: z.string().min(1).max(64),
    avatarUrl: z.url({ protocol: /^https?$/ }).max(2048).nullable(),
    sex: SexSchema,
    birthYear: z.number().int().min(1900).max(2100).nullable(),
    heightCm: z.number().min(50).max(260).nullable(),
    currentWeightKg: z.number().positive().max(300).nullable(),
    hrRest: z.number().int().min(30).max(120),
    hrMax: z.number().int().min(120).max(230),
    thresholdPaceSecPerKm: z.number().int().min(120).max(900).nullable(),
    proteinTargetGPerKg: z.number().min(0.8).max(3.5),
    timezone: IanaTimezoneSchema,
    healthkitWriteEnabled: z.boolean(),
    themeMode: ThemeModeSchema,
    watermarkDefault: z.boolean(),
    membershipTier: MembershipTierSchema,
    membershipExpiresAt: IsoTimestampSchema.nullable(),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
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
export type UserProfile = z.infer<typeof UserProfileSchema>;

export const AuthTokenResponseSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresInSec: z.number().int().positive(),
  user: UserProfileSchema,
  isNewUser: z.boolean(),
});
export type AuthTokenResponse = z.infer<typeof AuthTokenResponseSchema>;

/**
 * Partial profile update DTO.
 * NOTE (M2 API handler): When only one of `hrRest` or `hrMax` is patched, the
 * server MUST re-validate `hrMax > hrRest` against the merged DB user row.
 */
export const UpdateUserProfileSchema = z
  .strictObject({
    nickname: z.string().trim().min(1).max(64).optional(),
    avatarUrl: z.url({ protocol: /^https?$/ }).max(2048).nullable().optional(),
    sex: SexSchema.optional(),
    birthYear: z.number().int().min(1900).max(2100).nullable().optional(),
    heightCm: z.number().min(50).max(260).nullable().optional(),
    currentWeightKg: z.number().positive().max(300).nullable().optional(),
    hrRest: z.number().int().min(30).max(120).optional(),
    hrMax: z.number().int().min(120).max(230).optional(),
    thresholdPaceSecPerKm: z.number().int().min(120).max(900).nullable().optional(),
    proteinTargetGPerKg: z.number().min(0.8).max(3.5).optional(),
    timezone: IanaTimezoneSchema.optional(),
    healthkitWriteEnabled: z.boolean().optional(),
    themeMode: ThemeModeSchema.optional(),
    watermarkDefault: z.boolean().optional(),
  })
  .superRefine((patch, ctx) => {
    if (
      patch.hrRest !== undefined &&
      patch.hrMax !== undefined &&
      patch.hrMax <= patch.hrRest
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'hrMax must be greater than hrRest',
        path: ['hrMax'],
      });
    }
  });
export type UpdateUserProfile = z.infer<typeof UpdateUserProfileSchema>;

export const DeleteUserResponseSchema = z.object({
  deleted: z.literal(true),
  deletionScheduledAt: IsoTimestampSchema,
  purgeAfterAt: IsoTimestampSchema,
});
export type DeleteUserResponse = z.infer<typeof DeleteUserResponseSchema>;

// ---------------------------------------------------------------------------
// Exercise DTOs
// ---------------------------------------------------------------------------

export const ExerciseListQuerySchema = z.object({
  q: z.preprocess(emptyToUndefined, z.string().trim().max(100).optional()),
  muscle: z.preprocess(emptyToUndefined, MuscleIdSchema.optional()),
  equipment: z.preprocess(emptyToUndefined, ExerciseEquipmentSchema.optional()),
  category: z.preprocess(emptyToUndefined, ExerciseCategorySchema.optional()),
  includeArchived: z.preprocess(emptyToUndefined, QueryBoolSchema.optional()),
});
export type ExerciseListQuery = z.infer<typeof ExerciseListQuerySchema>;

export const ExerciseRecordSchema = z
  .object({
    id: UuidSchema,
    slug: z.string().regex(/^[a-z0-9_]{1,80}$/).nullable(),
    ownerUserId: UuidSchema.nullable(),
    nameZh: z.string().min(1).max(100),
    nameEn: z.string().min(1).max(100),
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
    radarBenchmarkRatio: z.number().positive().max(10).nullable().optional(),
    isArchived: z.boolean(),
    createdAt: IsoTimestampSchema,
    updatedAt: IsoTimestampSchema,
  })
  .superRefine((ex, ctx) => {
    validateExerciseMusclesAndWeightMode(
      {
        id: ex.slug ?? ex.id,
        equipment: ex.equipment,
        isUnilateral: ex.isUnilateral,
        weightMode: ex.weightMode,
        bodyweightFactor: ex.bodyweightFactor,
        primaryMuscles: ex.primaryMuscles,
        secondaryMuscles: ex.secondaryMuscles,
        radarAxis: ex.radarAxis,
        radarBenchmarkRatio: ex.radarBenchmarkRatio,
      },
      ctx
    );
  });
export type ExerciseRecord = z.infer<typeof ExerciseRecordSchema>;

export const CreateCustomExerciseSchema = z
  .strictObject({
    nameZh: z.string().trim().min(1).max(100),
    nameEn: z.string().trim().min(1).max(100),
    aliases: z.array(z.string().trim().min(1).max(80)).default([]),
    category: ExerciseCategorySchema,
    equipment: ExerciseEquipmentSchema,
    mechanics: ExerciseMechanicsSchema,
    isUnilateral: z.boolean().default(false),
    weightMode: WeightModeSchema,
    bodyweightFactor: z.number().min(0).max(1).default(0),
    primaryMuscles: z.array(PrimaryMuscleWeightSchema).min(1).max(3),
    secondaryMuscles: z.array(SecondaryMuscleWeightSchema).default([]),
    defaultRestSec: z.number().int().min(15).max(600).default(90),
    radarAxis: RadarAxisSchema.nullable().default(null),
    radarBenchmarkRatio: z.number().positive().max(10).nullable().optional(),
  })
  .superRefine((ex, ctx) => {
    validateExerciseMusclesAndWeightMode(ex, ctx);
  });
export type CreateCustomExercise = z.infer<typeof CreateCustomExerciseSchema>;

/**
 * Partial custom exercise update DTO.
 * NOTE (M2 API handler): Because PATCH requests may omit companion fields, the
 * server MUST re-validate the merged DB row with `validateExerciseMusclesAndWeightMode`
 * before persisting (and similarly verify `hrMax > hrRest` for `UpdateUserProfileSchema`).
 */
export const UpdateCustomExerciseSchema = z
  .strictObject({
    nameZh: z.string().trim().min(1).max(100).optional(),
    nameEn: z.string().trim().min(1).max(100).optional(),
    aliases: z.array(z.string().trim().min(1).max(80)).optional(),
    category: ExerciseCategorySchema.optional(),
    equipment: ExerciseEquipmentSchema.optional(),
    mechanics: ExerciseMechanicsSchema.optional(),
    isUnilateral: z.boolean().optional(),
    weightMode: WeightModeSchema.optional(),
    bodyweightFactor: z.number().min(0).max(1).optional(),
    primaryMuscles: z.array(PrimaryMuscleWeightSchema).min(1).max(3).optional(),
    secondaryMuscles: z.array(SecondaryMuscleWeightSchema).optional(),
    defaultRestSec: z.number().int().min(15).max(600).optional(),
    radarAxis: RadarAxisSchema.nullable().optional(),
    radarBenchmarkRatio: z.number().positive().max(10).nullable().optional(),
    isArchived: z.boolean().optional(),
  })
  .superRefine((patch, ctx) => {
    // Always validate intra-array duplicates even on single-array patches,
    // and cross-array overlap whenever both arrays are supplied.
    if (
      patch.primaryMuscles !== undefined ||
      patch.secondaryMuscles !== undefined
    ) {
      validateExerciseMuscleOverlap(
        patch.primaryMuscles ?? [],
        patch.secondaryMuscles ?? [],
        ctx
      );
    }

    if (patch.weightMode !== undefined && patch.bodyweightFactor !== undefined) {
      const requiresBodyweight =
        patch.weightMode === 'bodyweight' ||
        patch.weightMode === 'bodyweight_added' ||
        patch.weightMode === 'assisted';
      if (requiresBodyweight && patch.bodyweightFactor <= 0) {
        ctx.addIssue({
          code: 'custom',
          message: `bodyweightFactor must be > 0 when weightMode is "${patch.weightMode}"`,
          path: ['bodyweightFactor'],
        });
      }
      if (
        (patch.weightMode === 'total' || patch.weightMode === 'per_hand') &&
        patch.bodyweightFactor > 0
      ) {
        ctx.addIssue({
          code: 'custom',
          message: `bodyweightFactor must be 0 when weightMode is "${patch.weightMode}"`,
          path: ['bodyweightFactor'],
        });
      }
    }

    if (patch.radarAxis === null && patch.radarBenchmarkRatio != null) {
      ctx.addIssue({
        code: 'custom',
        message: 'radarBenchmarkRatio must be omitted or null when radarAxis is null',
        path: ['radarBenchmarkRatio'],
      });
    }

    if (patch.weightMode === 'per_hand' && patch.equipment !== undefined) {
      const isNonHandEquipment =
        patch.equipment !== 'dumbbell' &&
        patch.equipment !== 'kettlebell' &&
        patch.equipment !== 'cable';
      const isBilateralCable =
        patch.equipment === 'cable' && patch.isUnilateral === false;
      if (isNonHandEquipment || isBilateralCable) {
        ctx.addIssue({
          code: 'custom',
          message:
            'weightMode "per_hand" is only allowed for dumbbell, kettlebell, or unilateral cable',
          path: ['weightMode'],
        });
      }
    }
  });
export type UpdateCustomExercise = z.infer<typeof UpdateCustomExerciseSchema>;

// ---------------------------------------------------------------------------
// Template DTOs
// ---------------------------------------------------------------------------

export const TemplateExerciseInputSchema = z
  .object({
    exerciseId: ExerciseIdOrSlugSchema,
    orderIndex: z.number().int().min(0),
    supersetGroupId: UuidSchema.nullable().optional(),
    targetSets: z.number().int().min(1).max(30).nullable().optional(),
    targetRepMin: z.number().int().min(1).max(200).nullable().optional(),
    targetRepMax: z.number().int().min(1).max(200).nullable().optional(),
    restSec: z.number().int().min(15).max(600).nullable().optional(),
    notes: z.string().max(500).nullable().optional(),
  })
  .superRefine((item, ctx) => {
    if (
      item.targetRepMin !== undefined &&
      item.targetRepMin !== null &&
      item.targetRepMax !== undefined &&
      item.targetRepMax !== null &&
      item.targetRepMax < item.targetRepMin
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'targetRepMax must be greater than or equal to targetRepMin',
        path: ['targetRepMax'],
      });
    }
  });
export type TemplateExerciseInput = z.infer<typeof TemplateExerciseInputSchema>;

export const TemplateExerciseSchema = z.object({
  id: UuidSchema,
  exerciseId: UuidSchema,
  exerciseSlug: z.string().nullable().optional(),
  exerciseNameZh: z.string().optional(),
  exerciseNameEn: z.string().optional(),
  orderIndex: z.number().int().min(0),
  supersetGroupId: UuidSchema.nullable(),
  targetSets: z.number().int().min(1).max(30).nullable(),
  targetRepMin: z.number().int().min(1).max(200).nullable(),
  targetRepMax: z.number().int().min(1).max(200).nullable(),
  restSec: z.number().int().min(15).max(600).nullable(),
  notes: z.string().nullable(),
});
export type TemplateExercise = z.infer<typeof TemplateExerciseSchema>;

function validateUniqueTemplateOrderIndices(
  exercises: ReadonlyArray<{ orderIndex: number }>,
  ctx: z.RefinementCtx
): void {
  const seen = new Set<number>();
  exercises.forEach((item, index) => {
    if (seen.has(item.orderIndex)) {
      ctx.addIssue({
        code: 'custom',
        message: `Duplicate orderIndex ${item.orderIndex} in template exercises`,
        path: ['exercises', index, 'orderIndex'],
      });
    }
    seen.add(item.orderIndex);
  });
}

export const CreateTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().max(1000).nullable().optional(),
    targetType: TemplateTargetTypeSchema.default('strength'),
    sortOrder: z.number().int().min(0).default(0),
    exercises: z.array(TemplateExerciseInputSchema).min(1).max(50),
  })
  .superRefine((tpl, ctx) => {
    validateUniqueTemplateOrderIndices(tpl.exercises, ctx);
  });
export type CreateTemplate = z.infer<typeof CreateTemplateSchema>;

export const UpdateTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().max(1000).nullable().optional(),
    targetType: TemplateTargetTypeSchema.optional(),
    sortOrder: z.number().int().min(0).optional(),
    exercises: z.array(TemplateExerciseInputSchema).min(1).max(50).optional(),
  })
  .superRefine((patch, ctx) => {
    if (patch.exercises !== undefined) {
      validateUniqueTemplateOrderIndices(patch.exercises, ctx);
    }
  });
export type UpdateTemplate = z.infer<typeof UpdateTemplateSchema>;

export const TemplateRecordSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  name: z.string(),
  description: z.string().nullable(),
  targetType: TemplateTargetTypeSchema,
  sortOrder: z.number().int(),
  exercises: z.array(TemplateExerciseSchema),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type TemplateRecord = z.infer<typeof TemplateRecordSchema>;

// ---------------------------------------------------------------------------
// Science-engine mirror schemas (1:1 with packages/science-engine/src/types.ts)
// ---------------------------------------------------------------------------

export const HeatmapBandIdSchema = z.enum([
  'ready',
  'good',
  'fatigued',
  'depleted',
]);
export type HeatmapBandId = z.infer<typeof HeatmapBandIdSchema>;

export const HeatmapBandSchema = z.object({
  id: HeatmapBandIdSchema,
  labelZh: z.string(),
  labelEn: z.string(),
  colorDark: z.string(),
  colorLight: z.string(),
  adviceZh: z.string(),
});
export type HeatmapBand = z.infer<typeof HeatmapBandSchema>;

export const FatigueEventContributorSchema = z.object({
  eventId: z.string(),
  title: z.string(),
  source: SessionTypeSchema,
  endedAtMs: z.number(),
  hoursAgo: z.number(),
  initialFatigue: z.number(),
  residualFatigue: z.number(),
});
export type FatigueEventContributor = z.infer<
  typeof FatigueEventContributorSchema
>;

export const MuscleRecoveryItemSchema = z.object({
  muscleId: MuscleIdSchema,
  residualFatigue: z.number(),
  recoveryPct: z.number().min(0).max(100),
  hoursToReady90: z.number().nonnegative(),
  band: HeatmapBandSchema,
  topContributors: z.array(FatigueEventContributorSchema),
});
export type MuscleRecoveryItem = z.infer<typeof MuscleRecoveryItemSchema>;

export const InterferenceSeveritySchema = z.enum(['danger', 'caution', 'info']);
export type InterferenceSeverity = z.infer<typeof InterferenceSeveritySchema>;

export const InterferenceRuleIdSchema = z.enum([
  'INT_01_LEG_HI_RUN',
  'INT_02_OVERREACH',
  'INT_03_HI_RUN_BEFORE_LEG',
  'INT_04_CARDIO_CROWDING',
  'INT_05_SAME_DAY_DOUBLE',
]);
export type InterferenceRuleId = z.infer<typeof InterferenceRuleIdSchema>;

export const InterferenceWarningSchema = z.object({
  ruleId: InterferenceRuleIdSchema,
  severity: InterferenceSeveritySchema,
  titleZh: z.string(),
  adviceZh: z.string(),
  evidence: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
});
export type InterferenceWarning = z.infer<typeof InterferenceWarningSchema>;

export const EwmaStepResultSchema = z.object({
  atl: z.number().nonnegative(),
  ctl: z.number().nonnegative(),
  rawAcwr: z.number().nonnegative(),
  acwrDisplay: z.number().nonnegative().nullable(),
  status: AcwrStatusSchema,
  daysSinceFirstWorkout: z.number().int().nonnegative(),
});
export type EwmaStepResult = z.infer<typeof EwmaStepResultSchema>;

export const DailyLoadSeriesRowSchema = EwmaStepResultSchema.extend({
  localDate: LocalDateSchema,
  totalLoadAu: z.number().nonnegative(),
});
export type DailyLoadSeriesRow = z.infer<typeof DailyLoadSeriesRowSchema>;

export const TierMetaSchema = z.object({
  id: TierIdSchema,
  nameZh: z.string(),
  nameEn: z.string(),
  minScore: z.number(),
  maxScore: z.number(),
  descriptionZh: z.string(),
});
export type TierMeta = z.infer<typeof TierMetaSchema>;

export const RadarResultSchema = z.object({
  axisScores: z.partialRecord(RadarAxisSchema, z.number().min(0).max(100)),
  unlockedAxes: z.array(RadarAxisSchema),
  missingAxes: z.array(RadarAxisSchema),
  strengthAvg: z.number().nullable(),
  cardioAvg: z.number().nullable(),
  gap: z.number().nullable(),
  balanceModifier: z.number(),
  totalScore: z.number().min(0).max(100).nullable(),
  tier: TierMetaSchema.nullable(),
  isProvisional: z.boolean(),
  isEligibleForHybridTier: z.boolean(),
  strongestAxis: RadarAxisSchema.nullable(),
  weakestAxis: RadarAxisSchema.nullable(),
  statusMessageZh: z.string(),
});
export type RadarResult = z.infer<typeof RadarResultSchema>;

// ---------------------------------------------------------------------------
// Personal Record & Sync DTOs
// ---------------------------------------------------------------------------

const STRENGTH_PR_TYPES = new Set<string>([
  'e1rm',
  'max_weight',
  'session_volume',
]);

export const PersonalRecordSchema = z
  .object({
    id: UuidSchema,
    userId: UuidSchema,
    sessionId: UuidSchema,
    exerciseId: UuidSchema.nullable(),
    exerciseSlug: z.string().nullable().optional(),
    exerciseNameZh: z.string().nullable().optional(),
    exerciseNameEn: z.string().nullable().optional(),
    recordType: PersonalRecordTypeSchema,
    value: z.number().positive(),
    previousValue: z.number().nonnegative().nullable(),
    achievedAt: IsoTimestampSchema,
    isCurrent: z.boolean(),
  })
  .superRefine((pr, ctx) => {
    const isStrengthPr = STRENGTH_PR_TYPES.has(pr.recordType);
    if (isStrengthPr && pr.exerciseId === null) {
      ctx.addIssue({
        code: 'custom',
        message: `Strength PR "${pr.recordType}" requires non-null exerciseId`,
        path: ['exerciseId'],
      });
    } else if (!isStrengthPr && pr.exerciseId !== null) {
      ctx.addIssue({
        code: 'custom',
        message: `Cardio PR "${pr.recordType}" requires null exerciseId`,
        path: ['exerciseId'],
      });
    }
  });
export type PersonalRecord = z.infer<typeof PersonalRecordSchema>;

export const PrArchiveResponseSchema = z.object({
  current: z.array(PersonalRecordSchema),
  history: z.array(PersonalRecordSchema),
});
export type PrArchiveResponse = z.infer<typeof PrArchiveResponseSchema>;

/** Outer envelope allowing per-item safeParse inside HTTP 200 sync handler. */
export const SyncMutationsEnvelopeSchema = z.object({
  mutations: z.array(z.unknown()).min(1).max(100),
});
export type SyncMutationsEnvelope = z.infer<typeof SyncMutationsEnvelopeSchema>;

export const SyncMutationsRequestSchema = z.object({
  mutations: z.array(SyncMutationSchema).min(1).max(100),
});
export type SyncMutationsRequest = z.infer<typeof SyncMutationsRequestSchema>;

export const SyncMutationResultItemSchema = z.object({
  mutationId: z.string().min(1),
  status: SyncMutationStatusSchema,
  clientId: z.string().min(1).optional(),
  serverId: UuidSchema.optional(),
  errorCode: z.string().min(1).optional(),
  errorMessage: z.string().min(1).optional(),
  serverRecord: z.unknown().optional(),
});
export type SyncMutationResultItem = z.infer<
  typeof SyncMutationResultItemSchema
>;

export const SyncMutationsResponseSchema = z.object({
  results: z.array(SyncMutationResultItemSchema),
  dailyLoadDelta: z.array(DailyLoadSeriesRowSchema),
  newPRs: z.array(PersonalRecordSchema),
});
export type SyncMutationsResponse = z.infer<typeof SyncMutationsResponseSchema>;

// ---------------------------------------------------------------------------
// Session & Cardio Dedup DTOs
// ---------------------------------------------------------------------------

export const StrengthSetRecordSchema = z.object({
  id: UuidSchema,
  clientId: z.string().min(1),
  exerciseId: UuidSchema,
  exerciseSlug: z.string().nullable().optional(),
  exerciseNameZh: z.string().optional(),
  exerciseNameEn: z.string().optional(),
  orderIndex: z.number().int().min(0),
  setIndex: z.number().int().min(1),
  supersetGroupId: UuidSchema.nullable(),
  setType: SetTypeSchema,
  weightInputKg: z.number().min(0),
  weightEffectiveKg: z.number().min(0),
  reps: z.number().int().min(1),
  rpe: z.number().min(1).max(10).nullable(),
  e1rmKg: z.number().min(0).nullable(),
  isCompleted: z.boolean(),
  completedAt: IsoTimestampSchema.nullable(),
});
export type StrengthSetRecord = z.infer<typeof StrengthSetRecordSchema>;

export const CardioMetricsRecordSchema = z
  .object({
    distanceM: z.number().nonnegative().nullable(),
    elevationGainM: z.number().nonnegative().nullable(),
    avgHr: z.number().int().min(30).max(235).nullable(),
    maxHr: z.number().int().min(30).max(235).nullable(),
    avgPaceSecPerKm: z.number().positive().nullable(),
    avgCadence: z.number().int().min(0).max(300).nullable(),
    caloriesKcal: z.number().int().nonnegative().nullable(),
    trimpScore: z.number().nonnegative().nullable(),
    efficiencyFactor: z.number().positive().nullable(),
    estimatedVdot: z.number().positive().nullable(),
    hrZonesSec: CardioHrZonesSecSchema.nullable(),
    splits: z.array(CardioSplitSchema).nullable(),
    routePolyline: z
      .string()
      .max(16384)
      .refine((s) => utf8ByteLength(s) <= 16384, {
        message: 'routePolyline must not exceed 16384 UTF-8 bytes',
      })
      .nullable(),
  })
  .superRefine((metrics, ctx) => {
    if (
      metrics.avgHr !== null &&
      metrics.maxHr !== null &&
      metrics.maxHr < metrics.avgHr
    ) {
      ctx.addIssue({
        code: 'custom',
        message: 'maxHr must be greater than or equal to avgHr',
        path: ['maxHr'],
      });
    }
  });
export type CardioMetricsRecord = z.infer<typeof CardioMetricsRecordSchema>;

export const SessionListQuerySchema = z.object({
  cursor: z.preprocess(
    emptyToUndefined,
    z.string().trim().min(1).max(512).optional()
  ),
  limit: LimitQueryParamSchema,
  type: z.preprocess(emptyToUndefined, SessionTypeSchema.optional()),
});
export type SessionListQuery = z.infer<typeof SessionListQuerySchema>;

export const SessionSummarySchema = z.object({
  id: UuidSchema,
  clientId: z.string().min(1),
  sessionType: SessionTypeSchema,
  sportSubtype: SportSubtypeSchema.nullable(),
  title: z.string(),
  source: WorkoutSourceSchema,
  externalId: z.string().nullable(),
  startedAt: IsoTimestampSchema,
  endedAt: IsoTimestampSchema,
  durationSec: z.number().int().nonnegative(),
  sessionRpe: z.number().min(1).max(10).nullable(),
  loadAu: z.number().nonnegative(),
  loadConfidence: ConfidenceLevelSchema,
  templateId: UuidSchema.nullable(),
  isOfflineCreated: z.boolean(),
  healthkitExportedAt: IsoTimestampSchema.nullable(),
  mergedIntoSessionId: UuidSchema.nullable(),
  totalVolumeKg: z.number().nonnegative().nullable().optional(),
  completedSets: z.number().int().nonnegative().nullable().optional(),
  distanceM: z.number().nonnegative().nullable().optional(),
  avgHr: z.number().int().min(30).max(235).nullable().optional(),
  prCount: z.number().int().nonnegative().optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type SessionSummary = z.infer<typeof SessionSummarySchema>;

export const SessionDetailSchema = SessionSummarySchema.extend({
  bodyweightSnapshotKg: z.number().positive().nullable(),
  muscleFatigue: z.partialRecord(MuscleIdSchema, z.number().min(0).max(100)),
  notes: z.string().nullable(),
  clientUpdatedAt: IsoTimestampSchema,
  strengthSets: z.array(StrengthSetRecordSchema),
  cardioMetrics: CardioMetricsRecordSchema.nullable(),
  prs: z.array(PersonalRecordSchema).optional(),
});
export type SessionDetail = z.infer<typeof SessionDetailSchema>;

export const CardioDuplicateMatchSchema = z.object({
  sessionId: UuidSchema,
  title: z.string(),
  source: WorkoutSourceSchema,
  externalId: z.string().nullable(),
  sportSubtype: SportSubtypeSchema,
  startedAt: IsoTimestampSchema,
  durationSec: z.number().int().nonnegative(),
  matchType: z.enum(['exact', 'fuzzy']),
  startDiffSec: z.number().nonnegative(),
  durationDiffRatio: z.number().nonnegative(),
  recommendedWinner: z.enum(['candidate', 'existing']),
  reason: z.string(),
});
export type CardioDuplicateMatch = z.infer<typeof CardioDuplicateMatchSchema>;

export const CardioDuplicateCheckRequestSchema = z.object({
  source: WorkoutSourceSchema,
  externalId: z.string().trim().min(1).max(160).optional(),
  sportSubtype: SportSubtypeSchema,
  startedAt: IsoTimestampSchema,
  durationSec: z.number().positive(),
  hasHr: z.boolean().optional(),
  hasPolyline: z.boolean().optional(),
  hrSampleCount: z.number().int().nonnegative().optional(),
});
export type CardioDuplicateCheckRequest = z.infer<
  typeof CardioDuplicateCheckRequestSchema
>;

export const CardioDuplicateCheckResponseSchema = z.object({
  hasDuplicate: z.boolean(),
  exactMatch: CardioDuplicateMatchSchema.nullable(),
  fuzzyMatches: z.array(CardioDuplicateMatchSchema),
  recommendation: z.enum([
    'import',
    'skip_exact',
    'merge_prefer_candidate',
    'merge_prefer_existing',
  ]),
});
export type CardioDuplicateCheckResponse = z.infer<
  typeof CardioDuplicateCheckResponseSchema
>;

export const MarkHealthKitExportedSchema = z.object({
  exportedAt: IsoTimestampSchema.optional(),
});
export type MarkHealthKitExported = z.infer<typeof MarkHealthKitExportedSchema>;

export const UndoMergeResponseSchema = z.object({
  restoredWinnerSessionId: UuidSchema,
  restoredLoserSessionId: UuidSchema,
  restoredLoserSessionIds: z.array(UuidSchema).optional(),
  dailyLoadDelta: z.array(DailyLoadSeriesRowSchema),
});
export type UndoMergeResponse = z.infer<typeof UndoMergeResponseSchema>;

// ---------------------------------------------------------------------------
// Insights DTOs
// ---------------------------------------------------------------------------

export const TodayInsightsQuerySchema = z.object({
  view: z.preprocess(emptyToUndefined, HeatmapViewSchema.optional()).default('combined'),
});
export type TodayInsightsQuery = z.infer<typeof TodayInsightsQuerySchema>;

export const TodayInsightsResponseSchema = z.object({
  localDate: LocalDateSchema,
  view: HeatmapViewSchema,
  acwr: EwmaStepResultSchema,
  recoveryByMuscle: z.record(MuscleIdSchema, MuscleRecoveryItemSchema),
  activeWarnings: z.array(InterferenceWarningSchema),
  weeklySummary: z.object({
    weekStart: LocalDateSchema,
    weekEnd: LocalDateSchema,
    strengthSessions: z.number().int().nonnegative(),
    cardioSessions: z.number().int().nonnegative(),
    strengthLoadAu: z.number().nonnegative(),
    cardioLoadAu: z.number().nonnegative(),
    totalLoadAu: z.number().nonnegative(),
    cardioDistanceM: z.number().nonnegative(),
  }),
  pendingCardioCount: z.number().int().nonnegative(),
  pendingCardioSessions: z.array(SessionSummarySchema).optional(),
});
export type TodayInsightsResponse = z.infer<typeof TodayInsightsResponseSchema>;

export const LoadSeriesQuerySchema = z.object({
  range: z
    .preprocess(emptyToUndefined, z.enum(['7d', '28d', '90d']).optional())
    .default('28d'),
});
export type LoadSeriesQuery = z.infer<typeof LoadSeriesQuerySchema>;

export const LoadSeriesPointSchema = DailyLoadSeriesRowSchema.extend({
  strengthLoadAu: z.number().nonnegative(),
  cardioLoadAu: z.number().nonnegative(),
  restingHr: z.number().int().min(30).max(120).nullable(),
  hrvSdnnMs: z.number().nonnegative().nullable(),
  activeWarnings: z.array(InterferenceWarningSchema),
});
export type LoadSeriesPoint = z.infer<typeof LoadSeriesPointSchema>;

export const LoadSeriesResponseSchema = z.object({
  range: z.enum(['7d', '28d', '90d']),
  limitedByFreeTier: z.boolean().optional(),
  series: z.array(LoadSeriesPointSchema),
});
export type LoadSeriesResponse = z.infer<typeof LoadSeriesResponseSchema>;

export const MuscleVolumeQuerySchema = z.object({
  week: z
    .preprocess(
      emptyToUndefined,
      z
        .union([
          z.literal('current'),
          z
            .string()
            .regex(/^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/)
            .refine(isValidIsoWeek, { message: 'Invalid ISO week for year' }),
          LocalDateSchema,
        ])
        .optional()
    )
    .default('current'),
});
export type MuscleVolumeQuery = z.infer<typeof MuscleVolumeQuerySchema>;

export const MuscleVolumeItemSchema = z.object({
  muscleId: MuscleIdSchema,
  strengthEffectiveSets: z.number().nonnegative(),
  cardioEquivSets: z.number().nonnegative(),
  totalEquivSets: z.number().nonnegative(),
  mev: z.number().nonnegative(),
  mavMin: z.number().nonnegative(),
  mavMax: z.number().nonnegative(),
  mrv: z.number().nonnegative(),
  zoneStatus: z.enum(['below_mev', 'building', 'optimal', 'high', 'excessive']),
  formulaId: z.literal('CARDIO_EQUIV_SETS_V1'),
  topContributors: z
    .array(
      z.object({
        sessionId: UuidSchema,
        title: z.string(),
        sessionType: SessionTypeSchema,
        startedAt: IsoTimestampSchema,
        effectiveSets: z.number().nonnegative(),
        cardioEquivSets: z.number().nonnegative(),
        totalEquivSets: z.number().nonnegative(),
      })
    )
    .max(3),
});
export type MuscleVolumeItem = z.infer<typeof MuscleVolumeItemSchema>;

export const MuscleVolumeResponseSchema = z
  .object({
    weekStart: LocalDateSchema,
    weekEnd: LocalDateSchema,
    items: z.array(MuscleVolumeItemSchema).length(18),
  })
  .superRefine((resp, ctx) => {
    const seen = new Set<string>();
    resp.items.forEach((item, index) => {
      if (seen.has(item.muscleId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Duplicate muscleId "${item.muscleId}" in muscle volume response`,
          path: ['items', index, 'muscleId'],
        });
      }
      seen.add(item.muscleId);
    });
  });
export type MuscleVolumeResponse = z.infer<typeof MuscleVolumeResponseSchema>;

export const PromotionTargetSchema = z.object({
  axis: RadarAxisSchema,
  currentScore: z.number().min(0).max(100).nullable(),
  targetTier: TierIdSchema,
  actionZh: z.string().min(1),
  deltaValue: z.number().optional(),
  unit: z.string().optional(),
});
export type PromotionTarget = z.infer<typeof PromotionTargetSchema>;

export const HexagonInsightsResponseSchema = z.object({
  radar: RadarResultSchema,
  imbalanceDiagnosisZh: z.string(),
  promotionTargets: z.array(PromotionTargetSchema).max(3),
  updatedAt: IsoTimestampSchema,
});
export type HexagonInsightsResponse = z.infer<
  typeof HexagonInsightsResponseSchema
>;

export const ExerciseTrendQuerySchema = z.object({
  range: z
    .preprocess(
      emptyToUndefined,
      z.enum(['1M', '3M', '6M', '1Y', 'ALL', '90d']).optional()
    )
    .default('90d'),
});
export type ExerciseTrendQuery = z.infer<typeof ExerciseTrendQuerySchema>;

export const ExerciseTrendPointSchema = z.object({
  localDate: LocalDateSchema,
  sessionId: UuidSchema,
  bestE1rmKg: z.number().nonnegative().nullable(),
  maxWeightKg: z.number().nonnegative().nullable(),
  sessionVolumeKg: z.number().nonnegative(),
  sets: z.array(StrengthSetRecordSchema),
});
export type ExerciseTrendPoint = z.infer<typeof ExerciseTrendPointSchema>;

export const ExerciseTrendResponseSchema = z.object({
  exercise: ExerciseRecordSchema,
  range: z.enum(['1M', '3M', '6M', '1Y', 'ALL', '90d']),
  points: z.array(ExerciseTrendPointSchema),
  currentPrs: z.array(PersonalRecordSchema),
});
export type ExerciseTrendResponse = z.infer<typeof ExerciseTrendResponseSchema>;

// ---------------------------------------------------------------------------
// Body Logs, Export & Analytics DTOs
// ---------------------------------------------------------------------------

export const BodyLogsQuerySchema = z.object({
  range: z
    .preprocess(
      emptyToUndefined,
      z.enum(['30d', '90d', '1y', 'all']).optional()
    )
    .default('90d'),
});
export type BodyLogsQuery = z.infer<typeof BodyLogsQuerySchema>;

export const BodyLogRecordSchema = z.object({
  id: UuidSchema,
  userId: UuidSchema,
  localDate: LocalDateSchema,
  weightKg: z.number().positive().max(300).nullable(),
  weight7dMaKg: z.number().positive().max(300).nullable().optional(),
  bodyFatPct: z.number().min(2).max(70).nullable(),
  leanMassKg: z.number().positive().max(300).nullable().optional(),
  proteinGrams: z.number().int().min(0).max(600).nullable(),
  proteinStatus: ProteinStatusSchema.nullable(),
  source: z.enum(['manual', 'healthkit']),
  clientUpdatedAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});
export type BodyLogRecord = z.infer<typeof BodyLogRecordSchema>;

export const ExportQuerySchema = z.object({
  format: z
    .preprocess(emptyToUndefined, z.enum(['json', 'csv']).optional())
    .default('json'),
});
export type ExportQuery = z.infer<typeof ExportQuerySchema>;

// ---------------------------------------------------------------------------
// Closed per-event strict allowlist for PRD §5.3 analytics (zero free strings)
// ---------------------------------------------------------------------------

const OnboardingCompletedPropsSchema = z.strictObject({
  skipped_healthkit: z.boolean().optional(),
  has_physiology_profile: z.boolean().optional(),
});

const HealthkitPermissionResultPropsSchema = z.strictObject({
  granted: z.boolean().optional(),
  status: z.enum(['granted', 'denied', 'skipped', 'unavailable']).optional(),
  write_enabled: z.boolean().optional(),
});

const WorkoutStartedPropsSchema = z.strictObject({
  type: SessionTypeSchema.optional(),
  from_template: z.boolean().optional(),
  is_offline_created: z.boolean().optional(),
  sport_subtype: SportSubtypeSchema.optional(),
});

const WorkoutCompletedPropsSchema = z.strictObject({
  type: SessionTypeSchema,
  duration_min: z.number().finite().min(0).max(1440),
  is_offline_created: z.boolean(),
  pr_count: z.number().int().min(0).max(500),
});

const CardioImportedPropsSchema = z.strictObject({
  source: z.enum(['healthkit', 'fit', 'gpx', 'manual', 'fit_file', 'gpx_file']),
  has_hr: z.boolean(),
  has_gps: z.boolean(),
  sport_subtype: SportSubtypeSchema.optional(),
  is_duplicate: z.boolean().optional(),
  is_merged: z.boolean().optional(),
});

const MuscleDetailOpenedPropsSchema = z.strictObject({
  muscle_id: MuscleIdSchema.optional(),
  view: HeatmapViewSchema.optional(),
});

const InterferenceWarningViewedPropsSchema = z.strictObject({
  rule_id: InterferenceRuleIdSchema.optional(),
  severity: InterferenceSeveritySchema.optional(),
  screen: z.enum(['today', 'summary', 'load', 'insights']).optional(),
});

const TraceabilityDrawerOpenedPropsSchema = z.strictObject({
  metric_type: z
    .enum([
      'muscle_recovery',
      'acwr',
      'interference',
      'hexagon_tier',
      'e1rm',
      'aerobic_ef',
      'weekly_volume',
      'load_au',
    ])
    .optional(),
  screen: z
    .enum([
      'today',
      'train',
      'insights',
      'summary',
      'heatmap',
      'load',
      'hexagon',
      'exercise_trend',
    ])
    .optional(),
});

const HexagonCardViewedPropsSchema = z.strictObject({
  is_provisional: z.boolean().optional(),
  unlocked_axes_count: z.number().int().min(0).max(6).optional(),
  tier: TierIdSchema.optional(),
});

const PosterExportedPropsSchema = z.strictObject({
  poster_type: PosterTypeSchema,
  skin: PosterSkinSchema,
  ratio: PosterRatioSchema,
  watermark_enabled: z.boolean(),
  text_color: PosterTextColorSchema.optional(),
  action: z.enum(['save', 'share', 'preview']).optional(),
});

const BodyNutritionLoggedPropsSchema = z.strictObject({
  has_weight: z.boolean().optional(),
  has_body_fat: z.boolean().optional(),
  has_protein_grams: z.boolean().optional(),
  protein_status: ProteinStatusSchema.optional(),
  source: z.enum(['manual', 'healthkit']).optional(),
});

/** Compile-time exhaustive mapping from all 11 PRD §5.3 events to strict property schemas. */
export const ANALYTICS_EVENT_PROPERTIES_SCHEMAS = {
  onboarding_completed: OnboardingCompletedPropsSchema,
  healthkit_permission_result: HealthkitPermissionResultPropsSchema,
  workout_started: WorkoutStartedPropsSchema,
  workout_completed: WorkoutCompletedPropsSchema,
  cardio_imported: CardioImportedPropsSchema,
  muscle_detail_opened: MuscleDetailOpenedPropsSchema,
  interference_warning_viewed: InterferenceWarningViewedPropsSchema,
  traceability_drawer_opened: TraceabilityDrawerOpenedPropsSchema,
  hexagon_card_viewed: HexagonCardViewedPropsSchema,
  poster_exported: PosterExportedPropsSchema,
  body_nutrition_logged: BodyNutritionLoggedPropsSchema,
} as const satisfies Record<AnalyticsEventName, z.ZodType>;

export const AnalyticsPropertiesSchema = z.union([
  OnboardingCompletedPropsSchema,
  HealthkitPermissionResultPropsSchema,
  WorkoutStartedPropsSchema,
  WorkoutCompletedPropsSchema,
  CardioImportedPropsSchema,
  MuscleDetailOpenedPropsSchema,
  InterferenceWarningViewedPropsSchema,
  TraceabilityDrawerOpenedPropsSchema,
  HexagonCardViewedPropsSchema,
  PosterExportedPropsSchema,
  BodyNutritionLoggedPropsSchema,
]);
export type AnalyticsProperties = z.infer<typeof AnalyticsPropertiesSchema>;

export const AnalyticsEventInputSchema = z.discriminatedUnion('eventName', [
  z.strictObject({
    eventName: z.literal('onboarding_completed'),
    occurredAt: IsoTimestampSchema,
    properties: OnboardingCompletedPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('healthkit_permission_result'),
    occurredAt: IsoTimestampSchema,
    properties: HealthkitPermissionResultPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('workout_started'),
    occurredAt: IsoTimestampSchema,
    properties: WorkoutStartedPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('workout_completed'),
    occurredAt: IsoTimestampSchema,
    properties: WorkoutCompletedPropsSchema,
  }),
  z.strictObject({
    eventName: z.literal('cardio_imported'),
    occurredAt: IsoTimestampSchema,
    properties: CardioImportedPropsSchema,
  }),
  z.strictObject({
    eventName: z.literal('muscle_detail_opened'),
    occurredAt: IsoTimestampSchema,
    properties: MuscleDetailOpenedPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('interference_warning_viewed'),
    occurredAt: IsoTimestampSchema,
    properties: InterferenceWarningViewedPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('traceability_drawer_opened'),
    occurredAt: IsoTimestampSchema,
    properties: TraceabilityDrawerOpenedPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('hexagon_card_viewed'),
    occurredAt: IsoTimestampSchema,
    properties: HexagonCardViewedPropsSchema.default({}),
  }),
  z.strictObject({
    eventName: z.literal('poster_exported'),
    occurredAt: IsoTimestampSchema,
    properties: PosterExportedPropsSchema,
  }),
  z.strictObject({
    eventName: z.literal('body_nutrition_logged'),
    occurredAt: IsoTimestampSchema,
    properties: BodyNutritionLoggedPropsSchema.default({}),
  }),
]);
export type AnalyticsEventInput = z.infer<typeof AnalyticsEventInputSchema>;

export const AnalyticsEventsBatchRequestSchema = z.union([
  AnalyticsEventInputSchema,
  z.strictObject({
    events: z.array(AnalyticsEventInputSchema).min(1).max(50),
  }),
]);
export type AnalyticsEventsBatchRequest = z.infer<
  typeof AnalyticsEventsBatchRequestSchema
>;

export const AnalyticsEventsResponseSchema = z.object({
  accepted: z.number().int().nonnegative(),
});
export type AnalyticsEventsResponse = z.infer<
  typeof AnalyticsEventsResponseSchema
>;
