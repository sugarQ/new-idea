import { Prisma, type PrismaClient, type User } from '@prisma/client';
import { Hono } from 'hono';
import {
  DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
  DEFAULT_FUZZY_MAX_START_DIFF_SEC,
  compareFuzzyCardioDuplicate,
} from '@forgestride/science-engine';
import {
  ExerciseIdOrSlugSchema,
  SyncMutationSchema,
  SyncMutationsEnvelopeSchema,
  UuidSchema,
  type CardioHrSample,
  type ProteinStatus,
  type SetType,
  type SportSubtype,
  type SyncMutation,
  type SyncMutationResultItem,
  type SyncMutationsResponse,
  type WorkoutSource,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { sha256Hex } from '../lib/crypto';
import {
  formatLocalDate,
  isSupportedLocalDate,
  isSupportedTimestampMs,
  parseDbDate,
} from '../lib/date-time';
import { AppError } from '../lib/errors';
import { resolveExercisesByRef } from '../lib/exercise-resolver';
import {
  roundTo,
  safePositiveDecimal,
  serializeBodyLog,
  serializeSessionDetail,
} from '../lib/serializers';
import {
  inspectJsonHygiene,
  jsonHygieneErrorMessage,
  truncateUtf16Safe,
} from '../lib/validation';
import {
  PG_INPUT_SQLSTATES,
  PG_UNKNOWN_INPUT_SQLSTATE_RE,
} from '../middlewares/error-handler';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import {
  alignHrSampleCountForPersistedComparison,
  findExactCardioDuplicate,
  findFuzzyCardioMatches,
  hasPositiveHrZones,
  mapSessionRowToDedupCandidate,
  mergeCardioSessions,
  restoreMergedChildrenOnDelete,
} from '../services/dedup';
import {
  computeCardioMetricsForSession,
  computeEarliestDate,
  computeStrengthMetricsForSession,
  recomputeUserFromDate,
  snapshotExistingPrKeys,
} from '../services/recompute-engine';
import type { AppEnvContext } from '../types';

const PG_INT_MAX = 2_147_483_647;
const PG_SMALLINT_MAX = 32_767;
const PG_DECIMAL_8_2_MAX = 999_999.99;
const PG_ELEVATION_MAX = 99_999.9;
const MAX_CLIENT_ID_LEN = 128;
const MAX_MUTATION_ID_LEN = 128;
const MAX_SETS_PER_SESSION = 500;

export function deriveProteinStatus(
  proteinGrams: number | null,
  weightKg: number | null,
  proteinTargetGPerKg: number,
): ProteinStatus | null {
  if (proteinGrams === null || weightKg === null || weightKg <= 0) return null;
  const target = weightKg * proteinTargetGPerKg;
  if (target <= 0) return null;
  if (proteinGrams < target * 0.9) return 'low';
  if (proteinGrams > target * 1.1) return 'high';
  return 'target';
}

function safeRefPreview(raw: string, maxLen = 64): string {
  const sanitized = raw.replace(/[\x00-\x1f\x7f]/g, '');
  if (sanitized.length <= maxLen) return sanitized;
  return `${truncateUtf16Safe(sanitized, maxLen)}...`;
}

function extractSafeMutationIdInfo(
  raw: unknown,
  index: number,
): { mutationId: string; isValid: boolean } {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const candidate = (raw as Record<string, unknown>).mutationId;
    if (
      typeof candidate === 'string' &&
      inspectJsonHygiene(candidate) === null &&
      candidate.trim().length > 0 &&
      candidate.trim().length <= MAX_MUTATION_ID_LEN
    ) {
      return { mutationId: candidate.trim(), isValid: true };
    }
  }
  return { mutationId: `invalid_${index}`, isValid: false };
}

function deriveSetClientId(
  sessionClientId: string,
  orderIndex: number,
  setIndex: number,
  arrayIdx: number,
): string {
  const base = `${sessionClientId}:s:${orderIndex}:${setIndex}:${arrayIdx}`;
  if (base.length <= MAX_CLIENT_ID_LEN) return base;
  return `s_${sha256Hex(base).slice(0, 48)}`;
}

function computeWeightedAvgHr(
  samples: ReadonlyArray<CardioHrSample> | undefined,
): { avgHr: number; maxHr: number } | null {
  if (!samples || samples.length === 0) return null;
  let weightedSum = 0;
  let totalSec = 0;
  let maxHr = 0;
  for (const s of samples) {
    if (!Number.isFinite(s.hr) || !Number.isFinite(s.durationSec)) continue;
    if (s.hr < 30 || s.hr > 235 || s.durationSec <= 0) continue;
    weightedSum += s.hr * s.durationSec;
    totalSec += s.durationSec;
    if (s.hr > maxHr) maxHr = s.hr;
  }
  if (totalSec <= 0) return null;
  const avg = Math.min(235, Math.max(30, Math.round(weightedSum / totalSec)));
  const max = Math.min(235, Math.max(avg, Math.round(maxHr)));
  return { avgHr: avg, maxHr: max };
}

function classifyMutationDbError(err: unknown): { code: string; message: string } {
  if (err instanceof AppError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      return { code: 'CONFLICT', message: 'Duplicate record constraint conflict' };
    }
    if (err.code === 'P2003') {
      return { code: 'INVALID_REFERENCE', message: 'Referenced record does not exist' };
    }
    if (err.code === 'P2010') {
      const sqlState = (err.meta as { code?: string } | undefined)?.code;
      if (sqlState && PG_INPUT_SQLSTATES.has(sqlState)) {
        return { code: 'VALIDATION_ERROR', message: 'Invalid field value or constraint violation' };
      }
      if (sqlState === '23505') {
        return { code: 'CONFLICT', message: 'Duplicate record constraint conflict' };
      }
    }
    if (
      err.code === 'P2000' ||
      err.code === 'P2004' ||
      err.code === 'P2006' ||
      err.code === 'P2007' ||
      err.code === 'P2011' ||
      err.code === 'P2020' ||
      err.code === 'P2023' ||
      err.code === 'P2033'
    ) {
      return { code: 'VALIDATION_ERROR', message: 'Invalid field value or constraint violation' };
    }
  }
  if (err instanceof Prisma.PrismaClientValidationError) {
    return { code: 'VALIDATION_ERROR', message: 'Invalid mutation payload' };
  }
  if (err instanceof Prisma.PrismaClientUnknownRequestError) {
    const msg = err.message ?? '';
    if (
      PG_UNKNOWN_INPUT_SQLSTATE_RE.test(msg) ||
      /unsupported unicode escape/i.test(msg) ||
      /out of range for type (?:smallint|integer|bigint|numeric|real|double precision)/i.test(msg) ||
      /(?:PostgresError\s*\{[^}]*message:\s*"|ERROR:\s*|(?:^|:\s))(?:date\/time field )?value out of range(?:\s+for\s+type\b|\s*[".,]|$)/i.test(msg) ||
      /integer out of range/i.test(msg) ||
      /numeric field overflow/i.test(msg) ||
      /violates check constraint/i.test(msg) ||
      /invalid input syntax/i.test(msg) ||
      /ConversionError/i.test(msg) ||
      /error creating uuid/i.test(msg)
    ) {
      return { code: 'VALIDATION_ERROR', message: 'Invalid field value or constraint violation' };
    }
  }
  return { code: 'MUTATION_FAILED', message: 'Mutation could not be persisted' };
}

interface BatchMutationTracker {
  needsRecompute: boolean;
  earliestLocalDate?: string;
  affectedExerciseIds: Set<string>;
  recomputeCardioPrs: boolean;
  mutatedSessionIds: Set<string>;
}

interface MutationEffect {
  earliestLocalDate?: string;
  affectedExerciseIds?: string[];
  recomputeCardioPrs?: boolean;
  mutatedSessionIds?: string[];
}

function applyMutationEffect(
  tracker: BatchMutationTracker,
  effect: MutationEffect | undefined,
): void {
  if (!effect) return;
  tracker.needsRecompute = true;
  tracker.earliestLocalDate = computeEarliestDate(
    tracker.earliestLocalDate,
    effect.earliestLocalDate,
  );
  if (effect.affectedExerciseIds) {
    for (const exId of effect.affectedExerciseIds) {
      tracker.affectedExerciseIds.add(exId.toLowerCase());
    }
  }
  if (effect.recomputeCardioPrs) {
    tracker.recomputeCardioPrs = true;
  }
  if (effect.mutatedSessionIds) {
    for (const sid of effect.mutatedSessionIds) {
      tracker.mutatedSessionIds.add(sid);
    }
  }
}

const sessionDetailInclude = {
  strengthSets: {
    orderBy: [{ orderIndex: 'asc' as const }, { setIndex: 'asc' as const }],
    include: {
      exercise: { select: { slug: true, nameZh: true, nameEn: true } },
    },
  },
  cardioMetrics: true,
  personalRecords: {
    include: {
      exercise: { select: { slug: true, nameZh: true, nameEn: true } },
    },
  },
};

export function createSyncRoutes(
  env: AppEnv,
  prisma: PrismaClient,
  nowFn: () => number = Date.now,
) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  router.post('/mutations', async (c) => {
    const authUser = c.get('authUser');

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Malformed JSON request body');
    }

    const envelope = SyncMutationsEnvelopeSchema.safeParse(rawBody);
    if (!envelope.success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        envelope.error.issues[0]?.message ?? 'Invalid sync mutations envelope',
        { details: envelope.error.issues },
      );
    }

    // Snapshot existing PR keys before mutating anything so newPRs accurately captures batch breakthroughs
    const priorPrKeyMap = await prisma.$transaction((tx) =>
      snapshotExistingPrKeys(tx, authUser.id),
    );

    const tracker: BatchMutationTracker = {
      needsRecompute: false,
      affectedExerciseIds: new Set<string>(),
      recomputeCardioPrs: false,
      mutatedSessionIds: new Set<string>(),
    };

    const results: SyncMutationResultItem[] = [];
    const resultsByMutationId = new Map<string, SyncMutationResultItem>();

    for (let idx = 0; idx < envelope.data.mutations.length; idx += 1) {
      const rawItem = envelope.data.mutations[idx];
      const { mutationId: safeMutationId, isValid: hasValidMutationId } =
        extractSafeMutationIdInfo(rawItem, idx);

      // Replay duplicate mutationId within the same batch consistently across all outcomes
      if (hasValidMutationId && resultsByMutationId.has(safeMutationId)) {
        results.push(resultsByMutationId.get(safeMutationId)!);
        continue;
      }

      // Per-item null-byte, lone-surrogate, and depth check
      const hygieneErr = inspectJsonHygiene(rawItem);
      if (hygieneErr) {
        const rejected: SyncMutationResultItem = {
          mutationId: safeMutationId,
          status: 'rejected',
          errorCode: 'INVALID_INPUT',
          errorMessage: jsonHygieneErrorMessage(hygieneErr),
        };
        results.push(rejected);
        if (hasValidMutationId) resultsByMutationId.set(safeMutationId, rejected);
        continue;
      }

      const parsed = SyncMutationSchema.safeParse(rawItem);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const rejected: SyncMutationResultItem = {
          mutationId: safeMutationId,
          status: 'rejected',
          errorCode: 'VALIDATION_ERROR',
          errorMessage: firstIssue?.message ?? 'Invalid mutation item',
        };
        results.push(rejected);
        if (hasValidMutationId) resultsByMutationId.set(safeMutationId, rejected);
        continue;
      }

      const mutation: SyncMutation = parsed.data;
      if (mutation.mutationId.length > MAX_MUTATION_ID_LEN) {
        results.push({
          mutationId: safeMutationId,
          status: 'rejected',
          errorCode: 'VALIDATION_ERROR',
          errorMessage: `mutationId must be <= ${MAX_MUTATION_ID_LEN} characters`,
        });
        continue;
      }

      if (resultsByMutationId.has(mutation.mutationId)) {
        results.push(resultsByMutationId.get(mutation.mutationId)!);
        continue;
      }

      try {
        const outcome = await processSingleMutation(
          prisma,
          authUser.id,
          mutation,
          nowFn(),
        );
        // Mutate batch tracker ONLY after per-item transaction commits
        applyMutationEffect(tracker, outcome.effect);
        results.push(outcome.result);
        resultsByMutationId.set(mutation.mutationId, outcome.result);
      } catch (err) {
        if (err instanceof AppError && err.status === 401) {
          throw err;
        }
        const mapped = classifyMutationDbError(err);
        const rejected: SyncMutationResultItem = {
          mutationId: mutation.mutationId,
          status: 'rejected',
          errorCode: mapped.code,
          errorMessage: mapped.message,
          ...('clientId' in mutation.payload &&
          typeof mutation.payload.clientId === 'string' &&
          mutation.payload.clientId.length <= MAX_CLIENT_ID_LEN
            ? { clientId: mutation.payload.clientId }
            : {}),
        };
        results.push(rejected);
        resultsByMutationId.set(mutation.mutationId, rejected);
      }
    }

    let dailyLoadDelta: SyncMutationsResponse['dailyLoadDelta'] = [];
    let newPRs: SyncMutationsResponse['newPRs'] = [];

    if (tracker.needsRecompute) {
      const recomputed = await prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "users"
          WHERE "id" = ${authUser.id}::uuid AND "deleted_at" IS NULL
          FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
        }
        const userRow = await tx.user.findUniqueOrThrow({ where: { id: authUser.id } });
        return recomputeUserFromDate(
          tx,
          authUser.id,
          {
            earliestLocalDate: tracker.earliestLocalDate,
            recomputePrs: true,
            affectedExerciseIds: [...tracker.affectedExerciseIds],
            recomputeCardioPrs: tracker.recomputeCardioPrs,
            nowMs: nowFn(),
            userRow,
            mutatedSessionIds: tracker.mutatedSessionIds,
          },
          priorPrKeyMap,
        );
      });
      dailyLoadDelta = recomputed.dailyLoadDelta;
      newPRs = recomputed.newPRs;
    }

    const response: SyncMutationsResponse = {
      results,
      dailyLoadDelta,
      newPRs,
    };
    return c.json(response, 200);
  });

  return router;
}

async function lockActiveUser(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<User> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "users"
    WHERE "id" = ${userId}::uuid AND "deleted_at" IS NULL
    FOR UPDATE
  `;
  if (locked.length === 0) {
    throw new AppError(401, 'UNAUTHORIZED', 'Account not found or deleted');
  }
  return tx.user.findUniqueOrThrow({ where: { id: userId } });
}

interface SingleMutationOutcome {
  result: SyncMutationResultItem;
  effect?: MutationEffect;
}

async function processSingleMutation(
  prisma: PrismaClient,
  userId: string,
  mutation: SyncMutation,
  nowMs: number,
): Promise<SingleMutationOutcome> {
  switch (mutation.kind) {
    case 'upsert_strength_session':
      return handleUpsertStrength(prisma, userId, mutation, nowMs);
    case 'upsert_cardio_session':
      return handleUpsertCardio(prisma, userId, mutation);
    case 'delete_session':
      return handleDeleteSession(prisma, userId, mutation, nowMs);
    case 'upsert_body_log':
      return handleUpsertBodyLog(prisma, userId, mutation);
  }
}

async function handleUpsertStrength(
  prisma: PrismaClient,
  userId: string,
  mutation: Extract<SyncMutation, { kind: 'upsert_strength_session' }>,
  nowMs: number,
): Promise<SingleMutationOutcome> {
  const p = mutation.payload;
  if (p.clientId.length > MAX_CLIENT_ID_LEN) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `clientId must be <= ${MAX_CLIENT_ID_LEN} characters`,
    );
  }
  const durationSec = Math.round(p.durationMin * 60);
  if (!Number.isFinite(durationSec) || durationSec < 0 || durationSec > PG_INT_MAX) {
    throw new AppError(400, 'VALIDATION_ERROR', 'durationMin is out of valid range');
  }
  if (p.sets.length > MAX_SETS_PER_SESSION) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `sets cannot exceed ${MAX_SETS_PER_SESSION} entries per session`,
    );
  }

  let validatedTemplateId: string | null = null;
  if (p.templateId !== undefined) {
    if (!UuidSchema.safeParse(p.templateId).success) {
      throw new AppError(400, 'VALIDATION_ERROR', 'templateId must be a valid UUID');
    }
    validatedTemplateId = p.templateId.toLowerCase();
  }

  const startedAt = new Date(p.startedAt);
  const endedAt = new Date(p.endedAt);
  const clientUpdatedAt = new Date(mutation.clientUpdatedAt);
  if (
    !Number.isFinite(startedAt.getTime()) ||
    !Number.isFinite(endedAt.getTime()) ||
    !Number.isFinite(clientUpdatedAt.getTime())
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid timestamp value');
  }
  if (
    !isSupportedTimestampMs(startedAt.getTime()) ||
    !isSupportedTimestampMs(endedAt.getTime()) ||
    !isSupportedTimestampMs(clientUpdatedAt.getTime())
  ) {
    throw new AppError(
      400,
      'INVALID_DATE_RANGE',
      'Timestamps must be between 1970-01-01 and 2099-12-31',
    );
  }

  // Validate per-set bounds, UUIDs, and clientId uniqueness before hitting PG
  let prevExerciseRef: string | null = null;
  let currentOrder = -1;
  const seenSetClientIds = new Set<string>();
  const normalizedSets: Array<{
    clientId: string;
    exerciseRef: string;
    orderIndex: number;
    setIndex: number;
    supersetGroupId: string | null;
    setType: SetType;
    weightInputKg: number;
    reps: number;
    rpe: number | null;
    isCompleted: boolean;
  }> = [];

  for (let i = 0; i < p.sets.length; i += 1) {
    const st = p.sets[i]!;
    if (!ExerciseIdOrSlugSchema.safeParse(st.exerciseId).success) {
      throw new AppError(
        400,
        'INVALID_EXERCISE_REF',
        `Invalid exerciseId format: ${safeRefPreview(st.exerciseId)}`,
      );
    }
    if (st.supersetGroupId !== undefined && !UuidSchema.safeParse(st.supersetGroupId).success) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'supersetGroupId must be a valid UUID',
      );
    }
    if (!Number.isFinite(st.weightInputKg) || st.weightInputKg < 0 || st.weightInputKg > PG_DECIMAL_8_2_MAX) {
      throw new AppError(400, 'VALIDATION_ERROR', 'weightInputKg is out of valid range');
    }
    if (!Number.isInteger(st.setIndex) || st.setIndex < 1 || st.setIndex > PG_SMALLINT_MAX) {
      throw new AppError(400, 'VALIDATION_ERROR', 'setIndex is out of valid range');
    }
    if (!Number.isInteger(st.reps) || st.reps < 1 || st.reps > PG_SMALLINT_MAX) {
      throw new AppError(400, 'VALIDATION_ERROR', 'reps is out of valid range');
    }

    if (prevExerciseRef !== st.exerciseId) {
      currentOrder += 1;
      prevExerciseRef = st.exerciseId;
    }
    if (currentOrder > PG_SMALLINT_MAX) {
      throw new AppError(400, 'VALIDATION_ERROR', 'orderIndex exceeds SMALLINT limit');
    }

    let setClientId: string;
    if (st.clientId !== undefined) {
      if (st.clientId.length > MAX_CLIENT_ID_LEN) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          `set.clientId must be <= ${MAX_CLIENT_ID_LEN} characters`,
        );
      }
      setClientId = st.clientId;
    } else {
      setClientId = deriveSetClientId(p.clientId, currentOrder, st.setIndex, i);
    }
    if (seenSetClientIds.has(setClientId)) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        `Duplicate set clientId in session: ${safeRefPreview(setClientId)}`,
      );
    }
    seenSetClientIds.add(setClientId);

    normalizedSets.push({
      clientId: setClientId,
      exerciseRef: st.exerciseId,
      orderIndex: currentOrder,
      setIndex: st.setIndex,
      supersetGroupId: st.supersetGroupId ? st.supersetGroupId.toLowerCase() : null,
      setType: st.setType,
      weightInputKg: roundTo(st.weightInputKg, 2),
      reps: st.reps,
      rpe: st.rpe === undefined ? null : roundTo(st.rpe, 1),
      isCompleted: st.isCompleted,
    });
  }

  return prisma.$transaction(async (tx) => {
    const user = await lockActiveUser(tx, userId);

    if (validatedTemplateId !== null) {
      const tpl = await tx.workoutTemplate.findFirst({
        where: { id: validatedTemplateId, userId, deletedAt: null },
        select: { id: true },
      });
      if (!tpl) {
        throw new AppError(
          400,
          'INVALID_TEMPLATE_REF',
          'Referenced template is unavailable',
        );
      }
    }

    const existing = await tx.workoutSession.findUnique({
      where: { userId_clientId: { userId, clientId: p.clientId } },
      include: sessionDetailInclude,
    });

    if (existing) {
      if (existing.sessionType !== 'strength') {
        throw new AppError(
          409,
          'SESSION_TYPE_MISMATCH',
          'Existing session with this clientId is a cardio session',
        );
      }
      const existingMs = existing.clientUpdatedAt.getTime();
      const incomingMs = clientUpdatedAt.getTime();
      if (incomingMs < existingMs || (incomingMs === existingMs && existing.deletedAt !== null)) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'conflict',
            clientId: p.clientId,
            serverId: existing.id,
            serverRecord: serializeSessionDetail(existing),
          },
        };
      }
      if (incomingMs === existingMs && existing.deletedAt === null) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'accepted',
            clientId: p.clientId,
            serverId: existing.id,
          },
        };
      }
    }

    const uniqueRefs = [...new Set(normalizedSets.map((s) => s.exerciseRef))];
    const resolvedMap = await resolveExercisesByRef(tx, userId, uniqueRefs);
    const exerciseById = new Map<string, Awaited<ReturnType<typeof tx.exercise.findFirstOrThrow>>>();
    const setsWithIds = normalizedSets.map((s) => {
      const ex = resolvedMap.get(s.exerciseRef);
      if (!ex) {
        throw new AppError(
          400,
          'INVALID_EXERCISE_REF',
          `Referenced exercise is unavailable: ${safeRefPreview(s.exerciseRef)}`,
        );
      }
      exerciseById.set(ex.id, ex);
      return {
        ...s,
        exerciseId: ex.id,
      };
    });

    // Preserve historical bodyweight_snapshot_kg verbatim on updates (even when null)!
    // Snapshot user.currentWeightKg strictly at initial session creation.
    const bodyweightSnapshotKg = existing
      ? safePositiveDecimal(existing.bodyweightSnapshotKg)
      : safePositiveDecimal(user.currentWeightKg);
    const calcBwKg = bodyweightSnapshotKg ?? 0;

    const sessionRpe = p.sessionRpe === undefined ? null : roundTo(p.sessionRpe, 1);
    const computed = computeStrengthMetricsForSession({
      durationSec,
      sessionRpe,
      bodyweightKg: calcBwKg,
      sets: setsWithIds,
      exerciseById,
    });
    const metricsByClientId = new Map(
      computed.setMetrics.map((m) => [m.clientId, m]),
    );

    const oldDate = existing ? formatLocalDate(existing.startedAt, user.timezone) : undefined;
    const newDate = formatLocalDate(startedAt, user.timezone);
    const affectedExerciseIds: string[] = [];

    let savedId: string;
    if (existing) {
      for (const oldSet of existing.strengthSets) {
        affectedExerciseIds.push(oldSet.exerciseId.toLowerCase());
      }
      await tx.strengthSet.deleteMany({ where: { sessionId: existing.id } });
      await tx.workoutSession.update({
        where: { id: existing.id },
        data: {
          title: p.title,
          templateId: validatedTemplateId,
          isOfflineCreated: p.isOfflineCreated ?? existing.isOfflineCreated,
          startedAt,
          endedAt,
          durationSec,
          sessionRpe,
          bodyweightSnapshotKg,
          loadAu: computed.loadAu,
          loadConfidence: computed.loadConfidence,
          muscleFatigueJson: computed.muscleFatigueJson as Prisma.InputJsonValue,
          notes: p.notes ?? null,
          clientUpdatedAt,
          deletedAt: null,
          updatedAt: new Date(nowMs),
        },
      });
      savedId = existing.id;
    } else {
      const created = await tx.workoutSession.create({
        data: {
          userId,
          clientId: p.clientId,
          sessionType: 'strength',
          sportSubtype: null,
          title: p.title,
          source: 'manual',
          externalId: null,
          templateId: validatedTemplateId,
          isOfflineCreated: p.isOfflineCreated ?? false,
          startedAt,
          endedAt,
          durationSec,
          sessionRpe,
          bodyweightSnapshotKg,
          loadAu: computed.loadAu,
          loadConfidence: computed.loadConfidence,
          muscleFatigueJson: computed.muscleFatigueJson as Prisma.InputJsonValue,
          notes: p.notes ?? null,
          clientUpdatedAt,
        },
        select: { id: true },
      });
      savedId = created.id;
    }

    await tx.strengthSet.createMany({
      data: setsWithIds.map((s) => {
        const m = metricsByClientId.get(s.clientId)!;
        return {
          sessionId: savedId,
          clientId: s.clientId,
          exerciseId: s.exerciseId,
          orderIndex: s.orderIndex,
          setIndex: s.setIndex,
          supersetGroupId: s.supersetGroupId,
          setType: s.setType,
          weightInputKg: s.weightInputKg,
          weightEffectiveKg: m.weightEffectiveKg,
          reps: s.reps,
          rpe: s.rpe,
          e1rmKg: m.e1rmKg,
          isCompleted: s.isCompleted,
          completedAt: s.isCompleted ? endedAt : null,
        };
      }),
    });

    for (const s of setsWithIds) {
      affectedExerciseIds.push(s.exerciseId.toLowerCase());
    }

    return {
      result: {
        mutationId: mutation.mutationId,
        status: 'accepted',
        clientId: p.clientId,
        serverId: savedId,
      },
      effect: {
        earliestLocalDate: computeEarliestDate(oldDate, newDate),
        affectedExerciseIds,
        mutatedSessionIds: [savedId],
      },
    };
  });
}

async function handleUpsertCardio(
  prisma: PrismaClient,
  userId: string,
  mutation: Extract<SyncMutation, { kind: 'upsert_cardio_session' }>,
): Promise<SingleMutationOutcome> {
  const p = mutation.payload;
  if (p.clientId.length > MAX_CLIENT_ID_LEN) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `clientId must be <= ${MAX_CLIENT_ID_LEN} characters`,
    );
  }
  const durationSec = Math.round(p.durationMin * 60);
  if (!Number.isFinite(durationSec) || durationSec < 0 || durationSec > PG_INT_MAX) {
    throw new AppError(400, 'VALIDATION_ERROR', 'durationMin is out of valid range');
  }

  let distanceM: number | null = null;
  if (p.distanceM !== undefined) {
    const roundedDist = Math.round(p.distanceM);
    if (!Number.isFinite(roundedDist) || roundedDist < 0 || roundedDist > PG_INT_MAX) {
      throw new AppError(400, 'VALIDATION_ERROR', 'distanceM is out of valid range');
    }
    distanceM = roundedDist;
  }

  let elevationGainM: number | null = null;
  if (p.elevationGainM !== undefined) {
    if (!Number.isFinite(p.elevationGainM) || p.elevationGainM < 0 || p.elevationGainM > PG_ELEVATION_MAX) {
      throw new AppError(400, 'VALIDATION_ERROR', 'elevationGainM is out of valid range');
    }
    elevationGainM = roundTo(p.elevationGainM, 1);
  }

  const startedAt = new Date(p.startedAt);
  const endedAt = new Date(p.endedAt);
  const clientUpdatedAt = new Date(mutation.clientUpdatedAt);
  if (
    !Number.isFinite(startedAt.getTime()) ||
    !Number.isFinite(endedAt.getTime()) ||
    !Number.isFinite(clientUpdatedAt.getTime())
  ) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid timestamp value');
  }
  if (
    !isSupportedTimestampMs(startedAt.getTime()) ||
    !isSupportedTimestampMs(endedAt.getTime()) ||
    !isSupportedTimestampMs(clientUpdatedAt.getTime())
  ) {
    throw new AppError(
      400,
      'INVALID_DATE_RANGE',
      'Timestamps must be between 1970-01-01 and 2099-12-31',
    );
  }

  const sampleStats = p.avgHr === undefined ? computeWeightedAvgHr(p.hrSamples) : null;
  const avgHr = p.avgHr ?? sampleStats?.avgHr ?? null;
  let maxHr = p.maxHr ?? sampleStats?.maxHr ?? null;
  if (avgHr !== null && maxHr !== null && maxHr < avgHr) {
    maxHr = avgHr;
  }

  return prisma.$transaction(async (tx) => {
    const user = await lockActiveUser(tx, userId);

    const existing = await tx.workoutSession.findUnique({
      where: { userId_clientId: { userId, clientId: p.clientId } },
      include: sessionDetailInclude,
    });

    if (existing) {
      if (existing.sessionType !== 'cardio') {
        throw new AppError(
          409,
          'SESSION_TYPE_MISMATCH',
          'Existing session with this clientId is a strength session',
        );
      }
      const existingMs = existing.clientUpdatedAt.getTime();
      const incomingMs = clientUpdatedAt.getTime();
      if (incomingMs < existingMs || (incomingMs === existingMs && existing.deletedAt !== null)) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'conflict',
            clientId: p.clientId,
            serverId: existing.id,
            serverRecord: serializeSessionDetail(existing),
          },
        };
      }
      if (incomingMs === existingMs && existing.deletedAt === null) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'accepted',
            clientId: p.clientId,
            serverId: existing.id,
          },
        };
      }
    }

    // Exact dedup check (user_id, source, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL
    const exactDup = await findExactCardioDuplicate(
      tx,
      userId,
      p.source as WorkoutSource,
      p.externalId,
      existing?.id,
    );
    if (exactDup) {
      if (existing) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'conflict',
            clientId: p.clientId,
            serverId: existing.id,
            errorCode: 'DUPLICATE_EXTERNAL_ID',
            errorMessage: 'Another active session already uses this source and externalId',
            serverRecord: serializeSessionDetail(existing),
          },
        };
      }
      const fullExact = await tx.workoutSession.findUnique({
        where: { id: exactDup.id },
        include: sessionDetailInclude,
      });
      return {
        result: {
          mutationId: mutation.mutationId,
          status: 'accepted',
          clientId: p.clientId,
          serverId: exactDup.id,
          ...(fullExact ? { serverRecord: serializeSessionDetail(fullExact) } : {}),
        },
      };
    }

    const sessionRpe = p.rpe === undefined ? null : roundTo(p.rpe, 1);
    const computed = computeCardioMetricsForSession({
      sportSubtype: p.sportSubtype as SportSubtype,
      durationSec,
      distanceM,
      elevationGainM,
      avgHr,
      hrZonesSec: p.hrZonesSec ?? null,
      hrSamples: p.hrSamples,
      sessionRpe,
      user: {
        sex: user.sex as 'male' | 'female' | 'unspecified',
        hrRest: user.hrRest,
        hrMax: user.hrMax,
        thresholdPaceSecPerKm: user.thresholdPaceSecPerKm,
      },
    });

    const oldDate = existing ? formatLocalDate(existing.startedAt, user.timezone) : undefined;
    const newDate = formatLocalDate(startedAt, user.timezone);
    const shouldAutoFuzzyMerge = !existing || existing.deletedAt !== null;

    let nextMergedIntoSessionId: string | null =
      existing && existing.deletedAt === null ? existing.mergedIntoSessionId : null;

    // Candidate representation for fuzzy dedup verification
    const buildCandidateForDedup = (idForDedup: string) => ({
      id: idForDedup,
      sessionType: 'cardio' as const,
      source: p.source as WorkoutSource,
      externalId: p.externalId ?? null,
      sportSubtype: p.sportSubtype as SportSubtype,
      startedAt: startedAt.toISOString(),
      durationSec,
      avgHr,
      hasHr:
        (avgHr !== null && avgHr > 0) ||
        (p.hrSamples?.length ?? 0) > 0 ||
        hasPositiveHrZones(computed.hrZonesSec),
      hrSampleCount: p.hrSamples?.length ?? null,
      routePolyline: p.routePolyline ?? null,
      hasPolyline: !!p.routePolyline && p.routePolyline.trim().length > 0,
    });

    // If updating a previously-merged cardio loser, re-check fuzzy match against its linked winner
    let extraEarliestDate: string | undefined;
    if (existing && existing.deletedAt === null && existing.mergedIntoSessionId) {
      const linkedWinner = await tx.workoutSession.findFirst({
        where: {
          id: existing.mergedIntoSessionId,
          userId,
          sessionType: 'cardio',
          deletedAt: null,
        },
        include: {
          cardioMetrics: {
            select: { avgHr: true, hrZonesSec: true, routePolyline: true },
          },
        },
      });
      if (!linkedWinner) {
        nextMergedIntoSessionId = null;
      } else {
        const winnerCand = mapSessionRowToDedupCandidate(linkedWinner);
        const alignedCand = alignHrSampleCountForPersistedComparison(
          buildCandidateForDedup(existing.id),
          winnerCand,
        );
        const stillMatches = compareFuzzyCardioDuplicate(alignedCand, winnerCand, {
          maxStartDiffSec: DEFAULT_FUZZY_MAX_START_DIFF_SEC,
          maxDurationDiffRatio: DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
        });
        if (!stillMatches.isMatch) {
          nextMergedIntoSessionId = null;
          extraEarliestDate = formatLocalDate(linkedWinner.startedAt, user.timezone);
        }
      }
    }

    let savedId: string;
    if (existing) {
      await tx.workoutSession.update({
        where: { id: existing.id },
        data: {
          sportSubtype: p.sportSubtype,
          title: p.title,
          source: p.source,
          externalId: p.externalId ?? null,
          startedAt,
          endedAt,
          durationSec,
          sessionRpe,
          loadAu: computed.loadAu,
          loadConfidence: computed.loadConfidence,
          muscleFatigueJson: computed.muscleFatigueJson as Prisma.InputJsonValue,
          mergedIntoSessionId: nextMergedIntoSessionId,
          clientUpdatedAt,
          deletedAt: null,
          updatedAt: new Date(),
        },
      });
      savedId = existing.id;
    } else {
      const created = await tx.workoutSession.create({
        data: {
          userId,
          clientId: p.clientId,
          sessionType: 'cardio',
          sportSubtype: p.sportSubtype,
          title: p.title,
          source: p.source,
          externalId: p.externalId ?? null,
          startedAt,
          endedAt,
          durationSec,
          sessionRpe,
          bodyweightSnapshotKg: safePositiveDecimal(user.currentWeightKg),
          loadAu: computed.loadAu,
          loadConfidence: computed.loadConfidence,
          muscleFatigueJson: computed.muscleFatigueJson as Prisma.InputJsonValue,
          clientUpdatedAt,
        },
        select: { id: true },
      });
      savedId = created.id;
    }

    await tx.cardioMetric.upsert({
      where: { sessionId: savedId },
      create: {
        sessionId: savedId,
        distanceM,
        elevationGainM,
        avgHr,
        maxHr,
        avgPaceSecPerKm: computed.avgPaceSecPerKm,
        avgCadence: p.avgCadence ?? null,
        caloriesKcal: p.caloriesKcal ?? null,
        trimpScore: computed.trimpScore,
        efficiencyFactor: computed.efficiencyFactor,
        estimatedVdot: computed.estimatedVdot,
        hrZonesSec:
          computed.hrZonesSec === null
            ? Prisma.DbNull
            : (computed.hrZonesSec as unknown as Prisma.InputJsonValue),
        splitsJson:
          p.splits === undefined
            ? Prisma.DbNull
            : (p.splits as unknown as Prisma.InputJsonValue),
        routePolyline: p.routePolyline ?? null,
      },
      update: {
        distanceM,
        elevationGainM,
        avgHr,
        maxHr,
        avgPaceSecPerKm: computed.avgPaceSecPerKm,
        avgCadence: p.avgCadence ?? null,
        caloriesKcal: p.caloriesKcal ?? null,
        trimpScore: computed.trimpScore,
        efficiencyFactor: computed.efficiencyFactor,
        estimatedVdot: computed.estimatedVdot,
        hrZonesSec:
          computed.hrZonesSec === null
            ? Prisma.DbNull
            : (computed.hrZonesSec as unknown as Prisma.InputJsonValue),
        splitsJson:
          p.splits === undefined
            ? Prisma.DbNull
            : (p.splits as unknown as Prisma.InputJsonValue),
        routePolyline: p.routePolyline ?? null,
      },
    });

    const mutatedSessionIds = [savedId];
    let earliestLocalDate = computeEarliestDate(
      computeEarliestDate(oldDate, newDate),
      extraEarliestDate,
    );
    let wasMerged = false;
    let mergedIntoId: string | null = null;

    // If updating an active non-merged cardio winner, re-validate all active merged children
    // so editing the winner off-window / changing sport / diverging duration unmerges orphans.
    if (existing && existing.deletedAt === null && !existing.mergedIntoSessionId) {
      const activeChildren = await tx.workoutSession.findMany({
        where: {
          userId,
          mergedIntoSessionId: existing.id,
          deletedAt: null,
        },
        include: {
          cardioMetrics: {
            select: { avgHr: true, hrZonesSec: true, routePolyline: true },
          },
        },
      });
      if (activeChildren.length > 0) {
        const updatedWinnerBase = buildCandidateForDedup(savedId);
        const childIdsToUnmerge: string[] = [];
        for (const child of activeChildren) {
          const childCand = mapSessionRowToDedupCandidate(child);
          const alignedWinner = alignHrSampleCountForPersistedComparison(
            updatedWinnerBase,
            childCand,
          );
          const stillMatches = compareFuzzyCardioDuplicate(alignedWinner, childCand, {
            maxStartDiffSec: DEFAULT_FUZZY_MAX_START_DIFF_SEC,
            maxDurationDiffRatio: DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
          });
          if (!stillMatches.isMatch) {
            childIdsToUnmerge.push(child.id);
            earliestLocalDate = computeEarliestDate(
              earliestLocalDate,
              formatLocalDate(child.startedAt, user.timezone),
            );
          }
        }
        if (childIdsToUnmerge.length > 0) {
          await tx.workoutSession.updateMany({
            where: { id: { in: childIdsToUnmerge }, userId },
            data: { mergedIntoSessionId: null, updatedAt: new Date() },
          });
          mutatedSessionIds.push(...childIdsToUnmerge);
        }
      }
    }

    // Auto fuzzy dedup ONLY on newly inserted (or resurrected) cardio sessions
    // so editing an existing unmerged session after undo-merge never silently re-hides it
    if (shouldAutoFuzzyMerge) {
      const fuzzyMatches = await findFuzzyCardioMatches(
        tx,
        userId,
        buildCandidateForDedup(savedId),
        savedId,
      );
      const topMatch = fuzzyMatches[0];
      if (topMatch) {
        const unmergedChildren = await mergeCardioSessions(
          tx,
          userId,
          topMatch.winnerId,
          topMatch.loserId,
        );
        wasMerged = true;
        if (topMatch.loserId === savedId) {
          mergedIntoId = topMatch.winnerId;
        }
        const matchDate = formatLocalDate(topMatch.existing.startedAt, user.timezone);
        earliestLocalDate = computeEarliestDate(earliestLocalDate, matchDate);
        for (const unmerged of unmergedChildren) {
          earliestLocalDate = computeEarliestDate(
            earliestLocalDate,
            formatLocalDate(unmerged.startedAt, user.timezone),
          );
          mutatedSessionIds.push(unmerged.id);
        }
        mutatedSessionIds.push(topMatch.winnerId);
      }
    }

    let serverRecord: unknown;
    if (wasMerged && mergedIntoId) {
      const savedFull = await tx.workoutSession.findUnique({
        where: { id: savedId },
        include: sessionDetailInclude,
      });
      if (savedFull) serverRecord = serializeSessionDetail(savedFull);
    }

    return {
      result: {
        mutationId: mutation.mutationId,
        status: 'accepted',
        clientId: p.clientId,
        serverId: savedId,
        ...(serverRecord !== undefined ? { serverRecord } : {}),
      },
      effect: {
        earliestLocalDate,
        recomputeCardioPrs: true,
        mutatedSessionIds,
      },
    };
  });
}

async function handleDeleteSession(
  prisma: PrismaClient,
  userId: string,
  mutation: Extract<SyncMutation, { kind: 'delete_session' }>,
  nowMs: number,
): Promise<SingleMutationOutcome> {
  const { clientId } = mutation.payload;
  if (clientId.length > MAX_CLIENT_ID_LEN) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      `clientId must be <= ${MAX_CLIENT_ID_LEN} characters`,
    );
  }
  const clientUpdatedAt = new Date(mutation.clientUpdatedAt);
  if (!Number.isFinite(clientUpdatedAt.getTime())) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid clientUpdatedAt timestamp');
  }
  if (!isSupportedTimestampMs(clientUpdatedAt.getTime())) {
    throw new AppError(
      400,
      'INVALID_DATE_RANGE',
      'clientUpdatedAt must be between 1970-01-01 and 2099-12-31',
    );
  }

  return prisma.$transaction(async (tx) => {
    const user = await lockActiveUser(tx, userId);

    const existing = await tx.workoutSession.findUnique({
      where: { userId_clientId: { userId, clientId } },
      include: sessionDetailInclude,
    });
    if (!existing) {
      return {
        result: {
          mutationId: mutation.mutationId,
          status: 'rejected',
          clientId,
          errorCode: 'NOT_FOUND',
          errorMessage: 'Session not found',
        },
      };
    }

    const existingMs = existing.clientUpdatedAt.getTime();
    const incomingMs = clientUpdatedAt.getTime();
    if (incomingMs < existingMs) {
      return {
        result: {
          mutationId: mutation.mutationId,
          status: 'conflict',
          clientId,
          serverId: existing.id,
          serverRecord: serializeSessionDetail(existing),
        },
      };
    }
    if (incomingMs === existingMs && existing.deletedAt !== null) {
      return {
        result: {
          mutationId: mutation.mutationId,
          status: 'accepted',
          clientId,
          serverId: existing.id,
        },
      };
    }

    await tx.workoutSession.update({
      where: { id: existing.id },
      data: {
        deletedAt: new Date(nowMs),
        mergedIntoSessionId: null,
        clientUpdatedAt,
        updatedAt: new Date(nowMs),
      },
    });

    const restoredChildren = await restoreMergedChildrenOnDelete(
      tx,
      userId,
      existing.id,
    );

    let earliestLocalDate: string | undefined = formatLocalDate(
      existing.startedAt,
      user.timezone,
    );
    let recomputeCardioPrs = false;
    const affectedExerciseIds: string[] = [];
    for (const child of restoredChildren) {
      earliestLocalDate = computeEarliestDate(
        earliestLocalDate,
        formatLocalDate(child.startedAt, user.timezone),
      );
      if (child.sessionType === 'cardio') recomputeCardioPrs = true;
    }

    if (existing.sessionType === 'strength') {
      for (const st of existing.strengthSets) {
        affectedExerciseIds.push(st.exerciseId.toLowerCase());
      }
    } else {
      recomputeCardioPrs = true;
    }

    return {
      result: {
        mutationId: mutation.mutationId,
        status: 'accepted',
        clientId,
        serverId: existing.id,
      },
      effect: {
        earliestLocalDate,
        affectedExerciseIds,
        recomputeCardioPrs,
      },
    };
  });
}

async function handleUpsertBodyLog(
  prisma: PrismaClient,
  userId: string,
  mutation: Extract<SyncMutation, { kind: 'upsert_body_log' }>,
): Promise<SingleMutationOutcome> {
  const p = mutation.payload;
  const clientUpdatedAt = new Date(mutation.clientUpdatedAt);
  if (!Number.isFinite(clientUpdatedAt.getTime())) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid clientUpdatedAt timestamp');
  }
  if (!isSupportedTimestampMs(clientUpdatedAt.getTime())) {
    throw new AppError(
      400,
      'INVALID_DATE_RANGE',
      'clientUpdatedAt must be between 1970-01-01 and 2099-12-31',
    );
  }
  if (!isSupportedLocalDate(p.localDate)) {
    throw new AppError(
      400,
      'INVALID_DATE_RANGE',
      'localDate must be between 1970-01-01 and 2099-12-31',
    );
  }
  let weightKg: number | null = null;
  if (p.weightKg !== undefined) {
    const rounded = roundTo(p.weightKg, 2);
    if (!Number.isFinite(rounded) || rounded < 0.01 || rounded > 300) {
      throw new AppError(
        400,
        'VALIDATION_ERROR',
        'weightKg must be between 0.01 and 300',
      );
    }
    weightKg = rounded;
  }
  const dbDate = parseDbDate(p.localDate);

  return prisma.$transaction(async (tx) => {
    const user = await lockActiveUser(tx, userId);

    const existing = await tx.bodyNutritionLog.findUnique({
      where: { userId_localDate: { userId, localDate: dbDate } },
    });

    if (existing) {
      const existingMs = existing.clientUpdatedAt.getTime();
      const incomingMs = clientUpdatedAt.getTime();
      if (incomingMs < existingMs || (incomingMs === existingMs && existing.deletedAt !== null)) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'conflict',
            clientId: p.localDate,
            serverId: existing.id,
            serverRecord: serializeBodyLog(existing),
          },
        };
      }
      if (incomingMs === existingMs && existing.deletedAt === null) {
        return {
          result: {
            mutationId: mutation.mutationId,
            status: 'accepted',
            clientId: p.localDate,
            serverId: existing.id,
          },
        };
      }
    }

    const clearedExistingWeight =
      weightKg === null &&
      existing !== null &&
      existing.deletedAt === null &&
      existing.weightKg !== null;
    let shouldUpdateUserWeight = false;
    let nextUserWeightKg: number | null = null;
    let fallbackWeight = weightKg ?? safePositiveDecimal(user.currentWeightKg, 300);

    if (weightKg !== null) {
      const newerWeight = await tx.bodyNutritionLog.findFirst({
        where: {
          userId,
          deletedAt: null,
          weightKg: { not: null },
          localDate: { gt: dbDate },
        },
        select: { id: true },
      });
      if (!newerWeight) {
        shouldUpdateUserWeight = true;
        nextUserWeightKg = weightKg;
      }
    } else if (clearedExistingWeight) {
      const newerWeight = await tx.bodyNutritionLog.findFirst({
        where: {
          userId,
          deletedAt: null,
          weightKg: { not: null },
          localDate: { gt: dbDate },
        },
        select: { id: true },
      });
      if (!newerWeight) {
        const latestOtherWeightLog = await tx.bodyNutritionLog.findFirst({
          where: {
            userId,
            deletedAt: null,
            weightKg: { not: null },
            localDate: { lt: dbDate },
          },
          orderBy: { localDate: 'desc' },
          select: { weightKg: true },
        });
        const revertedWeight = latestOtherWeightLog
          ? safePositiveDecimal(latestOtherWeightLog.weightKg, 300)
          : null;
        shouldUpdateUserWeight = true;
        nextUserWeightKg = revertedWeight;
        fallbackWeight = revertedWeight;
      }
    }

    const bodyFatPct = p.bodyFatPct !== undefined ? roundTo(p.bodyFatPct, 1) : null;
    const proteinGrams = p.proteinGrams ?? null;
    const proteinStatus =
      p.proteinStatus ??
      deriveProteinStatus(proteinGrams, fallbackWeight, Number(user.proteinTargetGPerKg));

    const saved = await tx.bodyNutritionLog.upsert({
      where: { userId_localDate: { userId, localDate: dbDate } },
      create: {
        userId,
        localDate: dbDate,
        weightKg,
        bodyFatPct,
        proteinGrams,
        proteinStatus,
        source: p.source,
        clientUpdatedAt,
      },
      update: {
        weightKg,
        bodyFatPct,
        proteinGrams,
        proteinStatus,
        source: p.source,
        clientUpdatedAt,
        deletedAt: null,
      },
    });

    if (shouldUpdateUserWeight) {
      await tx.user.update({
        where: { id: userId },
        data: { currentWeightKg: nextUserWeightKg },
      });
    }

    return {
      result: {
        mutationId: mutation.mutationId,
        status: 'accepted',
        clientId: p.localDate,
        serverId: saved.id,
      },
    };
  });
}
