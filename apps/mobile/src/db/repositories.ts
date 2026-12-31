import type { BodyLogRecord, ExerciseRecord, SessionDetail } from '@forgestride/shared-types';
import { SYNC_KV_KEYS } from './schema';
import type { SqliteDatabase } from './sqlite-adapter';

export interface DraftSessionRow {
  clientId: string;
  sessionType: 'strength' | 'cardio';
  title: string;
  payloadJson: string;
  updatedAt: string;
}

export interface CachedExerciseRow {
  id: string;
  slug: string | null;
  payloadJson: string;
  etag: string | null;
  updatedAt: string;
}

interface RawDraftRow extends Record<string, unknown> {
  client_id: string;
  session_type: string;
  title: string;
  payload_json: string;
  updated_at: string;
}

interface RawCachedExerciseRow extends Record<string, unknown> {
  id: string;
  slug: string | null;
  payload_json: string;
  etag: string | null;
  updated_at: string;
}

interface RawKvRow extends Record<string, unknown> {
  key: string;
  value: string;
}

/**
 * Strips raw NUL bytes (`\u0000`) which truncate SQLite TEXT values under `node:sqlite`.
 */
export function sanitizeSqliteText(value: string): string {
  return value.replace(/\u0000/g, '');
}

/**
 * Strips NUL bytes and truncates without splitting UTF-16 surrogate pairs.
 */
export function sanitizeAndTruncateSqliteText(value: string, maxUnits = 500): string {
  const cleaned = sanitizeSqliteText(value);
  if (cleaned.length <= maxUnits) return cleaned;
  let end = Math.max(0, maxUnits);
  if (end > 0) {
    const prev = cleaned.charCodeAt(end - 1);
    const next = cleaned.charCodeAt(end);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
      end -= 1;
    }
  }
  return cleaned.slice(0, end);
}

// ---------------------------------------------------------------------------
// sync_kv repository
// ---------------------------------------------------------------------------

export function getSyncKv(db: SqliteDatabase, key: string): string | null {
  const row = db.getFirstSync<RawKvRow>(`SELECT key, value FROM sync_kv WHERE key = ?`, [key]);
  return row ? row.value : null;
}

export function setSyncKv(db: SqliteDatabase, key: string, value: string): void {
  db.runSync(
    `INSERT INTO sync_kv (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [sanitizeSqliteText(key), sanitizeSqliteText(value)]
  );
}

export function deleteSyncKv(db: SqliteDatabase, key: string): void {
  db.runSync(`DELETE FROM sync_kv WHERE key = ?`, [key]);
}

export function getSyncKvJson<T>(db: SqliteDatabase, key: string): T | null {
  const raw = getSyncKv(db, key);
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function setSyncKvJson(db: SqliteDatabase, key: string, value: unknown): void {
  setSyncKv(db, key, JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// draft_sessions repository
// ---------------------------------------------------------------------------

function mapDraftRow(row: RawDraftRow): DraftSessionRow {
  return {
    clientId: row.client_id,
    sessionType: row.session_type === 'cardio' ? 'cardio' : 'strength',
    title: row.title,
    payloadJson: row.payload_json,
    updatedAt: row.updated_at,
  };
}

export function saveDraft(
  db: SqliteDatabase,
  draft: {
    clientId: string;
    sessionType: 'strength' | 'cardio';
    title: string;
    payload: unknown;
    updatedAt: string;
  }
): void {
  db.runSync(
    `INSERT INTO draft_sessions (client_id, session_type, title, payload_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(client_id) DO UPDATE SET
       session_type = excluded.session_type,
       title = excluded.title,
       payload_json = excluded.payload_json,
       updated_at = excluded.updated_at`,
    [
      sanitizeSqliteText(draft.clientId),
      draft.sessionType,
      sanitizeSqliteText(draft.title),
      sanitizeSqliteText(JSON.stringify(draft.payload)),
      sanitizeSqliteText(draft.updatedAt),
    ]
  );
}

export function getDraft(db: SqliteDatabase, clientId: string): DraftSessionRow | null {
  const row = db.getFirstSync<RawDraftRow>(
    `SELECT client_id, session_type, title, payload_json, updated_at
     FROM draft_sessions WHERE client_id = ?`,
    [clientId]
  );
  return row ? mapDraftRow(row) : null;
}

export function listDrafts(
  db: SqliteDatabase,
  sessionType?: 'strength' | 'cardio'
): DraftSessionRow[] {
  if (sessionType) {
    return db
      .getAllSync<RawDraftRow>(
        `SELECT client_id, session_type, title, payload_json, updated_at
         FROM draft_sessions WHERE session_type = ? ORDER BY updated_at DESC`,
        [sessionType]
      )
      .map(mapDraftRow);
  }
  return db
    .getAllSync<RawDraftRow>(
      `SELECT client_id, session_type, title, payload_json, updated_at
       FROM draft_sessions ORDER BY updated_at DESC`
    )
    .map(mapDraftRow);
}

export function deleteDraft(db: SqliteDatabase, clientId: string): void {
  db.runSync(`DELETE FROM draft_sessions WHERE client_id = ?`, [clientId]);
}

// ---------------------------------------------------------------------------
// cached_exercises repository
// ---------------------------------------------------------------------------

function parseExerciseJson(raw: string): ExerciseRecord | null {
  try {
    return JSON.parse(raw) as ExerciseRecord;
  } catch {
    return null;
  }
}

export function upsertCachedExercises(
  db: SqliteDatabase,
  exercises: ReadonlyArray<ExerciseRecord>,
  etag: string | null = null,
  updatedAt: string = new Date().toISOString()
): void {
  db.withTransactionSync(() => {
    for (const exercise of exercises) {
      db.runSync(
        `INSERT INTO cached_exercises (id, slug, payload_json, etag, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           slug = excluded.slug,
           payload_json = excluded.payload_json,
           etag = excluded.etag,
           updated_at = excluded.updated_at`,
        [
          exercise.id,
          exercise.slug,
          sanitizeSqliteText(JSON.stringify(exercise)),
          etag ? sanitizeSqliteText(etag) : null,
          updatedAt,
        ]
      );
    }
    if (etag) {
      setSyncKv(db, SYNC_KV_KEYS.exercisesDefaultEtag, etag);
    }
  });
}

export function replaceCachedExercises(
  db: SqliteDatabase,
  exercises: ReadonlyArray<ExerciseRecord>,
  etag: string | null = null,
  updatedAt: string = new Date().toISOString()
): void {
  db.withTransactionSync(() => {
    db.runSync(`DELETE FROM cached_exercises`);
    for (const exercise of exercises) {
      db.runSync(
        `INSERT INTO cached_exercises (id, slug, payload_json, etag, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          exercise.id,
          exercise.slug,
          sanitizeSqliteText(JSON.stringify(exercise)),
          etag ? sanitizeSqliteText(etag) : null,
          updatedAt,
        ]
      );
    }
    if (etag) {
      setSyncKv(db, SYNC_KV_KEYS.exercisesDefaultEtag, etag);
    } else {
      deleteSyncKv(db, SYNC_KV_KEYS.exercisesDefaultEtag);
    }
  });
}

export function listCachedExercises(db: SqliteDatabase): ExerciseRecord[] {
  const rows = db.getAllSync<RawCachedExerciseRow>(
    `SELECT id, slug, payload_json, etag, updated_at FROM cached_exercises`
  );
  const parsed: ExerciseRecord[] = [];
  for (const row of rows) {
    const item = parseExerciseJson(row.payload_json);
    if (item) parsed.push(item);
  }
  return parsed;
}

export function getCachedExerciseByIdOrSlug(
  db: SqliteDatabase,
  idOrSlug: string
): ExerciseRecord | null {
  const row = db.getFirstSync<RawCachedExerciseRow>(
    `SELECT id, slug, payload_json, etag, updated_at
     FROM cached_exercises WHERE id = ? OR slug = ? LIMIT 1`,
    [idOrSlug, idOrSlug]
  );
  return row ? parseExerciseJson(row.payload_json) : null;
}

export function getCachedExercisesEtag(db: SqliteDatabase, queryKey = 'default'): string | null {
  if (queryKey === 'default') {
    const kvEtag = getSyncKv(db, SYNC_KV_KEYS.exercisesDefaultEtag);
    if (kvEtag) return kvEtag;
    const row = db.getFirstSync<RawCachedExerciseRow>(
      `SELECT id, slug, payload_json, etag, updated_at
       FROM cached_exercises WHERE etag IS NOT NULL LIMIT 1`
    );
    return row?.etag ?? null;
  }
  return getSyncKv(db, `${SYNC_KV_KEYS.exercisesEtagPrefix}${queryKey}`);
}

export function setCachedExercisesEtag(
  db: SqliteDatabase,
  queryKey: string,
  etag: string
): void {
  if (queryKey === 'default') {
    setSyncKv(db, SYNC_KV_KEYS.exercisesDefaultEtag, etag);
  } else {
    setSyncKv(db, `${SYNC_KV_KEYS.exercisesEtagPrefix}${queryKey}`, etag);
  }
}

// ---------------------------------------------------------------------------
// Server-authoritative LWW conflict cache helpers (stored in sync_kv)
// ---------------------------------------------------------------------------

const SESSION_SNAPSHOT_PREFIX = 'server_session:';
const BODY_LOG_SNAPSHOT_PREFIX = 'server_body_log:';

export function saveServerSessionSnapshot(db: SqliteDatabase, session: SessionDetail): void {
  setSyncKvJson(db, `${SESSION_SNAPSHOT_PREFIX}${session.clientId}`, session);
}

export function getServerSessionSnapshot(
  db: SqliteDatabase,
  clientId: string
): SessionDetail | null {
  return getSyncKvJson<SessionDetail>(db, `${SESSION_SNAPSHOT_PREFIX}${clientId}`);
}

export function listServerSessionSnapshots(db: SqliteDatabase): SessionDetail[] {
  const rows = db.getAllSync<RawKvRow>(
    `SELECT key, value FROM sync_kv WHERE key LIKE ? ORDER BY key ASC`,
    [`${SESSION_SNAPSHOT_PREFIX}%`]
  );
  const items: SessionDetail[] = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.value) as SessionDetail;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof parsed.clientId === 'string' &&
        typeof parsed.startedAt === 'string' &&
        Array.isArray(parsed.strengthSets)
      ) {
        items.push(parsed);
      }
    } catch {
      // Ignore corrupt snapshot entries.
    }
  }
  return items;
}

export function saveServerBodyLogSnapshot(db: SqliteDatabase, bodyLog: BodyLogRecord): void {
  setSyncKvJson(db, `${BODY_LOG_SNAPSHOT_PREFIX}${bodyLog.localDate}`, bodyLog);
}

export function getServerBodyLogSnapshot(
  db: SqliteDatabase,
  localDate: string
): BodyLogRecord | null {
  return getSyncKvJson<BodyLogRecord>(db, `${BODY_LOG_SNAPSHOT_PREFIX}${localDate}`);
}

/**
 * Clears all user-scoped local tables (`draft_sessions`, `outbox_mutations`,
 * `cached_exercises`, and all `sync_kv` keys except `'schema_version'`) on
 * logout, account deletion, or cross-user switch for strict tenant isolation.
 */
export function clearUserLocalCache(db: SqliteDatabase): void {
  db.withTransactionSync(() => {
    db.runSync(`DELETE FROM draft_sessions`);
    db.runSync(`DELETE FROM outbox_mutations`);
    db.runSync(`DELETE FROM cached_exercises`);
    db.runSync(`DELETE FROM sync_kv WHERE key != 'schema_version'`);
  });
}
