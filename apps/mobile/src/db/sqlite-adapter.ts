import { ALL_SCHEMA_STATEMENTS, SQLITE_SCHEMA_VERSION, SYNC_KV_KEYS } from './schema';

export type SqlBindValue = string | number | null | Uint8Array;

export interface SqlRunResult {
  changes: number;
  lastInsertRowId: number;
}

export interface SqliteDatabase {
  execSync(sql: string): void;
  runSync(sql: string, params?: ReadonlyArray<SqlBindValue>): SqlRunResult;
  getFirstSync<T extends Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<SqlBindValue>
  ): T | null;
  getAllSync<T extends Record<string, unknown>>(
    sql: string,
    params?: ReadonlyArray<SqlBindValue>
  ): T[];
  withTransactionSync<T>(fn: () => T): T;
}

interface ExpoSqliteModuleLike {
  openDatabaseSync(databaseName: string): {
    execSync(sql: string): void;
    runSync(sql: string, ...params: SqlBindValue[]): { changes: number; lastInsertRowId: number };
    getFirstSync<T>(sql: string, ...params: SqlBindValue[]): T | null;
    getAllSync<T>(sql: string, ...params: SqlBindValue[]): T[];
    withTransactionSync(task: () => void): void;
  };
}

export const MAX_SAFE_TIMESTAMP_MS = 8.64e15;

export function safeTimestampMs(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) <= MAX_SAFE_TIMESTAMP_MS
    ? Math.floor(raw)
    : Date.now();
}

/**
 * Applies the 4-table schema DDL and recovers any rows left in `'flushing'`
 * after an unexpected crash/termination.
 */
export function initializeDatabase(db: SqliteDatabase, nowMs: number = Date.now()): {
  recoveredFlushingCount: number;
} {
  for (const statement of ALL_SCHEMA_STATEMENTS) {
    db.execSync(statement);
  }

  const safeNow = safeTimestampMs(nowMs);
  let recoveredFlushingCount = 0;
  db.withTransactionSync(() => {
    const recoveryResult = db.runSync(
      `UPDATE outbox_mutations SET status = ?, next_retry_at = ? WHERE status = ?`,
      ['pending', safeNow, 'flushing']
    );
    recoveredFlushingCount = recoveryResult.changes;
    db.runSync(
      `UPDATE outbox_mutations SET status = ? WHERE status = ?`,
      ['pending', 'enqueued']
    );
    db.runSync(
      `INSERT INTO sync_kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ['schema_version', String(SQLITE_SCHEMA_VERSION)]
    );
  });

  return { recoveredFlushingCount };
}

/**
 * Lazily opens `expo-sqlite` so pure Node/Vitest runs never evaluate RN native bridges.
 */
export function createExpoSqliteAdapter(databaseName = 'forgestride.db'): SqliteDatabase {
  // Dynamically require expo-sqlite at runtime only on device/bundle environments.
  const expoSqlite = require('expo-sqlite') as ExpoSqliteModuleLike;
  const raw = expoSqlite.openDatabaseSync(databaseName);

  const adapter: SqliteDatabase = {
    execSync(sql) {
      raw.execSync(sql);
    },
    runSync(sql, params = []) {
      const res = raw.runSync(sql, ...params);
      return {
        changes: Number(res.changes ?? 0),
        lastInsertRowId: Number(res.lastInsertRowId ?? 0),
      };
    },
    getFirstSync<T extends Record<string, unknown>>(
      sql: string,
      params: ReadonlyArray<SqlBindValue> = []
    ): T | null {
      return raw.getFirstSync<T>(sql, ...params) ?? null;
    },
    getAllSync<T extends Record<string, unknown>>(
      sql: string,
      params: ReadonlyArray<SqlBindValue> = []
    ): T[] {
      return raw.getAllSync<T>(sql, ...params);
    },
    withTransactionSync<T>(fn: () => T): T {
      let result!: T;
      raw.withTransactionSync(() => {
        result = fn();
      });
      return result;
    },
  };

  return adapter;
}

export function getSchemaMetaKey(): string {
  return SYNC_KV_KEYS.lastSyncCompletedAt;
}
