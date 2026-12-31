import type {
  CardioMetric,
  Exercise,
  Prisma,
  PrismaClient,
  StrengthSet,
  User,
  WorkoutSession,
} from '@prisma/client';
import {
  EWMA_LAMBDA_ACUTE,
  EWMA_LAMBDA_CHRONIC,
  applyRadarBenchmarkRatio,
  binHrSamplesIntoZones,
  computeCardioMuscleFatigue,
  computeCardioSessionLoad,
  computeEffectiveWeight,
  computeEfficiencyFactor,
  computeEpleyE1RM,
  computeHRR,
  computeHexagonInsightsSummary,
  computeMuscleRecoverySnapshot,
  computeStrengthMuscleFatigue,
  computeStrengthSessionLoad,
  computeVDOT,
  computeWeeklyMuscleVolume,
  detectCardioPRs,
  detectStrengthPRs,
  evaluateInterferenceRules,
  isEligibleForEfPR,
  stepEwmaLoad,
  type CardioPriorBests,
  type FatigueEvent,
  type MuscleFatigueMap,
  type StrengthPriorBest,
  type WeeklyMuscleVolumeEvent,
} from '@forgestride/science-engine';
import {
  MuscleVolumeResponseSchema,
  type CardioHrSample,
  type CardioHrZonesSec,
  type CardioSplit,
  type ConfidenceLevel,
  type DailyLoadSeriesRow,
  type ExerciseDefinition,
  type HeatmapView,
  type HexagonInsightsResponse,
  type InterferenceWarning,
  type MuscleVolumeResponse,
  type PersonalRecord,
  type PrimaryMuscleWeight,
  type RadarAxis,
  type SecondaryMuscleWeight,
  type SetType,
  type Sex,
  type SportSubtype,
  type StrengthSetInput,
  type WeightMode,
} from '@forgestride/shared-types';
import {
  addLocalDays,
  diffLocalDays,
  formatDbDate,
  formatLocalDate,
  getLocalDateRangeBoundsUtc,
  maxLocalDate,
  minLocalDate,
  parseDbDate,
  resolveWeekSpec,
} from '../lib/date-time';
import { AppError } from '../lib/errors';
import {
  clampMuscleFatigueMap,
  parseCardioHrZones,
  parseCardioSplits,
  roundTo,
  safePositiveDecimal,
  serializePersonalRecord,
} from '../lib/serializers';
import { hasPositiveHrZones } from './dedup';

const PG_DECIMAL_8_2_MAX = 999_999.99;
const PG_DECIMAL_7_4_MAX = 999.9999;
const PG_DECIMAL_5_2_MAX = 999.99;
const PG_DECIMAL_12_4_MAX = 99_999_999.9999;
const PG_DECIMAL_6_2_MAX = 9_999.99;
const PG_DECIMAL_7_2_MAX = 99_999.99;
const PG_DECIMAL_6_3_MAX = 999.999;

const CARRY_SLED_SLUGS = new Set([
  'farmers_carry',
  'sled_push',
  'sled_pull',
  'suitcase_carry',
  'kb_overhead_carry',
]);
const CLUSTER_DECAY_MIN_DAYS = 14;
const CLUSTER_DECAY_MAX_DAYS = 180;
const RECENT_CONTIGUOUS_WINDOW_DAYS = 90;
const MAX_DAILY_LOAD_DELTA_ROWS = 400;
const MAX_DIRECT_EWMA_STEP_DAYS = 400;

/**
 * Projects EWMA ATL/CTL forward across zero-load rest days from `priorLocalDate`
 * through `targetLocalDate` without mutating DB rows.
 */
export function projectEwmaToDate(params: {
  priorAtl: number;
  priorCtl: number;
  priorLocalDate: string;
  targetLocalDate: string;
  firstLocalDate: string;
}): {
  atl: number;
  ctl: number;
  rawAcwr: number;
  rawAcwrUnrounded: number;
  acwrDisplay: number | null;
  status: 'calibrating' | 'undertraining' | 'optimal' | 'caution' | 'danger';
  daysSinceFirstWorkout: number;
} {
  let atl = Math.max(0, params.priorAtl);
  let ctl = Math.max(0, params.priorCtl);
  const gapDays = diffLocalDays(params.priorLocalDate, params.targetLocalDate);
  const daysSinceTarget = Math.max(
    0,
    diffLocalDays(params.firstLocalDate, params.targetLocalDate),
  );

  if (gapDays <= 0) {
    const rawAcwr = atl / Math.max(ctl, 25);
    const status =
      daysSinceTarget < 14
        ? 'calibrating'
        : rawAcwr < 0.8
          ? 'undertraining'
          : rawAcwr <= 1.3
            ? 'optimal'
            : rawAcwr <= 1.5
              ? 'caution'
              : 'danger';
    return {
      atl: roundTo(atl, 2),
      ctl: roundTo(ctl, 2),
      rawAcwr: roundTo(rawAcwr, 3),
      rawAcwrUnrounded: rawAcwr,
      acwrDisplay: status === 'calibrating' ? null : roundTo(rawAcwr, 3),
      status,
      daysSinceFirstWorkout: daysSinceTarget,
    };
  }

  let stepResult: ReturnType<typeof stepEwmaLoad>;
  if (gapDays === 1) {
    stepResult = stepEwmaLoad({
      prevAtl: atl,
      prevCtl: ctl,
      dailyTotalLoadAu: 0,
      daysSinceFirstWorkout: daysSinceTarget,
    });
  } else if (gapDays <= MAX_DIRECT_EWMA_STEP_DAYS) {
    const preDays = gapDays - 1;
    for (let d = 1; d <= preDays; d += 1) {
      const dayDate = addLocalDays(params.priorLocalDate, d);
      const dSince = Math.max(0, diffLocalDays(params.firstLocalDate, dayDate));
      const mid = stepEwmaLoad({
        prevAtl: atl,
        prevCtl: ctl,
        dailyTotalLoadAu: 0,
        daysSinceFirstWorkout: dSince,
      });
      atl = mid.atl;
      ctl = mid.ctl;
    }
    stepResult = stepEwmaLoad({
      prevAtl: atl,
      prevCtl: ctl,
      dailyTotalLoadAu: 0,
      daysSinceFirstWorkout: daysSinceTarget,
    });
  } else {
    const preDays = gapDays - 1;
    atl = atl * (1 - EWMA_LAMBDA_ACUTE) ** preDays;
    ctl = ctl * (1 - EWMA_LAMBDA_CHRONIC) ** preDays;
    stepResult = stepEwmaLoad({
      prevAtl: atl,
      prevCtl: ctl,
      dailyTotalLoadAu: 0,
      daysSinceFirstWorkout: daysSinceTarget,
    });
  }

  return {
    atl: roundTo(stepResult.atl, 2),
    ctl: roundTo(stepResult.ctl, 2),
    rawAcwr: roundTo(stepResult.rawAcwr, 3),
    rawAcwrUnrounded: stepResult.rawAcwr,
    acwrDisplay:
      stepResult.acwrDisplay === null ? null : roundTo(stepResult.acwrDisplay, 3),
    status: stepResult.status,
    daysSinceFirstWorkout: daysSinceTarget,
  };
}

export interface UserPhysiologyProfile {
  sex: Sex;
  hrRest: number;
  hrMax: number;
  thresholdPaceSecPerKm: number | null;
}

function toUserPhysiology(user: User): UserPhysiologyProfile {
  return {
    sex: user.sex as Sex,
    hrRest: user.hrRest,
    hrMax: user.hrMax,
    thresholdPaceSecPerKm: user.thresholdPaceSecPerKm,
  };
}

function toExerciseDefinition(row: Exercise): ExerciseDefinition {
  return {
    id: row.id,
    nameZh: row.nameZh,
    nameEn: row.nameEn,
    aliases: Array.isArray(row.aliases) ? (row.aliases as string[]) : [],
    category: row.category as ExerciseDefinition['category'],
    equipment: row.equipment as ExerciseDefinition['equipment'],
    mechanics: row.mechanics as ExerciseDefinition['mechanics'],
    isUnilateral: row.isUnilateral,
    weightMode: row.weightMode as WeightMode,
    bodyweightFactor: Number(row.bodyweightFactor),
    primaryMuscles: row.primaryMuscles as PrimaryMuscleWeight[],
    secondaryMuscles: row.secondaryMuscles as SecondaryMuscleWeight[],
    defaultRestSec: row.defaultRestSec,
    radarAxis: (row.radarAxis as RadarAxis | null) ?? null,
    radarBenchmarkRatio:
      row.radarBenchmarkRatio === null ? undefined : Number(row.radarBenchmarkRatio),
  };
}

function sanitizeHrZonesInput(zones: unknown): CardioHrZonesSec | undefined {
  const parsed = parseCardioHrZones(zones);
  if (!parsed) return undefined;
  return hasPositiveHrZones(parsed) ? parsed : undefined;
}

function clampNumeric(value: number, max: number, decimals: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return Math.min(max, roundTo(value, decimals));
}

function safePositiveRounded(
  value: number | null | undefined,
  max: number,
  decimals: number,
): number | null {
  if (value === null || value === undefined || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const rounded = roundTo(value, decimals);
  if (rounded <= 0 || rounded > max) return null;
  return rounded;
}

export interface ComputedStrengthMetrics {
  setMetrics: Array<{
    clientId: string;
    weightEffectiveKg: number;
    e1rmKg: number | null;
  }>;
  loadAu: number;
  loadConfidence: ConfidenceLevel;
  muscleFatigueJson: Partial<Record<string, number>>;
}

export function computeStrengthMetricsForSession(params: {
  durationSec: number;
  sessionRpe: number | null;
  bodyweightKg: number;
  sets: ReadonlyArray<{
    clientId: string;
    exerciseId: string;
    setIndex: number;
    setType: SetType;
    weightInputKg: number;
    reps: number;
    rpe: number | null;
    isCompleted: boolean;
  }>;
  exerciseById: Map<string, Exercise>;
}): ComputedStrengthMetrics {
  const exDefMap = new Map<string, ExerciseDefinition>();
  for (const [id, ex] of params.exerciseById.entries()) {
    exDefMap.set(id, toExerciseDefinition(ex));
  }

  const setInputs: StrengthSetInput[] = [];
  const setMetrics: ComputedStrengthMetrics['setMetrics'] = [];

  for (const s of params.sets) {
    const ex = params.exerciseById.get(s.exerciseId);
    const wEffRaw = ex
      ? computeEffectiveWeight(
          s.weightInputKg,
          ex.weightMode as WeightMode,
          params.bodyweightKg,
          Number(ex.bodyweightFactor),
        )
      : s.weightInputKg;
    const wEff = clampNumeric(wEffRaw, PG_DECIMAL_8_2_MAX, 2);

    const e1rmRaw = computeEpleyE1RM(wEff, s.reps, s.setType).value;
    const e1rmKg =
      e1rmRaw !== null && Number.isFinite(e1rmRaw) && e1rmRaw >= 0
        ? Math.min(PG_DECIMAL_8_2_MAX, roundTo(e1rmRaw, 2))
        : null;

    setMetrics.push({
      clientId: s.clientId,
      weightEffectiveKg: wEff,
      e1rmKg,
    });

    setInputs.push({
      clientId: s.clientId,
      exerciseId: s.exerciseId,
      setIndex: s.setIndex,
      setType: s.setType,
      weightInputKg: s.weightInputKg,
      reps: s.reps,
      rpe: s.rpe ?? undefined,
      isCompleted: s.isCompleted,
    });
  }

  const durationMin = Math.max(0, params.durationSec / 60);
  const fatigue = computeStrengthMuscleFatigue(
    setInputs,
    exDefMap,
    params.bodyweightKg,
  );
  const load = computeStrengthSessionLoad(
    durationMin,
    setInputs,
    params.sessionRpe ?? undefined,
  );

  return {
    setMetrics,
    loadAu: clampNumeric(load.value, PG_DECIMAL_6_2_MAX, 2),
    loadConfidence: load.confidence,
    muscleFatigueJson: clampMuscleFatigueMap(fatigue.fatigueByMuscle),
  };
}

export interface ComputedCardioMetrics {
  loadAu: number;
  loadConfidence: ConfidenceLevel;
  muscleFatigueJson: Partial<Record<string, number>>;
  trimpScore: number | null;
  avgPaceSecPerKm: number | null;
  efficiencyFactor: number | null;
  estimatedVdot: number | null;
  hrZonesSec: CardioHrZonesSec | null;
}

export function computeCardioMetricsForSession(params: {
  sportSubtype: SportSubtype;
  durationSec: number;
  distanceM: number | null;
  elevationGainM: number | null;
  avgHr: number | null;
  hrZonesSec: CardioHrZonesSec | null;
  hrSamples?: ReadonlyArray<CardioHrSample>;
  sessionRpe: number | null;
  user: UserPhysiologyProfile;
}): ComputedCardioMetrics {
  const durationMin = Math.max(0, params.durationSec / 60);
  const cleanSamples =
    params.hrSamples && params.hrSamples.length > 0
      ? params.hrSamples.filter((s) => Number.isFinite(s.hr) && s.durationSec > 0)
      : undefined;

  let effectiveZones = sanitizeHrZonesInput(params.hrZonesSec);
  if (!effectiveZones && cleanSamples && cleanSamples.length > 0) {
    const binned = binHrSamplesIntoZones(
      cleanSamples.map((s) => ({ hr: s.hr, durationSec: s.durationSec })),
      params.user.hrRest,
      params.user.hrMax,
    );
    effectiveZones = sanitizeHrZonesInput(binned);
  }

  const cardioInput = {
    sportSubtype: params.sportSubtype,
    durationMin,
    distanceM: params.distanceM ?? undefined,
    elevationGainM: params.elevationGainM ?? undefined,
    avgHr: params.avgHr ?? undefined,
    hrSamples: cleanSamples ? [...cleanSamples] : undefined,
    hrZonesSec: effectiveZones,
    rpe: params.sessionRpe ?? undefined,
  };

  const load = computeCardioSessionLoad(cardioInput, {
    sex: params.user.sex,
    hrRest: params.user.hrRest,
    hrMax: params.user.hrMax,
    thresholdPaceSecPerKm: params.user.thresholdPaceSecPerKm ?? undefined,
  });

  const fatigue = computeCardioMuscleFatigue(cardioInput, {
    hrRest: params.user.hrRest,
    hrMax: params.user.hrMax,
  });

  const avgPaceSecPerKm =
    params.distanceM !== null && params.distanceM > 0 && params.durationSec > 0
      ? safePositiveRounded(
          params.durationSec / (params.distanceM / 1000),
          PG_DECIMAL_8_2_MAX,
          2,
        )
      : null;

  const efRaw =
    params.distanceM !== null && params.avgHr !== null
      ? computeEfficiencyFactor(params.distanceM, durationMin, params.avgHr)
      : null;
  const efficiencyFactor = safePositiveRounded(efRaw, PG_DECIMAL_7_4_MAX, 4);

  const isRunType = params.sportSubtype === 'run' || params.sportSubtype === 'trail_run';
  const vdotRaw =
    isRunType && params.distanceM !== null && params.distanceM >= 3000 && durationMin > 0
      ? computeVDOT(params.distanceM, durationMin)
      : null;
  const estimatedVdot = safePositiveRounded(vdotRaw, PG_DECIMAL_5_2_MAX, 2);

  const trimpRaw = load.breakdown.trimpScore;
  const trimpScore =
    trimpRaw !== null && Number.isFinite(trimpRaw) && trimpRaw >= 0
      ? Math.min(PG_DECIMAL_8_2_MAX, roundTo(trimpRaw, 2))
      : null;

  return {
    loadAu: clampNumeric(load.value, PG_DECIMAL_6_2_MAX, 2),
    loadConfidence: load.confidence,
    muscleFatigueJson: clampMuscleFatigueMap(fatigue.fatigueByMuscle),
    trimpScore,
    avgPaceSecPerKm,
    efficiencyFactor,
    estimatedVdot,
    hrZonesSec: effectiveZones ?? null,
  };
}

export interface RecomputeOptions {
  earliestLocalDate?: string;
  recomputeAllCardioSessions?: boolean;
  recomputePrs?: boolean;
  affectedExerciseIds?: ReadonlyArray<string>;
  recomputeCardioPrs?: boolean;
  nowMs?: number;
  userRow?: User;
  mutatedSessionIds?: ReadonlySet<string>;
}

export interface RecomputeResult {
  dailyLoadDelta: DailyLoadSeriesRow[];
  newPRs: PersonalRecord[];
}

type ActiveSessionLoaded = WorkoutSession & {
  strengthSets: StrengthSet[];
  cardioMetrics: CardioMetric | null;
};

async function recomputeAllCardioMetrics(
  tx: Prisma.TransactionClient,
  user: User,
): Promise<void> {
  const cardioSessions = await tx.workoutSession.findMany({
    where: { userId: user.id, sessionType: 'cardio', deletedAt: null },
    include: { cardioMetrics: true },
  });
  if (cardioSessions.length === 0) return;

  const physiology = toUserPhysiology(user);
  for (const session of cardioSessions) {
    const m = session.cardioMetrics;
    const computed = computeCardioMetricsForSession({
      sportSubtype: (session.sportSubtype ?? 'other') as SportSubtype,
      durationSec: session.durationSec,
      distanceM: m?.distanceM ?? null,
      elevationGainM: m?.elevationGainM === null || m?.elevationGainM === undefined ? null : Number(m.elevationGainM),
      avgHr: m?.avgHr ?? null,
      hrZonesSec: parseCardioHrZones(m?.hrZonesSec),
      sessionRpe: session.sessionRpe === null ? null : Number(session.sessionRpe),
      user: physiology,
    });

    await tx.workoutSession.update({
      where: { id: session.id },
      data: {
        loadAu: computed.loadAu,
        loadConfidence: computed.loadConfidence,
        muscleFatigueJson: computed.muscleFatigueJson as Prisma.InputJsonValue,
        updatedAt: new Date(),
      },
    });

    if (m) {
      await tx.cardioMetric.update({
        where: { sessionId: session.id },
        data: {
          trimpScore: computed.trimpScore,
          avgPaceSecPerKm: computed.avgPaceSecPerKm,
          efficiencyFactor: computed.efficiencyFactor,
          estimatedVdot: computed.estimatedVdot,
        },
      });
    }
  }
}

function buildDailyWarnings(params: {
  localDate: string;
  acwrStatus: 'calibrating' | 'undertraining' | 'optimal' | 'caution' | 'danger';
  rawAcwr: number;
  last3DaysTotalLoadAu: number;
  last14DaysCardioRatio: number | undefined;
  maxMainLiftE1rmDropPct4w: number | undefined;
  dayStrengthCount: number;
  dayCardioCount: number;
  daySessions: ReadonlyArray<ActiveSessionLoaded>;
  allStrengthSessions: ReadonlyArray<ActiveSessionLoaded>;
  allRunSessions: ReadonlyArray<ActiveSessionLoaded>;
  user: UserPhysiologyProfile;
}): InterferenceWarning[] {
  const { daySessions, allStrengthSessions, allRunSessions, user } = params;

  // Detect INT_01_LEG_HI_RUN: any run/trail_run on this local date paired with a heavy lower session ending within 24h before it
  let recentHeavyLowerSession:
    | { hoursAgo: number; maxQuadOrHamInitialFatigue: number }
    | undefined;
  let highIntensityRun:
    | { hrr?: number; distanceKm: number; intensityFactor: number }
    | undefined;

  const dayRuns = daySessions.filter(
    (s) =>
      s.sessionType === 'cardio' &&
      (s.sportSubtype === 'run' || s.sportSubtype === 'trail_run'),
  );
  const strengthCandidates = allStrengthSessions;

  for (const run of dayRuns) {
    const runEndMs = run.endedAt.getTime();
    const m = run.cardioMetrics;
    const distanceKm = m?.distanceM ? m.distanceM / 1000 : 0;
    const avgHr = m?.avgHr ?? null;
    const hrr =
      avgHr !== null && avgHr > 0
        ? computeHRR(avgHr, user.hrRest, user.hrMax)
        : undefined;
    const rpe = run.sessionRpe === null ? undefined : Number(run.sessionRpe);
    const fatigue = computeCardioMuscleFatigue(
      {
        sportSubtype: (run.sportSubtype ?? 'run') as SportSubtype,
        durationMin: run.durationSec / 60,
        distanceM: m?.distanceM ?? undefined,
        elevationGainM:
          m?.elevationGainM === null || m?.elevationGainM === undefined
            ? undefined
            : Number(m.elevationGainM),
        avgHr: avgHr ?? undefined,
        rpe,
      },
      user,
    );

    const qualifiesRun =
      (hrr !== undefined && hrr >= 0.77) ||
      (distanceKm >= 8 && fatigue.intensityFactor >= 1.2);
    if (!qualifiesRun) continue;

    let bestLeg: { hoursAgo: number; maxQuadOrHamInitialFatigue: number } | undefined;
    for (const leg of strengthCandidates) {
      const legEndMs = leg.endedAt.getTime();
      const hoursAgo = (runEndMs - legEndMs) / 3_600_000;
      if (hoursAgo < 0 || hoursAgo > 24) continue;
      const mf = clampMuscleFatigueMap(leg.muscleFatigueJson);
      const maxLegFatigue = Math.max(mf.quads ?? 0, mf.hamstrings ?? 0);
      if (maxLegFatigue >= 60) {
        if (!bestLeg || maxLegFatigue > bestLeg.maxQuadOrHamInitialFatigue) {
          bestLeg = { hoursAgo: roundTo(hoursAgo, 2), maxQuadOrHamInitialFatigue: maxLegFatigue };
        }
      }
    }

    if (bestLeg) {
      recentHeavyLowerSession = bestLeg;
      highIntensityRun = {
        ...(hrr !== undefined ? { hrr } : {}),
        distanceKm,
        intensityFactor: fatigue.intensityFactor,
      };
      break;
    }
  }

  // Detect INT_03_HI_RUN_BEFORE_LEG: heavy run within 18h before an actual heavy leg strength session on this local date
  let recentHeavyRunBeforeLegs:
    | { hoursAgo: number; baseRunImpact: number; upcomingPrimaryLegSession: boolean }
    | undefined;
  const dayLegSessions = daySessions.filter((s) => {
    if (s.sessionType !== 'strength') return false;
    const mf = clampMuscleFatigueMap(s.muscleFatigueJson);
    return Math.max(mf.quads ?? 0, mf.hamstrings ?? 0) >= 40;
  });
  if (dayLegSessions.length > 0) {
    const runCandidates = allRunSessions;
    for (const leg of dayLegSessions) {
      for (const run of runCandidates) {
        const hoursAgo = (leg.startedAt.getTime() - run.endedAt.getTime()) / 3_600_000;
        if (hoursAgo < 0 || hoursAgo > 18) continue;
        const m = run.cardioMetrics;
        const fatigue = computeCardioMuscleFatigue(
          {
            sportSubtype: (run.sportSubtype ?? 'run') as SportSubtype,
            durationMin: run.durationSec / 60,
            distanceM: m?.distanceM ?? undefined,
            elevationGainM:
              m?.elevationGainM === null || m?.elevationGainM === undefined
                ? undefined
                : Number(m.elevationGainM),
            avgHr: m?.avgHr ?? undefined,
            rpe: run.sessionRpe === null ? undefined : Number(run.sessionRpe),
          },
          { hrRest: user.hrRest, hrMax: user.hrMax },
        );
        if (fatigue.baseImpact >= 140) {
          recentHeavyRunBeforeLegs = {
            hoursAgo: roundTo(hoursAgo, 2),
            baseRunImpact: roundTo(fatigue.baseImpact, 2),
            upcomingPrimaryLegSession: true,
          };
          break;
        }
      }
      if (recentHeavyRunBeforeLegs) break;
    }
  }

  return evaluateInterferenceRules({
    acwrStatus: params.acwrStatus,
    rawAcwr: params.rawAcwr,
    last3DaysTotalLoadAu: params.last3DaysTotalLoadAu,
    recentHeavyLowerSession,
    highIntensityRun,
    recentHeavyRunBeforeLegs,
    last14DaysCardioRatio: params.last14DaysCardioRatio,
    maxMainLiftE1rmDropPct4w: params.maxMainLiftE1rmDropPct4w,
    hasSameDayDoubleSession: params.dayStrengthCount >= 1 && params.dayCardioCount >= 1,
  });
}

export type StrengthSessionForCrowding = {
  id: string;
  sessionType: string;
  strengthSets: ReadonlyArray<{
    isCompleted: boolean;
    setType: string;
    e1rmKg: Prisma.Decimal | number | null;
    exerciseId: string;
  }>;
};

export function computeMaxMainLiftE1rmDropPct4w(
  targetLocalDate: string,
  activeSessions: ReadonlyArray<StrengthSessionForCrowding>,
  sessionLocalDateMap: Map<string, string>,
  mainLiftExerciseIds: Set<string>,
): number | undefined {
  const recentStart = addLocalDays(targetLocalDate, -27);
  const priorStart = addLocalDays(targetLocalDate, -55);
  const priorEnd = addLocalDays(targetLocalDate, -28);

  const recentBest = new Map<string, number>();
  const priorBest = new Map<string, number>();

  for (const s of activeSessions) {
    if (s.sessionType !== 'strength') continue;
    const ld = sessionLocalDateMap.get(s.id);
    if (!ld || ld > targetLocalDate || ld < priorStart) continue;

    const bucket = ld >= recentStart ? recentBest : ld <= priorEnd ? priorBest : null;
    if (!bucket) continue;

    for (const st of s.strengthSets) {
      if (!st.isCompleted || st.setType !== 'working' || st.e1rmKg === null) continue;
      if (!mainLiftExerciseIds.has(st.exerciseId)) continue;
      const val = Number(st.e1rmKg);
      if (!Number.isFinite(val) || val <= 0) continue;
      const cur = bucket.get(st.exerciseId) ?? 0;
      if (val > cur) bucket.set(st.exerciseId, val);
    }
  }

  let maxDrop: number | undefined;
  for (const [exId, priorVal] of priorBest.entries()) {
    const recVal = recentBest.get(exId);
    if (recVal === undefined || priorVal <= 0) continue;
    const dropPct = ((priorVal - recVal) / priorVal) * 100;
    if (dropPct > 0 && (maxDrop === undefined || dropPct > maxDrop)) {
      maxDrop = roundTo(dropPct, 2);
    }
  }
  return maxDrop;
}

async function recomputeDailyLoadSnapshots(
  tx: Prisma.TransactionClient,
  user: User,
  earliestLocalDate: string | undefined,
  nowMs: number,
): Promise<DailyLoadSeriesRow[]> {
  const activeSessions = await tx.workoutSession.findMany({
    where: { userId: user.id, deletedAt: null, mergedIntoSessionId: null },
    include: {
      strengthSets: true,
      cardioMetrics: true,
    },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
  });

  if (activeSessions.length === 0) {
    await tx.dailyLoadSnapshot.deleteMany({ where: { userId: user.id } });
    return [];
  }

  const sessionLocalDateMap = new Map<string, string>();
  const sessionsByLocalDate = new Map<string, ActiveSessionLoaded[]>();
  const allStrengthSessions: ActiveSessionLoaded[] = [];
  const allRunSessions: ActiveSessionLoaded[] = [];
  const dailyTotals = new Map<
    string,
    { strengthAu: number; cardioAu: number; strengthCount: number; cardioCount: number }
  >();
  const exerciseIdSet = new Set<string>();

  for (const s of activeSessions) {
    const ld = formatLocalDate(s.startedAt, user.timezone);
    sessionLocalDateMap.set(s.id, ld);
    const dayList = sessionsByLocalDate.get(ld);
    if (dayList) dayList.push(s);
    else sessionsByLocalDate.set(ld, [s]);
    if (s.sessionType === 'strength') {
      allStrengthSessions.push(s);
    } else if (s.sportSubtype === 'run' || s.sportSubtype === 'trail_run') {
      allRunSessions.push(s);
    }
    const cur = dailyTotals.get(ld) ?? {
      strengthAu: 0,
      cardioAu: 0,
      strengthCount: 0,
      cardioCount: 0,
    };
    const loadAu = Math.max(0, Number(s.loadAu));
    if (s.sessionType === 'strength') {
      cur.strengthAu += loadAu;
      cur.strengthCount += 1;
      for (const st of s.strengthSets) exerciseIdSet.add(st.exerciseId);
    } else {
      cur.cardioAu += loadAu;
      cur.cardioCount += 1;
    }
    dailyTotals.set(ld, cur);
  }

  const mainLiftIds = new Set<string>();
  if (exerciseIdSet.size > 0) {
    const exRows = await tx.exercise.findMany({
      where: { id: { in: [...exerciseIdSet] }, radarAxis: { not: null } },
      select: { id: true },
    });
    for (const ex of exRows) mainLiftIds.add(ex.id);
  }

  const allSessionDates = [...dailyTotals.keys()].sort();
  const firstLocalDate = allSessionDates[0]!;
  const latestSessionLocalDate = allSessionDates[allSessionDates.length - 1]!;
  const todayLocalDate = formatLocalDate(new Date(nowMs), user.timezone);
  const endLocalDate = maxLocalDate(todayLocalDate, latestSessionLocalDate);

  // Clean up any stale snapshots outside [firstLocalDate, endLocalDate]
  await tx.dailyLoadSnapshot.deleteMany({
    where: {
      userId: user.id,
      OR: [
        { localDate: { lt: parseDbDate(firstLocalDate) } },
        { localDate: { gt: parseDbDate(endLocalDate) } },
      ],
    },
  });

  let startLocalDate = earliestLocalDate
    ? maxLocalDate(firstLocalDate, earliestLocalDate)
    : firstLocalDate;

  let prevAtl = 0;
  let prevCtl = 0;
  if (startLocalDate > firstLocalDate) {
    const prevDate = addLocalDays(startLocalDate, -1);
    const prevSnap = await tx.dailyLoadSnapshot.findUnique({
      where: {
        userId_localDate: {
          userId: user.id,
          localDate: parseDbDate(prevDate),
        },
      },
    });
    if (prevSnap) {
      prevAtl = Math.max(0, Number(prevSnap.atl7d));
      prevCtl = Math.max(0, Number(prevSnap.ctl28d));
    } else {
      // Missing preceding snapshot: recompute cleanly from firstLocalDate
      startLocalDate = firstLocalDate;
    }
  }

  const physiology = toUserPhysiology(user);
  const rowsToInsert: Prisma.DailyLoadSnapshotCreateManyInput[] = [];
  const seriesOut: DailyLoadSeriesRow[] = [];
  const rollingDays: Array<{ localDate: string; cardioAu: number; totalAu: number }> = [];

  // Pre-seed rolling window before startLocalDate for accurate 3d & 14d metrics
  for (let offset = -13; offset < 0; offset += 1) {
    const d = addLocalDays(startLocalDate, offset);
    const totals = dailyTotals.get(d);
    const cAu = totals?.cardioAu ?? 0;
    const tAu = (totals?.strengthAu ?? 0) + cAu;
    rollingDays.push({ localDate: d, cardioAu: cAu, totalAu: tAu });
  }

  const recentStart = maxLocalDate(
    firstLocalDate,
    addLocalDays(endLocalDate, -(RECENT_CONTIGUOUS_WINDOW_DAYS - 1)),
  );
  let nextSessionIdx = 0;
  while (
    nextSessionIdx < allSessionDates.length &&
    allSessionDates[nextSessionIdx]! < startLocalDate
  ) {
    nextSessionIdx += 1;
  }
  let lastActiveDate: string | undefined =
    nextSessionIdx > 0 ? allSessionDates[nextSessionIdx - 1] : undefined;

  let currentDate = startLocalDate;
  while (currentDate <= endLocalDate) {
    const totals = dailyTotals.get(currentDate) ?? {
      strengthAu: 0,
      cardioAu: 0,
      strengthCount: 0,
      cardioCount: 0,
    };
    if (dailyTotals.has(currentDate)) {
      lastActiveDate = currentDate;
      while (
        nextSessionIdx < allSessionDates.length &&
        allSessionDates[nextSessionIdx]! <= currentDate
      ) {
        nextSessionIdx += 1;
      }
    }

    const totalLoadAu = roundTo(totals.strengthAu + totals.cardioAu, 2);
    rollingDays.push({
      localDate: currentDate,
      cardioAu: totals.cardioAu,
      totalAu: totalLoadAu,
    });
    if (rollingDays.length > 14) rollingDays.shift();

    const daysSinceFirstWorkout = diffLocalDays(firstLocalDate, currentDate);
    const step = stepEwmaLoad({
      prevAtl,
      prevCtl,
      dailyTotalLoadAu: totalLoadAu,
      daysSinceFirstWorkout,
    });
    prevAtl = step.atl;
    prevCtl = step.ctl;

    const last3 = rollingDays.slice(-3);
    const last3DaysTotalLoadAu = roundTo(
      last3.reduce((acc, r) => acc + r.totalAu, 0),
      2,
    );
    const last14 = rollingDays.slice(-14);
    const sum14Cardio = last14.reduce((acc, r) => acc + r.cardioAu, 0);
    const sum14Total = last14.reduce((acc, r) => acc + r.totalAu, 0);
    const last14DaysCardioRatio =
      sum14Total > 0 ? roundTo(sum14Cardio / sum14Total, 4) : undefined;

    const maxMainLiftE1rmDropPct4w =
      last14DaysCardioRatio !== undefined && last14DaysCardioRatio > 0.75
        ? computeMaxMainLiftE1rmDropPct4w(
            currentDate,
            allStrengthSessions,
            sessionLocalDateMap,
            mainLiftIds,
          )
        : undefined;

    const activeWarnings = buildDailyWarnings({
      localDate: currentDate,
      acwrStatus: step.status,
      rawAcwr: step.rawAcwr,
      last3DaysTotalLoadAu,
      last14DaysCardioRatio,
      maxMainLiftE1rmDropPct4w,
      dayStrengthCount: totals.strengthCount,
      dayCardioCount: totals.cardioCount,
      daySessions: sessionsByLocalDate.get(currentDate) ?? [],
      allStrengthSessions,
      allRunSessions,
      user: physiology,
    });

    const acwrDb =
      step.acwrDisplay === null
        ? null
        : Math.min(PG_DECIMAL_6_3_MAX, roundTo(step.acwrDisplay, 3));

    rowsToInsert.push({
      userId: user.id,
      localDate: parseDbDate(currentDate),
      strengthLoadAu: Math.min(PG_DECIMAL_7_2_MAX, roundTo(totals.strengthAu, 2)),
      cardioLoadAu: Math.min(PG_DECIMAL_7_2_MAX, roundTo(totals.cardioAu, 2)),
      totalLoadAu: Math.min(PG_DECIMAL_7_2_MAX, totalLoadAu),
      atl7d: Math.min(PG_DECIMAL_7_2_MAX, roundTo(step.atl, 2)),
      ctl28d: Math.min(PG_DECIMAL_7_2_MAX, roundTo(step.ctl, 2)),
      acwr: acwrDb,
      acwrStatus: step.status,
      activeWarningsJson: activeWarnings as unknown as Prisma.InputJsonValue,
    });

    seriesOut.push({
      localDate: currentDate,
      totalLoadAu,
      atl: roundTo(step.atl, 2),
      ctl: roundTo(step.ctl, 2),
      rawAcwr: roundTo(step.rawAcwr, 3),
      acwrDisplay: step.acwrDisplay === null ? null : roundTo(step.acwrDisplay, 3),
      status: step.status,
      daysSinceFirstWorkout,
    });

    if (currentDate >= endLocalDate) break;

    const nextCalendarDay = addLocalDays(currentDate, 1);
    const nextActive = allSessionDates[nextSessionIdx];
    const nextMandatory =
      currentDate < recentStart
        ? nextActive
          ? minLocalDate(nextActive, recentStart)
          : recentStart
        : nextCalendarDay;

    if (nextCalendarDay >= nextMandatory) {
      currentDate = nextCalendarDay;
    } else {
      const daysSinceLastActive = lastActiveDate
        ? diffLocalDays(lastActiveDate, currentDate)
        : CLUSTER_DECAY_MAX_DAYS;
      if (
        daysSinceLastActive >= CLUSTER_DECAY_MAX_DAYS ||
        (daysSinceLastActive >= CLUSTER_DECAY_MIN_DAYS &&
          step.atl < 0.005 &&
          step.ctl < 0.005)
      ) {
        const gapDays = diffLocalDays(nextCalendarDay, nextMandatory);
        prevAtl = prevAtl * (1 - EWMA_LAMBDA_ACUTE) ** gapDays;
        prevCtl = prevCtl * (1 - EWMA_LAMBDA_CHRONIC) ** gapDays;
        rollingDays.length = 0;
        for (let offset = -13; offset < 0; offset += 1) {
          const d = addLocalDays(nextMandatory, offset);
          const t = dailyTotals.get(d);
          const cAu = t?.cardioAu ?? 0;
          rollingDays.push({
            localDate: d,
            cardioAu: cAu,
            totalAu: (t?.strengthAu ?? 0) + cAu,
          });
        }
        currentDate = nextMandatory;
      } else {
        currentDate = nextCalendarDay;
      }
    }
  }

  await tx.dailyLoadSnapshot.deleteMany({
    where: {
      userId: user.id,
      localDate: {
        gte: parseDbDate(startLocalDate),
        lte: parseDbDate(endLocalDate),
      },
    },
  });

  const CREATE_MANY_CHUNK_SIZE = 500;
  for (let i = 0; i < rowsToInsert.length; i += CREATE_MANY_CHUNK_SIZE) {
    await tx.dailyLoadSnapshot.createMany({
      data: rowsToInsert.slice(i, i + CREATE_MANY_CHUNK_SIZE),
    });
  }

  if (seriesOut.length <= MAX_DAILY_LOAD_DELTA_ROWS) {
    return seriesOut;
  }

  const activeDateSet = new Set(allSessionDates);
  const pinned = seriesOut.filter((r) => activeDateSet.has(r.localDate));
  if (pinned.length >= MAX_DAILY_LOAD_DELTA_ROWS) {
    return seriesOut.slice(-MAX_DAILY_LOAD_DELTA_ROWS);
  }
  const tailCount = MAX_DAILY_LOAD_DELTA_ROWS - pinned.length;
  const tail = seriesOut.slice(-tailCount);
  const mergedByDate = new Map<string, DailyLoadSeriesRow>();
  for (const row of [...pinned, ...tail]) {
    mergedByDate.set(row.localDate, row);
  }
  return [...mergedByDate.values()].sort((a, b) =>
    a.localDate.localeCompare(b.localDate),
  );
}

async function recomputeStrengthPrsForExercises(
  tx: Prisma.TransactionClient,
  user: User,
  exerciseIds: string[],
  priorKeyMap: Map<string, number>,
  mutatedSessionIds: ReadonlySet<string> | undefined,
): Promise<PersonalRecord[]> {
  if (exerciseIds.length === 0) return [];
  const canonicalIds = [...new Set(exerciseIds.map((id) => id.toLowerCase()))];

  // Clear existing PR rows for affected exercises first to avoid uq_pr_user_current_best violation
  await tx.personalRecord.updateMany({
    where: {
      userId: user.id,
      exerciseKey: { in: canonicalIds },
      isCurrent: true,
    },
    data: { isCurrent: false },
  });
  await tx.personalRecord.deleteMany({
    where: {
      userId: user.id,
      exerciseKey: { in: canonicalIds },
    },
  });

  const exRows = await tx.exercise.findMany({
    where: { id: { in: canonicalIds } },
  });
  const exDefMap = new Map<string, ExerciseDefinition>();
  const exRowMap = new Map<string, Exercise>();
  for (const ex of exRows) {
    const canon = ex.id.toLowerCase();
    exDefMap.set(canon, toExerciseDefinition({ ...ex, id: canon }));
    exRowMap.set(canon, ex);
  }

  const sessions = await tx.workoutSession.findMany({
    where: {
      userId: user.id,
      sessionType: 'strength',
      deletedAt: null,
      mergedIntoSessionId: null,
      strengthSets: { some: { exerciseId: { in: canonicalIds } } },
    },
    include: {
      strengthSets: {
        where: { exerciseId: { in: canonicalIds } },
        orderBy: [{ orderIndex: 'asc' }, { setIndex: 'asc' }],
      },
    },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
  });

  const runningBests: Record<string, StrengthPriorBest> = {};
  type DraftPr = {
    sessionId: string;
    exerciseId: string;
    exerciseKey: string;
    recordType: 'e1rm' | 'max_weight' | 'session_volume';
    value: number;
    previousValue: number | null;
    achievedAt: Date;
    isCurrent: boolean;
  };
  const draftsByKey = new Map<string, DraftPr[]>();

  for (const session of sessions) {
    // Preserve bodyweight_snapshot_kg verbatim (never retroactively substitute later currentWeightKg)
    const bwKg = safePositiveDecimal(session.bodyweightSnapshotKg) ?? 0;

    const setInputs: StrengthSetInput[] = session.strengthSets.map((s) => ({
      clientId: s.clientId,
      exerciseId: s.exerciseId.toLowerCase(),
      setIndex: s.setIndex,
      setType: s.setType as SetType,
      weightInputKg: Number(s.weightInputKg),
      reps: s.reps,
      rpe: s.rpe === null ? undefined : Number(s.rpe),
      isCompleted: s.isCompleted,
    }));

    const detected = detectStrengthPRs(setInputs, exDefMap, bwKg, runningBests);
    for (const pr of detected) {
      const value = safePositiveRounded(pr.value, PG_DECIMAL_12_4_MAX, 4);
      if (value === null) continue;
      const previousValue =
        pr.previousValue !== null && Number.isFinite(pr.previousValue) && pr.previousValue >= 0
          ? Math.min(PG_DECIMAL_12_4_MAX, roundTo(pr.previousValue, 4))
          : null;

      const curBest = runningBests[pr.exerciseId] ?? {};
      if (pr.recordType === 'e1rm') curBest.e1rmKg = pr.value;
      if (pr.recordType === 'max_weight') curBest.maxWeightKg = pr.value;
      if (pr.recordType === 'session_volume') curBest.sessionVolumeKg = pr.value;
      runningBests[pr.exerciseId] = curBest;

      const groupKey = `${pr.recordType}:${pr.exerciseId}`;
      const list = draftsByKey.get(groupKey) ?? [];
      list.push({
        sessionId: session.id,
        exerciseId: pr.exerciseId,
        exerciseKey: pr.exerciseId,
        recordType: pr.recordType,
        value,
        previousValue,
        achievedAt: session.endedAt,
        isCurrent: false,
      });
      draftsByKey.set(groupKey, list);
    }
  }

  const newPrsOut: PersonalRecord[] = [];
  for (const list of draftsByKey.values()) {
    const last = list[list.length - 1];
    if (last) last.isCurrent = true;

    for (const item of list) {
      const created = await tx.personalRecord.create({
        data: {
          userId: user.id,
          sessionId: item.sessionId,
          exerciseId: item.exerciseId,
          exerciseKey: item.exerciseKey,
          recordType: item.recordType,
          value: item.value,
          previousValue: item.previousValue,
          achievedAt: item.achievedAt,
          isCurrent: item.isCurrent,
        },
      });
      if (mutatedSessionIds?.has(item.sessionId)) {
        const lookupKey = `${item.sessionId}:${item.recordType}:${item.exerciseKey}`;
        const prevVal = priorKeyMap.get(lookupKey);
        if (prevVal === undefined || Math.abs(prevVal - item.value) > 0.0001) {
          const ex = exRowMap.get(item.exerciseId);
          newPrsOut.push(
            serializePersonalRecord({
              ...created,
              exercise: ex ? { slug: ex.slug, nameZh: ex.nameZh, nameEn: ex.nameEn } : null,
            }),
          );
        }
      }
    }
  }

  return newPrsOut;
}

async function recomputeCardioPrs(
  tx: Prisma.TransactionClient,
  user: User,
  priorKeyMap: Map<string, number>,
  mutatedSessionIds: ReadonlySet<string> | undefined,
): Promise<PersonalRecord[]> {
  // Clear existing cardio PR rows first (partial unique index uq_pr_user_current_best)
  await tx.personalRecord.updateMany({
    where: { userId: user.id, exerciseKey: 'cardio', isCurrent: true },
    data: { isCurrent: false },
  });
  await tx.personalRecord.deleteMany({
    where: { userId: user.id, exerciseKey: 'cardio' },
  });

  const cardioSessions = await tx.workoutSession.findMany({
    where: {
      userId: user.id,
      sessionType: 'cardio',
      deletedAt: null,
      mergedIntoSessionId: null,
    },
    include: { cardioMetrics: true },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
  });

  const priorBests: CardioPriorBests = {};
  type DraftCardioPr = {
    sessionId: string;
    recordType: 'cardio_5k' | 'cardio_10k' | 'cardio_half' | 'cardio_ef';
    value: number;
    previousValue: number | null;
    achievedAt: Date;
    isCurrent: boolean;
  };
  const draftsByType = new Map<string, DraftCardioPr[]>();

  for (const session of cardioSessions) {
    const m = session.cardioMetrics;
    if (!m) continue;
    const splits: CardioSplit[] | null = parseCardioSplits(m.splitsJson);
    const detected = detectCardioPRs(
      {
        sportSubtype: (session.sportSubtype ?? 'other') as SportSubtype,
        durationMin: session.durationSec / 60,
        durationSec: session.durationSec,
        distanceM: m.distanceM ?? undefined,
        avgHr: m.avgHr ?? undefined,
        hrRest: user.hrRest,
        hrMax: user.hrMax,
        efficiencyFactor:
          m.efficiencyFactor === null ? undefined : Number(m.efficiencyFactor),
        splits: splits ?? undefined,
      },
      priorBests,
    );

    for (const pr of detected) {
      const value = safePositiveRounded(pr.value, PG_DECIMAL_12_4_MAX, 4);
      if (value === null) continue;
      const previousValue =
        pr.previousValue !== null && Number.isFinite(pr.previousValue) && pr.previousValue >= 0
          ? Math.min(PG_DECIMAL_12_4_MAX, roundTo(pr.previousValue, 4))
          : null;

      if (pr.recordType === 'cardio_5k') priorBests.cardio5kSec = pr.value;
      if (pr.recordType === 'cardio_10k') priorBests.cardio10kSec = pr.value;
      if (pr.recordType === 'cardio_half') priorBests.cardioHalfSec = pr.value;
      if (pr.recordType === 'cardio_ef') priorBests.cardioEf = pr.value;

      const list = draftsByType.get(pr.recordType) ?? [];
      list.push({
        sessionId: session.id,
        recordType: pr.recordType,
        value,
        previousValue,
        achievedAt: session.endedAt,
        isCurrent: false,
      });
      draftsByType.set(pr.recordType, list);
    }
  }

  const newPrsOut: PersonalRecord[] = [];
  for (const list of draftsByType.values()) {
    const last = list[list.length - 1];
    if (last) last.isCurrent = true;

    for (const item of list) {
      const created = await tx.personalRecord.create({
        data: {
          userId: user.id,
          sessionId: item.sessionId,
          exerciseId: null,
          exerciseKey: 'cardio',
          recordType: item.recordType,
          value: item.value,
          previousValue: item.previousValue,
          achievedAt: item.achievedAt,
          isCurrent: item.isCurrent,
        },
      });
      if (mutatedSessionIds?.has(item.sessionId)) {
        const lookupKey = `${item.sessionId}:${item.recordType}:cardio`;
        const prevVal = priorKeyMap.get(lookupKey);
        if (prevVal === undefined || Math.abs(prevVal - item.value) > 0.0001) {
          newPrsOut.push(serializePersonalRecord({ ...created, exercise: null }));
        }
      }
    }
  }

  return newPrsOut;
}

export async function snapshotExistingPrKeys(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<Map<string, number>> {
  const existing = await tx.personalRecord.findMany({
    where: { userId },
    select: { sessionId: true, recordType: true, exerciseKey: true, value: true },
  });
  const map = new Map<string, number>();
  for (const row of existing) {
    map.set(`${row.sessionId}:${row.recordType}:${row.exerciseKey}`, Number(row.value));
  }
  return map;
}

export async function recomputeUserFromDate(
  tx: Prisma.TransactionClient,
  userId: string,
  options: RecomputeOptions = {},
  priorPrKeyMap?: Map<string, number>,
): Promise<RecomputeResult> {
  const user =
    options.userRow ??
    (await tx.user.findUnique({ where: { id: userId } }));
  if (!user || user.deletedAt !== null) {
    return { dailyLoadDelta: [], newPRs: [] };
  }

  if (options.recomputeAllCardioSessions) {
    await recomputeAllCardioMetrics(tx, user);
  }

  const nowMs = options.nowMs ?? Date.now();
  const dailyLoadDelta = await recomputeDailyLoadSnapshots(
    tx,
    user,
    options.earliestLocalDate,
    nowMs,
  );

  const newPRs: PersonalRecord[] = [];
  if (options.recomputePrs !== false) {
    const priorKeys = priorPrKeyMap ?? new Map<string, number>();
    let targetExercises = options.affectedExerciseIds
      ? [...new Set(options.affectedExerciseIds.map((id) => id.toLowerCase()))]
      : [];

    if (options.affectedExerciseIds === undefined) {
      // Full strength PR refresh (e.g., full recompute)
      const [setExRows, prExRows] = await Promise.all([
        tx.strengthSet.findMany({
          where: { session: { userId } },
          select: { exerciseId: true },
          distinct: ['exerciseId'],
        }),
        tx.personalRecord.findMany({
          where: { userId, exerciseId: { not: null } },
          select: { exerciseId: true },
          distinct: ['exerciseId'],
        }),
      ]);
      const idSet = new Set<string>();
      for (const r of setExRows) idSet.add(r.exerciseId.toLowerCase());
      for (const r of prExRows) {
        if (r.exerciseId) idSet.add(r.exerciseId.toLowerCase());
      }
      targetExercises = [...idSet];
    }

    if (targetExercises.length > 0) {
      const strPrs = await recomputeStrengthPrsForExercises(
        tx,
        user,
        targetExercises,
        priorKeys,
        options.mutatedSessionIds,
      );
      newPRs.push(...strPrs);
    }

    if (options.recomputeCardioPrs) {
      const cardioPrs = await recomputeCardioPrs(
        tx,
        user,
        priorKeys,
        options.mutatedSessionIds,
      );
      newPRs.push(...cardioPrs);
    }
  }

  return { dailyLoadDelta, newPRs };
}

export async function computeRecoverySnapshotForUser(
  prisma: PrismaClient,
  user: User,
  nowMs: number,
  view: HeatmapView,
) {
  const windowStart = new Date(nowMs - 14 * 86_400_000);
  const sessions = await prisma.workoutSession.findMany({
    where: {
      userId: user.id,
      deletedAt: null,
      mergedIntoSessionId: null,
      endedAt: { gte: windowStart, lte: new Date(nowMs) },
    },
    orderBy: [{ endedAt: 'asc' }],
  });

  const events: FatigueEvent[] = sessions.map((s) => ({
    id: s.id,
    title: s.title,
    source: s.sessionType as 'strength' | 'cardio',
    endedAtMs: s.endedAt.getTime(),
    fatigueByMuscle: clampMuscleFatigueMap(s.muscleFatigueJson) as MuscleFatigueMap,
  }));

  return computeMuscleRecoverySnapshot(events, nowMs, view);
}

export async function computeWeeklyMuscleVolumeForUser(
  prisma: PrismaClient,
  user: User,
  weekParam: string,
  nowMs: number,
): Promise<MuscleVolumeResponse> {
  const todayLocalDate = formatLocalDate(new Date(nowMs), user.timezone);
  const resolvedWeek = resolveWeekSpec(weekParam, todayLocalDate);
  if (!resolvedWeek) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'Week parameter must fall within 1970-01-01 to 2099-12-31',
    );
  }
  const { weekStart, weekEnd, nextMonday } = resolvedWeek;
  const { startUtcMs, endExclusiveUtcMs } = getLocalDateRangeBoundsUtc(
    weekStart,
    nextMonday,
    user.timezone,
  );

  const sessions = await prisma.workoutSession.findMany({
    where: {
      userId: user.id,
      deletedAt: null,
      mergedIntoSessionId: null,
      startedAt: {
        gte: new Date(startUtcMs),
        lt: new Date(endExclusiveUtcMs),
      },
    },
    include: {
      strengthSets: {
        include: { exercise: true },
      },
    },
    orderBy: [{ startedAt: 'asc' }],
  });

  const events: WeeklyMuscleVolumeEvent[] = [];
  for (const session of sessions) {
    if (session.sessionType === 'strength') {
      const exDefMap = new Map<string, ExerciseDefinition>();
      const setInputs: StrengthSetInput[] = [];
      for (const st of session.strengthSets) {
        exDefMap.set(st.exerciseId, toExerciseDefinition(st.exercise));
        setInputs.push({
          clientId: st.clientId,
          exerciseId: st.exerciseId,
          setIndex: st.setIndex,
          setType: st.setType as SetType,
          weightInputKg: Number(st.weightInputKg),
          reps: st.reps,
          rpe: st.rpe === null ? undefined : Number(st.rpe),
          isCompleted: st.isCompleted,
        });
      }
      const bwKg = safePositiveDecimal(session.bodyweightSnapshotKg) ?? 0;
      const fatigueResult = computeStrengthMuscleFatigue(setInputs, exDefMap, bwKg);
      events.push({
        sessionId: session.id,
        title: session.title,
        sessionType: 'strength',
        startedAt: session.startedAt.toISOString(),
        effectiveSetsByMuscle: fatigueResult.effectiveSetsByMuscle,
      });
    } else {
      events.push({
        sessionId: session.id,
        title: session.title,
        sessionType: 'cardio',
        startedAt: session.startedAt.toISOString(),
        cardioImpactByMuscle: clampMuscleFatigueMap(
          session.muscleFatigueJson,
        ) as MuscleFatigueMap,
      });
    }
  }

  const rawItems = computeWeeklyMuscleVolume(events, {
    weekStartMs: startUtcMs,
    weekEndMs: endExclusiveUtcMs,
  });

  // Zod v4 strips the extra `cardioImpact` property emitted by science-engine
  return MuscleVolumeResponseSchema.parse({
    weekStart,
    weekEnd,
    items: rawItems,
  });
}

export async function computeHexagonForUser(
  prisma: PrismaClient,
  user: User,
  nowMs: number,
): Promise<HexagonInsightsResponse> {
  const window90dStart = new Date(nowMs - 90 * 86_400_000);
  const window28dStart = new Date(nowMs - 28 * 86_400_000);

  const sessions = await prisma.workoutSession.findMany({
    where: {
      userId: user.id,
      deletedAt: null,
      mergedIntoSessionId: null,
      startedAt: { gte: window90dStart, lte: new Date(nowMs) },
    },
    include: {
      strengthSets: {
        include: { exercise: true },
      },
      cardioMetrics: true,
    },
    orderBy: [{ startedAt: 'desc' }],
  });

  let upperPushE1rmKg: number | undefined;
  let upperPullE1rmKg: number | undefined;
  let lowerStrengthE1rmKg: number | undefined;
  let coreFunctionalTotalKg: number | undefined;
  let bestVdot: number | undefined;
  let longestRunKm: number | undefined;
  let bestEfficiencyFactor: number | undefined;
  let cardioLoad28d = 0;
  let hasCardioIn90d = false;
  let latestSnapshotBw: number | null = null;

  for (const session of sessions) {
    if (latestSnapshotBw === null && session.bodyweightSnapshotKg !== null) {
      latestSnapshotBw = safePositiveDecimal(session.bodyweightSnapshotKg);
    }

    if (session.sessionType === 'strength') {
      for (const st of session.strengthSets) {
        if (!st.isCompleted || st.setType !== 'working') continue;
        const axis = st.exercise.radarAxis as RadarAxis | null;
        if (!axis) continue;

        const ratio =
          st.exercise.radarBenchmarkRatio === null
            ? undefined
            : Number(st.exercise.radarBenchmarkRatio);

        if (axis === 'core_functional') {
          const isCarrySled =
            st.exercise.slug !== null && CARRY_SLED_SLUGS.has(st.exercise.slug);
          const rawScoreInput = isCarrySled
            ? Number(st.weightEffectiveKg)
            : st.e1rmKg !== null
              ? Number(st.e1rmKg)
              : 0;
          if (rawScoreInput > 0) {
            const normalized = applyRadarBenchmarkRatio(rawScoreInput, ratio);
            if (normalized > (coreFunctionalTotalKg ?? 0)) {
              coreFunctionalTotalKg = normalized;
            }
          }
          continue;
        }

        if (st.setType !== 'working' || st.e1rmKg === null) continue;
        const e1rm = Number(st.e1rmKg);
        if (!Number.isFinite(e1rm) || e1rm <= 0) continue;
        const normalized = applyRadarBenchmarkRatio(e1rm, ratio);
        if (normalized <= 0) continue;

        if (axis === 'upper_push' && normalized > (upperPushE1rmKg ?? 0)) {
          upperPushE1rmKg = normalized;
        } else if (axis === 'upper_pull' && normalized > (upperPullE1rmKg ?? 0)) {
          upperPullE1rmKg = normalized;
        } else if (axis === 'lower_strength' && normalized > (lowerStrengthE1rmKg ?? 0)) {
          lowerStrengthE1rmKg = normalized;
        }
      }
    } else {
      hasCardioIn90d = true;
      if (session.startedAt >= window28dStart) {
        cardioLoad28d += Math.max(0, Number(session.loadAu));
      }
      const m = session.cardioMetrics;
      if (!m) continue;

      const isRun = session.sportSubtype === 'run' || session.sportSubtype === 'trail_run';
      if (isRun && m.distanceM !== null && m.distanceM > 0) {
        const km = m.distanceM / 1000;
        if (km > (longestRunKm ?? 0)) {
          longestRunKm = km;
        }
        const vdot = safePositiveDecimal(m.estimatedVdot);
        if (vdot !== null && vdot > (bestVdot ?? 0)) {
          bestVdot = vdot;
        }
      }
      const ef = safePositiveDecimal(m.efficiencyFactor);
      const durationMin = session.durationSec / 60;
      const avgHr = m.avgHr;
      const hrr =
        avgHr !== null && avgHr > 0 && user.hrMax > user.hrRest
          ? computeHRR(avgHr, user.hrRest, user.hrMax)
          : null;
      if (
        isRun &&
        ef !== null &&
        hrr !== null &&
        isEligibleForEfPR(durationMin, hrr) &&
        ef > (bestEfficiencyFactor ?? 0)
      ) {
        bestEfficiencyFactor = ef;
      }
    }
  }

  const bodyweightKg =
    safePositiveDecimal(user.currentWeightKg) ?? latestSnapshotBw ?? 70;

  const summary = computeHexagonInsightsSummary({
    sex: user.sex as Sex,
    bodyweightKg,
    upperPushE1rmKg,
    upperPullE1rmKg,
    lowerStrengthE1rmKg,
    coreFunctionalTotalKg,
    bestVdot,
    longestRunKm,
    weeklyAvgCardioAu: hasCardioIn90d ? roundTo(cardioLoad28d / 4, 2) : undefined,
    bestEfficiencyFactor,
  });

  return {
    radar: summary.radar,
    imbalanceDiagnosisZh: summary.imbalanceDiagnosisZh,
    promotionTargets: summary.promotionTargets.slice(0, 3),
    updatedAt: new Date(nowMs).toISOString(),
  };
}

export function computeEarliestDate(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return minLocalDate(a, b);
}
