import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@forgestride/science-engine';
import { setSyncKv } from '@/db/repositories';
import { SYNC_KV_KEYS } from '@/db/schema';
import { initializeDatabase } from '@/db/sqlite-adapter';
import { createAppleAuthAdapter } from '@/services/apple-auth-adapter';
import { createCryptoAdapter } from '@/services/crypto-adapter';
import { createHapticsAdapter } from '@/services/haptics';
import {
  HEALTHKIT_FOREGROUND_THROTTLE_MS,
  HealthKitSyncCoordinator,
  createMockHealthKitAdapter,
  getLocalHealthKitExportedAt,
  setLocalHealthKitExportedAt,
} from '@/services/healthkit-adapter';
import { createNotificationAdapter } from '@/services/notifications';
import { createSecureStoreAdapter } from '@/services/secure-storage';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

describe('mobile adapters', () => {
  const openDbs: Array<{ close: () => void }> = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('produces valid RFC UUID v4 and NIST SHA-256 hex digest', () => {
    const crypto = createCryptoAdapter();
    const uuid = crypto.randomUuid();
    expect(uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    );
    expect(crypto.sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('enforces Apple Auth SHA-256 nonce contract (passes hash natively, returns rawNonce)', async () => {
    const signInAsync = vi.fn(async () => ({
      identityToken: 'id-token-123',
      authorizationCode: 'auth-code-456',
      fullName: { familyName: '张', givenName: '三' },
      email: 'user@example.com',
    }));

    const adapter = createAppleAuthAdapter({
      isAvailableAsync: async () => true,
      signInAsync,
      AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
    });

    const cred = await adapter.signIn({ useNonce: true });
    expect(cred.rawNonce).toBeTruthy();
    expect(signInAsync).toHaveBeenCalledTimes(1);
    const firstCallArg = signInAsync.mock.calls[0] as unknown as [{ nonce?: string }];
    expect(firstCallArg[0].nonce).toBe(sha256Hex(cred.rawNonce!));
    expect(cred.fullName).toBe('张三');

    await adapter.signIn({ useNonce: false });
    const secondCallArg = signInAsync.mock.calls[1] as unknown as [{ nonce?: string }];
    expect(secondCallArg[0].nonce).toBeUndefined();
  });

  it('rolls back first SecureStore key when second token write fails (no split pair)', async () => {
    const store = new Map<string, string>([
      ['forgestride_access_token_v1', 'old-access'],
      ['forgestride_refresh_token_v1', 'old-refresh'],
    ]);
    const adapter = createSecureStoreAdapter({
      async getItemAsync(k) {
        return store.get(k) ?? null;
      },
      async setItemAsync(k, v) {
        if (k === 'forgestride_refresh_token_v1') {
          throw new Error('keychain write failed');
        }
        store.set(k, v);
      },
      async deleteItemAsync(k) {
        store.delete(k);
      },
    });

    await expect(
      adapter.setTokens({ accessToken: 'new-access', refreshToken: 'new-refresh' })
    ).rejects.toThrow('keychain write failed');

    expect(await adapter.getTokens()).toEqual({
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
    });
  });

  it('enforces HealthKit 5-minute throttle, anchor validation, finite sync timestamps, and local export idempotency', async () => {
    const ctx = createNodeSqliteTestDb();
    openDbs.push(ctx);
    initializeDatabase(ctx.db);

    const querySpy = vi.fn(async () => ({
      cardioWorkouts: [],
      bodySamples: [],
      nextAnchors: { workouts: 'anchor-v2', restingHr: 'hr-v1' },
    }));

    const adapter = createMockHealthKitAdapter({ available: true });
    adapter.queryIncrementalChanges = querySpy;
    const coordinator = new HealthKitSyncCoordinator(adapter, ctx.db);

    expect(HEALTHKIT_FOREGROUND_THROTTLE_MS).toBe(300_000);

    // Corrupt anchor JSON payloads MUST safely resolve to {}.
    for (const bad of ['[]', '123', '"str"', 'null', '{bad']) {
      setSyncKv(ctx.db, SYNC_KV_KEYS.healthKitAnchors, bad);
      expect(coordinator.getAnchors()).toEqual({});
    }
    setSyncKv(ctx.db, SYNC_KV_KEYS.healthKitAnchors, JSON.stringify({ workouts: 'ok', restingHr: 123 }));
    expect(coordinator.getAnchors()).toEqual({ workouts: 'ok' });

    // Empty/whitespace/NaN/negative sync timestamps MUST resolve to null.
    for (const badMs of ['', '   ', 'NaN', '-5']) {
      setSyncKv(ctx.db, SYNC_KV_KEYS.healthKitLastForegroundSyncMs, badMs);
      expect(coordinator.getLastForegroundSyncMs()).toBeNull();
    }

    // Passing nowMs: NaN never persists 'NaN'.
    await coordinator.runIncrementalSync({ force: true, nowMs: Number.NaN });
    const afterNan = coordinator.getLastForegroundSyncMs();
    expect(afterNan).not.toBeNull();
    expect(Number.isFinite(afterNan)).toBe(true);

    // Clear and test exact throttle boundaries.
    ctx.db.runSync(`DELETE FROM sync_kv WHERE key = ?`, [SYNC_KV_KEYS.healthKitLastForegroundSyncMs]);
    querySpy.mockClear();

    const r1 = await coordinator.runIncrementalSync({ nowMs: 1_000_000 });
    expect(r1.skipped).toBe(false);
    expect(coordinator.getAnchors()).toEqual({ workouts: 'anchor-v2', restingHr: 'hr-v1' });

    const r2 = await coordinator.runIncrementalSync({ nowMs: 1_299_999 });
    expect(r2).toEqual({
      skipped: true,
      reason: 'throttled',
      nextAllowedAtMs: 1_300_000,
    });

    const r3 = await coordinator.runIncrementalSync({ nowMs: 1_300_000 });
    expect(r3.skipped).toBe(false);
    expect(querySpy).toHaveBeenCalledTimes(2);

    // Backward clock skew recovers safely.
    const r4 = await coordinator.runIncrementalSync({ nowMs: 1_200_000 });
    expect(r4.skipped).toBe(false);
    expect(querySpy).toHaveBeenCalledTimes(3);

    // Local export idempotency marker.
    expect(getLocalHealthKitExportedAt(ctx.db, 'sess-1')).toBeNull();
    setLocalHealthKitExportedAt(ctx.db, 'sess-1', '2026-12-31T10:00:00.000Z');
    expect(getLocalHealthKitExportedAt(ctx.db, 'sess-1')).toBe('2026-12-31T10:00:00.000Z');
    expect(coordinator.hasExportedSession('sess-1')).toBe(true);
  });

  it('triggers genuine double-pulse haptics on timerComplete()', async () => {
    const calls: string[] = [];
    const delays: number[] = [];
    const adapter = createHapticsAdapter(
      {
        impactAsync: async (style) => {
          calls.push(`impact:${style}`);
        },
        notificationAsync: async (type) => {
          calls.push(`notify:${type}`);
        },
        selectionAsync: async () => {
          calls.push('selection');
        },
      },
      async (ms) => {
        delays.push(ms);
      }
    );

    await adapter.impactLight();
    await adapter.timerComplete();
    await adapter.prSuccess();
    await adapter.selection();

    expect(calls).toEqual([
      'impact:light',
      'impact:medium',
      'impact:heavy',
      'notify:success',
      'selection',
    ]);
    expect(delays).toEqual([140]);
  });

  it('sequences concurrent notifications without orphan leaks and cancels/returns null on invalid seconds', async () => {
    let counter = 0;
    const scheduled = new Set<string>();
    const events: string[] = [];

    const adapter = createNotificationAdapter({
      getPermissionsAsync: async () => ({ status: 'granted', granted: true }),
      requestPermissionsAsync: async () => ({ status: 'granted', granted: true }),
      scheduleNotificationAsync: async (req) => {
        counter += 1;
        const id = `notif-${counter}`;
        await new Promise((r) => setTimeout(r, counter === 1 ? 25 : 5));
        scheduled.add(id);
        events.push(`schedule:${id}:${req.trigger.seconds}`);
        return id;
      },
      cancelScheduledNotificationAsync: async (id) => {
        scheduled.delete(id);
        events.push(`cancel:${id}`);
      },
    });

    // Invalid/non-finite/non-positive seconds return null without scheduling.
    for (const bad of [0, -10, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(await adapter.scheduleRestTimer(bad, 'Rest', 'Done')).toBeNull();
    }
    expect(counter).toBe(0);

    // 1. Pre-schedule simultaneous race: call 1 aborts before even invoking scheduleNotificationAsync.
    const [pre1, pre2] = await Promise.all([
      adapter.scheduleRestTimer(60, 'Rest', 'Done'),
      adapter.scheduleRestTimer(90, 'Rest', 'Done'),
    ]);
    expect(pre1).toBeNull();
    expect(pre2).toBe('notif-1');
    await adapter.cancelRestTimer();
    expect(scheduled.size).toBe(0);

    // 2. Mid-flight race: call 1 has already entered scheduleNotificationAsync when call 2 fires.
    const p1 = adapter.scheduleRestTimer(60, 'Rest', 'Done');
    await new Promise((r) => setTimeout(r, 2));
    const p2 = adapter.scheduleRestTimer(90, 'Rest', 'Done');
    const [mid1, mid2] = await Promise.all([p1, p2]);
    expect(mid1).toBeNull();
    expect(mid2).toBe('notif-3');
    await adapter.cancelRestTimer();
    expect(scheduled.size).toBe(0);
    expect(events).toContain('cancel:notif-2');
    expect(events).toContain('cancel:notif-3');

    // 3. Slow cold-start loadModule() race: Call 1 suspends inside loadModule while Call 2 finishes and sets activeNotificationId.
    const slowScheduled = new Set<string>();
    const slowCanceled: string[] = [];
    let slowCount = 0;
    const fakeSlowMod = {
      getPermissionsAsync: async () => ({ status: 'granted', granted: true }),
      requestPermissionsAsync: async () => ({ status: 'granted', granted: true }),
      scheduleNotificationAsync: async () => {
        slowCount += 1;
        const id = `slow-${slowCount}`;
        slowScheduled.add(id);
        return id;
      },
      cancelScheduledNotificationAsync: async (id: string) => {
        slowCanceled.push(id);
        slowScheduled.delete(id);
      },
    };
    let releaseFirstLoad!: () => void;
    let loadCalls = 0;
    const slowAdapter = createNotificationAdapter(undefined, {
      loadModule: async () => {
        loadCalls += 1;
        if (loadCalls === 1) {
          await new Promise<void>((r) => {
            releaseFirstLoad = r;
          });
        }
        return fakeSlowMod;
      },
    });
    const slowP1 = slowAdapter.scheduleRestTimer(60, 'First', 'Body');
    const slowP2 = slowAdapter.scheduleRestTimer(90, 'Second', 'Body');
    const winningId = await slowP2;
    expect(winningId).toBe('slow-1');
    releaseFirstLoad();
    expect(await slowP1).toBeNull();
    expect(slowCanceled).toEqual([]);
    expect(Array.from(slowScheduled)).toEqual(['slow-1']);
  });
});
