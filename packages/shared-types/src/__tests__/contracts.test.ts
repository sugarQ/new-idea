import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_EVENT_NAMES,
  ANALYTICS_EVENT_PROPERTIES_SCHEMAS,
  AnalyticsEventInputSchema,
  AnalyticsEventsBatchRequestSchema,
  AnalyticsEventsResponseSchema,
  AnalyticsPropertiesSchema,
  ApiErrorResponseSchema,
  AppleAuthRequestSchema,
  AuthTokenResponseSchema,
  BodyLogRecordSchema,
  BodyLogsQuerySchema,
  BodyNutritionLogInputSchema,
  CardioDuplicateCheckRequestSchema,
  CardioDuplicateCheckResponseSchema,
  CardioMetricsRecordSchema,
  CardioSessionInputSchema,
  CardioSplitSchema,
  CreateCustomExerciseSchema,
  CreateTemplateSchema,
  DeleteUserResponseSchema,
  ENTITLEMENT_STATUSES,
  ExerciseListQuerySchema,
  ExerciseRecordSchema,
  ExerciseTrendQuerySchema,
  ExerciseTrendResponseSchema,
  ExportQuerySchema,
  HEATMAP_VIEWS,
  HealthResponseSchema,
  HexagonInsightsResponseSchema,
  LoadSeriesQuerySchema,
  LoadSeriesResponseSchema,
  LogoutRequestSchema,
  MEMBERSHIP_PROVIDERS,
  MUSCLE_IDS,
  MarkHealthKitExportedSchema,
  MuscleVolumeQuerySchema,
  MuscleVolumeResponseSchema,
  PERSONAL_RECORD_TYPES,
  POSTER_RATIOS,
  POSTER_RATIO_DIMENSIONS,
  POSTER_SKINS,
  POSTER_TEXT_COLORS,
  POSTER_TYPES,
  PROTEIN_STATUSES,
  PersonalRecordSchema,
  PhoneE164Schema,
  PrArchiveResponseSchema,
  QueryBoolSchema,
  RefreshRequestSchema,
  SESSION_TYPES,
  SPORT_SUBTYPES,
  SYNC_MUTATION_STATUSES,
  SessionDetailSchema,
  SessionListQuerySchema,
  SessionSummarySchema,
  SmsSendRequestSchema,
  SmsVerifyRequestSchema,
  StrengthSessionInputSchema,
  StrengthSetInputSchema,
  SyncMutationResultItemSchema,
  SyncMutationSchema,
  SyncMutationsEnvelopeSchema,
  SyncMutationsRequestSchema,
  SyncMutationsResponseSchema,
  TEMPLATE_TARGET_TYPES,
  THEME_MODES,
  TemplateExerciseInputSchema,
  TemplateRecordSchema,
  TodayInsightsQuerySchema,
  TodayInsightsResponseSchema,
  UndoMergeResponseSchema,
  UpdateCustomExerciseSchema,
  UpdateTemplateSchema,
  UpdateUserProfileSchema,
  UserPhysiologyProfileSchema,
  UserProfileSchema,
  WORKOUT_SOURCES,
  createCursorPageSchema,
  createTraceableResultSchema,
  isValidIanaTimezone,
  isValidIsoWeek,
  utf8ByteLength,
} from '../index';
import { z } from 'zod';

const UUID_USER = '00000000-0000-0000-0000-000000000001';
const UUID_EX = '11111111-1111-4111-8111-111111111111';
const UUID_SESSION = '22222222-2222-4222-8222-222222222222';
const UUID_SESSION_2 = '33333333-3333-4333-8333-333333333333';
const UUID_TEMPLATE = '44444444-4444-4444-8444-444444444444';
const UUID_SET = '55555555-5555-4555-8555-555555555555';
const UUID_PR = '66666666-6666-4666-8666-666666666666';
const UUID_BODY = '77777777-7777-4777-8777-777777777777';
const NOW_UTC = '2026-12-31T12:00:00.000Z';
const NOW_OFFSET = '2026-12-31T20:00:00+08:00';

const validUserProfile = {
  id: UUID_USER,
  phoneMasked: '+86 138****1234',
  appleLinked: true,
  nickname: '铁步测试员',
  avatarUrl: 'https://example.com/avatar.png',
  sex: 'male' as const,
  birthYear: 1995,
  heightCm: 178,
  currentWeightKg: 75,
  hrRest: 52,
  hrMax: 190,
  thresholdPaceSecPerKm: 270,
  proteinTargetGPerKg: 1.8,
  timezone: 'Asia/Shanghai',
  healthkitWriteEnabled: false,
  themeMode: 'dark' as const,
  watermarkDefault: true,
  membershipTier: 'founding_free' as const,
  membershipExpiresAt: null,
  createdAt: NOW_UTC,
  updatedAt: NOW_UTC,
};

const validExerciseRecord = {
  id: UUID_EX,
  slug: 'barbell_back_squat',
  ownerUserId: null,
  nameZh: '杠铃深蹲',
  nameEn: 'Barbell Back Squat',
  aliases: ['深蹲', 'glsd', 'squat'],
  category: 'lower' as const,
  equipment: 'barbell' as const,
  mechanics: 'compound' as const,
  isUnilateral: false,
  weightMode: 'total' as const,
  bodyweightFactor: 0,
  primaryMuscles: [{ muscleId: 'quads' as const, weight: 1.0 as const }],
  secondaryMuscles: [{ muscleId: 'glutes' as const, weight: 0.5 }],
  defaultRestSec: 180,
  radarAxis: 'lower_strength' as const,
  radarBenchmarkRatio: null,
  isArchived: false,
  createdAt: NOW_UTC,
  updatedAt: NOW_UTC,
};

const validSessionSummary = {
  id: UUID_SESSION,
  clientId: 'sess-client-1',
  sessionType: 'strength' as const,
  sportSubtype: null,
  title: '下肢力量训练',
  source: 'manual' as const,
  externalId: null,
  startedAt: NOW_OFFSET,
  endedAt: '2026-12-31T21:00:00+08:00',
  durationSec: 3600,
  sessionRpe: 8,
  loadAu: 95.5,
  loadConfidence: 'high' as const,
  templateId: UUID_TEMPLATE,
  isOfflineCreated: true,
  healthkitExportedAt: null,
  mergedIntoSessionId: null,
  totalVolumeKg: 4800,
  completedSets: 16,
  prCount: 1,
  createdAt: NOW_UTC,
  updatedAt: NOW_UTC,
};

const validStrengthSetRecord = {
  id: UUID_SET,
  clientId: 'set-1',
  exerciseId: UUID_EX,
  exerciseSlug: 'barbell_back_squat',
  exerciseNameZh: '杠铃深蹲',
  exerciseNameEn: 'Barbell Back Squat',
  orderIndex: 0,
  setIndex: 1,
  supersetGroupId: null,
  setType: 'working' as const,
  weightInputKg: 100,
  weightEffectiveKg: 100,
  reps: 5,
  rpe: 8,
  e1rmKg: 116.7,
  isCompleted: true,
  completedAt: NOW_OFFSET,
};

const validPersonalRecord = {
  id: UUID_PR,
  userId: UUID_USER,
  sessionId: UUID_SESSION,
  exerciseId: UUID_EX,
  exerciseSlug: 'barbell_back_squat',
  exerciseNameZh: '杠铃深蹲',
  exerciseNameEn: 'Barbell Back Squat',
  recordType: 'e1rm' as const,
  value: 116.7,
  previousValue: 112.5,
  achievedAt: NOW_OFFSET,
  isCurrent: true,
};

const validDailyLoadRow = {
  localDate: '2026-12-31',
  totalLoadAu: 95.5,
  atl: 78.2,
  ctl: 60.4,
  rawAcwr: 1.29,
  acwrDisplay: 1.29,
  status: 'optimal' as const,
  daysSinceFirstWorkout: 30,
};

describe('muscles.ts enums', () => {
  it('exports exact locked enum tuples and counts', () => {
    expect(SPORT_SUBTYPES).toEqual([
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
    ]);
    expect(PERSONAL_RECORD_TYPES).toEqual([
      'e1rm',
      'max_weight',
      'session_volume',
      'cardio_5k',
      'cardio_10k',
      'cardio_half',
      'cardio_ef',
    ]);
    expect(SESSION_TYPES).toEqual(['strength', 'cardio']);
    expect(WORKOUT_SOURCES).toEqual([
      'manual',
      'healthkit',
      'fit_file',
      'gpx_file',
    ]);
    expect(TEMPLATE_TARGET_TYPES).toEqual(['strength', 'hybrid']);
    expect(PROTEIN_STATUSES).toEqual(['low', 'target', 'high']);
    expect(THEME_MODES).toEqual(['dark', 'light']);
    expect(ANALYTICS_EVENT_NAMES).toEqual([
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
    ]);
    expect(POSTER_TYPES).toEqual([
      'strength_session',
      'cardio_session',
      'hybrid_recap',
      'hexagon_card',
    ]);
    expect(POSTER_SKINS).toEqual([
      'cyber_dark',
      'swiss_editorial',
      'transparent_overlay',
    ]);
    expect(POSTER_RATIOS).toEqual(['3:4', '9:16', '1:1']);
    expect(POSTER_RATIO_DIMENSIONS).toEqual({
      '3:4': { widthPx: 1242, heightPx: 1656 },
      '9:16': { widthPx: 1080, heightPx: 1920 },
      '1:1': { widthPx: 1080, heightPx: 1080 },
    });
    expect(POSTER_TEXT_COLORS).toEqual(['white', 'black', 'lime']);
    expect(HEATMAP_VIEWS).toEqual(['combined', 'strength_only', 'cardio_only']);
    expect(SYNC_MUTATION_STATUSES).toEqual([
      'accepted',
      'conflict',
      'rejected',
    ]);
    expect(MEMBERSHIP_PROVIDERS).toEqual([
      'founding_grant',
      'apple_iap',
      'wechat_pay',
      'promo',
    ]);
    expect(ENTITLEMENT_STATUSES).toEqual([
      'active',
      'expired',
      'revoked',
      'refunded',
    ]);
  });
});

describe('workouts.ts contracts', () => {
  it('validates CardioSplitSchema and CardioSessionInputSchema with and without splits', () => {
    const split = {
      km: 1,
      distanceM: 1000,
      durationSec: 285,
      paceSecPerKm: 285,
      avgHr: 158,
      elevationGainM: 12,
    };
    expect(CardioSplitSchema.safeParse(split).success).toBe(true);
    expect(
      CardioSplitSchema.safeParse({ ...split, avgHr: null, elevationGainM: null })
        .success
    ).toBe(true);
    expect(CardioSplitSchema.safeParse({ ...split, km: 0 }).success).toBe(false);

    const baseCardio = {
      clientId: 'cardio-1',
      title: '晨间游泳',
      sportSubtype: 'swim',
      startedAt: NOW_OFFSET,
      endedAt: '2026-12-31T20:45:00+08:00',
      durationMin: 45,
    };
    expect(CardioSessionInputSchema.safeParse(baseCardio).success).toBe(true);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        sportSubtype: 'elliptical',
        source: 'fit_file',
        splits: [split],
        avgCadence: 168,
        caloriesKcal: 420,
      }).success
    ).toBe(true);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        routePolyline: 'a'.repeat(16385),
      }).success
    ).toBe(false);
  });

  it('validates StrengthSessionInputSchema optional fields and RPE 1-10 boundaries', () => {
    expect(
      StrengthSetInputSchema.safeParse({
        exerciseId: 'barbell_back_squat',
        setIndex: 1,
        setType: 'working',
        weightInputKg: 100,
        reps: 5,
        rpe: 1,
      }).success
    ).toBe(true);
    expect(
      StrengthSetInputSchema.safeParse({
        exerciseId: 'barbell_back_squat',
        setIndex: 1,
        setType: 'working',
        weightInputKg: 100,
        reps: 5,
        rpe: 6.5,
      }).success
    ).toBe(true);
    expect(
      StrengthSetInputSchema.safeParse({
        exerciseId: 'barbell_back_squat',
        setIndex: 1,
        setType: 'working',
        weightInputKg: 100,
        reps: 5,
        rpe: 10,
      }).success
    ).toBe(true);
    expect(
      StrengthSetInputSchema.safeParse({
        exerciseId: 'barbell_back_squat',
        setIndex: 1,
        setType: 'working',
        weightInputKg: 100,
        reps: 5,
        rpe: 0.5,
      }).success
    ).toBe(false);
    expect(
      StrengthSetInputSchema.safeParse({
        exerciseId: 'barbell_back_squat',
        setIndex: 1,
        setType: 'working',
        weightInputKg: 100,
        reps: 5,
        rpe: 10.5,
      }).success
    ).toBe(false);

    const baseStrength = {
      clientId: 'str-1',
      title: 'Push A',
      startedAt: NOW_UTC,
      endedAt: NOW_UTC,
      durationMin: 60,
      sets: [
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 1,
          setType: 'working',
          weightInputKg: 80,
          reps: 8,
        },
      ],
    };
    expect(StrengthSessionInputSchema.safeParse(baseStrength).success).toBe(
      true
    );
    expect(
      StrengthSessionInputSchema.safeParse({
        ...baseStrength,
        templateId: UUID_TEMPLATE,
        isOfflineCreated: true,
      }).success
    ).toBe(true);
  });

  it('enforces real calendar dates on BodyNutritionLogInputSchema and offset timestamps on SyncMutationSchema', () => {
    expect(
      BodyNutritionLogInputSchema.safeParse({
        localDate: '2024-02-29',
        weightKg: 74.5,
        proteinStatus: 'target',
      }).success
    ).toBe(true);
    for (const badDate of ['2026-02-29', '2026-02-30', '2026-13-01']) {
      expect(
        BodyNutritionLogInputSchema.safeParse({ localDate: badDate }).success,
        `Should reject ${badDate}`
      ).toBe(false);
    }

    const baseDelete = {
      kind: 'delete_session' as const,
      mutationId: 'm-1',
      payload: { clientId: 'sess-1' },
    };
    expect(
      SyncMutationSchema.safeParse({
        ...baseDelete,
        clientUpdatedAt: NOW_OFFSET,
      }).success
    ).toBe(true);
    expect(
      SyncMutationSchema.safeParse({
        ...baseDelete,
        clientUpdatedAt: '2026-12-31T20:00:00',
      }).success
    ).toBe(false);
  });
});

describe('api.ts contracts', () => {
  it('validates envelopes, health, and traceable helper', () => {
    expect(
      ApiErrorResponseSchema.safeParse({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Invalid request',
          details: { field: 'phone' },
          requestId: 'req-123',
        },
      }).success
    ).toBe(true);

    const pageSchema = createCursorPageSchema(z.string());
    expect(
      pageSchema.safeParse({
        items: ['a'],
        nextCursor: null,
        hasMore: false,
      }).success
    ).toBe(true);

    expect(
      HealthResponseSchema.safeParse({
        status: 'ok',
        version: '0.1.0',
        db: 'up',
        uptimeSec: 120.5,
        timestamp: NOW_UTC,
      }).success
    ).toBe(true);

    const traceable = createTraceableResultSchema(
      z.number(),
      z.object({ weight: z.number() })
    );
    expect(
      traceable.safeParse({
        value: 100,
        formulaId: 'EPLEY_V1',
        formulaText: 'w * (1 + r/30)',
        confidence: 'high',
        breakdown: { weight: 100 },
      }).success
    ).toBe(true);
  });

  it('validates auth & user DTOs and rejects privilege escalation / invalid HR range', () => {
    expect(PhoneE164Schema.safeParse('+8613800138000').success).toBe(true);
    expect(PhoneE164Schema.safeParse('13800138000').success).toBe(false);
    expect(PhoneE164Schema.safeParse('+01234567').success).toBe(false);

    expect(
      SmsSendRequestSchema.safeParse({ phone: '+8613800138000' }).success
    ).toBe(true);
    expect(
      SmsVerifyRequestSchema.safeParse({
        phone: '+8613800138000',
        code: '123456',
      }).success
    ).toBe(true);
    expect(
      SmsVerifyRequestSchema.safeParse({
        phone: '+8613800138000',
        code: '1234',
      }).success
    ).toBe(false);
    expect(
      SmsVerifyRequestSchema.safeParse({
        phone: '+8613800138000',
        code: '12a456',
      }).success
    ).toBe(false);

    expect(
      AppleAuthRequestSchema.safeParse({ identityToken: 'id-tok' }).success
    ).toBe(true);
    expect(RefreshRequestSchema.safeParse({ refreshToken: 'rt' }).success).toBe(
      true
    );
    expect(
      LogoutRequestSchema.safeParse({ allDevices: true }).success
    ).toBe(true);
    expect(UserProfileSchema.safeParse(validUserProfile).success).toBe(true);
    expect(
      AuthTokenResponseSchema.safeParse({
        accessToken: 'at',
        refreshToken: 'rt',
        expiresInSec: 900,
        user: validUserProfile,
        isNewUser: false,
      }).success
    ).toBe(true);

    expect(
      UpdateUserProfileSchema.safeParse({
        nickname: 'New Name',
        hrRest: 55,
        hrMax: 185,
      }).success
    ).toBe(true);
    expect(
      UpdateUserProfileSchema.safeParse({ membershipTier: 'pro' }).success
    ).toBe(false);
    expect(
      UpdateUserProfileSchema.safeParse({ hrRest: 120, hrMax: 120 }).success
    ).toBe(false);

    expect(
      DeleteUserResponseSchema.safeParse({
        deleted: true,
        deletionScheduledAt: NOW_UTC,
        purgeAfterAt: NOW_UTC,
      }).success
    ).toBe(true);
  });

  it('validates exercise DTOs, empty query coercion, strict create, and partial update', () => {
    const parsedQuery = ExerciseListQuerySchema.parse({
      q: '',
      muscle: '',
      equipment: '',
      category: '',
      includeArchived: 'false',
    });
    expect(parsedQuery).toEqual({
      q: undefined,
      muscle: undefined,
      equipment: undefined,
      category: undefined,
      includeArchived: false,
    });

    expect(ExerciseRecordSchema.safeParse(validExerciseRecord).success).toBe(
      true
    );

    const validCustom = {
      nameZh: '自定义哑铃推',
      nameEn: 'Custom DB Press',
      category: 'push',
      equipment: 'dumbbell',
      mechanics: 'compound',
      weightMode: 'per_hand',
      primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
      secondaryMuscles: [{ muscleId: 'triceps', weight: 0.4 }],
    };
    expect(CreateCustomExerciseSchema.safeParse(validCustom).success).toBe(
      true
    );
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        id: UUID_EX,
      }).success
    ).toBe(false);
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        slug: 'barbell_bench_press',
      }).success
    ).toBe(false);
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        ownerUserId: null,
      }).success
    ).toBe(false);
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        primaryMuscles: [
          { muscleId: 'chest', weight: 1.0 },
          { muscleId: 'front_delts', weight: 1.0 },
          { muscleId: 'triceps', weight: 1.0 },
          { muscleId: 'abs', weight: 1.0 },
        ],
      }).success
    ).toBe(false);

    expect(
      UpdateCustomExerciseSchema.safeParse({ isArchived: true }).success
    ).toBe(true);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }],
        secondaryMuscles: [{ muscleId: 'chest', weight: 0.4 }],
      }).success
    ).toBe(false);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        weightMode: 'assisted',
        bodyweightFactor: 0,
      }).success
    ).toBe(false);
  });

  it('validates template DTOs with slug or UUID and rep range checks', () => {
    expect(
      TemplateExerciseInputSchema.safeParse({
        exerciseId: 'barbell_back_squat',
        orderIndex: 0,
        targetRepMin: 5,
        targetRepMax: 8,
      }).success
    ).toBe(true);
    expect(
      TemplateExerciseInputSchema.safeParse({
        exerciseId: UUID_EX,
        orderIndex: 1,
        targetRepMin: 10,
        targetRepMax: 6,
      }).success
    ).toBe(false);

    expect(
      CreateTemplateSchema.safeParse({
        name: '腿日 A',
        exercises: [{ exerciseId: 'barbell_back_squat', orderIndex: 0 }],
      }).success
    ).toBe(true);
    expect(
      UpdateTemplateSchema.safeParse({ name: '腿日 A+' }).success
    ).toBe(true);
    expect(
      TemplateRecordSchema.safeParse({
        id: UUID_TEMPLATE,
        userId: UUID_USER,
        name: '腿日 A',
        description: null,
        targetType: 'hybrid',
        sortOrder: 0,
        exercises: [
          {
            id: UUID_SET,
            exerciseId: UUID_EX,
            exerciseSlug: 'barbell_back_squat',
            orderIndex: 0,
            supersetGroupId: null,
            targetSets: 4,
            targetRepMin: 5,
            targetRepMax: 8,
            restSec: 180,
            notes: null,
          },
        ],
        createdAt: NOW_UTC,
        updatedAt: NOW_UTC,
      }).success
    ).toBe(true);
  });

  it('validates sync envelope, request, result item, and response', () => {
    expect(
      SyncMutationsEnvelopeSchema.safeParse({
        mutations: [{ bad: true }],
      }).success
    ).toBe(true);

    expect(
      SyncMutationsRequestSchema.safeParse({
        mutations: [
          {
            kind: 'delete_session',
            mutationId: 'm-1',
            clientUpdatedAt: NOW_OFFSET,
            payload: { clientId: 'sess-1' },
          },
        ],
      }).success
    ).toBe(true);

    expect(
      SyncMutationResultItemSchema.safeParse({
        mutationId: 'm-1',
        status: 'rejected',
        errorCode: 'INVALID_PAYLOAD',
        errorMessage: 'bad item',
      }).success
    ).toBe(true);

    expect(
      SyncMutationsResponseSchema.safeParse({
        results: [
          {
            mutationId: 'm-1',
            status: 'accepted',
            clientId: 'sess-1',
            serverId: UUID_SESSION,
          },
        ],
        dailyLoadDelta: [validDailyLoadRow],
        newPRs: [validPersonalRecord],
      }).success
    ).toBe(true);
  });

  it('validates session pagination limit coercion/rejection, details, and cardio dedup DTOs', () => {
    expect(SessionListQuerySchema.parse({}).limit).toBe(20);
    expect(SessionListQuerySchema.parse({ limit: '' }).limit).toBe(20);
    expect(SessionListQuerySchema.parse({ limit: '25' }).limit).toBe(25);
    for (const badLimit of ['0', '101', '20.5', '1e2', 'abc', -1]) {
      expect(
        SessionListQuerySchema.safeParse({ limit: badLimit }).success,
        `Should reject limit=${String(badLimit)}`
      ).toBe(false);
    }

    expect(SessionSummarySchema.safeParse(validSessionSummary).success).toBe(
      true
    );
    expect(
      SessionDetailSchema.safeParse({
        ...validSessionSummary,
        bodyweightSnapshotKg: 75,
        muscleFatigue: { quads: 65.5, glutes: 42 },
        notes: '状态很好',
        clientUpdatedAt: NOW_OFFSET,
        strengthSets: [validStrengthSetRecord],
        cardioMetrics: null,
        prs: [validPersonalRecord],
      }).success
    ).toBe(true);

    expect(
      CardioDuplicateCheckRequestSchema.safeParse({
        source: 'fit_file',
        externalId: 'sha256:abc',
        sportSubtype: 'run',
        startedAt: NOW_OFFSET,
        durationSec: 1800,
        hasHr: true,
        hasPolyline: true,
        hrSampleCount: 1800,
      }).success
    ).toBe(true);
    expect(
      CardioDuplicateCheckResponseSchema.safeParse({
        hasDuplicate: true,
        exactMatch: null,
        fuzzyMatches: [
          {
            sessionId: UUID_SESSION_2,
            title: '晨跑',
            source: 'manual',
            externalId: null,
            sportSubtype: 'run',
            startedAt: NOW_OFFSET,
            durationSec: 1810,
            matchType: 'fuzzy',
            startDiffSec: 30,
            durationDiffRatio: 0.0055,
            recommendedWinner: 'candidate',
            reason: 'fit_file outranks manual',
          },
        ],
        recommendation: 'merge_prefer_candidate',
      }).success
    ).toBe(true);
    expect(MarkHealthKitExportedSchema.safeParse({}).success).toBe(true);
    expect(
      UndoMergeResponseSchema.safeParse({
        restoredWinnerSessionId: UUID_SESSION,
        restoredLoserSessionId: UUID_SESSION_2,
        dailyLoadDelta: [validDailyLoadRow],
      }).success
    ).toBe(true);
  });

  it('validates all insights DTOs against science-engine output shapes', () => {
    expect(TodayInsightsQuerySchema.parse({ view: '' }).view).toBe('combined');
    expect(LoadSeriesQuerySchema.parse({ range: '' }).range).toBe('28d');
    expect(MuscleVolumeQuerySchema.parse({ week: '' }).week).toBe('current');
    expect(
      MuscleVolumeQuerySchema.safeParse({ week: '2026-W52' }).success
    ).toBe(true);
    expect(
      MuscleVolumeQuerySchema.safeParse({ week: '2026-12-31' }).success
    ).toBe(true);
    expect(ExerciseTrendQuerySchema.parse({ range: '' }).range).toBe('90d');

    const recoveryByMuscle = Object.fromEntries(
      MUSCLE_IDS.map((muscleId) => [
        muscleId,
        {
          muscleId,
          residualFatigue: 10,
          recoveryPct: 90,
          hoursToReady90: 0,
          band: {
            id: 'ready',
            labelZh: '已就绪',
            labelEn: 'Ready',
            colorDark: '#CCFF00',
            colorLight: '#16A34A',
            adviceZh: '可高强度训练',
          },
          topContributors: [],
        },
      ])
    );

    expect(
      TodayInsightsResponseSchema.safeParse({
        localDate: '2026-12-31',
        view: 'combined',
        acwr: {
          atl: 78.2,
          ctl: 60.4,
          rawAcwr: 1.29,
          acwrDisplay: 1.29,
          status: 'optimal',
          daysSinceFirstWorkout: 30,
        },
        recoveryByMuscle,
        activeWarnings: [
          {
            ruleId: 'INT_05_SAME_DAY_DOUBLE',
            severity: 'info',
            titleZh: '同日双练提示',
            adviceZh: '建议间隔 6 小时以上',
            evidence: { gapHours: 4, highIntensity: true },
          },
        ],
        weeklySummary: {
          weekStart: '2026-12-28',
          weekEnd: '2027-01-03',
          strengthSessions: 3,
          cardioSessions: 2,
          strengthLoadAu: 240,
          cardioLoadAu: 180,
          totalLoadAu: 420,
          cardioDistanceM: 15000,
        },
        pendingCardioCount: 1,
        pendingCardioSessions: [validSessionSummary],
      }).success
    ).toBe(true);

    expect(
      LoadSeriesResponseSchema.safeParse({
        range: '28d',
        limitedByFreeTier: false,
        series: [
          {
            ...validDailyLoadRow,
            strengthLoadAu: 60,
            cardioLoadAu: 35.5,
            restingHr: 52,
            hrvSdnnMs: 68.4,
            activeWarnings: [],
          },
        ],
      }).success
    ).toBe(true);

    const volumeItems = MUSCLE_IDS.map((muscleId) => ({
      muscleId,
      strengthEffectiveSets: 8,
      cardioEquivSets: 1.5,
      totalEquivSets: 9.5,
      mev: 6,
      mavMin: 10,
      mavMax: 16,
      mrv: 20,
      zoneStatus: 'building' as const,
      formulaId: 'CARDIO_EQUIV_SETS_V1' as const,
      topContributors: [],
    }));
    expect(
      MuscleVolumeResponseSchema.safeParse({
        weekStart: '2026-12-28',
        weekEnd: '2027-01-03',
        items: volumeItems,
      }).success
    ).toBe(true);
    expect(
      MuscleVolumeResponseSchema.safeParse({
        weekStart: '2026-12-28',
        weekEnd: '2027-01-03',
        items: volumeItems.slice(0, 17),
      }).success
    ).toBe(false);

    // Sparse axisScores matching science-engine RadarResult
    expect(
      HexagonInsightsResponseSchema.safeParse({
        radar: {
          axisScores: {
            upper_push: 72,
            lower_strength: 68,
            aerobic_speed: 60,
          },
          unlockedAxes: ['upper_push', 'lower_strength', 'aerobic_speed'],
          missingAxes: ['upper_pull', 'core_functional', 'aerobic_endurance'],
          strengthAvg: 70,
          cardioAvg: 60,
          gap: 10,
          balanceModifier: 0,
          totalScore: 65,
          tier: {
            id: 'gold',
            nameZh: '黄金',
            nameEn: 'Gold',
            minScore: 55,
            maxScore: 70,
            descriptionZh: '进阶混合训练者',
          },
          isProvisional: true,
          isEligibleForHybridTier: false,
          strongestAxis: 'upper_push',
          weakestAxis: 'aerobic_speed',
          statusMessageZh: '再解锁 3 项维度',
        },
        imbalanceDiagnosisZh: '力量略高于有氧',
        promotionTargets: [
          {
            axis: 'aerobic_speed',
            currentScore: 60,
            targetTier: 'platinum',
            actionZh: '提升 5km 配速至 22:30',
            deltaValue: 45,
            unit: 'sec',
          },
        ],
        updatedAt: NOW_UTC,
      }).success
    ).toBe(true);

    expect(
      ExerciseTrendResponseSchema.safeParse({
        exercise: validExerciseRecord,
        range: '1M',
        points: [
          {
            localDate: '2026-12-31',
            sessionId: UUID_SESSION,
            bestE1rmKg: 116.7,
            maxWeightKg: 100,
            sessionVolumeKg: 500,
            sets: [validStrengthSetRecord],
          },
        ],
        currentPrs: [validPersonalRecord],
      }).success
    ).toBe(true);

    expect(PersonalRecordSchema.safeParse(validPersonalRecord).success).toBe(
      true
    );
    expect(
      PrArchiveResponseSchema.safeParse({
        current: [validPersonalRecord],
        history: [validPersonalRecord],
      }).success
    ).toBe(true);
  });

  it('validates body logs, export, and privacy-hardened analytics DTOs', () => {
    expect(BodyLogsQuerySchema.parse({ range: '' }).range).toBe('90d');
    expect(
      BodyLogRecordSchema.safeParse({
        id: UUID_BODY,
        userId: UUID_USER,
        localDate: '2026-12-31',
        weightKg: 75,
        weight7dMaKg: 74.8,
        bodyFatPct: 14.5,
        leanMassKg: 64.1,
        proteinGrams: 135,
        proteinStatus: 'target',
        source: 'manual',
        clientUpdatedAt: NOW_OFFSET,
        updatedAt: NOW_UTC,
      }).success
    ).toBe(true);
    expect(ExportQuerySchema.parse({ format: '' }).format).toBe('json');

    // Valid PRD cardio_imported event with has_hr and has_gps MUST pass
    const validCardioEvent = {
      eventName: 'cardio_imported',
      occurredAt: NOW_UTC,
      properties: {
        source: 'healthkit',
        has_hr: true,
        has_gps: true,
      },
    };
    expect(AnalyticsEventInputSchema.safeParse(validCardioEvent).success).toBe(
      true
    );
    expect(
      AnalyticsEventsBatchRequestSchema.safeParse(validCardioEvent).success
    ).toBe(true);
    expect(
      AnalyticsEventsBatchRequestSchema.safeParse({
        events: [validCardioEvent],
      }).success
    ).toBe(true);
    expect(
      AnalyticsEventsResponseSchema.safeParse({ accepted: 1 }).success
    ).toBe(true);

    // Reject unknown event name
    expect(
      AnalyticsEventInputSchema.safeParse({
        ...validCardioEvent,
        eventName: 'unknown_event',
      }).success
    ).toBe(false);

    // Reject nested object/array
    expect(
      AnalyticsEventInputSchema.safeParse({
        ...validCardioEvent,
        properties: { nested: { a: 1 } },
      }).success
    ).toBe(false);

    // Reject forbidden PII/HealthKit/GPS keys
    for (const badKey of [
      'phone',
      'email',
      'hr_samples',
      'avg_hr',
      'route_polyline',
      'gps',
      'apple_sub',
      'token',
    ]) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          ...validCardioEvent,
          properties: { [badKey]: 'x' },
        }).success,
        `Should reject forbidden key ${badKey}`
      ).toBe(false);
    }

    // Reject phone/email embedded in otherwise harmless property values
    for (const badVal of [
      '+8613800138000',
      '13800138000',
      'user@example.com',
    ]) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          ...validCardioEvent,
          properties: { label: badVal },
        }).success,
        `Should reject PII value ${badVal}`
      ).toBe(false);
    }

    // Reject > 20 keys
    const tooManyKeys = Object.fromEntries(
      Array.from({ length: 21 }, (_, idx) => [`k${idx}`, idx])
    );
    expect(
      AnalyticsEventInputSchema.safeParse({
        ...validCardioEvent,
        properties: tooManyKeys,
      }).success
    ).toBe(false);
  });

  it('Iteration 2 regressions: QueryBoolSchema, avatarUrl, IANA timezone, and whitespace guards', () => {
    expect(QueryBoolSchema.parse('true')).toBe(true);
    expect(QueryBoolSchema.parse('false')).toBe(false);
    expect(QueryBoolSchema.parse(true)).toBe(true);
    expect(QueryBoolSchema.parse(false)).toBe(false);
    expect(QueryBoolSchema.safeParse('').success).toBe(false);
    expect(QueryBoolSchema.safeParse(null).success).toBe(false);
    expect(QueryBoolSchema.safeParse('yes').success).toBe(false);

    expect(
      ExerciseListQuerySchema.parse({ includeArchived: '' }).includeArchived
    ).toBeUndefined();
    expect(
      ExerciseListQuerySchema.parse({ includeArchived: null }).includeArchived
    ).toBeUndefined();
    expect(
      ExerciseListQuerySchema.parse({ includeArchived: 'true' }).includeArchived
    ).toBe(true);
    expect(
      ExerciseListQuerySchema.parse({ includeArchived: 'false' })
        .includeArchived
    ).toBe(false);
    expect(
      ExerciseListQuerySchema.safeParse({ includeArchived: 'yes' }).success
    ).toBe(false);

    // avatarUrl protocol & length checks
    for (const okUrl of [
      'https://cdn.example.com/avatar.png',
      'http://localhost:3000/avatar.png',
      null,
    ]) {
      expect(
        UpdateUserProfileSchema.safeParse({ avatarUrl: okUrl }).success
      ).toBe(true);
      expect(
        UserProfileSchema.safeParse({ ...validUserProfile, avatarUrl: okUrl })
          .success
      ).toBe(true);
    }
    for (const badUrl of [
      'javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)>',
      'file:///etc/passwd',
      'vbscript:msgbox(1)',
      'ftp://example.com/a.png',
      `https://example.com/${'a'.repeat(2048)}`,
    ]) {
      expect(
        UpdateUserProfileSchema.safeParse({ avatarUrl: badUrl }).success,
        `UpdateUserProfileSchema should reject avatarUrl=${badUrl.slice(0, 40)}`
      ).toBe(false);
      expect(
        UserProfileSchema.safeParse({ ...validUserProfile, avatarUrl: badUrl })
          .success,
        `UserProfileSchema should reject avatarUrl=${badUrl.slice(0, 40)}`
      ).toBe(false);
    }

    // IANA timezone & UserProfile hrMax > hrRest
    expect(isValidIanaTimezone('Asia/Shanghai')).toBe(true);
    expect(isValidIanaTimezone('UTC')).toBe(true);
    expect(isValidIanaTimezone('America/New_York')).toBe(true);
    expect(isValidIanaTimezone('Not/A_Timezone')).toBe(false);
    expect(isValidIanaTimezone('Mars/Olympus')).toBe(false);
    expect(
      UpdateUserProfileSchema.parse({ timezone: ' Asia/Shanghai ' }).timezone
    ).toBe('Asia/Shanghai');
    for (const badTz of ['Not/A_Timezone', 'Mars/Olympus', '   ', '']) {
      expect(
        UpdateUserProfileSchema.safeParse({ timezone: badTz }).success
      ).toBe(false);
      expect(
        UserProfileSchema.safeParse({ ...validUserProfile, timezone: badTz })
          .success
      ).toBe(false);
    }
    expect(
      UserProfileSchema.safeParse({
        ...validUserProfile,
        hrRest: 120,
        hrMax: 120,
      }).success
    ).toBe(false);

    // Whitespace-only guards
    expect(RefreshRequestSchema.safeParse({ refreshToken: '   ' }).success).toBe(
      false
    );
    expect(LogoutRequestSchema.safeParse({ refreshToken: '   ' }).success).toBe(
      false
    );
    expect(
      AppleAuthRequestSchema.safeParse({ identityToken: '   ' }).success
    ).toBe(false);
    expect(SessionListQuerySchema.parse({ cursor: '' }).cursor).toBeUndefined();
    expect(SessionListQuerySchema.safeParse({ cursor: '   ' }).success).toBe(
      false
    );
    expect(
      SyncMutationSchema.safeParse({
        kind: 'delete_session',
        mutationId: '   ',
        clientUpdatedAt: NOW_OFFSET,
        payload: { clientId: 'sess-1' },
      }).success
    ).toBe(false);
    expect(
      SyncMutationSchema.safeParse({
        kind: 'delete_session',
        mutationId: 'm-1',
        clientUpdatedAt: NOW_OFFSET,
        payload: { clientId: '   ' },
      }).success
    ).toBe(false);
  });

  it('Iteration 2 regressions: hardened exercise, PATCH, cardio, profile, template, volume & PR invariants', () => {
    const validCustom = {
      nameZh: '单臂绳索推',
      nameEn: 'Single-Arm Cable Press',
      category: 'push' as const,
      equipment: 'cable' as const,
      mechanics: 'compound' as const,
      isUnilateral: true,
      weightMode: 'per_hand' as const,
      bodyweightFactor: 0,
      primaryMuscles: [{ muscleId: 'chest' as const, weight: 1.0 as const }],
      secondaryMuscles: [{ muscleId: 'triceps' as const, weight: 0.4 }],
    };
    expect(CreateCustomExerciseSchema.safeParse(validCustom).success).toBe(
      true
    );
    // radarAxis null + radarBenchmarkRatio
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        radarAxis: null,
        radarBenchmarkRatio: 1.2,
      }).success
    ).toBe(false);
    expect(
      ExerciseRecordSchema.safeParse({
        ...validExerciseRecord,
        radarAxis: null,
        radarBenchmarkRatio: 1.2,
      }).success
    ).toBe(false);
    // total/per_hand with bodyweightFactor > 0
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        weightMode: 'total',
        bodyweightFactor: 0.5,
      }).success
    ).toBe(false);
    expect(
      ExerciseRecordSchema.safeParse({
        ...validExerciseRecord,
        weightMode: 'per_hand',
        equipment: 'dumbbell',
        bodyweightFactor: 0.2,
      }).success
    ).toBe(false);
    // per_hand restricted equipment
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        equipment: 'barbell',
      }).success
    ).toBe(false);
    expect(
      CreateCustomExerciseSchema.safeParse({
        ...validCustom,
        equipment: 'cable',
        isUnilateral: false,
      }).success
    ).toBe(false);
    expect(
      ExerciseRecordSchema.safeParse({
        ...validExerciseRecord,
        equipment: 'barbell',
        weightMode: 'per_hand',
      }).success
    ).toBe(false);

    // UpdateCustomExerciseSchema D-4 single-array duplicate checks + pair checks
    expect(
      UpdateCustomExerciseSchema.safeParse({
        primaryMuscles: [
          { muscleId: 'chest', weight: 1.0 },
          { muscleId: 'chest', weight: 1.0 },
        ],
      }).success
    ).toBe(false);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        secondaryMuscles: [
          { muscleId: 'triceps', weight: 0.3 },
          { muscleId: 'triceps', weight: 0.4 },
        ],
      }).success
    ).toBe(false);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        weightMode: 'total',
        bodyweightFactor: 0.4,
      }).success
    ).toBe(false);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        radarAxis: null,
        radarBenchmarkRatio: 1.1,
      }).success
    ).toBe(false);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        weightMode: 'per_hand',
        equipment: 'cable',
        isUnilateral: false,
      }).success
    ).toBe(false);
    expect(
      UpdateCustomExerciseSchema.safeParse({
        weightMode: 'per_hand',
        equipment: 'cable',
        isUnilateral: true,
      }).success
    ).toBe(true);

    // UTF-8 byte counter & polyline cap
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('中')).toBe(3);
    expect(utf8ByteLength('🏃')).toBe(4);

    const baseCardio = {
      clientId: 'cardio-reg',
      title: 'Tempo Run',
      sportSubtype: 'run' as const,
      startedAt: NOW_OFFSET,
      endedAt: '2026-12-31T20:45:00+08:00',
      durationMin: 45,
    };
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        avgCadence: 0,
        avgHr: 155,
        maxHr: 175,
        routePolyline: '中'.repeat(5461),
      }).success
    ).toBe(true);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        routePolyline: '中'.repeat(5462),
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        avgHr: 155.5,
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        avgHr: 175,
        maxHr: 160,
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        startedAt: 'not-iso',
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        endedAt: '2026-12-31T19:00:00+08:00',
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        splits: [
          { km: 1, distanceM: 1000, durationSec: 280, paceSecPerKm: 280 },
          { km: 1, distanceM: 1000, durationSec: 285, paceSecPerKm: 285 },
        ],
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        splits: Array.from({ length: 501 }, (_, idx) => ({
          km: idx + 1,
          distanceM: 1000,
          durationSec: 300,
          paceSecPerKm: 300,
        })),
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        hrSamples: Array.from({ length: 86401 }, () => ({
          hr: 140,
          durationSec: 1,
        })),
      }).success
    ).toBe(false);
    expect(
      CardioMetricsRecordSchema.safeParse({
        distanceM: 10000,
        elevationGainM: 50,
        avgHr: 155,
        maxHr: 175,
        avgPaceSecPerKm: 300,
        avgCadence: 0,
        caloriesKcal: 600,
        trimpScore: 80,
        efficiencyFactor: 1.3,
        estimatedVdot: 42,
        hrZonesSec: { z1: 100, z2: 200, z3: 300, z4: 100, z5: 0 },
        splits: null,
        routePolyline: '中'.repeat(5462),
      }).success
    ).toBe(false);

    // Strength session ISO timestamps & ordering
    const baseStrength = {
      clientId: 'str-reg',
      title: 'Upper',
      startedAt: NOW_OFFSET,
      endedAt: '2026-12-31T21:00:00+08:00',
      durationMin: 60,
      sets: [
        {
          exerciseId: 'barbell_bench_press',
          setIndex: 1,
          setType: 'working' as const,
          weightInputKg: 80,
          reps: 5,
        },
      ],
    };
    expect(
      StrengthSessionInputSchema.safeParse({
        ...baseStrength,
        startedAt: 'garbage',
      }).success
    ).toBe(false);
    expect(
      StrengthSessionInputSchema.safeParse({
        ...baseStrength,
        endedAt: '2026-12-31T19:00:00+08:00',
      }).success
    ).toBe(false);

    // UserPhysiologyProfileSchema
    expect(
      UserPhysiologyProfileSchema.safeParse({
        sex: 'male',
        bodyweightKg: 75,
        hrRest: 52,
        hrMax: 190,
        thresholdPaceSecPerKm: 270,
      }).success
    ).toBe(true);
    expect(
      UserPhysiologyProfileSchema.safeParse({
        sex: 'male',
        bodyweightKg: 75,
        hrRest: 52,
        hrMax: 190,
        thresholdPaceSecPerKm: 0.5,
      }).success
    ).toBe(false);
    expect(
      UserPhysiologyProfileSchema.safeParse({
        sex: 'male',
        bodyweightKg: 75,
        hrRest: 120,
        hrMax: 120,
      }).success
    ).toBe(false);

    // ISO week validation
    expect(isValidIsoWeek('2026-W53')).toBe(true);
    expect(isValidIsoWeek('2020-W53')).toBe(true);
    expect(isValidIsoWeek('2025-W53')).toBe(false);
    expect(isValidIsoWeek('2023-W53')).toBe(false);
    expect(isValidIsoWeek('2000-W53')).toBe(false);
    expect(isValidIsoWeek('2026-W00')).toBe(false);
    expect(isValidIsoWeek('2026-W54')).toBe(false);
    expect(MuscleVolumeQuerySchema.safeParse({ week: '2025-W53' }).success).toBe(
      false
    );
    expect(MuscleVolumeQuerySchema.safeParse({ week: '2026-W53' }).success).toBe(
      true
    );

    // MuscleVolumeResponseSchema unique 18 muscleIds
    const duplicateChestItems = Array.from({ length: 18 }, () => ({
      muscleId: 'chest' as const,
      strengthEffectiveSets: 8,
      cardioEquivSets: 0,
      totalEquivSets: 8,
      mev: 6,
      mavMin: 10,
      mavMax: 16,
      mrv: 20,
      zoneStatus: 'building' as const,
      formulaId: 'CARDIO_EQUIV_SETS_V1' as const,
      topContributors: [],
    }));
    expect(
      MuscleVolumeResponseSchema.safeParse({
        weekStart: '2026-12-28',
        weekEnd: '2027-01-03',
        items: duplicateChestItems,
      }).success
    ).toBe(false);

    // PersonalRecordSchema value > 0 & exerciseId <-> recordType consistency
    expect(
      PersonalRecordSchema.safeParse({ ...validPersonalRecord, value: 0 })
        .success
    ).toBe(false);
    for (const sType of ['e1rm', 'max_weight', 'session_volume'] as const) {
      expect(
        PersonalRecordSchema.safeParse({
          ...validPersonalRecord,
          recordType: sType,
          exerciseId: null,
        }).success
      ).toBe(false);
    }
    for (const cType of [
      'cardio_5k',
      'cardio_10k',
      'cardio_half',
      'cardio_ef',
    ] as const) {
      expect(
        PersonalRecordSchema.safeParse({
          ...validPersonalRecord,
          recordType: cType,
          exerciseId: null,
        }).success
      ).toBe(true);
      expect(
        PersonalRecordSchema.safeParse({
          ...validPersonalRecord,
          recordType: cType,
          exerciseId: UUID_EX,
        }).success
      ).toBe(false);
    }

    // Template duplicate orderIndex rejection
    expect(
      CreateTemplateSchema.safeParse({
        name: 'Dup Order',
        exercises: [
          { exerciseId: 'barbell_back_squat', orderIndex: 0 },
          { exerciseId: 'barbell_bench_press', orderIndex: 0 },
        ],
      }).success
    ).toBe(false);
    expect(
      UpdateTemplateSchema.safeParse({
        exercises: [
          { exerciseId: 'barbell_back_squat', orderIndex: 1 },
          { exerciseId: 'barbell_bench_press', orderIndex: 1 },
        ],
      }).success
    ).toBe(false);
  });

  it('Iteration 3 pivot: closed per-event strict analytics allowlist rejects all denylist bypasses & free-form strings', () => {
    // Exhaustive coverage of all 11 PRD §5.3 events
    expect(ANALYTICS_EVENT_NAMES).toHaveLength(11);
    expect(Object.keys(ANALYTICS_EVENT_PROPERTIES_SCHEMAS).sort()).toEqual(
      [...ANALYTICS_EVENT_NAMES].sort()
    );

    const zeroArgEvents = [
      'onboarding_completed',
      'healthkit_permission_result',
      'workout_started',
      'muscle_detail_opened',
      'interference_warning_viewed',
      'traceability_drawer_opened',
      'hexagon_card_viewed',
      'body_nutrition_logged',
    ] as const;

    for (const eventName of zeroArgEvents) {
      const parsed = AnalyticsEventInputSchema.safeParse({
        eventName,
        occurredAt: NOW_UTC,
      });
      expect(parsed.success, `${eventName} should default properties to {}`).toBe(
        true
      );
      if (parsed.success) {
        expect(parsed.data.properties).toEqual({});
      }
    }

    const validPerEventPayloads = [
      {
        eventName: 'onboarding_completed',
        occurredAt: NOW_UTC,
        properties: { skipped_healthkit: false, has_physiology_profile: true },
      },
      {
        eventName: 'healthkit_permission_result',
        occurredAt: NOW_UTC,
        properties: { granted: true, status: 'granted', write_enabled: false },
      },
      {
        eventName: 'workout_started',
        occurredAt: NOW_UTC,
        properties: {
          type: 'strength',
          from_template: true,
          is_offline_created: false,
          sport_subtype: 'swim',
        },
      },
      {
        eventName: 'workout_completed',
        occurredAt: NOW_UTC,
        properties: {
          type: 'strength',
          duration_min: 55,
          is_offline_created: true,
          pr_count: 2,
        },
      },
      {
        eventName: 'workout_completed',
        occurredAt: NOW_UTC,
        properties: {
          type: 'cardio',
          duration_min: 0,
          is_offline_created: false,
          pr_count: 0,
        },
      },
      {
        eventName: 'workout_completed',
        occurredAt: NOW_UTC,
        properties: {
          type: 'cardio',
          duration_min: 1440,
          is_offline_created: false,
          pr_count: 500,
        },
      },
      ...(
        ['healthkit', 'fit', 'gpx', 'manual', 'fit_file', 'gpx_file'] as const
      ).map((source) => ({
        eventName: 'cardio_imported',
        occurredAt: NOW_UTC,
        properties: {
          source,
          has_hr: true,
          has_gps: true,
          sport_subtype: 'run',
          is_duplicate: false,
          is_merged: false,
        },
      })),
      {
        eventName: 'muscle_detail_opened',
        occurredAt: NOW_UTC,
        properties: { muscle_id: 'quads', view: 'combined' },
      },
      {
        eventName: 'interference_warning_viewed',
        occurredAt: NOW_UTC,
        properties: {
          rule_id: 'INT_01_LEG_HI_RUN',
          severity: 'caution',
          screen: 'today',
        },
      },
      {
        eventName: 'traceability_drawer_opened',
        occurredAt: NOW_UTC,
        properties: { metric_type: 'muscle_recovery', screen: 'heatmap' },
      },
      {
        eventName: 'hexagon_card_viewed',
        occurredAt: NOW_UTC,
        properties: { is_provisional: true, unlocked_axes_count: 4, tier: 'gold' },
      },
      {
        eventName: 'poster_exported',
        occurredAt: NOW_UTC,
        properties: {
          poster_type: 'hybrid_recap',
          skin: 'cyber_dark',
          ratio: '3:4',
          watermark_enabled: true,
          text_color: 'lime',
          action: 'share',
        },
      },
      // No false positive on has_weight / protein_status!
      {
        eventName: 'body_nutrition_logged',
        occurredAt: NOW_UTC,
        properties: {
          has_weight: true,
          has_body_fat: false,
          has_protein_grams: true,
          protein_status: 'target',
          source: 'manual',
        },
      },
    ];

    for (const payload of validPerEventPayloads) {
      expect(
        AnalyticsEventInputSchema.safeParse(payload).success,
        `Valid payload for ${payload.eventName} must pass`
      ).toBe(true);
      expect(
        AnalyticsPropertiesSchema.safeParse(payload.properties).success,
        `AnalyticsPropertiesSchema must accept valid ${payload.eventName} properties`
      ).toBe(true);
    }

    // Batch wrapper accepts valid array and rejects extra top-level keys
    const validCardio = {
      eventName: 'cardio_imported',
      occurredAt: NOW_UTC,
      properties: { source: 'fit', has_hr: true, has_gps: true },
    };
    expect(
      AnalyticsEventsBatchRequestSchema.safeParse({ events: [validCardio] })
        .success
    ).toBe(true);
    expect(
      AnalyticsEventsBatchRequestSchema.safeParse({
        events: [validCardio],
        phone: '+8613800138000',
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        ...validCardio,
        phone: '+8613800138000',
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        ...validCardio,
        userId: UUID_USER,
      }).success
    ).toBe(false);

    // Reject unknown event name
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'arbitrary_event',
        occurredAt: NOW_UTC,
        properties: {},
      }).success
    ).toBe(false);

    // Reject ALL C1/R2/R3/C3 key bypass classes on both event & properties schemas
    const bypassKeys = [
      'p.h.o.n.e',
      'p_h_o_n_e',
      'body_mass_kg',
      'bodyMassKg',
      'phonenumber',
      'userphone',
      'useremail',
      'e.m.a.i.l',
      'hr_samples',
      'avg_hr',
      'hr1',
      'h_r',
      'h_r_v',
      'hrv_ms',
      'hk_workout_id',
      'route_polyline',
      'account_id',
      'openid',
      'unionid',
      'imei',
      'idfv',
      'rmssd',
      'spo2',
      'bw_kg',
      'ｐｈｏｎｅ',
      '   ',
      'user email',
      'ph\u200bone',
      'key\n',
      '...',
      'user_id',
      'gps_lat',
      'label',
      'note',
    ];
    for (const badKey of bypassKeys) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'onboarding_completed',
          occurredAt: NOW_UTC,
          properties: { [badKey]: 'x' },
        }).success,
        `Event schema must reject unknown/bypass key ${JSON.stringify(badKey)}`
      ).toBe(false);
      expect(
        AnalyticsPropertiesSchema.safeParse({ [badKey]: 'x' }).success,
        `AnalyticsPropertiesSchema must reject key ${JSON.stringify(badKey)}`
      ).toBe(false);
    }

    // Reject non-boolean flags
    for (const badBool of ['true', 'false', '120', 1, 0, 145, null]) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'cardio_imported',
          occurredAt: NOW_UTC,
          properties: { source: 'healthkit', has_hr: badBool, has_gps: true },
        }).success
      ).toBe(false);
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'cardio_imported',
          occurredAt: NOW_UTC,
          properties: { source: 'healthkit', has_hr: true, has_gps: badBool },
        }).success
      ).toBe(false);
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'workout_completed',
          occurredAt: NOW_UTC,
          properties: {
            type: 'strength',
            duration_min: 30,
            is_offline_created: badBool,
            pr_count: 1,
          },
        }).success
      ).toBe(false);
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'poster_exported',
          occurredAt: NOW_UTC,
          properties: {
            poster_type: 'strength_session',
            skin: 'cyber_dark',
            ratio: '3:4',
            watermark_enabled: badBool,
          },
        }).success
      ).toBe(false);
    }

    // Reject PII/email/phone/GPS/JWT shoved into closed enum fields
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'cardio_imported',
        occurredAt: NOW_UTC,
        properties: { source: 'a@b.com', has_hr: true, has_gps: false },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'cardio_imported',
        occurredAt: NOW_UTC,
        properties: {
          source: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc',
          has_hr: true,
          has_gps: false,
        },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'hexagon_card_viewed',
        occurredAt: NOW_UTC,
        properties: { tier: '13800138000' },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'muscle_detail_opened',
        occurredAt: NOW_UTC,
        properties: { muscle_id: '39.9042,116.4074' },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'traceability_drawer_opened',
        occurredAt: NOW_UTC,
        properties: { screen: '邮箱：a@b.com' },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'body_nutrition_logged',
        occurredAt: NOW_UTC,
        properties: { protein_status: '138.0013.8000' },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'workout_started',
        occurredAt: NOW_UTC,
        properties: { type: '39.9042 116.4074' },
      }).success
    ).toBe(false);

    // Missing required properties / fields on mandatory-property events
    for (const requiredEvent of [
      'workout_completed',
      'cardio_imported',
      'poster_exported',
    ] as const) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: requiredEvent,
          occurredAt: NOW_UTC,
        }).success,
        `${requiredEvent} must require properties`
      ).toBe(false);
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: requiredEvent,
          occurredAt: NOW_UTC,
          properties: {},
        }).success,
        `${requiredEvent} must reject empty properties`
      ).toBe(false);
    }

    // Out-of-range / non-finite / non-integer numeric bounds
    for (const badDuration of [-1, 1441, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'workout_completed',
          occurredAt: NOW_UTC,
          properties: {
            type: 'strength',
            duration_min: badDuration,
            is_offline_created: false,
            pr_count: 0,
          },
        }).success
      ).toBe(false);
    }
    for (const badPrCount of [-1, 501, 1.5, Number.NaN]) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'workout_completed',
          occurredAt: NOW_UTC,
          properties: {
            type: 'strength',
            duration_min: 30,
            is_offline_created: false,
            pr_count: badPrCount,
          },
        }).success
      ).toBe(false);
    }
    for (const badAxes of [-1, 7, 2.5, Number.NaN]) {
      expect(
        AnalyticsEventInputSchema.safeParse({
          eventName: 'hexagon_card_viewed',
          occurredAt: NOW_UTC,
          properties: { unlocked_axes_count: badAxes },
        }).success
      ).toBe(false);
    }

    // Cross-event property mixing rejected
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'workout_completed',
        occurredAt: NOW_UTC,
        properties: {
          type: 'strength',
          duration_min: 30,
          is_offline_created: false,
          pr_count: 0,
          has_hr: true,
        },
      }).success
    ).toBe(false);
    expect(
      AnalyticsPropertiesSchema.safeParse({
        has_weight: true,
        type: 'strength',
      }).success
    ).toBe(false);

    // Nested objects / arrays rejected
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'onboarding_completed',
        occurredAt: NOW_UTC,
        properties: { skipped_healthkit: { a: 1 } },
      }).success
    ).toBe(false);
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'muscle_detail_opened',
        occurredAt: NOW_UTC,
        properties: { muscle_id: ['quads'] },
      }).success
    ).toBe(false);

    // Prototype key injection safety: Zod v4 z.strictObject rejects __proto__ own keys
    const protoPayload = JSON.parse(
      '{"__proto__":{"polluted":true}}'
    ) as unknown;
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'onboarding_completed',
        occurredAt: NOW_UTC,
        properties: protoPayload,
      }).success
    ).toBe(false);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();

    const ownProto = Object.defineProperty({}, '__proto__', {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    expect(
      AnalyticsEventInputSchema.safeParse({
        eventName: 'onboarding_completed',
        occurredAt: NOW_UTC,
        properties: ownProto,
      }).success
    ).toBe(false);
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
  });

  it('Iteration 3 regressions: write-DTO .trim() guards, title/externalId max bounds, and CardioMetricsRecord maxHr >= avgHr', () => {
    const baseSet = {
      exerciseId: 'barbell_back_squat',
      setIndex: 1,
      setType: 'working' as const,
      weightInputKg: 100,
      reps: 5,
    };
    expect(
      StrengthSetInputSchema.safeParse({ ...baseSet, exerciseId: '   ' })
        .success
    ).toBe(false);
    expect(
      StrengthSetInputSchema.parse({
        ...baseSet,
        exerciseId: ' barbell_back_squat ',
      }).exerciseId
    ).toBe('barbell_back_squat');
    expect(
      StrengthSetInputSchema.safeParse({ ...baseSet, supersetGroupId: '   ' })
        .success
    ).toBe(false);
    expect(
      StrengthSetInputSchema.parse({
        ...baseSet,
        supersetGroupId: ' sup-a ',
      }).supersetGroupId
    ).toBe('sup-a');

    const baseStrength = {
      clientId: 'str-trim-1',
      title: 'Upper Body',
      startedAt: NOW_OFFSET,
      endedAt: '2026-12-31T21:00:00+08:00',
      durationMin: 60,
      sets: [baseSet],
    };
    expect(
      StrengthSessionInputSchema.safeParse({ ...baseStrength, title: '   ' })
        .success
    ).toBe(false);
    expect(
      StrengthSessionInputSchema.safeParse({
        ...baseStrength,
        title: 'x'.repeat(121),
      }).success
    ).toBe(false);
    expect(
      StrengthSessionInputSchema.parse({ ...baseStrength, title: ' Upper ' })
        .title
    ).toBe('Upper');
    expect(
      StrengthSessionInputSchema.safeParse({
        ...baseStrength,
        templateId: '   ',
      }).success
    ).toBe(false);
    expect(
      StrengthSessionInputSchema.parse({
        ...baseStrength,
        templateId: ' tpl-1 ',
      }).templateId
    ).toBe('tpl-1');

    const baseCardio = {
      clientId: 'car-trim-1',
      title: 'Tempo Run',
      sportSubtype: 'run' as const,
      source: 'fit_file' as const,
      startedAt: NOW_OFFSET,
      endedAt: '2026-12-31T21:00:00+08:00',
      durationMin: 60,
    };
    expect(
      CardioSessionInputSchema.safeParse({ ...baseCardio, title: '   ' })
        .success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        title: 'c'.repeat(121),
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.parse({ ...baseCardio, title: ' Tempo ' }).title
    ).toBe('Tempo');
    expect(
      CardioSessionInputSchema.safeParse({ ...baseCardio, externalId: '   ' })
        .success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        externalId: 'e'.repeat(161),
      }).success
    ).toBe(false);
    expect(
      CardioSessionInputSchema.safeParse({
        ...baseCardio,
        externalId: 'e'.repeat(160),
      }).success
    ).toBe(true);
    expect(
      CardioSessionInputSchema.parse({ ...baseCardio, externalId: ' ext-1 ' })
        .externalId
    ).toBe('ext-1');

    const baseDupReq = {
      source: 'fit_file' as const,
      sportSubtype: 'run' as const,
      startedAt: NOW_UTC,
      durationSec: 3600,
    };
    expect(
      CardioDuplicateCheckRequestSchema.safeParse({
        ...baseDupReq,
        externalId: '   ',
      }).success
    ).toBe(false);
    expect(
      CardioDuplicateCheckRequestSchema.safeParse({
        ...baseDupReq,
        externalId: 'd'.repeat(161),
      }).success
    ).toBe(false);
    expect(
      CardioDuplicateCheckRequestSchema.parse({
        ...baseDupReq,
        externalId: ' ext-2 ',
      }).externalId
    ).toBe('ext-2');

    expect(
      SmsSendRequestSchema.safeParse({
        phone: '+8613800138000',
        captchaToken: '   ',
      }).success
    ).toBe(false);
    expect(
      SmsSendRequestSchema.parse({
        phone: '+8613800138000',
        captchaToken: ' cap-tok ',
      }).captchaToken
    ).toBe('cap-tok');

    // CardioMetricsRecordSchema maxHr >= avgHr invariant
    const baseMetrics = {
      distanceM: 10000,
      elevationGainM: 50,
      avgHr: 160,
      maxHr: 175,
      avgPaceSecPerKm: 300,
      avgCadence: 180,
      caloriesKcal: 600,
      trimpScore: 80,
      efficiencyFactor: 1.3,
      estimatedVdot: 42,
      hrZonesSec: { z1: 100, z2: 200, z3: 300, z4: 100, z5: 0 },
      splits: null,
      routePolyline: null,
    };
    expect(
      CardioMetricsRecordSchema.safeParse({ ...baseMetrics, maxHr: 150 })
        .success
    ).toBe(false);
    expect(
      CardioMetricsRecordSchema.safeParse({ ...baseMetrics, maxHr: 160 })
        .success
    ).toBe(true);
    expect(
      CardioMetricsRecordSchema.safeParse({ ...baseMetrics, maxHr: null })
        .success
    ).toBe(true);
    expect(
      CardioMetricsRecordSchema.safeParse({ ...baseMetrics, avgHr: null })
        .success
    ).toBe(true);
  });
});
