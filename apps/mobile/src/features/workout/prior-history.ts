import type { StrengthPriorBest } from '@forgestride/science-engine';
import type { SessionDetail } from '@forgestride/shared-types';
import { listServerSessionSnapshots } from '@/db/repositories';
import type { SqliteDatabase } from '@/db/sqlite-adapter';

export interface DerivedPriorStrengthData {
  priorByExercise: Record<string, { weightInputKg: number; reps: number }>;
  priorBests: Record<string, StrengthPriorBest>;
}

/**
 * Extracts prior working-set prefills (`priorByExercise`) and historical bests
 * (`priorBests`) from locally cached `server_session:*` snapshots and optional
 * already-loaded session details, indexing by BOTH UUID `exerciseId` and `exerciseSlug`.
 */
export function derivePriorStrengthData(
  db: SqliteDatabase | null,
  extraSessions: ReadonlyArray<SessionDetail> = []
): DerivedPriorStrengthData {
  const seenSessionIds = new Set<string>();
  const sessions: SessionDetail[] = [];

  const isValidSession = (sess: unknown): sess is SessionDetail => {
    if (!sess || typeof sess !== 'object') return false;
    const candidate = sess as SessionDetail;
    return (
      candidate.sessionType === 'strength' &&
      typeof candidate.clientId === 'string' &&
      typeof candidate.startedAt === 'string' &&
      Number.isFinite(Date.parse(candidate.startedAt)) &&
      Array.isArray(candidate.strengthSets)
    );
  };

  for (const sess of extraSessions) {
    if (!isValidSession(sess) || seenSessionIds.has(sess.clientId)) continue;
    seenSessionIds.add(sess.clientId);
    sessions.push(sess);
  }

  if (db) {
    for (const sess of listServerSessionSnapshots(db)) {
      if (!isValidSession(sess) || seenSessionIds.has(sess.clientId)) continue;
      seenSessionIds.add(sess.clientId);
      sessions.push(sess);
    }
  }

  const parseFiniteMs = (iso: unknown): number => {
    if (typeof iso !== 'string') return Number.NEGATIVE_INFINITY;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  };

  const validSessions = sessions;
  // Sort oldest -> newest so latest working set wins for `priorByExercise`, with deterministic tie-breakers.
  validSessions.sort((a, b) => {
    const startDiff = Date.parse(a.startedAt) - Date.parse(b.startedAt);
    if (startDiff !== 0) return startDiff;
    const updatedA = parseFiniteMs(a.updatedAt);
    const updatedB = parseFiniteMs(b.updatedAt);
    if (updatedA !== updatedB) return updatedA - updatedB;
    const endedA = parseFiniteMs(a.endedAt);
    const endedB = parseFiniteMs(b.endedAt);
    if (endedA !== endedB) return endedA - endedB;
    const idA = typeof a.id === 'string' ? a.id : '';
    const idB = typeof b.id === 'string' ? b.id : '';
    if (idA !== idB) return idA < idB ? -1 : 1;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });

  // Track known slugs per exerciseId so a session carrying `exerciseSlug: null`
  // does not leave stale entries under the exercise's slug key.
  const knownSlugByExerciseId = new Map<string, string>();
  for (const sess of validSessions) {
    if (!Array.isArray(sess.strengthSets)) continue;
    for (const s of sess.strengthSets) {
      if (!s || typeof s !== 'object' || typeof s.exerciseId !== 'string') continue;
      if (typeof s.exerciseSlug === 'string' && s.exerciseSlug) {
        knownSlugByExerciseId.set(s.exerciseId, s.exerciseSlug);
      }
    }
  }

  const priorByExercise: Record<string, { weightInputKg: number; reps: number }> = {};
  const priorBests: Record<string, StrengthPriorBest> = {};

  const updateBest = (
    key: string,
    stats: { e1rmKg: number | null; maxWeightKg: number | null; sessionVolumeKg: number }
  ) => {
    const existing = priorBests[key] ?? {};
    const validE1rm = stats.e1rmKg !== null && Number.isFinite(stats.e1rmKg) ? stats.e1rmKg : null;
    const validMaxW =
      stats.maxWeightKg !== null && Number.isFinite(stats.maxWeightKg) ? stats.maxWeightKg : null;
    const validVol = Number.isFinite(stats.sessionVolumeKg) ? stats.sessionVolumeKg : 0;
    priorBests[key] = {
      e1rmKg:
        validE1rm !== null && (existing.e1rmKg == null || validE1rm > existing.e1rmKg)
          ? validE1rm
          : existing.e1rmKg,
      maxWeightKg:
        validMaxW !== null && (existing.maxWeightKg == null || validMaxW > existing.maxWeightKg)
          ? validMaxW
          : existing.maxWeightKg,
      sessionVolumeKg:
        validVol > 0 && (existing.sessionVolumeKg == null || validVol > existing.sessionVolumeKg)
          ? validVol
          : existing.sessionVolumeKg,
    };
  };

  for (const sess of validSessions) {
    if (!Array.isArray(sess.strengthSets)) continue;
    const volumeByKey = new Map<string, number>();
    const bestE1rmByKey = new Map<string, number>();
    const bestWeightByKey = new Map<string, number>();

    const sortedSets = sess.strengthSets
      .filter((s) => Boolean(s && typeof s === 'object' && typeof s.exerciseId === 'string'))
      .sort((a, b) => {
        const idxA = Number.isFinite(a.setIndex) ? a.setIndex : Number.POSITIVE_INFINITY;
        const idxB = Number.isFinite(b.setIndex) ? b.setIndex : Number.POSITIVE_INFINITY;
        return idxA - idxB;
      });
    const sessionKeys = new Set<string>();
    for (const s of sortedSets) {
      if (!s.isCompleted) continue;
      const slugCandidate =
        typeof s.exerciseSlug === 'string' && s.exerciseSlug
          ? s.exerciseSlug
          : knownSlugByExerciseId.get(s.exerciseId) ?? null;
      const keys =
        slugCandidate && slugCandidate !== s.exerciseId
          ? [s.exerciseId, slugCandidate]
          : [s.exerciseId];

      for (const k of keys) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        if (s.setType === 'working') {
          if (
            Number.isFinite(s.weightInputKg) &&
            s.weightInputKg >= 0 &&
            Number.isFinite(s.reps) &&
            s.reps > 0
          ) {
            priorByExercise[k] = {
              weightInputKg: s.weightInputKg,
              reps: s.reps,
            };
          }
          if (Number.isFinite(s.weightEffectiveKg) && s.weightEffectiveKg >= 0) {
            sessionKeys.add(k);
            const prevW = bestWeightByKey.get(k);
            if (prevW === undefined || s.weightEffectiveKg > prevW) {
              bestWeightByKey.set(k, s.weightEffectiveKg);
            }
          }
          if (typeof s.e1rmKg === 'number' && Number.isFinite(s.e1rmKg) && s.e1rmKg > 0) {
            sessionKeys.add(k);
            const prevE = bestE1rmByKey.get(k);
            if (prevE === undefined || s.e1rmKg > prevE) {
              bestE1rmByKey.set(k, s.e1rmKg);
            }
          }
        }
        if (
          s.setType !== 'warmup' &&
          Number.isFinite(s.weightEffectiveKg) &&
          s.weightEffectiveKg >= 0 &&
          Number.isFinite(s.reps) &&
          s.reps > 0
        ) {
          const vol = s.weightEffectiveKg * s.reps;
          if (Number.isFinite(vol) && vol >= 0) {
            sessionKeys.add(k);
            volumeByKey.set(k, (volumeByKey.get(k) ?? 0) + vol);
          }
        }
      }
    }

    for (const k of sessionKeys) {
      updateBest(k, {
        e1rmKg: bestE1rmByKey.get(k) ?? null,
        maxWeightKg: bestWeightByKey.get(k) ?? null,
        sessionVolumeKg: volumeByKey.get(k) ?? 0,
      });
    }
  }

  return { priorByExercise, priorBests };
}
