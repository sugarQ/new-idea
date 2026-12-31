import {
  ANALYTICS_EVENT_NAMES,
  ANALYTICS_EVENT_PROPERTIES_SCHEMAS,
  AnalyticsEventInputSchema,
  type AnalyticsEventInput,
  type AnalyticsEventName,
} from '@forgestride/shared-types';

export type TelemetrySink = (event: AnalyticsEventInput) => void | Promise<void>;

export interface TrackEventResult {
  accepted: boolean;
  reason?: string;
}

/**
 * Canonical 39 forbidden PII / auth / HealthKit / location keys matching server
 * privacy boundaries (`docs/PRD.md` §5.3 & E2E security suite).
 */
export const FORBIDDEN_ANALYTICS_PII_KEYS: ReadonlyArray<string> = [
  'phone',
  'phoneE164',
  'phone_e164',
  'phoneHash',
  'phoneEncrypted',
  'appleSub',
  'apple_sub',
  'identityToken',
  'accessToken',
  'refreshToken',
  'password',
  'otp',
  'code',
  'hrSamples',
  'hr_samples',
  'avgHr',
  'avg_hr',
  'maxHr',
  'max_hr',
  'restingHr',
  'resting_hr',
  'hrv',
  'hrvSdnnMs',
  'hrv_sdnn_ms',
  'bodyMass',
  'weightKg',
  'weight_kg',
  'bodyFatPct',
  'body_fat_pct',
  'routePolyline',
  'route_polyline',
  'gps',
  'lat',
  'lon',
  'healthkitRaw',
  'externalId',
  'external_id',
  'nickname',
  'email',
];

const FORBIDDEN_ANALYTICS_KEY_SET = new Set(
  FORBIDDEN_ANALYTICS_PII_KEYS.map((k) => k.toLowerCase())
);
const FORBIDDEN_ANALYTICS_NORMALIZED_SET = new Set(
  FORBIDDEN_ANALYTICS_PII_KEYS.map((k) => k.toLowerCase().replace(/[_-]/g, ''))
);

const MIN_SUPPORTED_UTC_MS = Date.UTC(1970, 0, 1, 0, 0, 0, 0);
const MAX_SUPPORTED_UTC_MS = Date.UTC(2099, 11, 31, 23, 59, 59, 999);

const MAX_BUFFERED_EVENTS = 100;
const bufferedEvents: AnalyticsEventInput[] = [];
let activeSink: TelemetrySink | null = null;

function isForbiddenKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (FORBIDDEN_ANALYTICS_KEY_SET.has(lower)) return true;
  return FORBIDDEN_ANALYTICS_NORMALIZED_SET.has(lower.replace(/[_-]/g, ''));
}

function findForbiddenKey(value: unknown, ancestors = new WeakSet<object>(), depth = 0): string | null {
  if (!value || typeof value !== 'object' || depth > 8) return null;
  if (ancestors.has(value)) return null;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      for (const item of value) {
        const hit = findForbiddenKey(item, ancestors, depth + 1);
        if (hit) return hit;
      }
      return null;
    }
    const record = value as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      if (isForbiddenKey(key)) return key;
      const hit = findForbiddenKey(record[key], ancestors, depth + 1);
      if (hit) return hit;
    }
    return null;
  } finally {
    ancestors.delete(value);
  }
}

export function isAllowedAnalyticsEventName(value: string): value is AnalyticsEventName {
  return (ANALYTICS_EVENT_NAMES as readonly string[]).includes(value);
}

export function validateTelemetryEvent(
  event: unknown
): { ok: true; data: AnalyticsEventInput } | { ok: false; reason: string } {
  try {
    if (event && typeof event === 'object' && !Array.isArray(event)) {
      const rawProps = (event as { properties?: unknown }).properties;
      const forbiddenKey = findForbiddenKey(rawProps);
      if (forbiddenKey) {
        return {
          ok: false,
          reason: `Forbidden PII/HealthKit analytics property: ${forbiddenKey}`,
        };
      }
    }

    const parsed = AnalyticsEventInputSchema.safeParse(event);
    if (!parsed.success) {
      return {
        ok: false,
        reason: parsed.error.issues[0]?.message ?? 'Invalid analytics event payload',
      };
    }

    const occurredMs = Date.parse(parsed.data.occurredAt);
    if (
      !Number.isFinite(occurredMs) ||
      occurredMs < MIN_SUPPORTED_UTC_MS ||
      occurredMs > MAX_SUPPORTED_UTC_MS
    ) {
      return {
        ok: false,
        reason: 'Analytics event occurredAt timestamp is out of supported range (1970-2099 UTC)',
      };
    }

    const propSchema = ANALYTICS_EVENT_PROPERTIES_SCHEMAS[parsed.data.eventName];
    const propCheck = propSchema.safeParse(parsed.data.properties);
    if (!propCheck.success) {
      return {
        ok: false,
        reason: propCheck.error.issues[0]?.message ?? 'Invalid analytics event properties',
      };
    }

    const parsedForbiddenKey = findForbiddenKey(parsed.data.properties);
    if (parsedForbiddenKey) {
      return {
        ok: false,
        reason: `Forbidden PII/HealthKit analytics property: ${parsedForbiddenKey}`,
      };
    }

    return { ok: true, data: parsed.data };
  } catch (err) {
    const detail = safeErrorMessage(err, 'Unreadable analytics event property');
    return {
      ok: false,
      reason: `Invalid analytics event payload: ${detail}`,
    };
  }
}

export function setTelemetrySink(sink: TelemetrySink | null): void {
  activeSink = sink;
}

export function resetTelemetrySink(): void {
  activeSink = null;
}

export function getBufferedTelemetryEvents(): ReadonlyArray<AnalyticsEventInput> {
  return [...bufferedEvents];
}

export function clearBufferedTelemetryEvents(): void {
  bufferedEvents.length = 0;
}

/**
 * Closed-allowlist analytics emitter wired to the runtime batching API sink.
 * Rejects unknown event names, out-of-range timestamps, and free-string / PII properties.
 */
export function trackEvent(event: AnalyticsEventInput): TrackEventResult {
  const check = validateTelemetryEvent(event);
  if (!check.ok) {
    return { accepted: false, reason: check.reason };
  }

  bufferedEvents.push(check.data);
  if (bufferedEvents.length > MAX_BUFFERED_EVENTS) {
    bufferedEvents.splice(0, bufferedEvents.length - MAX_BUFFERED_EVENTS);
  }

  if (activeSink) {
    try {
      const maybePromise = activeSink(check.data);
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
        void (maybePromise as Promise<void>).catch(() => {
          // Swallow telemetry transport errors so UX never breaks.
        });
      }
    } catch {
      // Swallow synchronous sink errors so UX never breaks.
    }
  }

  return { accepted: true };
}

export function createApiTelemetrySink(
  postBatch: (events: AnalyticsEventInput[]) => Promise<unknown>
): TelemetrySink {
  return async (event) => {
    await postBatch([event]);
  };
}

export interface BatchingApiTelemetrySinkOptions {
  postBatch: (events: AnalyticsEventInput[]) => Promise<unknown>;
  hasAuthToken?: () => boolean | Promise<boolean>;
  isOnline?: () => boolean;
  maxQueueSize?: number;
  maxBatchSize?: number;
  flushIntervalMs?: number;
  maxRetries?: number;
  onError?: (err: unknown) => void;
}

export interface BatchingApiTelemetrySinkHandle {
  sink: TelemetrySink;
  flush: () => Promise<void>;
  clear: () => void;
  getPendingCount: () => number;
  dispose: () => void;
}

interface QueuedTelemetryEntry {
  event: AnalyticsEventInput;
  attempts: number;
}

function safeErrorMessage(err: unknown, fallback: string): string {
  try {
    if (err instanceof Error && typeof err.message === 'string') {
      return err.message;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

function shouldDropTelemetryError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  try {
    const maybeErr = err as {
      status?: unknown;
      code?: unknown;
    };
    if (maybeErr.code === 'AUTH_SUPERSEDED') {
      return true;
    }
    if (
      typeof maybeErr.status === 'number' &&
      maybeErr.status >= 400 &&
      maybeErr.status < 500 &&
      maybeErr.status !== 408 &&
      maybeErr.status !== 429
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function safeInvokeErrorCallback(onError: ((err: unknown) => void) | undefined, err: unknown): void {
  if (!onError) return;
  try {
    onError(err);
  } catch {
    // Telemetry error reporting must never break callers.
  }
}

function toFiniteInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max?: number
): number {
  const candidate =
    typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  const clampedMin = Math.max(min, candidate);
  return max !== undefined ? Math.min(max, clampedMin) : clampedMin;
}

/**
 * Bounded, single-flight batching sink for `POST /v1/analytics/events` (server max 50/batch).
 * Drops pre-login/unauthenticated events so a later account on the same device is never misattributed.
 */
export function createBatchingApiTelemetrySink(
  options: BatchingApiTelemetrySinkOptions
): BatchingApiTelemetrySinkHandle {
  const maxQueueSize = toFiniteInt(options.maxQueueSize, 100, 1);
  const maxBatchSize = toFiniteInt(options.maxBatchSize, 20, 1, 50);
  const flushIntervalMs = toFiniteInt(options.flushIntervalMs, 5_000, 0);
  const maxRetries = toFiniteInt(options.maxRetries, 2, 0);

  const queue: QueuedTelemetryEntry[] = [];
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFlushPromise: Promise<void> | null = null;
  let activeFlushPromiseGeneration = 0;
  let nextRetryAtMs = 0;
  let generation = 0;
  let disposed = false;

  const cancelTimer = (): void => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const scheduleFlush = (overrideDelayMs?: number): void => {
    if (disposed || flushTimer !== null || flushIntervalMs <= 0) {
      return;
    }
    const retryRemainingMs = Math.max(0, nextRetryAtMs - Date.now());
    const baseDelayMs = overrideDelayMs !== undefined ? overrideDelayMs : flushIntervalMs;
    const delayMs = Math.max(0, Math.trunc(Math.max(baseDelayMs, retryRemainingMs)));
    flushTimer = setTimeout(() => {
      flushTimer = null;
      void flush();
    }, delayMs);
    const timerHandle = flushTimer as unknown as { unref?: () => void } | null;
    if (timerHandle && typeof timerHandle.unref === 'function') {
      timerHandle.unref();
    }
  };

  const checkHasAuthToken = async (): Promise<boolean> => {
    if (!options.hasAuthToken) return true;
    try {
      return Boolean(await options.hasAuthToken());
    } catch {
      return false;
    }
  };

  const runFlushLoop = async (): Promise<void> => {
    cancelTimer();

    while (!disposed && queue.length > 0) {
      const retryRemainingMs = nextRetryAtMs - Date.now();
      if (retryRemainingMs > 0) {
        scheduleFlush(retryRemainingMs);
        return;
      }

      const startGeneration = generation;
      let online = true;
      if (options.isOnline) {
        try {
          online = Boolean(options.isOnline());
        } catch (err) {
          if (disposed || startGeneration !== generation) {
            return;
          }
          safeInvokeErrorCallback(options.onError, err);
          online = false;
        }
      }
      if (!online) {
        if (flushIntervalMs > 0 && !disposed && queue.length > 0) {
          scheduleFlush();
        }
        return;
      }

      const authenticated = await checkHasAuthToken();
      if (disposed || startGeneration !== generation) {
        return;
      }
      if (!authenticated) {
        // Drop pre-login / signed-out upload candidates so next user is never attributed.
        queue.length = 0;
        nextRetryAtMs = 0;
        return;
      }

      const batch = queue.splice(0, maxBatchSize);
      if (batch.length === 0) {
        return;
      }

      try {
        await options.postBatch(batch.map((entry) => entry.event));
        if (disposed || startGeneration !== generation) {
          return;
        }
        nextRetryAtMs = 0;
      } catch (err) {
        if (disposed || startGeneration !== generation) {
          return;
        }
        safeInvokeErrorCallback(options.onError, err);
        if (disposed || startGeneration !== generation) {
          return;
        }
        if (!shouldDropTelemetryError(err)) {
          const retryable = batch
            .map((entry) => ({ event: entry.event, attempts: entry.attempts + 1 }))
            .filter((entry) => entry.attempts <= maxRetries);
          if (retryable.length > 0) {
            queue.unshift(...retryable);
            if (queue.length > maxQueueSize) {
              queue.splice(0, queue.length - maxQueueSize);
            }
            if (flushIntervalMs > 0) {
              nextRetryAtMs = Date.now() + flushIntervalMs;
              scheduleFlush(flushIntervalMs);
            }
            return;
          }
        }
      }
    }
  };

  const flush = (): Promise<void> => {
    if (disposed) {
      return Promise.resolve();
    }
    if (activeFlushPromise) {
      const callerGeneration = generation;
      const awaitedGeneration = activeFlushPromiseGeneration;
      return activeFlushPromise.then(() => {
        if (
          !disposed &&
          generation === callerGeneration &&
          awaitedGeneration !== callerGeneration &&
          queue.length > 0 &&
          Date.now() >= nextRetryAtMs
        ) {
          return flush();
        }
      });
    }
    const startGen = generation;
    activeFlushPromiseGeneration = startGen;
    const promise = runFlushLoop()
      .catch((err) => {
        if (!disposed && startGen === generation) {
          safeInvokeErrorCallback(options.onError, err);
        }
      })
      .finally(() => {
        if (activeFlushPromise === promise) {
          activeFlushPromise = null;
        }
      });
    activeFlushPromise = promise;
    return promise;
  };

  const sink: TelemetrySink = (event) => {
    if (disposed) return;
    try {
      const check = validateTelemetryEvent(event);
      if (!check.ok) {
        return;
      }
      queue.push({ event: check.data, attempts: 0 });
      if (queue.length > maxQueueSize) {
        queue.splice(0, queue.length - maxQueueSize);
      }
      if (queue.length >= maxBatchSize && Date.now() >= nextRetryAtMs) {
        void flush();
      } else {
        scheduleFlush();
      }
    } catch (err) {
      if (!disposed) {
        safeInvokeErrorCallback(
          options.onError,
          new Error(safeErrorMessage(err, 'Unreadable analytics event property'))
        );
      }
    }
  };

  const clear = (): void => {
    generation += 1;
    nextRetryAtMs = 0;
    cancelTimer();
    queue.length = 0;
  };

  const dispose = (): void => {
    disposed = true;
    clear();
  };

  return {
    sink,
    flush,
    clear,
    getPendingCount: () => queue.length,
    dispose,
  };
}
