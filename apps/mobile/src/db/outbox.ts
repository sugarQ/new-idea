import type {
  BodyLogRecord,
  SessionDetail,
  SyncMutation,
  SyncMutationResultItem,
} from '@forgestride/shared-types';
import {
  deleteDraft,
  getDraft,
  getSyncKv,
  sanitizeAndTruncateSqliteText,
  sanitizeSqliteText,
  saveDraft,
  saveServerBodyLogSnapshot,
  saveServerSessionSnapshot,
  setSyncKv,
} from './repositories';
import { SYNC_KV_KEYS } from './schema';
import { MAX_SAFE_TIMESTAMP_MS, safeTimestampMs, type SqliteDatabase } from './sqlite-adapter';

export type OutboxStatus =
  | 'idle'
  | 'editing_local'
  | 'pending'
  | 'flushing'
  | 'retry_wait'
  | 'conflict_resolved'
  | 'dead_letter'
  | 'synced';

export type OutboxKind = SyncMutation['kind'];
export type OutboxRowKind = OutboxKind | (string & {});

export const OUTBOX_BACKOFF_MS = [2000, 4000, 8000, 16000, 32000, 60000] as const;

export const OUTBOX_ALLOWED_TRANSITIONS: Readonly<Record<OutboxStatus, ReadonlyArray<OutboxStatus>>> = {
  idle: ['editing_local'],
  editing_local: ['pending', 'idle'],
  pending: ['flushing', 'dead_letter'],
  flushing: ['synced', 'retry_wait', 'conflict_resolved', 'dead_letter', 'pending'],
  retry_wait: ['flushing', 'pending', 'dead_letter'],
  conflict_resolved: ['synced'],
  dead_letter: ['pending'],
  synced: [],
};

export function canTransitionOutboxStatus(from: OutboxStatus, to: OutboxStatus): boolean {
  return OUTBOX_ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertOutboxTransition(from: OutboxStatus, to: OutboxStatus): void {
  if (!canTransitionOutboxStatus(from, to)) {
    throw new Error(`Invalid outbox state transition: ${from} -> ${to}`);
  }
}

/**
 * Exponential backoff schedule: 2s -> 4s -> 8s -> 16s -> 32s -> 60s (capped at 60_000 ms).
 */
export function computeOutboxBackoffMs(attemptCount: number): number {
  const safeAttempt = Number.isFinite(attemptCount) ? Math.max(1, Math.floor(attemptCount)) : 1;
  return Math.min(60_000, 2_000 * 2 ** (safeAttempt - 1));
}

export interface OutboxRow {
  seq: number;
  mutationId: string;
  kind: OutboxRowKind;
  entityClientId: string;
  payloadJson: string;
  clientUpdatedAt: string;
  status: OutboxStatus;
  attemptCount: number;
  nextRetryAt: number;
  lastError: string | null;
  createdAt: string;
}

export interface OutboxSummary {
  pendingCount: number;
  flushingCount: number;
  retryWaitCount: number;
  conflictResolvedCount: number;
  deadLetterCount: number;
  syncedCount: number;
  deadLetters: OutboxRow[];
}

export interface EnqueueMutationInput {
  mutationId: string;
  kind: OutboxKind;
  entityClientId: string;
  payload: SyncMutation['payload'];
  clientUpdatedAt: string;
  nowMs?: number;
  draftToDeleteClientId?: string;
  draftToUpsert?: {
    clientId: string;
    sessionType: 'strength' | 'cardio';
    title: string;
    payload: unknown;
  };
}

export type MutationBatchOutcome =
  | {
      mutationId: string;
      outcome: 'accepted';
      serverResult: SyncMutationResultItem;
    }
  | {
      mutationId: string;
      outcome: 'conflict';
      serverResult: SyncMutationResultItem;
    }
  | {
      mutationId: string;
      outcome: 'rejected';
      errorCode?: string;
      errorMessage: string;
    }
  | {
      mutationId: string;
      outcome: 'retry';
      errorMessage: string;
    };

export interface ApplyBatchStats {
  syncedIds: string[];
  conflictIds: string[];
  deadLetterIds: string[];
  retryWaitIds: string[];
  mergedCardioEvents: Array<{
    mutationId: string;
    serverId: string;
    mergedIntoSessionId: string;
  }>;
}

interface RawOutboxRow extends Record<string, unknown> {
  seq: number;
  mutation_id: string;
  kind: string;
  entity_client_id: string;
  payload_json: string;
  client_updated_at: string;
  status: string;
  attempt_count: number;
  next_retry_at: number;
  last_error: string | null;
  created_at: string;
}

interface RawCountRow extends Record<string, unknown> {
  status: string;
  cnt: number;
}

const KNOWN_STATUSES = [
  'idle',
  'editing_local',
  'pending',
  'flushing',
  'retry_wait',
  'conflict_resolved',
  'dead_letter',
  'synced',
] as const;

function normalizeDbStatus(value: string): string {
  return value === 'enqueued' ? 'pending' : value;
}

function isOutboxStatus(value: string): value is OutboxStatus {
  return (KNOWN_STATUSES as ReadonlyArray<string>).includes(value);
}

function isOutboxKind(value: string): value is OutboxKind {
  return (
    value === 'upsert_strength_session' ||
    value === 'upsert_cardio_session' ||
    value === 'delete_session' ||
    value === 'upsert_body_log'
  );
}

function mapOutboxRow(row: RawOutboxRow): OutboxRow {
  const normalizedStatus = normalizeDbStatus(row.status);
  const status: OutboxStatus = isOutboxStatus(normalizedStatus) ? normalizedStatus : 'dead_letter';
  const rawAttempt = Number(row.attempt_count);
  const rawRetryAt = Number(row.next_retry_at);
  return {
    seq: Number(row.seq),
    mutationId: row.mutation_id,
    kind: row.kind,
    entityClientId: row.entity_client_id,
    payloadJson: row.payload_json,
    clientUpdatedAt: row.client_updated_at,
    status,
    attemptCount: Number.isFinite(rawAttempt) && rawAttempt >= 0 ? Math.floor(rawAttempt) : 0,
    nextRetryAt: Number.isFinite(rawRetryAt) ? rawRetryAt : 0,
    lastError: row.last_error ?? null,
    createdAt: row.created_at,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parses an outbox row into a `SyncMutation`, returning `null` if `kind` is
 * unknown or `payload_json` is malformed / non-object so callers quarantine
 * only the corrupt row into `dead_letter`.
 */
export function parseMutationRow(row: OutboxRow): SyncMutation | null {
  if (!isOutboxKind(row.kind)) {
    return null;
  }
  try {
    const payload = JSON.parse(row.payloadJson) as unknown;
    if (!isPlainObject(payload)) {
      return null;
    }
    switch (row.kind) {
      case 'upsert_strength_session':
        return {
          kind: 'upsert_strength_session',
          mutationId: row.mutationId,
          clientUpdatedAt: row.clientUpdatedAt,
          payload: payload as Extract<SyncMutation, { kind: 'upsert_strength_session' }>['payload'],
        };
      case 'upsert_cardio_session':
        return {
          kind: 'upsert_cardio_session',
          mutationId: row.mutationId,
          clientUpdatedAt: row.clientUpdatedAt,
          payload: payload as Extract<SyncMutation, { kind: 'upsert_cardio_session' }>['payload'],
        };
      case 'delete_session':
        return {
          kind: 'delete_session',
          mutationId: row.mutationId,
          clientUpdatedAt: row.clientUpdatedAt,
          payload: payload as Extract<SyncMutation, { kind: 'delete_session' }>['payload'],
        };
      case 'upsert_body_log':
        return {
          kind: 'upsert_body_log',
          mutationId: row.mutationId,
          clientUpdatedAt: row.clientUpdatedAt,
          payload: payload as Extract<SyncMutation, { kind: 'upsert_body_log' }>['payload'],
        };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Resets rows left in `'flushing'` (e.g. app killed mid-network request) back to `'pending'`.
 */
export function recoverStuckFlushingMutations(
  db: SqliteDatabase,
  nowMs: number = Date.now()
): number {
  const safeNow = safeTimestampMs(nowMs);
  const result = db.runSync(
    `UPDATE outbox_mutations
     SET status = ?, next_retry_at = ?
     WHERE status = ?`,
    ['pending', safeNow, 'flushing']
  );
  return result.changes;
}

/**
 * Atomically inserts a mutation into `outbox_mutations` (`status='pending'`)
 * and optionally updates or deletes its corresponding `draft_sessions` record.
 */
export function enqueueMutation(db: SqliteDatabase, input: EnqueueMutationInput): OutboxRow {
  const nowMs = safeTimestampMs(input.nowMs);
  const createdAt = new Date(nowMs).toISOString();

  return db.withTransactionSync(() => {
    assertOutboxTransition('editing_local', 'pending');

    if (input.draftToUpsert) {
      saveDraft(db, {
        clientId: input.draftToUpsert.clientId,
        sessionType: input.draftToUpsert.sessionType,
        title: input.draftToUpsert.title,
        payload: input.draftToUpsert.payload,
        updatedAt: input.clientUpdatedAt,
      });
    }

    db.runSync(
      `INSERT INTO outbox_mutations (
         mutation_id,
         kind,
         entity_client_id,
         payload_json,
         client_updated_at,
         status,
         attempt_count,
         next_retry_at,
         last_error,
         created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sanitizeSqliteText(input.mutationId),
        input.kind,
        sanitizeSqliteText(input.entityClientId),
        sanitizeSqliteText(JSON.stringify(input.payload)),
        sanitizeSqliteText(input.clientUpdatedAt),
        'pending',
        0,
        nowMs,
        null,
        createdAt,
      ]
    );

    if (input.draftToDeleteClientId) {
      deleteDraft(db, input.draftToDeleteClientId);
    }

    const row = db.getFirstSync<RawOutboxRow>(
      `SELECT seq, mutation_id, kind, entity_client_id, payload_json, client_updated_at,
              status, attempt_count, next_retry_at, last_error, created_at
       FROM outbox_mutations WHERE mutation_id = ?`,
      [input.mutationId]
    );
    if (!row) {
      throw new Error(`Failed to load inserted outbox mutation ${input.mutationId}`);
    }
    return mapOutboxRow(row);
  });
}

/**
 * Atomically claims the oldest eligible FIFO rows (`pending` or `retry_wait`
 * whose `next_retry_at <= nowMs`) and transitions them to `'flushing'`.
 *
 * Preserves per-entity FIFO ordering: a later row for `entity_client_id` is
 * held back while an earlier row (`seq < row.seq`) for the same entity is
 * `'flushing'`, `'retry_wait'`, or delayed `'pending'`. `'dead_letter'` rows
 * remain strictly non-blocking.
 */
export function claimNextBatch(
  db: SqliteDatabase,
  nowMs: number = Date.now(),
  limit = 20
): OutboxRow[] {
  if (!Number.isFinite(nowMs) || Math.abs(nowMs) > MAX_SAFE_TIMESTAMP_MS) return [];
  const safeNow = safeTimestampMs(nowMs);
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(100, Math.floor(limit))) : 20;

  return db.withTransactionSync(() => {
    const eligible = db
      .getAllSync<RawOutboxRow>(
        `SELECT o.seq, o.mutation_id, o.kind, o.entity_client_id, o.payload_json, o.client_updated_at,
                o.status, o.attempt_count, o.next_retry_at, o.last_error, o.created_at
         FROM outbox_mutations o
         WHERE o.status IN (?, ?, ?)
           AND o.next_retry_at <= ?
           AND NOT EXISTS (
             SELECT 1
             FROM outbox_mutations earlier
             WHERE earlier.entity_client_id = o.entity_client_id
               AND earlier.seq < o.seq
               AND (
                 earlier.status IN ('flushing', 'retry_wait')
                 OR (earlier.status IN ('pending', 'enqueued') AND earlier.next_retry_at > ?)
               )
           )
         ORDER BY o.seq ASC
         LIMIT ?`,
        ['pending', 'enqueued', 'retry_wait', safeNow, safeNow, safeLimit]
      )
      .map(mapOutboxRow);

    if (eligible.length === 0) {
      return [];
    }

    const claimedRows: OutboxRow[] = [];
    for (const row of eligible) {
      assertOutboxTransition(row.status, 'flushing');
      const res = db.runSync(
        `UPDATE outbox_mutations SET status = ? WHERE mutation_id = ? AND status IN (?, ?, ?)`,
        ['flushing', row.mutationId, 'pending', 'enqueued', 'retry_wait']
      );
      if (res.changes === 1) {
        claimedRows.push({ ...row, status: 'flushing' });
      }
    }

    return claimedRows;
  });
}

function isSessionDetailRecord(value: unknown): value is SessionDetail {
  if (!isPlainObject(value)) return false;
  return typeof value.clientId === 'string' && typeof value.id === 'string' && 'sessionType' in value;
}

function isBodyLogRecord(value: unknown): value is BodyLogRecord {
  if (!isPlainObject(value)) return false;
  return typeof value.localDate === 'string' && typeof value.id === 'string';
}

function incrementConflictCounter(db: SqliteDatabase): void {
  const current = Number(getSyncKv(db, SYNC_KV_KEYS.conflictResolvedCount) ?? '0');
  const next = Number.isFinite(current) ? current + 1 : 1;
  setSyncKv(db, SYNC_KV_KEYS.conflictResolvedCount, String(next));
}

function deleteDraftIfNotNewer(
  db: SqliteDatabase,
  clientId: string,
  ackedClientUpdatedAt: string
): void {
  const draft = getDraft(db, clientId);
  if (!draft) return;
  const draftMs = Date.parse(draft.updatedAt);
  const ackMs = Date.parse(ackedClientUpdatedAt);
  if (!Number.isFinite(draftMs) || !Number.isFinite(ackMs)) {
    // Fail safe: preserve draft when either timestamp cannot be parsed.
    return;
  }
  if (draftMs < ackMs) {
    deleteDraft(db, clientId);
  }
}

/**
 * Marks a single malformed/unparseable row as `'dead_letter'` without affecting
 * subsequent FIFO items. Rejects illegal `'synced' -> 'dead_letter'` transitions.
 */
export function markMutationDeadLetter(
  db: SqliteDatabase,
  mutationId: string,
  errorMessage: string
): void {
  db.withTransactionSync(() => {
    const existing = db.getFirstSync<RawOutboxRow>(
      `SELECT seq, mutation_id, kind, entity_client_id, payload_json, client_updated_at,
              status, attempt_count, next_retry_at, last_error, created_at
       FROM outbox_mutations WHERE mutation_id = ?`,
      [mutationId]
    );
    if (!existing) return;

    const normalizedStatus = normalizeDbStatus(existing.status);
    const currentStatus: OutboxStatus = isOutboxStatus(normalizedStatus)
      ? normalizedStatus
      : 'flushing';

    if (currentStatus === 'dead_letter') {
      db.runSync(
        `UPDATE outbox_mutations SET last_error = ? WHERE mutation_id = ? AND status = ?`,
        [sanitizeAndTruncateSqliteText(errorMessage, 500), mutationId, 'dead_letter']
      );
      return;
    }

    assertOutboxTransition(currentStatus, 'dead_letter');
    db.runSync(
      `UPDATE outbox_mutations SET status = ?, last_error = ? WHERE mutation_id = ? AND status != ?`,
      ['dead_letter', sanitizeAndTruncateSqliteText(errorMessage, 500), mutationId, 'synced']
    );
  });
}

/**
 * Applies server/network outcomes for a claimed batch inside one atomic transaction.
 * All UPDATEs guard `AND status = 'flushing'` so stale/concurrent writes cannot
 * overwrite finalized or reset rows, and drafts are only deleted when not newer
 * than `row.clientUpdatedAt`.
 */
export function applyMutationBatchResult(
  db: SqliteDatabase,
  claimed: ReadonlyArray<OutboxRow>,
  outcomes: ReadonlyArray<MutationBatchOutcome>,
  nowMs: number = Date.now()
): ApplyBatchStats {
  const safeNow = safeTimestampMs(nowMs);
  const outcomeMap = new Map<string, MutationBatchOutcome>();
  for (const outcome of outcomes) {
    outcomeMap.set(outcome.mutationId, outcome);
  }

  const stats: ApplyBatchStats = {
    syncedIds: [],
    conflictIds: [],
    deadLetterIds: [],
    retryWaitIds: [],
    mergedCardioEvents: [],
  };

  db.withTransactionSync(() => {
    for (const row of claimed) {
      const safeAttempt =
        Number.isFinite(row.attemptCount) && row.attemptCount >= 0
          ? Math.floor(row.attemptCount)
          : 0;
      const outcome = outcomeMap.get(row.mutationId);

      if (!outcome) {
        const nextAttempt = safeAttempt + 1;
        const retryAt = Math.min(
          safeNow + computeOutboxBackoffMs(nextAttempt),
          MAX_SAFE_TIMESTAMP_MS
        );
        assertOutboxTransition('flushing', 'retry_wait');
        const res = db.runSync(
          `UPDATE outbox_mutations
           SET status = ?, attempt_count = ?, next_retry_at = ?, last_error = ?
           WHERE mutation_id = ? AND status = 'flushing'`,
          ['retry_wait', nextAttempt, retryAt, 'MISSING_SERVER_RESULT', row.mutationId]
        );
        if (res.changes === 1) {
          stats.retryWaitIds.push(row.mutationId);
        }
        continue;
      }

      if (outcome.outcome === 'accepted') {
        assertOutboxTransition('flushing', 'synced');
        const res = db.runSync(
          `UPDATE outbox_mutations
           SET status = ?, last_error = NULL
           WHERE mutation_id = ? AND status = 'flushing'`,
          ['synced', row.mutationId]
        );
        if (res.changes !== 1) continue;

        deleteDraftIfNotNewer(db, row.entityClientId, row.clientUpdatedAt);
        if (isSessionDetailRecord(outcome.serverResult.serverRecord)) {
          const rec = outcome.serverResult.serverRecord;
          saveServerSessionSnapshot(db, rec);
          if (
            row.kind === 'upsert_cardio_session' &&
            rec.mergedIntoSessionId !== null &&
            rec.mergedIntoSessionId !== undefined
          ) {
            stats.mergedCardioEvents.push({
              mutationId: row.mutationId,
              serverId: outcome.serverResult.serverId ?? rec.id,
              mergedIntoSessionId: rec.mergedIntoSessionId,
            });
          }
        } else if (isBodyLogRecord(outcome.serverResult.serverRecord)) {
          saveServerBodyLogSnapshot(db, outcome.serverResult.serverRecord);
        }
        stats.syncedIds.push(row.mutationId);
        continue;
      }

      if (outcome.outcome === 'conflict') {
        assertOutboxTransition('flushing', 'conflict_resolved');
        const conflictRes = db.runSync(
          `UPDATE outbox_mutations
           SET status = ?, last_error = ?
           WHERE mutation_id = ? AND status = 'flushing'`,
          ['conflict_resolved', 'LWW_SERVER_WINS', row.mutationId]
        );
        if (conflictRes.changes !== 1) continue;

        incrementConflictCounter(db);

        const rec = outcome.serverResult.serverRecord;
        if (isSessionDetailRecord(rec)) {
          if (rec.clientId === row.entityClientId) {
            saveServerSessionSnapshot(db, rec);
            deleteDraftIfNotNewer(db, rec.clientId, row.clientUpdatedAt);
          }
        } else if (isBodyLogRecord(rec)) {
          saveServerBodyLogSnapshot(db, rec);
        } else {
          deleteDraftIfNotNewer(db, row.entityClientId, row.clientUpdatedAt);
        }

        assertOutboxTransition('conflict_resolved', 'synced');
        db.runSync(
          `UPDATE outbox_mutations
           SET status = ?, last_error = ?
           WHERE mutation_id = ? AND status = 'conflict_resolved'`,
          ['synced', 'conflict_resolved:server_applied', row.mutationId]
        );
        stats.conflictIds.push(row.mutationId);
        continue;
      }

      if (outcome.outcome === 'rejected') {
        assertOutboxTransition('flushing', 'dead_letter');
        const label = outcome.errorCode
          ? `${outcome.errorCode}: ${outcome.errorMessage}`
          : outcome.errorMessage;
        const res = db.runSync(
          `UPDATE outbox_mutations
           SET status = ?, last_error = ?
           WHERE mutation_id = ? AND status = 'flushing'`,
          ['dead_letter', sanitizeAndTruncateSqliteText(label, 500), row.mutationId]
        );
        if (res.changes === 1) {
          stats.deadLetterIds.push(row.mutationId);
        }
        continue;
      }

      // Retryable error (5xx / 429 / 425 / 408 / 401 / 403 / network / timeout)
      const nextAttempt = safeAttempt + 1;
      const delayMs = computeOutboxBackoffMs(nextAttempt);
      assertOutboxTransition('flushing', 'retry_wait');
      const res = db.runSync(
        `UPDATE outbox_mutations
         SET status = ?, attempt_count = ?, next_retry_at = ?, last_error = ?
         WHERE mutation_id = ? AND status = 'flushing'`,
        [
          'retry_wait',
          nextAttempt,
          Math.min(safeNow + delayMs, MAX_SAFE_TIMESTAMP_MS),
          sanitizeAndTruncateSqliteText(outcome.errorMessage, 500),
          row.mutationId,
        ]
      );
      if (res.changes === 1) {
        stats.retryWaitIds.push(row.mutationId);
      }
    }
  });

  return stats;
}

export function retryDeadLetterMutation(
  db: SqliteDatabase,
  mutationId: string,
  nowMs: number = Date.now()
): boolean {
  const row = db.getFirstSync<RawOutboxRow>(
    `SELECT seq, mutation_id, kind, entity_client_id, payload_json, client_updated_at,
            status, attempt_count, next_retry_at, last_error, created_at
     FROM outbox_mutations WHERE mutation_id = ?`,
    [mutationId]
  );
  if (!row || row.status !== 'dead_letter') return false;
  const safeNow = safeTimestampMs(nowMs);
  assertOutboxTransition('dead_letter', 'pending');
  const res = db.runSync(
    `UPDATE outbox_mutations
     SET status = ?, attempt_count = 0, next_retry_at = ?, last_error = NULL
     WHERE mutation_id = ? AND status = 'dead_letter'`,
    ['pending', safeNow, mutationId]
  );
  return res.changes === 1;
}

export function dismissDeadLetterMutation(db: SqliteDatabase, mutationId: string): boolean {
  const result = db.runSync(
    `DELETE FROM outbox_mutations WHERE mutation_id = ? AND status = ?`,
    [mutationId, 'dead_letter']
  );
  return result.changes > 0;
}

export function listDeadLetterMutations(db: SqliteDatabase): OutboxRow[] {
  return db
    .getAllSync<RawOutboxRow>(
      `SELECT seq, mutation_id, kind, entity_client_id, payload_json, client_updated_at,
              status, attempt_count, next_retry_at, last_error, created_at
       FROM outbox_mutations
       WHERE status = ? OR status NOT IN ('idle','editing_local','enqueued','pending','flushing','retry_wait','conflict_resolved','dead_letter','synced')
       ORDER BY seq ASC`,
      ['dead_letter']
    )
    .map(mapOutboxRow);
}

export function listOutboxRows(db: SqliteDatabase): OutboxRow[] {
  return db
    .getAllSync<RawOutboxRow>(
      `SELECT seq, mutation_id, kind, entity_client_id, payload_json, client_updated_at,
              status, attempt_count, next_retry_at, last_error, created_at
       FROM outbox_mutations ORDER BY seq ASC`
    )
    .map(mapOutboxRow);
}

export function getOutboxSummary(db: SqliteDatabase): OutboxSummary {
  const counts = db.getAllSync<RawCountRow>(
    `SELECT status, COUNT(*) as cnt FROM outbox_mutations GROUP BY status`
  );
  let pendingCount = 0;
  let flushingCount = 0;
  let retryWaitCount = 0;
  let deadLetterCount = 0;
  let syncedCount = 0;
  for (const row of counts) {
    const cnt = Number(row.cnt);
    const normalized = normalizeDbStatus(row.status);
    if (normalized === 'pending') pendingCount += cnt;
    else if (normalized === 'flushing') flushingCount += cnt;
    else if (normalized === 'retry_wait') retryWaitCount += cnt;
    else if (normalized === 'dead_letter') deadLetterCount += cnt;
    else if (normalized === 'synced') syncedCount += cnt;
    else if (!isOutboxStatus(normalized)) {
      deadLetterCount += cnt;
    }
  }

  const conflictResolvedCount = Number(getSyncKv(db, SYNC_KV_KEYS.conflictResolvedCount) ?? '0');
  const deadLetters = listDeadLetterMutations(db);

  return {
    pendingCount,
    flushingCount,
    retryWaitCount,
    conflictResolvedCount: Number.isFinite(conflictResolvedCount) ? conflictResolvedCount : 0,
    deadLetterCount,
    syncedCount,
    deadLetters,
  };
}
