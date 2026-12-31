import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionDetail } from '@forgestride/shared-types';
import { enqueueMutation, getOutboxSummary, listOutboxRows, markMutationDeadLetter } from '@/db/outbox';
import { getServerSessionSnapshot, getSyncKv } from '@/db/repositories';
import { SYNC_KV_KEYS } from '@/db/schema';
import { initializeDatabase } from '@/db/sqlite-adapter';
import { ApiClientError, type ApiClient } from '@/services/api-client';
import { createStaticNetworkAdapter } from '@/services/network-adapter';
import { createAppQueryClient } from '@/services/query-client';
import { DEDUP_MERGE_TOAST_MESSAGE, createSyncEngine } from '@/services/sync-engine';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

const makeCardioDetail = (
  clientId: string,
  serverId: string,
  mergedIntoSessionId: string | null = null
): SessionDetail => ({
  id: serverId,
  clientId,
  sessionType: 'cardio',
  sportSubtype: 'run',
  title: '10km 节奏跑',
  source: 'gpx_file',
  externalId: 'a'.repeat(64),
  startedAt: '2026-12-31T08:00:00.000Z',
  endedAt: '2026-12-31T08:50:00.000Z',
  durationSec: 3000,
  sessionRpe: 7,
  loadAu: 88.2,
  loadConfidence: 'high',
  templateId: null,
  isOfflineCreated: true,
  healthkitExportedAt: null,
  mergedIntoSessionId,
  bodyweightSnapshotKg: null,
  muscleFatigue: { quads: 22 },
  notes: null,
  clientUpdatedAt: '2026-12-31T08:50:00.000Z',
  strengthSets: [],
  cardioMetrics: null,
  createdAt: '2026-12-31T08:50:00.000Z',
  updatedAt: '2026-12-31T08:50:00.000Z',
});

describe('sync-engine (real node:sqlite)', () => {
  let ctx: ReturnType<typeof createNodeSqliteTestDb>;

  beforeEach(() => {
    ctx = createNodeSqliteTestDb();
    initializeDatabase(ctx.db, 10_000);
  });

  afterEach(() => {
    ctx.close();
  });

  it('flushes FIFO, surfaces dedup merge toast without inflating pendingNewCardioCount on merged loser, invalidates queries, and handles undoMerge', async () => {
    const network = createStaticNetworkAdapter(true);
    const queryClient = createAppQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const onDedupMerged = vi.fn();

    enqueueMutation(ctx.db, {
      mutationId: 'm-cardio-dup',
      kind: 'upsert_cardio_session',
      entityClientId: 'c-cardio-1',
      payload: {
        clientId: 'c-cardio-1',
        title: '晨跑',
        sportSubtype: 'run',
        source: 'gpx_file',
        externalId: 'a'.repeat(64),
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T08:50:00.000Z',
        durationMin: 50,
      },
      clientUpdatedAt: '2026-12-31T08:50:00.000Z',
      nowMs: 10_000,
    });

    enqueueMutation(ctx.db, {
      mutationId: 'm-rejected',
      kind: 'delete_session',
      entityClientId: 'c-missing',
      payload: { clientId: 'c-missing' },
      clientUpdatedAt: '2026-12-31T08:51:00.000Z',
      nowMs: 10_001,
    });

    enqueueMutation(ctx.db, {
      mutationId: 'm-conflict',
      kind: 'delete_session',
      entityClientId: 'c-conflict',
      payload: { clientId: 'c-conflict' },
      clientUpdatedAt: '2026-12-31T08:52:00.000Z',
      nowMs: 10_002,
    });

    const mockApi = {
      syncMutations: vi.fn(async () => ({
        results: [
          {
            mutationId: 'm-cardio-dup',
            status: 'accepted' as const,
            clientId: 'c-cardio-1',
            serverId: '00000000-0000-4000-8000-000000000201',
            serverRecord: makeCardioDetail(
              'c-cardio-1',
              '00000000-0000-4000-8000-000000000201',
              '00000000-0000-4000-8000-000000000200'
            ),
          },
          {
            mutationId: 'm-rejected',
            status: 'rejected' as const,
            clientId: 'c-missing',
            errorCode: 'NOT_FOUND',
            errorMessage: 'Session not found',
          },
          {
            mutationId: 'm-conflict',
            status: 'conflict' as const,
            clientId: 'c-conflict',
            serverId: '00000000-0000-4000-8000-000000000202',
            serverRecord: makeCardioDetail('c-conflict', '00000000-0000-4000-8000-000000000202'),
          },
        ],
        dailyLoadDelta: [],
        newPRs: [],
      })),
      undoSessionMerge: vi.fn(async () => ({
        restoredWinnerSessionId: '00000000-0000-4000-8000-000000000200',
        restoredLoserSessionId: '00000000-0000-4000-8000-000000000201',
        dailyLoadDelta: [],
      })),
    } as unknown as ApiClient;

    const engine = createSyncEngine({
      db: ctx.db,
      apiClient: mockApi,
      networkAdapter: network,
      queryClient,
      nowFn: () => 20_000,
      callbacks: { onDedupMerged },
    });

    const report = await engine.flush('manual');
    expect(report.skippedOffline).toBe(false);
    expect(report.syncedCount).toBe(1);
    expect(report.deadLetterCount).toBe(1);
    expect(report.conflictCount).toBe(1);
    expect(onDedupMerged).toHaveBeenCalledWith({
      sessionId: '00000000-0000-4000-8000-000000000201',
      mergedIntoSessionId: '00000000-0000-4000-8000-000000000200',
      message: DEDUP_MERGE_TOAST_MESSAGE,
    });
    // Merged loser MUST NOT increment pendingNewCardioCount.
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.pendingNewCardioCount)).toBeNull();
    expect(getServerSessionSnapshot(ctx.db, 'c-conflict')?.title).toBe('10km 节奏跑');
    expect(invalidateSpy).toHaveBeenCalled();

    const undoRes = await engine.undoMerge('00000000-0000-4000-8000-000000000201');
    expect(undoRes.restoredLoserSessionId).toBe('00000000-0000-4000-8000-000000000201');
  });

  it('classifies 408, 401, 403, and 5xx as retry_wait (not dead_letter), and skips flush on non-dead-letter retryDeadLetter', async () => {
    const network = createStaticNetworkAdapter(true);

    for (const status of [408, 401, 403, 503] as const) {
      initializeDatabase(ctx.db, 10_000);
      ctx.db.runSync(`DELETE FROM outbox_mutations`);
      enqueueMutation(ctx.db, {
        mutationId: `m-${status}`,
        kind: 'delete_session',
        entityClientId: 'c1',
        payload: { clientId: 'c1' },
        clientUpdatedAt: '2026-12-31T08:50:00.000Z',
        nowMs: 5_000,
      });

      const syncMutations = vi.fn(async () => {
        throw new ApiClientError({
          status,
          code: `HTTP_${status}`,
          message: `err ${status}`,
          requestId: `req-${status}`,
        });
      });
      const engine = createSyncEngine({
        db: ctx.db,
        apiClient: { syncMutations } as unknown as ApiClient,
        networkAdapter: network,
        nowFn: () => 10_000,
      });

      const rep = await engine.flush('manual');
      expect(rep.retryWaitCount, `status=${status}`).toBe(1);
      expect(rep.deadLetterCount, `status=${status}`).toBe(0);
      expect(listOutboxRows(ctx.db)[0]?.status).toBe('retry_wait');

      // Calling retryDeadLetter on a retry_wait row MUST NOT trigger flush.
      const beforeCalls = syncMutations.mock.calls.length;
      await engine.retryDeadLetter(`m-${status}`);
      expect(syncMutations.mock.calls.length).toBe(beforeCalls);
    }

    // Real dead_letter row DOES transition and flush.
    markMutationDeadLetter(ctx.db, 'm-503', 'bad');
    const syncOk = vi.fn(async () => ({
      results: [{ mutationId: 'm-503', status: 'accepted' as const }],
      dailyLoadDelta: [],
      newPRs: [],
    }));
    const engine2 = createSyncEngine({
      db: ctx.db,
      apiClient: { syncMutations: syncOk } as unknown as ApiClient,
      networkAdapter: network,
      nowFn: () => 15_000,
    });
    const retryRep = await engine2.retryDeadLetter('m-503');
    expect(retryRep.syncedCount).toBe(1);
    expect(syncOk).toHaveBeenCalledTimes(1);
  });

  it('aborts all DB writes and callbacks when resetSessionState() bumps sessionEpoch mid-flush, and clears trailingFlushRequested on error', async () => {
    const network = createStaticNetworkAdapter(true);
    const onSyncedAt = vi.fn();
    const onDedupMerged = vi.fn();
    const queryClient = createAppQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');

    enqueueMutation(ctx.db, {
      mutationId: 'm-inflight',
      kind: 'upsert_cardio_session',
      entityClientId: 'c-priv',
      payload: {
        clientId: 'c-priv',
        title: 'Private Run',
        sportSubtype: 'run',
        source: 'manual',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T08:30:00.000Z',
        durationMin: 30,
      },
      clientUpdatedAt: '2026-12-31T08:30:00.000Z',
      nowMs: 10_000,
    });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const engine = createSyncEngine({
      db: ctx.db,
      apiClient: {
        syncMutations: vi.fn(async () => {
          await gate;
          return {
            results: [
              {
                mutationId: 'm-inflight',
                status: 'accepted' as const,
                clientId: 'c-priv',
                serverId: '00000000-0000-4000-8000-000000000300',
                serverRecord: makeCardioDetail('c-priv', '00000000-0000-4000-8000-000000000300'),
              },
            ],
            dailyLoadDelta: [],
            newPRs: [],
          };
        }),
      } as unknown as ApiClient,
      networkAdapter: network,
      queryClient,
      nowFn: () => 20_000,
      callbacks: { onSyncedAt, onDedupMerged },
    });

    const p = engine.flush('manual');
    await new Promise((r) => setTimeout(r, 10));
    engine.resetSessionState();
    // Do NOT delete outbox_mutations here so sessionEpoch itself must block stale post-logout writes.
    ctx.db.runSync(`DELETE FROM sync_kv WHERE key != 'schema_version'`);
    release();
    await p;

    expect(listOutboxRows(ctx.db)[0]?.status).toBe('flushing');
    expect(getServerSessionSnapshot(ctx.db, 'c-priv')).toBeNull();
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.lastSyncCompletedAt)).toBeNull();
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.pendingNewCardioCount)).toBeNull();
    expect(onSyncedAt).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();

    // Verify trailingFlushRequested resets after unexpected throw in executeFlushLoop.
    let shouldThrow = true;
    const flakyNetwork = {
      isOnline: async () => {
        if (shouldThrow) {
          shouldThrow = false;
          throw new Error('transient network bridge error');
        }
        return true;
      },
      subscribe: () => () => {},
    };
    const isOnlineSpy = vi.spyOn(flakyNetwork, 'isOnline');
    const engine2 = createSyncEngine({
      db: ctx.db,
      apiClient: { syncMutations: vi.fn() } as unknown as ApiClient,
      networkAdapter: flakyNetwork,
    });

    const concurrent = Promise.allSettled([engine2.flush('manual'), engine2.flush('online')]);
    await concurrent;
    isOnlineSpy.mockClear();

    await engine2.flush('manual');
    // Must execute loop exactly ONCE (not poisoned with trailingFlushRequested=true).
    expect(isOnlineSpy).toHaveBeenCalledTimes(1);
  });

  it('parks mutations in retry_wait on HTTP 200 INVALID_JSON / INVALID_RESPONSE and deduplicates concurrent undoMerge', async () => {
    const network = createStaticNetworkAdapter(true);
    let now = 50_000;

    enqueueMutation(ctx.db, {
      mutationId: 'm-captive',
      kind: 'upsert_cardio_session',
      entityClientId: 'c-captive',
      payload: {
        clientId: 'c-captive',
        title: 'Captive Portal Test',
        sportSubtype: 'run',
        source: 'manual',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T08:30:00.000Z',
        durationMin: 30,
      },
      clientUpdatedAt: '2026-12-31T08:30:00.000Z',
      nowMs: now,
    });

    const engineJson = createSyncEngine({
      db: ctx.db,
      apiClient: {
        syncMutations: vi.fn(async () => {
          throw new ApiClientError({
            status: 200,
            code: 'INVALID_JSON',
            message: 'captive portal html',
            requestId: 'cp-1',
          });
        }),
      } as unknown as ApiClient,
      networkAdapter: network,
      nowFn: () => now,
    });

    const rep1 = await engineJson.flush('manual');
    expect(rep1.retryWaitCount).toBe(1);
    expect(rep1.deadLetterCount).toBe(0);
    expect(getOutboxSummary(ctx.db).retryWaitCount).toBe(1);

    now += 2_000;
    const engineEmpty = createSyncEngine({
      db: ctx.db,
      apiClient: {
        syncMutations: vi.fn(async () => {
          throw new ApiClientError({
            status: 200,
            code: 'INVALID_RESPONSE',
            message: 'empty 200',
            requestId: 'cp-2',
          });
        }),
      } as unknown as ApiClient,
      networkAdapter: network,
      nowFn: () => now,
    });

    const rep2 = await engineEmpty.flush('manual');
    expect(rep2.retryWaitCount).toBe(1);
    expect(rep2.deadLetterCount).toBe(0);
    expect(getOutboxSummary(ctx.db).deadLetterCount).toBe(0);

    // Concurrent undoMerge for same sessionId shares one network request.
    const undoApi = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      return {
        restoredWinnerSessionId: '00000000-0000-4000-8000-000000000402',
        restoredLoserSessionId: '00000000-0000-4000-8000-000000000401',
        dailyLoadDelta: [],
      };
    });
    const undoEngine = createSyncEngine({
      db: ctx.db,
      apiClient: { undoSessionMerge: undoApi } as unknown as ApiClient,
      networkAdapter: network,
    });
    const [u1, u2] = await Promise.all([
      undoEngine.undoMerge('00000000-0000-4000-8000-000000000401'),
      undoEngine.undoMerge('00000000-0000-4000-8000-000000000401'),
    ]);
    expect(undoApi).toHaveBeenCalledTimes(1);
    expect(u1.restoredLoserSessionId).toBe(u2.restoredLoserSessionId);
  });

  it('C5-LOW-1: does not throw RangeError on extreme finite or NaN nowFn() and writes valid lastSyncCompletedAt ISO', async () => {
    const network = createStaticNetworkAdapter(true);
    for (const [idx, badNow] of [1e20, -1e20, 8.64e15 + 1, Number.NaN].entries()) {
      ctx.db.runSync(`DELETE FROM outbox_mutations`);
      ctx.db.runSync(`DELETE FROM sync_kv WHERE key = ?`, [SYNC_KV_KEYS.lastSyncCompletedAt]);
      const mutationId = `m-ext-sync-${idx}`;
      enqueueMutation(ctx.db, {
        mutationId,
        kind: 'delete_session',
        entityClientId: `c-ext-sync-${idx}`,
        payload: { clientId: `c-ext-sync-${idx}` },
        clientUpdatedAt: '2026-12-31T08:30:00.000Z',
        nowMs: 1_000,
      });

      let nowCallCount = 0;
      const onSyncedAt = vi.fn();
      const engine = createSyncEngine({
        db: ctx.db,
        apiClient: {
          syncMutations: vi.fn(async () => ({
            results: [{ mutationId, status: 'accepted' as const }],
            dailyLoadDelta: [],
            newPRs: [],
          })),
        } as unknown as ApiClient,
        networkAdapter: network,
        nowFn: () => {
          nowCallCount += 1;
          return nowCallCount === 1 ? 2_000 : badNow;
        },
        callbacks: { onSyncedAt },
      });

      const report = await engine.flush('manual');
      expect(report.syncedCount).toBe(1);
      expect(nowCallCount).toBeGreaterThanOrEqual(3);
      const storedIso = getSyncKv(ctx.db, SYNC_KV_KEYS.lastSyncCompletedAt);
      expect(storedIso).not.toBeNull();
      expect(Number.isFinite(Date.parse(storedIso ?? ''))).toBe(true);
      expect(onSyncedAt).toHaveBeenCalledWith(storedIso);
    }
  });
});
