import { describe, expect, it, vi } from 'vitest';
import type { UserProfile } from '@forgestride/shared-types';
import { ApiClientError, createApiClient, type FetchLike } from '@/services/api-client';
import {
  createInMemoryTokenStorage,
  createSecureStoreAdapter,
  type TokenStorageAdapter,
} from '@/services/secure-storage';
import { useAuthStore } from '@/store/authStore';

const SAMPLE_USER: UserProfile = {
  id: '00000000-0000-4000-8000-000000000001',
  phoneMasked: '+86 138****1234',
  appleLinked: false,
  nickname: '测试用户',
  avatarUrl: null,
  sex: 'male',
  birthYear: 1994,
  heightCm: 175,
  currentWeightKg: 75,
  hrRest: 58,
  hrMax: 192,
  thresholdPaceSecPerKm: 285,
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

function makeAuthResponse(accessToken: string, refreshToken: string) {
  return {
    accessToken,
    refreshToken,
    expiresInSec: 900,
    user: SAMPLE_USER,
    isNewUser: false,
  };
}

describe('api-client', () => {
  it('strips trailing slashes from baseUrl cleanly', () => {
    const client = createApiClient({
      baseUrl: 'https://api.forgestride.test///',
      tokenStorage: createInMemoryTokenStorage(),
      fetchImpl: vi.fn<FetchLike>(),
    });
    expect(client.getBaseUrl()).toBe('https://api.forgestride.test');
    client.setBaseUrl('https://other.test/api// ');
    expect(client.getBaseUrl()).toBe('https://other.test/api');
  });

  it('shares a single-flight mutex across concurrent 401 responses AND explicit refreshTokens()', async () => {
    const tokenStorage = createInMemoryTokenStorage({
      accessToken: 'expired-access-1',
      refreshToken: 'refresh-1',
    });
    const onAuthExpired = vi.fn();
    let refreshCalls = 0;
    const seenAuthHeaders: string[] = [];

    const fetchImpl = vi.fn<FetchLike>(async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (url.endsWith('/v1/auth/refresh')) {
        refreshCalls += 1;
        await new Promise((r) => setTimeout(r, 30));
        return new Response(JSON.stringify(makeAuthResponse('fresh-access-2', 'refresh-2')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      const auth = headers.get('authorization') ?? '';
      seenAuthHeaders.push(auth);
      expect(headers.get('x-request-id')).toBeTruthy();
      if (auth === 'Bearer expired-access-1') {
        return new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'token expired', requestId: 'req-1' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify(SAMPLE_USER), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const client = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      fetchImpl,
      onAuthExpired,
    });

    const [u1, u2, u3, refreshed] = await Promise.all([
      client.getMe(),
      client.getMe(),
      client.getMe(),
      client.refreshTokens(),
    ]);

    expect([u1.id, u2.id, u3.id]).toEqual([SAMPLE_USER.id, SAMPLE_USER.id, SAMPLE_USER.id]);
    expect(refreshed.accessToken).toBe('fresh-access-2');
    expect(refreshCalls).toBe(1);
    expect(onAuthExpired).not.toHaveBeenCalled();
    expect(await tokenStorage.getTokens()).toEqual({
      accessToken: 'fresh-access-2',
      refreshToken: 'refresh-2',
    });
    expect(seenAuthHeaders.filter((h) => h === 'Bearer fresh-access-2')).toHaveLength(3);
  });

  it('clears tokens and calls onAuthExpired ONLY on HTTP 401 or 403 from refresh', async () => {
    for (const status of [401, 403] as const) {
      const tokenStorage = createInMemoryTokenStorage({
        accessToken: 'expired-access',
        refreshToken: 'revoked-refresh',
      });
      const onAuthExpired = vi.fn();

      const fetchImpl = vi.fn<FetchLike>(async (input) => {
        if (String(input).endsWith('/v1/auth/refresh')) {
          return new Response(
            JSON.stringify({
              error: { code: 'REFRESH_TOKEN_REUSED', message: 'reused', requestId: 'r2' },
            }),
            { status, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r1' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      });

      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        fetchImpl,
        onAuthExpired,
      });

      await expect(client.getMe()).rejects.toThrow(ApiClientError);
      expect(onAuthExpired).toHaveBeenCalledTimes(1);
      expect(await tokenStorage.getTokens()).toBeNull();
    }
  });

  it('preserves tokens and throws on transient refresh errors (429, 500, network, timeout, malformed 200 JSON, empty 200, Keychain I/O)', async () => {
    const cases: Array<{ name: string; refreshImpl: () => Promise<Response> }> = [
      {
        name: '429',
        refreshImpl: async () => new Response('too many', { status: 429 }),
      },
      {
        name: '500',
        refreshImpl: async () => new Response('boom', { status: 500 }),
      },
      {
        name: 'network',
        refreshImpl: async () => {
          throw new TypeError('Failed to fetch');
        },
      },
      {
        name: 'timeout',
        refreshImpl: async () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        },
      },
      {
        name: 'malformed_200_json',
        refreshImpl: async () => new Response('{not json', { status: 200 }),
      },
      {
        name: 'empty_200_body',
        refreshImpl: async () => new Response('', { status: 200 }),
      },
    ];

    for (const testCase of cases) {
      const tokenStorage = createInMemoryTokenStorage({
        accessToken: 'expired-access',
        refreshToken: 'valid-refresh',
      });
      const onAuthExpired = vi.fn();

      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage,
        onAuthExpired,
        fetchImpl: async (input) => {
          if (String(input).endsWith('/v1/auth/refresh')) {
            return testCase.refreshImpl();
          }
          return new Response(
            JSON.stringify({
              error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r1' },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        },
      });

      await expect(client.getMe(), testCase.name).rejects.toThrow(ApiClientError);
      expect(onAuthExpired, testCase.name).not.toHaveBeenCalled();
      expect(await tokenStorage.getTokens(), testCase.name).toEqual({
        accessToken: 'expired-access',
        refreshToken: 'valid-refresh',
      });
    }

    // Keychain I/O error during refresh must also NOT clear tokens or expire user.
    let getCount = 0;
    const clearSpy = vi.fn(async () => {});
    const flakyStorage: TokenStorageAdapter = {
      async getTokens() {
        getCount += 1;
        if (getCount === 2) throw new Error('errSecInteractionNotAllowed');
        return { accessToken: 'expired-access', refreshToken: 'valid-refresh' };
      },
      async setTokens() {},
      clearTokens: clearSpy,
    };
    const onAuthExpired = vi.fn();
    const flakyClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage: flakyStorage,
      onAuthExpired,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r1' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        ),
    });
    await expect(flakyClient.getMe()).rejects.toThrow('errSecInteractionNotAllowed');
    expect(clearSpy).not.toHaveBeenCalled();
    expect(onAuthExpired).not.toHaveBeenCalled();
  });

  it('prevents logout session resurrection and cross-user Bearer substitution via authEpoch', async () => {
    const tokenStorage = createInMemoryTokenStorage({
      accessToken: 'u1-old',
      refreshToken: 'u1-refresh',
    });
    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const onTokensUpdated = vi.fn();

    const client = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      onTokensUpdated,
      fetchImpl: async (input) => {
        if (String(input).endsWith('/v1/auth/refresh')) {
          await refreshGate;
          return new Response(JSON.stringify(makeAuthResponse('u1-new', 'u1-r2')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (String(input).endsWith('/v1/auth/logout')) {
          return new Response(null, { status: 204 });
        }
        return new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r1' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    const getMePromise = client.getMe();
    await new Promise((r) => setTimeout(r, 10));
    await client.logout();
    await tokenStorage.clearTokens();
    releaseRefresh();

    await expect(getMePromise).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(await tokenStorage.getTokens()).toBeNull();
    expect(onTokensUpdated).not.toHaveBeenCalled();

    // Cross-user switch mid-flight must NOT retry User 1's 401 with User 2's Bearer token.
    const switchStorage = createInMemoryTokenStorage({
      accessToken: 'u1-old',
      refreshToken: 'u1-ref',
    });
    const seenHeaders: string[] = [];
    let releaseU1!: () => void;
    const u1Gate = new Promise<void>((resolve) => {
      releaseU1 = resolve;
    });

    const switchClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage: switchStorage,
      fetchImpl: async (input, init) => {
        const headers = new Headers(init?.headers);
        seenHeaders.push(headers.get('authorization') ?? '');
        if (String(input).endsWith('/v1/auth/sms/verify')) {
          return new Response(JSON.stringify(makeAuthResponse('u2-tok', 'u2-ref')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        await u1Gate;
        return new Response(
          JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'old', requestId: 'r1' } }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    const u1Req = switchClient.getMe();
    await new Promise((r) => setTimeout(r, 10));
    await switchClient.verifySmsOtp({ phone: '+8613900000002', code: '123456' });
    releaseU1();

    await expect(u1Req).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(seenHeaders.filter((h) => h === 'Bearer u2-tok')).toHaveLength(0);
  });

  it('never triggers refresh on /v1/auth/* endpoints, enforces timeout through res.text(), and reports real status on empty 200', async () => {
    const tokenStorage = createInMemoryTokenStorage({
      accessToken: 'tok-1',
      refreshToken: 'ref-1',
    });
    let refreshCalls = 0;

    const authClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      fetchImpl: async (input) => {
        if (String(input).endsWith('/v1/auth/refresh')) {
          refreshCalls += 1;
        }
        return new Response(
          JSON.stringify({
            error: { code: 'APPLE_TOKEN_INVALID', message: 'bad', requestId: 'a1' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    await expect(
      authClient.signInWithApple({ identityToken: 'bad' }, { bindToCurrentUser: true })
    ).rejects.toMatchObject({ code: 'APPLE_TOKEN_INVALID' });
    expect(refreshCalls).toBe(0);

    // Body read stall triggers timeout (REQUEST_TIMEOUT).
    const slowBodyClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      timeoutMs: 25,
      fetchImpl: async (_input, init) => {
        const fakeRes = {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: () =>
            new Promise<string>((resolve, reject) => {
              const t = setTimeout(() => resolve(JSON.stringify(SAMPLE_USER)), 120);
              init?.signal?.addEventListener('abort', () => {
                clearTimeout(t);
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              });
            }),
        } as unknown as Response;
        return fakeRes;
      },
    });
    await expect(slowBodyClient.getMe()).rejects.toMatchObject({
      code: 'REQUEST_TIMEOUT',
      isTimeout: true,
    });

    // Empty 200 on JSON endpoint reports status 200 INVALID_RESPONSE (not 500).
    const emptyClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      fetchImpl: async () => new Response('', { status: 200 }),
    });
    await expect(emptyClient.getMe()).rejects.toMatchObject({
      status: 200,
      code: 'INVALID_RESPONSE',
    });
  });

  it('handles ETag/If-None-Match 304 and empty 204 responses without calling res.json()', async () => {
    const tokenStorage = createInMemoryTokenStorage({
      accessToken: 'valid-token',
      refreshToken: 'valid-refresh',
    });

    const requests: Array<{ url: string; method: string; headers: Headers; body: string | undefined }> = [];
    const fetchImpl = vi.fn<FetchLike>(async (input, init) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(input),
        method: init?.method ?? 'GET',
        headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });

      if (String(input).includes('/v1/exercises')) {
        expect(headers.get('if-none-match')).toBe('W/"abc123"');
        return new Response(null, { status: 304, headers: { etag: 'W/"abc123"' } });
      }
      if (String(input).endsWith('/v1/auth/logout')) {
        return new Response(null, { status: 204 });
      }
      if (String(input).includes('/healthkit-exported')) {
        return new Response(
          JSON.stringify({ id: 's1', healthkitExportedAt: '2026-12-31T09:00:00.000Z' }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(null, { status: 204 });
    });

    const client = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage,
      fetchImpl,
    });

    const exercises = await client.getExercises({}, 'W/"abc123"');
    expect(exercises).toEqual({ notModified: true, etag: 'W/"abc123"' });

    await expect(client.deleteTemplate('tpl-1')).resolves.toBeUndefined();
    await expect(client.logout()).resolves.toBeUndefined();
    await client.markSessionHealthKitExported('s1');

    const logoutReq = requests.find((r) => r.url.endsWith('/v1/auth/logout'));
    expect(logoutReq?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(logoutReq?.body ?? '{}')).toEqual({ refreshToken: 'valid-refresh' });

    const hkReq = requests.find((r) => r.url.includes('/healthkit-exported'));
    expect(hkReq?.headers.get('content-type')).toBe('application/json');
    expect(hkReq?.body).toBe('{}');
  });

  it('guards 401/403 refresh clearTokens race & throw, bindToCurrentUser authEpoch, and bogus explicit refreshTokens', async () => {
    // 1. NEW-MED-1: User 2 logs in while User 1's clearTokens() is suspended -> onAuthExpired MUST NOT fire.
    let currentTokens: { accessToken: string; refreshToken: string } | null = {
      accessToken: 'u1-old',
      refreshToken: 'u1-ref',
    };
    let releaseClear!: () => void;
    let markClearEntered!: () => void;
    const clearGate = new Promise<void>((r) => {
      releaseClear = r;
    });
    const clearEntered = new Promise<void>((r) => {
      markClearEntered = r;
    });
    const onAuthExpired1 = vi.fn();

    const raceClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      onAuthExpired: onAuthExpired1,
      tokenStorage: {
        async getTokens() {
          return currentTokens ? { ...currentTokens } : null;
        },
        async setTokens(next, options) {
          if (options?.shouldCommit?.() === false) return;
          currentTokens = { ...next };
        },
        async setTokensIfMatch(expectedRefreshToken, next, options) {
          if (options?.shouldCommit?.() === false) return false;
          if (currentTokens?.refreshToken !== expectedRefreshToken) return false;
          currentTokens = { ...next };
          return true;
        },
        async clearTokens() {
          markClearEntered();
          await clearGate;
          currentTokens = null;
        },
        async clearTokensIfMatch(expectedRefreshToken, options) {
          markClearEntered();
          await clearGate;
          if (options?.shouldCommit?.() === false) return false;
          if (currentTokens?.refreshToken !== expectedRefreshToken) return false;
          currentTokens = null;
          return true;
        },
      },
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/refresh')) {
          return new Response(
            JSON.stringify({
              error: { code: 'REFRESH_TOKEN_REUSED', message: 'revoked', requestId: 'r-rev' },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        }
        if (url.endsWith('/v1/auth/sms/verify')) {
          return new Response(JSON.stringify(makeAuthResponse('u2-tok', 'u2-ref')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r-1' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    const p1 = raceClient.getMe();
    await clearEntered;
    await raceClient.verifySmsOtp({ phone: '+8613900000002', code: '123456' });
    releaseClear();
    await expect(p1).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(onAuthExpired1).not.toHaveBeenCalled();
    expect(currentTokens).toEqual({ accessToken: 'u2-tok', refreshToken: 'u2-ref' });

    // 2. If clearTokens() throws on 401 refresh rejection, authEpoch MUST still bump AND onAuthExpired MUST still fire.
    const onAuthExpiredThrow = vi.fn();
    let refreshCountThrow = 0;
    const throwClearClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      onAuthExpired: onAuthExpiredThrow,
      tokenStorage: {
        async getTokens() {
          return { accessToken: 'u1-old', refreshToken: 'u1-ref' };
        },
        async setTokens() {},
        async clearTokens() {
          throw new Error('keychain clear failed');
        },
      },
      fetchImpl: async (input) => {
        if (String(input).endsWith('/v1/auth/refresh')) {
          refreshCountThrow += 1;
          return new Response(
            JSON.stringify({
              error: { code: 'REFRESH_TOKEN_REUSED', message: 'revoked', requestId: 'r-t' },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r-0' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        );
      },
    });
    await expect(throwClearClient.getMe()).rejects.toThrow('keychain clear failed');
    expect(onAuthExpiredThrow).toHaveBeenCalledTimes(1);
    expect(refreshCountThrow).toBe(1);

    // 3. NEW-MED-2: signInWithApple(..., { bindToCurrentUser: true }) must not persist tokens after logout.
    const bindStorage = createInMemoryTokenStorage({
      accessToken: 'u1-tok',
      refreshToken: 'u1-ref',
    });
    const onTokensUpdatedBind = vi.fn();
    let releaseApple!: () => void;
    const appleGate = new Promise<void>((r) => {
      releaseApple = r;
    });
    const bindClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage: bindStorage,
      onTokensUpdated: onTokensUpdatedBind,
      fetchImpl: async (input) => {
        if (String(input).endsWith('/v1/auth/apple')) {
          await appleGate;
          return new Response(JSON.stringify(makeAuthResponse('u1-rebound', 'u1-ref-rebound')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(null, { status: 204 });
      },
    });
    const bindPromise = bindClient.signInWithApple(
      { identityToken: 'id-tok' },
      { bindToCurrentUser: true }
    );
    await new Promise((r) => setTimeout(r, 10));
    await bindClient.logout();
    await bindStorage.clearTokens();
    releaseApple();
    await expect(bindPromise).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(await bindStorage.getTokens()).toBeNull();
    expect(onTokensUpdatedBind).not.toHaveBeenCalled();

    // 4. NEW-LOW-5: bogus explicit refreshTokens() 401 MUST NOT wipe unrelated stored session tokens.
    const validStorage = createInMemoryTokenStorage({
      accessToken: 'real-acc',
      refreshToken: 'real-ref',
    });
    const onExpiredExplicit = vi.fn();
    const explicitClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage: validStorage,
      onAuthExpired: onExpiredExplicit,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: { code: 'REFRESH_TOKEN_INVALID', message: 'bogus', requestId: 'r-b' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        ),
    });
    const [e1, e2] = await Promise.allSettled([
      explicitClient.refreshTokens('bogus-explicit-1'),
      explicitClient.refreshTokens('bogus-explicit-2'),
    ]);
    expect(e1.status).toBe('rejected');
    expect(e2.status).toBe('rejected');
    expect(onExpiredExplicit).not.toHaveBeenCalled();
    expect(await validStorage.getTokens()).toEqual({
      accessToken: 'real-acc',
      refreshToken: 'real-ref',
    });
  });

  it('serializes real createSecureStoreAdapter ops across delayed deletes, rollback failures, and rejecting ops', async () => {
    // 1. Asymmetric delayed deleteItemAsync vs concurrent setTokens(User 2) -> User 2 survives intact.
    const backing = new Map<string, string>([
      ['forgestride_access_token_v1', 'u1-acc'],
      ['forgestride_refresh_token_v1', 'u1-ref'],
    ]);
    let releaseRefreshDelete!: () => void;
    let markRefreshDeleteEntered!: () => void;
    const refreshDeleteGate = new Promise<void>((r) => {
      releaseRefreshDelete = r;
    });
    const refreshDeleteEntered = new Promise<void>((r) => {
      markRefreshDeleteEntered = r;
    });
    let delayRefreshDelete = true;
    let refreshDeletePending = false;

    let setItemCalledWhileDeleting = false;
    const adapter = createSecureStoreAdapter({
      async getItemAsync(key) {
        return backing.get(key) ?? null;
      },
      async setItemAsync(key, value) {
        if (refreshDeletePending) {
          setItemCalledWhileDeleting = true;
        }
        backing.set(key, value);
      },
      async deleteItemAsync(key) {
        if (delayRefreshDelete && key === 'forgestride_refresh_token_v1') {
          delayRefreshDelete = false;
          refreshDeletePending = true;
          markRefreshDeleteEntered();
          await refreshDeleteGate;
          refreshDeletePending = false;
        }
        backing.delete(key);
      },
    });

    const clearP = adapter.clearTokensIfMatch?.('u1-ref');
    await refreshDeleteEntered;
    const setU2P = adapter.setTokens({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    await new Promise((r) => setTimeout(r, 10));
    expect(setItemCalledWhileDeleting).toBe(false);
    releaseRefreshDelete();

    expect(await clearP).toBe(true);
    await setU2P;
    expect(await adapter.getTokens()).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    expect(await adapter.clearTokensIfMatch?.('u1-ref')).toBe(false);
    expect(await adapter.getTokens()).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });

    // 2. Rollback failure under concurrent User 2 write never persists split pair { u1-old-acc, u2-ref }.
    const rollbackBacking = new Map<string, string>([
      ['forgestride_access_token_v1', 'u1-old-acc'],
      ['forgestride_refresh_token_v1', 'u1-old-ref'],
    ]);
    let failFirstRefreshWrite = true;
    const rollbackAdapter = createSecureStoreAdapter({
      async getItemAsync(key) {
        return rollbackBacking.get(key) ?? null;
      },
      async setItemAsync(key, value) {
        if (failFirstRefreshWrite && key === 'forgestride_refresh_token_v1') {
          failFirstRefreshWrite = false;
          throw new Error('keychain write failed');
        }
        rollbackBacking.set(key, value);
      },
      async deleteItemAsync(key) {
        rollbackBacking.delete(key);
      },
    });

    const failedWrite = rollbackAdapter.setTokens({
      accessToken: 'u1-new-acc',
      refreshToken: 'u1-new-ref',
    });
    const u2Write = rollbackAdapter.setTokens({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    await expect(failedWrite).rejects.toThrow('keychain write failed');
    await u2Write;
    expect(await rollbackAdapter.getTokens()).toEqual({
      accessToken: 'u2-acc',
      refreshToken: 'u2-ref',
    });

    // 3. ShouldCommit returning false skips writing completely without touching Keychain.
    let writeCount = 0;
    const guardedAdapter = createSecureStoreAdapter({
      async getItemAsync() {
        return 'u2-ref';
      },
      async setItemAsync() {
        writeCount += 1;
      },
      async deleteItemAsync() {},
    });
    await guardedAdapter.setTokens(
      { accessToken: 'stale-acc', refreshToken: 'stale-ref' },
      { shouldCommit: () => false }
    );
    expect(
      await guardedAdapter.setTokensIfMatch?.(
        'u2-ref',
        { accessToken: 'stale-acc', refreshToken: 'stale-ref' },
        { shouldCommit: () => false }
      )
    ).toBe(false);
    expect(writeCount).toBe(0);
  });

  it('prevents suspended setTokens/setTokensIfMatch from resurrecting tokens after logout or overwriting User 2, and propagates Keychain errors on explicit 401 refresh check', async () => {
    // 1. Suspended verifySmsOtp setTokens across logout -> no resurrection & throws AUTH_EXPIRED.
    for (const mode of ['sms', 'apple_login'] as const) {
      let backing: { accessToken: string; refreshToken: string } | null = null;
      let releaseSet!: () => void;
      let markSetEntered!: () => void;
      const setGate = new Promise<void>((r) => {
        releaseSet = r;
      });
      const setEntered = new Promise<void>((r) => {
        markSetEntered = r;
      });
      const onTokensUpdated = vi.fn();

      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        onTokensUpdated,
        tokenStorage: {
          async getTokens() {
            return backing ? { ...backing } : null;
          },
          async setTokens(next, options) {
            markSetEntered();
            await setGate;
            if (options?.shouldCommit?.() === false) return;
            backing = { ...next };
          },
          async clearTokens() {
            backing = null;
          },
        },
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) return new Response(null, { status: 204 });
          return new Response(JSON.stringify(makeAuthResponse('u-stale-acc', 'u-stale-ref')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      const loginP =
        mode === 'sms'
          ? client.verifySmsOtp({ phone: '+8613900000002', code: '123456' })
          : client.signInWithApple({ identityToken: 'id-tok' });
      await setEntered;
      await client.logout();
      releaseSet();
      await expect(loginP).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      expect(backing).toBeNull();
      expect(onTokensUpdated).not.toHaveBeenCalled();
    }

    // 2. Suspended bindToCurrentUser setTokensIfMatch across User 2 verifySmsOtp -> User 2 survives!
    let bindBacking: { accessToken: string; refreshToken: string } | null = {
      accessToken: 'u1-acc',
      refreshToken: 'u1-ref',
    };
    let releaseBindSet!: () => void;
    let markBindSetEntered!: () => void;
    const bindSetGate = new Promise<void>((r) => {
      releaseBindSet = r;
    });
    const bindSetEntered = new Promise<void>((r) => {
      markBindSetEntered = r;
    });
    const bindUpdated: Array<{ accessToken: string; refreshToken: string }> = [];

    const bindRaceClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      onTokensUpdated: (t) => bindUpdated.push(t),
      tokenStorage: {
        async getTokens() {
          return bindBacking ? { ...bindBacking } : null;
        },
        async setTokens(next, options) {
          if (options?.shouldCommit?.() === false) return;
          bindBacking = { ...next };
        },
        async setTokensIfMatch(expectedRefreshToken, next, options) {
          markBindSetEntered();
          await bindSetGate;
          if (options?.shouldCommit?.() === false) return false;
          if (bindBacking?.refreshToken !== expectedRefreshToken) return false;
          bindBacking = { ...next };
          return true;
        },
        async clearTokens() {
          bindBacking = null;
        },
      },
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/v1/auth/apple')) {
          return new Response(JSON.stringify(makeAuthResponse('u1-rebound', 'u1-rebound-ref')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify(makeAuthResponse('u2-acc', 'u2-ref')), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const bindRaceP = bindRaceClient.signInWithApple(
      { identityToken: 'id-u1' },
      { bindToCurrentUser: true }
    );
    await bindSetEntered;
    await bindRaceClient.verifySmsOtp({ phone: '+8613900000002', code: '123456' });
    releaseBindSet();
    await expect(bindRaceP).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    expect(bindBacking).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    expect(bindUpdated).toEqual([{ accessToken: 'u2-acc', refreshToken: 'u2-ref' }]);

    // 3. Keychain getTokens() failure during explicit refresh 401 check propagates without wiping tokens.
    const onExpiredKeychainErr = vi.fn();
    let clearCalled = false;
    const keychainErrClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      onAuthExpired: onExpiredKeychainErr,
      tokenStorage: {
        async getTokens() {
          throw new Error('errSecInteractionNotAllowed');
        },
        async setTokens() {},
        async clearTokens() {
          clearCalled = true;
        },
      },
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: { code: 'REFRESH_TOKEN_INVALID', message: 'revoked', requestId: 'r-kc' },
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        ),
    });

    await expect(keychainErrClient.refreshTokens('u1-ref')).rejects.toThrow(
      'errSecInteractionNotAllowed'
    );
    expect(clearCalled).toBe(false);
    expect(onExpiredKeychainErr).not.toHaveBeenCalled();
  });

  it('HTTP-STALE-LOGIN-OVERWRITE & STALE-REFRESH-INFLIGHT-LEAK & mid-write shouldCommit rollback', async () => {
    // 1. HTTP-in-flight verifySmsOtp and non-bind signInWithApple across logout() -> AUTH_EXPIRED, Keychain stays null.
    for (const mode of ['sms', 'apple_login'] as const) {
      const storage = createInMemoryTokenStorage(null);
      let releaseHttp!: () => void;
      let markHttpEntered!: () => void;
      const httpGate = new Promise<void>((r) => {
        releaseHttp = r;
      });
      const httpEntered = new Promise<void>((r) => {
        markHttpEntered = r;
      });
      const onTokensUpdated = vi.fn();
      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: storage,
        onTokensUpdated,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/logout')) return new Response(null, { status: 204 });
          markHttpEntered();
          await httpGate;
          return new Response(JSON.stringify(makeAuthResponse('u1-late', 'u1-late-r')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });
      const p =
        mode === 'sms'
          ? client.verifySmsOtp({ phone: '+8613800000001', code: '123456' })
          : client.signInWithApple({ identityToken: 'id-u1' });
      await httpEntered;
      await client.logout();
      releaseHttp();
      await expect(p).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      expect(await storage.getTokens()).toBeNull();
      expect(onTokensUpdated).not.toHaveBeenCalled();
    }

    // 2. Slower U1 verifySmsOtp vs faster U2 verifySmsOtp in BOTH completion orders -> U2 always wins.
    for (const order of ['u1_first', 'u2_first'] as const) {
      const storage = createInMemoryTokenStorage(null);
      let releaseU1!: () => void;
      let releaseU2!: () => void;
      let markU1Entered!: () => void;
      let markU2Entered!: () => void;
      const u1Gate = new Promise<void>((r) => {
        releaseU1 = r;
      });
      const u2Gate = new Promise<void>((r) => {
        releaseU2 = r;
      });
      const u1Entered = new Promise<void>((r) => {
        markU1Entered = r;
      });
      const u2Entered = new Promise<void>((r) => {
        markU2Entered = r;
      });
      const updated: Array<{ accessToken: string; refreshToken: string }> = [];
      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: storage,
        onTokensUpdated: (t) => updated.push(t),
        fetchImpl: async (_input, init) => {
          const body = JSON.parse(String(init?.body ?? '{}')) as { phone?: string };
          if (body.phone === '+8613800000001') {
            markU1Entered();
            await u1Gate;
            return new Response(JSON.stringify(makeAuthResponse('u1-tok', 'u1-ref')), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          markU2Entered();
          await u2Gate;
          return new Response(JSON.stringify(makeAuthResponse('u2-tok', 'u2-ref')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      });

      const p1 = client.verifySmsOtp({ phone: '+8613800000001', code: '111111' });
      await u1Entered;
      const p2 = client.verifySmsOtp({ phone: '+8613900000002', code: '222222' });
      await u2Entered;
      if (order === 'u1_first') {
        releaseU1();
        await expect(p1).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
        releaseU2();
        await p2;
      } else {
        releaseU2();
        await p2;
        releaseU1();
        await expect(p1).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      }
      expect(await storage.getTokens()).toEqual({ accessToken: 'u2-tok', refreshToken: 'u2-ref' });
      expect(updated).toEqual([{ accessToken: 'u2-tok', refreshToken: 'u2-ref' }]);
    }

    // 3. STALE-REFRESH-INFLIGHT-LEAK: U1 auto-401 refresh suspended -> logout + U2 login -> U2 getMe & refreshTokens succeed.
    const refreshStorage = createInMemoryTokenStorage({
      accessToken: 'u1-exp',
      refreshToken: 'u1-ref',
    });
    let releaseU1Ref!: () => void;
    let markU1RefEntered!: () => void;
    const u1RefGate = new Promise<void>((r) => {
      releaseU1Ref = r;
    });
    const u1RefEntered = new Promise<void>((r) => {
      markU1RefEntered = r;
    });
    const refreshSeenTokens: string[] = [];
    let u2MeAttempts = 0;

    const refClient = createApiClient({
      baseUrl: 'https://api.forgestride.test',
      tokenStorage: refreshStorage,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        if (url.endsWith('/v1/auth/logout')) return new Response(null, { status: 204 });
        if (url.endsWith('/v1/auth/sms/verify')) {
          return new Response(JSON.stringify(makeAuthResponse('u2-exp', 'u2-ref')), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.endsWith('/v1/auth/refresh')) {
          const body = JSON.parse(String(init?.body ?? '{}')) as { refreshToken: string };
          refreshSeenTokens.push(body.refreshToken);
          if (body.refreshToken === 'u1-ref') {
            markU1RefEntered();
            await u1RefGate;
            return new Response(JSON.stringify(makeAuthResponse('u1-new', 'u1-new-ref')), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          const suffix = refreshSeenTokens.length;
          return new Response(JSON.stringify(makeAuthResponse(`u2-new-${suffix}`, `u2-ref-${suffix}`)), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        const auth = headers.get('authorization');
        if (auth === 'Bearer u1-exp') {
          return new Response(
            JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-u1' } }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        }
        if (auth === 'Bearer u2-exp') {
          u2MeAttempts += 1;
          return new Response(
            JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'exp', requestId: 'r-u2' } }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response(JSON.stringify(makeAuthResponse('ok', 'ok').user), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const u1MeP = refClient.getMe();
    await u1RefEntered;
    await refClient.logout();
    await refClient.verifySmsOtp({ phone: '+8613900000002', code: '222222' });
    const u2MeP = refClient.getMe();
    const u2RefP = refClient.refreshTokens();
    releaseU1Ref();

    await expect(u1MeP).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
    const [u2MeRes, u2RefRes] = await Promise.all([u2MeP, u2RefP]);
    expect(u2MeRes.id).toBe('00000000-0000-4000-8000-000000000001');
    expect(u2RefRes.accessToken).toContain('u2-new-');
    expect(u2MeAttempts).toBe(1);
    expect(refreshSeenTokens).toContain('u2-ref');

    // 4. Mid-write shouldCommit flip between ACCESS and REFRESH rolls back ACCESS and returns false.
    const backing = new Map<string, string>();
    let allowCommit = true;
    const midWriteAdapter = createSecureStoreAdapter({
      async getItemAsync(key) {
        return backing.get(key) ?? null;
      },
      async setItemAsync(key, value) {
        backing.set(key, value);
        if (key === 'forgestride_access_token_v1' && value === 'stale-a') {
          allowCommit = false;
        }
      },
      async deleteItemAsync(key) {
        backing.delete(key);
      },
    });
    backing.set('forgestride_access_token_v1', 'u1-a');
    backing.set('forgestride_refresh_token_v1', 'u1-r');
    const committed = await midWriteAdapter.setTokensIfMatch?.(
      'u1-r',
      { accessToken: 'stale-a', refreshToken: 'stale-r' },
      { shouldCommit: () => allowCommit }
    );
    expect(committed).toBe(false);
    expect(await midWriteAdapter.getTokens()).toEqual({
      accessToken: 'u1-a',
      refreshToken: 'u1-r',
    });
  });

  it('LOGOUT-CROSS-USER-HEADER (C5-MED-4) & C5-LOW-6: guards logout() and no-arg refreshTokens() across concurrent U2 login', async () => {
    // 1. Happy path: default logout sends Bearer u1-acc + { refreshToken: 'u1-ref' };
    //    allDevices: true sends Bearer u1-acc + { allDevices: true } without refreshToken.
    for (const allDevices of [false, true] as const) {
      const storage = createInMemoryTokenStorage({
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      });
      let getTokensCalls = 0;
      const wrappedStorage: TokenStorageAdapter = {
        async getTokens() {
          getTokensCalls += 1;
          return storage.getTokens();
        },
        setTokens: (t, o) => storage.setTokens(t, o),
        clearTokens: () => storage.clearTokens(),
      };
      const seen: Array<{ auth: string | null; body: unknown }> = [];
      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: wrappedStorage,
        fetchImpl: async (input, init) => {
          if (String(input).endsWith('/v1/auth/logout')) {
            seen.push({
              auth: new Headers(init?.headers).get('authorization'),
              body: JSON.parse(String(init?.body ?? '{}')),
            });
            return new Response(null, { status: 204 });
          }
          return new Response(null, { status: 404 });
        },
      });
      await client.logout(allDevices ? { allDevices: true } : {});
      expect(getTokensCalls).toBe(1);
      expect(seen).toEqual([
        {
          auth: 'Bearer u1-acc',
          body: allDevices ? { allDevices: true } : { refreshToken: 'u1-ref' },
        },
      ]);
    }

    // 2. Non-serialized TokenStorageAdapter where U1 logout(allDevices: true / false) getTokens() suspends
    //    while U2 completes verifySmsOtp(): MUST send ZERO logout requests with U2's Bearer or refreshToken.
    for (const allDevices of [false, true] as const) {
      let currentTokens: { accessToken: string; refreshToken: string } | null = {
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      };
      let getCount = 0;
      let markFirstGetEntered!: () => void;
      let releaseFirstGet!: () => void;
      const firstGetEntered = new Promise<void>((r) => {
        markFirstGetEntered = r;
      });
      const firstGetGate = new Promise<void>((r) => {
        releaseFirstGet = r;
      });
      const nonSerialized: TokenStorageAdapter = {
        async getTokens() {
          getCount += 1;
          if (getCount === 1) {
            markFirstGetEntered();
            await firstGetGate;
          }
          return currentTokens ? { ...currentTokens } : null;
        },
        async setTokens(next, options) {
          if (options?.shouldCommit && !options.shouldCommit()) return;
          currentTokens = { ...next };
        },
        async clearTokens() {
          currentTokens = null;
        },
      };
      const logoutRequests: Array<{ auth: string | null; body: unknown }> = [];
      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: nonSerialized,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(JSON.stringify(makeAuthResponse('u2-brand-new-acc', 'u2-brand-new-ref')), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.endsWith('/v1/auth/logout')) {
            logoutRequests.push({
              auth: new Headers(init?.headers).get('authorization'),
              body: JSON.parse(String(init?.body ?? '{}')),
            });
            return new Response(null, { status: 204 });
          }
          return new Response(null, { status: 404 });
        },
      });

      const u1LogoutP = client.logout(allDevices ? { allDevices: true } : {});
      await firstGetEntered;
      await client.verifySmsOtp({ phone: '+8613900000002', code: '222222' });
      releaseFirstGet();
      await u1LogoutP;

      expect(logoutRequests).toEqual([]);
      expect(currentTokens).toEqual({
        accessToken: 'u2-brand-new-acc',
        refreshToken: 'u2-brand-new-ref',
      });
    }

    // 3. Mixed header/body impossibility: even if U1 read u1 tokens and storage changes right before fetch,
    //    logout() MUST NOT perform a second getTokens() read and MUST send u1-acc (never u2-acc).
    {
      let currentTokens: { accessToken: string; refreshToken: string } | null = {
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      };
      let readCount = 0;
      const singleReadStorage: TokenStorageAdapter = {
        async getTokens() {
          readCount += 1;
          const snap = currentTokens ? { ...currentTokens } : null;
          // Mutate backing storage immediately after first read returns (simulating concurrent write).
          currentTokens = { accessToken: 'u2-acc', refreshToken: 'u2-ref' };
          return snap;
        },
        async setTokens(next) {
          currentTokens = { ...next };
        },
        async clearTokens() {
          currentTokens = null;
        },
      };
      const logoutRequests: Array<{ auth: string | null; body: unknown }> = [];
      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: singleReadStorage,
        fetchImpl: async (_input, init) => {
          logoutRequests.push({
            auth: new Headers(init?.headers).get('authorization'),
            body: JSON.parse(String(init?.body ?? '{}')),
          });
          return new Response(null, { status: 204 });
        },
      });
      await client.logout();
      expect(readCount).toBe(1);
      expect(logoutRequests).toEqual([
        { auth: 'Bearer u1-acc', body: { refreshToken: 'u1-ref' } },
      ]);
    }

    // 4. C5-LOW-6: no-arg refreshTokens() suspended at getTokens() while U2 logs in rejects AUTH_EXPIRED
    //    and never rotates U2's refreshToken.
    {
      let currentTokens: { accessToken: string; refreshToken: string } | null = {
        accessToken: 'u1-acc',
        refreshToken: 'u1-ref',
      };
      let getCount = 0;
      let markEntered!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((r) => {
        markEntered = r;
      });
      const gate = new Promise<void>((r) => {
        release = r;
      });
      const nonSerialized: TokenStorageAdapter = {
        async getTokens() {
          getCount += 1;
          if (getCount === 1) {
            markEntered();
            await gate;
          }
          return currentTokens ? { ...currentTokens } : null;
        },
        async setTokens(next, options) {
          if (options?.shouldCommit && !options.shouldCommit()) return;
          currentTokens = { ...next };
        },
        async clearTokens() {
          currentTokens = null;
        },
      };
      const refreshTokensSeen: string[] = [];
      const client = createApiClient({
        baseUrl: 'https://api.forgestride.test',
        tokenStorage: nonSerialized,
        fetchImpl: async (input, init) => {
          const url = String(input);
          if (url.endsWith('/v1/auth/sms/verify')) {
            return new Response(JSON.stringify(makeAuthResponse('u2-acc', 'u2-ref')), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (url.endsWith('/v1/auth/refresh')) {
            const body = JSON.parse(String(init?.body ?? '{}')) as { refreshToken: string };
            refreshTokensSeen.push(body.refreshToken);
            return new Response(JSON.stringify(makeAuthResponse('rotated-acc', 'rotated-ref')), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(null, { status: 404 });
        },
      });
      const refreshP = client.refreshTokens();
      await entered;
      await client.verifySmsOtp({ phone: '+8613900000002', code: '222222' });
      release();
      await expect(refreshP).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
      expect(refreshTokensSeen).toEqual([]);
      expect(currentTokens).toEqual({ accessToken: 'u2-acc', refreshToken: 'u2-ref' });
    }
  });

  it('C1-MED-2 (R2-5-SECURESTORE): rolls back both access and refresh tokens when shouldCommit flips false during REFRESH write', async () => {
    // 1. Real createSecureStoreAdapter + createApiClient + useAuthStore:
    //    U2 verifySmsOtp() suspends inside setItemAsync(REFRESH_TOKEN_KEY) while U1 invokes logout(false/true).
    //    Verify both empty initial Keychain and non-null U1 prior pair roll back cleanly with ZERO u2 logout leakage.
    for (const seedU1Pair of [false, true] as const) {
      for (const allDevices of [false, true] as const) {
        const backing = new Map<string, string>();
        if (seedU1Pair) {
          backing.set('forgestride_access_token_v1', 'u1-acc');
          backing.set('forgestride_refresh_token_v1', 'u1-ref');
        }
        let markRefreshWriteEntered!: () => void;
        let releaseRefreshWrite!: () => void;
        const refreshWriteEntered = new Promise<void>((r) => {
          markRefreshWriteEntered = r;
        });
        const refreshWriteGate = new Promise<void>((r) => {
          releaseRefreshWrite = r;
        });
        let pausedOnce = false;

        const realSecureStore = createSecureStoreAdapter({
          async getItemAsync(key) {
            return backing.get(key) ?? null;
          },
          async setItemAsync(key, value) {
            backing.set(key, value);
            if (!pausedOnce && key === 'forgestride_refresh_token_v1' && value === 'u2-ref') {
              pausedOnce = true;
              markRefreshWriteEntered();
              await refreshWriteGate;
            }
          },
          async deleteItemAsync(key) {
            backing.delete(key);
          },
        });

        const logoutRequests: Array<{ auth: string | null; body: unknown }> = [];
        const realApi = createApiClient({
          baseUrl: 'https://api.forgestride.test',
          tokenStorage: realSecureStore,
          onAuthExpired: () => useAuthStore.getState().handleAuthExpired(),
          fetchImpl: async (input, init) => {
            const url = String(input);
            if (url.endsWith('/v1/auth/sms/verify')) {
              return new Response(JSON.stringify(makeAuthResponse('u2-acc', 'u2-ref')), {
                status: 200,
                headers: { 'content-type': 'application/json' },
              });
            }
            if (url.endsWith('/v1/auth/logout')) {
              logoutRequests.push({
                auth: new Headers(init?.headers).get('authorization'),
                body: JSON.parse(String(init?.body ?? '{}')),
              });
              return new Response(null, { status: 204 });
            }
            return new Response(null, { status: 404 });
          },
        });

        useAuthStore.setState({
          user: seedU1Pair ? SAMPLE_USER : null,
          isAuthenticated: seedU1Pair,
          isHydrated: true,
          isLoading: false,
          authError: null,
        });
        useAuthStore.getState().setDeps({
          apiClient: realApi,
          tokenStorage: realSecureStore,
        });

        const u2VerifyP = realApi.verifySmsOtp({ phone: '+8613900000002', code: '222222' });
        await refreshWriteEntered;
        const u1LogoutP = useAuthStore.getState().logout(allDevices);
        await new Promise((r) => setTimeout(r, 5));
        releaseRefreshWrite();

        await expect(u2VerifyP).rejects.toMatchObject({ code: 'AUTH_EXPIRED' });
        await u1LogoutP;

        // Zero logout requests may ever carry U2's access or refresh token.
        for (const req of logoutRequests) {
          expect(req.auth).not.toBe('Bearer u2-acc');
          expect(JSON.stringify(req.body)).not.toContain('u2-ref');
        }
        if (seedU1Pair) {
          expect(logoutRequests).toEqual([
            {
              auth: 'Bearer u1-acc',
              body: allDevices
                ? { allDevices: true }
                : { allDevices: false, refreshToken: 'u1-ref' },
            },
          ]);
        } else {
          expect(logoutRequests).toEqual([
            {
              auth: null,
              body: { allDevices },
            },
          ]);
        }
        expect(backing.size).toBe(0);
        expect(useAuthStore.getState().isAuthenticated).toBe(false);
        expect(useAuthStore.getState().user).toBeNull();
      }
    }

    // 2. Direct writePairWithRollback check: non-null prior pair is restored on post-refresh abort,
    //    AND a throw during REFRESH rollback does NOT skip rolling back ACCESS.
    for (const throwOnRefreshRollback of [false, true] as const) {
      const backing = new Map<string, string>([
        ['forgestride_access_token_v1', 'u1-prev-acc'],
        ['forgestride_refresh_token_v1', 'u1-prev-ref'],
      ]);
      let allowCommit = true;
      const adapter = createSecureStoreAdapter({
        async getItemAsync(key) {
          return backing.get(key) ?? null;
        },
        async setItemAsync(key, value) {
          if (
            throwOnRefreshRollback &&
            key === 'forgestride_refresh_token_v1' &&
            value === 'u1-prev-ref'
          ) {
            throw new Error('refresh rollback failed');
          }
          backing.set(key, value);
          if (key === 'forgestride_refresh_token_v1' && value === 'u2-new-ref') {
            allowCommit = false;
          }
        },
        async deleteItemAsync(key) {
          backing.delete(key);
        },
      });

      const committed = await adapter.setTokensIfMatch?.(
        'u1-prev-ref',
        { accessToken: 'u2-new-acc', refreshToken: 'u2-new-ref' },
        { shouldCommit: () => allowCommit }
      );
      expect(committed).toBe(false);
      expect(backing.get('forgestride_access_token_v1')).toBe('u1-prev-acc');
      expect(backing.get('forgestride_refresh_token_v1')).toBe(
        throwOnRefreshRollback ? 'u2-new-ref' : 'u1-prev-ref'
      );
    }
  });
});
