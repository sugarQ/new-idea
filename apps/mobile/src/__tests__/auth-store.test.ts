import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserProfile } from '@forgestride/shared-types';
import { listOutboxRows, enqueueMutation } from '@/db/outbox';
import {
  clearUserLocalCache,
  getDraft,
  getSyncKv,
  getSyncKvJson,
  replaceCachedExercises,
  saveDraft,
  setSyncKv,
  setSyncKvJson,
} from '@/db/repositories';
import { SYNC_KV_KEYS } from '@/db/schema';
import { initializeDatabase } from '@/db/sqlite-adapter';
import { ApiClientError, createApiClient, type ApiClient } from '@/services/api-client';
import {
  getLocalHealthKitExportedAt,
  setLocalHealthKitExportedAt,
} from '@/services/healthkit-adapter';
import {
  createInMemoryTokenStorage,
  createSecureStoreAdapter,
} from '@/services/secure-storage';
import { useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

const USER_1: UserProfile = {
  id: '00000000-0000-4000-8000-000000000001',
  phoneMasked: '+86 138****0001',
  appleLinked: false,
  nickname: '用户一',
  avatarUrl: null,
  sex: 'male',
  birthYear: 1992,
  heightCm: 178,
  currentWeightKg: 76,
  hrRest: 56,
  hrMax: 190,
  thresholdPaceSecPerKm: 280,
  proteinTargetGPerKg: 1.8,
  timezone: 'Asia/Shanghai',
  healthkitWriteEnabled: false,
  themeMode: 'dark',
  watermarkDefault: true,
  membershipTier: 'founding_free',
  membershipExpiresAt: null,
  createdAt: '2026-12-31T08:00:00.000Z',
  updatedAt: '2026-12-31T08:00:00.000Z',
};

const USER_2: UserProfile = {
  ...USER_1,
  id: '00000000-0000-4000-8000-000000000002',
  phoneMasked: '+86 139****0002',
  nickname: '用户二',
};

describe('authStore cross-user isolation & offline launch', () => {
  let ctx: ReturnType<typeof createNodeSqliteTestDb>;
  let clearLocalCachesSpy: ReturnType<typeof vi.fn<() => void>>;
  let tokenStorage: ReturnType<typeof createInMemoryTokenStorage>;

  beforeEach(() => {
    ctx = createNodeSqliteTestDb();
    initializeDatabase(ctx.db, 1_000);
    tokenStorage = createInMemoryTokenStorage({
      accessToken: 'u1-access',
      refreshToken: 'u1-refresh',
    });
    clearLocalCachesSpy = vi.fn(() => {
      clearUserLocalCache(ctx.db);
      useActiveWorkoutStore.getState().discardWorkout();
    });
  });

  afterEach(() => {
    useActiveWorkoutStore.getState().discardWorkout();
    ctx.close();
  });

  function configureStore(apiOverrides: Partial<ApiClient>) {
    const apiClient = {
      bumpAuthEpoch: vi.fn(() => 1),
      getMe: vi.fn(async () => USER_1),
      verifySmsOtp: vi.fn(async () => ({
        accessToken: 'u2-access',
        refreshToken: 'u2-refresh',
        expiresInSec: 900,
        user: USER_2,
        isNewUser: false,
      })),
      signInWithApple: vi.fn(async () => ({
        accessToken: 'u2-apple-access',
        refreshToken: 'u2-apple-refresh',
        expiresInSec: 900,
        user: USER_2,
        isNewUser: false,
      })),
      logout: vi.fn(async () => {}),
      deleteMe: vi.fn(async () => ({
        deleted: true as const,
        userId: USER_1.id,
        deletedAt: '2026-12-31T12:00:00.000Z',
      })),
      ...apiOverrides,
    } as unknown as ApiClient;

    useAuthStore.getState().setDeps({
      apiClient,
      tokenStorage,
      appleAuthAdapter: {
        isAvailable: async () => true,
        signIn: async () => ({
          identityToken: 'apple-id-tok',
          authorizationCode: 'apple-code',
          rawNonce: 'nonce-1',
        }),
      },
      readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
      writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
      readCachedUserProfile: () => getSyncKvJson<UserProfile>(ctx.db, SYNC_KV_KEYS.authUserProfile),
      writeCachedUserProfile: (profile) =>
        setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, profile),
      readOnboardingFlag: (id) =>
        getSyncKv(ctx.db, `${SYNC_KV_KEYS.onboardingCompletedPrefix}${id}`) === '1',
      writeOnboardingFlag: (id, done) =>
        setSyncKv(ctx.db, `${SYNC_KV_KEYS.onboardingCompletedPrefix}${id}`, done ? '1' : '0'),
      clearLocalCaches: clearLocalCachesSpy,
    });

    return apiClient;
  }

  it('wipes all User 1 SQLite caches, anchors, and lastCompletedSummary when User 2 signs in after User 1 expired', async () => {
    configureStore({});
    await useAuthStore.getState().hydrateSession();
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId)).toBe(USER_1.id);

    // Populate User 1 local state.
    enqueueMutation(ctx.db, {
      mutationId: 'm-u1',
      kind: 'delete_session',
      entityClientId: 'c-u1',
      payload: { clientId: 'c-u1' },
      clientUpdatedAt: '2026-12-31T08:00:00.000Z',
      nowMs: 1_000,
    });
    saveDraft(ctx.db, {
      clientId: 'd-u1',
      sessionType: 'strength',
      title: 'U1 private',
      payload: {},
      updatedAt: '2026-12-31T08:00:00.000Z',
    });
    replaceCachedExercises(ctx.db, [], 'W/"u1-etag"');
    setSyncKvJson(ctx.db, SYNC_KV_KEYS.healthKitAnchors, { workouts: 'u1-anchor' });
    setLocalHealthKitExportedAt(ctx.db, 'c-u1', '2026-12-31T08:05:00.000Z');
    useActiveWorkoutStore.setState({
      lastCompletedSummary: {
        sessionClientId: 'c-u1',
        title: 'U1 summary',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T09:00:00.000Z',
        durationMin: 60,
        bodyweightKg: 76,
        loadAu: 50,
        loadFormulaId: 'TEST',
        loadConfidence: 'high',
        totalVolumeKg: 1000,
        totalCompletedSets: 3,
        totalEffectiveSets: 3,
        fatigueByMuscle: {},
        prs: [],
        setBreakdowns: [],
        posterPrHighlightEnabled: false,
        healthkitExportedAt: null,
        outboxMutationId: 'm-u1',
      },
    });

    // User 1 expires (does not clear outbox yet, only tokens/in-memory session).
    useAuthStore.getState().handleAuthExpired();
    expect(listOutboxRows(ctx.db)).toHaveLength(1);

    // User 2 signs in via SMS -> MUST clear User 1 local state first.
    await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
    expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
    expect(listOutboxRows(ctx.db)).toHaveLength(0);
    expect(getDraft(ctx.db, 'd-u1')).toBeNull();
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.exercisesDefaultEtag)).toBeNull();
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.healthKitAnchors)).toBeNull();
    expect(getLocalHealthKitExportedAt(ctx.db, 'c-u1')).toBeNull();
    expect(useActiveWorkoutStore.getState().lastCompletedSummary).toBeNull();
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId)).toBe(USER_2.id);

    // Switching back via Apple also isolates User 2 -> User 1.
    configureStore({
      signInWithApple: vi.fn(async () => ({
        accessToken: 'u1-apple',
        refreshToken: 'u1-apple-r',
        expiresInSec: 900,
        user: USER_1,
        isNewUser: false,
      })),
    });
    await useAuthStore.getState().loginWithApple();
    expect(clearLocalCachesSpy).toHaveBeenCalledTimes(2);
    expect(getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId)).toBe(USER_1.id);
  });

  it('keeps user authenticated with cached profile on transient offline/5xx hydrateSession errors, and logs out only on 401/403', async () => {
    setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
    setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, USER_1);

    const transientErrors = [
      new ApiClientError({
        status: 0,
        code: 'NETWORK_ERROR',
        message: 'offline',
        requestId: 'r1',
        isNetworkError: true,
      }),
      new ApiClientError({
        status: 0,
        code: 'REQUEST_TIMEOUT',
        message: 'timeout',
        requestId: 'r2',
        isTimeout: true,
      }),
      new ApiClientError({ status: 408, code: 'TIMEOUT', message: 'request timeout', requestId: 'r2b' }),
      new ApiClientError({ status: 425, code: 'TOO_EARLY', message: 'too early', requestId: 'r2c' }),
      new ApiClientError({ status: 429, code: 'RATE_LIMITED', message: 'slow', requestId: 'r3' }),
      new ApiClientError({ status: 503, code: 'DOWN', message: 'down', requestId: 'r4' }),
    ];

    for (const err of transientErrors) {
      configureStore({
        getMe: vi.fn(async () => {
          throw err;
        }),
      });
      await useAuthStore.getState().hydrateSession();
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().user?.id).toBe(USER_1.id);
      expect(await tokenStorage.getTokens()).not.toBeNull();
    }

    // Definitive 401 clears tokens and unauthenticates.
    configureStore({
      getMe: vi.fn(async () => {
        throw new ApiClientError({
          status: 401,
          code: 'UNAUTHORIZED',
          message: 'bad token',
          requestId: 'r5',
        });
      }),
    });
    await useAuthStore.getState().hydrateSession();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(await tokenStorage.getTokens()).toBeNull();
  });

  it('clears lastCompletedSummary and local caches on logout and deleteAccount', async () => {
    configureStore({});
    useActiveWorkoutStore.setState({
      lastCompletedSummary: {
        sessionClientId: 'c-1',
        title: 'Should disappear',
        startedAt: '2026-12-31T08:00:00.000Z',
        endedAt: '2026-12-31T09:00:00.000Z',
        durationMin: 60,
        bodyweightKg: 76,
        loadAu: 50,
        loadFormulaId: 'TEST',
        loadConfidence: 'high',
        totalVolumeKg: 1000,
        totalCompletedSets: 3,
        totalEffectiveSets: 3,
        fatigueByMuscle: {},
        prs: [],
        setBreakdowns: [],
        posterPrHighlightEnabled: false,
        healthkitExportedAt: null,
        outboxMutationId: 'm-1',
      },
    });

    await useAuthStore.getState().logout();
    expect(useActiveWorkoutStore.getState().lastCompletedSummary).toBeNull();
    expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);

    await useAuthStore.getState().deleteAccount();
    expect(clearLocalCachesSpy).toHaveBeenCalledTimes(2);

    // clearLocalCaches must still execute on logout even if tokenStorage.clearTokens() throws.
    tokenStorage = {
      getTokens: async () => ({ accessToken: 'a', refreshToken: 'r' }),
      setTokens: async () => {},
      clearTokens: async () => {
        throw new Error('keychain locked');
      },
    };
    configureStore({});
    useAuthStore.setState({ user: USER_1, isAuthenticated: true });
    await expect(useAuthStore.getState().logout()).rejects.toThrow('keychain locked');
    expect(clearLocalCachesSpy).toHaveBeenCalledTimes(3);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('ignores stale hydrateSession 401 after concurrent loginWithSms and stale 408 after logout', async () => {
    // 1. Stale hydrateSession returning 401 after User 2 logs in MUST NOT wipe User 2.
    setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
    setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, USER_1);
    tokenStorage = createInMemoryTokenStorage({
      accessToken: 'u1-access',
      refreshToken: 'u1-refresh',
    });

    let rejectHydrate401!: (err: unknown) => void;
    const hydrate401Gate = new Promise<UserProfile>((_, rej) => {
      rejectHydrate401 = rej;
    });
    const bumpSpy = vi.fn(() => 2);
    configureStore({
      bumpAuthEpoch: bumpSpy,
      getMe: vi.fn(() => hydrate401Gate),
      verifySmsOtp: vi.fn(async () => {
        await tokenStorage.setTokens({ accessToken: 'u2-access', refreshToken: 'u2-refresh' });
        return {
          accessToken: 'u2-access',
          refreshToken: 'u2-refresh',
          expiresInSec: 900,
          user: USER_2,
          isNewUser: false,
        };
      }),
    });

    const hydrateP1 = useAuthStore.getState().hydrateSession();
    await new Promise((r) => setTimeout(r, 5));
    await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
    rejectHydrate401(
      new ApiClientError({
        status: 401,
        code: 'UNAUTHORIZED',
        message: 'u1 expired',
        requestId: 'r-stale-401',
      })
    );
    await hydrateP1;

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user?.id).toBe(USER_2.id);
    expect(await tokenStorage.getTokens()).toEqual({
      accessToken: 'u2-access',
      refreshToken: 'u2-refresh',
    });
    expect(bumpSpy).not.toHaveBeenCalled();

    // 2. Stale hydrateSession returning transient 408 after logout MUST NOT resurrect User 1.
    setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, USER_1);
    let rejectHydrate408!: (err: unknown) => void;
    const hydrate408Gate = new Promise<UserProfile>((_, rej) => {
      rejectHydrate408 = rej;
    });
    configureStore({
      getMe: vi.fn(() => hydrate408Gate),
    });

    const hydrateP2 = useAuthStore.getState().hydrateSession();
    await new Promise((r) => setTimeout(r, 5));
    await useAuthStore.getState().logout();
    rejectHydrate408(
      new ApiClientError({
        status: 408,
        code: 'TIMEOUT',
        message: 'stale timeout',
        requestId: 'r-stale-408',
      })
    );
    await hydrateP2;

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(await tokenStorage.getTokens()).toBeNull();
  });

  it('COLD-LAUNCH-LOCKOUT: finishes hydration with isHydrated=true and isLoading=false when real apiClient refresh returns 401', async () => {
    for (const initialState of [
      { isHydrated: false, isAuthenticated: false, user: null, isLoading: false, authError: null },
      { isHydrated: false, isAuthenticated: true, user: USER_1, isLoading: false, authError: null },
    ]) {
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-expired',
        refreshToken: 'u1-revoked',
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({
                error: { code: 'REFRESH_TOKEN_REUSED', message: 'revoked', requestId: 'r-ref' },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({
              error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r-me' },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        },
      });
      useAuthStore.setState(initialState);
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        readCachedUserProfile: () =>
          getSyncKvJson<UserProfile>(ctx.db, SYNC_KV_KEYS.authUserProfile),
        writeCachedUserProfile: (profile) =>
          setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, profile),
        clearLocalCaches: clearLocalCachesSpy,
      });

      await useAuthStore.getState().hydrateSession();
      const state = useAuthStore.getState();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(await tokenStorage.getTokens()).toBeNull();
      if (!initialState.isAuthenticated) {
        expect(state.authError).toBeNull();
      } else {
        expect(state.authError).toBe('登录状态已过期，请重新登录');
      }
    }
  });

  it('LOGIN-VS-ONAUTHEXPIRED-SPLIT-BRAIN: ignores late U1 onAuthExpired while U2 loginWithSms HTTP is in flight', async () => {
    tokenStorage = createInMemoryTokenStorage({
      accessToken: 'u1-access',
      refreshToken: 'u1-refresh',
    });
    let releaseSms!: () => void;
    const smsGate = new Promise<void>((r) => {
      releaseSms = r;
    });
    const realApi = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
      fetchImpl: async (input) => {
        if (String(input).endsWith('/v1/auth/sms/verify')) {
          await smsGate;
          return new Response(
            JSON.stringify({
              accessToken: 'u2-acc',
              refreshToken: 'u2-ref',
              expiresInSec: 900,
              user: USER_2,
              isNewUser: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(null, { status: 404 });
      },
    });
    useAuthStore.setState({ user: USER_1, isAuthenticated: true, isHydrated: true, isLoading: false, authError: null });
    useAuthStore.getState().setDeps({
      apiClient: realApi,
      tokenStorage,
      readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
      writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
      writeCachedUserProfile: (profile) =>
        setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, profile),
      clearLocalCaches: clearLocalCachesSpy,
    });

    const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '123456');
    useAuthStore.getState().handleAuthExpired();
    releaseSms();
    await loginP;

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.id).toBe(USER_2.id);
    expect(state.isLoading).toBe(false);
    expect(state.authError).toBeNull();
    expect(await tokenStorage.getTokens()).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
  });

  it('LOGOUT-VS-LOGIN2-WIPE: guards logout continuation, suspended loginWithApple sheet, and stale updateProfile across logout', async () => {
    // 1. LOGOUT-VS-LOGIN2-WIPE
    let releaseLogout!: () => void;
    const logoutGate = new Promise<void>((r) => {
      releaseLogout = r;
    });
    configureStore({
      logout: vi.fn(async () => {
        await logoutGate;
      }),
      verifySmsOtp: vi.fn(async () => {
        await tokenStorage.setTokens({ accessToken: 'u2-a', refreshToken: 'u2-r' });
        return {
          accessToken: 'u2-a',
          refreshToken: 'u2-r',
          expiresInSec: 900,
          user: USER_2,
          isNewUser: false,
        };
      }),
    });
    useAuthStore.setState({ user: USER_1, isAuthenticated: true, isHydrated: true, isLoading: false, authError: null });
    const logoutP = useAuthStore.getState().logout();
    await new Promise((r) => setTimeout(r, 5));
    await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
    const clearsAfterLogin2 = clearLocalCachesSpy.mock.calls.length;
    releaseLogout();
    await logoutP;

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user?.id).toBe(USER_2.id);
    expect(await tokenStorage.getTokens()).toEqual({ accessToken: 'u2-a', refreshToken: 'u2-r' });
    expect(clearLocalCachesSpy).toHaveBeenCalledTimes(clearsAfterLogin2);

    // 2. loginWithApple suspended inside appleAuthAdapter.signIn across logout MUST NOT call /v1/auth/apple.
    let releaseAppleSheet!: () => void;
    const appleSheetGate = new Promise<void>((r) => {
      releaseAppleSheet = r;
    });
    const appleApiSpy = vi.fn(async () => ({
      accessToken: 'u1-ap',
      refreshToken: 'u1-ap-r',
      expiresInSec: 900,
      user: USER_1,
      isNewUser: false,
    }));
    const writeCachedSpy = vi.fn((profile: UserProfile) =>
      setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, profile)
    );
    let releaseUpdate!: () => void;
    const updateGate = new Promise<UserProfile>((r) => {
      releaseUpdate = () => r({ ...USER_1, nickname: 'GhostAfterLogout' });
    });
    useAuthStore.getState().setDeps({
      apiClient: {
        bumpAuthEpoch: vi.fn(() => 1),
        signInWithApple: appleApiSpy,
        logout: vi.fn(async () => {}),
        updateMe: vi.fn(() => updateGate),
      } as unknown as ApiClient,
      tokenStorage,
      appleAuthAdapter: {
        isAvailable: async () => true,
        signIn: async () => {
          await appleSheetGate;
          return {
            identityToken: 'apple-id-tok',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-1',
          };
        },
      },
      writeCachedUserProfile: writeCachedSpy,
      clearLocalCaches: clearLocalCachesSpy,
    });

    const appleP = useAuthStore.getState().loginWithApple();
    await new Promise((r) => setTimeout(r, 5));
    await useAuthStore.getState().logout();
    releaseAppleSheet();
    await expect(appleP).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(appleApiSpy).not.toHaveBeenCalled();

    // 3. updateProfile resolving after logout MUST NOT restore user or write cachedUserProfile.
    useAuthStore.setState({ user: USER_1, isAuthenticated: true, isHydrated: true, isLoading: false, authError: null });
    const updateP = useAuthStore.getState().updateProfile({ nickname: 'GhostAfterLogout' });
    await new Promise((r) => setTimeout(r, 5));
    await useAuthStore.getState().logout();
    releaseUpdate();
    await updateP;

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
    expect(writeCachedSpy).not.toHaveBeenCalled();
  });

  it('C5-MED-1: replays swallowed auth expiry on failed loginWithSms / loginWithApple (warm U1 and cold launch)', async () => {
    const scenarios = [
      {
        label: 'warm-sms',
        mode: 'sms' as const,
        initial: { user: USER_1, isAuthenticated: true, isHydrated: true, isLoading: false, authError: null },
        errMsg: '验证码错误',
      },
      {
        label: 'warm-apple',
        mode: 'apple' as const,
        initial: { user: USER_1, isAuthenticated: true, isHydrated: true, isLoading: false, authError: null },
        errMsg: 'Apple 校验失败',
      },
      {
        label: 'cold-sms',
        mode: 'sms' as const,
        initial: { user: null, isAuthenticated: false, isHydrated: false, isLoading: false, authError: null },
        errMsg: '验证码错误',
      },
    ];

    for (const sc of scenarios) {
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-expired',
        refreshToken: 'u1-revoked',
      });
      let markLoginEntered!: () => void;
      let releaseLogin!: () => void;
      const loginEntered = new Promise<void>((r) => {
        markLoginEntered = r;
      });
      const loginGate = new Promise<void>((r) => {
        releaseLogin = r;
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me')) {
            return new Response(
              JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r-me' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({
                error: { code: 'REFRESH_TOKEN_INVALID', message: 'revoked', requestId: 'r-ref' },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify') || url.endsWith('/v1/auth/apple')) {
            markLoginEntered();
            await loginGate;
            return new Response(
              JSON.stringify({
                error: {
                  code: sc.mode === 'sms' ? 'INVALID_OTP' : 'INVALID_APPLE_TOKEN',
                  message: sc.errMsg,
                  requestId: 'r-login',
                },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      useAuthStore.setState(sc.initial);
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage,
        appleAuthAdapter: {
          isAvailable: async () => true,
          signIn: async () => ({
            identityToken: 'apple-id',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-1',
          }),
        },
        clearLocalCaches: clearLocalCachesSpy,
      });

      const loginP =
        sc.mode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613900000002', '000000')
          : useAuthStore.getState().loginWithApple();
      await loginEntered;
      // Trigger real background 401 -> refresh 401 -> clearTokensIfMatch + onAuthExpired().
      await expect(realApi.getMe()).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      expect(await tokenStorage.getTokens()).toBeNull();

      releaseLogin();
      await expect(loginP).rejects.toThrow(sc.errMsg);

      const state = useAuthStore.getState();
      expect(state.isAuthenticated, sc.label).toBe(false);
      expect(state.user, sc.label).toBeNull();
      expect(state.isHydrated, sc.label).toBe(true);
      expect(state.isLoading, sc.label).toBe(false);
      expect(state.authError, sc.label).toBe(sc.errMsg);
      expect(await tokenStorage.getTokens(), sc.label).toBeNull();
    }
  });

  it('C5-MED-2 & C5-LOW-4: preserves cache clear during deleteAccount/logout bg 401 expiry and sets isHydrated=true', async () => {
    // (a) deleteAccount() succeeds 200 while real background 401 refresh rejects -> local caches cleared.
    {
      saveDraft(ctx.db, {
        clientId: 'u1-draft-del',
        sessionType: 'strength',
        title: 'U1 Private',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, USER_1);
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      });
      let markDeleteEntered!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((r) => {
        markDeleteEntered = r;
      });
      const deleteGate = new Promise<void>((r) => {
        releaseDelete = r;
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            markDeleteEntered();
            await deleteGate;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me')) {
            return new Response(
              JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-me' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'REFRESH_TOKEN_INVALID', message: 'rev', requestId: 'r-ref' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await deleteEntered;
      await expect(realApi.getMe()).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      releaseDelete();
      await delP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, 'u1-draft-del')).toBeNull();
      expect(getSyncKvJson<UserProfile>(ctx.db, SYNC_KV_KEYS.authUserProfile)).toBeNull();
      expect(await tokenStorage.getTokens()).toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().isHydrated).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
    }

    // (b) logout() with direct handleAuthExpired() while apiClient.logout() is suspended -> caches cleared & isHydrated=true.
    {
      saveDraft(ctx.db, {
        clientId: 'u1-draft-logout',
        sessionType: 'strength',
        title: 'U1 Logout',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      });
      let releaseLogout!: () => void;
      const logoutGate = new Promise<void>((r) => {
        releaseLogout = r;
      });
      clearLocalCachesSpy.mockClear();
      configureStore({
        logout: vi.fn(async () => {
          await logoutGate;
        }),
      });
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: false,
        isLoading: false,
        authError: null,
      });

      const logoutP = useAuthStore.getState().logout();
      useAuthStore.getState().handleAuthExpired();
      releaseLogout();
      await logoutP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, 'u1-draft-logout')).toBeNull();
      expect(await tokenStorage.getTokens()).toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().isHydrated).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
    }

    // (c) deleteAccount() where deleteMe() fails after bg 401 expiry -> clears auth state while preserving delete error.
    {
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      });
      let markDeleteEntered!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((r) => {
        markDeleteEntered = r;
      });
      const deleteGate = new Promise<void>((r) => {
        releaseDelete = r;
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            markDeleteEntered();
            await deleteGate;
            return new Response(
              JSON.stringify({ error: { code: 'DELETE_FAILED', message: '注销服务暂不可用', requestId: 'r-del' } }),
              { status: 500, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me')) {
            return new Response(
              JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-me' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'REFRESH_TOKEN_INVALID', message: 'rev', requestId: 'r-ref' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await deleteEntered;
      await expect(realApi.getMe()).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      releaseDelete();
      await expect(delP).rejects.toThrow('注销服务暂不可用');

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.authError).toBe('注销服务暂不可用');
      expect(await tokenStorage.getTokens()).toBeNull();
    }

    // (d) logout() interrupting cold hydrateSession() leaves isHydrated: true.
    {
      let releaseMe!: () => void;
      const meGate = new Promise<UserProfile>((r) => {
        releaseMe = () => r(USER_1);
      });
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      });
      configureStore({
        getMe: vi.fn(() => meGate),
      });
      useAuthStore.setState({
        user: null,
        isAuthenticated: false,
        isHydrated: false,
        isLoading: false,
        authError: null,
      });

      const hydP = useAuthStore.getState().hydrateSession();
      await new Promise((r) => setTimeout(r, 5));
      await useAuthStore.getState().logout();
      releaseMe();
      await hydP;

      const state = useAuthStore.getState();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(await tokenStorage.getTokens()).toBeNull();
    }
  });

  it('C5-MED-3 & STALE-LOGIN-NAV-SILENT-RETURN: hydrateSession yields to in-flight login and stale login rejects AUTH_EXPIRED', async () => {
    // (a) Empty Keychain hydrateSession() during suspended loginWithSms() -> U2 wins in both Zustand & Keychain.
    for (const seedExpiredU1 of [false, true] as const) {
      tokenStorage = createInMemoryTokenStorage(
        seedExpiredU1 ? { accessToken: 'u1-exp', refreshToken: 'u1-rev' } : null
      );
      let markSmsEntered!: () => void;
      let releaseSms!: () => void;
      const smsEntered = new Promise<void>((r) => {
        markSmsEntered = r;
      });
      const smsGate = new Promise<void>((r) => {
        releaseSms = r;
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/sms/verify')) {
            markSmsEntered();
            await smsGate;
            return new Response(
              JSON.stringify({
                accessToken: 'u2-acc',
                refreshToken: 'u2-ref',
                expiresInSec: 900,
                user: USER_2,
                isNewUser: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me') || url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-1' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      useAuthStore.setState({
        user: null,
        isAuthenticated: false,
        isHydrated: false,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        writeCachedUserProfile: (p) => setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, p),
        clearLocalCaches: clearLocalCachesSpy,
      });

      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      await smsEntered;
      await useAuthStore.getState().hydrateSession();
      releaseSms();
      await loginP;

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(true);
      expect(state.isHydrated).toBe(true);
      expect(state.user?.id).toBe(USER_2.id);
      expect(await tokenStorage.getTokens()).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    }

    // (b) Stale loginWithSms() and loginWithApple() reject with AUTH_EXPIRED instead of silently returning res.user.
    for (const mode of ['sms', 'apple'] as const) {
      let release!: () => void;
      const gate = new Promise<void>((r) => {
        release = r;
      });
      tokenStorage = createInMemoryTokenStorage({
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      });
      configureStore({
        verifySmsOtp: vi.fn(async () => {
          await gate;
          return {
            accessToken: 'u2-acc',
            refreshToken: 'u2-ref',
            expiresInSec: 900,
            user: USER_2,
            isNewUser: false,
          };
        }),
        signInWithApple: vi.fn(async () => {
          await gate;
          return {
            accessToken: 'u2-ap-acc',
            refreshToken: 'u2-ap-ref',
            expiresInSec: 900,
            user: USER_2,
            isNewUser: false,
          };
        }),
      });
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });

      const p =
        mode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613900000002', '123456')
          : useAuthStore.getState().loginWithApple();
      await new Promise((r) => setTimeout(r, 5));
      await useAuthStore.getState().logout();
      release();
      await expect(p).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
    }
  });

  it('LOGOUT-VS-LOGIN2-WIPE (real createApiClient): U1 logout(true) racing U2 loginWithSms never sends Bearer u2-acc', async () => {
    let currentTokens: { accessToken: string; refreshToken: string } | null = {
      accessToken: 'u1-acc',
      refreshToken: 'u1-ref',
    };
    let readCount = 0;
    let markReadEntered!: () => void;
    let releaseRead!: () => void;
    const readEntered = new Promise<void>((r) => {
      markReadEntered = r;
    });
    const readGate = new Promise<void>((r) => {
      releaseRead = r;
    });
    const nonSerialized = {
      async getTokens() {
        readCount += 1;
        if (readCount === 1) {
          markReadEntered();
          await readGate;
        }
        return currentTokens ? { ...currentTokens } : null;
      },
      async setTokens(next: { accessToken: string; refreshToken: string }, opts?: { shouldCommit?: () => boolean }) {
        if (opts?.shouldCommit && !opts.shouldCommit()) return;
        currentTokens = { ...next };
      },
      async clearTokens() {
        currentTokens = null;
      },
    };
    const logoutCalls: Array<{ auth: string | null; body: unknown }> = [];
    const realApi = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage: nonSerialized,
      fetchImpl: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/logout')) {
          logoutCalls.push({
            auth: new Headers(init?.headers).get('authorization'),
            body: JSON.parse(String(init?.body ?? '{}')),
          });
          return new Response(null, { status: 204 });
        }
        if (url.endsWith('/v1/auth/sms/verify')) {
          return new Response(
            JSON.stringify({
              accessToken: 'u2-acc',
              refreshToken: 'u2-ref',
              expiresInSec: 900,
              user: USER_2,
              isNewUser: false,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(null, { status: 404 });
      },
    });
    useAuthStore.setState({
      user: USER_1,
      isAuthenticated: true,
      isHydrated: true,
      isLoading: false,
      authError: null,
    });
    useAuthStore.getState().setDeps({
      apiClient: realApi,
      tokenStorage: nonSerialized,
      clearLocalCaches: clearLocalCachesSpy,
    });

    const logoutP = useAuthStore.getState().logout(true);
    await readEntered;
    await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
    releaseRead();
    await logoutP;

    expect(logoutCalls).toEqual([]);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().user?.id).toBe(USER_2.id);
    expect(currentTokens).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
  });

  it('C1-MED-1: failing login superseding deleteAccount/logout mid-clearTokens clears caches & auth state; succeeding login keeps drafts intact', async () => {
    const makeRealSecureStoreWithPausedDelete = () => {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      let markDeleteEntered!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((r) => {
        markDeleteEntered = r;
      });
      const deleteGate = new Promise<void>((r) => {
        releaseDelete = r;
      });
      let pausedOnce = false;
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
          if (!pausedOnce && key === 'forgestride_refresh_token_v1') {
            pausedOnce = true;
            markDeleteEntered();
            await deleteGate;
          }
        },
      });
      return { backing, adapter, deleteEntered, releaseDelete };
    };

    // (a) deleteAccount() 200 -> clearTokens() wipes Keychain & suspends -> failing loginWithSms() (401) supersedes.
    {
      saveDraft(ctx.db, {
        clientId: 'u1-draft-c1-del',
        sessionType: 'strength',
        title: 'U1 Delete Split-Brain',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter, deleteEntered, releaseDelete } =
        makeRealSecureStoreWithPausedDelete();
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(
              JSON.stringify({
                error: { code: 'INVALID_OTP', message: 'U2验证码错误', requestId: 'r-otp' },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await deleteEntered;
      await expect(
        useAuthStore.getState().loginWithSms('+8613900000002', '000000')
      ).rejects.toThrow('U2验证码错误');
      releaseDelete();
      await delP;

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.authError).toBe('U2验证码错误');
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, 'u1-draft-c1-del')).toBeNull();
      expect(Object.fromEntries(backing.entries())).toEqual({});
    }

    // (b) logout() 204 -> clearTokens() wipes Keychain & suspends -> failing loginWithSms() and loginWithApple() supersede.
    for (const mode of ['sms', 'apple'] as const) {
      const draftId = `u1-draft-c1-logout-${mode}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: `U1 Logout ${mode}`,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter, deleteEntered, releaseDelete } =
        makeRealSecureStoreWithPausedDelete();
      const errMsg = mode === 'sms' ? 'U2短信失败' : 'U2 Apple失败';
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify') || url.endsWith('/v1/auth/apple')) {
            return new Response(
              JSON.stringify({
                error: { code: 'UNAUTHORIZED', message: errMsg, requestId: 'r-login' },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        appleAuthAdapter: {
          isAvailable: async () => true,
          signIn: async () => ({
            identityToken: 'apple-id',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-c1',
          }),
        },
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });

      const logoutP = useAuthStore.getState().logout();
      await deleteEntered;
      const loginCall =
        mode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613900000002', '000000')
          : useAuthStore.getState().loginWithApple();
      await expect(loginCall).rejects.toThrow(errMsg);
      releaseDelete();
      await logoutP;

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.authError).toBe(errMsg);
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(Object.fromEntries(backing.entries())).toEqual({});
    }

    // (c) Positive controls: logout() mid-clearTokens() superseded by a succeeding login.
    //     - Same-user U1 re-login: 0 cache clears, U1 draft & new tokens intact.
    //     - Cross-user U2 login: exactly 1 cache clear from ensureTenantIsolation (U1->U2),
    //       0 additional clears when logout() settles, U2 draft & tokens intact.
    for (const nextUser of [USER_1, USER_2] as const) {
      const preDraftId = nextUser.id === USER_1.id ? 'u1-relogin-keep' : 'u1-evict-on-u2';
      saveDraft(ctx.db, {
        clientId: preDraftId,
        sessionType: 'strength',
        title: preDraftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter, deleteEntered, releaseDelete } =
        makeRealSecureStoreWithPausedDelete();
      const nextAcc = nextUser.id === USER_1.id ? 'u1-new-win-acc' : 'u2-win-acc';
      const nextRef = nextUser.id === USER_1.id ? 'u1-new-win-ref' : 'u2-win-ref';
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(
              JSON.stringify({
                accessToken: nextAcc,
                refreshToken: nextRef,
                expiresInSec: 900,
                user: nextUser,
                isNewUser: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);

      const logoutP = useAuthStore.getState().logout();
      await deleteEntered;
      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      // Release clearTokens() so opChain lets the new login's setTokens() run right after delete completes.
      releaseDelete();
      await loginP;

      const expectedClears = nextUser.id === USER_1.id ? 0 : 1;
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(expectedClears);
      saveDraft(ctx.db, {
        clientId: `post-login-${nextUser.id}`,
        sessionType: 'strength',
        title: 'Post Login Keep',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:05:00.000Z',
      });
      await logoutP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(expectedClears);
      expect(getDraft(ctx.db, `post-login-${nextUser.id}`)).not.toBeNull();
      if (nextUser.id === USER_1.id) {
        expect(getDraft(ctx.db, preDraftId)).not.toBeNull();
      } else {
        expect(getDraft(ctx.db, preDraftId)).toBeNull();
      }
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().user?.id).toBe(nextUser.id);
      expect(backing.get('forgestride_access_token_v1')).toBe(nextAcc);
      expect(backing.get('forgestride_refresh_token_v1')).toBe(nextRef);
    }

    // (d) Cache-clear throw safety: if clearLocalCaches() throws during failing login replay,
    //     Zustand still clears auth state and preserves the login error message.
    {
      const { adapter, deleteEntered, releaseDelete } = makeRealSecureStoreWithPausedDelete();
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(
              JSON.stringify({
                error: { code: 'INVALID_OTP', message: '验证码错误', requestId: 'r-otp-throw' },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        clearLocalCaches: () => {
          throw new Error('SQLITE_IO_ERROR');
        },
      });

      const delP = useAuthStore.getState().deleteAccount();
      await deleteEntered;
      await expect(
        useAuthStore.getState().loginWithSms('+8613900000002', '000000')
      ).rejects.toThrow('SQLITE_IO_ERROR');
      releaseDelete();
      await delP;

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.authError).toBe('验证码错误');
    }
  });

  it('C3-MED-1: deleteAccount() 200 superseded by failing login clears tokens/caches/Zustand (E3 sms/apple, E3b, E4) while succeeding U2 login wins (E5)', async () => {
    const createDeleteRaceHarness = (opts: {
      draftId: string;
      loginErrMsg?: string;
      loginSucceedsAs?: UserProfile;
    }) => {
      saveDraft(ctx.db, {
        clientId: opts.draftId,
        sessionType: 'strength',
        title: opts.draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });
      let markDeleteEntered!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((r) => {
        markDeleteEntered = r;
      });
      const deleteGate = new Promise<void>((r) => {
        releaseDelete = r;
      });
      let markLoginEntered!: () => void;
      let releaseLogin!: () => void;
      const loginEntered = new Promise<void>((r) => {
        markLoginEntered = r;
      });
      const loginGate = new Promise<void>((r) => {
        releaseLogin = r;
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            markDeleteEntered();
            await deleteGate;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify') || url.endsWith('/v1/auth/apple')) {
            markLoginEntered();
            await loginGate;
            if (opts.loginSucceedsAs) {
              return new Response(
                JSON.stringify({
                  accessToken: 'u2-acc',
                  refreshToken: 'u2-ref',
                  expiresInSec: 900,
                  user: opts.loginSucceedsAs,
                  isNewUser: false,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                error: {
                  code: 'INVALID_OTP',
                  message: opts.loginErrMsg ?? 'U2验证码错误',
                  requestId: 'r-c3-login',
                },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        appleAuthAdapter: {
          isAvailable: async () => true,
          signIn: async () => ({
            identityToken: 'apple-id',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-c3',
          }),
        },
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });
      return { backing, adapter, deleteEntered, releaseDelete, loginEntered, releaseLogin };
    };

    // E3: deleteMe() in flight -> loginWithSms / loginWithApple starts -> deleteMe() returns 200 -> login fails 401 (NO bg 401).
    for (const mode of ['sms', 'apple'] as const) {
      const draftId = `u1-e3-${mode}`;
      const h = createDeleteRaceHarness({ draftId, loginErrMsg: 'U2验证码错误' });
      const delP = useAuthStore.getState().deleteAccount();
      await h.deleteEntered;
      const loginP =
        mode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613900000002', '000000')
          : useAuthStore.getState().loginWithApple();
      await h.loginEntered;
      h.releaseDelete();
      await delP;
      h.releaseLogin();
      await expect(loginP).rejects.toThrow('U2验证码错误');

      const state = useAuthStore.getState();
      expect(state.isAuthenticated, `E3-${mode}`).toBe(false);
      expect(state.user, `E3-${mode}`).toBeNull();
      expect(state.isHydrated, `E3-${mode}`).toBe(true);
      expect(state.isLoading, `E3-${mode}`).toBe(false);
      expect(state.authError, `E3-${mode}`).toBe('U2验证码错误');
      expect(clearLocalCachesSpy, `E3-${mode}`).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), `E3-${mode}`).toBeNull();
      expect(await h.adapter.getTokens(), `E3-${mode}`).toBeNull();
      expect(Object.fromEntries(h.backing.entries()), `E3-${mode}`).toEqual({});
    }

    // E3b: deleteMe() in flight -> failing login settles BEFORE deleteMe() returns 200.
    {
      const draftId = 'u1-e3b-sms';
      const h = createDeleteRaceHarness({ draftId, loginErrMsg: 'U2验证码错误' });
      const delP = useAuthStore.getState().deleteAccount();
      await h.deleteEntered;
      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await h.loginEntered;
      h.releaseLogin();
      await expect(loginP).rejects.toThrow('U2验证码错误');
      h.releaseDelete();
      await delP;

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.authError).toBe('U2验证码错误');
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(await h.adapter.getTokens()).toBeNull();
      expect(Object.fromEntries(h.backing.entries())).toEqual({});
    }

    // E4: deleteMe() in flight -> loginWithSms starts -> bg 401 fires -> deleteMe() returns 200 -> login fails 401.
    {
      const draftId = 'u1-e4-sms';
      const h = createDeleteRaceHarness({ draftId, loginErrMsg: 'U2验证码错误' });
      const delP = useAuthStore.getState().deleteAccount();
      await h.deleteEntered;
      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await h.loginEntered;
      useAuthStore.getState().handleAuthExpired();
      h.releaseDelete();
      await delP;
      h.releaseLogin();
      await expect(loginP).rejects.toThrow('U2验证码错误');

      const state = useAuthStore.getState();
      expect(state.isAuthenticated).toBe(false);
      expect(state.user).toBeNull();
      expect(state.isHydrated).toBe(true);
      expect(state.isLoading).toBe(false);
      expect(state.authError).toBe('U2验证码错误');
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(await h.adapter.getTokens()).toBeNull();
      expect(Object.fromEntries(h.backing.entries())).toEqual({});
    }

    // E5 (positive control): deleteMe() in flight -> succeeding U2 login wins with 0 extra clears & U2 drafts intact.
    {
      const draftId = 'u1-e5-evict';
      const h = createDeleteRaceHarness({ draftId, loginSucceedsAs: USER_2 });
      const delP = useAuthStore.getState().deleteAccount();
      await h.deleteEntered;
      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      await h.loginEntered;
      h.releaseLogin();
      await loginP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      saveDraft(ctx.db, {
        clientId: 'u2-e5-draft',
        sessionType: 'strength',
        title: 'U2 Keep',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:10:00.000Z',
      });
      h.releaseDelete();
      await delP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(getDraft(ctx.db, 'u2-e5-draft')).not.toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(true);
      expect(useAuthStore.getState().user?.id).toBe(USER_2.id);
      expect(await h.adapter.getTokens()).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    }
  });

  it('C3-LOW-1: logout() 204 superseded by failing login (no bg 401) clears tokens, caches, and auth state; succeeding U1 re-login survives', async () => {
    for (const scenario of ['fail-after-204', 'fail-before-204', 'u1-relogin-before-204'] as const) {
      const draftId = `u1-c3low1-${scenario}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });
      let markLogoutEntered!: () => void;
      let releaseLogout!: () => void;
      const logoutEntered = new Promise<void>((r) => {
        markLogoutEntered = r;
      });
      const logoutGate = new Promise<void>((r) => {
        releaseLogout = r;
      });
      let markLoginEntered!: () => void;
      let releaseLogin!: () => void;
      const loginEntered = new Promise<void>((r) => {
        markLoginEntered = r;
      });
      const loginGate = new Promise<void>((r) => {
        releaseLogin = r;
      });
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) {
            markLogoutEntered();
            await logoutGate;
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            markLoginEntered();
            await loginGate;
            if (scenario === 'u1-relogin-before-204') {
              return new Response(
                JSON.stringify({
                  accessToken: 'u1-new-acc',
                  refreshToken: 'u1-new-ref',
                  expiresInSec: 900,
                  user: USER_1,
                  isNewUser: false,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                error: { code: 'INVALID_OTP', message: 'bad otp', requestId: 'r-c3l1' },
              }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });

      const logoutP = useAuthStore.getState().logout();
      await logoutEntered;
      const loginP = useAuthStore.getState().loginWithSms('+8613800000001', '000000');
      await loginEntered;

      if (scenario === 'fail-after-204') {
        releaseLogout();
        await logoutP;
        releaseLogin();
        await expect(loginP).rejects.toThrow('bad otp');
      } else if (scenario === 'fail-before-204') {
        releaseLogin();
        await expect(loginP).rejects.toThrow('bad otp');
        releaseLogout();
        await logoutP;
      } else {
        releaseLogin();
        await loginP;
        releaseLogout();
        await logoutP;
      }

      if (scenario === 'u1-relogin-before-204') {
        expect(clearLocalCachesSpy).toHaveBeenCalledTimes(0);
        expect(getDraft(ctx.db, draftId)).not.toBeNull();
        expect(useAuthStore.getState().isAuthenticated).toBe(true);
        expect(useAuthStore.getState().user?.id).toBe(USER_1.id);
        expect(await adapter.getTokens()).toEqual({
          accessToken: 'u1-new-acc',
          refreshToken: 'u1-new-ref',
        });
      } else {
        expect(clearLocalCachesSpy, scenario).toHaveBeenCalledTimes(1);
        expect(getDraft(ctx.db, draftId), scenario).toBeNull();
        expect(useAuthStore.getState().isAuthenticated, scenario).toBe(false);
        expect(useAuthStore.getState().user, scenario).toBeNull();
        expect(useAuthStore.getState().isHydrated, scenario).toBe(true);
        expect(useAuthStore.getState().authError, scenario).toBe('bad otp');
        expect(await adapter.getTokens(), scenario).toBeNull();
      }
    }
  });

  it('deleteAccount() catch replays pendingCacheClear after interrupted logout() mid-clearTokens() and closes revert 2d on post-verify throw', async () => {
    const makePausedLogoutStore = () => {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      let markDeleteEntered!: () => void;
      let releaseDelete!: () => void;
      const deleteEntered = new Promise<void>((r) => {
        markDeleteEntered = r;
      });
      const deleteGate = new Promise<void>((r) => {
        releaseDelete = r;
      });
      let pausedOnce = false;
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
          if (!pausedOnce && key === 'forgestride_refresh_token_v1') {
            pausedOnce = true;
            markDeleteEntered();
            await deleteGate;
          }
        },
      });
      return { backing, adapter, deleteEntered, releaseDelete };
    };

    // (a) logout() interrupted mid-clearTokens() -> deleteAccount() fails 500 -> catch replays pendingCacheClear.
    {
      saveDraft(ctx.db, {
        clientId: 'u1-draft-del-catch',
        sessionType: 'strength',
        title: 'Must wipe on catch replay',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter, deleteEntered, releaseDelete } = makePausedLogoutStore();
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: {
          bumpAuthEpoch: vi.fn(() => 1),
          logout: vi.fn(async () => {}),
          deleteMe: vi.fn(async () => {
            throw new ApiClientError({
              status: 500,
              code: 'DELETE_FAILED',
              message: '注销失败',
              requestId: 'r-del-500',
            });
          }),
        } as unknown as ApiClient,
        tokenStorage: adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const logoutP = useAuthStore.getState().logout();
      await deleteEntered;
      await expect(useAuthStore.getState().deleteAccount()).rejects.toThrow('注销失败');
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      releaseDelete();
      await logoutP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, 'u1-draft-del-catch')).toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().isHydrated).toBe(true);
      expect(useAuthStore.getState().authError).toBe('注销失败');
      expect(Object.fromEntries(backing.entries())).toEqual({});
    }

    // (b) E2 followed by a failing login AND post-verify writeOnboardingFlag throw (kills revert 2d):
    //     resetPendingTermination() on login success prevents spurious cache clears.
    for (const mode of ['sms', 'apple'] as const) {
      const draftId = `u1-2d-${mode}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: 'Keep U1 draft',
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
      const { backing, adapter, deleteEntered, releaseDelete } = makePausedLogoutStore();
      let failNextVerify = false;
      let throwOnboardingOnce = true;
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify') || url.endsWith('/v1/auth/apple')) {
            if (failNextVerify) {
              return new Response(
                JSON.stringify({
                  error: { code: 'INVALID_OTP', message: '后续失败', requestId: 'r-sub-fail' },
                }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                accessToken: 'u1-relogin-acc',
                refreshToken: 'u1-relogin-ref',
                expiresInSec: 900,
                user: USER_1,
                isNewUser: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        appleAuthAdapter: {
          isAvailable: async () => true,
          signIn: async () => ({
            identityToken: 'apple-id',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-2d',
          }),
        },
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        writeOnboardingFlag: () => {
          if (throwOnboardingOnce) {
            throwOnboardingOnce = false;
            throw new Error('ONBOARDING_KV_WRITE_ERR');
          }
        },
        clearLocalCaches: clearLocalCachesSpy,
      });

      const logoutP = useAuthStore.getState().logout();
      await deleteEntered;
      const loginCall =
        mode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613800000001', '123456')
          : useAuthStore.getState().loginWithApple();
      releaseDelete();
      await expect(loginCall).rejects.toThrow('ONBOARDING_KV_WRITE_ERR');
      await logoutP;

      expect(clearLocalCachesSpy, `2d-${mode}`).toHaveBeenCalledTimes(0);
      expect(getDraft(ctx.db, draftId), `2d-${mode}`).not.toBeNull();
      expect(backing.get('forgestride_access_token_v1'), `2d-${mode}`).toBe('u1-relogin-acc');

      // Follow-up failing login must also not replay the cleared logout cache flag.
      failNextVerify = true;
      const nextFail =
        mode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613800000001', '000000')
          : useAuthStore.getState().loginWithApple();
      await expect(nextFail).rejects.toThrow('后续失败');
      expect(clearLocalCachesSpy, `2d-followup-${mode}`).toHaveBeenCalledTimes(0);
      expect(getDraft(ctx.db, draftId), `2d-followup-${mode}`).not.toBeNull();
    }
  });

  it('REV5-HIGH-1 / C5W3-MED-1: stale pre-login delete/logout never wipes U2 session or causes double-clear during later failing login', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    const makeHarness = (opts: {
      staleKind: 'delete' | 'logout';
      u2DraftId: string;
      failMode: 'sms' | 'apple';
    }) => {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });
      const staleEntered = createDeferred();
      const staleRelease = createDeferred();
      const failEntered = createDeferred();
      const failRelease = createDeferred();
      let staleCaptured = false;
      let failNextLogin = false;
      let nextLoginUser = USER_2;
      let nextAcc = 'u2-acc';
      let nextRef = 'u2-ref';

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (opts.staleKind === 'delete' && url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            if (!staleCaptured) {
              staleCaptured = true;
              staleEntered.resolve();
              await staleRelease.promise;
            }
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (opts.staleKind === 'logout' && url.endsWith('/v1/auth/logout')) {
            if (!staleCaptured) {
              staleCaptured = true;
              staleEntered.resolve();
              await staleRelease.promise;
            }
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify') || url.endsWith('/v1/auth/apple')) {
            if (failNextLogin) {
              failEntered.resolve();
              await failRelease.promise;
              return new Response(
                JSON.stringify({
                  error: {
                    code: opts.failMode === 'sms' ? 'INVALID_OTP' : 'INVALID_APPLE_TOKEN',
                    message: '验证码错',
                    requestId: 'r-rev5-fail',
                  },
                }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                accessToken: nextAcc,
                refreshToken: nextRef,
                expiresInSec: 900,
                user: nextLoginUser,
                isNewUser: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });

      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        appleAuthAdapter: {
          isAvailable: async () => true,
          signIn: async () => ({
            identityToken: 'apple-id',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-rev5-h1',
          }),
        },
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });

      return {
        backing,
        staleEntered,
        staleRelease,
        failEntered,
        failRelease,
        setFailNextLogin: (v: boolean) => {
          failNextLogin = v;
        },
        setNextUser: (u: UserProfile, acc: string, ref: string) => {
          nextLoginUser = u;
          nextAcc = acc;
          nextRef = ref;
        },
      };
    };

    // (a) Wrong-user wipe: stale U1 deleteMe() 200 (SMS fail) and stale U1 logout() 204 (Apple fail).
    for (const tc of [
      { label: 'delete-then-u2-sms-fail', staleKind: 'delete' as const, failMode: 'sms' as const },
      { label: 'logout-then-u2-apple-fail', staleKind: 'logout' as const, failMode: 'apple' as const },
    ]) {
      const draftId = `u2-keep-${tc.label}`;
      const h = makeHarness({ staleKind: tc.staleKind, u2DraftId: draftId, failMode: tc.failMode });
      const staleP =
        tc.staleKind === 'delete'
          ? useAuthStore.getState().deleteAccount()
          : useAuthStore.getState().logout();
      await h.staleEntered.promise;

      h.setNextUser(USER_2, 'u2-acc', 'u2-ref');
      await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      expect(clearLocalCachesSpy, tc.label).toHaveBeenCalledTimes(1);
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: 'U2 Must Survive',
        payload: { sets: [] },
        updatedAt: '2026-12-31T09:00:00.000Z',
      });

      h.setFailNextLogin(true);
      const failLoginP =
        tc.failMode === 'sms'
          ? useAuthStore.getState().loginWithSms('+8613900000002', '000000')
          : useAuthStore.getState().loginWithApple();
      await h.failEntered.promise;

      h.staleRelease.resolve();
      await staleP;
      h.failRelease.resolve();
      await expect(failLoginP).rejects.toThrow('验证码错');

      expect(clearLocalCachesSpy, tc.label).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), tc.label).not.toBeNull();
      expect(useAuthStore.getState().isAuthenticated, tc.label).toBe(true);
      expect(useAuthStore.getState().user?.id, tc.label).toBe(USER_2.id);
      expect(useAuthStore.getState().isLoading, tc.label).toBe(false);
      expect(useAuthStore.getState().authError, tc.label).toBe('验证码错');
      expect(Object.fromEntries(h.backing.entries()), tc.label).toEqual({
        forgestride_access_token_v1: 'u2-acc',
        forgestride_refresh_token_v1: 'u2-ref',
      });
    }

    // (b) Double-clear: stale deleteMe() 200 after logout() completed (lastCompletedTerminationSeq > seq).
    {
      const h = makeHarness({
        staleKind: 'delete',
        u2DraftId: 'post-logout-keep-del',
        failMode: 'sms',
      });
      const staleDelP = useAuthStore.getState().deleteAccount();
      await h.staleEntered.promise;

      await useAuthStore.getState().logout();
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      saveDraft(ctx.db, {
        clientId: 'post-logout-keep-del',
        sessionType: 'strength',
        title: 'Should Not Double-Clear',
        payload: { sets: [] },
        updatedAt: '2026-12-31T09:05:00.000Z',
      });

      h.setFailNextLogin(true);
      const failLoginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await h.failEntered.promise;

      h.staleRelease.resolve();
      await staleDelP;
      h.failRelease.resolve();
      await expect(failLoginP).rejects.toThrow('验证码错');

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, 'post-logout-keep-del')).not.toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().authError).toBe('验证码错');
      expect(Object.fromEntries(h.backing.entries())).toEqual({});
    }

    // (c) Double-clear: stale U1 logout() 204 after U2 login + U2 logout + failing login.
    {
      const h = makeHarness({
        staleKind: 'logout',
        u2DraftId: 'post-logout-keep-log',
        failMode: 'sms',
      });
      const staleLogoutP = useAuthStore.getState().logout();
      await h.staleEntered.promise;

      h.setNextUser(USER_2, 'u2-acc', 'u2-ref');
      await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      await useAuthStore.getState().logout();
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(2);
      saveDraft(ctx.db, {
        clientId: 'post-logout-keep-log',
        sessionType: 'strength',
        title: 'Should Not Triple-Clear',
        payload: { sets: [] },
        updatedAt: '2026-12-31T09:10:00.000Z',
      });

      h.setFailNextLogin(true);
      const failLoginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await h.failEntered.promise;

      h.staleRelease.resolve();
      await staleLogoutP;
      h.failRelease.resolve();
      await expect(failLoginP).rejects.toThrow('验证码错');

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(2);
      expect(getDraft(ctx.db, 'post-logout-keep-log')).not.toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(Object.fromEntries(h.backing.entries())).toEqual({});
    }
  });

  it('REV5-MED-1 / C5W3-MED-2: preserves confirmed server termination across concurrent delete, logout, and failing login (TR6, TR15, TR5)', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const makeAdapter = () => {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });
      return { backing, adapter };
    };

    // TR6: double deleteAccount() (#1 returns 200, #2 fails 500 or 401 -> refresh 401).
    for (const del2Mode of ['500', '401-refresh-401'] as const) {
      const draftId = `u1-tr6-${del2Mode}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter } = makeAdapter();
      const del1Entered = createDeferred();
      const del1Release = createDeferred();
      const del2Entered = createDeferred();
      const del2Release = createDeferred();
      let delCount = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delCount += 1;
            if (delCount === 1) {
              del1Entered.resolve();
              await del1Release.promise;
              return new Response(
                JSON.stringify({
                  deleted: true,
                  deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                  purgeAfterAt: '2027-01-30T12:00:00.000Z',
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            del2Entered.resolve();
            await del2Release.promise;
            if (del2Mode === '500') {
              return new Response(
                JSON.stringify({ error: { code: 'SERVER_ERROR', message: '服务器错误', requestId: 'r-d2' } }),
                { status: 500, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r-d2' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'REFRESH_TOKEN_INVALID', message: 'revoked', requestId: 'r-ref' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const del1P = useAuthStore.getState().deleteAccount();
      await del1Entered.promise;
      const del2P = useAuthStore.getState().deleteAccount();
      await del2Entered.promise;

      del1Release.resolve();
      await del1P;
      del2Release.resolve();
      const expectedMsg = del2Mode === '500' ? '服务器错误' : '登录状态已过期，请重新登录';
      await expect(del2P).rejects.toThrow(expectedMsg);

      expect(clearLocalCachesSpy, del2Mode).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), del2Mode).toBeNull();
      expect(Object.fromEntries(backing.entries()), del2Mode).toEqual({});
      expect(useAuthStore.getState().isAuthenticated, del2Mode).toBe(false);
      expect(useAuthStore.getState().user, del2Mode).toBeNull();
      expect(useAuthStore.getState().isHydrated, del2Mode).toBe(true);
      expect(useAuthStore.getState().isLoading, del2Mode).toBe(false);
      expect(useAuthStore.getState().authError, del2Mode).toBe(expectedMsg);
    }

    // TR15: logout() #1 returns 204 during failing deleteAccount() #2 (500 or 401 -> refresh 401).
    for (const delMode of ['500', '401-refresh-401'] as const) {
      const draftId = `u1-tr15-${delMode}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter } = makeAdapter();
      const logoutEntered = createDeferred();
      const logoutRelease = createDeferred();
      const delEntered = createDeferred();
      const delRelease = createDeferred();

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) {
            logoutEntered.resolve();
            await logoutRelease.promise;
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                error: {
                  code: delMode === '500' ? 'DELETE_FAILED' : 'UNAUTHORIZED',
                  message: delMode === '500' ? '注销失败' : 'expired',
                  requestId: 'r-tr15',
                },
              }),
              { status: delMode === '500' ? 500 : 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'REFRESH_TOKEN_INVALID', message: 'revoked', requestId: 'r-ref' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const logoutP = useAuthStore.getState().logout();
      await logoutEntered.promise;
      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;

      logoutRelease.resolve();
      await logoutP;
      delRelease.resolve();
      const expectedMsg = delMode === '500' ? '注销失败' : '登录状态已过期，请重新登录';
      await expect(delP).rejects.toThrow(expectedMsg);

      expect(clearLocalCachesSpy, delMode).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), delMode).toBeNull();
      expect(Object.fromEntries(backing.entries()), delMode).toEqual({});
      expect(useAuthStore.getState().isAuthenticated, delMode).toBe(false);
      expect(useAuthStore.getState().user, delMode).toBeNull();
      expect(useAuthStore.getState().authError, delMode).toBe(expectedMsg);
    }

    // TR5: deleteMe() #1 returns 200 during offline-failing logout() #2 superseded by failing loginWithSms() #3.
    {
      const draftId = 'u1-tr5-offline-logout';
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const { backing, adapter } = makeAdapter();
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const logoutEntered = createDeferred();
      const logoutRelease = createDeferred();
      const loginEntered = createDeferred();
      const loginRelease = createDeferred();

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/logout')) {
            logoutEntered.resolve();
            await logoutRelease.promise;
            throw new TypeError('Network request failed');
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            loginEntered.resolve();
            await loginRelease.promise;
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'U2验证码错误', requestId: 'r-tr5' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      const logoutP = useAuthStore.getState().logout();
      await logoutEntered.promise;
      delRelease.resolve();
      await delP;

      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await loginEntered.promise;
      logoutRelease.resolve();
      await logoutP;
      loginRelease.resolve();
      await expect(loginP).rejects.toThrow('U2验证码错误');

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(Object.fromEntries(backing.entries())).toEqual({});
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().isHydrated).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
      expect(useAuthStore.getState().authError).toBe('U2验证码错误');
    }
  });

  it('REV5-LOW-1 / TR3 / C6-LOW-1: supersedes hydrateSession immediately on late deleteMe 200 / logout 204 (incl. hanging getMe and interrupted clearTokens)', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const cases: Array<{
      termKind: 'delete' | 'logout';
      getMeOutcome: '503' | '200' | '401' | '400' | 'hanging';
    }> = [
      { termKind: 'delete', getMeOutcome: '503' },
      { termKind: 'delete', getMeOutcome: '200' },
      { termKind: 'delete', getMeOutcome: '401' },
      { termKind: 'delete', getMeOutcome: '400' },
      { termKind: 'delete', getMeOutcome: 'hanging' },
      { termKind: 'logout', getMeOutcome: '503' },
      { termKind: 'logout', getMeOutcome: '200' },
    ];

    for (const tc of cases) {
      const label = `${tc.termKind}-${tc.getMeOutcome}`;
      const draftId = `u1-tr3-${label}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: label,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
      setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, USER_1);
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });
      const termEntered = createDeferred();
      const termRelease = createDeferred();
      const getMeEntered = createDeferred();
      const getMeRelease = createDeferred();

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (tc.termKind === 'delete' && url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            termEntered.resolve();
            await termRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (tc.termKind === 'logout' && url.endsWith('/v1/auth/logout')) {
            termEntered.resolve();
            await termRelease.promise;
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'fail', requestId: 'r-f' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me')) {
            getMeEntered.resolve();
            await getMeRelease.promise;
            if (tc.getMeOutcome === '503') {
              return new Response(
                JSON.stringify({ error: { code: 'UNAVAILABLE', message: 'down', requestId: 'r-503' } }),
                { status: 503, headers: { 'content-type': 'application/json' } }
              );
            }
            if (tc.getMeOutcome === '401') {
              return new Response(
                JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-401' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            if (tc.getMeOutcome === '400') {
              return new Response(
                JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'bad', requestId: 'r-400' } }),
                { status: 400, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(JSON.stringify(USER_1), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'REFRESH_TOKEN_INVALID', message: 'rev', requestId: 'r-ref' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        readCachedUserProfile: () => getSyncKvJson<UserProfile>(ctx.db, SYNC_KV_KEYS.authUserProfile),
        writeCachedUserProfile: (p) => setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, p),
        clearLocalCaches: clearLocalCachesSpy,
      });

      const termP =
        tc.termKind === 'delete'
          ? useAuthStore.getState().deleteAccount()
          : useAuthStore.getState().logout();
      await termEntered.promise;
      await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow('fail');

      const hydP = useAuthStore.getState().hydrateSession();
      await getMeEntered.promise;

      // Resolve termination BEFORE getMe() resolves (proves immediate cleanup even when getMe() hangs).
      termRelease.resolve();
      await termP;

      expect(clearLocalCachesSpy, `immediate-${label}`).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), `immediate-${label}`).toBeNull();
      expect(Object.fromEntries(backing.entries()), `immediate-${label}`).toEqual({});
      expect(useAuthStore.getState().isAuthenticated, `immediate-${label}`).toBe(false);
      expect(useAuthStore.getState().user, `immediate-${label}`).toBeNull();
      expect(useAuthStore.getState().isHydrated, `immediate-${label}`).toBe(true);
      expect(useAuthStore.getState().isLoading, `immediate-${label}`).toBe(false);

      // Drain getMe() so no dangling promises remain.
      getMeRelease.resolve();
      await hydP;

      expect(clearLocalCachesSpy, `settled-${label}`).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), `settled-${label}`).toBeNull();
      expect(Object.fromEntries(backing.entries()), `settled-${label}`).toEqual({});
      expect(useAuthStore.getState().isAuthenticated, `settled-${label}`).toBe(false);
      expect(useAuthStore.getState().user, `settled-${label}`).toBeNull();
      expect(useAuthStore.getState().isHydrated, `settled-${label}`).toBe(true);
      expect(useAuthStore.getState().isLoading, `settled-${label}`).toBe(false);
    }

    // Approach A interrupted mid-clearTokens() by a failing loginWithSms().
    {
      const draftId = 'u1-tr3-interrupted-clear';
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const clearEntered = createDeferred();
      const clearRelease = createDeferred();
      let pausedOnce = false;
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
          if (!pausedOnce && key === 'forgestride_refresh_token_v1') {
            pausedOnce = true;
            clearEntered.resolve();
            await clearRelease.promise;
          }
        },
      });
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const getMeEntered = createDeferred();
      const getMeRelease = createDeferred();
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: '登录失败', requestId: 'r-lf' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me')) {
            getMeEntered.resolve();
            await getMeRelease.promise;
            return new Response(JSON.stringify(USER_1), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow('登录失败');
      const hydP = useAuthStore.getState().hydrateSession();
      await getMeEntered.promise;

      delRelease.resolve();
      await clearEntered.promise;
      // Failing login supersedes Approach A cleanup mid-clearTokens().
      await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow('登录失败');
      clearRelease.resolve();
      await delP;
      getMeRelease.resolve();
      await hydP;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(Object.fromEntries(backing.entries())).toEqual({});
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().isHydrated).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
      expect(useAuthStore.getState().authError).toBe('登录失败');
    }
  });

  it('C5W3-LOW-1: restores pendingTokenClear when superseded clearTokens() throws, preserves U2 tokens on success/completed-login/completed-term, and wipes caches on non-superseded throw', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const makeThrowingPauseStorage = (mode: 'serialized' | 'non-serialized') => {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const clearEntered = createDeferred();
      const clearRelease = createDeferred();
      let throwNextClear = true;
      let clearCalls = 0;

      const rawStore = {
        async getItemAsync(key: string) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key: string, value: string) {
          backing.set(key, value);
        },
        async deleteItemAsync(key: string) {
          if (key === 'forgestride_refresh_token_v1' && throwNextClear) {
            throwNextClear = false;
            clearEntered.resolve();
            await clearRelease.promise;
            throw new Error('KEYCHAIN_BUSY');
          }
          backing.delete(key);
        },
      };

      const adapter =
        mode === 'serialized'
          ? createSecureStoreAdapter(rawStore)
          : {
              async getTokens() {
                const accessToken = backing.get('forgestride_access_token_v1');
                const refreshToken = backing.get('forgestride_refresh_token_v1');
                return accessToken && refreshToken ? { accessToken, refreshToken } : null;
              },
              async setTokens(
                next: { accessToken: string; refreshToken: string },
                opts?: { shouldCommit?: () => boolean }
              ) {
                if (opts?.shouldCommit && !opts.shouldCommit()) return;
                backing.set('forgestride_access_token_v1', next.accessToken);
                backing.set('forgestride_refresh_token_v1', next.refreshToken);
              },
              async clearTokens() {
                clearCalls += 1;
                if (throwNextClear) {
                  throwNextClear = false;
                  clearEntered.resolve();
                  await clearRelease.promise;
                  throw new Error('KEYCHAIN_BUSY');
                }
                backing.delete('forgestride_access_token_v1');
                backing.delete('forgestride_refresh_token_v1');
              },
            };

      return {
        backing,
        adapter,
        clearEntered,
        clearRelease,
        getClearCalls: () => clearCalls,
      };
    };

    // (a) 3b_u3_fail_throw_clear_clean (runPendingTerminationCleanup superseded clearTokens() throw).
    {
      const draftId = 'u1-c5w3l1-3b';
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const st = makeThrowingPauseStorage('serialized');
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const login2Entered = createDeferred();
      const login2Release = createDeferred();
      const login3Entered = createDeferred();
      const login3Release = createDeferred();
      let verifyCount = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: st.adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            verifyCount += 1;
            if (verifyCount === 1) {
              login2Entered.resolve();
              await login2Release.promise;
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'login2 fail', requestId: 'r-l2' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            login3Entered.resolve();
            await login3Release.promise;
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'login3 fail', requestId: 'r-l3' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: st.adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      const login2P = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await login2Entered.promise;
      delRelease.resolve();
      await delP;
      login2Release.resolve();
      await st.clearEntered.promise;

      const login3P = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await login3Entered.promise;
      st.clearRelease.resolve();
      await expect(login2P).rejects.toThrow('login2 fail');
      login3Release.resolve();
      await expect(login3P).rejects.toThrow('login3 fail');

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(Object.fromEntries(st.backing.entries())).toEqual({});
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().authError).toBe('login3 fail');
    }

    // (b) 2a_fail_throw_clear and 2a_succeed_u2_throw_clear (handleSupersededServerTermination).
    for (const login2Succeeds of [false, true] as const) {
      const label = login2Succeeds ? '2a-u2-ok' : '2a-fail';
      const draftId = `u1-c5w3l1-${label}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: label,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, USER_1.id);
      const st = makeThrowingPauseStorage('serialized');
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const login2Entered = createDeferred();
      const login2Release = createDeferred();
      let verifyCount = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: st.adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            verifyCount += 1;
            if (verifyCount === 1) {
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'first fail', requestId: 'r-f1' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            login2Entered.resolve();
            await login2Release.promise;
            if (login2Succeeds) {
              return new Response(
                JSON.stringify({
                  accessToken: 'u2-acc',
                  refreshToken: 'u2-ref',
                  expiresInSec: 900,
                  user: USER_2,
                  isNewUser: false,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'second fail', requestId: 'r-f2' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: st.adapter,
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow('first fail');
      delRelease.resolve();
      await st.clearEntered.promise;

      const login2P = useAuthStore.getState().loginWithSms('+8613900000002', login2Succeeds ? '123456' : '000000');
      await login2Entered.promise;
      st.clearRelease.resolve();
      await expect(delP).rejects.toThrow('KEYCHAIN_BUSY');
      login2Release.resolve();

      if (login2Succeeds) {
        await login2P;
        expect(clearLocalCachesSpy, label).toHaveBeenCalledTimes(1);
        expect(getDraft(ctx.db, draftId), label).toBeNull();
        expect(useAuthStore.getState().isAuthenticated, label).toBe(true);
        expect(useAuthStore.getState().user?.id, label).toBe(USER_2.id);
        expect(Object.fromEntries(st.backing.entries()), label).toEqual({
          forgestride_access_token_v1: 'u2-acc',
          forgestride_refresh_token_v1: 'u2-ref',
        });
      } else {
        await expect(login2P).rejects.toThrow('second fail');
        expect(clearLocalCachesSpy, label).toHaveBeenCalledTimes(1);
        expect(getDraft(ctx.db, draftId), label).toBeNull();
        expect(useAuthStore.getState().isAuthenticated, label).toBe(false);
        expect(useAuthStore.getState().user, label).toBeNull();
        expect(useAuthStore.getState().authError, label).toBe('second fail');
        expect(Object.fromEntries(st.backing.entries()), label).toEqual({});
      }
    }

    // (c) Guard checks: late clearTokens() throw after completed login OR completed termination
    //     followed by a new failing login with bg 401 must NOT re-arm pendingTokenClear.
    for (const guardKind of ['completed-login', 'completed-termination'] as const) {
      const st = makeThrowingPauseStorage('non-serialized');
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const login2Entered = createDeferred();
      const login2Release = createDeferred();
      const login4Entered = createDeferred();
      const login4Release = createDeferred();
      let verifyCount = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: st.adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            verifyCount += 1;
            if (verifyCount === 1) {
              login2Entered.resolve();
              await login2Release.promise;
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'l2 fail', requestId: 'r-g1' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            if (guardKind === 'completed-login' && verifyCount === 2) {
              return new Response(
                JSON.stringify({
                  accessToken: 'u2-safe-acc',
                  refreshToken: 'u2-safe-ref',
                  expiresInSec: 900,
                  user: USER_2,
                  isNewUser: false,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            login4Entered.resolve();
            await login4Release.promise;
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'l4 fail', requestId: 'r-g4' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: st.adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      const login2P = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await login2Entered.promise;
      delRelease.resolve();
      await delP;
      login2Release.resolve();
      await st.clearEntered.promise;

      if (guardKind === 'completed-login') {
        await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      } else {
        await useAuthStore.getState().logout();
      }
      const clearsBeforeLateThrow = st.getClearCalls();
      const login4P = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await login4Entered.promise;
      useAuthStore.getState().handleAuthExpired();
      st.clearRelease.resolve();
      await expect(login2P).rejects.toThrow('l2 fail');
      login4Release.resolve();
      await expect(login4P).rejects.toThrow('l4 fail');

      expect(st.getClearCalls(), guardKind).toBe(clearsBeforeLateThrow);
      if (guardKind === 'completed-login') {
        expect(Object.fromEntries(st.backing.entries()), guardKind).toEqual({
          forgestride_access_token_v1: 'u2-safe-acc',
          forgestride_refresh_token_v1: 'u2-safe-ref',
        });
      }
    }

    // (d) Non-superseded clearTokens() throw in runPendingTerminationCleanup still wipes caches & Zustand.
    {
      const draftId = 'u1-c5w3l1-nosupersede';
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const st = makeThrowingPauseStorage('serialized');
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const loginEntered = createDeferred();
      const loginRelease = createDeferred();

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: st.adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            loginEntered.resolve();
            await loginRelease.promise;
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'bad otp', requestId: 'r-ns' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: st.adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await loginEntered.promise;
      delRelease.resolve();
      await delP;
      loginRelease.resolve();
      await st.clearEntered.promise;
      st.clearRelease.resolve();
      await expect(loginP).rejects.toThrow('bad otp');

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().authError).toBe('bad otp');
    }
  });

  it('pairwise interleaving matrix: {login (SMS/Apple), logout, delete, hydrate, authExpired} + 3-way delete->logout(offline)->delete(500)', async () => {
    const createDeferred = () => {
      let resolve!: () => void;
      const promise = new Promise<void>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    type OpKind = 'loginSms' | 'loginApple' | 'logout' | 'delete' | 'hydrate' | 'authExpired';

    const createMatrixHarness = (opts: {
      draftId: string;
      firstUser?: UserProfile;
      smsMode?: 'u2-ok' | 'fail';
      appleMode?: 'u2-ok' | 'fail';
      logoutMode?: '204' | 'offline' | '204-then-offline';
      deleteMode?: '200' | '500';
      hydrateMode?: '200' | '503' | '401';
    }) => {
      saveDraft(ctx.db, {
        clientId: opts.draftId,
        sessionType: 'strength',
        title: opts.draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, (opts.firstUser ?? USER_1).id);
      setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, opts.firstUser ?? USER_1);
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });
      const gates: Record<'sms' | 'apple' | 'logout' | 'delete' | 'getMe', { entered: ReturnType<typeof createDeferred>; release: ReturnType<typeof createDeferred>; hold: boolean }> = {
        sms: { entered: createDeferred(), release: createDeferred(), hold: false },
        apple: { entered: createDeferred(), release: createDeferred(), hold: false },
        logout: { entered: createDeferred(), release: createDeferred(), hold: false },
        delete: { entered: createDeferred(), release: createDeferred(), hold: false },
        getMe: { entered: createDeferred(), release: createDeferred(), hold: false },
      };
      let logoutCall = 0;
      let deleteCall = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/sms/verify')) {
            if (gates.sms.hold) {
              gates.sms.hold = false;
              gates.sms.entered.resolve();
              await gates.sms.release.promise;
            }
            if ((opts.smsMode ?? 'u2-ok') === 'fail') {
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'sms err', requestId: 'r-sms' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                accessToken: 'u2-acc',
                refreshToken: 'u2-ref',
                expiresInSec: 900,
                user: USER_2,
                isNewUser: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/apple')) {
            if (gates.apple.hold) {
              gates.apple.hold = false;
              gates.apple.entered.resolve();
              await gates.apple.release.promise;
            }
            if ((opts.appleMode ?? 'u2-ok') === 'fail') {
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_APPLE_TOKEN', message: 'apple err', requestId: 'r-ap' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                accessToken: 'u2-ap-acc',
                refreshToken: 'u2-ap-ref',
                expiresInSec: 900,
                user: USER_2,
                isNewUser: false,
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/logout')) {
            logoutCall += 1;
            const currentCall = logoutCall;
            if (gates.logout.hold) {
              gates.logout.hold = false;
              gates.logout.entered.resolve();
              await gates.logout.release.promise;
            }
            const mode =
              opts.logoutMode === '204-then-offline'
                ? currentCall === 1
                  ? '204'
                  : 'offline'
                : (opts.logoutMode ?? '204');
            if (mode === 'offline') {
              throw new TypeError('Network request failed');
            }
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            deleteCall += 1;
            const currentCall = deleteCall;
            if (gates.delete.hold) {
              gates.delete.hold = false;
              gates.delete.entered.resolve();
              await gates.delete.release.promise;
            }
            const mode = currentCall === 1 ? (opts.deleteMode ?? '200') : '500';
            if (mode === '500') {
              return new Response(
                JSON.stringify({ error: { code: 'DELETE_FAILED', message: 'delete err', requestId: 'r-del' } }),
                { status: 500, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me')) {
            if (gates.getMe.hold) {
              gates.getMe.hold = false;
              gates.getMe.entered.resolve();
              await gates.getMe.release.promise;
            }
            const mode = opts.hydrateMode ?? '503';
            if (mode === '503') {
              return new Response(
                JSON.stringify({ error: { code: 'DOWN', message: 'down', requestId: 'r-503' } }),
                { status: 503, headers: { 'content-type': 'application/json' } }
              );
            }
            if (mode === '401') {
              return new Response(
                JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-401' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(JSON.stringify(USER_1), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.endsWith('/v1/auth/refresh')) {
            return new Response(
              JSON.stringify({ error: { code: 'REFRESH_TOKEN_INVALID', message: 'rev', requestId: 'r-ref' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: opts.firstUser ?? USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: adapter,
        appleAuthAdapter: {
          isAvailable: async () => true,
          signIn: async () => ({
            identityToken: 'apple-id',
            authorizationCode: 'apple-code',
            rawNonce: 'nonce-matrix',
          }),
        },
        readLastUserId: () => getSyncKv(ctx.db, SYNC_KV_KEYS.authUserId),
        writeLastUserId: (id) => setSyncKv(ctx.db, SYNC_KV_KEYS.authUserId, id),
        readCachedUserProfile: () => getSyncKvJson<UserProfile>(ctx.db, SYNC_KV_KEYS.authUserProfile),
        writeCachedUserProfile: (p) => setSyncKvJson(ctx.db, SYNC_KV_KEYS.authUserProfile, p),
        clearLocalCaches: clearLocalCachesSpy,
      });
      return { backing, gates };
    };

    const runOp = (kind: OpKind) => {
      if (kind === 'loginSms') return useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      if (kind === 'loginApple') return useAuthStore.getState().loginWithApple();
      if (kind === 'logout') return useAuthStore.getState().logout();
      if (kind === 'delete') return useAuthStore.getState().deleteAccount();
      if (kind === 'hydrate') return useAuthStore.getState().hydrateSession();
      useAuthStore.getState().handleAuthExpired();
      return Promise.resolve();
    };

    const gateKeyFor = (kind: OpKind) => {
      if (kind === 'loginSms') return 'sms' as const;
      if (kind === 'loginApple') return 'apple' as const;
      if (kind === 'logout') return 'logout' as const;
      if (kind === 'delete') return 'delete' as const;
      if (kind === 'hydrate') return 'getMe' as const;
      return null;
    };

    const pairs: Array<{
      a: OpKind;
      b: OpKind;
      expectWinner: 'u2' | 'unauth';
      expectedClears: number;
      bDeleteFail?: boolean;
      bLoginFail?: boolean;
      bLogoutOffline?: boolean;
      aHydrate401?: boolean;
      aRejectsAuthExpired?: boolean;
      bRejects?: boolean;
    }> = [
      { a: 'loginSms', b: 'loginApple', expectWinner: 'u2', expectedClears: 1, aRejectsAuthExpired: true },
      { a: 'loginApple', b: 'logout', expectWinner: 'unauth', expectedClears: 1, aRejectsAuthExpired: true },
      { a: 'loginSms', b: 'delete', expectWinner: 'unauth', expectedClears: 1, aRejectsAuthExpired: true },
      { a: 'loginSms', b: 'hydrate', expectWinner: 'u2', expectedClears: 1 },
      { a: 'loginSms', b: 'authExpired', expectWinner: 'unauth', expectedClears: 0 },
      { a: 'logout', b: 'logout', expectWinner: 'unauth', expectedClears: 1, bLogoutOffline: true },
      { a: 'logout', b: 'delete', expectWinner: 'unauth', expectedClears: 1, bDeleteFail: true, bRejects: true },
      { a: 'logout', b: 'loginSms', expectWinner: 'u2', expectedClears: 1 },
      { a: 'logout', b: 'loginApple', expectWinner: 'unauth', expectedClears: 1, bLoginFail: true, bRejects: true },
      { a: 'logout', b: 'hydrate', expectWinner: 'unauth', expectedClears: 1 },
      { a: 'logout', b: 'authExpired', expectWinner: 'unauth', expectedClears: 1 },
      { a: 'delete', b: 'logout', expectWinner: 'unauth', expectedClears: 1, bLogoutOffline: true },
      { a: 'delete', b: 'delete', expectWinner: 'unauth', expectedClears: 1, bDeleteFail: true, bRejects: true },
      { a: 'delete', b: 'loginApple', expectWinner: 'u2', expectedClears: 1 },
      { a: 'delete', b: 'loginSms', expectWinner: 'unauth', expectedClears: 1, bLoginFail: true, bRejects: true },
      { a: 'delete', b: 'hydrate', expectWinner: 'unauth', expectedClears: 1 },
      { a: 'delete', b: 'authExpired', expectWinner: 'unauth', expectedClears: 1 },
      { a: 'hydrate', b: 'hydrate', expectWinner: 'unauth', expectedClears: 0 },
      { a: 'hydrate', b: 'loginSms', expectWinner: 'u2', expectedClears: 1, aHydrate401: true },
      { a: 'hydrate', b: 'logout', expectWinner: 'unauth', expectedClears: 1 },
      { a: 'hydrate', b: 'delete', expectWinner: 'unauth', expectedClears: 1 },
      { a: 'hydrate', b: 'authExpired', expectWinner: 'unauth', expectedClears: 0 },
    ];

    for (const p of pairs) {
      const label = `${p.a}->${p.b}${p.bLoginFail ? ':fail' : ''}${p.bDeleteFail ? ':d500' : ''}${p.bLogoutOffline ? ':offline' : ''}`;
      const draftId = `matrix-${label}`;
      const h = createMatrixHarness({
        draftId,
        smsMode: p.bLoginFail && p.b === 'loginSms' ? 'fail' : p.a === 'loginSms' && p.b === 'authExpired' ? 'fail' : 'u2-ok',
        appleMode: p.bLoginFail && p.b === 'loginApple' ? 'fail' : 'u2-ok',
        logoutMode: p.bLogoutOffline && p.b === 'logout' ? (p.a === 'logout' ? '204-then-offline' : 'offline') : '204',
        deleteMode: p.bDeleteFail && p.a !== 'delete' ? '500' : '200',
        hydrateMode: p.aHydrate401 ? '401' : p.a === 'hydrate' && p.b === 'hydrate' ? '401' : '503',
      });
      const gk = gateKeyFor(p.a)!;
      h.gates[gk].hold = true;

      const pA = runOp(p.a);
      await h.gates[gk].entered.promise;
      const releaseA = h.gates[gk].release.resolve;

      let releaseBDelete: (() => void) | null = null;
      if (p.bDeleteFail) {
        const bEntered = createDeferred();
        const bRelease = createDeferred();
        h.gates.delete.entered = bEntered;
        h.gates.delete.release = bRelease;
        h.gates.delete.hold = true;
        releaseBDelete = bRelease.resolve;
      }

      const pB = runOp(p.b);
      if (p.bDeleteFail) {
        await h.gates.delete.entered.promise;
        // Ensure A's 200/204 returns while B (delete #2) is in flight so B must replay cleanup.
        releaseA();
        await pA;
        releaseBDelete?.();
      } else if (p.b === 'authExpired' && p.a === 'loginSms') {
        releaseA();
      }

      if (p.bRejects) {
        await expect(pB, label).rejects.toThrow();
      } else {
        await pB;
      }

      // Release A if not already released.
      h.gates[gk].release.resolve();
      if (p.aRejectsAuthExpired) {
        await expect(pA, label).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      } else if (p.a === 'loginSms' && p.b === 'authExpired') {
        await expect(pA, label).rejects.toThrow('sms err');
      } else {
        await pA;
      }

      const state = useAuthStore.getState();
      expect(state.isLoading, label).toBe(false);
      expect(state.isHydrated, label).toBe(true);
      expect(clearLocalCachesSpy, label).toHaveBeenCalledTimes(p.expectedClears);
      if (p.expectWinner === 'u2') {
        expect(state.isAuthenticated, label).toBe(true);
        expect(state.user?.id, label).toBe(USER_2.id);
        expect(h.backing.get('forgestride_access_token_v1'), label).toMatch(/^u2/);
      } else {
        expect(state.isAuthenticated, label).toBe(false);
        expect(state.user, label).toBeNull();
        if (p.expectedClears > 0) {
          expect(getDraft(ctx.db, draftId), label).toBeNull();
          expect(Object.fromEntries(h.backing.entries()), label).toEqual({});
        }
      }
    }

    // 3-way: delete #1 (200) -> logout #2 (offline fail) -> delete #3 (500 fail).
    {
      const draftId = 'matrix-3way-del-log-del';
      const h = createMatrixHarness({
        draftId,
        logoutMode: 'offline',
        deleteMode: '200',
      });
      h.gates.delete.hold = true;
      h.gates.logout.hold = true;

      const del1P = useAuthStore.getState().deleteAccount();
      await h.gates.delete.entered.promise;
      const logout2P = useAuthStore.getState().logout();
      await h.gates.logout.entered.promise;

      h.gates.delete.release.resolve();
      await del1P;

      const del3P = useAuthStore.getState().deleteAccount();
      const del3Expect = expect(del3P).rejects.toThrow('delete err');
      h.gates.logout.release.resolve();
      await logout2P;
      await del3Expect;

      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(Object.fromEntries(h.backing.entries())).toEqual({});
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().user).toBeNull();
      expect(useAuthStore.getState().isHydrated).toBe(true);
      expect(useAuthStore.getState().isLoading).toBe(false);
      expect(useAuthStore.getState().authError).toBe('delete err');
    }
  });

  it('C1G4-MED-1 & C1G4-MED-2: retries superseded clearTokens() throws across logout, deleteAccount, handleSupersededServerTermination, and runPendingTerminationCleanup without resurrecting U1', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    const makeSyncedThrowingAdapter = (serialized = true) => {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const clearEntered = createDeferred();
      const clearRelease = createDeferred();
      let throwBatch = true;
      let startedKeys = 0;
      let clearCalls = 0;

      const base = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          backing.set(key, value);
        },
        async deleteItemAsync(key) {
          if (throwBatch) {
            startedKeys += 1;
            if (startedKeys === 1) {
              clearEntered.resolve();
            }
            if (startedKeys === 2) {
              throwBatch = false;
            }
            await clearRelease.promise;
            throw new Error('KC_ERR_1');
          }
          backing.delete(key);
        },
      });

      const adapter = serialized
        ? {
            ...base,
            clearTokens: async () => {
              clearCalls += 1;
              return base.clearTokens();
            },
          }
        : {
            async getTokens() {
              const accessToken = backing.get('forgestride_access_token_v1');
              const refreshToken = backing.get('forgestride_refresh_token_v1');
              return accessToken && refreshToken ? { accessToken, refreshToken } : null;
            },
            async setTokens(
              next: { accessToken: string; refreshToken: string },
              opts?: { shouldCommit?: () => boolean }
            ) {
              if (opts?.shouldCommit && !opts.shouldCommit()) return;
              backing.set('forgestride_access_token_v1', next.accessToken);
              backing.set('forgestride_refresh_token_v1', next.refreshToken);
            },
            async clearTokens() {
              clearCalls += 1;
              if (throwBatch) {
                throwBatch = false;
                clearEntered.resolve();
                await clearRelease.promise;
                throw new Error('KC_ERR_1');
              }
              backing.delete('forgestride_access_token_v1');
              backing.delete('forgestride_refresh_token_v1');
            },
          };

      return {
        backing,
        adapter,
        clearEntered,
        clearRelease,
        getClearCalls: () => clearCalls,
      };
    };

    // 1. C1G4-MED-1: logout() and deleteAccount() own clearTokens() throws before & after superseding failing loginWithSms().
    for (const termKind of ['logout', 'delete'] as const) {
      for (const throwTiming of ['before', 'after'] as const) {
        const label = `c1g4-med1-${termKind}-${throwTiming}`;
        const draftId = `draft-${label}`;
        saveDraft(ctx.db, {
          clientId: draftId,
          sessionType: 'strength',
          title: label,
          payload: { sets: [] },
          updatedAt: '2026-12-31T08:00:00.000Z',
        });
        const st = makeSyncedThrowingAdapter();
        const loginEntered = createDeferred();
        const loginRelease = createDeferred();
        const realApi = createApiClient({
          baseUrl: 'https://api.forgestride.test',
          tokenStorage: st.adapter,
          onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
          fetchImpl: async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/auth/logout')) {
              return new Response(null, { status: 204 });
            }
            if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
              return new Response(
                JSON.stringify({
                  deleted: true,
                  deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                  purgeAfterAt: '2027-01-30T12:00:00.000Z',
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            if (url.endsWith('/v1/auth/sms/verify')) {
              loginEntered.resolve();
              await loginRelease.promise;
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'otp fail', requestId: 'r-otp' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            if (url.endsWith('/v1/users/me')) {
              return new Response(JSON.stringify(USER_1), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            return new Response(null, { status: 404 });
          },
        });
        clearLocalCachesSpy.mockClear();
        useAuthStore.setState({
          user: USER_1,
          isAuthenticated: true,
          isHydrated: true,
          isLoading: false,
          authError: null,
        });
        useAuthStore.getState().setDeps({
          apiClient: realApi,
          tokenStorage: st.adapter,
          clearLocalCaches: clearLocalCachesSpy,
        });

        const termP =
          termKind === 'logout'
            ? useAuthStore.getState().logout()
            : useAuthStore.getState().deleteAccount();
        await st.clearEntered.promise;
        const termExpect = expect(termP).rejects.toThrow('KC_ERR_1');
        const loginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
        await loginEntered.promise;
        const loginExpect = expect(loginP).rejects.toThrow('otp fail');

        if (throwTiming === 'before') {
          st.clearRelease.resolve();
          await termExpect;
          loginRelease.resolve();
          await loginExpect;
        } else {
          loginRelease.resolve();
          await loginExpect;
          st.clearRelease.resolve();
          await termExpect;
        }

        expect(st.getClearCalls(), label).toBe(2);
        expect(clearLocalCachesSpy, label).toHaveBeenCalledTimes(1);
        expect(getDraft(ctx.db, draftId), label).toBeNull();
        expect(Object.fromEntries(st.backing.entries()), label).toEqual({});
        expect(useAuthStore.getState().isAuthenticated, label).toBe(false);
        expect(useAuthStore.getState().user, label).toBeNull();
        expect(useAuthStore.getState().authError, label).toBe('otp fail');

        // Cold restart hydrateSession() must not resurrect revoked/deleted U1.
        await useAuthStore.getState().hydrateSession();
        expect(useAuthStore.getState().isAuthenticated, `${label}-hydrate`).toBe(false);
        expect(useAuthStore.getState().user, `${label}-hydrate`).toBeNull();
      }
    }

    // 2. C1G4-MED-1 (FINAL-1_SYNCED_LOGOUT_THROW_VS_DELETE500): logout() clearTokens() throws while deleteAccount(500) is queued.
    {
      const draftId = 'draft-c1g4-med1-logout-vs-del500';
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const st = makeSyncedThrowingAdapter();
      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: st.adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            return new Response(
              JSON.stringify({ error: { code: 'DELETE_FAILED', message: '删除失败500', requestId: 'r-d500' } }),
              { status: 500, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: st.adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const logP = useAuthStore.getState().logout();
      await st.clearEntered.promise;
      const logExpect = expect(logP).rejects.toThrow('KC_ERR_1');
      const delP = useAuthStore.getState().deleteAccount();
      const delExpect = expect(delP).rejects.toThrow('删除失败500');
      st.clearRelease.resolve();
      await logExpect;
      await delExpect;

      expect(st.getClearCalls()).toBe(2);
      expect(clearLocalCachesSpy).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId)).toBeNull();
      expect(Object.fromEntries(st.backing.entries())).toEqual({});
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      expect(useAuthStore.getState().authError).toBe('删除失败500');
    }

    // 3. C1G4-MED-2 (EXACT-SUP_after_login_fail & CLEAN-2b_RUNPENDING_SER_THROW_AFTER_LOGIN3_FAIL) + paused hydrateSession recovery.
    for (const scenario of ['handle-superseded', 'run-pending', 'run-pending-hydrate'] as const) {
      const draftId = `draft-c1g4-med2-${scenario}`;
      saveDraft(ctx.db, {
        clientId: draftId,
        sessionType: 'strength',
        title: draftId,
        payload: { sets: [] },
        updatedAt: '2026-12-31T08:00:00.000Z',
      });
      const st = makeSyncedThrowingAdapter(scenario !== 'run-pending-hydrate');
      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const l2Entered = createDeferred();
      const l2Release = createDeferred();
      const getMeEntered = createDeferred();
      const getMeRelease = createDeferred();
      let verifyCount = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: st.adapter,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            verifyCount += 1;
            if (scenario === 'handle-superseded' && verifyCount === 1) {
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'first fail', requestId: 'r-f1' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            if (scenario !== 'handle-superseded' && verifyCount === 1) {
              l2Entered.resolve();
              await l2Release.promise;
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'l2 fail', requestId: 'r-l2' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'final login fail', requestId: 'r-lf' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/users/me')) {
            if (scenario === 'run-pending-hydrate') {
              getMeEntered.resolve();
              await getMeRelease.promise;
            }
            return new Response(JSON.stringify(USER_1), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: st.adapter,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      let pausedLoginP: Promise<UserProfile> | null = null;

      if (scenario === 'handle-superseded') {
        await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow('first fail');
        delRelease.resolve();
        await st.clearEntered.promise;
      } else {
        pausedLoginP = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
        await l2Entered.promise;
        delRelease.resolve();
        await delP;
        l2Release.resolve();
        await st.clearEntered.promise;
      }

      // Failing login bypasses opChain and completes cache-only cleanup BEFORE clearTokens() throws.
      await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow(
        'final login fail'
      );

      let hydP: Promise<void> | null = null;
      if (scenario === 'run-pending-hydrate') {
        hydP = useAuthStore.getState().hydrateSession();
        await getMeEntered.promise;
      }

      const delExpect = scenario === 'handle-superseded' ? expect(delP).rejects.toThrow('KC_ERR_1') : null;
      const pausedExpect = pausedLoginP ? expect(pausedLoginP).rejects.toThrow('l2 fail') : null;
      st.clearRelease.resolve();
      if (delExpect) await delExpect;
      if (pausedExpect) await pausedExpect;

      if (hydP) {
        expect(Object.fromEntries(st.backing.entries()), `${scenario}-before-getMe`).toEqual({});
        expect(useAuthStore.getState().isAuthenticated, `${scenario}-before-getMe`).toBe(false);
        getMeRelease.resolve();
        await hydP;
      }

      expect(st.getClearCalls(), scenario).toBe(2);
      expect(clearLocalCachesSpy, scenario).toHaveBeenCalledTimes(1);
      expect(getDraft(ctx.db, draftId), scenario).toBeNull();
      expect(Object.fromEntries(st.backing.entries()), scenario).toEqual({});
      expect(useAuthStore.getState().isAuthenticated, scenario).toBe(false);
      expect(useAuthStore.getState().user, scenario).toBeNull();
      expect(useAuthStore.getState().isHydrated, scenario).toBe(true);
      expect(useAuthStore.getState().isLoading, scenario).toBe(false);

      await useAuthStore.getState().hydrateSession();
      expect(useAuthStore.getState().isAuthenticated, `${scenario}-rehydrate`).toBe(false);
      expect(useAuthStore.getState().user, `${scenario}-rehydrate`).toBeNull();
    }
  });

  it('M10_loginSeq & M10_termSeq: late handleSupersededServerTermination clearTokens() throw after completed login or logout causes zero spurious retries', async () => {
    const createDeferred = <T = void>() => {
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((res) => {
        resolve = res;
      });
      return { promise, resolve };
    };

    for (const guardKind of ['completed-login', 'completed-logout'] as const) {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-acc'],
        ['forgestride_refresh_token_v1', 'u1-ref'],
      ]);
      const clearEntered = createDeferred();
      const clearRelease = createDeferred();
      let throwNextClear = true;
      let clearCalls = 0;

      const nonSerialized = {
        async getTokens() {
          const accessToken = backing.get('forgestride_access_token_v1');
          const refreshToken = backing.get('forgestride_refresh_token_v1');
          return accessToken && refreshToken ? { accessToken, refreshToken } : null;
        },
        async setTokens(
          next: { accessToken: string; refreshToken: string },
          opts?: { shouldCommit?: () => boolean }
        ) {
          if (opts?.shouldCommit && !opts.shouldCommit()) return;
          backing.set('forgestride_access_token_v1', next.accessToken);
          backing.set('forgestride_refresh_token_v1', next.refreshToken);
        },
        async clearTokens() {
          clearCalls += 1;
          if (throwNextClear) {
            throwNextClear = false;
            clearEntered.resolve();
            await clearRelease.promise;
            throw new Error('KEYCHAIN_BUSY');
          }
          backing.delete('forgestride_access_token_v1');
          backing.delete('forgestride_refresh_token_v1');
        },
      };

      const delEntered = createDeferred();
      const delRelease = createDeferred();
      const login5Entered = createDeferred();
      const login5Release = createDeferred();
      let verifyCount = 0;

      const realApi = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: nonSerialized,
        onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/users/me') && init?.method === 'DELETE') {
            delEntered.resolve();
            await delRelease.promise;
            return new Response(
              JSON.stringify({
                deleted: true,
                deletionScheduledAt: '2026-12-31T12:00:00.000Z',
                purgeAfterAt: '2027-01-30T12:00:00.000Z',
              }),
              { status: 200, headers: { 'content-type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/auth/logout')) {
            return new Response(null, { status: 204 });
          }
          if (url.endsWith('/v1/auth/sms/verify')) {
            verifyCount += 1;
            if (verifyCount === 1) {
              return new Response(
                JSON.stringify({ error: { code: 'INVALID_OTP', message: 'l2 fail', requestId: 'r-m10-2' } }),
                { status: 401, headers: { 'content-type': 'application/json' } }
              );
            }
            if (guardKind === 'completed-login' && verifyCount === 2) {
              return new Response(
                JSON.stringify({
                  accessToken: 'u2-safe-acc',
                  refreshToken: 'u2-safe-ref',
                  expiresInSec: 900,
                  user: USER_2,
                  isNewUser: false,
                }),
                { status: 200, headers: { 'content-type': 'application/json' } }
              );
            }
            login5Entered.resolve();
            await login5Release.promise;
            return new Response(
              JSON.stringify({ error: { code: 'INVALID_OTP', message: 'l5 fail', requestId: 'r-m10-5' } }),
              { status: 401, headers: { 'content-type': 'application/json' } }
            );
          }
          return new Response(null, { status: 404 });
        },
      });
      clearLocalCachesSpy.mockClear();
      useAuthStore.setState({
        user: USER_1,
        isAuthenticated: true,
        isHydrated: true,
        isLoading: false,
        authError: null,
      });
      useAuthStore.getState().setDeps({
        apiClient: realApi,
        tokenStorage: nonSerialized,
        clearLocalCaches: clearLocalCachesSpy,
      });

      const delP = useAuthStore.getState().deleteAccount();
      await delEntered.promise;
      await expect(useAuthStore.getState().loginWithSms('+8613900000002', '000000')).rejects.toThrow('l2 fail');
      delRelease.resolve();
      // deleteAccount() enters handleSupersededServerTermination() and pauses in clearTokens().
      await clearEntered.promise;

      if (guardKind === 'completed-login') {
        await useAuthStore.getState().loginWithSms('+8613900000002', '123456');
      } else {
        await useAuthStore.getState().logout();
      }
      const clearsBeforeLateThrow = clearCalls;
      const login5P = useAuthStore.getState().loginWithSms('+8613900000002', '000000');
      await login5Entered.promise;
      useAuthStore.getState().handleAuthExpired();
      const delExpect = expect(delP).rejects.toThrow('KEYCHAIN_BUSY');
      clearRelease.resolve();
      await delExpect;
      login5Release.resolve();
      await expect(login5P).rejects.toThrow('l5 fail');

      expect(clearCalls, guardKind).toBe(clearsBeforeLateThrow);
      if (guardKind === 'completed-login') {
        expect(Object.fromEntries(backing.entries()), guardKind).toEqual({
          forgestride_access_token_v1: 'u2-safe-acc',
          forgestride_refresh_token_v1: 'u2-safe-ref',
        });
      } else {
        expect(Object.fromEntries(backing.entries()), guardKind).toEqual({});
      }
    }
  });
});
