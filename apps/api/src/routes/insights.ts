import type { PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { z } from 'zod';
import {
  ExerciseIdOrSlugSchema,
  ExerciseTrendQuerySchema,
  FREE_TIER_LIMITS,
  LoadSeriesQuerySchema,
  MuscleVolumeQuerySchema,
  TodayInsightsQuerySchema,
  type AcwrStatus,
  type ExerciseTrendPoint,
  type ExerciseTrendResponse,
  type InterferenceWarning,
  type LoadSeriesResponse,
  type PrArchiveResponse,
  type TodayInsightsResponse,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { evaluateInterferenceRules } from '@forgestride/science-engine';
import {
  MAX_SUPPORTED_LOCAL_DATE,
  MAX_SUPPORTED_UTC_MS,
  MIN_SUPPORTED_LOCAL_DATE,
  MIN_SUPPORTED_UTC_MS,
  addLocalDays,
  diffLocalDays,
  formatDbDate,
  formatLocalDate,
  getLocalDateRangeBoundsUtc,
  localMidnightToUtcMs,
  maxLocalDate,
  parseDbDate,
  resolveWeekSpec,
} from '../lib/date-time';
import { AppError } from '../lib/errors';
import { resolveSingleExerciseByRef } from '../lib/exercise-resolver';
import {
  roundTo,
  serializeExercise,
  serializeLoadSeriesPoint,
  serializePersonalRecord,
  serializeSessionSummary,
  serializeStrengthSet,
} from '../lib/serializers';
import { vParam, vQuery } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import {
  computeHexagonForUser,
  computeMaxMainLiftE1rmDropPct4w,
  computeRecoverySnapshotForUser,
  computeWeeklyMuscleVolumeForUser,
  projectEwmaToDate,
} from '../services/recompute-engine';
import type { AppEnvContext } from '../types';

const ExerciseParamSchema = z.object({ id: ExerciseIdOrSlugSchema });

const LOAD_RANGE_DAYS: Record<'7d' | '28d' | '90d', number> = {
  '7d': 7,
  '28d': 28,
  '90d': 90,
};

const TREND_RANGE_DAYS: Record<'1M' | '3M' | '6M' | '1Y' | 'ALL' | '90d', number | null> = {
  '1M': 30,
  '3M': 90,
  '90d': 90,
  '6M': 180,
  '1Y': 365,
  ALL: null,
};

async function loadStrengthSessionsForCrowding(
  prisma: PrismaClient,
  userId: string,
  timezone: string,
  earliestTargetDate: string,
  latestTargetDate: string,
) {
  const queryStartDate = addLocalDays(earliestTargetDate, -55);
  const queryEndExclusiveDate = addLocalDays(latestTargetDate, 1);
  const startUtcMs =
    queryStartDate < MIN_SUPPORTED_LOCAL_DATE
      ? MIN_SUPPORTED_UTC_MS
      : localMidnightToUtcMs(queryStartDate, timezone);
  const endExclusiveUtcMs =
    queryEndExclusiveDate > MAX_SUPPORTED_LOCAL_DATE
      ? MAX_SUPPORTED_UTC_MS + 1
      : localMidnightToUtcMs(queryEndExclusiveDate, timezone);

  const sessions = await prisma.workoutSession.findMany({
    where: {
      userId,
      sessionType: 'strength',
      deletedAt: null,
      mergedIntoSessionId: null,
      startedAt: {
        gte: new Date(startUtcMs),
        lt: new Date(endExclusiveUtcMs),
      },
    },
    select: {
      id: true,
      sessionType: true,
      startedAt: true,
      strengthSets: {
        select: {
          isCompleted: true,
          setType: true,
          e1rmKg: true,
          exerciseId: true,
        },
      },
    },
  });

  const sessionLocalDateMap = new Map<string, string>();
  const exerciseIdSet = new Set<string>();
  for (const s of sessions) {
    sessionLocalDateMap.set(s.id, formatLocalDate(s.startedAt, timezone));
    for (const st of s.strengthSets) {
      exerciseIdSet.add(st.exerciseId);
    }
  }

  const mainLiftIds = new Set<string>();
  if (exerciseIdSet.size > 0) {
    const exRows = await prisma.exercise.findMany({
      where: { id: { in: [...exerciseIdSet] }, radarAxis: { not: null } },
      select: { id: true },
    });
    for (const ex of exRows) mainLiftIds.add(ex.id);
  }

  return { sessions, sessionLocalDateMap, mainLiftIds };
}

export function createInsightRoutes(
  env: AppEnv,
  prisma: PrismaClient,
  nowFn: () => number = Date.now,
) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  // GET /v1/insights/today?view=combined|strength_only|cardio_only
  router.get('/today', vQuery(TodayInsightsQuerySchema), async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const view = query.view ?? 'combined';
    const user = authUser.row;
    const nowMs = nowFn();
    const todayLocalDate = formatLocalDate(new Date(nowMs), user.timezone);

    const resolvedWeek = resolveWeekSpec('current', todayLocalDate);
    if (!resolvedWeek) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Current date is out of supported range');
    }
    const { weekStart, weekEnd, nextMonday } = resolvedWeek;
    const { startUtcMs: weekStartMs, endExclusiveUtcMs: weekEndMs } =
      getLocalDateRangeBoundsUtc(weekStart, nextMonday, user.timezone);
    const pendingWindowStart = new Date(nowMs - 7 * 86_400_000);
    const todayDbDate = parseDbDate(todayLocalDate);

    const [
      recoveryByMuscle,
      todaySnap,
      firstSnap,
      earliestSession,
      latestPriorSnap,
      recentLoadSnaps,
      weekSessions,
      pendingCardioCount,
      pendingCardioRows,
    ] = await Promise.all([
      computeRecoverySnapshotForUser(prisma, user, nowMs, view),
      prisma.dailyLoadSnapshot.findUnique({
        where: {
          userId_localDate: {
            userId: user.id,
            localDate: todayDbDate,
          },
        },
      }),
      prisma.dailyLoadSnapshot.findFirst({
        where: { userId: user.id },
        orderBy: { localDate: 'asc' },
        select: { localDate: true },
      }),
      prisma.workoutSession.findFirst({
        where: {
          userId: user.id,
          deletedAt: null,
          mergedIntoSessionId: null,
        },
        orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        select: { startedAt: true },
      }),
      prisma.dailyLoadSnapshot.findFirst({
        where: {
          userId: user.id,
          localDate: { lt: todayDbDate },
        },
        orderBy: { localDate: 'desc' },
      }),
      prisma.dailyLoadSnapshot.findMany({
        where: {
          userId: user.id,
          localDate: {
            gte: parseDbDate(addLocalDays(todayLocalDate, -13)),
            lt: todayDbDate,
          },
        },
        select: { localDate: true, totalLoadAu: true, cardioLoadAu: true },
      }),
      prisma.workoutSession.findMany({
        where: {
          userId: user.id,
          deletedAt: null,
          mergedIntoSessionId: null,
          startedAt: {
            gte: new Date(weekStartMs),
            lt: new Date(weekEndMs),
          },
        },
        include: {
          cardioMetrics: { select: { distanceM: true } },
        },
      }),
      prisma.workoutSession.count({
        where: {
          userId: user.id,
          sessionType: 'cardio',
          source: { in: ['healthkit', 'fit_file', 'gpx_file'] },
          deletedAt: null,
          mergedIntoSessionId: null,
          startedAt: { gte: pendingWindowStart, lte: new Date(nowMs) },
        },
      }),
      prisma.workoutSession.findMany({
        where: {
          userId: user.id,
          sessionType: 'cardio',
          source: { in: ['healthkit', 'fit_file', 'gpx_file'] },
          deletedAt: null,
          mergedIntoSessionId: null,
          startedAt: { gte: pendingWindowStart, lte: new Date(nowMs) },
        },
        include: {
          cardioMetrics: { select: { distanceM: true, avgHr: true } },
          _count: { select: { personalRecords: true } },
        },
        orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
        take: 10,
      }),
    ]);

    const firstLocalDate = earliestSession
      ? formatLocalDate(earliestSession.startedAt, user.timezone)
      : firstSnap
        ? formatDbDate(firstSnap.localDate)
        : null;
    const daysSinceFirstWorkout = firstLocalDate
      ? Math.max(0, diffLocalDays(firstLocalDate, todayLocalDate))
      : 0;

    let acwr: TodayInsightsResponse['acwr'];
    let activeWarnings: InterferenceWarning[] = [];
    if (todaySnap) {
      const atl = Math.max(0, Number(todaySnap.atl7d));
      const ctl = Math.max(0, Number(todaySnap.ctl28d));
      const rawAcwr = roundTo(atl / Math.max(ctl, 25), 3);
      const status = todaySnap.acwrStatus as AcwrStatus;
      acwr = {
        atl,
        ctl,
        rawAcwr,
        acwrDisplay:
          status === 'calibrating' || todaySnap.acwr === null
            ? null
            : Math.max(0, Number(todaySnap.acwr)),
        status,
        daysSinceFirstWorkout,
      };
      activeWarnings = Array.isArray(todaySnap.activeWarningsJson)
        ? (todaySnap.activeWarningsJson as unknown as InterferenceWarning[])
        : [];
    } else if (latestPriorSnap) {
      const priorDate = formatDbDate(latestPriorSnap.localDate);
      const projected = projectEwmaToDate({
        priorAtl: Number(latestPriorSnap.atl7d),
        priorCtl: Number(latestPriorSnap.ctl28d),
        priorLocalDate: priorDate,
        targetLocalDate: todayLocalDate,
        firstLocalDate: firstLocalDate ?? priorDate,
      });
      acwr = {
        atl: projected.atl,
        ctl: projected.ctl,
        rawAcwr: projected.rawAcwr,
        acwrDisplay: projected.acwrDisplay,
        status: projected.status,
        daysSinceFirstWorkout: projected.daysSinceFirstWorkout,
      };
      const last3Cutoff = addLocalDays(todayLocalDate, -2);
      const last3DaysTotalLoadAu = roundTo(
        recentLoadSnaps
          .filter((r) => formatDbDate(r.localDate) >= last3Cutoff)
          .reduce((acc, r) => acc + Math.max(0, Number(r.totalLoadAu)), 0),
        2,
      );
      const sum14Cardio = recentLoadSnaps.reduce(
        (acc, r) => acc + Math.max(0, Number(r.cardioLoadAu)),
        0,
      );
      const sum14Total = recentLoadSnaps.reduce(
        (acc, r) => acc + Math.max(0, Number(r.totalLoadAu)),
        0,
      );
      const last14DaysCardioRatio =
        projected.daysSinceFirstWorkout >= 14 && sum14Total > 0
          ? roundTo(sum14Cardio / sum14Total, 4)
          : undefined;
      let maxMainLiftE1rmDropPct4w: number | undefined;
      if (last14DaysCardioRatio !== undefined && last14DaysCardioRatio > 0.75) {
        const crowding = await loadStrengthSessionsForCrowding(
          prisma,
          user.id,
          user.timezone,
          todayLocalDate,
          todayLocalDate,
        );
        maxMainLiftE1rmDropPct4w = computeMaxMainLiftE1rmDropPct4w(
          todayLocalDate,
          crowding.sessions,
          crowding.sessionLocalDateMap,
          crowding.mainLiftIds,
        );
      }
      activeWarnings = evaluateInterferenceRules({
        acwrStatus: projected.status,
        rawAcwr: projected.rawAcwrUnrounded,
        last3DaysTotalLoadAu,
        last14DaysCardioRatio,
        maxMainLiftE1rmDropPct4w,
      });
    } else {
      acwr = {
        atl: 0,
        ctl: 0,
        rawAcwr: 0,
        acwrDisplay: null,
        status: 'calibrating',
        daysSinceFirstWorkout: 0,
      };
    }

    let strengthSessions = 0;
    let cardioSessions = 0;
    let strengthLoadAu = 0;
    let cardioLoadAu = 0;
    let cardioDistanceM = 0;
    for (const s of weekSessions) {
      const au = Math.max(0, Number(s.loadAu));
      if (s.sessionType === 'strength') {
        strengthSessions += 1;
        strengthLoadAu += au;
      } else {
        cardioSessions += 1;
        cardioLoadAu += au;
        if (s.cardioMetrics?.distanceM) {
          cardioDistanceM += Math.max(0, Number(s.cardioMetrics.distanceM));
        }
      }
    }

    const response: TodayInsightsResponse = {
      localDate: todayLocalDate,
      view,
      acwr,
      recoveryByMuscle,
      activeWarnings,
      weeklySummary: {
        weekStart,
        weekEnd,
        strengthSessions,
        cardioSessions,
        strengthLoadAu: roundTo(strengthLoadAu, 2),
        cardioLoadAu: roundTo(cardioLoadAu, 2),
        totalLoadAu: roundTo(strengthLoadAu + cardioLoadAu, 2),
        cardioDistanceM: Math.round(cardioDistanceM),
      },
      pendingCardioCount,
      pendingCardioSessions: pendingCardioRows.map(serializeSessionSummary),
    };

    return c.json(response, 200);
  });

  // GET /v1/insights/load-series?range=7d|28d|90d
  router.get('/load-series', vQuery(LoadSeriesQuerySchema), async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const requestedRange = query.range;
    const requestedDays = LOAD_RANGE_DAYS[requestedRange];

    const isFree = authUser.membershipTier === 'free';
    const limitedByFreeTier = isFree && requestedDays > FREE_TIER_LIMITS.loadHistoryDays;
    const effectiveDays = limitedByFreeTier
      ? FREE_TIER_LIMITS.loadHistoryDays
      : requestedDays;

    const nowMs = nowFn();
    const todayLocalDate = formatLocalDate(new Date(nowMs), authUser.row.timezone);
    const startLocalDate = addLocalDays(todayLocalDate, -(effectiveDays - 1));

    const [firstSnap, earliestSession, latestSnap, precedingSnaps, rows] = await Promise.all([
      prisma.dailyLoadSnapshot.findFirst({
        where: { userId: authUser.id },
        orderBy: { localDate: 'asc' },
        select: { localDate: true },
      }),
      prisma.workoutSession.findFirst({
        where: {
          userId: authUser.id,
          deletedAt: null,
          mergedIntoSessionId: null,
        },
        orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        select: { startedAt: true },
      }),
      prisma.dailyLoadSnapshot.findFirst({
        where: {
          userId: authUser.id,
          localDate: { lte: parseDbDate(todayLocalDate) },
        },
        orderBy: { localDate: 'desc' },
      }),
      // Fetch 13 days strictly before startLocalDate so projected rest days retain accurate
      // rolling 3-day (INT_02_OVERREACH) and 14-day (INT_04_CARDIO_CROWDING) totals.
      prisma.dailyLoadSnapshot.findMany({
        where: {
          userId: authUser.id,
          localDate: {
            gte: parseDbDate(addLocalDays(startLocalDate, -13)),
            lt: parseDbDate(startLocalDate),
          },
        },
        select: { localDate: true, totalLoadAu: true, cardioLoadAu: true },
        orderBy: { localDate: 'asc' },
      }),
      prisma.dailyLoadSnapshot.findMany({
        where: {
          userId: authUser.id,
          localDate: {
            gte: parseDbDate(startLocalDate),
            lte: parseDbDate(todayLocalDate),
          },
        },
        orderBy: { localDate: 'asc' },
      }),
    ]);

    const firstLocalDate = earliestSession
      ? formatLocalDate(earliestSession.startedAt, authUser.row.timezone)
      : firstSnap
        ? formatDbDate(firstSnap.localDate)
        : null;
    const series = rows.map((row) => {
      const ld = formatDbDate(row.localDate);
      const daysSinceFirst = firstLocalDate ? Math.max(0, diffLocalDays(firstLocalDate, ld)) : 0;
      return serializeLoadSeriesPoint(row, daysSinceFirst);
    });

    // Append trailing zero-load projected rest days if clock advanced past last snapshot
    if (latestSnap) {
      const latestDate = formatDbDate(latestSnap.localDate);
      if (latestDate < todayLocalDate) {
        const projStart = maxLocalDate(startLocalDate, addLocalDays(latestDate, 1));
        const rollingTotals = new Map<string, { totalAu: number; cardioAu: number }>();
        for (const r of precedingSnaps) {
          rollingTotals.set(formatDbDate(r.localDate), {
            totalAu: Math.max(0, Number(r.totalLoadAu)),
            cardioAu: Math.max(0, Number(r.cardioLoadAu)),
          });
        }
        for (const r of rows) {
          rollingTotals.set(formatDbDate(r.localDate), {
            totalAu: Math.max(0, Number(r.totalLoadAu)),
            cardioAu: Math.max(0, Number(r.cardioLoadAu)),
          });
        }
        const totalProjDays = diffLocalDays(projStart, todayLocalDate);
        const projectedDays: Array<{
          d: string;
          projected: ReturnType<typeof projectEwmaToDate>;
          last3Sum: number;
          last14DaysCardioRatio: number | undefined;
        }> = [];
        let needsCrowdingQuery = false;

        for (let i = 0; i <= totalProjDays; i += 1) {
          const d = addLocalDays(projStart, i);
          const projected = projectEwmaToDate({
            priorAtl: Number(latestSnap.atl7d),
            priorCtl: Number(latestSnap.ctl28d),
            priorLocalDate: latestDate,
            targetLocalDate: d,
            firstLocalDate: firstLocalDate ?? latestDate,
          });
          const last3Sum = roundTo(
            (rollingTotals.get(addLocalDays(d, -2))?.totalAu ?? 0) +
              (rollingTotals.get(addLocalDays(d, -1))?.totalAu ?? 0),
            2,
          );
          let sum14Cardio = 0;
          let sum14Total = 0;
          for (let offset = -13; offset <= -1; offset += 1) {
            const entry = rollingTotals.get(addLocalDays(d, offset));
            if (entry) {
              sum14Cardio += entry.cardioAu;
              sum14Total += entry.totalAu;
            }
          }
          const last14DaysCardioRatio =
            projected.daysSinceFirstWorkout >= 14 && sum14Total > 0
              ? roundTo(sum14Cardio / sum14Total, 4)
              : undefined;
          if (last14DaysCardioRatio !== undefined && last14DaysCardioRatio > 0.75) {
            needsCrowdingQuery = true;
          }
          projectedDays.push({ d, projected, last3Sum, last14DaysCardioRatio });
        }

        const crowdingData = needsCrowdingQuery
          ? await loadStrengthSessionsForCrowding(
              prisma,
              authUser.id,
              authUser.row.timezone,
              projStart,
              todayLocalDate,
            )
          : null;

        for (const item of projectedDays) {
          const maxMainLiftE1rmDropPct4w =
            crowdingData &&
            item.last14DaysCardioRatio !== undefined &&
            item.last14DaysCardioRatio > 0.75
              ? computeMaxMainLiftE1rmDropPct4w(
                  item.d,
                  crowdingData.sessions,
                  crowdingData.sessionLocalDateMap,
                  crowdingData.mainLiftIds,
                )
              : undefined;
          const warnings = evaluateInterferenceRules({
            acwrStatus: item.projected.status,
            rawAcwr: item.projected.rawAcwrUnrounded,
            last3DaysTotalLoadAu: item.last3Sum,
            last14DaysCardioRatio: item.last14DaysCardioRatio,
            maxMainLiftE1rmDropPct4w,
          });
          series.push({
            localDate: item.d,
            totalLoadAu: 0,
            strengthLoadAu: 0,
            cardioLoadAu: 0,
            atl: item.projected.atl,
            ctl: item.projected.ctl,
            rawAcwr: item.projected.rawAcwr,
            acwrDisplay: item.projected.acwrDisplay,
            status: item.projected.status,
            daysSinceFirstWorkout: item.projected.daysSinceFirstWorkout,
            restingHr: null,
            hrvSdnnMs: null,
            activeWarnings: warnings,
          });
        }
      }
    }

    const response: LoadSeriesResponse = {
      range: requestedRange,
      limitedByFreeTier,
      series,
    };
    return c.json(response, 200);
  });

  // GET /v1/insights/muscle-volume?week=current|YYYY-Www|YYYY-MM-DD
  router.get('/muscle-volume', vQuery(MuscleVolumeQuerySchema), async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const result = await computeWeeklyMuscleVolumeForUser(
      prisma,
      authUser.row,
      query.week,
      nowFn(),
    );
    return c.json(result, 200);
  });

  // GET /v1/insights/hexagon
  router.get('/hexagon', async (c) => {
    const authUser = c.get('authUser');
    const result = await computeHexagonForUser(prisma, authUser.row, nowFn());
    return c.json(result, 200);
  });

  // GET /v1/insights/exercises/:id/trend?range=1M|3M|6M|1Y|ALL|90d
  router.get(
    '/exercises/:id/trend',
    vParam(ExerciseParamSchema),
    vQuery(ExerciseTrendQuerySchema),
    async (c) => {
      const authUser = c.get('authUser');
      const { id } = c.req.valid('param');
      const query = c.req.valid('query');

      const exercise = await resolveSingleExerciseByRef(prisma, authUser.id, id);
      if (!exercise) {
        throw new AppError(404, 'NOT_FOUND', 'Exercise not found');
      }

      const days = TREND_RANGE_DAYS[query.range];
      const nowMs = nowFn();
      const startedAtFilter =
        days !== null ? { gte: new Date(nowMs - days * 86_400_000) } : undefined;

      const [sessions, currentPrRows] = await Promise.all([
        prisma.workoutSession.findMany({
          where: {
            userId: authUser.id,
            sessionType: 'strength',
            deletedAt: null,
            mergedIntoSessionId: null,
            ...(startedAtFilter ? { startedAt: startedAtFilter } : {}),
            strengthSets: { some: { exerciseId: exercise.id } },
          },
          include: {
            strengthSets: {
              where: { exerciseId: exercise.id },
              orderBy: [{ orderIndex: 'asc' }, { setIndex: 'asc' }],
              include: {
                exercise: { select: { slug: true, nameZh: true, nameEn: true } },
              },
            },
          },
          orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
        }),
        prisma.personalRecord.findMany({
          where: {
            userId: authUser.id,
            exerciseId: exercise.id,
            isCurrent: true,
          },
          include: {
            exercise: { select: { slug: true, nameZh: true, nameEn: true } },
          },
          orderBy: [{ recordType: 'asc' }],
        }),
      ]);

      const points: ExerciseTrendPoint[] = sessions.map((s) => {
        let bestE1rmKg: number | null = null;
        let maxWeightKg: number | null = null;
        let sessionVolumeKg = 0;

        for (const st of s.strengthSets) {
          if (!st.isCompleted) continue;
          const wEff = Number(st.weightEffectiveKg);
          if (st.setType !== 'warmup' && wEff > 0) {
            sessionVolumeKg += wEff * st.reps;
          }
          if (st.setType === 'working') {
            if (wEff > 0 && (maxWeightKg === null || wEff > maxWeightKg)) {
              maxWeightKg = roundTo(wEff, 2);
            }
            if (st.e1rmKg !== null) {
              const e1rm = Number(st.e1rmKg);
              if (e1rm > 0 && (bestE1rmKg === null || e1rm > bestE1rmKg)) {
                bestE1rmKg = roundTo(e1rm, 2);
              }
            }
          }
        }

        return {
          localDate: formatLocalDate(s.startedAt, authUser.row.timezone),
          sessionId: s.id,
          bestE1rmKg,
          maxWeightKg,
          sessionVolumeKg: roundTo(Math.max(0, sessionVolumeKg), 2),
          sets: s.strengthSets.map(serializeStrengthSet),
        };
      });

      const response: ExerciseTrendResponse = {
        exercise: serializeExercise(exercise),
        range: query.range,
        points,
        currentPrs: currentPrRows.map(serializePersonalRecord),
      };
      return c.json(response, 200);
    },
  );

  // GET /v1/insights/prs
  router.get('/prs', async (c) => {
    const authUser = c.get('authUser');
    const allRows = await prisma.personalRecord.findMany({
      where: { userId: authUser.id },
      include: {
        exercise: { select: { slug: true, nameZh: true, nameEn: true } },
      },
      orderBy: [{ achievedAt: 'desc' }, { recordType: 'asc' }, { id: 'asc' }],
    });

    const response: PrArchiveResponse = {
      current: allRows.filter((r) => r.isCurrent).map(serializePersonalRecord),
      history: allRows.map(serializePersonalRecord),
    };
    return c.json(response, 200);
  });

  return router;
}
