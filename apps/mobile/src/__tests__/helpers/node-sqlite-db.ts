import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { SqlBindValue, SqliteDatabase } from '@/db/sqlite-adapter';

export function createNodeSqliteTestDb(): {
  db: SqliteDatabase;
  raw: DatabaseSync;
  close: () => void;
} {
  const raw = new DatabaseSync(':memory:');
  let txDepth = 0;

  const toSqlParams = (params: ReadonlyArray<SqlBindValue> = []): SQLInputValue[] =>
    params.map((p) => p);

  const db: SqliteDatabase = {
    execSync(sql) {
      raw.exec(sql);
    },
    runSync(sql, params = []) {
      const stmt = raw.prepare(sql);
      const res = stmt.run(...toSqlParams(params));
      return {
        changes: Number(res.changes),
        lastInsertRowId: Number(res.lastInsertRowid),
      };
    },
    getFirstSync<T extends Record<string, unknown>>(
      sql: string,
      params: ReadonlyArray<SqlBindValue> = []
    ): T | null {
      const stmt = raw.prepare(sql);
      const row = stmt.get(...toSqlParams(params));
      return row ? (Object.assign({}, row) as T) : null;
    },
    getAllSync<T extends Record<string, unknown>>(
      sql: string,
      params: ReadonlyArray<SqlBindValue> = []
    ): T[] {
      const stmt = raw.prepare(sql);
      return stmt.all(...toSqlParams(params)).map((r) => Object.assign({}, r) as T);
    },
    withTransactionSync<T>(fn: () => T): T {
      const isOuter = txDepth === 0;
      const savepointName = `sp_${txDepth}`;
      txDepth += 1;
      raw.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepointName}`);
      try {
        const result = fn();
        raw.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepointName}`);
        return result;
      } catch (err) {
        raw.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepointName}`);
        if (!isOuter) {
          raw.exec(`RELEASE SAVEPOINT ${savepointName}`);
        }
        throw err;
      } finally {
        txDepth -= 1;
      }
    },
  };

  return {
    db,
    raw,
    close: () => raw.close(),
  };
}
