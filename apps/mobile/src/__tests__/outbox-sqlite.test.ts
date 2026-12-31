import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionDetail } from '@forgestride/shared-types';
import {
  OUTBOX_BACKOFF_MS,
  applyMutationBatchResult,
  assertOutboxTransition,
  claimNextBatch,
  computeOutboxBackoffMs,
  dismissDeadLetterMutation,
  enqueueMutation,
  getOutboxSummary,
  listDeadLetterMutations,
  listOutboxRows,
  markMutationDeadLetter,
  parseMutationRow,
  recoverStuckFlushingMutations,
  retryDeadLetterMutation,
} from '@/db/outbox';
import {
  getCachedExercisesEtag,
  getDraft,
  getServerSessionSnapshot,
  getSyncKv,
  replaceCachedExercises,
  sanitizeAndTruncateSqliteText,
  saveDraft,
  setSyncKv,
} from '@/db/repositories';
import { initializeDatabase } from '@/db/sqlite-adapter';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

const makeStrengthPayload = (clientId: string) => ({
  clientId,
  title: '力量课',
  startedAt: '2026-12-31T08:00:00.000Z',
  endedAt: '2026-12-31T09:00:00.000Z',
  durationMin: 60,
  sets: [
    {
      clientId: `${clientId}-s1`,
      exerciseId: 'barbell_back_squat',
      setIndex: 1,
      setType: 'working' as const,
      weightInputKg: 100,
      reps: 5,
      isCompleted: true,
    },
  ],
});

const makeServerSessionDetail = (clientId: string): SessionDetail => ({
  id: '00000000-0000-4000-8000-000000000099',
  clientId,
  sessionType: 'strength',
  sportSubtype: null,
  title: '服务端权威版本',
  source: 'manual',
  externalId: null,
  startedAt: '2026-12-31T08:00:00.000Z',
  endedAt: '2026-12-31T09:00:00.000Z',
  durationSec: 3600,
  sessionRpe: 8,
  loadAu: 112.5,
  loadConfidence: 'high',
  templateId: null,
  isOfflineCreated: true,
  healthkitExportedAt: null,
  mergedIntoSessionId: null,
  bodyweightSnapshotKg: 75,
  muscleFatigue: { quads: 40 },
  notes: null,
  clientUpdatedAt: '2026-12-31T09:05:00.000Z',
  strengthSets: [],
  cardioMetrics: null,
  createdAt: '2026-12-31T09:00:00.000Z',
  updatedAt: '2026-12-31T09:05:00.000Z',
});

describe('SQLite DDL & Outbox 8-state queue (real node:sqlite)', () => {
  let ctx: ReturnType<typeof createNodeSqliteTestDb>;

  beforeEach(() => {
    ctx = createNodeSqliteTestDb();
    initializeDatabase(ctx.db, 1_000_000);
  });

  afterEach(() => {
    ctx.close();
  });

  it('creates all 4 required tables with AUTOINCREMENT seq and enforces CHECK constraints', () => {
    const tables = ctx.db
      .getAllSync<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC`
      )
      .map((r) => r.name);
    expect(tables).toEqual([
      'cached_exercises',
      'draft_sessions',
      'outbox_mutations',
      'sync_kv',
    ]);

    // Invalid kind rejected.
    expect(() =>
      ctx.db.runSync(
        `INSERT INTO outbox_mutations (mutation_id, kind, entity_client_id, payload_json, client_updated_at, status, attempt_count, next_retry_at, created_at)
         VALUES ('bad1', 'corrupt_kind', 'c1', '{}', '2026-12-31T09:00:00.000Z', 'pending', 0, 0, '2026-12-31T09:00:00.000Z')`
      )
    ).toThrow();

    // Invalid status rejected.
    expect(() =>
      ctx.db.runSync(
        `INSERT INTO outbox_mutations (mutation_id, kind, entity_client_id, payload_json, client_updated_at, status, attempt_count, next_retry_at, created_at)
         VALUES ('bad2', 'delete_session', 'c1', '{}', '2026-12-31T09:00:00.000Z', 'bogus_status', 0, 0, '2026-12-31T09:00:00.000Z')`
      )
    ).toThrow();

    // Negative attempt_count rejected.
    expect(() =>
      ctx.db.runSync(
        `INSERT INTO outbox_mutations (mutation_id, kind, entity_client_id, payload_json, client_updated_at, status, attempt_count, next_retry_at, created_at)
         VALUES ('bad3', 'delete_session', 'c1', '{}', '2026-12-31T09:00:00.000Z', 'pending', -1, 0, '2026-12-31T09:00:00.000Z')`
      )
    ).toThrow();
  });

  it('enforces exact capped exponential backoff schedule 2s->4s->8s->16s->32s->60s including non-finite inputs', () => {
    expect(OUTBOX_BACKOFF_MS).toEqual([2000, 4000, 8000, 16000, 32000, 60000]);
    expect(computeOutboxBackoffMs(1)).toBe(2_000);
    expect(computeOutboxBackoffMs(2)).toBe(4_000);
    expect(computeOutboxBackoffMs(3)).toBe(8_000);
    expect(computeOutboxBackoffMs(4)).toBe(16_000);
    expect(computeOutboxBackoffMs(5)).toBe(32_000);
    expect(computeOutboxBackoffMs(6)).toBe(60_000);
    expect(computeOutboxBackoffMs(7)).toBe(60_000);
    expect(computeOutboxBackoffMs(20)).toBe(60_000);
    expect(computeOutboxBackoffMs(0)).toBe(2_000);
    expect(computeOutboxBackoffMs(-5)).toBe(2_000);
    expect(computeOutboxBackoffMs(Number.NaN)).toBe(2_000);
    expect(computeOutboxBackoffMs(Number.POSITIVE_INFINITY)).toBe(2_000);
    expect(computeOutboxBackoffMs(Number.NEGATIVE_INFINITY)).toBe(2_000);
  });

  it('recovers rows stuck in flushing back to pending on initializeDatabase', () => {
    enqueueMutation(ctx.db, {
      mutationId: 'm-stuck',
      kind: 'upsert_strength_session',
      entityClientId: 's-stuck',
      payload: makeStrengthPayload('s-stuck'),
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 1_000,
    });
    const claimed = claimNextBatch(ctx.db, 1_000, 10);
    expect(claimed[0]?.status).toBe('flushing');

    const recovered = initializeDatabase(ctx.db, 2_000);
    expect(recovered.recoveredFlushingCount).toBe(1);

    const rows = listOutboxRows(ctx.db);
    expect(rows[0]?.status).toBe('pending');
    expect(rows[0]?.nextRetryAt).toBe(2_000);

    claimNextBatch(ctx.db, 2_000, 10);
    expect(recoverStuckFlushingMutations(ctx.db, 3_000)).toBe(1);
  });

  it('atomically commits draft deletion with enqueue and rolls back on duplicate mutation_id', () => {
    saveDraft(ctx.db, {
      clientId: 's-atomic',
      sessionType: 'strength',
      title: '草稿',
      payload: { hello: true },
      updatedAt: '2026-12-31T09:00:00.000Z',
    });

    enqueueMutation(ctx.db, {
      mutationId: 'm-dup',
      kind: 'upsert_strength_session',
      entityClientId: 's-atomic',
      payload: makeStrengthPayload('s-atomic'),
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      draftToDeleteClientId: 's-atomic',
      nowMs: 1_000,
    });
    expect(getDraft(ctx.db, 's-atomic')).toBeNull();

    saveDraft(ctx.db, {
      clientId: 's-rollback',
      sessionType: 'strength',
      title: '应保留',
      payload: { keep: true },
      updatedAt: '2026-12-31T09:00:00.000Z',
    });

    expect(() =>
      enqueueMutation(ctx.db, {
        mutationId: 'm-dup',
        kind: 'upsert_strength_session',
        entityClientId: 's-rollback',
        payload: makeStrengthPayload('s-rollback'),
        clientUpdatedAt: '2026-12-31T09:01:00.000Z',
        draftToDeleteClientId: 's-rollback',
        nowMs: 2_000,
      })
    ).toThrow();
    expect(getDraft(ctx.db, 's-rollback')).not.toBeNull();
  });

  it('preserves strict FIFO ordering via seq AUTOINCREMENT and isolates dead_letter non-blockingly', () => {
    enqueueMutation(ctx.db, {
      mutationId: 'm1',
      kind: 'upsert_strength_session',
      entityClientId: 'c1',
      payload: makeStrengthPayload('c1'),
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 1_000,
    });
    enqueueMutation(ctx.db, {
      mutationId: 'm2',
      kind: 'upsert_strength_session',
      entityClientId: 'c2',
      payload: makeStrengthPayload('c2'),
      clientUpdatedAt: '2026-12-31T09:00:01.000Z',
      nowMs: 1_001,
    });
    enqueueMutation(ctx.db, {
      mutationId: 'm3',
      kind: 'upsert_strength_session',
      entityClientId: 'c3',
      payload: makeStrengthPayload('c3'),
      clientUpdatedAt: '2026-12-31T09:00:02.000Z',
      nowMs: 1_002,
    });

    const claimed = claimNextBatch(ctx.db, 2_000, 10);
    expect(claimed.map((r) => r.mutationId)).toEqual(['m1', 'm2', 'm3']);

    const stats = applyMutationBatchResult(
      ctx.db,
      claimed,
      [
        {
          mutationId: 'm1',
          outcome: 'rejected',
          errorCode: 'VALIDATION_ERROR',
          errorMessage: 'bad field',
        },
        {
          mutationId: 'm2',
          outcome: 'conflict',
          serverResult: {
            mutationId: 'm2',
            status: 'conflict',
            clientId: 'c2',
            serverId: '00000000-0000-4000-8000-000000000099',
            serverRecord: makeServerSessionDetail('c2'),
          },
        },
        {
          mutationId: 'm3',
          outcome: 'accepted',
          serverResult: {
            mutationId: 'm3',
            status: 'accepted',
            clientId: 'c3',
            serverId: '00000000-0000-4000-8000-000000000103',
          },
        },
      ],
      2_500
    );

    expect(stats.deadLetterIds).toEqual(['m1']);
    expect(stats.conflictIds).toEqual(['m2']);
    expect(stats.syncedIds).toEqual(['m3']);
    expect(getServerSessionSnapshot(ctx.db, 'c2')?.title).toBe('服务端权威版本');

    const summary = getOutboxSummary(ctx.db);
    expect(summary.deadLetterCount).toBe(1);
    expect(summary.conflictResolvedCount).toBe(1);
    expect(summary.syncedCount).toBe(2);

    // Illegal synced -> dead_letter must throw.
    expect(() => markMutationDeadLetter(ctx.db, 'm3', 'illegal')).toThrow();

    expect(retryDeadLetterMutation(ctx.db, 'm1', 5_000)).toBe(true);
    expect(retryDeadLetterMutation(ctx.db, 'm1', 5_000)).toBe(false);
    expect(getOutboxSummary(ctx.db).pendingCount).toBe(1);
    markMutationDeadLetter(ctx.db, 'm1', 'still invalid');
    expect(dismissDeadLetterMutation(ctx.db, 'm1')).toBe(true);
    expect(getOutboxSummary(ctx.db).deadLetterCount).toBe(0);
  });

  it('enforces same-entity FIFO when earlier row is retry_wait or flushing, while dead_letter remains non-blocking', () => {
    enqueueMutation(ctx.db, {
      mutationId: 'm1-u',
      kind: 'upsert_strength_session',
      entityClientId: 'se',
      payload: makeStrengthPayload('se'),
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 10_000,
    });
    const first = claimNextBatch(ctx.db, 10_000, 10);
    expect(first.map((r) => r.mutationId)).toEqual(['m1-u']);

    enqueueMutation(ctx.db, {
      mutationId: 'm2-d',
      kind: 'delete_session',
      entityClientId: 'se',
      payload: { clientId: 'se' },
      clientUpdatedAt: '2026-12-31T09:00:05.000Z',
      nowMs: 10_050,
    });
    // m1-u is flushing -> m2-d MUST NOT be claimed yet.
    expect(claimNextBatch(ctx.db, 10_050, 10)).toHaveLength(0);

    // Move m1-u to retry_wait until 12_000 -> m2-d MUST still wait.
    applyMutationBatchResult(
      ctx.db,
      first,
      [{ mutationId: 'm1-u', outcome: 'retry', errorMessage: 'HTTP 503' }],
      10_000
    );
    expect(claimNextBatch(ctx.db, 10_100, 10)).toHaveLength(0);

    // Mark m1-u dead_letter -> now non-blocking, m2-d IS claimed!
    markMutationDeadLetter(ctx.db, 'm1-u', 'bad');
    expect(claimNextBatch(ctx.db, 10_100, 10).map((r) => r.mutationId)).toEqual(['m2-d']);
  });

  it('guards batch result UPDATEs with status=flushing and preserves newer drafts', () => {
    const enq = enqueueMutation(ctx.db, {
      mutationId: 'm-draft-v1',
      kind: 'upsert_strength_session',
      entityClientId: 'c-same',
      payload: makeStrengthPayload('c-same'),
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 10_000,
    });

    // Pending (not flushing) row MUST NOT transition via applyMutationBatchResult.
    const ignored = applyMutationBatchResult(
      ctx.db,
      [enq],
      [
        {
          mutationId: 'm-draft-v1',
          outcome: 'accepted',
          serverResult: { mutationId: 'm-draft-v1', status: 'accepted' },
        },
      ],
      10_100
    );
    expect(ignored.syncedIds).toHaveLength(0);
    expect(listOutboxRows(ctx.db)[0]?.status).toBe('pending');

    // Claim v1, save newer draft v2, apply v1 accepted -> draft v2 MUST survive!
    const claimed = claimNextBatch(ctx.db, 10_000, 10);
    saveDraft(ctx.db, {
      clientId: 'c-same',
      sessionType: 'strength',
      title: 'v2-NEW',
      payload: { version: 2 },
      updatedAt: '2026-12-31T09:01:00.000Z',
    });
    const accepted = applyMutationBatchResult(
      ctx.db,
      claimed,
      [
        {
          mutationId: 'm-draft-v1',
          outcome: 'accepted',
          serverResult: { mutationId: 'm-draft-v1', status: 'accepted' },
        },
      ],
      10_200
    );
    expect(accepted.syncedIds).toEqual(['m-draft-v1']);
    expect(getDraft(ctx.db, 'c-same')?.title).toBe('v2-NEW');

    // Equal-ms UTC and same-instant skewed-TZ drafts MUST also be preserved.
    for (const [idx, draftUpdatedAt] of [
      ['utc', '2026-12-31T10:00:00.000Z'],
      ['tz', '2026-12-31T18:00:00.000+08:00'],
    ] as const) {
      const entityId = `c-eq-${idx}`;
      const mutId = `m-eq-${idx}`;
      enqueueMutation(ctx.db, {
        mutationId: mutId,
        kind: 'upsert_strength_session',
        entityClientId: entityId,
        payload: makeStrengthPayload(entityId),
        clientUpdatedAt: '2026-12-31T10:00:00.000Z',
        nowMs: 20_000,
      });
      const eqClaimed = claimNextBatch(ctx.db, 20_000, 10);
      saveDraft(ctx.db, {
        clientId: entityId,
        sessionType: 'strength',
        title: `v2-eq-${idx}`,
        payload: { version: 2 },
        updatedAt: draftUpdatedAt,
      });
      applyMutationBatchResult(
        ctx.db,
        eqClaimed,
        [
          {
            mutationId: mutId,
            outcome: 'accepted',
            serverResult: { mutationId: mutId, status: 'accepted' },
          },
        ],
        20_100
      );
      expect(getDraft(ctx.db, entityId)?.title).toBe(`v2-eq-${idx}`);
    }
  });

  it('quarantines malformed/non-object JSON, sanitizes NUL bytes, truncates surrogate-safely, and clears stale ETags', () => {
    // Non-object JSON and unknown kind rejected by parseMutationRow.
    expect(
      parseMutationRow({
        seq: 1,
        mutationId: 'm-null',
        kind: 'delete_session',
        entityClientId: 'c1',
        payloadJson: 'null',
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        status: 'flushing',
        attemptCount: 0,
        nextRetryAt: 0,
        lastError: null,
        createdAt: '2026-12-31T09:00:00.000Z',
      })
    ).toBeNull();
    expect(
      parseMutationRow({
        seq: 2,
        mutationId: 'm-arr',
        kind: 'delete_session',
        entityClientId: 'c1',
        payloadJson: '[1,2]',
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        status: 'flushing',
        attemptCount: 0,
        nextRetryAt: 0,
        lastError: null,
        createdAt: '2026-12-31T09:00:00.000Z',
      })
    ).toBeNull();
    expect(
      parseMutationRow({
        seq: 3,
        mutationId: 'm-unk',
        kind: 'corrupt_kind',
        entityClientId: 'c1',
        payloadJson: '{}',
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        status: 'flushing',
        attemptCount: 0,
        nextRetryAt: 0,
        lastError: null,
        createdAt: '2026-12-31T09:00:00.000Z',
      })
    ).toBeNull();

    // NUL byte sanitization & surrogate-safe truncation.
    setSyncKv(ctx.db, 'nul_test', 'abc\u0000def');
    expect(getSyncKv(ctx.db, 'nul_test')).toBe('abcdef');

    const withEmoji = `${'a'.repeat(499)}🔥tail`;
    const truncated = sanitizeAndTruncateSqliteText(withEmoji, 500);
    expect(truncated.length).toBe(499);
    expect(truncated.endsWith('a')).toBe(true);

    // ETag cleared when replaceCachedExercises called with null.
    replaceCachedExercises(ctx.db, [], 'W/"old"');
    expect(getCachedExercisesEtag(ctx.db)).toBe('W/"old"');
    replaceCachedExercises(ctx.db, [], null);
    expect(getCachedExercisesEtag(ctx.db)).toBeNull();
  });

  it('rejects illegal state transitions explicitly', () => {
    expect(() => assertOutboxTransition('synced', 'flushing')).toThrow();
    expect(() => assertOutboxTransition('idle', 'dead_letter')).toThrow();
  });

  it('preserves valid drafts on corrupt client_updated_at, guards claimNextBatch(NaN), and treats enqueued as pending', () => {
    // 1. Corrupt client_updated_at MUST preserve valid draft on both accepted and conflict outcomes.
    for (const [outcome, badTs] of [
      ['accepted', 'not-a-date'],
      ['conflict', 'invalid-date'],
    ] as const) {
      const entityId = `c-corrupt-${outcome}`;
      const mutId = `m-corrupt-${outcome}`;
      enqueueMutation(ctx.db, {
        mutationId: mutId,
        kind: 'upsert_strength_session',
        entityClientId: entityId,
        payload: makeStrengthPayload(entityId),
        clientUpdatedAt: badTs,
        nowMs: 30_000,
      });
      const batch = claimNextBatch(ctx.db, 30_000, 10);
      saveDraft(ctx.db, {
        clientId: entityId,
        sessionType: 'strength',
        title: `keep-${outcome}`,
        payload: { v: 1 },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      applyMutationBatchResult(
        ctx.db,
        batch,
        [
          {
            mutationId: mutId,
            outcome,
            serverResult: { mutationId: mutId, status: outcome },
          },
        ],
        30_100
      );
      expect(getDraft(ctx.db, entityId)?.title).toBe(`keep-${outcome}`);
    }

    // 2. Non-finite nowMs returns [] cleanly; non-finite limit falls back to 20.
    enqueueMutation(ctx.db, {
      mutationId: 'm-nan-claim',
      kind: 'upsert_strength_session',
      entityClientId: 'c-nan-claim',
      payload: makeStrengthPayload('c-nan-claim'),
      clientUpdatedAt: '2026-12-31T08:00:00.000Z',
      nowMs: 40_000,
    });
    expect(claimNextBatch(ctx.db, Number.NaN, 10)).toEqual([]);
    const claimedWithNanLimit = claimNextBatch(ctx.db, 40_000, Number.NaN);
    expect(claimedWithNanLimit.map((r) => r.mutationId)).toEqual(['m-nan-claim']);

    // 3. Legacy schema status 'enqueued' aligns with pending, is claimed by claimNextBatch, holds FIFO order,
    //    and is migrated to 'pending' by initializeDatabase().
    ctx.db.runSync(
      `INSERT INTO outbox_mutations (
         mutation_id, kind, entity_client_id, payload_json, client_updated_at,
         status, attempt_count, next_retry_at, last_error, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'm-legacy-enqueued',
        'delete_session',
        'c-legacy',
        '{}',
        '2026-12-31T08:00:00.000Z',
        'enqueued',
        0,
        50_000,
        null,
        '2026-12-31T08:00:00.000Z',
      ]
    );
    enqueueMutation(ctx.db, {
      mutationId: 'm-legacy-later',
      kind: 'delete_session',
      entityClientId: 'c-legacy',
      payload: { clientId: 'c-legacy' },
      clientUpdatedAt: '2026-12-31T08:01:00.000Z',
      nowMs: 45_000,
    });
    const summary = getOutboxSummary(ctx.db);
    expect(summary.pendingCount).toBe(2);
    expect(summary.deadLetterCount).toBe(0);
    expect(listDeadLetterMutations(ctx.db)).toHaveLength(0);
    expect(listOutboxRows(ctx.db).find((r) => r.mutationId === 'm-legacy-enqueued')?.status).toBe(
      'pending'
    );
    // Earlier delayed 'enqueued' row MUST hold back newer mutation for same entity (FIFO).
    expect(claimNextBatch(ctx.db, 45_000, 10)).toEqual([]);
    // Once due, claimNextBatch directly claims the legacy 'enqueued' row ahead of the newer row.
    const claimedLegacy = claimNextBatch(ctx.db, 50_000, 10);
    expect(claimedLegacy.map((r) => r.mutationId)).toEqual(['m-legacy-enqueued', 'm-legacy-later']);

    // initializeDatabase() migrates legacy 'enqueued' rows directly to 'pending' in SQLite.
    ctx.db.runSync(
      `INSERT INTO outbox_mutations (
         mutation_id, kind, entity_client_id, payload_json, client_updated_at,
         status, attempt_count, next_retry_at, last_error, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        'm-legacy-init',
        'delete_session',
        'c-legacy-init',
        '{}',
        '2026-12-31T08:02:00.000Z',
        'enqueued',
        0,
        55_000,
        null,
        '2026-12-31T08:02:00.000Z',
      ]
    );
    initializeDatabase(ctx.db, 55_000);
    const rawMigrated = ctx.db.getFirstSync<{ status: string }>(
      `SELECT status FROM outbox_mutations WHERE mutation_id = ?`,
      ['m-legacy-init']
    );
    expect(rawMigrated?.status).toBe('pending');
    expect(claimNextBatch(ctx.db, 55_000, 10).map((r) => r.mutationId)).toEqual([
      'm-nan-claim',
      'm-legacy-enqueued',
      'm-legacy-later',
      'm-legacy-init',
    ]);

    // 4. claimNextBatch(now, NaN) seeded with 21 eligible rows returns exact fallback length 20.
    for (let i = 1; i <= 21; i += 1) {
      enqueueMutation(ctx.db, {
        mutationId: `m-limit-${i}`,
        kind: 'delete_session',
        entityClientId: `c-limit-${i}`,
        payload: { clientId: `c-limit-${i}` },
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        nowMs: 60_000,
      });
    }
    const fallbackBatch = claimNextBatch(ctx.db, 60_000, Number.NaN);
    expect(fallbackBatch).toHaveLength(20);

    // 5. Non-finite nowMs handled safely across recoverStuckFlushingMutations, retryDeadLetterMutation, enqueueMutation.
    expect(() => recoverStuckFlushingMutations(ctx.db, Number.NaN)).not.toThrow();
    const deadRow = enqueueMutation(ctx.db, {
      mutationId: 'm-nan-now-enq',
      kind: 'delete_session',
      entityClientId: 'c-nan-now-enq',
      payload: { clientId: 'c-nan-now-enq' },
      clientUpdatedAt: '2026-12-31T09:01:00.000Z',
      nowMs: Number.NaN,
    });
    expect(Number.isFinite(deadRow.nextRetryAt)).toBe(true);
    markMutationDeadLetter(ctx.db, 'm-nan-now-enq', 'boom');
    expect(retryDeadLetterMutation(ctx.db, 'm-nan-now-enq', Number.NaN)).toBe(true);
    const retriedRow = listOutboxRows(ctx.db).find((r) => r.mutationId === 'm-nan-now-enq');
    expect(retriedRow?.status).toBe('pending');
    expect(Number.isFinite(retriedRow?.nextRetryAt)).toBe(true);
  });

  it('C5-LOW-1: extreme finite nowMs (1e20, -1e20, 8.64e15 + 1) falls back to Date.now() and rows stay claimable', () => {
    const extremeValues = [1e20, -1e20, 8.64e15 + 1];

    for (const [idx, badNow] of extremeValues.entries()) {
      const before = Date.now();
      const suffix = `${idx}`;

      // 1. initializeDatabase recovers flushing row with bounded safeNow.
      const fId = `m-ext-init-${suffix}`;
      enqueueMutation(ctx.db, {
        mutationId: fId,
        kind: 'delete_session',
        entityClientId: `c-ext-init-${suffix}`,
        payload: { clientId: `c-ext-init-${suffix}` },
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        nowMs: 1_000,
      });
      ctx.db.runSync(`UPDATE outbox_mutations SET status = 'flushing' WHERE mutation_id = ?`, [fId]);
      initializeDatabase(ctx.db, badNow);
      const initRow = listOutboxRows(ctx.db).find((r) => r.mutationId === fId);
      expect(initRow?.nextRetryAt).toBeGreaterThanOrEqual(before - 1_000);
      expect(initRow?.nextRetryAt).toBeLessThanOrEqual(Date.now() + 1_000);

      // 2. recoverStuckFlushingMutations
      const rId = `m-ext-rec-${suffix}`;
      enqueueMutation(ctx.db, {
        mutationId: rId,
        kind: 'delete_session',
        entityClientId: `c-ext-rec-${suffix}`,
        payload: { clientId: `c-ext-rec-${suffix}` },
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        nowMs: 1_000,
      });
      ctx.db.runSync(`UPDATE outbox_mutations SET status = 'flushing' WHERE mutation_id = ?`, [rId]);
      recoverStuckFlushingMutations(ctx.db, badNow);
      const recRow = listOutboxRows(ctx.db).find((r) => r.mutationId === rId);
      expect(recRow?.nextRetryAt).toBeGreaterThanOrEqual(before - 1_000);
      expect(recRow?.nextRetryAt).toBeLessThanOrEqual(Date.now() + 1_000);

      // 3. retryDeadLetterMutation
      const dId = `m-ext-dl-${suffix}`;
      enqueueMutation(ctx.db, {
        mutationId: dId,
        kind: 'delete_session',
        entityClientId: `c-ext-dl-${suffix}`,
        payload: { clientId: `c-ext-dl-${suffix}` },
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        nowMs: 1_000,
      });
      markMutationDeadLetter(ctx.db, dId, 'err');
      expect(retryDeadLetterMutation(ctx.db, dId, badNow)).toBe(true);
      const dlRow = listOutboxRows(ctx.db).find((r) => r.mutationId === dId);
      expect(dlRow?.nextRetryAt).toBeGreaterThanOrEqual(before - 1_000);
      expect(dlRow?.nextRetryAt).toBeLessThanOrEqual(Date.now() + 1_000);

      // 4. applyMutationBatchResult (retryable outcome) stays bounded & claimable.
      const aId = `m-ext-apply-${suffix}`;
      enqueueMutation(ctx.db, {
        mutationId: aId,
        kind: 'delete_session',
        entityClientId: `c-ext-apply-${suffix}`,
        payload: { clientId: `c-ext-apply-${suffix}` },
        clientUpdatedAt: '2026-12-31T09:00:00.000Z',
        nowMs: 1_000,
      });
      const claimed = claimNextBatch(ctx.db, Date.now() + 10_000, 100);
      const target = claimed.find((r) => r.mutationId === aId);
      expect(target).toBeDefined();
      applyMutationBatchResult(
        ctx.db,
        target ? [target] : [],
        [{ mutationId: aId, outcome: 'retry', errorMessage: '503' }],
        badNow
      );
      const retryRow = listOutboxRows(ctx.db).find((r) => r.mutationId === aId);
      expect(retryRow?.nextRetryAt).toBeGreaterThanOrEqual(before + 1_000);
      expect(retryRow?.nextRetryAt).toBeLessThanOrEqual(Date.now() + 10_000);
      const reclaim = claimNextBatch(ctx.db, Date.now() + 65_000, 100);
      expect(reclaim.map((r) => r.mutationId)).toContain(aId);
      // Cleanup flushing rows for next iteration.
      ctx.db.runSync(`DELETE FROM outbox_mutations`);
    }
  });

  it('C1-LOW-1: claimNextBatch refuses extreme nowMs without bypassing retry_wait backoff, and applyMutationBatchResult clamps nextRetryAt <= 8.64e15', () => {
    const futureRetryAt = Date.now() + 60_000;
    enqueueMutation(ctx.db, {
      mutationId: 'm-c1-due',
      kind: 'delete_session',
      entityClientId: 'c-c1-due',
      payload: { clientId: 'c-c1-due' },
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 1_000,
    });
    enqueueMutation(ctx.db, {
      mutationId: 'm-c1-backoff',
      kind: 'delete_session',
      entityClientId: 'c-c1-backoff',
      payload: { clientId: 'c-c1-backoff' },
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 1_000,
    });
    ctx.db.runSync(
      `UPDATE outbox_mutations SET status = 'retry_wait', attempt_count = 1, next_retry_at = ? WHERE mutation_id = 'm-c1-backoff'`,
      [futureRetryAt]
    );

    expect(claimNextBatch(ctx.db, 1e20, 10)).toEqual([]);
    expect(claimNextBatch(ctx.db, 8.64e15 + 1, 10)).toEqual([]);
    expect(claimNextBatch(ctx.db, 9007199254740991, 10)).toEqual([]);
    expect(claimNextBatch(ctx.db, -1e20, 10)).toEqual([]);
    const dueRow = listOutboxRows(ctx.db).find((r) => r.mutationId === 'm-c1-due');
    expect(dueRow?.status).toBe('pending');
    const backoffRow = listOutboxRows(ctx.db).find((r) => r.mutationId === 'm-c1-backoff');
    expect(backoffRow?.status).toBe('retry_wait');
    // Remove m-c1-due so the clamping check below claims only the two max-timestamp rows.
    ctx.db.runSync(`DELETE FROM outbox_mutations WHERE mutation_id = 'm-c1-due'`);

    // Both retryable outcome and missing-result branch clamp nextRetryAt to 8.64e15 (no toISOString RangeError).
    enqueueMutation(ctx.db, {
      mutationId: 'm-c1-max-retry',
      kind: 'delete_session',
      entityClientId: 'c-c1-max-retry',
      payload: { clientId: 'c-c1-max-retry' },
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 1_000,
    });
    enqueueMutation(ctx.db, {
      mutationId: 'm-c1-max-miss',
      kind: 'delete_session',
      entityClientId: 'c-c1-max-miss',
      payload: { clientId: 'c-c1-max-miss' },
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 1_000,
    });
    const claimed = claimNextBatch(ctx.db, 2_000, 10);
    expect(claimed.map((r) => r.mutationId)).toEqual(['m-c1-max-retry', 'm-c1-max-miss']);

    applyMutationBatchResult(
      ctx.db,
      claimed,
      [{ mutationId: 'm-c1-max-retry', outcome: 'retry', errorMessage: '503' }],
      8.64e15
    );
    for (const id of ['m-c1-max-retry', 'm-c1-max-miss']) {
      const row = listOutboxRows(ctx.db).find((r) => r.mutationId === id);
      expect(row?.status).toBe('retry_wait');
      expect(row?.nextRetryAt).toBe(8.64e15);
      expect(() => new Date(row!.nextRetryAt).toISOString()).not.toThrow();
    }
  });

  it('ignores mismatched serverRecord.clientId on conflict without deleting drafts or overwriting snapshots', () => {
    saveDraft(ctx.db, {
      clientId: 'client-a',
      sessionType: 'strength',
      title: 'A 本地草稿',
      payload: { keep: 'a' },
      updatedAt: '2026-12-31T08:00:00.000Z',
    });
    saveDraft(ctx.db, {
      clientId: 'client-b',
      sessionType: 'strength',
      title: 'B 本地草稿',
      payload: { keep: 'b' },
      updatedAt: '2026-12-31T08:00:00.000Z',
    });

    enqueueMutation(ctx.db, {
      mutationId: 'm-mismatch',
      kind: 'upsert_strength_session',
      entityClientId: 'client-b',
      payload: makeStrengthPayload('client-b'),
      clientUpdatedAt: '2026-12-31T09:00:00.000Z',
      nowMs: 10_000,
    });
    const claimedMismatch = claimNextBatch(ctx.db, 10_000, 10);

    const mismatchedRecord: SessionDetail = {
      ...makeServerSessionDetail('client-a'),
      id: '00000000-0000-4000-8000-0000000000aa',
      title: 'A 服务端错误串台记录',
    };
    const mismatchStats = applyMutationBatchResult(
      ctx.db,
      claimedMismatch,
      [
        {
          mutationId: 'm-mismatch',
          outcome: 'conflict',
          serverResult: {
            mutationId: 'm-mismatch',
            status: 'conflict',
            clientId: 'client-b',
            serverId: '00000000-0000-4000-8000-0000000000bb',
            errorCode: 'DUPLICATE_EXTERNAL_ID',
            serverRecord: mismatchedRecord,
          },
        },
      ],
      10_500
    );
    expect(mismatchStats.conflictIds).toEqual(['m-mismatch']);
    // Neither client-a nor client-b drafts may be deleted, and neither snapshot written/overwritten.
    expect(getDraft(ctx.db, 'client-a')?.title).toBe('A 本地草稿');
    expect(getDraft(ctx.db, 'client-b')?.title).toBe('B 本地草稿');
    expect(getServerSessionSnapshot(ctx.db, 'client-a')).toBeNull();
    expect(getServerSessionSnapshot(ctx.db, 'client-b')).toBeNull();

    // Matching clientId on conflict still saves authoritative snapshot and deletes older draft.
    enqueueMutation(ctx.db, {
      mutationId: 'm-match',
      kind: 'upsert_strength_session',
      entityClientId: 'client-b',
      payload: makeStrengthPayload('client-b'),
      clientUpdatedAt: '2026-12-31T09:10:00.000Z',
      nowMs: 11_000,
    });
    const claimedMatch = claimNextBatch(ctx.db, 11_000, 10);
    const matchingRecord: SessionDetail = {
      ...makeServerSessionDetail('client-b'),
      id: '00000000-0000-4000-8000-0000000000bb',
      title: 'B 服务端权威版本',
    };
    const matchStats = applyMutationBatchResult(
      ctx.db,
      claimedMatch,
      [
        {
          mutationId: 'm-match',
          outcome: 'conflict',
          serverResult: {
            mutationId: 'm-match',
            status: 'conflict',
            clientId: 'client-b',
            serverId: '00000000-0000-4000-8000-0000000000bb',
            serverRecord: matchingRecord,
          },
        },
      ],
      11_500
    );
    expect(matchStats.conflictIds).toEqual(['m-match']);
    expect(getServerSessionSnapshot(ctx.db, 'client-b')?.title).toBe('B 服务端权威版本');
    expect(getDraft(ctx.db, 'client-b')).toBeNull();
    expect(getDraft(ctx.db, 'client-a')?.title).toBe('A 本地草稿');
  });
});
