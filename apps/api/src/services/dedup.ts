import type { CardioMetric, Prisma, PrismaClient, WorkoutSession } from '@prisma/client';
import {
  DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
  DEFAULT_FUZZY_MAX_START_DIFF_SEC,
  compareFuzzyCardioDuplicate,
  evaluateCardioDedup,
  type CardioDedupCandidate,
} from '@forgestride/science-engine';
import type {
  CardioDuplicateCheckRequest,
  CardioDuplicateCheckResponse,
  CardioDuplicateMatch,
  SportSubtype,
  WorkoutSource,
} from '@forgestride/shared-types';
import {
  PG_TIMESTAMPTZ_MAX_MS,
  PG_TIMESTAMPTZ_MIN_MS,
  isSupportedTimestampMs,
} from '../lib/date-time';
import { AppError } from '../lib/errors';
import { parseCardioHrZones } from '../lib/serializers';

type DbClient = Prisma.TransactionClient | PrismaClient;

export type CardioSessionForDedup = WorkoutSession & {
  cardioMetrics: Pick<CardioMetric, 'avgHr' | 'hrZonesSec' | 'routePolyline'> | null;
};

export function hasPositiveHrZones(zones: unknown): boolean {
  const parsed = parseCardioHrZones(zones);
  if (!parsed) return false;
  return parsed.z1 + parsed.z2 + parsed.z3 + parsed.z4 + parsed.z5 > 0;
}

export function mapSessionRowToDedupCandidate(
  row: CardioSessionForDedup,
): CardioDedupCandidate {
  const avgHr = row.cardioMetrics?.avgHr ?? null;
  const hasZones = hasPositiveHrZones(row.cardioMetrics?.hrZonesSec);
  const routePolyline = row.cardioMetrics?.routePolyline ?? null;

  return {
    id: row.id,
    sessionType: 'cardio',
    source: row.source as WorkoutSource,
    externalId: row.externalId,
    sportSubtype: (row.sportSubtype ?? 'other') as SportSubtype,
    startedAt: row.startedAt.toISOString(),
    durationSec: row.durationSec,
    avgHr,
    hasHr: (avgHr !== null && avgHr > 0) || hasZones,
    hrSampleCount: null, // raw hr_samples are intentionally not persisted in PG16
    routePolyline,
    hasPolyline: routePolyline !== null && routePolyline.trim().length > 0,
  };
}

export async function findExactCardioDuplicate(
  db: DbClient,
  userId: string,
  source: WorkoutSource,
  externalId: string | null | undefined,
  excludeSessionId?: string,
): Promise<CardioSessionForDedup | null> {
  const trimmed = externalId?.trim();
  if (!trimmed) return null;

  // Intentionally do NOT filter mergedIntoSessionId here so we match partial unique index
  // uq_sessions_user_source_ext (user_id, source, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL
  return db.workoutSession.findFirst({
    where: {
      userId,
      source,
      externalId: trimmed,
      deletedAt: null,
      ...(excludeSessionId ? { id: { not: excludeSessionId } } : {}),
    },
    include: {
      cardioMetrics: {
        select: { avgHr: true, hrZonesSec: true, routePolyline: true },
      },
    },
  });
}

export interface FuzzyMatchEntry {
  existing: CardioSessionForDedup;
  startDiffSec: number;
  durationDiffRatio: number;
  winnerId: string;
  loserId: string;
  reason: string;
}

export function alignHrSampleCountForPersistedComparison(
  incoming: CardioDedupCandidate,
  persisted: CardioDedupCandidate,
): CardioDedupCandidate {
  if (
    persisted.hrSampleCount !== null ||
    incoming.hrSampleCount === null ||
    incoming.hrSampleCount === undefined
  ) {
    return incoming;
  }
  const incomingHasHr =
    incoming.hasHr === true ||
    (typeof incoming.hrSampleCount === 'number' && incoming.hrSampleCount > 0) ||
    (typeof incoming.avgHr === 'number' && Number.isFinite(incoming.avgHr) && incoming.avgHr > 0);
  return {
    ...incoming,
    hasHr: incomingHasHr,
    hrSampleCount: null,
  };
}

export async function findFuzzyCardioMatches(
  db: DbClient,
  userId: string,
  candidate: CardioDedupCandidate,
  excludeSessionId?: string,
): Promise<FuzzyMatchEntry[]> {
  const candidateStartMs = Date.parse(candidate.startedAt as string);
  if (!Number.isFinite(candidateStartMs)) return [];

  const windowMs = DEFAULT_FUZZY_MAX_START_DIFF_SEC * 1000;
  const gteMs = Math.max(PG_TIMESTAMPTZ_MIN_MS, candidateStartMs - windowMs);
  const lteMs = Math.min(PG_TIMESTAMPTZ_MAX_MS, candidateStartMs + windowMs);
  const rows = await db.workoutSession.findMany({
    where: {
      userId,
      sessionType: 'cardio',
      sportSubtype: candidate.sportSubtype,
      deletedAt: null,
      mergedIntoSessionId: null,
      startedAt: {
        gte: new Date(gteMs),
        lte: new Date(lteMs),
      },
      ...(excludeSessionId ? { id: { not: excludeSessionId } } : {}),
    },
    include: {
      cardioMetrics: {
        select: { avgHr: true, hrZonesSec: true, routePolyline: true },
      },
    },
    orderBy: [{ startedAt: 'asc' }, { id: 'asc' }],
  });

  const matches: FuzzyMatchEntry[] = [];
  for (const row of rows) {
    const existingCandidate = mapSessionRowToDedupCandidate(row);
    const alignedCandidate = alignHrSampleCountForPersistedComparison(
      candidate,
      existingCandidate,
    );
    const fuzzy = compareFuzzyCardioDuplicate(alignedCandidate, existingCandidate, {
      maxStartDiffSec: DEFAULT_FUZZY_MAX_START_DIFF_SEC,
      maxDurationDiffRatio: DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
    });
    if (!fuzzy.isMatch) continue;

    const evaluated = evaluateCardioDedup(alignedCandidate, existingCandidate, {
      maxStartDiffSec: DEFAULT_FUZZY_MAX_START_DIFF_SEC,
      maxDurationDiffRatio: DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
    });
    if (evaluated.isDuplicate && evaluated.winner && evaluated.loser) {
      matches.push({
        existing: row,
        startDiffSec: evaluated.startDiffSec,
        durationDiffRatio: evaluated.durationDiffRatio,
        winnerId: evaluated.winner.id,
        loserId: evaluated.loser.id,
        reason: evaluated.reason,
      });
    }
  }

  // Prefer closest timestamp match first
  matches.sort((a, b) => a.startDiffSec - b.startDiffSec || a.durationDiffRatio - b.durationDiffRatio);
  return matches;
}

export async function checkCardioDuplicate(
  prisma: PrismaClient,
  userId: string,
  req: CardioDuplicateCheckRequest,
): Promise<CardioDuplicateCheckResponse> {
  const parsedStartMs = Date.parse(req.startedAt);
  if (!isSupportedTimestampMs(parsedStartMs)) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'startedAt must be between 1970-01-01 and 2099-12-31',
    );
  }
  const candidate: CardioDedupCandidate = {
    id: '__candidate__',
    sessionType: 'cardio',
    source: req.source,
    externalId: req.externalId ?? null,
    sportSubtype: req.sportSubtype,
    startedAt: new Date(parsedStartMs).toISOString(),
    durationSec: req.durationSec,
    hasHr: req.hasHr,
    hrSampleCount: req.hrSampleCount ?? null,
    hasPolyline: req.hasPolyline,
  };

  let exactMatch: CardioDuplicateMatch | null = null;
  const exactRow = await findExactCardioDuplicate(
    prisma,
    userId,
    req.source,
    req.externalId,
  );
  if (exactRow) {
    const existingCand = mapSessionRowToDedupCandidate(exactRow);
    const evaluated = evaluateCardioDedup(candidate, existingCand);
    exactMatch = {
      sessionId: exactRow.id,
      title: exactRow.title,
      source: exactRow.source as WorkoutSource,
      externalId: exactRow.externalId,
      sportSubtype: (exactRow.sportSubtype ?? 'other') as SportSubtype,
      startedAt: exactRow.startedAt.toISOString(),
      durationSec: exactRow.durationSec,
      matchType: 'exact',
      startDiffSec: evaluated.startDiffSec,
      durationDiffRatio: evaluated.durationDiffRatio,
      recommendedWinner: 'existing',
      reason: evaluated.reason,
    };
  }

  const fuzzyEntries = await findFuzzyCardioMatches(
    prisma,
    userId,
    candidate,
    exactRow?.id,
  );
  const fuzzyMatches: CardioDuplicateMatch[] = fuzzyEntries.map((entry) => ({
    sessionId: entry.existing.id,
    title: entry.existing.title,
    source: entry.existing.source as WorkoutSource,
    externalId: entry.existing.externalId,
    sportSubtype: (entry.existing.sportSubtype ?? 'other') as SportSubtype,
    startedAt: entry.existing.startedAt.toISOString(),
    durationSec: entry.existing.durationSec,
    matchType: 'fuzzy',
    startDiffSec: entry.startDiffSec,
    durationDiffRatio: entry.durationDiffRatio,
    recommendedWinner: entry.winnerId === candidate.id ? 'candidate' : 'existing',
    reason: entry.reason,
  }));

  let recommendation: CardioDuplicateCheckResponse['recommendation'] = 'import';
  if (exactMatch) {
    recommendation = 'skip_exact';
  } else if (fuzzyMatches.some((m) => m.recommendedWinner === 'candidate')) {
    recommendation = 'merge_prefer_candidate';
  } else if (fuzzyMatches.length > 0) {
    recommendation = 'merge_prefer_existing';
  }

  return {
    hasDuplicate: exactMatch !== null || fuzzyMatches.length > 0,
    exactMatch,
    fuzzyMatches,
    recommendation,
  };
}

/**
 * Marks `loserId` as merged into `winnerId` and flattens any existing children
 * pointing to `loserId` onto `winnerId` to avoid transitive merge chains.
 */
export async function mergeCardioSessions(
  tx: Prisma.TransactionClient,
  userId: string,
  winnerId: string,
  loserId: string,
): Promise<WorkoutSession[]> {
  if (winnerId === loserId) return [];

  const winner = await tx.workoutSession.findFirst({
    where: { userId, id: winnerId, deletedAt: null },
    include: {
      cardioMetrics: {
        select: { avgHr: true, hrZonesSec: true, routePolyline: true },
      },
    },
  });

  const childrenOfLoser = await tx.workoutSession.findMany({
    where: { userId, mergedIntoSessionId: loserId, deletedAt: null },
    include: {
      cardioMetrics: {
        select: { avgHr: true, hrZonesSec: true, routePolyline: true },
      },
    },
  });

  const unmergedChildren: WorkoutSession[] = [];
  if (childrenOfLoser.length > 0) {
    const toReparent: string[] = [];
    const toUnmerge: string[] = [];
    const winnerCand = winner ? mapSessionRowToDedupCandidate(winner) : null;

    for (const child of childrenOfLoser) {
      if (child.id === winnerId) continue;
      if (!winnerCand) {
        toUnmerge.push(child.id);
        unmergedChildren.push(child);
        continue;
      }
      const childCand = mapSessionRowToDedupCandidate(child);
      const alignedChild = alignHrSampleCountForPersistedComparison(childCand, winnerCand);
      const check = compareFuzzyCardioDuplicate(alignedChild, winnerCand, {
        maxStartDiffSec: DEFAULT_FUZZY_MAX_START_DIFF_SEC,
        maxDurationDiffRatio: DEFAULT_FUZZY_MAX_DURATION_DIFF_RATIO,
      });
      if (check.isMatch) {
        toReparent.push(child.id);
      } else {
        toUnmerge.push(child.id);
        unmergedChildren.push(child);
      }
    }

    if (toReparent.length > 0) {
      await tx.workoutSession.updateMany({
        where: { id: { in: toReparent }, userId },
        data: { mergedIntoSessionId: winnerId, updatedAt: new Date() },
      });
    }
    if (toUnmerge.length > 0) {
      await tx.workoutSession.updateMany({
        where: { id: { in: toUnmerge }, userId },
        data: { mergedIntoSessionId: null, updatedAt: new Date() },
      });
    }
  }

  // Detach any soft-deleted children so no stale transitive chain remains.
  await tx.workoutSession.updateMany({
    where: { userId, mergedIntoSessionId: loserId, deletedAt: { not: null } },
    data: { mergedIntoSessionId: null, updatedAt: new Date() },
  });

  await tx.workoutSession.updateMany({
    where: { userId, id: loserId },
    data: { mergedIntoSessionId: winnerId, updatedAt: new Date() },
  });

  return unmergedChildren;
}

/**
 * When a merge winner is soft-deleted, restore any active merged loser(s) so no
 * workout remains invisibly orphaned behind a deleted winner.
 */
export async function restoreMergedChildrenOnDelete(
  tx: Prisma.TransactionClient,
  userId: string,
  winnerId: string,
): Promise<WorkoutSession[]> {
  const children = await tx.workoutSession.findMany({
    where: { userId, mergedIntoSessionId: winnerId, deletedAt: null },
  });
  if (children.length === 0) return [];

  await tx.workoutSession.updateMany({
    where: { id: { in: children.map((c) => c.id) }, userId },
    data: { mergedIntoSessionId: null, updatedAt: new Date() },
  });
  return children;
}

/**
 * Reversible undo-merge: accepts either the loser session ID (having mergedIntoSessionId)
 * or the winner session ID (having merged child session(s)).
 */
export async function undoSessionMerge(
  tx: Prisma.TransactionClient,
  userId: string,
  sessionId: string,
): Promise<{
  restoredWinnerSessionId: string;
  restoredLoserSessionId: string;
  restoredLoserSessionIds: string[];
  affectedSessions: WorkoutSession[];
}> {
  const target = await tx.workoutSession.findFirst({
    where: { id: sessionId, userId, deletedAt: null },
  });
  if (!target) {
    throw new AppError(404, 'NOT_FOUND', 'Session not found');
  }

  if (target.mergedIntoSessionId) {
    const winnerId = target.mergedIntoSessionId;
    const winner = await tx.workoutSession.findFirst({
      where: { id: winnerId, userId, deletedAt: null },
    });
    await tx.workoutSession.update({
      where: { id: target.id },
      data: { mergedIntoSessionId: null, updatedAt: new Date() },
    });
    return {
      restoredWinnerSessionId: winner ? winner.id : target.id,
      restoredLoserSessionId: target.id,
      restoredLoserSessionIds: [target.id],
      affectedSessions: winner ? [winner, target] : [target],
    };
  }

  const children = await tx.workoutSession.findMany({
    where: { userId, mergedIntoSessionId: target.id, deletedAt: null },
    orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
  });
  const firstChild = children[0];
  if (!firstChild) {
    throw new AppError(409, 'NOT_MERGED', 'Session is not currently merged with another record');
  }

  const childIds = children.map((c) => c.id);
  await tx.workoutSession.updateMany({
    where: { id: { in: childIds }, userId },
    data: { mergedIntoSessionId: null, updatedAt: new Date() },
  });

  return {
    restoredWinnerSessionId: target.id,
    restoredLoserSessionId: firstChild.id,
    restoredLoserSessionIds: childIds,
    affectedSessions: [target, ...children],
  };
}
