import type { CardioSessionInput, SessionDetail } from '@forgestride/shared-types';
import { getSyncKv, getSyncKvJson, setSyncKv, setSyncKvJson } from '@/db/repositories';
import { SYNC_KV_KEYS } from '@/db/schema';
import type { SqliteDatabase } from '@/db/sqlite-adapter';

/** Strict 5-minute foreground throttle for HKAnchoredObjectQuery. */
export const HEALTHKIT_FOREGROUND_THROTTLE_MS = 300_000;

const ANCHOR_KEYS = ['workouts', 'restingHr', 'hrvSdnn', 'bodyMass', 'bodyFatPct'] as const;

export interface HealthKitAnchors {
  workouts?: string;
  restingHr?: string;
  hrvSdnn?: string;
  bodyMass?: string;
  bodyFatPct?: string;
}

export interface HealthKitPermissionResult {
  granted: boolean;
  readGranted: boolean;
  writeGranted: boolean;
  status: 'granted' | 'denied' | 'unavailable';
}

export interface HealthKitBodySample {
  localDate: string;
  weightKg?: number;
  bodyFatPct?: number;
  source: 'healthkit';
}

export interface HealthKitIncrementalResult {
  cardioWorkouts: CardioSessionInput[];
  bodySamples: HealthKitBodySample[];
  restingHr?: { localDate: string; bpm: number }[];
  hrvSdnn?: { localDate: string; ms: number }[];
  nextAnchors: HealthKitAnchors;
}

export interface HealthKitExportResult {
  exported: boolean;
  exportedAt?: string;
  reason?: string;
}

export interface HealthKitAdapter {
  isAvailable(): Promise<boolean>;
  requestPermissions(): Promise<HealthKitPermissionResult>;
  queryIncrementalChanges(anchors: HealthKitAnchors): Promise<HealthKitIncrementalResult>;
  exportStrengthWorkout(
    session: Pick<
      SessionDetail,
      'id' | 'title' | 'startedAt' | 'endedAt' | 'durationSec' | 'totalVolumeKg'
    >
  ): Promise<HealthKitExportResult>;
}

/**
 * Default adapter for environments without native HealthKit bindings (Linux VM,
 * Expo Go, iOS Simulator without native plugin). Native dev-client bridges can
 * be injected into `HealthKitSyncCoordinator` in M7/macOS builds.
 */
export function createUnavailableHealthKitAdapter(): HealthKitAdapter {
  return {
    async isAvailable() {
      return false;
    },
    async requestPermissions() {
      return {
        granted: false,
        readGranted: false,
        writeGranted: false,
        status: 'unavailable',
      };
    },
    async queryIncrementalChanges(anchors) {
      return {
        cardioWorkouts: [],
        bodySamples: [],
        nextAnchors: { ...anchors },
      };
    },
    async exportStrengthWorkout() {
      return {
        exported: false,
        reason: 'HealthKit 仅在已签名的 iOS 真机 Dev Client / TestFlight 版本可用',
      };
    },
  };
}

export function createMockHealthKitAdapter(
  fixtures: Partial<{
    available: boolean;
    permissionResult: HealthKitPermissionResult;
    incrementalResult: HealthKitIncrementalResult;
    exportResult: HealthKitExportResult;
  }> = {}
): HealthKitAdapter {
  return {
    async isAvailable() {
      return fixtures.available ?? true;
    },
    async requestPermissions() {
      return (
        fixtures.permissionResult ?? {
          granted: true,
          readGranted: true,
          writeGranted: true,
          status: 'granted',
        }
      );
    },
    async queryIncrementalChanges(anchors) {
      return (
        fixtures.incrementalResult ?? {
          cardioWorkouts: [],
          bodySamples: [],
          nextAnchors: { ...anchors },
        }
      );
    },
    async exportStrengthWorkout() {
      return (
        fixtures.exportResult ?? {
          exported: true,
          exportedAt: new Date().toISOString(),
        }
      );
    },
  };
}

export interface HealthKitSyncOptions {
  force?: boolean;
  nowMs?: number;
}

export type HealthKitSyncRunResult =
  | { skipped: true; reason: 'unavailable' | 'throttled'; nextAllowedAtMs?: number }
  | { skipped: false; data: HealthKitIncrementalResult; anchors: HealthKitAnchors };

export function sanitizeHealthKitAnchors(raw: unknown): HealthKitAnchors {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const clean: HealthKitAnchors = {};
  for (const key of ANCHOR_KEYS) {
    const val = obj[key];
    if (typeof val === 'string') {
      clean[key] = val;
    }
  }
  return clean;
}

/**
 * Local idempotency markers preventing duplicate Apple HealthKit exports if
 * `markSessionHealthKitExported` API call fails offline after HealthKit write succeeds.
 */
export function getLocalHealthKitExportedAt(
  db: SqliteDatabase,
  sessionClientId: string
): string | null {
  const val = getSyncKv(db, `${SYNC_KV_KEYS.healthKitExportedPrefix}${sessionClientId}`);
  return val && val.trim().length > 0 ? val : null;
}

export function setLocalHealthKitExportedAt(
  db: SqliteDatabase,
  sessionClientId: string,
  exportedAtIso: string
): void {
  setSyncKv(db, `${SYNC_KV_KEYS.healthKitExportedPrefix}${sessionClientId}`, exportedAtIso);
}

/**
 * Coordinates HKQueryAnchor persistence in `sync_kv` and enforces the strict
 * >= 5-minute (`300_000 ms`) foreground sync throttle (including clock-skew protection).
 */
export class HealthKitSyncCoordinator {
  constructor(
    private readonly adapter: HealthKitAdapter,
    private readonly db: SqliteDatabase
  ) {}

  getAnchors(): HealthKitAnchors {
    const raw = getSyncKvJson<unknown>(this.db, SYNC_KV_KEYS.healthKitAnchors);
    return sanitizeHealthKitAnchors(raw);
  }

  setAnchors(anchors: HealthKitAnchors): void {
    setSyncKvJson(this.db, SYNC_KV_KEYS.healthKitAnchors, sanitizeHealthKitAnchors(anchors));
  }

  getLastForegroundSyncMs(): number | null {
    const raw = getSyncKv(this.db, SYNC_KV_KEYS.healthKitLastForegroundSyncMs);
    if (raw === null) return null;
    const trimmed = raw.trim();
    if (trimmed.length === 0) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  }

  hasExportedSession(sessionClientId: string): boolean {
    return getLocalHealthKitExportedAt(this.db, sessionClientId) !== null;
  }

  getExportedSessionAt(sessionClientId: string): string | null {
    return getLocalHealthKitExportedAt(this.db, sessionClientId);
  }

  markSessionExportedLocally(sessionClientId: string, exportedAtIso: string): void {
    setLocalHealthKitExportedAt(this.db, sessionClientId, exportedAtIso);
  }

  async runIncrementalSync(options: HealthKitSyncOptions = {}): Promise<HealthKitSyncRunResult> {
    const available = await this.adapter.isAvailable();
    if (!available) {
      return { skipped: true, reason: 'unavailable' };
    }

    const nowMs =
      options.nowMs !== undefined && Number.isFinite(options.nowMs) && options.nowMs >= 0
        ? Math.floor(options.nowMs)
        : Math.floor(Date.now());
    const lastMs = this.getLastForegroundSyncMs();
    if (!options.force && lastMs !== null) {
      // Guard against backwards clock skew as well as normal < 5-minute re-entry.
      const elapsedMs = nowMs - lastMs;
      if (elapsedMs >= 0 && elapsedMs < HEALTHKIT_FOREGROUND_THROTTLE_MS) {
        return {
          skipped: true,
          reason: 'throttled',
          nextAllowedAtMs: lastMs + HEALTHKIT_FOREGROUND_THROTTLE_MS,
        };
      }
    }

    const currentAnchors = this.getAnchors();
    const data = await this.adapter.queryIncrementalChanges(currentAnchors);
    const mergedAnchors = sanitizeHealthKitAnchors({
      ...currentAnchors,
      ...sanitizeHealthKitAnchors(data.nextAnchors),
    });

    this.db.withTransactionSync(() => {
      this.setAnchors(mergedAnchors);
      if (Number.isFinite(nowMs) && nowMs >= 0) {
        setSyncKv(this.db, SYNC_KV_KEYS.healthKitLastForegroundSyncMs, String(nowMs));
      }
    });

    return {
      skipped: false,
      data,
      anchors: mergedAnchors,
    };
  }
}
