import type { PrismaClient } from '@prisma/client';
import { formatDbDate, formatLocalDate } from '../lib/date-time';
import {
  serializeBodyLog,
  serializePersonalRecord,
  serializeSessionDetail,
  serializeUser,
} from '../lib/serializers';

const CSV_FORMULA_DIRECT_RE = /^[=+\-@|\t\r\n]/;
const CSV_LEADING_IGNORABLE_RE =
  /^[\p{C}\p{Z}\s\p{Default_Ignorable_Code_Point}\u034F\u115F\u1160\u180E\u3164\uFFA0]+/u;
const CSV_FORMULA_AFTER_IGNORABLE_RE = /^[=+\-@|]/;

function isFormulaLikeCsvString(text: string): boolean {
  if (CSV_FORMULA_DIRECT_RE.test(text)) return true;
  const stripped = text.replace(CSV_LEADING_IGNORABLE_RE, '');
  return CSV_FORMULA_AFTER_IGNORABLE_RE.test(stripped);
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) and formats RFC 4180 cells.
 */
export function neutralizeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && isFormulaLikeCsvString(text)) {
    text = `'${text}`;
  }
  if (
    text.includes(',') ||
    text.includes('"') ||
    text.includes('\n') ||
    text.includes('\r')
  ) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export async function buildUserArchiveJson(
  prisma: PrismaClient,
  userId: string,
  nowMs: number,
) {
  const [
    user,
    customExercises,
    templates,
    sessions,
    dailyLoadSnapshots,
    personalRecords,
    bodyNutritionLogs,
    entitlements,
  ] = await Promise.all([
    prisma.user.findFirstOrThrow({
      where: { id: userId, deletedAt: null },
    }),
    prisma.exercise.findMany({
      where: { ownerUserId: userId },
      orderBy: [{ createdAt: 'asc' }],
    }),
    prisma.workoutTemplate.findMany({
      where: { userId, deletedAt: null },
      include: {
        exercises: {
          orderBy: { orderIndex: 'asc' },
          include: {
            exercise: { select: { slug: true, nameZh: true, nameEn: true } },
          },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.workoutSession.findMany({
      where: { userId, deletedAt: null },
      include: {
        strengthSets: {
          include: {
            exercise: { select: { slug: true, nameZh: true, nameEn: true } },
          },
          orderBy: [{ orderIndex: 'asc' }, { setIndex: 'asc' }],
        },
        cardioMetrics: true,
        personalRecords: {
          include: {
            exercise: { select: { slug: true, nameZh: true, nameEn: true } },
          },
        },
      },
      orderBy: [{ startedAt: 'asc' }],
    }),
    prisma.dailyLoadSnapshot.findMany({
      where: { userId },
      orderBy: [{ localDate: 'asc' }],
    }),
    prisma.personalRecord.findMany({
      where: { userId },
      include: {
        exercise: { select: { slug: true, nameZh: true, nameEn: true } },
      },
      orderBy: [{ achievedAt: 'asc' }],
    }),
    prisma.bodyNutritionLog.findMany({
      where: { userId, deletedAt: null },
      orderBy: [{ localDate: 'asc' }],
    }),
    prisma.entitlementLedger.findMany({
      where: { userId },
      select: {
        id: true,
        provider: true,
        productId: true,
        status: true,
        startsAt: true,
        expiresAt: true,
        createdAt: true,
      },
      orderBy: [{ createdAt: 'asc' }],
    }),
  ]);

  // Explicitly serialize ONLY safe fields — never include phoneHash, phoneEncrypted, appleSub, tokenHash, codeHash, or requestIp
  return {
    schemaVersion: '1.0',
    exportedAt: new Date(nowMs).toISOString(),
    user: serializeUser(user),
    customExercises: customExercises.map((ex) => ({
      id: ex.id,
      slug: ex.slug,
      nameZh: ex.nameZh,
      nameEn: ex.nameEn,
      aliases: ex.aliases,
      category: ex.category,
      equipment: ex.equipment,
      mechanics: ex.mechanics,
      isUnilateral: ex.isUnilateral,
      weightMode: ex.weightMode,
      bodyweightFactor: Number(ex.bodyweightFactor),
      primaryMuscles: ex.primaryMuscles,
      secondaryMuscles: ex.secondaryMuscles,
      radarAxis: ex.radarAxis,
      radarBenchmarkRatio:
        ex.radarBenchmarkRatio === null ? null : Number(ex.radarBenchmarkRatio),
      defaultRestSec: ex.defaultRestSec,
      isArchived: ex.isArchived,
      createdAt: ex.createdAt.toISOString(),
      updatedAt: ex.updatedAt.toISOString(),
    })),
    templates: templates.map((tpl) => ({
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      targetType: tpl.targetType,
      sortOrder: tpl.sortOrder,
      exercises: tpl.exercises.map((item) => ({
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
      createdAt: tpl.createdAt.toISOString(),
      updatedAt: tpl.updatedAt.toISOString(),
    })),
    sessions: sessions.map((s) => serializeSessionDetail(s)),
    dailyLoadSnapshots: dailyLoadSnapshots.map((row) => ({
      localDate: formatDbDate(row.localDate),
      strengthLoadAu: Number(row.strengthLoadAu),
      cardioLoadAu: Number(row.cardioLoadAu),
      totalLoadAu: Number(row.totalLoadAu),
      atl7d: Number(row.atl7d),
      ctl28d: Number(row.ctl28d),
      acwr: row.acwr === null ? null : Number(row.acwr),
      acwrStatus: row.acwrStatus,
      restingHr: row.restingHr,
      hrvSdnnMs: row.hrvSdnnMs === null ? null : Number(row.hrvSdnnMs),
      activeWarnings: row.activeWarningsJson,
    })),
    personalRecords: personalRecords.map((pr) => serializePersonalRecord(pr)),
    bodyNutritionLogs: bodyNutritionLogs.map((row) => serializeBodyLog(row)),
    entitlements: entitlements.map((e) => ({
      id: e.id,
      provider: e.provider,
      productId: e.productId,
      status: e.status,
      startsAt: e.startsAt.toISOString(),
      expiresAt: e.expiresAt ? e.expiresAt.toISOString() : null,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}

export type UserArchiveJson = Awaited<ReturnType<typeof buildUserArchiveJson>>;

const CSV_HEADERS = [
  'record_type',
  'local_date',
  'session_id',
  'merged_into_session_id',
  'session_type',
  'sport_subtype',
  'title',
  'source',
  'started_at',
  'ended_at',
  'duration_sec',
  'load_au',
  'load_confidence',
  'exercise_name_zh',
  'exercise_name_en',
  'set_index',
  'set_type',
  'weight_input_kg',
  'weight_effective_kg',
  'reps',
  'rpe',
  'e1rm_kg',
  'distance_m',
  'avg_hr',
  'max_hr',
  'trimp_score',
  'efficiency_factor',
  'estimated_vdot',
  'body_weight_kg',
  'body_fat_pct',
  'protein_grams',
  'protein_status',
  'notes',
] as const;

export function buildUserArchiveCsv(archive: UserArchiveJson): string {
  const lines: string[] = [CSV_HEADERS.join(',')];

  const pushRow = (cells: ReadonlyArray<unknown>) => {
    lines.push(cells.map(neutralizeCsvCell).join(','));
  };

  for (const session of archive.sessions) {
    const sessionLocalDate = formatLocalDate(
      new Date(session.startedAt),
      archive.user.timezone,
    );
    const mergedInto = session.mergedIntoSessionId ?? '';
    if (session.sessionType === 'strength') {
      if (session.strengthSets.length === 0) {
        pushRow([
          'strength_session',
          sessionLocalDate,
          session.id,
          mergedInto,
          session.sessionType,
          '',
          session.title,
          session.source,
          session.startedAt,
          session.endedAt,
          session.durationSec,
          session.loadAu,
          session.loadConfidence,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          session.sessionRpe ?? '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          '',
          session.notes ?? '',
        ]);
      } else {
        for (const st of session.strengthSets) {
          pushRow([
            'strength_set',
            sessionLocalDate,
            session.id,
            mergedInto,
            session.sessionType,
            '',
            session.title,
            session.source,
            session.startedAt,
            session.endedAt,
            session.durationSec,
            session.loadAu,
            session.loadConfidence,
            st.exerciseNameZh ?? '',
            st.exerciseNameEn ?? '',
            st.setIndex,
            st.setType,
            st.weightInputKg,
            st.weightEffectiveKg,
            st.reps,
            st.rpe ?? session.sessionRpe ?? '',
            st.e1rmKg ?? '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            '',
            session.notes ?? '',
          ]);
        }
      }
    } else {
      const m = session.cardioMetrics;
      pushRow([
        'cardio_session',
        sessionLocalDate,
        session.id,
        mergedInto,
        session.sessionType,
        session.sportSubtype ?? '',
        session.title,
        session.source,
        session.startedAt,
        session.endedAt,
        session.durationSec,
        session.loadAu,
        session.loadConfidence,
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        session.sessionRpe ?? '',
        '',
        m?.distanceM ?? '',
        m?.avgHr ?? '',
        m?.maxHr ?? '',
        m?.trimpScore ?? '',
        m?.efficiencyFactor ?? '',
        m?.estimatedVdot ?? '',
        '',
        '',
        '',
        '',
        session.notes ?? '',
      ]);
    }
  }

  for (const log of archive.bodyNutritionLogs) {
    pushRow([
      'body_log',
      log.localDate,
      '',
      '',
      '',
      '',
      '',
      log.source,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      log.weightKg ?? '',
      log.bodyFatPct ?? '',
      log.proteinGrams ?? '',
      log.proteinStatus ?? '',
      '',
    ]);
  }

  return lines.join('\r\n');
}
