import { describe, expect, it, vi } from 'vitest';
import { ApiClientError } from '@/services/api-client';
import {
  INSIGHTS_QUERY_KEYS,
  createInsightsApi,
  decodeJwtSub,
  isValidArchiveFilename,
} from '@/services/insights-api';
import type { StoredTokens, TokenStorageAdapter } from '@/services/secure-storage';

function toBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function makeJwt(sub: string): string {
  return `${toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${toBase64Url(JSON.stringify({ sub }))}.sig`;
}

function makeMemoryStorage(initial: StoredTokens | null): TokenStorageAdapter & {
  setDirect: (next: StoredTokens | null) => void;
} {
  let current = initial;
  return {
    async getTokens() {
      return current;
    },
    async setTokens(tokens) {
      current = tokens;
    },
    async clearTokens() {
      current = null;
    },
    setDirect(next) {
      current = next;
    },
  };
}

function makeBodyLogResponseJson(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    id: '11111111-1111-4111-8111-111111111111',
    userId: '22222222-2222-4222-8222-222222222222',
    localDate: '2026-11-05',
    weightKg: 75.0,
    weight7dMaKg: 75.2,
    bodyFatPct: 15.0,
    leanMassKg: 63.75,
    proteinGrams: 140,
    proteinStatus: 'target',
    source: 'manual',
    clientUpdatedAt: '2026-11-05T08:00:00Z',
    updatedAt: '2026-11-05T08:00:00Z',
    ...overrides,
  });
}

describe('insights-api security, concurrency, BOM export & query keys', () => {
  it('nests INSIGHTS_QUERY_KEYS.bodyLogs under insights prefix for sync invalidation', () => {
    expect(INSIGHTS_QUERY_KEYS.bodyLogs('90d')).toEqual(['insights', 'bodyLogs', '90d']);
    expect(INSIGHTS_QUERY_KEYS.bodyLogs('30d')[0]).toBe('insights');
  });

  it('decodes JWT sub safely including UTF-8 and malformed tokens', () => {
    expect(decodeJwtSub(makeJwt('user-alpha-123'))).toBe('user-alpha-123');
    expect(decodeJwtSub(makeJwt('用户-甲'))).toBe('用户-甲');
    expect(decodeJwtSub('opaque-token')).toBeNull();
    expect(decodeJwtSub('a.!!!.c')).toBeNull();
    expect(decodeJwtSub('a.e30.c')).toBeNull();
    expect(decodeJwtSub(null)).toBeNull();
  });

  it('coalesces 3-way concurrent 401 responses into a single refresh call and uses returned token directly', async () => {
    const oldToken = makeJwt('user-a');
    const newToken = makeJwt('user-a') + '-rotated';
    const storage = makeMemoryStorage({ accessToken: oldToken, refreshToken: 'r-a' });
    const seenAuthHeaders: string[] = [];
    let attempt = 0;

    const refreshTokens = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 15));
      // Intentionally do NOT write newToken into storage to prove returned token is used directly.
      return { accessToken: newToken };
    });

    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens,
      fetchImpl: vi.fn(async (_url, init) => {
        const auth = (init?.headers as Record<string, string>)?.Authorization ?? '';
        seenAuthHeaders.push(auth);
        attempt += 1;
        if (auth === `Bearer ${oldToken}`) {
          return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired', requestId: `req-${attempt}` } }), { status: 401 });
        }
        return new Response(JSON.stringify({ items: [], limitedByFreeTier: false }), { status: 200 });
      }),
    });

    const results = await Promise.all([
      api.getBodyLogs('30d'),
      api.getBodyLogs('90d'),
      api.getBodyLogs('1y'),
    ]);

    expect(results).toHaveLength(3);
    expect(refreshTokens).toHaveBeenCalledTimes(1);
    expect(seenAuthHeaders.filter((h) => h === `Bearer ${newToken}`)).toHaveLength(3);
  });

  it('blocks cross-account 401 replay via JWT sub, authEpoch, and opaque token swap', async () => {
    // 1) JWT sub mismatch (User A -> User B without getAuthEpoch)
    const tokenA = makeJwt('user-a');
    const tokenB = makeJwt('user-b');
    const jwtStorage = makeMemoryStorage({ accessToken: tokenA, refreshToken: 'r-a' });
    const refreshJwt = vi.fn(async () => ({ accessToken: makeJwt('user-a') }));
    const fetchJwt = vi.fn(async () => {
      // User B logs in mid-flight before User A's 401 returns
      jwtStorage.setDirect({ accessToken: tokenB, refreshToken: 'r-b' });
      return new Response(JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'expired', requestId: 'r1' } }), { status: 401 });
    });

    const jwtApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: jwtStorage,
      refreshTokens: refreshJwt,
      fetchImpl: fetchJwt,
    });

    await expect(
      jwtApi.upsertBodyLog('2026-11-05', { weightKg: 75 })
    ).rejects.toMatchObject({ status: 401, code: 'AUTH_SUPERSEDED' });
    expect(refreshJwt).not.toHaveBeenCalled();
    expect(fetchJwt).toHaveBeenCalledTimes(1);

    // 2) authEpoch mismatch with opaque tokens
    let epoch = 1;
    const epochStorage = makeMemoryStorage({ accessToken: 'tok-A', refreshToken: 'r-a' });
    const refreshEpoch = vi.fn(async () => ({ accessToken: 'tok-A-2' }));
    const fetchEpoch = vi.fn(async () => {
      epoch = 2;
      epochStorage.setDirect({ accessToken: 'tok-B', refreshToken: 'r-b' });
      return new Response('unauthorized', { status: 401 });
    });

    const epochApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: epochStorage,
      getAuthEpoch: () => epoch,
      refreshTokens: refreshEpoch,
      fetchImpl: fetchEpoch,
    });

    await expect(epochApi.getBodyLogs('30d')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SUPERSEDED',
    });
    expect(refreshEpoch).not.toHaveBeenCalled();
    expect(fetchEpoch).toHaveBeenCalledTimes(1);

    // 3) Opaque token swap without epoch/sub fails closed
    const opaqueStorage = makeMemoryStorage({ accessToken: 'opaque-A', refreshToken: 'r-a' });
    const refreshOpaque = vi.fn(async () => ({ accessToken: 'opaque-A-2' }));
    const fetchOpaque = vi.fn(async () => {
      opaqueStorage.setDirect({ accessToken: 'opaque-B', refreshToken: 'r-b' });
      return new Response('unauthorized', { status: 401 });
    });

    const opaqueApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: opaqueStorage,
      refreshTokens: refreshOpaque,
      fetchImpl: fetchOpaque,
    });

    await expect(opaqueApi.getBodyLogs('30d')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SUPERSEDED',
    });
    expect(refreshOpaque).not.toHaveBeenCalled();
    expect(fetchOpaque).toHaveBeenCalledTimes(1);
  });

  it('aborts refresh and retry on mid-flight logout and terminates double 401 after 1 retry', async () => {
    // Mid-flight logout
    const storage = makeMemoryStorage({ accessToken: makeJwt('user-a'), refreshToken: 'r-a' });
    const refreshLogout = vi.fn(async () => ({ accessToken: makeJwt('user-a') }));
    const fetchLogout = vi.fn(async () => {
      storage.setDirect(null);
      return new Response('unauthorized', { status: 401 });
    });

    const logoutApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens: refreshLogout,
      fetchImpl: fetchLogout,
    });

    await expect(logoutApi.getBodyLogs('30d')).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SUPERSEDED',
    });
    expect(refreshLogout).not.toHaveBeenCalled();

    // Double 401 stops after 1 retry
    const retryStorage = makeMemoryStorage({ accessToken: makeJwt('user-a'), refreshToken: 'r-a' });
    const refreshOnce = vi.fn(async () => ({ accessToken: makeJwt('user-a') }));
    const fetchAlways401 = vi.fn(async () => new Response('still unauthorized', { status: 401 }));

    const retryApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: retryStorage,
      refreshTokens: refreshOnce,
      fetchImpl: fetchAlways401,
    });

    await expect(retryApi.upsertBodyLog('2026-11-05', { weightKg: 75 })).rejects.toBeInstanceOf(
      ApiClientError
    );
    expect(refreshOnce).toHaveBeenCalledTimes(1);
    expect(fetchAlways401).toHaveBeenCalledTimes(2);
  });

  it('reuses already-rotated token for same JWT subject without invoking refreshTokens', async () => {
    const oldA = makeJwt('same-user');
    const storage = makeMemoryStorage({ accessToken: oldA, refreshToken: 'r-1' });
    const refreshTokens = vi.fn(async () => ({ accessToken: 'never-used' }));
    const authSeen: string[] = [];

    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens,
      fetchImpl: vi.fn(async (_url, init) => {
        const auth = (init?.headers as Record<string, string>)?.Authorization ?? '';
        authSeen.push(auth);
        if (authSeen.length === 1) {
          // Simulate another tab/call rotating token for the exact same user
          storage.setDirect({
            accessToken: `${toBase64Url('{"alg":"HS256"}')}.${toBase64Url('{"sub":"same-user","jti":"2"}')}.sig2`,
            refreshToken: 'r-2',
          });
          return new Response('expired', { status: 401 });
        }
        return new Response(makeBodyLogResponseJson(), { status: 200 });
      }),
    });

    const record = await api.upsertBodyLog('2026-11-05', { weightKg: 75 });
    expect(record.weightKg).toBe(75);
    expect(refreshTokens).not.toHaveBeenCalled();
    expect(authSeen).toHaveLength(2);
    expect(authSeen[1]).toContain('sig2');
  });

  it('preserves UTF-8 BOM and exact byteLength, sanitizes Content-Disposition filenames, and keeps timeout active during body read', async () => {
    const csvWithBom = '\uFEFF记录类型,日期,备注\r\n训练,2026-11-05,深蹲突破';
    const expectedBytes = new TextEncoder().encode(csvWithBom).byteLength;
    const storage = makeMemoryStorage({ accessToken: makeJwt('user-a'), refreshToken: 'r-a' });

    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens: async () => ({ accessToken: makeJwt('user-a') }),
      fetchImpl: async () =>
        new Response(csvWithBom, {
          status: 200,
          headers: {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': 'attachment; filename=".."',
          },
        }),
    });

    const archived = await api.exportUserArchive('csv');
    expect(archived.rawText.charCodeAt(0)).toBe(0xfeff);
    expect(archived.byteLength).toBe(expectedBytes);
    expect(archived.filename).toMatch(/^forgestride-archive-\d{4}-\d{2}-\d{2}\.csv$/);

    // Filename validator checks
    expect(isValidArchiveFilename('forgestride-archive-2026-11-05.csv')).toBe(true);
    expect(isValidArchiveFilename('')).toBe(false);
    expect(isValidArchiveFilename('.')).toBe(false);
    expect(isValidArchiveFilename('..')).toBe(false);
    expect(isValidArchiveFilename('.env')).toBe(false);
    expect(isValidArchiveFilename('../../evil.csv')).toBe(false);
    expect(isValidArchiveFilename('bad\nname.csv')).toBe(false);

    // Verify filename*=UTF-8'' works
    const utf8HeaderApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens: async () => ({ accessToken: makeJwt('user-a') }),
      fetchImpl: async () =>
        new Response('{}', {
          status: 200,
          headers: {
            'content-disposition': "attachment; filename*=UTF-8''my-archive-01.json",
          },
        }),
    });
    const jsonRes = await utf8HeaderApi.exportUserArchive('json');
    expect(jsonRes.filename).toBe('my-archive-01.json');

    // Timeout remains active while reading response body
    let signalDuringRead: AbortSignal | undefined;
    const timeoutApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens: async () => ({ accessToken: makeJwt('user-a') }),
      timeoutMs: 30,
      fetchImpl: async (_url, init) => {
        signalDuringRead = init?.signal as AbortSignal | undefined;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          arrayBuffer: () =>
            new Promise<ArrayBuffer>((_resolve, reject) => {
              signalDuringRead?.addEventListener('abort', () => {
                const err = new Error('aborted');
                err.name = 'AbortError';
                reject(err);
              });
            }),
        } as unknown as Response;
      },
    });

    await expect(timeoutApi.exportUserArchive('csv')).rejects.toMatchObject({
      code: 'TIMEOUT',
      isTimeout: true,
    });
    expect(signalDuringRead?.aborted).toBe(true);
  });

  it('strictly parses limitedByFreeTier boolean without coercing string "false" to true', async () => {
    const storage = makeMemoryStorage({ accessToken: makeJwt('user-a'), refreshToken: 'r-a' });
    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens: async () => ({ accessToken: makeJwt('user-a') }),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ items: [], limitedByFreeTier: 'false' }),
          { status: 200 }
        ),
    });
    const res = await api.getBodyLogs('90d');
    expect(res.limitedByFreeTier).toBe(false);
  });

  it('[C4-1] throws AUTH_SUPERSEDED before fetch when account switches while tokenStorage.getTokens() is pending', async () => {
    let epoch = 1;
    let userId: string | null = 'user-a';
    let resolvePendingRead!: (tokens: StoredTokens | null) => void;
    const pendingRead = new Promise<StoredTokens | null>((resolve) => {
      resolvePendingRead = resolve;
    });

    const storage: TokenStorageAdapter = {
      async getTokens() {
        return pendingRead;
      },
      async setTokens() {},
      async clearTokens() {},
    };

    const refreshTokens = vi.fn(async () => ({ accessToken: 'opaque-B-rotated' }));
    const fetchImpl = vi.fn(async () => new Response(makeBodyLogResponseJson(), { status: 200 }));

    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      getAuthEpoch: () => epoch,
      getCurrentUserId: () => userId,
      refreshTokens,
      fetchImpl,
    });

    const requestPromise = api.upsertBodyLog('2026-11-05', { weightKg: 99.9 });

    // Switch A -> B while Keychain read is still pending, then resolve stale A token.
    epoch = 2;
    userId = 'user-b';
    resolvePendingRead({ accessToken: 'opaque-A', refreshToken: 'r-a' });

    await expect(requestPromise).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SUPERSEDED',
    });
    expect(refreshTokens).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('[C4-1] throws AUTH_SUPERSEDED before fetch when userId transitions from null to user-b during pending tokenStorage.getTokens()', async () => {
    let userId: string | null = null;
    let resolvePendingRead!: (tokens: StoredTokens | null) => void;
    const pendingRead = new Promise<StoredTokens | null>((resolve) => {
      resolvePendingRead = resolve;
    });

    const storage: TokenStorageAdapter = {
      async getTokens() {
        return pendingRead;
      },
      async setTokens() {},
      async clearTokens() {},
    };

    const refreshTokens = vi.fn(async () => ({ accessToken: 'opaque-B-rotated' }));
    const fetchImpl = vi.fn(async () => new Response(makeBodyLogResponseJson(), { status: 200 }));

    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      getCurrentUserId: () => userId,
      refreshTokens,
      fetchImpl,
    });

    const requestPromise = api.upsertBodyLog('2026-11-05', { weightKg: 77.7 });
    userId = 'user-b';
    resolvePendingRead({ accessToken: 'opaque-A', refreshToken: 'r-a' });

    await expect(requestPromise).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SUPERSEDED',
    });
    expect(refreshTokens).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('[C4-2] fails closed when refreshTokens returns empty/whitespace token or swapped opaque-B without identity hooks', async () => {
    // 6c: empty string and whitespace-only accessToken must never fall back to storage's opaque-B
    for (const invalidToken of ['', '   ']) {
      const storage = makeMemoryStorage({ accessToken: 'opaque-A', refreshToken: 'r-a' });
      const authHeaders: string[] = [];
      const refreshTokens = vi.fn(async () => {
        storage.setDirect({ accessToken: 'opaque-B', refreshToken: 'r-b' });
        return { accessToken: invalidToken };
      });
      const fetchImpl = vi.fn(async (_url, init) => {
        authHeaders.push((init?.headers as Record<string, string>)?.Authorization ?? '');
        if (authHeaders.length === 1) {
          return new Response('unauthorized', { status: 401 });
        }
        return new Response(makeBodyLogResponseJson({ weightKg: 88.8 }), { status: 200 });
      });

      const api = createInsightsApi({
        getBaseUrl: () => 'http://api.test',
        tokenStorage: storage,
        refreshTokens,
        fetchImpl,
      });

      await expect(api.upsertBodyLog('2026-11-05', { weightKg: 88.8 })).rejects.toMatchObject({
        status: 401,
        code: 'AUTH_SUPERSEDED',
      });
      expect(refreshTokens).toHaveBeenCalledTimes(1);
      expect(authHeaders).toEqual(['Bearer opaque-A']);
    }

    // 6d: opaque-B returned after storage rotates to opaque-B without epoch/userId/sub must fail closed
    const swappedStorage = makeMemoryStorage({ accessToken: 'opaque-A', refreshToken: 'r-a' });
    const swappedAuthHeaders: string[] = [];
    const refreshSwapped = vi.fn(async () => {
      swappedStorage.setDirect({ accessToken: 'opaque-B', refreshToken: 'r-b' });
      return { accessToken: 'opaque-B' };
    });
    const fetchSwapped = vi.fn(async (_url, init) => {
      swappedAuthHeaders.push((init?.headers as Record<string, string>)?.Authorization ?? '');
      if (swappedAuthHeaders.length === 1) {
        return new Response('unauthorized', { status: 401 });
      }
      return new Response(makeBodyLogResponseJson({ weightKg: 88.8 }), { status: 200 });
    });

    const swappedApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: swappedStorage,
      refreshTokens: refreshSwapped,
      fetchImpl: fetchSwapped,
    });

    await expect(swappedApi.upsertBodyLog('2026-11-05', { weightKg: 88.8 })).rejects.toMatchObject({
      status: 401,
      code: 'AUTH_SUPERSEDED',
    });
    expect(refreshSwapped).toHaveBeenCalledTimes(1);
    expect(swappedAuthHeaders).toEqual(['Bearer opaque-A']);

    // Legitimate single-user opaque refresh (storage unchanged) still retries cleanly
    const sameUserStorage = makeMemoryStorage({ accessToken: 'opaque-A', refreshToken: 'r-a' });
    const sameUserAuthHeaders: string[] = [];
    const refreshSameUser = vi.fn(async () => ({ accessToken: 'opaque-A-2' }));
    const fetchSameUser = vi.fn(async (_url, init) => {
      sameUserAuthHeaders.push((init?.headers as Record<string, string>)?.Authorization ?? '');
      if (sameUserAuthHeaders.length === 1) {
        return new Response('unauthorized', { status: 401 });
      }
      return new Response(makeBodyLogResponseJson({ weightKg: 74.5 }), { status: 200 });
    });

    const sameUserApi = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: sameUserStorage,
      refreshTokens: refreshSameUser,
      fetchImpl: fetchSameUser,
    });

    const record = await sameUserApi.upsertBodyLog('2026-11-05', { weightKg: 74.5 });
    expect(record.weightKg).toBe(74.5);
    expect(refreshSameUser).toHaveBeenCalledTimes(1);
    expect(sameUserAuthHeaders).toEqual(['Bearer opaque-A', 'Bearer opaque-A-2']);
  });

  it('[T5-11] returns generic HTTP error message instead of leaking raw upstream non-JSON body', async () => {
    const storage = makeMemoryStorage({ accessToken: 'opaque-A', refreshToken: 'r-a' });
    const api = createInsightsApi({
      getBaseUrl: () => 'http://api.test',
      tokenStorage: storage,
      refreshTokens: vi.fn(async () => ({ accessToken: 'opaque-A' })),
      fetchImpl: async () =>
        new Response('<html>internal stack trace secret-host:5432</html>', {
          status: 502,
          headers: { 'content-type': 'text/html' },
        }),
    });

    await expect(api.getHexagonInsights()).rejects.toMatchObject({
      status: 502,
      code: 'HTTP_502',
      message: '请求失败（HTTP 502）',
    });
  });
});

