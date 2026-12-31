import type { QueryClient } from '@tanstack/react-query';
import type {
  PersonalRecord,
  SyncMutation,
  UndoMergeResponse,
} from '@forgestride/shared-types';
import {
  applyMutationBatchResult,
  claimNextBatch,
  dismissDeadLetterMutation,
  getOutboxSummary,
  markMutationDeadLetter,
  parseMutationRow,
  retryDeadLetterMutation,
  type MutationBatchOutcome,
  type OutboxRow,
  type OutboxSummary,
} from '@/db/outbox';
import { getSyncKv, setSyncKv } from '@/db/repositories';
import { SYNC_KV_KEYS } from '@/db/schema';
import { safeTimestampMs, type SqliteDatabase } from '@/db/sqlite-adapter';
import { ApiClientError, type ApiClient } from './api-client';
import type { NetworkStatusAdapter } from './network-adapter';
import { QUERY_KEYS } from './query-client';

export const DEDUP_MERGE_TOAST_MESSAGE = '已智能合并同一次有氧记录';

export interface DedupToastInfo {
  sessionId: string;
  mergedIntoSessionId: string;
  message: string;
}

export interface SyncFlushReport {
  skippedOffline: boolean;
  batchesSent: number;
  syncedCount: number;
  conflictCount: number;
  deadLetterCount: number;
  retryWaitCount: number;
  newPRs: PersonalRecord[];
  mergedCardioEvents: DedupToastInfo[];
  summary: OutboxSummary;
}

export interface SyncEngineCallbacks {
  onStatusChange?: (summary: OutboxSummary, isSyncing: boolean) => void;
  onOnlineChange?: (online: boolean) => void;
  onDedupMerged?: (toast: DedupToastInfo) => void;
  onPendingNewCardioChange?: (count: number) => void;
  onSyncedAt?: (iso: string) => void;
}

export interface SyncEngineDeps {
  db: SqliteDatabase;
  apiClient: ApiClient;
  networkAdapter: NetworkStatusAdapter;
  queryClient?: QueryClient;
  batchSize?: number;
  nowFn?: () => number;
  callbacks?: SyncEngineCallbacks;
}

export interface SyncEngine {
  flush(reason?: 'manual' | 'enqueue' | 'online' | 'foreground'): Promise<SyncFlushReport>;
  isFlushing(): boolean;
  getSummary(): OutboxSummary;
  retryDeadLetter(mutationId: string): Promise<SyncFlushReport>;
  dismissDeadLetter(mutationId: string): OutboxSummary;
  undoMerge(sessionId: string): Promise<UndoMergeResponse>;
  recordPendingNewCardio(delta: number): number;
  clearPendingNewCardio(): void;
  resetSessionState(): void;
  startAutoTriggers(): () => void;
}

function isRetryableApiError(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    if (
      err.isNetworkError ||
      err.isTimeout ||
      err.code === 'INVALID_JSON' ||
      err.code === 'INVALID_RESPONSE'
    ) {
      return true;
    }
    // Auth errors (401/403) and transient HTTP statuses (408/425/429/5xx) must
    // park mutations in retry_wait instead of permanently dead-lettering workouts.
    if (
      err.status === 0 ||
      err.status === 401 ||
      err.status === 403 ||
      err.status === 408 ||
      err.status === 425 ||
      err.status === 429 ||
      err.status >= 500
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export function createSyncEngine(deps: SyncEngineDeps): SyncEngine {
  const { db, apiClient, networkAdapter, queryClient, callbacks } = deps;
  const batchSize = Math.max(1, Math.min(100, deps.batchSize ?? 20));
  const nowFn = deps.nowFn ?? (() => Date.now());

  // Monotonic epoch incremented on logout/account switch so stale in-flight
  // flushes can never write back into SQLite, sync_kv, toasts, or QueryClient.
  let sessionEpoch = 0;
  let activeFlush: Promise<SyncFlushReport> | null = null;
  let trailingFlushRequested = false;
  const inFlightUndos = new Map<string, Promise<UndoMergeResponse>>();

  function emptyReport(skippedOffline: boolean): SyncFlushReport {
    return {
      skippedOffline,
      batchesSent: 0,
      syncedCount: 0,
      conflictCount: 0,
      deadLetterCount: 0,
      retryWaitCount: 0,
      newPRs: [],
      mergedCardioEvents: [],
      summary: getOutboxSummary(db),
    };
  }

  function emitSummary(syncing: boolean, flushEpoch: number): OutboxSummary {
    const summary = getOutboxSummary(db);
    if (flushEpoch === sessionEpoch) {
      callbacks?.onStatusChange?.(summary, syncing);
    }
    return summary;
  }

  async function invalidateSyncedQueries(flushEpoch: number): Promise<void> {
    if (!queryClient || flushEpoch !== sessionEpoch) return;
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.sessions }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.today }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.insights }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.templates }),
      queryClient.invalidateQueries({ queryKey: QUERY_KEYS.history }),
    ]);
  }

  async function executeFlushLoop(flushEpoch: number): Promise<SyncFlushReport> {
    const online = await networkAdapter.isOnline();
    if (flushEpoch !== sessionEpoch) {
      return emptyReport(false);
    }
    callbacks?.onOnlineChange?.(online);
    if (!online) {
      const summary = emitSummary(false, flushEpoch);
      return {
        skippedOffline: true,
        batchesSent: 0,
        syncedCount: 0,
        conflictCount: 0,
        deadLetterCount: 0,
        retryWaitCount: 0,
        newPRs: [],
        mergedCardioEvents: [],
        summary,
      };
    }

    let batchesSent = 0;
    let totalSynced = 0;
    let totalConflicts = 0;
    let totalDeadLetters = 0;
    let totalRetryWait = 0;
    const allNewPRs: PersonalRecord[] = [];
    const allMergedEvents: DedupToastInfo[] = [];

    emitSummary(true, flushEpoch);

    try {
      while (flushEpoch === sessionEpoch) {
        const nowMs = nowFn();
        const claimed = claimNextBatch(db, nowMs, batchSize);
        if (claimed.length === 0) break;

        const validRows: OutboxRow[] = [];
        const mutations: SyncMutation[] = [];

        for (const row of claimed) {
          const parsed = parseMutationRow(row);
          if (!parsed) {
            markMutationDeadLetter(db, row.mutationId, 'MALFORMED_PAYLOAD_JSON');
            totalDeadLetters += 1;
            continue;
          }
          validRows.push(row);
          mutations.push(parsed);
        }

        if (validRows.length === 0) {
          continue;
        }

        batchesSent += 1;

        try {
          const response = await apiClient.syncMutations({ mutations });
          if (flushEpoch !== sessionEpoch) {
            return emptyReport(false);
          }

          const resultMap = new Map(response.results.map((item) => [item.mutationId, item]));
          const outcomes: MutationBatchOutcome[] = [];

          for (const row of validRows) {
            const item = resultMap.get(row.mutationId);
            if (!item) {
              outcomes.push({
                mutationId: row.mutationId,
                outcome: 'retry',
                errorMessage: '服务端未返回该条同步结果',
              });
              continue;
            }
            if (item.status === 'accepted') {
              outcomes.push({
                mutationId: row.mutationId,
                outcome: 'accepted',
                serverResult: item,
              });
            } else if (item.status === 'conflict') {
              outcomes.push({
                mutationId: row.mutationId,
                outcome: 'conflict',
                serverResult: item,
              });
            } else {
              outcomes.push({
                mutationId: row.mutationId,
                outcome: 'rejected',
                errorCode: item.errorCode,
                errorMessage: item.errorMessage ?? '服务端拒绝了该条变更',
              });
            }
          }

          const stats = applyMutationBatchResult(db, validRows, outcomes, nowFn());
          totalSynced += stats.syncedIds.length;
          totalConflicts += stats.conflictIds.length;
          totalDeadLetters += stats.deadLetterIds.length;
          totalRetryWait += stats.retryWaitIds.length;

          if (response.newPRs.length > 0) {
            allNewPRs.push(...response.newPRs);
          }

          const mergedLoserIds = new Set(stats.mergedCardioEvents.map((e) => e.mutationId));
          for (const evt of stats.mergedCardioEvents) {
            const toast: DedupToastInfo = {
              sessionId: evt.serverId,
              mergedIntoSessionId: evt.mergedIntoSessionId,
              message: DEDUP_MERGE_TOAST_MESSAGE,
            };
            allMergedEvents.push(toast);
            if (flushEpoch === sessionEpoch) {
              callbacks?.onDedupMerged?.(toast);
            }
          }

          const cardioSyncedCount = validRows.filter(
            (r) =>
              r.kind === 'upsert_cardio_session' &&
              stats.syncedIds.includes(r.mutationId) &&
              !mergedLoserIds.has(r.mutationId)
          ).length;
          if (cardioSyncedCount > 0 && flushEpoch === sessionEpoch) {
            recordPendingNewCardio(cardioSyncedCount);
          }

          if (
            (stats.syncedIds.length > 0 || stats.conflictIds.length > 0) &&
            flushEpoch === sessionEpoch
          ) {
            const syncedIso = new Date(safeTimestampMs(nowFn())).toISOString();
            setSyncKv(db, SYNC_KV_KEYS.lastSyncCompletedAt, syncedIso);
            callbacks?.onSyncedAt?.(syncedIso);
          }

          if (stats.retryWaitIds.length > 0) {
            break;
          }
        } catch (err) {
          if (flushEpoch !== sessionEpoch) {
            return emptyReport(false);
          }

          const retryable = isRetryableApiError(err);
          const errorMessage = err instanceof Error ? err.message : '同步请求异常';
          const errorCode = err instanceof ApiClientError ? err.code : 'SYNC_ERROR';

          const outcomes: MutationBatchOutcome[] = validRows.map((row) =>
            retryable
              ? {
                  mutationId: row.mutationId,
                  outcome: 'retry',
                  errorMessage,
                }
              : {
                  mutationId: row.mutationId,
                  outcome: 'rejected',
                  errorCode,
                  errorMessage,
                }
          );

          const stats = applyMutationBatchResult(db, validRows, outcomes, nowFn());
          totalDeadLetters += stats.deadLetterIds.length;
          totalRetryWait += stats.retryWaitIds.length;

          if (retryable) {
            break;
          }
        }
      }

      if ((totalSynced > 0 || totalConflicts > 0) && flushEpoch === sessionEpoch) {
        await invalidateSyncedQueries(flushEpoch);
      }
    } finally {
      if (flushEpoch === sessionEpoch) {
        emitSummary(false, flushEpoch);
      }
    }

    const summary = getOutboxSummary(db);
    return {
      skippedOffline: false,
      batchesSent,
      syncedCount: totalSynced,
      conflictCount: totalConflicts,
      deadLetterCount: totalDeadLetters,
      retryWaitCount: totalRetryWait,
      newPRs: allNewPRs,
      mergedCardioEvents: allMergedEvents,
      summary,
    };
  }

  function recordPendingNewCardio(delta: number): number {
    const raw = Number(getSyncKv(db, SYNC_KV_KEYS.pendingNewCardioCount) ?? '0');
    const next = Math.max(0, (Number.isFinite(raw) ? raw : 0) + Math.max(0, Math.floor(delta)));
    setSyncKv(db, SYNC_KV_KEYS.pendingNewCardioCount, String(next));
    callbacks?.onPendingNewCardioChange?.(next);
    return next;
  }

  function clearPendingNewCardio(): void {
    setSyncKv(db, SYNC_KV_KEYS.pendingNewCardioCount, '0');
    callbacks?.onPendingNewCardioChange?.(0);
  }

  function resetSessionState(): void {
    sessionEpoch += 1;
    trailingFlushRequested = false;
    activeFlush = null;
    inFlightUndos.clear();
  }

  async function flush(): Promise<SyncFlushReport> {
    if (activeFlush) {
      trailingFlushRequested = true;
      return activeFlush;
    }

    const flushEpoch = sessionEpoch;
    const currentFlush = (async () => {
      let report = await executeFlushLoop(flushEpoch);
      while (trailingFlushRequested && flushEpoch === sessionEpoch) {
        trailingFlushRequested = false;
        const followUp = await executeFlushLoop(flushEpoch);
        report = {
          skippedOffline: followUp.skippedOffline,
          batchesSent: report.batchesSent + followUp.batchesSent,
          syncedCount: report.syncedCount + followUp.syncedCount,
          conflictCount: report.conflictCount + followUp.conflictCount,
          deadLetterCount: report.deadLetterCount + followUp.deadLetterCount,
          retryWaitCount: report.retryWaitCount + followUp.retryWaitCount,
          newPRs: [...report.newPRs, ...followUp.newPRs],
          mergedCardioEvents: [...report.mergedCardioEvents, ...followUp.mergedCardioEvents],
          summary: followUp.summary,
        };
      }
      return report;
    })();

    activeFlush = currentFlush;

    try {
      return await currentFlush;
    } finally {
      if (activeFlush === currentFlush) {
        activeFlush = null;
        trailingFlushRequested = false;
      }
    }
  }

  return {
    flush,
    isFlushing() {
      return activeFlush !== null;
    },
    getSummary() {
      return getOutboxSummary(db);
    },
    async retryDeadLetter(mutationId: string) {
      const transitioned = retryDeadLetterMutation(db, mutationId, nowFn());
      emitSummary(false, sessionEpoch);
      if (!transitioned) {
        return emptyReport(false);
      }
      return flush();
    },
    dismissDeadLetter(mutationId: string) {
      dismissDeadLetterMutation(db, mutationId);
      return emitSummary(false, sessionEpoch);
    },
    async undoMerge(sessionId: string) {
      const existing = inFlightUndos.get(sessionId);
      if (existing) {
        return existing;
      }
      const undoEpoch = sessionEpoch;
      let promise!: Promise<UndoMergeResponse>;
      promise = (async () => {
        try {
          const result = await apiClient.undoSessionMerge(sessionId);
          await invalidateSyncedQueries(undoEpoch);
          return result;
        } finally {
          if (inFlightUndos.get(sessionId) === promise) {
            inFlightUndos.delete(sessionId);
          }
        }
      })();
      inFlightUndos.set(sessionId, promise);
      return promise;
    },
    recordPendingNewCardio,
    clearPendingNewCardio,
    resetSessionState,
    startAutoTriggers() {
      const unsubNetwork = networkAdapter.subscribe((online) => {
        callbacks?.onOnlineChange?.(online);
        if (online) {
          void flush();
        }
      });
      return () => {
        unsubNetwork();
      };
    },
  };
}
