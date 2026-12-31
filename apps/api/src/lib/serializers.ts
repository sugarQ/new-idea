import type {
  BodyNutritionLog,
  CardioMetric,
  DailyLoadSnapshot,
  Exercise,
  PersonalRecord as PrismaPersonalRecord,
  StrengthSet,
  User,
  WorkoutSession,
  WorkoutTemplate,
  WorkoutTemplateExercise,
} from '@prisma/client';
import {
  CardioHrZonesSecSchema,
  CardioSplitSchema,
  MUSCLE_IDS,
  type AcwrStatus,
  type BodyLogRecord,
  type CardioHrZonesSec,
  type CardioMetricsRecord,
  type CardioSplit,
  type ConfidenceLevel,
  type DailyLoadSeriesRow,
  type ExerciseCategory,
  type ExerciseEquipment,
  type ExerciseMechanics,
  type ExerciseRecord,
  type InterferenceWarning,
  type LoadSeriesPoint,
  type MembershipTier,
  type MuscleId,
  type PersonalRecord,
  type PersonalRecordType,
  type PrimaryMuscleWeight,
  type ProteinStatus,
  type RadarAxis,
  type SecondaryMuscleWeight,
  type SessionDetail,
  type SessionSummary,
  type SessionType,
  type SetType,
  type Sex,
  type SportSubtype,
  type StrengthSetRecord,
  type TemplateRecord,
  type TemplateTargetType,
  type ThemeMode,
  type UserProfile,
  type WeightMode,
  type WorkoutSource,
} from '@forgestride/shared-types';
import { formatDbDate } from './date-time';

const VALID_MUSCLE_IDS = new Set<string>(MUSCLE_IDS);

export type TemplateWithExercises = WorkoutTemplate & {
  exercises: Array<
    WorkoutTemplateExercise & {
      exercise: Pick<Exercise, 'slug' | 'nameZh' | 'nameEn'>;
    }
  >;
};

export type StrengthSetWithExercise = StrengthSet & {
  exercise?: Pick<Exercise, 'slug' | 'nameZh' | 'nameEn'> | null;
};

export type PersonalRecordWithExercise = PrismaPersonalRecord & {
  exercise?: Pick<Exercise, 'slug' | 'nameZh' | 'nameEn'> | null;
};

export type SessionWithSummaryRelations = WorkoutSession & {
  strengthSets?: ReadonlyArray<
    Pick<StrengthSet, 'weightEffectiveKg' | 'reps' | 'isCompleted' | 'setType'>
  >;
  cardioMetrics?: Pick<CardioMetric, 'distanceM' | 'avgHr'> | null;
  _count?: {
    personalRecords?: number;
  };
};

export type SessionWithDetailRelations = WorkoutSession & {
  strengthSets: ReadonlyArray<StrengthSetWithExercise>;
  cardioMetrics: CardioMetric | null;
  personalRecords?: ReadonlyArray<PersonalRecordWithExercise>;
};

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function safePositiveDecimal(
  raw: unknown,
  maxValue?: number,
): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (maxValue !== undefined && n > maxValue) return null;
  return n;
}

export function safeNonNegativeDecimal(
  raw: unknown,
  maxValue?: number,
): number | null {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  if (maxValue !== undefined && n > maxValue) return null;
  return n;
}

export function clampMuscleFatigueMap(
  raw: unknown,
): Partial<Record<MuscleId, number>> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Partial<Record<MuscleId, number>> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!VALID_MUSCLE_IDS.has(key)) continue;
    const n = Number(val);
    if (!Number.isFinite(n) || n <= 0) continue;
    result[key as MuscleId] = Math.min(100, Math.max(0, n));
  }
  return result;
}

export function serializeUser(row: User): UserProfile {
  return {
    id: row.id,
    phoneMasked: row.phoneMasked,
    appleLinked: row.appleSub !== null,
    nickname: row.nickname,
    avatarUrl: row.avatarUrl,
    sex: row.sex as Sex,
    birthYear: row.birthYear,
    heightCm: row.heightCm === null ? null : Number(row.heightCm),
    currentWeightKg: row.currentWeightKg === null ? null : Number(row.currentWeightKg),
    hrRest: row.hrRest,
    hrMax: row.hrMax,
    thresholdPaceSecPerKm: row.thresholdPaceSecPerKm,
    proteinTargetGPerKg: Number(row.proteinTargetGPerKg),
    timezone: row.timezone,
    healthkitWriteEnabled: row.healthkitWriteEnabled,
    themeMode: row.themeMode as ThemeMode,
    watermarkDefault: row.watermarkDefault,
    membershipTier: row.membershipTier as MembershipTier,
    membershipExpiresAt: row.membershipExpiresAt ? row.membershipExpiresAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeExercise(row: Exercise): ExerciseRecord {
  return {
    id: row.id,
    slug: row.slug,
    ownerUserId: row.ownerUserId,
    nameZh: row.nameZh,
    nameEn: row.nameEn,
    aliases: row.aliases as string[],
    category: row.category as ExerciseCategory,
    equipment: row.equipment as ExerciseEquipment,
    mechanics: row.mechanics as ExerciseMechanics,
    isUnilateral: row.isUnilateral,
    weightMode: row.weightMode as WeightMode,
    bodyweightFactor: Number(row.bodyweightFactor),
    primaryMuscles: row.primaryMuscles as PrimaryMuscleWeight[],
    secondaryMuscles: row.secondaryMuscles as SecondaryMuscleWeight[],
    defaultRestSec: row.defaultRestSec,
    radarAxis: (row.radarAxis as RadarAxis | null) ?? null,
    radarBenchmarkRatio:
      row.radarBenchmarkRatio === null ? null : Number(row.radarBenchmarkRatio),
    isArchived: row.isArchived,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeTemplate(row: TemplateWithExercises): TemplateRecord {
  const sorted = [...row.exercises].sort((a, b) => a.orderIndex - b.orderIndex);
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    description: row.description,
    targetType: row.targetType as TemplateTargetType,
    sortOrder: row.sortOrder,
    exercises: sorted.map((item) => ({
      id: item.id,
      exerciseId: item.exerciseId,
      exerciseSlug: item.exercise.slug,
      exerciseNameZh: item.exercise.nameZh,
      exerciseNameEn: item.exercise.nameEn,
      orderIndex: item.orderIndex,
      supersetGroupId: item.supersetGroupId,
      targetSets: item.targetSets,
      targetRepMin: item.targetRepMin,
      targetRepMax: item.targetRepMax,
      restSec: item.restSec,
      notes: item.notes,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeStrengthSet(row: StrengthSetWithExercise): StrengthSetRecord {
  return {
    id: row.id,
    clientId: row.clientId,
    exerciseId: row.exerciseId,
    ...(row.exercise
      ? {
          exerciseSlug: row.exercise.slug,
          exerciseNameZh: row.exercise.nameZh,
          exerciseNameEn: row.exercise.nameEn,
        }
      : {}),
    orderIndex: row.orderIndex,
    setIndex: row.setIndex,
    supersetGroupId: row.supersetGroupId,
    setType: row.setType as SetType,
    weightInputKg: Number(row.weightInputKg),
    weightEffectiveKg: Number(row.weightEffectiveKg),
    reps: row.reps,
    rpe: row.rpe === null ? null : Number(row.rpe),
    e1rmKg: row.e1rmKg === null ? null : Number(row.e1rmKg),
    isCompleted: row.isCompleted,
    completedAt: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

export function parseCardioHrZones(raw: unknown): CardioHrZonesSec | null {
  if (raw === null || raw === undefined) return null;
  const parsed = CardioHrZonesSecSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function parseCardioSplits(raw: unknown): CardioSplit[] | null {
  if (!Array.isArray(raw)) return null;
  const out: CardioSplit[] = [];
  for (const item of raw) {
    const parsed = CardioSplitSchema.safeParse(item);
    if (parsed.success) {
      out.push(parsed.data);
    }
  }
  return out.length > 0 ? out : null;
}

export function serializeCardioMetrics(row: CardioMetric): CardioMetricsRecord {
  return {
    distanceM: safeNonNegativeDecimal(row.distanceM),
    elevationGainM: safeNonNegativeDecimal(row.elevationGainM),
    avgHr: row.avgHr,
    maxHr: row.maxHr,
    avgPaceSecPerKm: safePositiveDecimal(row.avgPaceSecPerKm),
    avgCadence: row.avgCadence,
    caloriesKcal: row.caloriesKcal,
    trimpScore: safeNonNegativeDecimal(row.trimpScore),
    efficiencyFactor: safePositiveDecimal(row.efficiencyFactor),
    estimatedVdot: safePositiveDecimal(row.estimatedVdot),
    hrZonesSec: parseCardioHrZones(row.hrZonesSec),
    splits: parseCardioSplits(row.splitsJson),
    routePolyline: row.routePolyline,
  };
}

export function serializePersonalRecord(row: PersonalRecordWithExercise): PersonalRecord {
  return {
    id: row.id,
    userId: row.userId,
    sessionId: row.sessionId,
    exerciseId: row.exerciseId,
    ...(row.exercise !== undefined
      ? {
          exerciseSlug: row.exercise?.slug ?? null,
          exerciseNameZh: row.exercise?.nameZh ?? null,
          exerciseNameEn: row.exercise?.nameEn ?? null,
        }
      : {}),
    recordType: row.recordType as PersonalRecordType,
    value: Number(row.value),
    previousValue: row.previousValue === null ? null : Number(row.previousValue),
    achievedAt: row.achievedAt.toISOString(),
    isCurrent: row.isCurrent,
  };
}

export function serializeSessionSummary(row: SessionWithSummaryRelations): SessionSummary {
  let totalVolumeKg: number | null | undefined;
  let completedSets: number | null | undefined;
  if (row.sessionType === 'strength' && row.strengthSets) {
    let vol = 0;
    let done = 0;
    for (const s of row.strengthSets) {
      if (!s.isCompleted) continue;
      done += 1;
      if (s.setType !== 'warmup') {
        vol += Number(s.weightEffectiveKg) * s.reps;
      }
    }
    totalVolumeKg = roundTo(Math.max(0, vol), 2);
    completedSets = done;
  }

  return {
    id: row.id,
    clientId: row.clientId,
    sessionType: row.sessionType as SessionType,
    sportSubtype: (row.sportSubtype as SportSubtype | null) ?? null,
    title: row.title,
    source: row.source as WorkoutSource,
    externalId: row.externalId,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt.toISOString(),
    durationSec: row.durationSec,
    sessionRpe: row.sessionRpe === null ? null : Number(row.sessionRpe),
    loadAu: Math.max(0, Number(row.loadAu)),
    loadConfidence: row.loadConfidence as ConfidenceLevel,
    templateId: row.templateId,
    isOfflineCreated: row.isOfflineCreated,
    healthkitExportedAt: row.healthkitExportedAt ? row.healthkitExportedAt.toISOString() : null,
    mergedIntoSessionId: row.mergedIntoSessionId,
    ...(totalVolumeKg !== undefined ? { totalVolumeKg } : {}),
    ...(completedSets !== undefined ? { completedSets } : {}),
    ...(row.cardioMetrics !== undefined
      ? {
          distanceM:
            row.cardioMetrics?.distanceM === null || row.cardioMetrics?.distanceM === undefined
              ? null
              : Number(row.cardioMetrics.distanceM),
          avgHr: row.cardioMetrics?.avgHr ?? null,
        }
      : {}),
    ...(row._count?.personalRecords !== undefined
      ? { prCount: row._count.personalRecords }
      : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeSessionDetail(row: SessionWithDetailRelations): SessionDetail {
  const summary = serializeSessionSummary({
    ...row,
    _count: row.personalRecords ? { personalRecords: row.personalRecords.length } : undefined,
  });
  const sortedSets = [...row.strengthSets].sort((a, b) => {
    if (a.orderIndex !== b.orderIndex) return a.orderIndex - b.orderIndex;
    return a.setIndex - b.setIndex;
  });

  return {
    ...summary,
    bodyweightSnapshotKg: safePositiveDecimal(row.bodyweightSnapshotKg),
    muscleFatigue: clampMuscleFatigueMap(row.muscleFatigueJson),
    notes: row.notes,
    clientUpdatedAt: row.clientUpdatedAt.toISOString(),
    strengthSets: sortedSets.map(serializeStrengthSet),
    cardioMetrics: row.cardioMetrics ? serializeCardioMetrics(row.cardioMetrics) : null,
    ...(row.personalRecords
      ? { prs: row.personalRecords.map(serializePersonalRecord) }
      : {}),
  };
}

export function serializeDailyLoadSeriesRow(
  row: DailyLoadSnapshot,
  daysSinceFirstWorkout: number,
): DailyLoadSeriesRow {
  const atl = Math.max(0, Number(row.atl7d));
  const ctl = Math.max(0, Number(row.ctl28d));
  const rawAcwr = roundTo(atl / Math.max(ctl, 25), 3);
  const status = row.acwrStatus as AcwrStatus;
  const acwrDisplay =
    status === 'calibrating' || row.acwr === null ? null : Math.max(0, Number(row.acwr));

  return {
    localDate: formatDbDate(row.localDate),
    totalLoadAu: Math.max(0, Number(row.totalLoadAu)),
    atl,
    ctl,
    rawAcwr,
    acwrDisplay,
    status,
    daysSinceFirstWorkout: Math.max(0, daysSinceFirstWorkout),
  };
}

export function serializeLoadSeriesPoint(
  row: DailyLoadSnapshot,
  daysSinceFirstWorkout: number,
): LoadSeriesPoint {
  const base = serializeDailyLoadSeriesRow(row, daysSinceFirstWorkout);
  const rawWarnings = Array.isArray(row.activeWarningsJson)
    ? (row.activeWarningsJson as unknown as InterferenceWarning[])
    : [];

  return {
    ...base,
    strengthLoadAu: Math.max(0, Number(row.strengthLoadAu)),
    cardioLoadAu: Math.max(0, Number(row.cardioLoadAu)),
    restingHr: row.restingHr,
    hrvSdnnMs: row.hrvSdnnMs === null ? null : Number(row.hrvSdnnMs),
    activeWarnings: rawWarnings,
  };
}

export function serializeBodyLog(
  row: BodyNutritionLog,
  computed?: {
    weight7dMaKg?: number | null;
    leanMassKg?: number | null;
    proteinStatus?: ProteinStatus | null;
  },
): BodyLogRecord {
  const weightKg = safePositiveDecimal(row.weightKg, 300);
  const bodyFatPct =
    row.bodyFatPct === null ? null : Number(row.bodyFatPct);
  const leanMass =
    computed?.leanMassKg !== undefined
      ? safePositiveDecimal(computed.leanMassKg, 300)
      : weightKg !== null && bodyFatPct !== null
        ? safePositiveDecimal(roundTo(weightKg * (1 - bodyFatPct / 100), 2), 300)
        : null;
  const ma7 =
    computed?.weight7dMaKg !== undefined
      ? safePositiveDecimal(computed.weight7dMaKg, 300)
      : undefined;

  return {
    id: row.id,
    userId: row.userId,
    localDate: formatDbDate(row.localDate),
    weightKg,
    ...(ma7 !== undefined ? { weight7dMaKg: ma7 } : {}),
    bodyFatPct,
    leanMassKg: leanMass,
    proteinGrams: row.proteinGrams,
    proteinStatus:
      (computed?.proteinStatus !== undefined
        ? computed.proteinStatus
        : (row.proteinStatus as ProteinStatus | null)) ?? null,
    source: row.source as 'manual' | 'healthkit',
    clientUpdatedAt: row.clientUpdatedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

