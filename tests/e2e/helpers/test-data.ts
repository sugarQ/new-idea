import type {
  CardioSessionInput,
  ExerciseDefinition,
  StrengthSetInput,
  UserPhysiologyProfile,
} from '@forgestride/shared-types';

let seq = 0;

export function uniqueClientId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now()}-${seq}-${crypto.randomUUID().slice(0, 8)}`;
}

export function formatDateInTimeZone(timestampMs: number, timeZone = 'Asia/Shanghai'): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(timestampMs));
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) {
    throw new Error(`Failed to format date in timezone "${timeZone}" for ms=${timestampMs}`);
  }
  return `${year}-${month}-${day}`;
}

export const EXPECTED_MUSCLE_IDS = [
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

export const EXPECTED_SPORT_SUBTYPES = [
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

export const EXPECTED_RECORD_TYPES = [
  'e1rm',
  'max_weight',
  'session_volume',
  'cardio_5k',
  'cardio_10k',
  'cardio_half',
  'cardio_ef',
] as const;

export const EXPECTED_FEATURE_KEYS = [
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

export const EXPECTED_ANALYTICS_EVENTS = [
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

export const FORBIDDEN_ANALYTICS_PII_FIELDS = [
  'phone',
  'phoneE164',
  'phone_e164',
  'phoneHash',
  'phoneEncrypted',
  'appleSub',
  'apple_sub',
  'identityToken',
  'accessToken',
  'refreshToken',
  'password',
  'otp',
  'code',
  'hrSamples',
  'hr_samples',
  'avgHr',
  'avg_hr',
  'maxHr',
  'max_hr',
  'restingHr',
  'resting_hr',
  'hrv',
  'hrvSdnnMs',
  'hrv_sdnn_ms',
  'bodyMass',
  'weightKg',
  'weight_kg',
  'bodyFatPct',
  'body_fat_pct',
  'routePolyline',
  'route_polyline',
  'gps',
  'lat',
  'lon',
  'healthkitRaw',
  'externalId',
  'external_id',
  'nickname',
  'email',
] as const;

export const EXPECTED_FREE_TIER_LIMITS = {
  maxTemplates: 3,
  loadHistoryDays: 7,
  bodyLogHistoryDays: 30,
  watermarkLocked: true,
  posterSkins: ['cyber_dark'] as const,
};

export const GOLDEN_A_PROFILE: UserPhysiologyProfile = {
  sex: 'male',
  bodyweightKg: 75,
  hrRest: 58,
  hrMax: 192,
  proteinTargetGPerKg: 1.8,
};

export function buildGoldenALegSets(): StrengthSetInput[] {
  return [
    ...Array.from({ length: 4 }, (_, i) => ({
      clientId: uniqueClientId('ga-sq'),
      exerciseId: 'barbell_back_squat',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 100,
      reps: 6,
      rpe: 8.5,
      isCompleted: true,
    })),
    ...Array.from({ length: 4 }, (_, i) => ({
      clientId: uniqueClientId('ga-rdl'),
      exerciseId: 'barbell_rdl',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 80,
      reps: 8,
      rpe: 8.0,
      isCompleted: true,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      clientId: uniqueClientId('ga-lp'),
      exerciseId: 'leg_press',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 180,
      reps: 10,
      rpe: 9.0,
      isCompleted: true,
    })),
  ];
}

export const GOLDEN_A_RUN_INPUT: Omit<CardioSessionInput, 'clientId' | 'startedAt' | 'endedAt'> = {
  title: '10km Tempo Run',
  sportSubtype: 'run',
  source: 'fit_file',
  durationMin: 48,
  distanceM: 10000,
  elevationGainM: 80,
  avgHr: 162,
  maxHr: 176,
};

export const GOLDEN_B_PROFILE: UserPhysiologyProfile = {
  sex: 'female',
  bodyweightKg: 55,
  hrRest: 62,
  hrMax: 194,
  proteinTargetGPerKg: 1.6,
};

export function buildGoldenBUpperSets(): StrengthSetInput[] {
  return [
    ...Array.from({ length: 3 }, (_, i) => ({
      clientId: uniqueClientId('gb-inc'),
      exerciseId: 'incline_db_press',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 10,
      reps: 10,
      rpe: 7.5,
      isCompleted: true,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      clientId: uniqueClientId('gb-pu'),
      exerciseId: 'assisted_pull_up',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 15,
      reps: 8,
      rpe: 8.0,
      isCompleted: true,
    })),
    ...Array.from({ length: 3 }, (_, i) => ({
      clientId: uniqueClientId('gb-push'),
      exerciseId: 'push_up',
      setIndex: i + 1,
      setType: 'working' as const,
      weightInputKg: 0,
      reps: 12,
      rpe: 7.0,
      isCompleted: true,
    })),
  ];
}

export const GOLDEN_B_RUN_INPUT: Omit<CardioSessionInput, 'clientId' | 'startedAt' | 'endedAt'> = {
  title: '5km Z2 Easy Run',
  sportSubtype: 'run',
  source: 'healthkit',
  durationMin: 35,
  distanceM: 5000,
  elevationGainM: 20,
  avgHr: 142,
  maxHr: 150,
};

export function buildExerciseMap(exercises: ReadonlyArray<ExerciseDefinition>): Map<string, ExerciseDefinition> {
  return new Map(exercises.map((ex) => [ex.id, ex]));
}
