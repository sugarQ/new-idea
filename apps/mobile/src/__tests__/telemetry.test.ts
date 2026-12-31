import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_EVENT_NAMES, type AnalyticsEventInput } from '@forgestride/shared-types';
import {
  FORBIDDEN_ANALYTICS_PII_KEYS,
  clearBufferedTelemetryEvents,
  createApiTelemetrySink,
  createBatchingApiTelemetrySink,
  getBufferedTelemetryEvents,
  isAllowedAnalyticsEventName,
  resetTelemetrySink,
  setTelemetrySink,
  trackEvent,
  validateTelemetryEvent,
} from '@/services/telemetry';
import {
  addBreadcrumb,
  captureException,
  captureMessage,
  clearErrorMonitorBuffers,
  createConsoleErrorSink,
  getBreadcrumbs,
  getBufferedErrorReports,
  installGlobalErrorHandler,
  resetErrorMonitorSink,
  scrubSensitiveText,
  scrubSensitiveValue,
  setErrorMonitorSink,
} from '@/services/error-monitor';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

const SAMPLE_TS = '2026-12-31T10:00:00.000Z';

const ALL_11_EVENTS: ReadonlyArray<AnalyticsEventInput> = [
  {
    eventName: 'onboarding_completed',
    occurredAt: SAMPLE_TS,
    properties: { skipped_healthkit: false, has_physiology_profile: true },
  },
  {
    eventName: 'healthkit_permission_result',
    occurredAt: SAMPLE_TS,
    properties: { granted: true, status: 'granted', write_enabled: true },
  },
  {
    eventName: 'workout_started',
    occurredAt: SAMPLE_TS,
    properties: { type: 'strength', from_template: true, is_offline_created: false },
  },
  {
    eventName: 'workout_completed',
    occurredAt: SAMPLE_TS,
    properties: { type: 'strength', duration_min: 62.5, is_offline_created: false, pr_count: 2 },
  },
  {
    eventName: 'cardio_imported',
    occurredAt: SAMPLE_TS,
    properties: {
      source: 'fit_file',
      has_hr: true,
      has_gps: true,
      sport_subtype: 'run',
      is_duplicate: false,
      is_merged: false,
    },
  },
  {
    eventName: 'muscle_detail_opened',
    occurredAt: SAMPLE_TS,
    properties: { muscle_id: 'quads', view: 'combined' },
  },
  {
    eventName: 'interference_warning_viewed',
    occurredAt: SAMPLE_TS,
    properties: { rule_id: 'INT_01_LEG_HI_RUN', severity: 'danger', screen: 'today' },
  },
  {
    eventName: 'traceability_drawer_opened',
    occurredAt: SAMPLE_TS,
    properties: { metric_type: 'acwr', screen: 'load' },
  },
  {
    eventName: 'hexagon_card_viewed',
    occurredAt: SAMPLE_TS,
    properties: { is_provisional: true, unlocked_axes_count: 3, tier: 'silver' },
  },
  {
    eventName: 'poster_exported',
    occurredAt: SAMPLE_TS,
    properties: {
      poster_type: 'strength_session',
      skin: 'transparent_overlay',
      ratio: '3:4',
      watermark_enabled: true,
      text_color: 'lime',
      action: 'save',
    },
  },
  {
    eventName: 'body_nutrition_logged',
    occurredAt: SAMPLE_TS,
    properties: {
      has_weight: true,
      has_body_fat: false,
      has_protein_grams: true,
      protein_status: 'target',
      source: 'manual',
    },
  },
];

const FIVE_PII_STRINGS = [
  '13812345678',
  '+86 138 1234 5678',
  'athlete@example.com',
  '31.2304, 121.4737',
  'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123signature',
] as const;

describe('telemetry closed allowlist, validation & batching sink', () => {
  beforeEach(() => {
    clearBufferedTelemetryEvents();
    resetTelemetrySink();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearBufferedTelemetryEvents();
    resetTelemetrySink();
  });

  it('accepts all 11 PRD §5.3 analytics events including all cardio sources', () => {
    expect(ALL_11_EVENTS.map((e) => e.eventName)).toEqual([...ANALYTICS_EVENT_NAMES]);
    for (const ev of ALL_11_EVENTS) {
      expect(isAllowedAnalyticsEventName(ev.eventName)).toBe(true);
      const res = trackEvent(ev);
      expect(res.accepted).toBe(true);
    }
    expect(getBufferedTelemetryEvents()).toHaveLength(11);

    for (const source of ['fit_file', 'gpx_file', 'fit', 'gpx', 'manual', 'healthkit'] as const) {
      const res = validateTelemetryEvent({
        eventName: 'cardio_imported',
        occurredAt: SAMPLE_TS,
        properties: { source, has_hr: false, has_gps: false },
      });
      expect(res.ok).toBe(true);
    }
  });

  it('rejects unknown event names and out-of-range timestamps', () => {
    for (const badName of ['app_open', 'auth_completed', 'custom_debug_event']) {
      expect(isAllowedAnalyticsEventName(badName)).toBe(false);
      const res = validateTelemetryEvent({
        eventName: badName,
        occurredAt: SAMPLE_TS,
        properties: {},
      });
      expect(res.ok).toBe(false);
    }

    for (const badTs of [
      '1969-12-31T23:59:59.000Z',
      '2100-01-01T00:00:00.000Z',
      'not-a-timestamp',
    ]) {
      const res = validateTelemetryEvent({
        eventName: 'onboarding_completed',
        occurredAt: badTs,
        properties: {},
      });
      expect(res.ok).toBe(false);
    }

    expect(
      validateTelemetryEvent({
        eventName: 'onboarding_completed',
        occurredAt: '1970-01-01T00:00:00.000Z',
        properties: {},
      }).ok
    ).toBe(true);
    expect(
      validateTelemetryEvent({
        eventName: 'onboarding_completed',
        occurredAt: '2099-12-31T23:59:59.999Z',
        properties: {},
      }).ok
    ).toBe(true);
  });

  it('rejects all 39 forbidden PII/HealthKit keys and extra free-string PII values', () => {
    expect(FORBIDDEN_ANALYTICS_PII_KEYS).toHaveLength(39);

    for (const forbiddenKey of FORBIDDEN_ANALYTICS_PII_KEYS) {
      const res = trackEvent({
        eventName: 'workout_completed',
        occurredAt: SAMPLE_TS,
        properties: {
          type: 'strength',
          duration_min: 45,
          is_offline_created: false,
          pr_count: 1,
          [forbiddenKey]: 'leak',
        },
      } as unknown as AnalyticsEventInput);
      expect(res.accepted).toBe(false);
      expect(res.reason).toContain(forbiddenKey);
    }

    for (const pii of FIVE_PII_STRINGS) {
      const res = trackEvent({
        eventName: 'onboarding_completed',
        occurredAt: SAMPLE_TS,
        properties: {
          reason: pii,
        },
      } as unknown as AnalyticsEventInput);
      expect(res.accepted).toBe(false);
    }

    expect(getBufferedTelemetryEvents()).toHaveLength(0);
  });

  it('caps the local buffered telemetry ring buffer at 100 events (drop oldest)', () => {
    for (let i = 0; i < 125; i += 1) {
      const res = trackEvent({
        eventName: 'workout_completed',
        occurredAt: SAMPLE_TS,
        properties: {
          type: 'strength',
          duration_min: i,
          is_offline_created: false,
          pr_count: 0,
        },
      });
      expect(res.accepted).toBe(true);
    }
    const buf = getBufferedTelemetryEvents();
    expect(buf).toHaveLength(100);
    expect((buf[0]?.properties as { duration_min: number }).duration_min).toBe(25);
    expect((buf[99]?.properties as { duration_min: number }).duration_min).toBe(124);
  });

  it('keeps legacy createApiTelemetrySink working and swallows sync/async sink errors', async () => {
    const postBatch = vi.fn().mockResolvedValue({ accepted: 1 });
    setTelemetrySink(createApiTelemetrySink(postBatch));
    expect(trackEvent(ALL_11_EVENTS[0]!).accepted).toBe(true);
    expect(postBatch).toHaveBeenCalledTimes(1);
    expect(postBatch).toHaveBeenCalledWith([ALL_11_EVENTS[0]]);

    setTelemetrySink(() => {
      throw new Error('sync boom');
    });
    expect(() => trackEvent(ALL_11_EVENTS[1]!)).not.toThrow();

    setTelemetrySink(async () => {
      throw new Error('async boom');
    });
    expect(() => trackEvent(ALL_11_EVENTS[2]!)).not.toThrow();
    await Promise.resolve();
  });

  it('chunks batches to <= 50, flushes immediately at maxBatchSize, and debounces partial batches', async () => {
    vi.useFakeTimers();
    const sentSizes: number[] = [];
    const postBatch = vi.fn(async (events: AnalyticsEventInput[]) => {
      sentSizes.push(events.length);
      return { accepted: events.length };
    });

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      maxBatchSize: 99, // clamped to 50
      maxQueueSize: 120,
      flushIntervalMs: 3_000,
    });

    // Enqueue 3 events -> debounced timer, not flushed yet
    for (let i = 0; i < 3; i += 1) {
      handle.sink(ALL_11_EVENTS[0]!);
    }
    expect(postBatch).not.toHaveBeenCalled();
    expect(handle.getPendingCount()).toBe(3);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(sentSizes).toEqual([3]);
    expect(handle.getPendingCount()).toBe(0);

    // Enqueue 55 events -> first 50 flush immediately, remaining 5 flush on timer
    sentSizes.length = 0;
    for (let i = 0; i < 55; i += 1) {
      handle.sink({
        eventName: 'workout_completed',
        occurredAt: SAMPLE_TS,
        properties: { type: 'cardio', duration_min: i, is_offline_created: false, pr_count: 0 },
      });
    }
    await vi.runAllTimersAsync();
    expect(sentSizes.every((n) => n >= 1 && n <= 50)).toBe(true);
    expect(sentSizes.reduce((a, b) => a + b, 0)).toBe(55);
    expect(sentSizes[0]).toBe(50);
    expect(sentSizes[1]).toBe(5);
    handle.dispose();
  });

  it('bounds the batching queue by dropping oldest events on overflow', async () => {
    const received: number[] = [];
    const handle = createBatchingApiTelemetrySink({
      postBatch: async (events) => {
        received.push(...events.map((e) => (e.properties as { duration_min: number }).duration_min));
      },
      maxQueueSize: 5,
      maxBatchSize: 10,
      flushIntervalMs: 0,
    });

    for (let i = 0; i < 8; i += 1) {
      handle.sink({
        eventName: 'workout_completed',
        occurredAt: SAMPLE_TS,
        properties: { type: 'strength', duration_min: i, is_offline_created: false, pr_count: 0 },
      });
    }
    expect(handle.getPendingCount()).toBe(5);
    await handle.flush();
    expect(received).toEqual([3, 4, 5, 6, 7]);
    handle.dispose();
  });

  it('retries transient 5xx/network/429 up to maxRetries and drops 4xx / AUTH_SUPERSEDED immediately', async () => {
    const onError = vi.fn();
    let attempts = 0;
    const handle5xx = createBatchingApiTelemetrySink({
      postBatch: async () => {
        attempts += 1;
        if (attempts <= 2) {
          const err = Object.assign(new Error('server down'), { status: 503 });
          throw err;
        }
        return { accepted: 1 };
      },
      maxRetries: 2,
      flushIntervalMs: 0,
      onError,
    });

    handle5xx.sink(ALL_11_EVENTS[0]!);
    await handle5xx.flush();
    expect(attempts).toBe(1);
    expect(handle5xx.getPendingCount()).toBe(1);

    await handle5xx.flush();
    expect(attempts).toBe(2);
    expect(handle5xx.getPendingCount()).toBe(1);

    await handle5xx.flush();
    expect(attempts).toBe(3);
    expect(handle5xx.getPendingCount()).toBe(0);
    expect(onError).toHaveBeenCalledTimes(2);
    handle5xx.dispose();

    // Exceed maxRetries -> dropped after 1 + maxRetries attempts
    let alwaysFailAttempts = 0;
    const handleTimeout = createBatchingApiTelemetrySink({
      postBatch: async () => {
        alwaysFailAttempts += 1;
        throw Object.assign(new Error('rate limited'), { status: 429 });
      },
      maxRetries: 1,
      flushIntervalMs: 0,
    });
    handleTimeout.sink(ALL_11_EVENTS[0]!);
    await handleTimeout.flush();
    expect(handleTimeout.getPendingCount()).toBe(1);
    await handleTimeout.flush();
    expect(alwaysFailAttempts).toBe(2);
    expect(handleTimeout.getPendingCount()).toBe(0);
    handleTimeout.dispose();

    // Non-retryable 4xx & AUTH_SUPERSEDED -> dropped on first failure
    for (const err of [
      Object.assign(new Error('bad request'), { status: 400 }),
      Object.assign(new Error('unauthorized'), { status: 401 }),
      Object.assign(new Error('forbidden'), { status: 403 }),
      Object.assign(new Error('unprocessable'), { status: 422 }),
      Object.assign(new Error('superseded'), { code: 'AUTH_SUPERSEDED' }),
    ]) {
      let calls = 0;
      const h = createBatchingApiTelemetrySink({
        postBatch: async () => {
          calls += 1;
          throw err;
        },
        maxRetries: 3,
        flushIntervalMs: 0,
      });
      h.sink(ALL_11_EVENTS[0]!);
      await h.flush();
      expect(calls).toBe(1);
      expect(h.getPendingCount()).toBe(0);
      h.dispose();
    }
  });

  it('drops pre-login events when hasAuthToken is false, respects isOnline, and clears cleanly on logout/dispose', async () => {
    vi.useFakeTimers();
    let authed = false;
    let online = true;
    const postBatch = vi.fn().mockResolvedValue({ accepted: 1 });

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      hasAuthToken: async () => authed,
      isOnline: () => online,
      maxBatchSize: 10,
      flushIntervalMs: 1_000,
    });

    // Unauthenticated event must NOT call postBatch and must be dropped so next user is never attributed
    handle.sink(ALL_11_EVENTS[0]!);
    await handle.flush();
    expect(postBatch).not.toHaveBeenCalled();
    expect(handle.getPendingCount()).toBe(0);

    // User logs in now; previous pre-login event must NOT flush
    authed = true;
    await handle.flush();
    expect(postBatch).not.toHaveBeenCalled();

    // Offline event stays queued until online
    online = false;
    handle.sink(ALL_11_EVENTS[1]!);
    await handle.flush();
    expect(postBatch).not.toHaveBeenCalled();
    expect(handle.getPendingCount()).toBe(1);

    // clear() drops pending events (logout / account switch)
    handle.clear();
    expect(handle.getPendingCount()).toBe(0);

    // Dispose cancels pending timers without firing HTTP calls
    online = true;
    handle.sink(ALL_11_EVENTS[2]!);
    handle.dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(postBatch).not.toHaveBeenCalled();
    expect(handle.getPendingCount()).toBe(0);
  });

  it('does not requeue an in-flight batch after clear() is called during logout/account switch', async () => {
    let markStarted!: () => void;
    const postBatchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let rejectFlush!: (err: unknown) => void;
    const postBatch = vi.fn(() => {
      markStarted();
      return new Promise((_, reject) => {
        rejectFlush = reject;
      });
    });

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      hasAuthToken: () => true,
      maxRetries: 2,
      flushIntervalMs: 0,
    });

    handle.sink(ALL_11_EVENTS[0]!);
    const inflight = handle.flush();
    await postBatchStarted;
    expect(postBatch).toHaveBeenCalledTimes(1);

    // User switches accounts mid-flight
    handle.clear();
    rejectFlush(new Error('network reset'));
    await inflight;
    expect(handle.getPendingCount()).toBe(0);
    handle.dispose();
  });

  it('falls back to finite defaults when sink options are NaN or Infinity', async () => {
    vi.useFakeTimers();
    const sentSizes: number[] = [];
    const postBatch = vi.fn(async (events: AnalyticsEventInput[]) => {
      sentSizes.push(events.length);
      return { accepted: events.length };
    });

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      maxQueueSize: Number.NaN,
      maxBatchSize: Number.NaN,
      flushIntervalMs: Number.NaN,
      maxRetries: Number.NaN,
    });

    // Enqueue 150 events: maxQueueSize falls back to 100 (bounded!), maxBatchSize to 20 (not deadlocked!)
    for (let i = 0; i < 150; i += 1) {
      handle.sink(ALL_11_EVENTS[0]!);
    }
    await vi.runAllTimersAsync();
    expect(postBatch).toHaveBeenCalled();
    expect(sentSizes.every((n) => n >= 1 && n <= 20)).toBe(true);
    expect(handle.getPendingCount()).toBe(0);
    handle.dispose();

    // Infinite maxQueueSize falls back to 100; NaN flushIntervalMs falls back to 5_000 (not 0ms)
    const callsAfter30ms = vi.fn().mockResolvedValue({ accepted: 1 });
    const infHandle = createBatchingApiTelemetrySink({
      postBatch: callsAfter30ms,
      maxQueueSize: Number.POSITIVE_INFINITY,
      maxBatchSize: 50,
      flushIntervalMs: Number.NaN,
      maxRetries: Number.POSITIVE_INFINITY,
    });
    infHandle.sink(ALL_11_EVENTS[0]!);
    await vi.advanceTimersByTimeAsync(30);
    expect(callsAfter30ms).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(callsAfter30ms).toHaveBeenCalledTimes(1);
    infHandle.dispose();

    // NaN maxRetries falls back to 2 (does not silently disable retries)
    let retryAttempts = 0;
    const retryHandle = createBatchingApiTelemetrySink({
      postBatch: async () => {
        retryAttempts += 1;
        if (retryAttempts <= 2) {
          throw Object.assign(new Error('temp fail'), { status: 503 });
        }
      },
      flushIntervalMs: 0,
      maxRetries: Number.NaN,
    });
    retryHandle.sink(ALL_11_EVENTS[0]!);
    await retryHandle.flush();
    expect(retryAttempts).toBe(1);
    expect(retryHandle.getPendingCount()).toBe(1);
    await retryHandle.flush();
    expect(retryAttempts).toBe(2);
    expect(retryHandle.getPendingCount()).toBe(1);
    await retryHandle.flush();
    expect(retryAttempts).toBe(3);
    expect(retryHandle.getPendingCount()).toBe(0);
    retryHandle.dispose();
  });

  it('does not allow maxBatchSize trigger to bypass retry backoff after a retryable failure', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const postBatch = vi.fn(async () => {
      attempts += 1;
      throw Object.assign(new Error('service unavailable'), { status: 503 });
    });

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      maxBatchSize: 50,
      maxQueueSize: 100,
      flushIntervalMs: 60_000,
      maxRetries: 2,
    });

    for (let i = 0; i < 50; i += 1) {
      handle.sink(ALL_11_EVENTS[0]!);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    expect(handle.getPendingCount()).toBe(50);

    // Enqueue 2 more events immediately: must NOT bypass the 60s retry backoff
    handle.sink(ALL_11_EVENTS[1]!);
    handle.sink(ALL_11_EVENTS[2]!);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(attempts).toBe(1);
    expect(handle.getPendingCount()).toBe(52);

    // Manual flush during backoff must also wait until backoff expires
    await handle.flush();
    expect(attempts).toBe(1);

    // Once flushIntervalMs elapses, retry executes
    await vi.advanceTimersByTimeAsync(59_000);
    expect(attempts).toBe(2);
    handle.dispose();
  });

  it('reschedules offline queued events and flushes automatically when connectivity returns', async () => {
    vi.useFakeTimers();
    let online = false;
    const postBatch = vi.fn().mockResolvedValue({ accepted: 1 });

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      isOnline: () => online,
      hasAuthToken: () => true,
      flushIntervalMs: 30,
      maxBatchSize: 10,
    });

    handle.sink(ALL_11_EVENTS[0]!);
    await vi.advanceTimersByTimeAsync(60);
    expect(postBatch).not.toHaveBeenCalled();
    expect(handle.getPendingCount()).toBe(1);

    online = true;
    await vi.advanceTimersByTimeAsync(60);
    expect(postBatch).toHaveBeenCalledTimes(1);
    expect(handle.getPendingCount()).toBe(0);
    handle.dispose();
  });

  it('returns { ok: false } instead of throwing when properties contain a throwing getter', () => {
    const hostileProps = Object.defineProperty({}, 'boom', {
      enumerable: true,
      get() {
        throw new Error('getter boom');
      },
    });
    const res = validateTelemetryEvent({
      eventName: 'onboarding_completed',
      occurredAt: SAMPLE_TS,
      properties: hostileProps,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toContain('getter boom');
    }
  });

  it('never throws on getters throwing a revoked Proxy or an Error with a throwing message getter', async () => {
    const { proxy: revokedErr, revoke } = Proxy.revocable({}, {});
    revoke();
    const throwingMsgErr = new Error('hidden');
    Object.defineProperty(throwingMsgErr, 'message', {
      get() {
        throw new Error('inner message boom');
      },
    });

    const makeHostileEvent = (errToThrow: unknown) =>
      ({
        eventName: 'onboarding_completed',
        occurredAt: SAMPLE_TS,
        properties: Object.defineProperty({}, 'trap', {
          enumerable: true,
          get() {
            throw errToThrow;
          },
        }),
      }) as unknown as AnalyticsEventInput;

    const r1 = validateTelemetryEvent(makeHostileEvent(revokedErr));
    expect(r1.ok).toBe(false);
    if (!r1.ok) {
      expect(r1.reason).toContain('Unreadable analytics event property');
    }

    const r2 = validateTelemetryEvent(makeHostileEvent(throwingMsgErr));
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.reason).toContain('Unreadable analytics event property');
    }

    const postBatch = vi.fn(async () => {
      throw revokedErr;
    });
    const onError = vi.fn();
    const handle = createBatchingApiTelemetrySink({
      postBatch,
      hasAuthToken: () => true,
      maxRetries: 0,
      flushIntervalMs: 0,
      onError,
    });
    expect(() => handle.sink(makeHostileEvent(revokedErr))).not.toThrow();
    expect(() => handle.sink(makeHostileEvent(throwingMsgErr))).not.toThrow();
    expect(handle.getPendingCount()).toBe(0);

    handle.sink(ALL_11_EVENTS[0]!);
    await expect(handle.flush()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(handle.getPendingCount()).toBe(0);
    handle.dispose();
  });

  it('suppresses stale onError after clear() and chains manual flush() across generation changes', async () => {
    let markStarted!: () => void;
    const postBatchStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let rejectFirst!: (err: unknown) => void;
    const sentEvents: AnalyticsEventInput[] = [];
    let callIdx = 0;
    const postBatch = vi.fn((events: AnalyticsEventInput[]) => {
      callIdx += 1;
      if (callIdx === 1) {
        markStarted();
        return new Promise((_, reject) => {
          rejectFirst = reject;
        });
      }
      sentEvents.push(...events);
      return Promise.resolve({ accepted: events.length });
    });
    const onError = vi.fn();

    const handle = createBatchingApiTelemetrySink({
      postBatch,
      hasAuthToken: () => true,
      maxRetries: 2,
      flushIntervalMs: 0,
      onError,
    });

    // User A starts an in-flight batch.
    handle.sink(ALL_11_EVENTS[0]!);
    const inflightA = handle.flush();
    await postBatchStarted;
    expect(postBatch).toHaveBeenCalledTimes(1);

    // Account switch / logout clears batcher while User A's request is pending.
    handle.clear();

    // User B enqueues an event and calls flush() manually while User A's request is still hanging.
    handle.sink(ALL_11_EVENTS[1]!);
    const flushB = handle.flush();

    // User A's stale request fails with 503: must NOT invoke onError or requeue User A's event,
    // and User B's flush waiter must chain and deliver User B's event.
    rejectFirst(Object.assign(new Error('User A stale 503'), { status: 503 }));
    await inflightA;
    await flushB;

    expect(onError).not.toHaveBeenCalled();
    expect(postBatch).toHaveBeenCalledTimes(2);
    expect(sentEvents.map((e) => e.eventName)).toEqual(['healthkit_permission_result']);
    expect(handle.getPendingCount()).toBe(0);
    handle.dispose();
  });
});

describe('error-monitor PII/HealthKit scrubbing, safety & global handler', () => {
  beforeEach(() => {
    clearErrorMonitorBuffers();
    resetErrorMonitorSink();
  });

  afterEach(() => {
    clearErrorMonitorBuffers();
    resetErrorMonitorSink();
    delete (globalThis as { ErrorUtils?: unknown }).ErrorUtils;
  });

  it('redacts all 39 forbidden keys and secret keys recursively without matching benign substrings', () => {
    const extra: Record<string, unknown> = {
      barcode: '123456789012',
      stage: 'sync',
      nested: {
        authorization: 'Bearer secret-value',
        cookie: 'session=abc',
        access_token: 'tok',
        refresh_token: 'rtok',
        id_token: 'itok',
        api_key: 'k',
        apikey: 'k2',
        client_secret: 'cs',
        dsn: 'https://key@sentry.example/1',
        password: 'pw',
        passwd: 'pw2',
        secret: 'shh',
        bearer: 'raw-bearer',
      },
    };
    for (const key of FORBIDDEN_ANALYTICS_PII_KEYS) {
      extra[key] = { sensitive: true };
    }

    const report = captureException(new Error('boom'), { extra });
    expect(report.extra.barcode).toBe('123456789012');
    expect(report.extra.stage).toBe('sync');
    for (const key of FORBIDDEN_ANALYTICS_PII_KEYS) {
      expect(report.extra[key]).toBe('[REDACTED]');
    }
    const nested = report.extra.nested as Record<string, unknown>;
    for (const val of Object.values(nested)) {
      expect(val).toBe('[REDACTED]');
    }
  });

  it('scrubs all 5 PII string classes and Bearer tokens across message, stack, breadcrumbs, tags, and extra', () => {
    const combined = [
      'cn=13812345678',
      'e164=+86 138 1234 5678',
      'mail=athlete@example.com',
      'loc=31.2304, 121.4737',
      'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123signature',
      'hdr=Bearer my.secret.token_123',
    ].join(' | ');

    const scrubbed = scrubSensitiveText(combined);
    for (const pii of FIVE_PII_STRINGS) {
      expect(scrubbed).not.toContain(pii);
    }
    expect(scrubbed).not.toContain('my.secret.token_123');
    expect(scrubbed).toContain('[REDACTED_PHONE]');
    expect(scrubbed).toContain('[REDACTED_EMAIL]');
    expect(scrubbed).toContain('[REDACTED_GPS]');
    expect(scrubbed).toContain('[REDACTED_JWT]');
    expect(scrubbed).toContain('Bearer [REDACTED]');

    addBreadcrumb({
      category: 'net',
      message: combined,
      data: { detail: combined, phone: '13812345678' },
    });
    const err = new Error(combined);
    err.stack = `Error: ${combined}\n    at foo (file.ts:1:1)`;
    const report = captureException(err, {
      tags: { info: combined, email: 'athlete@example.com' },
      extra: { detail: combined },
    });

    const serialized = JSON.stringify(report);
    for (const pii of FIVE_PII_STRINGS) {
      expect(serialized).not.toContain(pii);
    }
    expect(serialized).not.toContain('my.secret.token_123');
    expect(getBreadcrumbs()).toHaveLength(1);
    expect(report.tags.email).toBe('[REDACTED]');
  });

  it('handles circular references safely while preserving shared non-circular DAG siblings', () => {
    const shared = { ok: 'yes' };
    const payload: Record<string, unknown> = { a: shared, b: shared };
    payload.self = payload;

    const scrubbed = scrubSensitiveValue(payload) as Record<string, unknown>;
    expect(scrubbed.a).toEqual({ ok: 'yes' });
    expect(scrubbed.b).toEqual({ ok: 'yes' });
    expect(scrubbed.self).toBe('[CIRCULAR]');
  });

  it('strips prototype-pollution keys without mutating Object.prototype', () => {
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"polluted":true},"safe":"ok"}'
    ) as Record<string, unknown>;
    const scrubbed = scrubSensitiveValue(malicious) as Record<string, unknown>;
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(scrubbed, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(scrubbed, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(scrubbed, 'prototype')).toBe(false);
    expect(scrubbed.safe).toBe('ok');
  });

  it('enforces depth, report buffer (50), and breadcrumb buffer (50) bounds', () => {
    let deep: Record<string, unknown> = { leaf: 'end' };
    for (let i = 0; i < 12; i += 1) {
      deep = { child: deep };
    }
    const scrubbed = scrubSensitiveValue(deep);
    expect(JSON.stringify(scrubbed)).toContain('[MAX_DEPTH]');

    for (let i = 0; i < 65; i += 1) {
      addBreadcrumb({ category: 'step', message: `crumb-${i}` });
      captureMessage(`msg-${i}`, i % 2 === 0 ? 'info' : 'warning');
    }
    expect(getBreadcrumbs()).toHaveLength(50);
    expect(getBreadcrumbs()[0]?.message).toBe('crumb-15');
    expect(getBufferedErrorReports()).toHaveLength(50);
    expect(getBufferedErrorReports()[0]?.message).toBe('msg-15');
  });

  it('isolates sink failures and formats console sink output safely', async () => {
    const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn() };
    setErrorMonitorSink(createConsoleErrorSink(logger));
    captureMessage('hello', 'info');
    captureMessage('careful', 'warning');
    captureException('non-error-value');
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);

    setErrorMonitorSink(() => {
      throw new Error('sink sync failure');
    });
    expect(() => captureException(new Error('outer'))).not.toThrow();

    setErrorMonitorSink(async () => {
      throw new Error('sink async failure');
    });
    expect(() => captureMessage('outer-async')).not.toThrow();
    await Promise.resolve();
  });

  it('installs ErrorUtils global handler safely (no-op in Node, chains & restores when present)', () => {
    // Node environment without ErrorUtils
    const noopUninstall = installGlobalErrorHandler();
    expect(() => noopUninstall()).not.toThrow();

    const prevHandler = vi.fn();
    let currentHandler: ((err: unknown, isFatal?: boolean) => void) | undefined = prevHandler;
    (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
      getGlobalHandler: () => currentHandler,
      setGlobalHandler: (h: (err: unknown, isFatal?: boolean) => void) => {
        currentHandler = h;
      },
    };

    const sink = vi.fn();
    setErrorMonitorSink(sink);
    const uninstall = installGlobalErrorHandler();
    expect(currentHandler).not.toBe(prevHandler);

    const boom = new Error('fatal 13812345678');
    currentHandler?.(boom, true);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(sink.mock.calls[0]?.[0].message).not.toContain('13812345678');
    expect(prevHandler).toHaveBeenCalledWith(boom, true);

    uninstall();
    expect(currentHandler).toBe(prevHandler);
  });

  it('scrubs adversarial dotted/hyphenated strings linearly without ReDoS (< 50 ms each)', () => {
    const adversarial = [
      '+1' + '-2'.repeat(8_000),
      'a.'.repeat(7_990) + 'a@' + 'b.'.repeat(100) + '!',
      'a.b.c.'.repeat(2_500),
      'a'.repeat(500) + '@' + 'b.'.repeat(7_500) + '!',
      'error at ' + 'user.name.'.repeat(500) + ' failed',
      'a.b.c.'.repeat(16_000),
      'a.@'.repeat(5_000),
      'a'.repeat(1_000) + '@' + 'b.'.repeat(49_000) + '!',
    ];
    for (const input of adversarial) {
      const start = performance.now();
      const out = scrubSensitiveText(input);
      const elapsedMs = performance.now() - start;
      expect(typeof out).toBe('string');
      expect(elapsedMs).toBeLessThan(50);
    }
  });

  it('scrubs trailing PII after 16 KB and >256 KB Bearer prefixes with zero partial leakage', () => {
    for (const pii of FIVE_PII_STRINGS) {
      const prefixLen = 16_000 - Math.floor(pii.length / 2);
      const input16k = 'Bearer ' + 'A'.repeat(prefixLen - 8) + ' ' + pii;
      const out16k = scrubSensitiveText(input16k);
      expect(out16k).not.toContain(pii.slice(0, Math.min(8, pii.length)));
      expect(out16k).toContain('Bearer [REDACTED]');

      const input300k = 'Bearer ' + 'A'.repeat(300_000) + ' ' + pii;
      const out300k = scrubSensitiveText(input300k);
      expect(out300k).not.toContain(pii.slice(0, Math.min(8, pii.length)));
      expect(out300k).toContain('Bearer [REDACTED]');
    }
  });

  it('never throws on hostile getters, revoked Proxy, null-proto tags, or non-string captureMessage', () => {
    const throwingMsgObj = Object.defineProperty({}, 'message', {
      enumerable: true,
      get() {
        throw new Error('message getter exploded');
      },
    });
    const throwingNameErr = new Error('safe');
    Object.defineProperty(throwingNameErr, 'name', {
      get() {
        throw new Error('name boom');
      },
    });
    const throwingExtra = Object.defineProperty({}, 'bad', {
      enumerable: true,
      get() {
        throw new Error('extra getter exploded');
      },
    });
    const throwingTags = Object.defineProperty({}, 't', {
      enumerable: true,
      get() {
        throw new Error('tag getter exploded');
      },
    });
    const { proxy: revokedProxy, revoke } = Proxy.revocable({ secret: '13812345678' }, {});
    revoke();

    expect(() => captureException(throwingMsgObj)).not.toThrow();
    expect(() => captureException(throwingNameErr)).not.toThrow();
    expect(() => captureException(new Error('x'), { extra: throwingExtra })).not.toThrow();
    expect(() => captureException(revokedProxy)).not.toThrow();
    expect(() => captureException(new Error('x'), { extra: { r: revokedProxy } })).not.toThrow();
    expect(() =>
      captureException(new Error('x'), { tags: { x: Object.create(null) } })
    ).not.toThrow();
    expect(() =>
      captureException(new Error('x'), {
        tags: {
          x: {
            toString() {
              throw new Error('toString exploded');
            },
          },
        },
      })
    ).not.toThrow();
    expect(() => captureException(new Error('x'), { tags: throwingTags })).not.toThrow();

    const msgReport = captureMessage(13812345678 as unknown as string);
    expect(msgReport.message).toBe('[REDACTED_PHONE]');
  });

  it('scrubs boxed primitives, URL credentials, Map/Set, and redacts binary buffers safely', () => {
    // eslint-disable-next-line no-new-wrappers
    expect(scrubSensitiveValue(new String('13812345678'))).toBe('[REDACTED_PHONE]');
    // eslint-disable-next-line no-new-wrappers
    expect(scrubSensitiveValue(new Number(42))).toBe(42);
    // eslint-disable-next-line no-new-wrappers
    expect(scrubSensitiveValue(new Boolean(true))).toBe(true);
    expect(scrubSensitiveValue(new Uint8Array([1, 2, 3]))).toBe('[BINARY_DATA]');
    expect(scrubSensitiveValue(new ArrayBuffer(8))).toBe('[BINARY_DATA]');

    const url = new URL('https://alice:hunter2@api.example.com/v1?access_token=tok123&ok=1');
    const safeUrl = String(scrubSensitiveValue(url));
    expect(safeUrl).not.toContain('hunter2');
    expect(safeUrl).not.toContain('tok123');
    expect(safeUrl).toContain('ok=1');

    const map = new Map<unknown, unknown>([
      ['phone', '13812345678'],
      ['note', 'mail athlete@example.com'],
    ]);
    expect(scrubSensitiveValue(map)).toEqual({
      phone: '[REDACTED]',
      note: 'mail [REDACTED_EMAIL]',
    });

    const set = new Set<unknown>(['13812345678', 'ok']);
    expect(scrubSensitiveValue(set)).toEqual(['[REDACTED_PHONE]', 'ok']);
  });

  it('redacts expanded secret keys (incl. dotted keys) and PII text patterns while sparing benign keys', () => {
    const secretPayload: Record<string, unknown> = {
      X_REFRESH_TOKEN: 'rtok',
      x_access_token: 'atok',
      x_id_token: 'itok',
      'proxy-authorization': 'Basic dXNlcjpwYXNz',
      'h.r.v': 70,
      body_weight_kg: 75,
      home_lat: 31.2304,
      home_lon: 121.4737,
      user_lat: 31.2,
      user_lon: 121.4,
      gps_lat: 31.2,
      gps_lon: 121.4,
      latitude: 31.2,
      longitude: 121.4,
      start_lat: 31.2,
      start_lon: 121.4,
      end_lat: 31.2,
      end_lon: 121.4,
      weight_kg: 75,
      barcode: '123456789012',
      countryCode: 'CN',
      errorCode: 'E_TIMEOUT',
      statusCode: 503,
      muscle_id: 'quads',
      duration_min: 45,
      postcode: '200001',
      decoder: 'fit',
    };
    const scrubbed = scrubSensitiveValue(secretPayload) as Record<string, unknown>;
    for (const k of [
      'X_REFRESH_TOKEN',
      'x_access_token',
      'x_id_token',
      'proxy-authorization',
      'h.r.v',
      'body_weight_kg',
      'home_lat',
      'home_lon',
      'user_lat',
      'user_lon',
      'gps_lat',
      'gps_lon',
      'latitude',
      'longitude',
      'start_lat',
      'start_lon',
      'end_lat',
      'end_lon',
      'weight_kg',
    ]) {
      expect(scrubbed[k]).toBe('[REDACTED]');
    }
    expect(scrubbed.barcode).toBe('123456789012');
    expect(scrubbed.countryCode).toBe('CN');
    expect(scrubbed.errorCode).toBe('E_TIMEOUT');
    expect(scrubbed.statusCode).toBe(503);
    expect(scrubbed.muscle_id).toBe('quads');
    expect(scrubbed.duration_min).toBe(45);
    expect(scrubbed.postcode).toBe('200001');
    expect(scrubbed.decoder).toBe('fit');

    expect(scrubSensitiveText('+1 (415) 555-2671')).toBe('[REDACTED_PHONE]');
    expect(scrubSensitiveText('138-1234-5678')).toBe('[REDACTED_PHONE]');
    expect(scrubSensitiveText('138 1234 5678')).toBe('[REDACTED_PHONE]');
    expect(scrubSensitiveText('lat=31.2304 lon=121.4737')).toBe('[REDACTED_GPS]');
    expect(scrubSensitiveText('Bearer tok:secret123')).toBe('Bearer [REDACTED]');
    expect(scrubSensitiveText('Authorization: Basic dXNlcjpzZWNyZXQ=')).toBe(
      'Authorization: Basic [REDACTED]'
    );
    expect(scrubSensitiveText('Cookie: session_id=supersecret999')).toBe('Cookie: [REDACTED]');
    expect(
      scrubSensitiveText('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcd- end')
    ).toBe('[REDACTED_JWT] end');
  });

  it('handles out-of-order ErrorUtils uninstalls, restores undefined handler, and scrubs breadcrumb timestamps', () => {
    const orig = vi.fn();
    let currentHandler: ((err: unknown, isFatal?: boolean) => void) | undefined = orig;
    (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
      getGlobalHandler: () => currentHandler,
      setGlobalHandler: (h: ((err: unknown, isFatal?: boolean) => void) | undefined) => {
        currentHandler = h;
      },
    };
    const sink = vi.fn();
    setErrorMonitorSink(sink);

    const u1 = installGlobalErrorHandler();
    const u2 = installGlobalErrorHandler();
    // Uninstall first wrapper BEFORE second wrapper
    u1();
    currentHandler?.(new Error('after u1'), false);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(orig).toHaveBeenCalledTimes(1);

    u2();
    expect(currentHandler).toBe(orig);

    // Originally undefined handler must be restored to undefined
    currentHandler = undefined;
    const uUndef = installGlobalErrorHandler();
    expect(typeof currentHandler).toBe('function');
    uUndef();
    expect(currentHandler).toBeUndefined();

    // Non-ISO timestamp (e.g. phone number) in addBreadcrumb must be replaced with valid ISO timestamp
    addBreadcrumb({
      category: 'ui',
      message: 'tap',
      timestamp: '13812345678',
    });
    const ts = getBreadcrumbs()[0]?.timestamp ?? '';
    expect(ts).not.toContain('13812345678');
    expect(Number.isFinite(Date.parse(ts))).toBe(true);
  });

  it('prevents chunk-boundary leaks across >256 KB and >512 KB multi-word PII/credential inputs', () => {
    const cases: Array<{ name: string; input: string; forbidden: string[] }> = [
      {
        name: '65536_chunk_mid_e164',
        input: 'Bearer ' + 'A'.repeat(65_520) + ' +86 138 1234 5678 ' + 'Z'.repeat(200_000),
        forbidden: ['+86', '138', '1234', '5678'],
      },
      {
        name: '65536_exact_space_split_e164',
        input: 'Bearer ' + 'A'.repeat(65_524) + ' +86 138 1234 5678 ' + 'Z'.repeat(200_000),
        forbidden: ['+86', '138', '1234', '5678'],
      },
      {
        name: '65536_chunk_mid_e164_paren',
        input: 'Bearer ' + 'A'.repeat(65_520) + ' +1 (415) 555-2671 ' + 'Z'.repeat(200_000),
        forbidden: ['415', '555-2671'],
      },
      {
        name: '65536_exact_space_split_cn_spaced',
        input: 'Bearer ' + 'A'.repeat(65_524) + ' 138 1234 5678 ' + 'Z'.repeat(200_000),
        forbidden: ['138', '1234', '5678'],
      },
      {
        name: '65536_chunk_mid_gps_comma',
        input: 'Bearer ' + 'A'.repeat(65_520) + ' 31.2304, 121.4737 ' + 'Z'.repeat(200_000),
        forbidden: ['31.2304', '121.4737'],
      },
      {
        name: '65536_exact_space_split_gps_kv',
        input: 'Bearer ' + 'A'.repeat(65_518) + ' lat=31.2304 lon=121.4737 ' + 'Z'.repeat(200_000),
        forbidden: ['31.2304', '121.4737'],
      },
      {
        name: '65536_exact_space_split_basic_auth',
        input:
          'Bearer ' +
          'A'.repeat(65_514) +
          ' Authorization: Basic dXNlcjpzZWNyZXQ= ' +
          'Z'.repeat(200_000),
        forbidden: ['dXNlcjpzZWNyZXQ='],
      },
      {
        name: 's5_cookie_split',
        input: 'Bearer ' + 'A'.repeat(65_522) + ' Cookie: a=secret999\nnext=ok ' + 'B'.repeat(200_000),
        forbidden: ['secret999'],
      },
      {
        name: 'multi_bearer_chunk_cookie_split',
        input:
          'Bearer ' +
          'A'.repeat(65_520) +
          ' Cookie: session_id=supersecret999\n' +
          'Z'.repeat(200_000),
        forbidden: ['supersecret999', 'session_id='],
      },
      {
        name: 'reviewer_3_bearer_65521',
        input: 'Bearer ' + 'A'.repeat(65_521) + ' Bearer ' + 'B'.repeat(250_000),
        forbidden: ['BBBBBBBB'],
      },
      {
        name: 'bearer_2_tokens_65535_trailing_ws',
        input: 'Bearer ' + 'A'.repeat(65_500) + ' xxxxxxxxxxxxxxxxxxxx Bearer secret999 ' + 'Z'.repeat(200_000),
        forbidden: ['secret999'],
      },
      {
        name: 'over_512k_bearer_and_e164',
        input: 'Bearer ' + 'A'.repeat(550_000) + ' +86 138 1234 5678',
        forbidden: ['AAAA', '+86', '138', '1234', '5678'],
      },
      {
        name: 'over_512k_long_email_and_e164',
        input: 'a'.repeat(65_520) + '@example.com +86 138 1234 5678 ' + 'Z'.repeat(500_000),
        forbidden: ['+86', '138', '1234', '5678'],
      },
      {
        name: 'reviewer_4_unspaced_jwt_over_512k',
        input: 'x'.repeat(500) + ' eyJhbGciOiJIUzI1NiJ9.' + 'B'.repeat(70_000) + '.SIG1 ' + 'y'.repeat(500_000),
        forbidden: ['eyJhbGciOiJIUzI1NiJ9', 'BBBBBBBB', 'SIG1'],
      },
    ];

    for (const c of cases) {
      const start = performance.now();
      const out = scrubSensitiveText(c.input);
      const elapsedMs = performance.now() - start;
      expect(elapsedMs, `${c.name} elapsed ${elapsedMs}ms`).toBeLessThan(50);
      for (const secret of c.forbidden) {
        expect(out, `${c.name} leaked ${secret}`).not.toContain(secret);
      }
    }
  });

  it('redacts URL credentials and token query params across all entrypoints without mangling authority', () => {
    const url = new URL('https://user:pass@example.com/?token=secret&phone=13812345678&ok=1');

    const msgReport = captureMessage(url as unknown as string);
    const errReport = captureException(new Error('x'), { tags: { url } });
    addBreadcrumb({ category: 'net', message: url as unknown as string });
    const crumbMsg = getBreadcrumbs()[0]?.message ?? '';
    const scrubbedObj = String(scrubSensitiveValue(url));

    for (const output of [msgReport.message, errReport.tags.url ?? '', crumbMsg, scrubbedObj]) {
      expect(output).not.toContain('user:');
      expect(output).not.toContain('pass@');
      expect(output).not.toContain('secret');
      expect(output).not.toContain('13812345678');
      expect(output).not.toContain('[REDACTED_EMAIL]');
      expect(output).toContain('ok=1');
    }

    expect(scrubSensitiveText('https://[REDACTED]:[REDACTED]@example.com/ok')).toBe(
      'https://[REDACTED]:[REDACTED]@example.com/ok'
    );
    expect(scrubSensitiveText('https://%5BREDACTED%5D:%5BREDACTED%5D@example.com/ok')).toBe(
      'https://[REDACTED]:[REDACTED]@example.com/ok'
    );
    expect(scrubSensitiveText('://%5BREDACTED%5D:%5BREDACTED%5D@example.com/ok')).toBe(
      '://[REDACTED]:[REDACTED]@example.com/ok'
    );

    const scrubbedKeys = scrubSensitiveValue({
      token: 't1',
      auth_token: 't2',
      session_token: 't3',
      csrf_token: 't4',
      barcode: '123456789012',
      countryCode: 'CN',
      errorCode: 'E_TIMEOUT',
      statusCode: 503,
      muscle_id: 'quads',
      duration_min: 45,
      postcode: '200001',
      decoder: 'fit',
    }) as Record<string, unknown>;
    expect(scrubbedKeys.token).toBe('[REDACTED]');
    expect(scrubbedKeys.auth_token).toBe('[REDACTED]');
    expect(scrubbedKeys.session_token).toBe('[REDACTED]');
    expect(scrubbedKeys.csrf_token).toBe('[REDACTED]');
    expect(scrubbedKeys.barcode).toBe('123456789012');
    expect(scrubbedKeys.countryCode).toBe('CN');
    expect(scrubbedKeys.errorCode).toBe('E_TIMEOUT');
    expect(scrubbedKeys.statusCode).toBe(503);
    expect(scrubbedKeys.muscle_id).toBe('quads');
    expect(scrubbedKeys.duration_min).toBe(45);
    expect(scrubbedKeys.postcode).toBe('200001');
    expect(scrubbedKeys.decoder).toBe('fit');
  });

  it('redacts quoted Bearer/Basic, Token/Digest Authorization, and quoted Cookie/Set-Cookie headers idempotently', () => {
    const cases: Array<[string, string]> = [
      ['Bearer "shorttok123"', 'Bearer [REDACTED]'],
      ['{"h":"Bearer tok123"}', '{"h":"Bearer [REDACTED]"}'],
      ['Authorization: Bearer "secret_tok_999"', 'Authorization: Bearer [REDACTED]'],
      ['Authorization: Basic "dXNlcjpzZWNyZXQ="', 'Authorization: Basic [REDACTED]'],
      ['Authorization: Token mysecretapitoken999', 'Authorization: Token [REDACTED]'],
      [
        'Authorization: Digest username="alice", response="deadbeef1234"',
        'Authorization: Digest [REDACTED]',
      ],
      ['Proxy-Authorization: Bearer tok_proxy_123', 'Proxy-Authorization: Bearer [REDACTED]'],
      [
        'Set-Cookie: "foo=bar"; HttpOnly; session_secret=supersecret999',
        'Set-Cookie: [REDACTED]',
      ],
      ['Cookie: a="b"; session_secret=supersecret999', 'Cookie: [REDACTED]'],
    ];

    for (const [raw, expected] of cases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(expected);
    }

    // 400 KB adversarial inputs stay linear (< 50 ms)
    const largeAdversarial = [
      'a-'.repeat(200_000) + '://user:pass@example.com',
      'Authorization: Digest ' + 'a="b", '.repeat(50_000),
      'Cookie: ' + 'k="v"; '.repeat(50_000) + 'secret=999',
      'Bearer "' + 'A'.repeat(400_000) + '"',
    ];
    for (const input of largeAdversarial) {
      const start = performance.now();
      const out = scrubSensitiveText(input);
      expect(performance.now() - start).toBeLessThan(50);
      expect(out).not.toContain('secret=999');
      expect(out).not.toContain('user:pass');
    }
  });

  it('handles re-entrant ErrorUtils uninstall, Map proto/Symbol keys, and strict/crash-safe addBreadcrumb', () => {
    const orig = vi.fn();
    let currentHandler: ((err: unknown, isFatal?: boolean) => void) | undefined = orig;
    (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
      getGlobalHandler: () => currentHandler,
      setGlobalHandler: (h: ((err: unknown, isFatal?: boolean) => void) | undefined) => {
        currentHandler = h;
      },
    };

    const reports: string[] = [];
    let u2: (() => void) | null = null;
    setErrorMonitorSink((r) => {
      reports.push(r.message);
      if (u2) {
        const fn = u2;
        u2 = null;
        fn();
      }
    });

    const u1 = installGlobalErrorHandler();
    u2 = installGlobalErrorHandler();
    currentHandler?.(new Error('reentrant'), false);
    expect(reports).toHaveLength(2);
    expect(orig).toHaveBeenCalledTimes(1);
    u1();
    expect(currentHandler).toBe(orig);

    const map = new Map<unknown, unknown>([
      ['__proto__', { polluted: true }],
      ['k1', 'v1'],
      ['k2', 'v2'],
      ['k3', 'v3'],
      ['k4', 'v4'],
      ['k5', 'v5'],
      [Symbol('password'), 'topsecret'],
      [Symbol('phone'), '13812345678'],
      [Symbol('safe'), 'hello'],
    ]);
    const scrubbedMap = scrubSensitiveValue(map) as Record<string, unknown>;
    expect(scrubbedMap._truncatedEntries).toBeUndefined();
    expect(scrubbedMap['Symbol(password)']).toBe('[REDACTED]');
    expect(scrubbedMap['Symbol(phone)']).toBe('[REDACTED]');
    expect(scrubbedMap['Symbol(safe)']).toBe('hello');
    expect(Object.prototype.hasOwnProperty.call(scrubbedMap, '__proto__')).toBe(false);

    // Rollover calendar date must be rejected; valid leap-year date preserved
    addBreadcrumb({ category: 'cal', message: 'rollover', timestamp: '2026-02-30T00:00:00Z' });
    expect(getBreadcrumbs()[0]?.timestamp).not.toBe('2026-02-30T00:00:00Z');
    addBreadcrumb({ category: 'cal', message: 'leap', timestamp: '2024-02-29T12:00:00Z' });
    expect(getBreadcrumbs()[1]?.timestamp).toBe('2024-02-29T12:00:00Z');

    // Hostile throwing getters on breadcrumb object itself must not throw
    const hostileCrumb = {} as {
      category: string;
      message: string;
      timestamp: string;
      level: 'info';
      data: Record<string, unknown>;
    };
    for (const field of ['timestamp', 'category', 'message', 'level', 'data'] as const) {
      Object.defineProperty(hostileCrumb, field, {
        enumerable: true,
        get() {
          throw new Error(`${field} boom`);
        },
      });
    }
    expect(() => addBreadcrumb(hostileCrumb)).not.toThrow();
    expect(getBreadcrumbs()[2]?.category).toBe('[UNREADABLE]');
    expect(getBreadcrumbs()[2]?.message).toBe('[UNREADABLE]');
  });

  it('snapshots the ErrorUtils ancestor chain so 3-deep and 4-deep re-entrant uninstalls keep active handlers', () => {
    const runScenario = (depth: 3 | 4, mode: 'u2' | 'u3+u2' | 'u2+u1' | '4deep_u3+u2') => {
      const events: string[] = [];
      const orig = () => {
        events.push('orig');
      };
      let currentHandler: ((err: unknown, isFatal?: boolean) => void) | undefined = orig;
      (globalThis as { ErrorUtils?: unknown }).ErrorUtils = {
        getGlobalHandler: () => currentHandler,
        setGlobalHandler: (h: ((err: unknown, isFatal?: boolean) => void) | undefined) => {
          currentHandler = h;
        },
      };

      const uninstalls: Array<() => void> = [];
      let didUninstall = false;
      setErrorMonitorSink((r) => {
        events.push(r.message === 'x' ? `s${events.filter((e) => e.startsWith('s')).length + 1}` : r.message);
        if (!didUninstall) {
          didUninstall = true;
          if (mode === 'u2') {
            uninstalls[1]?.();
          } else if (mode === 'u3+u2') {
            uninstalls[2]?.();
            uninstalls[1]?.();
          } else if (mode === 'u2+u1') {
            uninstalls[1]?.();
            uninstalls[0]?.();
          } else if (mode === '4deep_u3+u2') {
            uninstalls[2]?.();
            uninstalls[1]?.();
          }
        }
      });

      for (let i = 0; i < depth; i += 1) {
        uninstalls.push(installGlobalErrorHandler());
      }
      currentHandler?.(new Error('x'), false);
      for (let i = uninstalls.length - 1; i >= 0; i -= 1) {
        uninstalls[i]?.();
      }
      expect(currentHandler).toBe(orig);
      return events;
    };

    expect(runScenario(3, 'u2')).toEqual(['s1', 's2', 'orig']);
    expect(runScenario(3, 'u3+u2')).toEqual(['s1', 's2', 'orig']);
    expect(runScenario(3, 'u2+u1')).toEqual(['s1', 'orig']);
    expect(runScenario(4, '4deep_u3+u2')).toEqual(['s1', 's2', 'orig']);
  });

  it('redacts JSON-stringified and double-encoded Authorization and Cookie headers while preserving valid JSON and raw CRLF headers', () => {
    const jsonCases: Array<[string, Record<string, string>]> = [
      [
        '{"Authorization":"Basic dXNlcjpzZWNyZXQ=","next":"ok"}',
        { Authorization: '[REDACTED]', next: 'ok' },
      ],
      [
        '{"Proxy-Authorization":"Digest username=\\"alice\\", response=\\"deadbeef\\"","next":"ok"}',
        { 'Proxy-Authorization': '[REDACTED]', next: 'ok' },
      ],
      [
        '{"Authorization":"Bearer tok123","next":"ok"}',
        { Authorization: '[REDACTED]', next: 'ok' },
      ],
      [
        '{"Cookie":"sid=secret999","next":"ok"}',
        { Cookie: '[REDACTED]', next: 'ok' },
      ],
      [
        '{"Set-Cookie":"sid=secret999; HttpOnly","next":"ok"}',
        { 'Set-Cookie': '[REDACTED]', next: 'ok' },
      ],
      [
        '{"authorization":"Basic dXNlcjpzZWNyZXQ=","cookie":"sid=secret999","next":"ok"}',
        { authorization: '[REDACTED]', cookie: '[REDACTED]', next: 'ok' },
      ],
    ];

    for (const [raw, expectedObj] of jsonCases) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual(expectedObj);
      expect(once).not.toContain('dXNlcjpzZWNyZXQ=');
      expect(once).not.toContain('secret999');
      expect(once).not.toContain('deadbeef');
      expect(once).not.toContain('tok123');
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const nestedJson = JSON.stringify({
      msg: JSON.stringify({
        Authorization: 'Basic dXNlcjpzZWNyZXQ=',
        Cookie: 'sid=secret999',
        next: 'ok',
      }),
    });
    const scrubbedNested = scrubSensitiveText(nestedJson);
    const parsedOuter = JSON.parse(scrubbedNested) as { msg: string };
    expect(JSON.parse(parsedOuter.msg)).toEqual({
      Authorization: '[REDACTED]',
      Cookie: '[REDACTED]',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedNested)).toBe(scrubbedNested);

    const crlfRaw = 'Authorization: Basic abc\r\nNext: ok';
    expect(scrubSensitiveText(crlfRaw)).toBe('Authorization: Basic [REDACTED]\r\nNext: ok');
  });

  it('redacts CSRF/session header keys, URL fragments, plain-URL query secrets, and %2B/%20 E.164 phones', () => {
    const headers = scrubSensitiveValue({
      'X-CSRF-TOKEN': 's1',
      x_csrf_token: 's2',
      'X-Session-Token': 's3',
      'x-session-token': 's4',
      x_trace_id: 'trace-ok',
      session_count: 3,
      csrf_enabled: true,
    }) as Record<string, unknown>;
    expect(headers['X-CSRF-TOKEN']).toBe('[REDACTED]');
    expect(headers.x_csrf_token).toBe('[REDACTED]');
    expect(headers['X-Session-Token']).toBe('[REDACTED]');
    expect(headers['x-session-token']).toBe('[REDACTED]');
    expect(headers.x_trace_id).toBe('trace-ok');
    expect(headers.session_count).toBe(3);
    expect(headers.csrf_enabled).toBe(true);

    const fragUrl = String(
      scrubSensitiveValue(new URL('https://example.com/#access_token=oauth_secret_123&token=frag_tok'))
    );
    expect(fragUrl).toBe('https://example.com/#access_token=[REDACTED]&token=[REDACTED]');
    expect(scrubSensitiveText(fragUrl)).toBe(fragUrl);

    const hashRouteUrl = String(
      scrubSensitiveValue(new URL('https://example.com/#/route?token=secret&ok=1'))
    );
    expect(hashRouteUrl).toBe('https://example.com/#/route?token=[REDACTED]&ok=1');

    const benignFragUrl = String(
      scrubSensitiveValue(new URL('https://example.com/#fragment_without_secrets'))
    );
    expect(benignFragUrl).toBe('https://example.com/#fragment_without_secrets');

    const plainReq = 'GET https://u:p@example.com/?token=secret123&access_token=jwt999&ok=1 HTTP/1.1';
    const scrubbedReq = scrubSensitiveText(plainReq);
    expect(scrubbedReq).toBe(
      'GET https://[REDACTED]:[REDACTED]@example.com/?token=[REDACTED]&access_token=[REDACTED]&ok=1 HTTP/1.1'
    );
    expect(scrubSensitiveText(scrubbedReq)).toBe(scrubbedReq);

    const nestedPlainUrl =
      'https://example.com/?redirect=https://other.com/?token=nested_secret&ok=1#access_token=frag_jwt';
    const scrubbedNestedUrl = scrubSensitiveText(nestedPlainUrl);
    expect(scrubbedNestedUrl).not.toContain('nested_secret');
    expect(scrubbedNestedUrl).not.toContain('frag_jwt');
    expect(scrubbedNestedUrl).toContain('ok=1');

    const encodedPhoneUrl = String(
      scrubSensitiveValue(new URL('https://example.com/?note=%2B8613812345678'))
    );
    expect(encodedPhoneUrl).toBe('https://example.com/?note=[REDACTED_PHONE]');
    expect(scrubSensitiveText('%2b8613812345678')).toBe('[REDACTED_PHONE]');
    const encodedSpacedPhoneUrl = String(
      scrubSensitiveValue(new URL('https://example.com/?note=%2B86%20138%201234%205678'))
    );
    expect(encodedSpacedPhoneUrl).toBe('https://example.com/?note=[REDACTED_PHONE]');
    expect(scrubSensitiveText(encodedPhoneUrl)).toBe(encodedPhoneUrl);
  });

  it('does not leak partial CN mobile digits after dense phone prefixes before a newline in >512 KB strings', () => {
    const denseInput =
      '+1 (234) 5 6 7 8 9 0 1 2 3 4 5 6 7 8 '.repeat(109) + '138 1234\n5678 ' + 'Z'.repeat(530_000);
    const out = scrubSensitiveText(denseInput);
    expect(out.endsWith('...[TRUNCATED]')).toBe(true);
    expect(out).not.toContain('138 1234');
    expect(out).not.toContain('138');
    expect(out).not.toContain('5678');

    const denseEncodedInput =
      '%2B1%20(2345)%206%207%208%209%200%201%202%203%204%205%206%207%208 '.repeat(100) +
      '138 1234\n5678 ' +
      'Z'.repeat(530_000);
    const outEncoded = scrubSensitiveText(denseEncodedInput);
    expect(outEncoded.endsWith('...[TRUNCATED]')).toBe(true);
    expect(outEncoded).not.toContain('138 1234');
    expect(outEncoded).not.toContain('138');
    expect(outEncoded).not.toContain('5678');

    const straddleInput =
      '+1 (234) 5 6 7 8 9 0 1 2 3 4 5 6 7 8 '.repeat(117) + 'aaaaa 138 1234\n5678 ' + 'Z'.repeat(530_000);
    const outStraddle = scrubSensitiveText(straddleInput);
    expect(outStraddle.endsWith('...[TRUNCATED]')).toBe(true);
    expect(outStraddle).not.toContain('138');
    expect(outStraddle).not.toContain('5678');

    // M18: 64-char encoded unit pushes nlPos >= 6000 (MAX_STRING_LENGTH * 3) to exercise the newline-cut branch directly.
    const encodedStraddleInput =
      '%2B1%20(2345)%206%207%208%209%200%201%202%203%204%205%206%207%208 '.repeat(117) +
      'aaaaa 138 1234\n5678 ' +
      'Z'.repeat(530_000);
    const outEncodedStraddle = scrubSensitiveText(encodedStraddleInput);
    expect(outEncodedStraddle.endsWith('...[TRUNCATED]')).toBe(true);
    expect(outEncodedStraddle).not.toContain('138');
    expect(outEncodedStraddle).not.toContain('5678');

    const normalLarge = 'a'.repeat(10_000) + '\n' + 'b'.repeat(520_000);
    expect(scrubSensitiveText(normalLarge)).toBe('a'.repeat(2_000) + '...[TRUNCATED]');
  });

  it('excludes skipped PROTO_KEYS when computing plain-object _truncatedKeys', () => {
    const makeObj = (realCount: number, protoKeys: string[]): Record<string, unknown> => {
      const obj: Record<string, unknown> = {};
      for (const pk of protoKeys) {
        Object.defineProperty(obj, pk, {
          value: { polluted: true },
          enumerable: true,
          configurable: true,
        });
      }
      for (let i = 0; i < realCount; i += 1) {
        obj[`k${i}`] = i;
      }
      return obj;
    };

    const exact50 = scrubSensitiveValue(makeObj(50, ['__proto__'])) as Record<string, unknown>;
    expect(exact50._truncatedKeys).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(exact50, '__proto__')).toBe(false);

    const fiftyOneWithProto = scrubSensitiveValue(
      makeObj(51, ['__proto__'])
    ) as Record<string, unknown>;
    expect(fiftyOneWithProto._truncatedKeys).toBe(1);

    const fiftyOneWithCtorAndProto = scrubSensitiveValue(
      makeObj(51, ['constructor', 'prototype'])
    ) as Record<string, unknown>;
    expect(fiftyOneWithCtorAndProto._truncatedKeys).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(fiftyOneWithCtorAndProto, 'constructor')).toBe(
      false
    );
    expect(Object.prototype.hasOwnProperty.call(fiftyOneWithCtorAndProto, 'prototype')).toBe(false);
  });

  it('redacts non-RFC-6750 Bearer tokens containing % and $ without eating JSON quotes or delimiters', () => {
    const cases: Array<[string, string]> = [
      ['Bearer tok%20secret', 'Bearer [REDACTED]'],
      ['Bearer tok$secret', 'Bearer [REDACTED]'],
      ['{"h":"Bearer tok%20$secret","next":"ok"}', '{"h":"Bearer [REDACTED]","next":"ok"}'],
      ["Bearer 'tok%20$secret'; next", 'Bearer [REDACTED]; next'],
      ['Bearer tok%20$secret, next', 'Bearer [REDACTED], next'],
    ];

    for (const [raw, expected] of cases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(expected);
    }
    expect(JSON.parse(scrubSensitiveText('{"h":"Bearer tok%20$secret","next":"ok"}'))).toEqual({
      h: 'Bearer [REDACTED]',
      next: 'ok',
    });
  });

  it('redacts double-encoded Digest/quoted Cookie/backslash/newline/unclosed JSON headers and trailing-backslash single-encoded JSON headers', () => {
    const completeDoubleEncoded: Array<[string, Record<string, string>, string[]]> = [
      [
        JSON.stringify({
          body: JSON.stringify({
            'Proxy-Authorization': 'Digest username="alice", response="deadbeef"',
            next: 'ok',
          }),
        }),
        { 'Proxy-Authorization': '[REDACTED]', next: 'ok' },
        ['alice', 'deadbeef'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({
            Authorization: 'Digest username="alice", response="deadbeef"',
            next: 'ok',
          }),
        }),
        { Authorization: '[REDACTED]', next: 'ok' },
        ['alice', 'deadbeef'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Cookie: 'a="b"; sid=secret999', next: 'ok' }),
        }),
        { Cookie: '[REDACTED]', next: 'ok' },
        ['secret999'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ 'Set-Cookie': 'sid="quotedSecret"; HttpOnly', next: 'ok' }),
        }),
        { 'Set-Cookie': '[REDACTED]', next: 'ok' },
        ['quotedSecret'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Cookie: 'path=a\\b; sid=secret999', next: 'ok' }),
        }),
        { Cookie: '[REDACTED]', next: 'ok' },
        ['secret999', 'a\\b'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Authorization: 'Basic abc\\def', next: 'ok' }),
        }),
        { Authorization: '[REDACTED]', next: 'ok' },
        ['abc', 'def'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Authorization: 'foo\\', next: 'ok' }),
        }),
        { Authorization: '[REDACTED]', next: 'ok' },
        ['foo'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Authorization: 'foo\\"', next: 'ok' }),
        }),
        { Authorization: '[REDACTED]', next: 'ok' },
        ['foo'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Authorization: 'Basic abc\ndef', next: 'ok' }),
        }),
        { Authorization: '[REDACTED]', next: 'ok' },
        ['abc', 'def'],
      ],
      [
        JSON.stringify({
          body: JSON.stringify({ Cookie: 'a=1\nsid=secret999', next: 'ok' }),
        }),
        { Cookie: '[REDACTED]', next: 'ok' },
        ['secret999'],
      ],
    ];

    for (const [raw, expectedInner, leaked] of completeDoubleEncoded) {
      const once = scrubSensitiveText(raw);
      const outer = JSON.parse(once) as { body: string };
      expect(JSON.parse(outer.body)).toEqual(expectedInner);
      for (const secret of leaked) {
        expect(once).not.toContain(secret);
      }
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const unclosedEscaped: Array<[string, string[]]> = [
      ['{\\"Authorization\\":\\"Basic secretUnclosed', ['secretUnclosed']],
      ['{\\"Cookie\\":\\"sid=escUnclosed\nnext=ok', ['escUnclosed']],
      ['{"msg":"{\\"Authorization\\":\\"Basic dXNlcjpzZWNyZXQ=', ['dXNlcjpzZWNyZXQ=']],
    ];
    for (const [raw, leaked] of unclosedEscaped) {
      const once = scrubSensitiveText(raw);
      for (const secret of leaked) {
        expect(once).not.toContain(secret);
      }
      expect(once).toContain('[REDACTED]');
      expect(scrubSensitiveText(once)).toBe(once);
    }
    expect(scrubSensitiveText('{\\"Cookie\\":\\"sid=escUnclosed\nnext=ok')).toContain('\nnext=ok');

    const outerClosedUnclosedInner = '{"msg":"{\\"Authorization\\":\\"Basic dXNlcjpzZWNyZXQ="}';
    const scrubbedOuterClosed = scrubSensitiveText(outerClosedUnclosedInner);
    expect(JSON.parse(scrubbedOuterClosed)).toEqual({ msg: '{"Authorization":"[REDACTED]"' });
    expect(scrubSensitiveText(scrubbedOuterClosed)).toBe(scrubbedOuterClosed);

    const trailingBackslashSingle: Array<[string, string]> = [
      ['"Authorization":"Basic secretTrailBS\\', '"Authorization":"[REDACTED]"'],
      [
        '"Authorization":"Basic secretTrailBS\\\nnext: ok',
        '"Authorization":"[REDACTED]"\nnext: ok',
      ],
      ['{"Authorization": "Basic secret99\\', '{"Authorization": "[REDACTED]"'],
    ];
    for (const [raw, expected] of trailingBackslashSingle) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(expected);
    }
  });

  it('redacts JSON-serialized and double-encoded header arrays while preserving empty arrays and valid JSON', () => {
    const arrayCases: Array<[string, Record<string, unknown>, string[]]> = [
      [
        '{"Set-Cookie":["sid=arrSecret1; HttpOnly","csrf=arrSecret2; Secure"],"next":"ok"}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['arrSecret1', 'arrSecret2'],
      ],
      [
        '{"Authorization":["Basic arrAuth1","Token arrAuth2"],"next":"ok"}',
        { Authorization: ['[REDACTED]'], next: 'ok' },
        ['arrAuth1', 'arrAuth2'],
      ],
      [
        '{"Cookie":["sid=arrCookie1; Path=/"],"next":"ok"}',
        { Cookie: ['[REDACTED]'], next: 'ok' },
        ['arrCookie1'],
      ],
      [
        '{"Set-Cookie":["sid=a]b; path=/","csrf=\\"c]d\\""],"next":"ok"}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['a]b', 'c]d'],
      ],
      [
        '{"Set-Cookie":[],"next":"ok"}',
        { 'Set-Cookie': [], next: 'ok' },
        [],
      ],
      [
        '{"Set-Cookie":[   ],"next":"ok"}',
        { 'Set-Cookie': [], next: 'ok' },
        [],
      ],
      [
        '{"Set-Cookie":[\n  "sid=ml1",\n  "csrf=ml2"\n],"next":"ok"}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['ml1', 'ml2'],
      ],
    ];

    for (const [raw, expectedObj, leaked] of arrayCases) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual(expectedObj);
      for (const secret of leaked) {
        expect(once).not.toContain(secret);
      }
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const nestedArr = JSON.stringify({
      body: JSON.stringify({
        'Set-Cookie': ['sid=nestedArr1; HttpOnly', 'csrf="nested]Arr2"'],
        next: 'ok',
      }),
    });
    const scrubbedNestedArr = scrubSensitiveText(nestedArr);
    const parsedOuter = JSON.parse(scrubbedNestedArr) as { body: string };
    expect(JSON.parse(parsedOuter.body)).toEqual({ 'Set-Cookie': ['[REDACTED]'], next: 'ok' });
    expect(scrubbedNestedArr).not.toContain('nestedArr1');
    expect(scrubbedNestedArr).not.toContain('nested]Arr2');
    expect(scrubSensitiveText(scrubbedNestedArr)).toBe(scrubbedNestedArr);

    const unclosedArr = '{"Set-Cookie":["sid=arrUnclosed1","csrf=arrUnclosed2"';
    const scrubbedUnclosed = scrubSensitiveText(unclosedArr);
    expect(scrubbedUnclosed).toBe('{"Set-Cookie":["[REDACTED]"]');
    expect(scrubSensitiveText(scrubbedUnclosed)).toBe(scrubbedUnclosed);

    const unclosedArrEol = '{"Set-Cookie":["sid=arrUnclosed1"\nnext: ok';
    expect(scrubSensitiveText(unclosedArrEol)).toBe('{"Set-Cookie":["[REDACTED]"]\nnext: ok');
  });

  it('redacts %20-preceded and %20-spaced CN mobiles without false positives on benign digit runs', () => {
    expect(scrubSensitiveText('https://example.com/?note=call%2013812345678&ok=1')).toBe(
      'https://example.com/?note=call%20[REDACTED_PHONE]&ok=1'
    );
    expect(scrubSensitiveText('https://example.com/?note=138%201234%205678&ok=1')).toBe(
      'https://example.com/?note=[REDACTED_PHONE]&ok=1'
    );
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/?note=call%2013812345678&ok=1')))
    ).toBe('https://example.com/?note=call%20[REDACTED_PHONE]&ok=1');
    expect(scrubSensitiveText('hi%2013812345678')).toBe('hi%20[REDACTED_PHONE]');

    for (const count of [75, 100]) {
      const densePct20 =
        '%2B1%20(234)%205%206%207%208%209%200%201%202%203%204%205%206%207%208%20'.repeat(count) +
        '138 1234\n5678 ' +
        'z'.repeat(600_000);
      const out = scrubSensitiveText(densePct20);
      expect(out.endsWith('...[TRUNCATED]')).toBe(true);
      expect(out).not.toContain('138 1234');
      expect(out).not.toContain('138');
      expect(out).not.toContain('5678');
    }

    const benignDigits = [
      '10000000000',
      'order_id=98765432101234',
      'id=12345678901',
      'foo%20123456789012',
      '20261231',
      '138123456789',
    ];
    for (const benign of benignDigits) {
      expect(scrubSensitiveText(benign)).toBe(benign);
    }
  });

  it('handles URL param ordering, semicolons, secondary #, closing punctuation, %255F, encoded redirects, protocol-relative URLs, and encoded/form-+ phones', () => {
    const jsonAuthUrl =
      '{"url":"https://example.com/?Authorization=Basic%20dXNlcjpwYXNz&ok=1","next":"ok"}';
    const scrubbedJsonAuthUrl = scrubSensitiveText(jsonAuthUrl);
    expect(JSON.parse(scrubbedJsonAuthUrl)).toEqual({
      url: 'https://example.com/?Authorization=[REDACTED]&ok=1',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedJsonAuthUrl)).toBe(scrubbedJsonAuthUrl);

    const jsonCookieUrl = '{"url":"https://example.com/?cookie=sid=secret123&ok=1","next":"ok"}';
    const scrubbedJsonCookieUrl = scrubSensitiveText(jsonCookieUrl);
    expect(JSON.parse(scrubbedJsonCookieUrl)).toEqual({
      url: 'https://example.com/?cookie=[REDACTED]&ok=1',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedJsonCookieUrl)).toBe(scrubbedJsonCookieUrl);

    const httpAuthLine = 'GET https://example.com/?Authorization=Basic%20dXNlcjpwYXNz&ok=1 HTTP/1.1';
    expect(scrubSensitiveText(httpAuthLine)).toBe(
      'GET https://example.com/?Authorization=[REDACTED]&ok=1 HTTP/1.1'
    );
    expect(
      scrubSensitiveText('https://example.com/?Authorization=Basic%20abc&ok=1 Authorization: Basic realSec')
    ).toBe('https://example.com/?Authorization=[REDACTED]&ok=1 Authorization: Basic [REDACTED]');
    expect(scrubSensitiveText('?authorization=Basic secret')).toBe('?authorization: Basic [REDACTED]');

    // Semicolon delimiters and fragment secondary '#'
    expect(scrubSensitiveText('https://example.com/?a=1;token=semiSec')).toBe(
      'https://example.com/?a=1;token=[REDACTED]'
    );
    expect(scrubSensitiveText('https://example.com/#foo=1;access_token=abc')).toBe(
      'https://example.com/#foo=1;access_token=[REDACTED]'
    );
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/?foo=1;token=abc')))
    ).toBe('https://example.com/?foo=1;token=[REDACTED]');
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/#access_token=abc#def&ok=1')))
    ).toBe('https://example.com/#access_token=[REDACTED]&ok=1');

    // Closing punctuation boundaries
    const punctuationCases: Array<[string, string]> = [
      ['[https://example.com/?token=abc]', '[https://example.com/?token=[REDACTED]]'],
      ['{url:https://example.com/?token=abc}', '{url:https://example.com/?token=[REDACTED]}'],
      ['see https://example.com/?token=abc, next', 'see https://example.com/?token=[REDACTED], next'],
      [
        'url=https://example.com/?token=secret123,next=ok',
        'url=https://example.com/?token=[REDACTED],next=ok',
      ],
      ['https://example.com/?token=s1; next=ok', 'https://example.com/?token=[REDACTED]; next=ok'],
    ];
    for (const [raw, expected] of punctuationCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(expected);
    }

    // Double-encoded key (%255F)
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/#access%255Ftoken=enc2&ok=1')))
    ).toBe('https://example.com/#access%255Ftoken=[REDACTED]&ok=1');

    // Encoded nested redirect (both URL object and plain string)
    const encodedRedirectPlain =
      'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Ftoken%3Ds3&ok=1';
    const scrubbedRedirectPlain = scrubSensitiveText(encodedRedirectPlain);
    expect(scrubbedRedirectPlain).not.toContain('s3');
    expect(scrubbedRedirectPlain).toContain('[REDACTED]');
    expect(scrubbedRedirectPlain).toContain('&ok=1');
    expect(scrubSensitiveText(scrubbedRedirectPlain)).toBe(scrubbedRedirectPlain);

    const encodedRedirectUrl = String(
      scrubSensitiveValue(
        new URL('https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Ftoken%3DencodedSec3&ok=1')
      )
    );
    expect(encodedRedirectUrl).not.toContain('encodedSec3');
    expect(encodedRedirectUrl).toContain('[REDACTED]');
    expect(encodedRedirectUrl).toContain('&ok=1');
    expect(scrubSensitiveText(encodedRedirectUrl)).toBe(encodedRedirectUrl);

    const encodedPhoneRedirect = scrubSensitiveText(
      'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Fnote%3D%2B86%2B138%2B1234%2B5678&ok=1'
    );
    expect(encodedPhoneRedirect).not.toContain('138');
    expect(encodedPhoneRedirect).toContain('[REDACTED_PHONE]');
    expect(scrubSensitiveText(encodedPhoneRedirect)).toBe(encodedPhoneRedirect);

    // Protocol-relative URLs (and non-matches for /// paths and JS comments)
    expect(scrubSensitiveText('GET //example.com/?token=protoRelSecret&ok=1 HTTP/1.1')).toBe(
      'GET //example.com/?token=[REDACTED]&ok=1 HTTP/1.1'
    );
    expect(scrubSensitiveText('///path?token=unchanged')).toBe('///path?token=unchanged');
    expect(scrubSensitiveText('// comment ?token=unchanged')).toBe('// comment ?token=unchanged');

    // Encoded parens/hyphens and form-'+' spaces in E.164 phones
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/?note=%2B1%20%28415%29%20555%2D2671')))
    ).toBe('https://example.com/?note=[REDACTED_PHONE]');
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/#note=%2B1%20%28234%29%20567%208901')))
    ).toBe('https://example.com/#note=[REDACTED_PHONE]');
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/?note=%2B86+138+1234+5678&ok=1')))
    ).toBe('https://example.com/?note=[REDACTED_PHONE]&ok=1');
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/#note=%2B86+138+1234+5678')))
    ).toBe('https://example.com/#note=[REDACTED_PHONE]');
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/?note=+86+138+1234+5678')))
    ).toBe('https://example.com/?note=[REDACTED_PHONE]');
    expect(
      scrubSensitiveText(
        'https://example.com/?' + new URLSearchParams({ note: '+86 138 1234 5678', ok: '1' }).toString()
      )
    ).toBe('https://example.com/?note=[REDACTED_PHONE]&ok=1');

    // Benign arithmetic must remain intact
    for (const arithmetic of ['total=100+200+300', 'total=100+200+300+400', '1+2+3+4+5+6+7+8+9', 'a+b+c']) {
      expect(scrubSensitiveText(arithmetic)).toBe(arithmetic);
    }
    expect(scrubSensitiveText('https://example.com/?total=100+200+300+400')).toBe(
      'https://example.com/?total=100+200+300+400'
    );
  });

  it('redacts Bearer tokens wrapped in escaped double quotes inside JSON strings', () => {
    const raw = '{"h":"Bearer \\"tok%20$secret\\"","next":"ok"}';
    const once = scrubSensitiveText(raw);
    expect(once).toBe('{"h":"Bearer \\"[REDACTED]\\"","next":"ok"}');
    expect(JSON.parse(once)).toEqual({ h: 'Bearer "[REDACTED]"', next: 'ok' });
    expect(scrubSensitiveText(once)).toBe(once);

    const stringified = JSON.stringify({ h: 'Bearer "tok%20$secret"', next: 'ok' });
    const scrubbedStringified = scrubSensitiveText(stringified);
    expect(JSON.parse(scrubbedStringified)).toEqual({ h: 'Bearer "[REDACTED]"', next: 'ok' });
    expect(scrubSensitiveText(scrubbedStringified)).toBe(scrubbedStringified);

    const unclosedEsc = '{"h":"Bearer \\"tok%20$secret","next":"ok"}';
    const scrubbedUnclosed = scrubSensitiveText(unclosedEsc);
    expect(JSON.parse(scrubbedUnclosed)).toEqual({ h: 'Bearer "[REDACTED]', next: 'ok' });
    expect(scrubSensitiveText(scrubbedUnclosed)).toBe(scrubbedUnclosed);
  });

  it('skips PROTO_KEYS before applying MAX_OBJECT_KEYS in scrubTags', () => {
    const tags: Record<string, unknown> = {};
    for (const pk of ['__proto__', 'constructor', 'prototype']) {
      Object.defineProperty(tags, pk, {
        value: 'evil',
        enumerable: true,
        configurable: true,
      });
    }
    for (let i = 0; i < 51; i += 1) {
      tags[`t${i}`] = `v${i}`;
    }

    const report = captureMessage('tag-limit-test', 'info', { tags });
    expect(Object.keys(report.tags)).toHaveLength(50);
    expect(report.tags.t0).toBe('v0');
    expect(report.tags.t49).toBe('v49');
    expect(report.tags.t50).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(report.tags, '__proto__')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(report.tags, 'constructor')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(report.tags, 'prototype')).toBe(false);
  });

  it('Fix A: reuses plain URL boundaries for redacted params, tightens raw header skip to URL "=" params, and handles Cookie semicolons', () => {
    for (const hdr of ['Authorization', 'Proxy-Authorization', 'Cookie', 'Set-Cookie']) {
      const dbl = JSON.stringify({
        msg: JSON.stringify({ url: `https://example.com/?${hdr}=secret123`, next: 'ok' }),
      });
      const once = scrubSensitiveText(dbl);
      const outer = JSON.parse(once) as { msg: string };
      expect(JSON.parse(outer.msg)).toEqual({
        url: `https://example.com/?${hdr}=[REDACTED]`,
        next: 'ok',
      });
      expect(once).not.toContain('secret123');
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const boundaryCases: Array<[string, string]> = [
      [
        '<https://example.com/?Authorization=secret123> next=ok',
        '<https://example.com/?Authorization=[REDACTED]> next=ok',
      ],
      [
        '<https://example.com/?Cookie=sid=123> next=ok',
        '<https://example.com/?Cookie=[REDACTED]> next=ok',
      ],
      [
        'https://example.com/?Authorization=secret123<br>next=ok',
        'https://example.com/?Authorization=[REDACTED]<br>next=ok',
      ],
      [
        'url=https://example.com/?Authorization=secret123\\nnext=ok',
        'url=https://example.com/?Authorization=[REDACTED]\\nnext=ok',
      ],
      [
        'https://example.com/?Authorization=Basic%20abc\u00a0next=ok',
        'https://example.com/?Authorization=[REDACTED]\u00a0next=ok',
      ],
      [
        'https://example.com/?Authorization=Basic%20abc\u2028next=ok',
        'https://example.com/?Authorization=[REDACTED]\u2028next=ok',
      ],
      [
        'https://example.com/?Authorization=Basic%20abc\u2029next=ok',
        'https://example.com/?Authorization=[REDACTED]\u2029next=ok',
      ],
      [
        'https://example.com/?a=1;Cookie=abc; next=ok',
        'https://example.com/?a=1;Cookie=[REDACTED]; next=ok',
      ],
    ];
    for (const [raw, expected] of boundaryCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(expected);
    }

    const bypassInputs: Array<[string, string]> = [
      ['a=1;Cookie: [REDACTED]; sid=secret123', 'secret123'],
      ['a=1;Cookie=[REDACTED];sid=secret123', 'secret123'],
      ['x;Set-Cookie: [REDACTED]; session=topsecret', 'topsecret'],
      ['?Cookie: [REDACTED]; sid=secret456', 'secret456'],
      ['a=1;Authorization: [REDACTED] Basic realSecret', 'realSecret'],
      ['GET /?Cookie: [REDACTED]; sid=hdrQmarkSecret', 'hdrQmarkSecret'],
      ['x;Proxy-Authorization: [REDACTED]; real=secretVal', 'secretVal'],
      ['a=1&Authorization=[REDACTED] Basic realSecret', 'realSecret'],
      ['https://example.com/?a=1&Authorization=[REDACTED] Basic realSecret', 'realSecret'],
      ['a=1;Cookie=[REDACTED]; next=ok', 'next=ok'],
    ];
    for (const [raw, leaked] of bypassInputs) {
      const once = scrubSensitiveText(raw);
      expect(once).not.toContain(leaked);
      expect(once).toContain('[REDACTED]');
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // W3-M1: no-space colon headers inside a URL range must still redact past the colon separator.
    expect(scrubSensitiveText('https://example.com/?a=1&Cookie:[REDACTED]&sid=secret123')).toBe(
      'https://example.com/?a=1&Cookie: [REDACTED]'
    );
    expect(
      scrubSensitiveText('https://example.com/?a=1&Proxy-Authorization:[REDACTED],sid=secret123')
    ).toBe('https://example.com/?a=1&Proxy-Authorization: [REDACTED]');

    const cookieSemiJson =
      '{"url":"https://example.com/?Cookie=abc;sid=urlSemiSecret&ok=1","next":"ok"}';
    const scrubbedCookieSemi = scrubSensitiveText(cookieSemiJson);
    expect(JSON.parse(scrubbedCookieSemi)).toEqual({
      url: 'https://example.com/?Cookie=[REDACTED]&ok=1',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedCookieSemi)).toBe(scrubbedCookieSemi);

    const cookieRedactedSemiJson =
      '{"url":"https://example.com/?Cookie=[REDACTED];sid=urlSemiSecret","next":"ok"}';
    const scrubbedRedactedSemi = scrubSensitiveText(cookieRedactedSemiJson);
    expect(JSON.parse(scrubbedRedactedSemi)).toEqual({
      url: 'https://example.com/?Cookie=[REDACTED]',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedRedactedSemi)).toBe(scrubbedRedactedSemi);
  });

  it('Fix B: tracks nested brackets/braces, empty double-encoded pretty arrays, multiline non-strings, and escaped whitespace after ":"', () => {
    const singleCases: Array<[string, Record<string, unknown>, string[]]> = [
      [
        '{"Set-Cookie":[["sid=n1"],["sid=n2"]],"next":"ok"}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['n1', 'n2'],
      ],
      [
        '{"Set-Cookie":[{"name":"sid","value":"nestedObjSec1","tags":["a","b"]},{"name":"csrf","value":"nestedObjSec2"}],"next":"ok"}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['nestedObjSec1', 'nestedObjSec2'],
      ],
      [
        '{"Set-Cookie":[{"a":[1,2]},"secretCookieVal"],"next":"ok"}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['secretCookieVal'],
      ],
      [
        '{\n  "Set-Cookie": [\n    123,\n    "sid=mlNumSecret"\n  ],\n  "next": "ok"\n}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['mlNumSecret'],
      ],
      [
        '{\n  "Set-Cookie": [\n    null,\n    "sid=mlNullSecret"\n  ],\n  "next": "ok"\n}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['mlNullSecret'],
      ],
      [
        '{\n  "Set-Cookie": [\n    true,\n    false,\n    "sid=mlBoolSecret"\n  ],\n  "next": "ok"\n}',
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['mlBoolSecret'],
      ],
      [
        '{\n  "Authorization": [\n    {\n      "scheme": "Basic",\n      "val": "mlObjSecret"\n    }\n  ],\n  "next": "ok"\n}',
        { Authorization: ['[REDACTED]'], next: 'ok' },
        ['mlObjSecret'],
      ],
    ];
    for (const [raw, expected, leaked] of singleCases) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual(expected);
      for (const s of leaked) expect(once).not.toContain(s);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const doubleCases: Array<[string, Record<string, unknown>, string[]]> = [
      [
        JSON.stringify({
          body: JSON.stringify({
            'Set-Cookie': [{ name: 'sid', tags: ['a'] }, { name: 'csrf', value: 'dblObjSec2' }],
            next: 'ok',
          }),
        }),
        { 'Set-Cookie': ['[REDACTED]'], next: 'ok' },
        ['dblObjSec2'],
      ],
      [
        JSON.stringify({ body: '{"Set-Cookie":[\n  \n],"next":"ok"}' }),
        { 'Set-Cookie': [], next: 'ok' },
        [],
      ],
      [
        '{"body":"{\\"Authorization\\":\\n  \\"Basic escNlSecret\\"}"}',
        { Authorization: '[REDACTED]' },
        ['escNlSecret'],
      ],
      [
        '{"body":"{\\"Authorization\\":\\t\\"Basic escTabSecret\\"}"}',
        { Authorization: '[REDACTED]' },
        ['escTabSecret'],
      ],
      [
        '{"body":"{\\"Authorization\\":\\r\\n[\\n  123,\\n  \\"Basic mlEscArr\\"\\n]}"}',
        { Authorization: ['[REDACTED]'] },
        ['mlEscArr'],
      ],
    ];
    for (const [raw, expectedInner, leaked] of doubleCases) {
      const once = scrubSensitiveText(raw);
      const outer = JSON.parse(once) as { body: string };
      expect(JSON.parse(outer.body)).toEqual(expectedInner);
      for (const s of leaked) expect(once).not.toContain(s);
      expect(scrubSensitiveText(once)).toBe(once);
    }
  });

  it('Fix C: preserves %20 in URL objects, balances plain URL delimiters, scrubs protocol-relative userinfo/IPv6, and decodes nested redirects directly up to 2 passes', () => {
    const urlExactCases: Array<[string | URL, string]> = [
      [
        new URL('https://example.com/?token=s&note=138%201234%205678'),
        'https://example.com/?token=[REDACTED]&note=[REDACTED_PHONE]',
      ],
      [
        new URL('https://example.com/?token=s&note=call%20138%201234%205678'),
        'https://example.com/?token=[REDACTED]&note=call%20[REDACTED_PHONE]',
      ],
      [
        new URL('https://example.com/?token=s&note=call%2013812345678'),
        'https://example.com/?token=[REDACTED]&note=call%20[REDACTED_PHONE]',
      ],
      [
        new URL('https://example.com/?token=s&msg=hello%20world'),
        'https://example.com/?token=[REDACTED]&msg=hello%20world',
      ],
      [
        'https://example.com/?note=138+1234+5678&ok=1',
        'https://example.com/?note=[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=call+138+1234+5678&ok=1',
        'https://example.com/?note=call+[REDACTED_PHONE]&ok=1',
      ],
      [
        new URL('https://example.com/?' + new URLSearchParams({ note: '138 1234 5678' }).toString()),
        'https://example.com/?note=[REDACTED_PHONE]',
      ],
      [
        'https://example.com/?total=100+200+300+400',
        'https://example.com/?total=100+200+300+400',
      ],
      [
        'https://example.com/?total=138+200+300+400',
        'https://example.com/?total=138+200+300+400',
      ],
      [
        'https://api.example.com/v1/users?fields=id,name&access_token=SECRET123',
        'https://api.example.com/v1/users?fields=id,name&access_token=[REDACTED]',
      ],
      [
        'https://en.wikipedia.org/wiki/Foo_(bar)?token=SECRET',
        'https://en.wikipedia.org/wiki/Foo_(bar)?token=[REDACTED]',
      ],
      [
        'https://example.com/?note=hi(1)&access_token=SECRET',
        'https://example.com/?note=hi(1)&access_token=[REDACTED]',
      ],
      [
        'https://example.com/?note=+1+(234)+567-8901&token=SECRET',
        'https://example.com/?note=[REDACTED_PHONE]&token=[REDACTED]',
      ],
      [
        'https://example.com/?a=1]2&token=s1',
        'https://example.com/?a=1]2&token=[REDACTED]',
      ],
      [
        'https://example.com/?token=abc]def&password=s2',
        'https://example.com/?token=[REDACTED]&password=[REDACTED]',
      ],
      [
        'https://api.example.com/?filter={a:1}&token=SECRET123',
        'https://api.example.com/?filter={a:1}&token=[REDACTED]',
      ],
      [
        '(https://example.com/?token=abc)',
        '(https://example.com/?token=[REDACTED])',
      ],
      [
        '`https://example.com/?Authorization=secret123` next=ok',
        '`https://example.com/?Authorization=[REDACTED]` next=ok',
      ],
      [
        '<span>//example.com/?token=s1</span>',
        '<span>//example.com/?token=[REDACTED]</span>',
      ],
      [
        '//[::1]:8080/?token=ipv6PrSec',
        '//[::1]:8080/?token=[REDACTED]',
      ],
      [
        'GET //user:pass@example.com/?token=sec1&ok=1 HTTP/1.1',
        'GET //[REDACTED]:[REDACTED]@example.com/?token=[REDACTED]&ok=1 HTTP/1.1',
      ],
      [
        '//onlyuser@example.com/?token=s1',
        '//[REDACTED]@example.com/?token=[REDACTED]',
      ],
      [
        '//[REDACTED]:[REDACTED]@host/?token=newSecret',
        '//[REDACTED]:[REDACTED]@host/?token=[REDACTED]',
      ],
      [
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Fpage%3D1%26tab%3Dhome',
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Fpage%3D1%26tab%3Dhome',
      ],
    ];
    for (const [input, expected] of urlExactCases) {
      const once =
        input instanceof URL ? String(scrubSensitiveValue(input)) : scrubSensitiveText(input);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const encodedRedirectCases: Array<[string | URL, string[], string[]]> = [
      [
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Fmsg%3Dhello%20world%26token%3DsecAfterSpace&ok=1',
        ['secAfterSpace'],
        ['hello%20world', '[REDACTED]', '&ok=1'],
      ],
      [
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Flist%3Da%2Cb%26label%3Da%29b%26q%3D%22hi%22%26r%3Da%5Db%7Dc%5Cd%26token%3DsecDelims&ok=1',
        ['secDelims'],
        ['[REDACTED]', '&ok=1'],
      ],
      [
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%23msg%3Da%20b%26access_token%3DsecHashSp&ok=1',
        ['secHashSp'],
        ['[REDACTED]', '&ok=1'],
      ],
      [
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Fnote%3D138%25201234%25205678&ok=1',
        ['138', '1234', '5678'],
        ['[REDACTED_PHONE]', '&ok=1'],
      ],
      [
        'https://a.com/?next=https%253A%252F%252Fb.com%252F%253Ftoken%253DdblTokSec%2526ok%253D1&p=2',
        ['dblTokSec'],
        ['[REDACTED]', '&p=2'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fuser%3Asecretpass%40b.com%2Fdashboard',
        ['user', 'secretpass'],
        ['[REDACTED]', 'b.com'],
      ],
      [
        'https://a.com/?next=%2F%2Fuser%3Apass%40b.com%2F%3Ftoken%3DsPR',
        ['user', 'pass', 'sPR'],
        ['[REDACTED]'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fnote%3D%252B8613812345678%26ok%3D1',
        ['13812345678'],
        ['[REDACTED_PHONE]'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Ftoken%3DsZZ%26bad%3D%ZZ&ok=1',
        ['sZZ'],
        ['[REDACTED]', '&ok=1'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fbad%3D%E0%A4%A%26token%3DsBadUtf8&ok=1',
        ['sBadUtf8'],
        ['[REDACTED]', '&ok=1'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fnote%3D%2B1%2B%28234%29%2B567-8901&ok=1',
        ['234', '567', '8901'],
        ['[REDACTED_PHONE]', '&ok=1'],
      ],
      [
        'https://example.com/?redirect=https%3A%2F%2Fother.com%2F%3Ftoken%3DsecTok%20part2&ok=1',
        ['secTok', 'part2'],
        ['[REDACTED]', '&ok=1'],
      ],
    ];
    for (const [input, leaks, mustContain] of encodedRedirectCases) {
      const once =
        input instanceof URL ? String(scrubSensitiveValue(input)) : scrubSensitiveText(input);
      for (const l of leaks) expect(once).not.toContain(l);
      for (const m of mustContain) expect(once).toContain(m);
      expect(scrubSensitiveText(once)).toBe(once);
    }
  });

  it('Fix D: stops greedy E.164 matches from swallowing adjacent CN mobiles and supports %2D separators', () => {
    expect(scrubSensitiveText('+1 234 567 8901 138 1234 5678')).toBe(
      '[REDACTED_PHONE] [REDACTED_PHONE]'
    );
    expect(scrubSensitiveText('+1 234 567 8901 138 1234\n5678')).toBe(
      '[REDACTED_PHONE] [REDACTED_PHONE]'
    );
    expect(scrubSensitiveText('+1 (234) 567-8901 138 1234\n5678')).toBe(
      '[REDACTED_PHONE] [REDACTED_PHONE]'
    );
    expect(scrubSensitiveText('+1 234 567 8901 13812345678')).toBe(
      '[REDACTED_PHONE] [REDACTED_PHONE]'
    );
    expect(scrubSensitiveText('%2B1%20234%20567%208901%20138%201234%205678')).toBe(
      '[REDACTED_PHONE]%20[REDACTED_PHONE]'
    );
    expect(scrubSensitiveText('%2B1%2D%28234%29%2D567%2D8901')).toBe('[REDACTED_PHONE]');
    expect(scrubSensitiveText('+1%2D%28234%29%2D567%2D8901')).toBe('[REDACTED_PHONE]');
    expect(scrubSensitiveText('https://example.com/?note=138%2D1234%2D5678&ok=1')).toBe(
      'https://example.com/?note=[REDACTED_PHONE]&ok=1'
    );
    expect(
      String(scrubSensitiveValue(new URL('https://example.com/?note=138%2D1234%2D5678&ok=1')))
    ).toBe('https://example.com/?note=[REDACTED_PHONE]&ok=1');
    expect(scrubSensitiveText('+1 (234) 5 6 7 8 9 0 1 2 3 4 5 6 7 8')).toBe('[REDACTED_PHONE]');
    expect(scrubSensitiveText('+12345678901234')).toBe('[REDACTED_PHONE]');

    const dense =
      '+1 234 567 8901 '.repeat(109) + '138 1234\n5678 ' + 'z'.repeat(600_000);
    const denseOut = scrubSensitiveText(dense);
    expect(denseOut.endsWith('...[TRUNCATED]')).toBe(true);
    expect(denseOut).not.toContain('138');
    expect(denseOut).not.toContain('1234');
    expect(denseOut).not.toContain('5678');
  });

  it('Fix E: redacts triple-backslash quoted Bearer tokens inside double-encoded JSON while preserving valid JSON and emoji', () => {
    const raw = JSON.stringify({
      body: JSON.stringify({ h: 'Bearer "tok%20$secret"', next: 'ok' }),
    });
    const once = scrubSensitiveText(raw);
    const outer = JSON.parse(once) as { body: string };
    expect(JSON.parse(outer.body)).toEqual({ h: 'Bearer "[REDACTED]"', next: 'ok' });
    expect(once).not.toContain('tok');
    expect(once).not.toContain('$secret');
    expect(scrubSensitiveText(once)).toBe(once);

    const unclosed = JSON.stringify({
      body: JSON.stringify({ h: 'Bearer "tok123', next: 'ok' }),
    });
    const scrubbedUnclosed = scrubSensitiveText(unclosed);
    const parsedUnclosed = JSON.parse(scrubbedUnclosed) as { body: string };
    expect(JSON.parse(parsedUnclosed.body)).toEqual({ h: 'Bearer "[REDACTED]', next: 'ok' });
    expect(scrubSensitiveText(scrubbedUnclosed)).toBe(scrubbedUnclosed);

    expect(scrubSensitiveText('Bearer tok123🏋️')).toBe('Bearer [REDACTED]🏋️');
  });

  it('Gen3 Group A: handles malformed UTF-8 percent decoding, mixed/unanchored form-+ E.164, hyphen-prefixed keys, and URL/redirect polish', () => {
    // 1. Zero-exception byte-level UTF-8 percent decoder edge cases (valid, overlong, surrogate, >U+10FFFF, partial).
    const utf8Cases: Array<[string, string[], string[]]> = [
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fbad%3D%E0%A4%26token%3DsPart1&ok=1',
        ['sPart1'],
        ['%25E0%25A4%26token%3D[REDACTED]', '&ok=1'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fbad%3D%C2%C3%A9%26token%3DsPart2&ok=1',
        ['sPart2'],
        ['%25C2%C3%A9', '[REDACTED]', '&ok=1'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fbad%3D%ED%A0%80%26f%3D%F4%90%80%80%26o%3D%E0%80%AF%26o2%3D%F0%80%80%AF%26o3%3D%C0%AF%26e%3D%F0%9F%8F%8B%EF%B8%8F%26token%3DsUtf8&ok=1',
        ['sUtf8'],
        [
          '%25ED%25A0%2580',
          '%25F4%2590%2580%2580',
          '%25E0%2580%25AF',
          '%25F0%2580%2580%25AF',
          '%25C0%25AF',
          '%F0%9F%8F%8B%EF%B8%8F',
          '[REDACTED]',
          '&ok=1',
        ],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fbad%3D%FF%26%25ZZ%26%%26token%3DsMixed&ok=1',
        ['sMixed'],
        ['%25FF', '[REDACTED]', '&ok=1'],
      ],
    ];
    for (const [raw, leaks, mustContain] of utf8Cases) {
      const once = scrubSensitiveText(raw);
      for (const l of leaks) expect(once).not.toContain(l);
      for (const m of mustContain) expect(once).toContain(m);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 2(a). Mixed-separator E.164 + CN mobile in URL params and encoded redirects.
    const mixedPhoneCases: Array<[string | URL, string[], string]> = [
      [
        'https://example.com/?note=%2B1+234+567+8901%20138%201234%205678&ok=1',
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]%20[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=+1+234+567+8901%20138%201234%205678&ok=1',
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]%20[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=+1+234+567+8901+138%2D1234%2D5678&ok=1',
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]+[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=+1+234+567+8901+138-1234-5678&ok=1',
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]+[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=+1+234+567+8901+138-1234%205678&ok=1',
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]+[REDACTED_PHONE]&ok=1',
      ],
      [
        new URL('https://example.com/?note=+1+234+567+8901+138%201234%205678'),
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]+[REDACTED_PHONE]',
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fnote%3D%2B1%2B234%2B567%2B8901%2520138%25201234%25205678&ok=1',
        ['1234', '5678'],
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%3Fnote%3D[REDACTED_PHONE]%2520[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=%2B1+234+567+8901+138+1234%205678&ok=1',
        ['1234', '5678'],
        'https://example.com/?note=[REDACTED_PHONE]+[REDACTED_PHONE]&ok=1',
      ],
    ];
    for (const [input, leaks, expected] of mixedPhoneCases) {
      const once =
        input instanceof URL ? String(scrubSensitiveValue(input)) : scrubSensitiveText(input);
      expect(once).toBe(expected);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 2(b). Unanchored global FORM_URL_PLUS_E164_REGEX (prefixed, repeated, encoded redirects, dense >524KB).
    const unanchoredPhoneCases: Array<[string, string]> = [
      [
        'https://example.com/?note=call++1+234+567+8901&ok=1',
        'https://example.com/?note=call+[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=tel:+1+234+567+8901&ok=1',
        'https://example.com/?note=tel:[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=+1+234+567+8901+and++1+415+555+2671',
        'https://example.com/?note=[REDACTED_PHONE]+and+[REDACTED_PHONE]',
      ],
      [
        'https://example.com/?phones=+1+234+567+8901,+1+310+555+0199&ok=1',
        'https://example.com/?phones=[REDACTED_PHONE],[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?p=+1+234+567+8901%20+1+310+555+0199&ok=1',
        'https://example.com/?p=[REDACTED_PHONE]%20[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?phones=%2B1+234+567+8901,+1+310+555+0199&ok=1',
        'https://example.com/?phones=[REDACTED_PHONE],[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?total=1+2+3+4+5+6+7+8+9',
        'https://example.com/?total=1+2+3+4+5+6+7+8+9',
      ],
      [
        'https://example.com/?total=100+200+300+400',
        'https://example.com/?total=100+200+300+400',
      ],
      [
        'https://example.com/?sum=1+100+200+300+400',
        'https://example.com/?sum=1+100+200+300+400',
      ],
    ];
    for (const [raw, expected] of unanchoredPhoneCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const encPhonesDbl = scrubSensitiveText(
      'https://example.com/?next=https%253A%252F%252Fa.com%252F%253Fp%253D%252B1%252B234%252B567%252B8901%252C%252B1%252B310%252B555%252B0199'
    );
    expect(encPhonesDbl).not.toContain('8901');
    expect(encPhonesDbl).not.toContain('0199');
    expect(scrubSensitiveText(encPhonesDbl)).toBe(encPhonesDbl);

    const densePlusPhones =
      'https://example.com/?note=' + '+1+234+567+8901+'.repeat(120) + '13812345678 ' + 'z'.repeat(600_000);
    const densePlusOut = scrubSensitiveText(densePlusPhones);
    expect(densePlusOut).not.toContain('234');
    expect(densePlusOut).not.toContain('8901');
    expect(densePlusOut).not.toContain('138');
    expect(densePlusOut.endsWith('...[TRUNCATED]')).toBe(true);

    // 3. RAW_AUTH_OR_COOKIE_HEADER_REGEX must not match hyphen-prefixed keys or corrupt JSON.
    const benignHyphenJson: Array<[string, Record<string, string>]> = [
      [
        '{"url":"https://example.com/?accept-cookie=true&ok=1","next":"ok"}',
        { url: 'https://example.com/?accept-cookie=true&ok=1', next: 'ok' },
      ],
      [
        '{"url":"https://example.com/?my-cookie=abc&ok=1","next":"ok"}',
        { url: 'https://example.com/?my-cookie=abc&ok=1', next: 'ok' },
      ],
      [
        '{"url":"https://example.com/?x-authorization=abc&ok=1","next":"ok"}',
        { url: 'https://example.com/?x-authorization=abc&ok=1', next: 'ok' },
      ],
      [
        '{"url":"https://example.com/?oauth-authorization=yes&ok=1","next":"ok"}',
        { url: 'https://example.com/?oauth-authorization=yes&ok=1', next: 'ok' },
      ],
      [
        '{"url":"https://example.com/?has-authorization=true&ok=1","next":"ok"}',
        { url: 'https://example.com/?has-authorization=true&ok=1', next: 'ok' },
      ],
      [
        '{"msg":"x-cookie=secret","next":"ok"}',
        { msg: 'x-cookie=secret', next: 'ok' },
      ],
    ];
    for (const [raw, expectedObj] of benignHyphenJson) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual(expectedObj);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 4(a). Literal-space auth / quoted JSON cookie / semicolon inside URL ranges without breaking JSON or &ok=1.
    const urlJsonAuthCookieCases: Array<[string, Record<string, string>, string[]]> = [
      [
        '{"url":"https://example.com/?a=1&Authorization=Basic secret123","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['secret123'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=Bearer tokSecret123","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['tokSecret123'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=Token tokSecret456","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['tokSecret456'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=Digest username=alice, response=deadbeef","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['alice', 'deadbeef'],
      ],
      [
        '{"url":"https://example.com/?a=1&Proxy-Authorization=Basic pSecret123","next":"ok"}',
        { url: 'https://example.com/?a=1&Proxy-Authorization=[REDACTED]', next: 'ok' },
        ['pSecret123'],
      ],
      [
        '{"url":"https://example.com/?a=1&Cookie=sid=1; extra=cSecret123","next":"ok"}',
        { url: 'https://example.com/?a=1&Cookie=[REDACTED]', next: 'ok' },
        ['cSecret123'],
      ],
      [
        '{"url":"https://a.com/?Authorization=[REDACTED] Basic realSec","next":"ok"}',
        { url: 'https://a.com/?Authorization=[REDACTED]', next: 'ok' },
        ['realSec'],
      ],
      [
        '{"url":"https://a.com/?Authorization=[REDACTED]\\tBasic realTab","next":"ok"}',
        { url: 'https://a.com/?Authorization=[REDACTED]', next: 'ok' },
        ['realTab'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=[REDACTED]\u00a0Basic realSec","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['realSec'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=s1;sid=sec","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['sid=sec'],
      ],
      [
        '{"url":"https://example.com/?Proxy-Authorization=s1;realm=x","next":"ok"}',
        { url: 'https://example.com/?Proxy-Authorization=[REDACTED]', next: 'ok' },
        ['realm=x'],
      ],
    ];
    for (const [raw, expectedObj, leaks] of urlJsonAuthCookieCases) {
      const normalizedRaw = raw.replace('\\t', '\t');
      const once = scrubSensitiveText(normalizedRaw);
      expect(JSON.parse(once)).toEqual(expectedObj);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const dblAuthSemi = JSON.stringify({
      body: JSON.stringify({
        url: 'https://example.com/?a=1&Authorization=s1;sid=sec',
        next: 'ok',
      }),
    });
    const scrubbedDblAuthSemi = scrubSensitiveText(dblAuthSemi);
    expect(JSON.parse((JSON.parse(scrubbedDblAuthSemi) as { body: string }).body)).toEqual({
      url: 'https://example.com/?a=1&Authorization=[REDACTED]',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedDblAuthSemi)).toBe(scrubbedDblAuthSemi);

    expect(scrubSensitiveText('https://example.com/?a=1&Authorization=Basic secret123&ok=1')).toBe(
      'https://example.com/?a=1&Authorization=[REDACTED]&ok=1'
    );
    expect(
      scrubSensitiveText('https://example.com/?Authorization=Basic%20sec;realm=foo&ok=1')
    ).toBe('https://example.com/?Authorization=[REDACTED]&ok=1');

    // 4(b). Pass 2 on double-encoded redirect head even when %23 / %3F delimiter is present.
    const pass2Cases: Array<[string, string[]]> = [
      [
        'https://a.com/?next=https%253A%252F%252Fb.com%252F%253Ftoken%253DdblAnchorSec%23top&p=2',
        ['dblAnchorSec'],
      ],
      [
        'https://a.com/?next=https%253A%252F%252Fb.com%252F%253Ftoken%253DdblQSec%3Ffoo%3Dbar&p=2',
        ['dblQSec'],
      ],
      [
        'https://a.com/?next=https%253A%252F%252Fuser%253Asecretpass%2540localhost%253A3000%252F%23frag&ok=1',
        ['secretpass'],
      ],
      [
        'https://a.com/?next=%252F%252Fuser%253Apass%2540localhost%253A3000%252F%23frag&ok=1',
        ['user', 'pass'],
      ],
    ];
    for (const [raw, leaks] of pass2Cases) {
      const once = scrubSensitiveText(raw);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(once).toContain('[REDACTED]');
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 4(c). Bearer/JWT/Email/GPS redactors inside decoded redirects (with and without token=s1).
    const sampleJwt =
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const decodedPiiCases: Array<[string, string[], string[]]> = [
      [
        `https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3D${sampleJwt}%26ok%3D1`,
        ['eyJhbGciOiJIUzI1NiJ9'],
        ['[REDACTED_JWT]'],
      ],
      [
        `https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3D${sampleJwt}%26token%3Ds1`,
        ['eyJhbGciOiJIUzI1NiJ9', 's1'],
        ['[REDACTED_JWT]', '[REDACTED]'],
      ],
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3DBearer%20encBearerSec%26ok%3D1',
        ['encBearerSec'],
        ['[REDACTED]'],
      ],
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3DBearer%20bSec%26token%3Ds1',
        ['bSec', 's1'],
        ['[REDACTED]'],
      ],
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3Dalice%40example.com%26ok%3D1',
        ['alice', 'example.com%26ok'],
        ['[REDACTED_EMAIL]'],
      ],
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3D31.230416%2C121.473701%26ok%3D1',
        ['31.230416', '121.473701'],
        ['[REDACTED_GPS]'],
      ],
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F31.230416%2C121.473701',
        ['31.230416', '121.473701'],
        ['[REDACTED_GPS]'],
      ],
    ];
    for (const [raw, leaks, mustContain] of decodedPiiCases) {
      const once = scrubSensitiveText(raw);
      for (const l of leaks) expect(once).not.toContain(l);
      for (const m of mustContain) expect(once).toContain(m);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 4(d). Leading %20 before encoded proto-rel and unencoded nested //user:pass@.
    const nestedProtoCases: Array<[string | URL, string[], string[]]> = [
      [
        'https://example.com/?next=%20%2F%2Falice%3As3cr3t%40localhost%3A8080%2F%3Ftoken%3Ds1',
        ['alice', 's3cr3t', 's1'],
        ['[REDACTED]'],
      ],
      [
        'https://example.com/?next=%20%252F%252Falice%253As3cr3t%2540localhost%253A8080%252F%253Ftoken%253Ds1',
        ['alice', 's3cr3t', 's1'],
        ['[REDACTED]'],
      ],
      [
        'https://example.com/?next=//alice:s3cr3t@localhost:8080/?token=s1',
        ['alice', 's3cr3t', 's1'],
        ['//[REDACTED]:[REDACTED]@localhost:8080/?token=[REDACTED]'],
      ],
      [
        'https://example.com/?next=//alice:s3cr3t@evil.com/?token=s1',
        ['alice', 's3cr3t', 's1'],
        ['//[REDACTED]:[REDACTED]@evil.com/?token=[REDACTED]'],
      ],
      [
        'https://example.com/?next=//user:protoPass@intranet/&ok=1',
        ['user', 'protoPass'],
        ['//[REDACTED]:[REDACTED]@intranet/&ok=1'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fc.com%2F%3Fdest%3D//user:pass@b.com',
        ['user', 'pass'],
        ['[REDACTED]'],
      ],
      [
        new URL('https://a.com/?next=//user:pass@localhost:3000/?token=s1'),
        ['user', 'pass', 's1'],
        ['//[REDACTED]:[REDACTED]@localhost:3000/?token=[REDACTED]'],
      ],
    ];
    for (const [input, leaks, mustContain] of nestedProtoCases) {
      const once =
        input instanceof URL ? String(scrubSensitiveValue(input)) : scrubSensitiveText(input);
      for (const l of leaks) expect(once).not.toContain(l);
      for (const m of mustContain) expect(once).toContain(m);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    expect(scrubSensitiveText('https://example.com/?next=//example.com/path')).toBe(
      'https://example.com/?next=//example.com/path'
    );

    // 4(e). Full horizontal whitespace skip in isAfterRedactedUrlParam / consumeUrlAuthTail.
    for (const ws of ['\u0000', '\u000b', '\u000c', '\u001c', '\u001d', '\u001e', '\u001f', '\u2028', '\u2029']) {
      const raw = `https://example.com/?Authorization=[REDACTED]${ws}Basic secVal999`;
      const once = scrubSensitiveText(raw);
      expect(once).not.toContain('secVal999');
      expect(once).toContain('[REDACTED]');
      expect(scrubSensitiveText(once)).toBe(once);
    }
    expect(scrubSensitiveText('https://example.com/?Authorization=[REDACTED]\nBasic tier info')).toBe(
      'https://example.com/?Authorization=[REDACTED]\nBasic tier info'
    );
  });

  it('Gen3 Wave 2: fixes safeDecodeUrlKey, Digest%20, quoted-JSON prefixes, Auth ;+ws, encoded/path proto-rel, Fix D boundaries/nl, and redirect KV GPS', () => {
    // 1. safeDecodeUrlKey: zero-exception malformed keys + double-encoded sensitive keys still decode.
    const keyDecodeCases: Array<[string, string]> = [
      ['https://example.com/?%FF=1&%FFauth=2&%E0%A4=3&%FF%20=4&ok=1', 'https://example.com/?%FF=1&%FFauth=2&%E0%A4=3&%FF%20=4&ok=1'],
      ['https://example.com/?%2561uthorization=secKey1&access%255Ftoken=secKey2&ok=1', 'https://example.com/?%2561uthorization=[REDACTED]&access%255Ftoken=[REDACTED]&ok=1'],
    ];
    for (const [raw, expected] of keyDecodeCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 2. Digest%20 / Digest%09 with literal comma (and mixed comma+space), preserving Basic%20abc,next=ok.
    const digestCases: Array<[string, string, string[]]> = [
      [
        'https://example.com/?a=1&Authorization=Digest%20username=alice,response=deadbeef&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['alice', 'deadbeef'],
      ],
      [
        'https://example.com/?a=1&Authorization=Digest%09realm=foo,response=deadbeef&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['deadbeef'],
      ],
      [
        'https://example.com/?a=1&Authorization=Digest%20username=alice, response=deadbeef&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['alice', 'deadbeef'],
      ],
      [
        'https://example.com/?a=1&Authorization=Basic%20abc,next=ok',
        'https://example.com/?a=1&Authorization=[REDACTED],next=ok',
        ['abc'],
      ],
    ];
    for (const [raw, expected, leaks] of digestCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    const digestJson =
      '{"url":"https://example.com/?a=1&Authorization=Digest%20username=alice,response=deadbeef","next":"ok"}';
    const scrubbedDigestJson = scrubSensitiveText(digestJson);
    expect(JSON.parse(scrubbedDigestJson)).toEqual({
      url: 'https://example.com/?a=1&Authorization=[REDACTED]',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedDigestJson)).toBe(scrubbedDigestJson);

    // 3(a). isQuotedJsonUrlStart handles leading whitespace / prefixes / JSON arrays / double-encoded JSON.
    const prefixedCookieJsonCases: Array<[string, Record<string, unknown>, string[]]> = [
      [
        '{"url":" https://example.com/?a=1&Cookie=sid=1; extra=cSecLeadSp","next":"ok"}',
        { url: ' https://example.com/?a=1&Cookie=[REDACTED]', next: 'ok' },
        ['cSecLeadSp'],
      ],
      [
        '{"url":"GET https://example.com/?a=1&Cookie=sid=1; extra=cSecGet","next":"ok"}',
        { url: 'GET https://example.com/?a=1&Cookie=[REDACTED]', next: 'ok' },
        ['cSecGet'],
      ],
      [
        '{"msg":"See https://example.com/?a=1&Cookie=sid=1; extra=cSecSee","next":"ok"}',
        { msg: 'See https://example.com/?a=1&Cookie=[REDACTED]', next: 'ok' },
        ['cSecSee'],
      ],
      [
        '{"msg":"url=https://example.com/?a=1&Cookie=sid=1; extra=cSecUrlPfx","next":"ok"}',
        { msg: 'url=https://example.com/?a=1&Cookie=[REDACTED]', next: 'ok' },
        ['cSecUrlPfx'],
      ],
      [
        '{"msg":"See https://example.com/?a=1&Set-Cookie=sid=1; HttpOnly; extra=scSecSee","next":"ok"}',
        { msg: 'See https://example.com/?a=1&Set-Cookie=[REDACTED]', next: 'ok' },
        ['scSecSee'],
      ],
      [
        '{"msg":"See https://example.com/?a=1&Cookie=sid=1; extra=cSecSee&ok=1","next":"ok"}',
        { msg: 'See https://example.com/?a=1&Cookie=[REDACTED]&ok=1', next: 'ok' },
        ['cSecSee'],
      ],
      [
        '{"urls":["See https://example.com/?a=1&Cookie=sid=1; extra=cSecArr"],"next":"ok"}',
        { urls: ['See https://example.com/?a=1&Cookie=[REDACTED]'], next: 'ok' },
        ['cSecArr'],
      ],
    ];
    for (const [raw, expectedObj, leaks] of prefixedCookieJsonCases) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual(expectedObj);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    const dblPrefixedCookie = JSON.stringify({
      body: JSON.stringify({
        msg: 'See https://example.com/?a=1&Cookie=sid=1; extra=dblMsgCookie',
        next: 'ok',
      }),
    });
    const scrubbedDblPrefixedCookie = scrubSensitiveText(dblPrefixedCookie);
    expect(JSON.parse((JSON.parse(scrubbedDblPrefixedCookie) as { body: string }).body)).toEqual({
      msg: 'See https://example.com/?a=1&Cookie=[REDACTED]',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedDblPrefixedCookie)).toBe(scrubbedDblPrefixedCookie);
    expect(scrubSensitiveText('https://example.com/?a=1;Cookie=abc; next=ok')).toBe(
      'https://example.com/?a=1;Cookie=[REDACTED]; next=ok'
    );
    expect(scrubSensitiveText('said "hi" https://example.com/?a=1&Cookie=abc; next=ok')).toBe(
      'said "hi" https://example.com/?a=1&Cookie=[REDACTED]; next=ok'
    );
    expect(scrubSensitiveText('{"msg":"a:"} https://example.com/?a=1&Cookie=abc; next=ok')).toBe(
      '{"msg":"a:"} https://example.com/?a=1&Cookie=[REDACTED]; next=ok'
    );

    // 3(b). Authorization= / Proxy-Authorization= with ';' + horizontal whitespace.
    const authSemiWsJsonCases: Array<[string, Record<string, string>, string[]]> = [
      [
        '{"url":"https://example.com/?a=1&Authorization=Basic%20sec; sid=sec1","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['sid=sec1'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=Basic secret123; sid=sec2","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['secret123', 'sid=sec2'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=[REDACTED]; Basic realSec","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['realSec'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=s1; Basic realSec","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['realSec'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=Basic%20sec;\tsid=secTab","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['secTab'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=[REDACTED];\u000bBasic realVt","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['realVt'],
      ],
      [
        '{"url":"https://example.com/?a=1&Authorization=Bearer tok1; sid=secBearer","next":"ok"}',
        { url: 'https://example.com/?a=1&Authorization=[REDACTED]', next: 'ok' },
        ['tok1', 'secBearer'],
      ],
      [
        '{"url":"https://example.com/?a=1&Proxy-Authorization=Basic pSec; sid=secProxy","next":"ok"}',
        { url: 'https://example.com/?a=1&Proxy-Authorization=[REDACTED]', next: 'ok' },
        ['pSec', 'secProxy'],
      ],
    ];
    for (const [raw, expectedObj, leaks] of authSemiWsJsonCases) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual(expectedObj);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    expect(
      scrubSensitiveText('https://example.com/?a=1&Authorization=Basic%20sec; sid=sec&ok=1')
    ).toBe('https://example.com/?a=1&Authorization=[REDACTED]&ok=1');
    expect(
      scrubSensitiveText('https://example.com/?a=1&Authorization=[REDACTED]; Basic realSec&ok=1')
    ).toBe('https://example.com/?a=1&Authorization=[REDACTED]&ok=1');
    const dblAuthSemiWs = JSON.stringify({
      body: JSON.stringify({
        url: 'https://example.com/?a=1&Authorization=Basic%20sec; sid=dblSec',
        next: 'ok',
      }),
    });
    const scrubbedDblAuthSemiWs = scrubSensitiveText(dblAuthSemiWs);
    expect(JSON.parse((JSON.parse(scrubbedDblAuthSemiWs) as { body: string }).body)).toEqual({
      url: 'https://example.com/?a=1&Authorization=[REDACTED]',
      next: 'ok',
    });
    expect(scrubSensitiveText(scrubbedDblAuthSemiWs)).toBe(scrubbedDblAuthSemiWs);

    // 4. Nested //user:pass@ with %C2%A0, %20//, %2520//, foo%20//, and scheme-URL path //user:pass@.
    const nestedAuthCases: Array<[string, string[]]> = [
      ['https://example.com/?next=%20//user:pass@localhost:8080/', ['user', 'pass']],
      ['https://example.com/?next=%20//user:pass@intranet/', ['user', 'pass']],
      ['https://example.com/?next=%20//user:pass@evil.com/path', ['user', 'pass']],
      ['https://example.com/?next=%2520//user:pass@localhost:8080/', ['user', 'pass']],
      ['https://example.com/?next=foo%20//user:pass@localhost:8080/', ['user', 'pass']],
      ['https://example.com/?next=%C2%A0%2F%2Fuser%3Apass%40localhost%3A8080%2F', ['user', 'pass']],
      [
        'https://example.com/?next=%25C2%25A0%252F%252Fuser%253Apass%2540localhost%253A8080%252F',
        ['user', 'pass'],
      ],
      ['https://a.com/?next=https%3A%2F%2Fc.com%2Fpath%20//user:pass@localhost:8080/', ['user', 'pass']],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%2Fuser%3Apass%40localhost%3A8080%2F',
        ['user', 'pass'],
      ],
      [
        'https://a.com/?next=https%253A%252F%252Fb.com%252F%252Fuser%253Apass%2540localhost%253A8080%252F',
        ['user', 'pass'],
      ],
      [
        'https://a.com/?next=https%3A%2F%2Fb.com%2F%2Fuser%3Apass%40localhost%3A8080%2F%3Fok%3D1',
        ['user', 'pass'],
      ],
      ['https://a.com/?next=https://b.com//user:pass@localhost:8080/', ['user', 'pass']],
      ['https://a.com/?next=https://b.com//user:pass@localhost:8080/?ok=1', ['user', 'pass']],
    ];
    for (const [raw, leaks] of nestedAuthCases) {
      const once = scrubSensitiveText(raw);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(once).toMatch(/\[REDACTED\](?::|%3A|%253A)\[REDACTED\]/);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    expect(scrubSensitiveText('https://example.com/')).toBe('https://example.com/');
    expect(scrubSensitiveText('https://example.com/foo@bar')).toBe('https://example.com/foo@bar');
    expect(scrubSensitiveText('https://a.com/?next=https://b.com//pkg@1.0.0')).toBe(
      'https://a.com/?next=https://b.com//pkg@1.0.0'
    );

    // 5. Fix D: )/] boundaries, ';' phone segment without '=', and newline-split %2B E.164 + CN mobile.
    const fixDW2Cases: Array<[string, string]> = [
      [
        'https://example.com/?phones=(%2B1+234+567+8901)+1+310+555+0199',
        'https://example.com/?phones=([REDACTED_PHONE])[REDACTED_PHONE]',
      ],
      [
        'https://example.com/?phones=(+1+234+567+8901)+1+310+555+0199',
        'https://example.com/?phones=([REDACTED_PHONE])[REDACTED_PHONE]',
      ],
      [
        'https://example.com/?phones=[+1+234+567+8901]+1+310+555+0199',
        'https://example.com/?phones=[[REDACTED_PHONE]][REDACTED_PHONE]',
      ],
      [
        'https://example.com/?phones=%28%2B1+234+567+8901%29+1+310+555+0199',
        'https://example.com/?phones=%28[REDACTED_PHONE]%29[REDACTED_PHONE]',
      ],
      [
        'https://example.com/?phones=%5B+1+234+567+8901%5D+1+310+555+0199',
        'https://example.com/?phones=%5B[REDACTED_PHONE]%5D[REDACTED_PHONE]',
      ],
      [
        'https://example.com/?note=num;+1+234+567+8901&ok=1',
        'https://example.com/?note=num;[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?note=num;+1+234+567+8901;token=secret&ok=1',
        'https://example.com/?note=num;[REDACTED_PHONE];token=[REDACTED]&ok=1',
      ],
      [
        'https://example.com/?p=%2B1+234%20567%2D8901-138\n1234\n5678&ok=1',
        'https://example.com/?p=[REDACTED_PHONE]-[REDACTED_PHONE]&ok=1',
      ],
      [
        'https://example.com/?total=1+2+3+4+5+6+7+8+9',
        'https://example.com/?total=1+2+3+4+5+6+7+8+9',
      ],
    ];
    for (const [raw, expected] of fixDW2Cases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 6. Decoded redirect KV_GPS_REGEX runs before scrubUrlParamSegment so ';lon=' does not leak latitude.
    const kvGpsRedirectCases: Array<[string, string[]]> = [
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3Dlat%3D31.230416%3Blon%3D121.473701%26ok%3D1',
        ['31.230416', '121.473701'],
      ],
      [
        'https://example.com/?next=https%3A%2F%2Fevil.com%2F%3Fnote%3Dlat%3D31.230416%2Clon%3D121.473701%26ok%3D1',
        ['31.230416', '121.473701'],
      ],
    ];
    for (const [raw, leaks] of kvGpsRedirectCases) {
      const once = scrubSensitiveText(raw);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(once).toContain('[REDACTED_GPS]');
      expect(once).toContain('%26ok%3D1');
      expect(scrubSensitiveText(once)).toBe(once);
    }
  });

  it('Gen3 Wave 3: fixes URL-auth %20/%09/+/control-ws & space-before-semi, multi-param JSON, JSON arrays, bare //user:pass@, newline-split + CN, plain KV GPS, and proto-rel path auth', () => {
    // 1. URL-auth %20 / %09 / Digest+ / control-ws (\u0000, \u001c-\u001f) & space-before-';'.
    const authW3Plain: Array<[string, string, string[]]> = [
      [
        'https://example.com/?a=1&Authorization=[REDACTED] Basic%20realPctSec&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['realPctSec'],
      ],
      [
        'https://example.com/?a=1&Authorization=[REDACTED]; Basic%20realPctSec&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['realPctSec'],
      ],
      [
        'https://example.com/?a=1&Authorization=[REDACTED] Basic\u0000realSec&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['realSec'],
      ],
      [
        'https://example.com/?a=1&Authorization=[REDACTED] Basic\u001creal1c&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['real1c'],
      ],
      [
        'https://example.com/?a=1&Authorization=[REDACTED] Basic\u001freal1f&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['real1f'],
      ],
      [
        'https://example.com/?a=1&Authorization=[REDACTED];\tDigest%09username=alice,response=deadbeef&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['alice', 'deadbeef'],
      ],
      [
        'https://example.com/?a=1&Authorization=Basic%20abc; Bearer%20realPctB&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['abc', 'realPctB'],
      ],
      [
        'https://example.com/?a=1&Authorization=Basic%20abc; Digest%20username=alice,response=deadbeef&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['alice', 'deadbeef'],
      ],
      [
        'https://example.com/?a=1&Authorization=Digest+username=alice,response=deadbeef&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['alice', 'deadbeef'],
      ],
      [
        'https://example.com/?a=1&Authorization=Basic secret123 ; sid=afterSpSemi&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['secret123', 'afterSpSemi'],
      ],
      [
        'https://example.com/?a=1&Authorization=[REDACTED] ; sid=afterSpSemi&ok=1',
        'https://example.com/?a=1&Authorization=[REDACTED]&ok=1',
        ['afterSpSemi'],
      ],
      [
        'https://example.com/?a=1&Authorization=Basic%20abc,next=ok',
        'https://example.com/?a=1&Authorization=[REDACTED],next=ok',
        ['abc'],
      ],
      [
        'https://example.com/?a=1&Authorization=Basic secret123 ; see docs',
        'https://example.com/?a=1&Authorization=[REDACTED] ; see docs',
        ['secret123'],
      ],
      [
        'https://example.com/?a=1;Cookie=abc; next=ok',
        'https://example.com/?a=1;Cookie=[REDACTED]; next=ok',
        [],
      ],
    ];
    for (const [raw, expected, leaks] of authW3Plain) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    const authW3Json: Array<[string, string[]]> = [
      ['{"url":"https://example.com/?a=1&Authorization=[REDACTED] Basic%20realPctSec","next":"ok"}', ['realPctSec']],
      ['{"url":"https://example.com/?a=1&Authorization=[REDACTED]; Basic%20realPctSec","next":"ok"}', ['realPctSec']],
      ['{"url":"https://example.com/?a=1&Authorization=Basic%20abc; Bearer%20realPctB","next":"ok"}', ['realPctB']],
      ['{"url":"https://example.com/?a=1&Authorization=Basic%20abc; Digest%20username=alice,response=deadbeef","next":"ok"}', ['alice', 'deadbeef']],
      ['{"url":"https://example.com/?a=1&Authorization=Digest+username=alice,response=deadbeef","next":"ok"}', ['alice', 'deadbeef']],
      ['{"url":"https://example.com/?a=1&Authorization=Basic secret123 ; sid=afterSpSemi","next":"ok"}', ['secret123', 'afterSpSemi']],
      ['{"url":"https://example.com/?a=1&Authorization=[REDACTED] ; sid=afterSpSemi","next":"ok"}', ['afterSpSemi']],
    ];
    for (const [raw, leaks] of authW3Json) {
      const once = scrubSensitiveText(raw);
      expect(JSON.parse(once)).toEqual({
        url: 'https://example.com/?a=1&Authorization=[REDACTED]',
        next: 'ok',
      });
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    const rawNulJson = '{"url":"https://example.com/?a=1&Authorization=[REDACTED] Basic\u0000realSec","next":"ok"}';
    const scrubbedRawNulJson = scrubSensitiveText(rawNulJson);
    expect(scrubbedRawNulJson).not.toContain('realSec');
    expect(scrubbedRawNulJson).toContain('"next":"ok"');
    expect(scrubSensitiveText(scrubbedRawNulJson)).toBe(scrubbedRawNulJson);

    // 2. scrubPlainUrlParams keeps valid JSON across space-containing non-auth params followed by a 2nd Authorization=.
    const multiParamUrl =
      'https://example.com/?a=1&Authorization=Basic s1&msg=hi there&Authorization=Basic s2';
    const expectedMultiParamUrl =
      'https://example.com/?a=1&Authorization=[REDACTED]&msg=hi there&Authorization=[REDACTED]';
    const singleMultiParam = JSON.stringify({ url: multiParamUrl, next: 'ok' });
    const scrubbedSingleMultiParam = scrubSensitiveText(singleMultiParam);
    expect(JSON.parse(scrubbedSingleMultiParam)).toEqual({
      url: expectedMultiParamUrl,
      next: 'ok',
    });
    expect(scrubbedSingleMultiParam).not.toContain('s1');
    expect(scrubbedSingleMultiParam).not.toContain('s2');
    expect(scrubSensitiveText(scrubbedSingleMultiParam)).toBe(scrubbedSingleMultiParam);

    const dblMultiParam = JSON.stringify({ body: singleMultiParam });
    const scrubbedDblMultiParam = scrubSensitiveText(dblMultiParam);
    expect(
      JSON.parse((JSON.parse(scrubbedDblMultiParam) as { body: string }).body)
    ).toEqual({
      url: expectedMultiParamUrl,
      next: 'ok',
    });
    expect(scrubbedDblMultiParam).not.toContain('s1');
    expect(scrubbedDblMultiParam).not.toContain('s2');
    expect(scrubSensitiveText(scrubbedDblMultiParam)).toBe(scrubbedDblMultiParam);

    // 3. isQuotedJsonUrlStart: 2nd+ array elements, nested arrays, pretty-printed (single & double JSON), and escaped quotes.
    const arrW3Cases: Array<[string, string[], (parsed: unknown) => void]> = [
      [
        '{"urls":["first","See https://example.com/?a=1&Cookie=sid=1; extra=cArr2"],"next":"ok"}',
        ['cArr2'],
        (o) =>
          expect(o).toEqual({
            urls: ['first', 'See https://example.com/?a=1&Cookie=[REDACTED]'],
            next: 'ok',
          }),
      ],
      [
        '{"urls":["https://ok.com","See https://example.com/?a=1&Cookie=sid=1; extra=cSec"],"next":"ok"}',
        ['cSec'],
        (o) =>
          expect(o).toEqual({
            urls: ['https://ok.com', 'See https://example.com/?a=1&Cookie=[REDACTED]'],
            next: 'ok',
          }),
      ],
      [
        '{"urls":[["See https://example.com/?a=1&Cookie=sid=1; extra=cNest"]],"next":"ok"}',
        ['cNest'],
        (o) =>
          expect(o).toEqual({
            urls: [['See https://example.com/?a=1&Cookie=[REDACTED]']],
            next: 'ok',
          }),
      ],
      [
        JSON.stringify(
          { urls: ['first', 'See https://example.com/?a=1&Cookie=sid=1; extra=cPretty'], next: 'ok' },
          null,
          2
        ),
        ['cPretty'],
        (o) =>
          expect(o).toEqual({
            urls: ['first', 'See https://example.com/?a=1&Cookie=[REDACTED]'],
            next: 'ok',
          }),
      ],
      [
        JSON.stringify({
          body: JSON.stringify(
            {
              urls: ['first', 'See https://example.com/?a=1&Cookie=sid=1; extra=cDblPretty'],
              next: 'ok',
            },
            null,
            2
          ),
        }),
        ['cDblPretty'],
        (outer) =>
          expect(JSON.parse((outer as { body: string }).body)).toEqual({
            urls: ['first', 'See https://example.com/?a=1&Cookie=[REDACTED]'],
            next: 'ok',
          }),
      ],
      [
        '{"urls":["a\\\\\\"b","See https://example.com/?a=1&Cookie=sid=1; extra=cEsc"],"next":"ok"}',
        ['cEsc'],
        (o) =>
          expect(o).toEqual({
            urls: ['a\\"b', 'See https://example.com/?a=1&Cookie=[REDACTED]'],
            next: 'ok',
          }),
      ],
    ];
    for (const [raw, leaks, verify] of arrW3Cases) {
      const once = scrubSensitiveText(raw);
      verify(JSON.parse(once));
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }
    const nonJsonQuotedCases: Array<[string, string]> = [
      ['https://example.com/?a=1;Cookie=abc; next=ok', 'https://example.com/?a=1;Cookie=[REDACTED]; next=ok'],
      ['said "hi" https://example.com/?Cookie=abc; next=ok', 'said "hi" https://example.com/?Cookie=[REDACTED]; next=ok'],
      ['{"msg":"a:"} https://example.com/?Cookie=abc; next=ok', '{"msg":"a:"} https://example.com/?Cookie=[REDACTED]; next=ok'],
      ['foo:"bar", https://example.com/?Cookie=abc; next=ok', 'foo:"bar", https://example.com/?Cookie=[REDACTED]; next=ok'],
      ['{"msg":"\\"a\\":"} https://example.com/?a=1&Cookie=abc; next=ok', '{"msg":"\\"a\\":"} https://example.com/?a=1&Cookie=[REDACTED]; next=ok'],
    ];
    for (const [raw, expected] of nonJsonQuotedCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 4. Bare //user:pass@localhost:8080/ directly after '?', '&', ';', and '#'.
    const bareProtoRelCases: Array<[string, string, string[]]> = [
      [
        'https://example.com/?//user:pass@localhost:8080/&ok=1',
        'https://example.com/?//[REDACTED]:[REDACTED]@localhost:8080/&ok=1',
        ['user', 'pass'],
      ],
      [
        'https://example.com/?a=1&//user:pass@localhost:8080/&ok=1',
        'https://example.com/?a=1&//[REDACTED]:[REDACTED]@localhost:8080/&ok=1',
        ['user', 'pass'],
      ],
      [
        'https://example.com/?note=x;//user:pass@localhost:8080/&ok=1',
        'https://example.com/?note=x;//[REDACTED]:[REDACTED]@localhost:8080/&ok=1',
        ['user', 'pass'],
      ],
      [
        'https://example.com/#//user:pass@localhost:8080/',
        'https://example.com/#//[REDACTED]:[REDACTED]@localhost:8080/',
        ['user', 'pass'],
      ],
      [
        'https://example.com/?//example.com/path',
        'https://example.com/?//example.com/path',
        [],
      ],
    ];
    for (const [raw, expected, leaks] of bareProtoRelCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 5. Newline-split '+'-separated CN mobile after %2B or literal '+' E.164.
    const nlCnCases: Array<[string, string, string[]]> = [
      [
        'https://example.com/?p=%2B1+234+567+8901+138+1234\n5678&ok=1',
        'https://example.com/?p=[REDACTED_PHONE]+[REDACTED_PHONE]&ok=1',
        ['234', '8901', '138', '1234', '5678'],
      ],
      [
        'https://example.com/?p=+1+234+567+8901+138+1234\n5678&ok=1',
        'https://example.com/?p=[REDACTED_PHONE]+[REDACTED_PHONE]&ok=1',
        ['234', '8901', '138', '1234', '5678'],
      ],
      [
        'https://example.com/?total=100+200+300+400',
        'https://example.com/?total=100+200+300+400',
        [],
      ],
      [
        'https://example.com/?sum=1+100+200+300+400',
        'https://example.com/?sum=1+100+200+300+400',
        [],
      ],
    ];
    for (const [raw, expected, leaks] of nlCnCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      for (const l of leaks) expect(once).not.toContain(l);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // 6. Plain-URL KV_GPS_REGEX ordering runs before scrubPlainUrlParams.
    const plainKvGps = 'https://example.com/?note=lat=31.230416;lon=121.473701&ok=1';
    const scrubbedPlainKvGps = scrubSensitiveText(plainKvGps);
    expect(scrubbedPlainKvGps).toBe('https://example.com/?note=[REDACTED_GPS]&ok=1');
    expect(scrubbedPlainKvGps).not.toContain('31.230416');
    expect(scrubbedPlainKvGps).not.toContain('121.473701');
    expect(scrubSensitiveText(scrubbedPlainKvGps)).toBe(scrubbedPlainKvGps);

    // 7. Encoded protocol-relative redirect path auth (allowPathColonAuth=true).
    const encProtoRelPathAuth =
      'https://a.com/?next=%2F%2Fb.com%2F%2Fuser%3Apass%40localhost%3A8080%2F';
    const scrubbedEncProtoRelPathAuth = scrubSensitiveText(encProtoRelPathAuth);
    expect(scrubbedEncProtoRelPathAuth).toBe(
      'https://a.com/?next=%2F%2Fb.com%2F%2F[REDACTED]%3A[REDACTED]%40localhost%3A8080%2F'
    );
    expect(scrubbedEncProtoRelPathAuth).not.toContain('user');
    expect(scrubbedEncProtoRelPathAuth).not.toContain('pass');
    expect(scrubSensitiveText(scrubbedEncProtoRelPathAuth)).toBe(scrubbedEncProtoRelPathAuth);
    expect(scrubSensitiveText('https://a.com/?next=https://b.com//pkg@1.0.0')).toBe(
      'https://a.com/?next=https://b.com//pkg@1.0.0'
    );
  });

  it('Gen4: preserves URL = and valid JSON on Pass 2, closes ; auth tails, handles nested/object/1E5 arrays, +/%XX auth ws, and newline-split %2B/chained CN mobiles', () => {
    const dblJson = (obj: unknown): string => JSON.stringify({ body: JSON.stringify(obj) });

    // Item 1A: replaceRawHeaders preserves '=' in URL ranges and stops at JSON hard boundaries (Pass 1 & Pass 2).
    const item1JsonCases: Array<[string, string[], 'outer' | 'both']> = [
      ['{"url":"https://example.com/?a=1&msg=hi Authorization=Basic s2","next":"ok"}', ['s2'], 'outer'],
      ['{"url":"https://example.com/?a=1&msg=hi Cookie=sid=1; extra=cSec","next":"ok"}', ['sid=1', 'cSec'], 'outer'],
      ['{"url":"https://example.com/?a=1&msg=hi Proxy-Authorization=Basic s2","next":"ok"}', ['s2'], 'outer'],
      ['{"url":"https://example.com/?a=1&msg=hi Set-Cookie=sid=1; extra=cSec","next":"ok"}', ['sid=1', 'cSec'], 'outer'],
      [dblJson({ url: 'https://example.com/?a=1&msg=hi Authorization=Basic s2', next: 'ok' }), ['s2'], 'both'],
      [dblJson({ url: 'https://example.com/?a=1&msg=hi Cookie=sid=1; extra=cSec', next: 'ok' }), ['sid=1', 'cSec'], 'both'],
      ['{"msg":"See https://a.com/?x=1 and Cookie=sid=1; extra=cSec","next":"ok"}', ['sid=1', 'cSec'], 'outer'],
      ['{"msg":"See https://a.com/?x=1 and Authorization=Basic s2","next":"ok"}', ['s2'], 'outer'],
      ['{"url":"https://example.com/?a=1&Authorization: Basic s1","next":"ok"}', ['s1'], 'outer'],
      ['{"url":"https://example.com/?a=1&Authorization=Basic%20abc ; sid=afterSpSemi","next":"ok"}', ['abc', 'afterSpSemi'], 'outer'],
      [dblJson({ url: 'https://example.com/?a=1&Authorization=Basic%20abc ; sid=afterSpSemi', next: 'ok' }), ['abc', 'afterSpSemi'], 'both'],
      ['{"url":"https://example.com/?a=1&Authorization=Bearer%20abc ; sid=afterSpSemi","next":"ok"}', ['abc', 'afterSpSemi'], 'outer'],
      ['{"url":"https://example.com/?a=1&Authorization=Token%20abc ; sid=afterSpSemi","next":"ok"}', ['abc', 'afterSpSemi'], 'outer'],
      ['{"url":"https://a.com/?a=1&Authorization=Bearer%09tok1 ; Basic%20sec2","next":"ok"}', ['tok1', 'sec2'], 'outer'],
      ['{"url":"https://example.com/?a=1&Proxy-Authorization=Basic%20abc ; realm=x","next":"ok"}', ['abc', 'realm=x'], 'outer'],
      ['{"url":"https://a.com/?a=1&%2561uthorization=Basic%20s1 ; sid=afterSpSemi","next":"ok"}', ['s1', 'afterSpSemi'], 'outer'],
      ['{"url":"https://example.com/?a=1&Authorization=Basic%20abc;Basic realSec","next":"ok"}', ['abc', 'realSec'], 'outer'],
      ['{"url":"https://example.com/?a=1&Authorization=s1;Digest%20username=alice,response=deadbeef","next":"ok"}', ['s1', 'alice', 'deadbeef'], 'outer'],
      ['{"url":"https://a.com/?a=1&Authorization=Basic%20abc,next=ok; Digest%20username=alice,response=deadbeef","next":"ok"}', ['abc', 'alice', 'deadbeef'], 'outer'],
    ];
    for (const [raw, leaks, mode] of item1JsonCases) {
      const once = scrubSensitiveText(raw);
      const twice = scrubSensitiveText(once);
      expect(twice).toBe(once);
      for (const leak of leaks) expect(once).not.toContain(leak);
      const parsed = JSON.parse(once) as { body?: string; next?: string };
      if (mode === 'both') {
        expect(JSON.parse(parsed.body!) as { next: string }).toMatchObject({ next: 'ok' });
      } else {
        expect(parsed.next).toBe('ok');
      }
    }

    // Item 1B & M02: plain URL ';' auth tails, ';&', comma-then-semicolon continuations, and Digest+ after ';'.
    const item1PlainCases: Array<[string, string, string[]]> = [
      ['https://example.com/?a=1&Authorization=Basic%20abc ; sid=afterSpSemi&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['abc', 'afterSpSemi']],
      ['https://example.com/?a=1&Authorization=s1 ; sid=sec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['s1', 'sec']],
      ['https://example.com/?a=1&Authorization=Basic%20abc ;&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED] ;&ok=1', ['abc']],
      ['https://example.com/?a=1&Authorization=Basic%20abc;Basic realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['abc', 'realSec']],
      ['https://example.com/?a=1&Authorization=Basic%20abc;Bearer realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['abc', 'realSec']],
      ['https://example.com/?a=1&Authorization=s1;Token realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['s1', 'realSec']],
      ['https://example.com/?a=1&Authorization=s1;Basic realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['s1', 'realSec']],
      ['https://example.com/?a=1&Authorization=Basic%20abc;sid=1;Basic realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['abc', 'realSec']],
      ['https://example.com/?a=1&Proxy-Authorization=s1;Digest username=alice,response=deadbeef&ok=1', 'https://example.com/?a=1&Proxy-Authorization=[REDACTED]&ok=1', ['s1', 'alice', 'deadbeef']],
      ['https://example.com/?a=1&Authorization=s1;Digest%20username=alice,response=deadbeef&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['s1', 'alice', 'deadbeef']],
      ['https://a.com/?a=1&Authorization=Basic%20abc,next=ok; Digest%20username=alice,response=deadbeef&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['abc', 'alice', 'deadbeef']],
      ['https://a.com/?a=1&Authorization=Basic%20abc,next=ok; Basic%20s2&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['abc', 's2']],
      // M02: Digest+ immediately following redacted Authorization + ';'.
      ['https://example.com/?a=1&Authorization=[REDACTED]; Digest+username=alice,response=deadbeef&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['alice', 'deadbeef']],
    ];
    for (const [raw, expected, leaks] of item1PlainCases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      for (const leak of leaks) expect(once).not.toContain(leak);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // Item 2: isJsonArrayValueBeforeOpenQuote handles sibling nested arrays, objects, empty arrays, escaped commas, and 1E5.
    const item2Cases: Array<[string, string[], 'outer' | 'both']> = [
      ['{"urls":[["a"],"See https://example.com/?a=1&Cookie=sid=1; extra=cSec"],"next":"ok"}', ['cSec'], 'outer'],
      ['{"urls":[[["first"],"See https://example.com/?a=1&Cookie=sid=1; extra=cSec"]],"next":"ok"}', ['cSec'], 'outer'],
      ['{"urls":[[{"x":1}],"See https://example.com/?a=1&Cookie=sid=1; extra=cSec"],"next":"ok"}', ['cSec'], 'outer'],
      ['{"urls":[{"x":1},"See https://example.com/?a=1&Cookie=sid=1; extra=cSec"],"next":"ok"}', ['cSec'], 'outer'],
      ['{"urls":[[],"See https://example.com/?a=1&Cookie=sid=1; extra=cEmptyArr"],"next":"ok"}', ['cEmptyArr'], 'outer'],
      ['{"urls":[{"msg":"a,b"},"See https://example.com/?a=1&Cookie=sid=1; extra=cObjComma"],"next":"ok"}', ['cObjComma'], 'outer'],
      ['{"urls":[{"msg":"a\\"b,c"},"See https://example.com/?a=1&Cookie=sid=1; extra=cObjEsc"],"next":"ok"}', ['cObjEsc'], 'outer'],
      ['{"urls":[1E5,"See https://example.com/?a=1&Cookie=sid=1; extra=cUpperExp"],"next":"ok"}', ['cUpperExp'], 'outer'],
      [dblJson({ urls: [['a'.repeat(140)], 'See https://example.com/?a=1&Cookie=sid=1; extra=cDMN'], next: 'ok' }), ['cDMN'], 'both'],
      [dblJson({ urls: [{ u: 'a'.repeat(140) }, 'See https://example.com/?a=1&Cookie=sid=1; extra=cDOB'], next: 'ok' }), ['cDOB'], 'both'],
    ];
    for (const [raw, leaks, mode] of item2Cases) {
      const once = scrubSensitiveText(raw);
      expect(scrubSensitiveText(once)).toBe(once);
      for (const leak of leaks) expect(once).not.toContain(leak);
      const parsed = JSON.parse(once) as { body?: string; next?: string };
      if (mode === 'both') {
        expect(JSON.parse(parsed.body!) as { next: string }).toMatchObject({ next: 'ok' });
      } else {
        expect(parsed.next).toBe('ok');
      }
    }

    // Item 3: '+' and percent-encoded whitespace after all 4 auth schemes (while keeping Basic+abc,next=ok intact).
    const item3Cases: Array<[string, string, string[]]> = [
      ['https://example.com/?a=1&Authorization=[REDACTED] Basic+realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://example.com/?a=1&Authorization=[REDACTED] Bearer+realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://example.com/?a=1&Authorization=[REDACTED] Token+realSec&ok=1', 'https://example.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://example.com/?a=1&Authorization=Basic+abc,next=ok', 'https://example.com/?a=1&Authorization=[REDACTED],next=ok', ['abc']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%C2%A0realSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%c2%a0realSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%0BrealSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%0CrealSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%00realSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED] Basic%00realSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%E2%80%A8realSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
      ['https://a.com/?a=1&Authorization=[REDACTED]; Basic%E2%80%A9realSec&ok=1', 'https://a.com/?a=1&Authorization=[REDACTED]&ok=1', ['realSec']],
    ];
    for (const [raw, expected, leaks] of item3Cases) {
      const once = scrubSensitiveText(raw);
      expect(once).toBe(expected);
      for (const leak of leaks) expect(once).not.toContain(leak);
      expect(scrubSensitiveText(once)).toBe(once);
    }

    // Item 4: newline-split %2B, mixed separators, chained CN mobiles, &q= rescan, and arithmetic idempotency.
    const item4Cases: Array<[string, string[], string[]]> = [
      ['https://example.com/?p=%2B1+234+567+8901%2B138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=+1+234+567+8901%2B138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=%2B1+234+567+8901%2B138+1234%2B5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=%2B1+234+567+8901%2B138+1234\n5678&ok=1 ' + 'Z'.repeat(530_000), ['234', '8901', '138', '1234', '5678'], ['&ok=1', '...[TRUNCATED]']],
      ['https://example.com/?p=+1+234+567+8901+138+1234\n5678+139+8765+4321&ok=1', ['234', '8901', '138', '1234', '5678', '139', '8765', '4321'], ['&ok=1']],
      ['https://example.com/?p=%2B1+234+567+8901+138+1234\n5678+139+8765\n4321&ok=1', ['234', '8901', '138', '1234', '5678', '139', '8765', '4321'], ['&ok=1']],
      ['https://example.com/?p=%2B1+234+567+8901+138+1234\n5678&q=139+8765+4321', ['234', '8901', '138', '1234', '5678', '139', '8765', '4321'], ['&q=']],
      ['https://example.com/?p=%2B1+234+567+8901%20138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=%2B1+234+567+8901%2D138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=+1+234+567+8901-138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=+1+234+567+8901,138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=+1+234+567+8901++138+1234\n5678&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=+138+1234\n5678&ok=1', ['138', '1234', '5678'], ['&ok=1']],
      ['https://example.com/?p=%2B1+234+567+8901+138+1234\n5678+100+200+300+400&ok=1', ['234', '8901', '138', '1234', '5678'], ['&ok=1']],
    ];
    for (const [raw, leaks, mustKeep] of item4Cases) {
      const once = scrubSensitiveText(raw);
      expect(scrubSensitiveText(once)).toBe(once);
      for (const leak of leaks) expect(once).not.toContain(leak);
      for (const keep of mustKeep) expect(once).toContain(keep);
    }

    // Benign preservation & non-regression controls.
    expect(scrubSensitiveText('https://example.com/?a=1&Cookie:[REDACTED]&sid=secret123')).toBe(
      'https://example.com/?a=1&Cookie: [REDACTED]'
    );
    expect(scrubSensitiveText('https://example.com/?a=1&Proxy-Authorization:[REDACTED],sid=secret123')).toBe(
      'https://example.com/?a=1&Proxy-Authorization: [REDACTED]'
    );
    expect(scrubSensitiveText('https://example.com/?a=1;Cookie=[REDACTED]; next=ok')).toBe(
      'https://example.com/?a=1;Cookie=[REDACTED]; next=ok'
    );
    expect(scrubSensitiveText('https://example.com/?a=1&Authorization=Basic s1 ; see docs')).toBe(
      'https://example.com/?a=1&Authorization=[REDACTED] ; see docs'
    );
    expect(scrubSensitiveText('https://example.com/?a=1&Authorization=Basic%20abc,next=ok')).toBe(
      'https://example.com/?a=1&Authorization=[REDACTED],next=ok'
    );
    expect(scrubSensitiveText('https://example.com/?//pkg@1.0.0')).toBe(
      'https://example.com/?//pkg@1.0.0'
    );
    expect(scrubSensitiveText('https://example.com/?total=100+200+300+400')).toBe(
      'https://example.com/?total=100+200+300+400'
    );
    expect(scrubSensitiveText('https://example.com/?sum=1+100+200+300+400')).toBe(
      'https://example.com/?sum=1+100+200+300+400'
    );
    expect(scrubSensitiveText('+138-1234-5678')).toBe('[REDACTED_PHONE]');
  });

  it('Gen4: handles repeated whitespace in quoted JSON URL auth params in linear time without leaks', () => {
    const startMs = performance.now();

    const longWsCases: Array<[string, string[], string[]]> = [
      [
        '{"url":"https://a.com/?Authorization=foo' + ' '.repeat(40_000) + 'x"}',
        ['foo'],
        ['Authorization=[REDACTED]', '...[TRUNCATED]'],
      ],
      [
        '{"url":"https://a.com/?Authorization=Basic%20abc ' + ' '.repeat(40_000) + 'x"}',
        ['abc'],
        ['Authorization=[REDACTED]', '...[TRUNCATED]'],
      ],
      [
        '{"url":"https://a.com/?Authorization=foo ' + '%20'.repeat(13_000) + 'x"}',
        ['foo'],
        ['Authorization=[REDACTED]', '...[TRUNCATED]'],
      ],
      [
        '{"url":"https://a.com/?Authorization=foo' + ' \t\u00a0'.repeat(13_000) + 'x"}',
        ['foo'],
        ['Authorization=[REDACTED]', '...[TRUNCATED]'],
      ],
      [
        '{"url":"https://a.com/?Authorization=foo' + ' '.repeat(40_000) + 'Authorization=Basic s2"}',
        ['foo', 's2'],
        ['Authorization=[REDACTED]', '...[TRUNCATED]'],
      ],
    ];
    for (const [raw, leaks, mustKeep] of longWsCases) {
      const once = scrubSensitiveText(raw);
      expect(scrubSensitiveText(once)).toBe(once);
      for (const leak of leaks) expect(once).not.toContain(leak);
      for (const keep of mustKeep) expect(once).toContain(keep);
    }

    const jsonPreservingCases: Array<[string, string[], string[], string?]> = [
      [
        '{"url":"https://a.com/?Authorization=foo' + ' '.repeat(40_000) + '; sid=afterSpSemi"}',
        ['foo', 'afterSpSemi'],
        ['Authorization=[REDACTED]'],
        '{"url":"https://a.com/?Authorization=[REDACTED]"}',
      ],
      [
        '{"url":"https://a.com/?Authorization=Basic%20abc' + ' '.repeat(40_000) + '; sid=afterSpSemi"}',
        ['abc', 'afterSpSemi'],
        ['Authorization=[REDACTED]'],
        '{"url":"https://a.com/?Authorization=[REDACTED]"}',
      ],
      [
        '{"url":"https://a.com/?Authorization=foo' + ' %20 '.repeat(4_000) + '; sid=afterSpSemi"}',
        ['foo', 'afterSpSemi'],
        ['Authorization=[REDACTED]'],
        '{"url":"https://a.com/?Authorization=[REDACTED]"}',
      ],
      [
        '{"url":"https://a.com/?Authorization=foo' + ' '.repeat(1_000) + 'Authorization=Basic s2"}',
        ['foo', 's2'],
        ['Authorization=[REDACTED]'],
      ],
      [
        '{"url":"https://a.com/?Authorization=foo' + ' '.repeat(1_000) + 'Cookie=sid=1; extra=cSec"}',
        ['foo', 'sid=1', 'cSec'],
        ['Authorization=[REDACTED]', 'Cookie=[REDACTED]'],
      ],
    ];
    for (const [raw, leaks, mustKeep, exact] of jsonPreservingCases) {
      const once = scrubSensitiveText(raw);
      expect(scrubSensitiveText(once)).toBe(once);
      expect(() => JSON.parse(once)).not.toThrow();
      for (const leak of leaks) expect(once).not.toContain(leak);
      for (const keep of mustKeep) expect(once).toContain(keep);
      if (exact !== undefined) expect(once).toBe(exact);
    }

    const elapsedMs = performance.now() - startMs;
    expect(elapsedMs).toBeLessThan(1000);
  });
});

describe('app-runtime reconnect listener order', () => {
  it('updates useSyncStore.isOnline before telemetryBatcher.flush() runs on reconnect', async () => {
    const ctx = createNodeSqliteTestDb();
    let staticNet!: ReturnType<
      typeof import('@/services/network-adapter').createStaticNetworkAdapter
    >;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('/v1/analytics/events')) {
        return new Response(JSON.stringify({ accepted: 1 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ results: [], dailyLoadDelta: [], newPRs: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    vi.resetModules();
    vi.doMock('@/db/sqlite-adapter', async () => {
      const actual = await vi.importActual<typeof import('@/db/sqlite-adapter')>(
        '@/db/sqlite-adapter'
      );
      return {
        ...actual,
        createExpoSqliteAdapter: () => ctx.db,
      };
    });
    vi.doMock('@/services/secure-storage', async () => {
      const actual = await vi.importActual<typeof import('@/services/secure-storage')>(
        '@/services/secure-storage'
      );
      return {
        ...actual,
        createSecureStoreAdapter: () =>
          actual.createInMemoryTokenStorage({
            accessToken: 'tok-runtime-test',
            refreshToken: 'ref-runtime-test',
          }),
      };
    });
    vi.doMock('@/services/network-adapter', async () => {
      const actual = await vi.importActual<typeof import('@/services/network-adapter')>(
        '@/services/network-adapter'
      );
      staticNet = actual.createStaticNetworkAdapter(false);
      return {
        ...actual,
        createNetworkAdapter: () => staticNet,
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const { initializeAppRuntime } = await import('@/features/runtime/app-runtime');
      const { useAuthStore } = await import('@/store/authStore');
      const { useSyncStore } = await import('@/store/syncStore');
      const { trackEvent: isolatedTrackEvent } = await import('@/services/telemetry');

      const runtime = initializeAppRuntime();
      try {
        useAuthStore.setState({
          isAuthenticated: true,
          user: { id: '11111111-1111-4111-8111-111111111111' } as never,
        });
        useSyncStore.getState().setOnline(false);

        isolatedTrackEvent(ALL_11_EVENTS[0]!);
        await runtime.telemetryFlush();
        const telemetryCallsOffline = fetchMock.mock.calls.filter(([u]) =>
          String(u).includes('/v1/analytics/events')
        ).length;
        expect(telemetryCallsOffline).toBe(0);

        // Reconnect: syncEngine listener must flip isOnline=true BEFORE telemetryBatcher.flush() runs.
        staticNet.setOnline(true);
        await new Promise((resolve) => setTimeout(resolve, 40));

        const telemetryCallsOnline = fetchMock.mock.calls.filter(([u]) =>
          String(u).includes('/v1/analytics/events')
        ).length;
        expect(useSyncStore.getState().isOnline).toBe(true);
        expect(telemetryCallsOnline).toBe(1);
      } finally {
        runtime.dispose();
        ctx.close();
      }
    } finally {
      vi.unstubAllGlobals();
      vi.doUnmock('@/db/sqlite-adapter');
      vi.doUnmock('@/services/secure-storage');
      vi.doUnmock('@/services/network-adapter');
      vi.resetModules();
    }
  });
});
