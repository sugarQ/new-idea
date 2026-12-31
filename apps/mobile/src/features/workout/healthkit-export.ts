import { IsoTimestampSchema, UuidSchema } from '@forgestride/shared-types';
import { getServerSessionSnapshot } from '@/db/repositories';
import type { SqliteDatabase } from '@/db/sqlite-adapter';
import type { ApiClient } from '@/services/api-client';
import {
  getLocalHealthKitExportedAt,
  setLocalHealthKitExportedAt,
  type HealthKitAdapter,
} from '@/services/healthkit-adapter';

export interface WorkoutHealthKitExportInput {
  sessionClientId: string;
  title: string;
  startedAt: string;
  endedAt: string;
  durationSec: number;
  totalVolumeKg: number;
}

export type HealthKitExportOutcome =
  | { status: 'synced'; exportedAt: string; serverSessionId: string; message: string }
  | { status: 'awaiting_sync'; exportedAt: string; message: string }
  | { status: 'skipped'; message: string };

const inFlightExports = new WeakMap<SqliteDatabase, Map<string, Promise<HealthKitExportOutcome>>>();
const MIN_SUPPORTED_EXPORT_MS = Date.UTC(1970, 0, 1, 0, 0, 0, 0);
const MAX_SUPPORTED_EXPORT_MS = Date.UTC(2099, 11, 31, 23, 59, 59, 999);

function normalizeValidIsoTimestamp(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!IsoTimestampSchema.safeParse(trimmed).success) return null;
  const parsedMs = Date.parse(trimmed);
  if (
    !Number.isFinite(parsedMs) ||
    parsedMs < MIN_SUPPORTED_EXPORT_MS ||
    parsedMs > MAX_SUPPORTED_EXPORT_MS
  ) {
    return null;
  }
  return trimmed;
}

/**
 * Exports a completed strength workout to Apple HealthKit with local idempotency
 * and marks the server session using its synced server UUID (`server_session.id`),
 * never the client-generated UUID (`sessionClientId`), because `apps/api` resolves
 * UUID `:id` params strictly against `workout_sessions.id`.
 */
export async function exportStrengthWorkoutToHealthKit(params: {
  db: SqliteDatabase;
  apiClient: ApiClient;
  healthKitAdapter: HealthKitAdapter;
  workout: WorkoutHealthKitExportInput;
  nowIso?: () => string;
}): Promise<HealthKitExportOutcome> {
  const { db, apiClient, healthKitAdapter, workout } = params;
  const nowIso = params.nowIso ?? (() => new Date().toISOString());

  const clientId = workout.sessionClientId.trim();
  if (!clientId) {
    return {
      status: 'skipped',
      message: '缺少训练记录 ID，无法写入 Apple 健康。',
    };
  }

  let dbInFlight = inFlightExports.get(db);
  if (!dbInFlight) {
    dbInFlight = new Map();
    inFlightExports.set(db, dbInFlight);
  }
  const existing = dbInFlight.get(clientId);
  if (existing) {
    return existing;
  }

  const task = (async (): Promise<HealthKitExportOutcome> => {
    const rawLocalExportedAt = getLocalHealthKitExportedAt(db, clientId);
    const trimmedLocalExportedAt = rawLocalExportedAt ? rawLocalExportedAt.trim() : '';
    let exportedAt: string;
    if (trimmedLocalExportedAt) {
      // Preserve local export proof (never double-export), substituting nowIso() if invalid.
      exportedAt = normalizeValidIsoTimestamp(trimmedLocalExportedAt) ?? nowIso();
    } else {
      const result = await healthKitAdapter.exportStrengthWorkout({
        id: clientId,
        title: workout.title,
        startedAt: workout.startedAt,
        endedAt: workout.endedAt,
        durationSec: workout.durationSec,
        totalVolumeKg: workout.totalVolumeKg,
      });
      if (!result.exported) {
        return {
          status: 'skipped',
          message: result.reason ?? '未执行 HealthKit 回写',
        };
      }
      exportedAt = normalizeValidIsoTimestamp(result.exportedAt) ?? nowIso();
      // Persist local idempotency marker immediately so retry never double-exports to HealthKit.
      setLocalHealthKitExportedAt(db, clientId, exportedAt);
    }

    const serverSession = getServerSessionSnapshot(db, clientId);
    const serverSessionId =
      typeof serverSession?.id === 'string' && UuidSchema.safeParse(serverSession.id).success
        ? serverSession.id
        : null;
    if (!serverSessionId) {
      return {
        status: 'awaiting_sync',
        exportedAt,
        message: '已写入 Apple 健康，请先完成云端同步后再补标（不会重复写入）。',
      };
    }

    await apiClient.markSessionHealthKitExported(serverSessionId, exportedAt);
    return {
      status: 'synced',
      exportedAt,
      serverSessionId,
      message: '已成功回写至 Apple 健康并同步记录。',
    };
  })();

  dbInFlight.set(clientId, task);
  try {
    return await task;
  } finally {
    if (dbInFlight.get(clientId) === task) {
      dbInFlight.delete(clientId);
    }
  }
}
