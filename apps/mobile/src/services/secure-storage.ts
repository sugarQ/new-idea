export interface StoredTokens {
  accessToken: string;
  refreshToken: string;
}

export interface TokenWriteOptions {
  shouldCommit?: () => boolean;
}

export interface TokenStorageAdapter {
  getTokens(): Promise<StoredTokens | null>;
  setTokens(tokens: StoredTokens, options?: TokenWriteOptions): Promise<void>;
  setTokensIfMatch?(
    expectedRefreshToken: string,
    tokens: StoredTokens,
    options?: TokenWriteOptions
  ): Promise<boolean>;
  clearTokens(): Promise<void>;
  clearTokensIfMatch?(
    expectedRefreshToken: string,
    options?: TokenWriteOptions
  ): Promise<boolean>;
}

const ACCESS_TOKEN_KEY = 'forgestride_access_token_v1';
const REFRESH_TOKEN_KEY = 'forgestride_refresh_token_v1';

interface ExpoSecureStoreLike {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
  deleteItemAsync(key: string): Promise<void>;
}

async function rollbackKeyIfMatch(
  store: ExpoSecureStoreLike,
  key: string,
  writtenValue: string,
  prevValue: string | null
): Promise<void> {
  try {
    const current = await store.getItemAsync(key);
    if (current === writtenValue) {
      if (prevValue !== null) {
        await store.setItemAsync(key, prevValue);
      } else {
        await store.deleteItemAsync(key);
      }
    }
  } catch {
    // Preserve the caller's original failure or aborted-commit outcome.
  }
}

async function writePairWithRollback(
  store: ExpoSecureStoreLike,
  tokens: StoredTokens,
  options?: TokenWriteOptions
): Promise<boolean> {
  if (options?.shouldCommit?.() === false) return false;
  const [prevAccessToken, prevRefreshToken] = await Promise.all([
    store.getItemAsync(ACCESS_TOKEN_KEY),
    store.getItemAsync(REFRESH_TOKEN_KEY),
  ]);
  if (options?.shouldCommit?.() === false) return false;

  await store.setItemAsync(ACCESS_TOKEN_KEY, tokens.accessToken);
  if (options?.shouldCommit?.() === false) {
    await rollbackKeyIfMatch(store, ACCESS_TOKEN_KEY, tokens.accessToken, prevAccessToken);
    return false;
  }
  try {
    await store.setItemAsync(REFRESH_TOKEN_KEY, tokens.refreshToken);
  } catch (err) {
    await rollbackKeyIfMatch(store, ACCESS_TOKEN_KEY, tokens.accessToken, prevAccessToken);
    throw err;
  }
  if (options?.shouldCommit?.() === false) {
    await rollbackKeyIfMatch(store, REFRESH_TOKEN_KEY, tokens.refreshToken, prevRefreshToken);
    await rollbackKeyIfMatch(store, ACCESS_TOKEN_KEY, tokens.accessToken, prevAccessToken);
    return false;
  }
  return true;
}

/**
 * Device-backed SecureStore adapter. Intentionally provides NO plaintext
 * AsyncStorage fallback so tokens remain protected in iOS Keychain.
 *
 * Serializes all Keychain reads, writes, rollbacks, and deletes through an
 * internal promise queue (`opChain`) and supports compare-and-swap (CAS)
 * guards so overlapping auth flows cannot leave split pairs or wipe a newer
 * user's tokens.
 */
export function createSecureStoreAdapter(
  override?: ExpoSecureStoreLike
): TokenStorageAdapter {
  let cachedModule: ExpoSecureStoreLike | null = override ?? null;
  let opChain: Promise<void> = Promise.resolve();

  function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = opChain.then(fn, fn);
    // Keep the queue alive even if an individual Keychain operation rejects.
    opChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async function loadModule(): Promise<ExpoSecureStoreLike> {
    if (cachedModule) return cachedModule;
    const mod = (await import('expo-secure-store')) as unknown as ExpoSecureStoreLike;
    cachedModule = mod;
    return mod;
  }

  return {
    getTokens(): Promise<StoredTokens | null> {
      return runSerialized(async () => {
        const store = await loadModule();
        const [accessToken, refreshToken] = await Promise.all([
          store.getItemAsync(ACCESS_TOKEN_KEY),
          store.getItemAsync(REFRESH_TOKEN_KEY),
        ]);
        if (!accessToken || !refreshToken) return null;
        return { accessToken, refreshToken };
      });
    },
    setTokens(tokens: StoredTokens, options?: TokenWriteOptions): Promise<void> {
      return runSerialized(async () => {
        if (options?.shouldCommit?.() === false) return;
        const store = await loadModule();
        if (options?.shouldCommit?.() === false) return;
        await writePairWithRollback(store, tokens, options);
      });
    },
    setTokensIfMatch(
      expectedRefreshToken: string,
      tokens: StoredTokens,
      options?: TokenWriteOptions
    ): Promise<boolean> {
      return runSerialized(async () => {
        if (options?.shouldCommit?.() === false) return false;
        const store = await loadModule();
        if (options?.shouldCommit?.() === false) return false;
        const currentRefresh = await store.getItemAsync(REFRESH_TOKEN_KEY);
        if (options?.shouldCommit?.() === false) return false;
        if (currentRefresh !== expectedRefreshToken) return false;
        return writePairWithRollback(store, tokens, options);
      });
    },
    clearTokens(): Promise<void> {
      return runSerialized(async () => {
        const store = await loadModule();
        await Promise.all([
          store.deleteItemAsync(ACCESS_TOKEN_KEY),
          store.deleteItemAsync(REFRESH_TOKEN_KEY),
        ]);
      });
    },
    clearTokensIfMatch(
      expectedRefreshToken: string,
      options?: TokenWriteOptions
    ): Promise<boolean> {
      return runSerialized(async () => {
        if (options?.shouldCommit?.() === false) return false;
        const store = await loadModule();
        if (options?.shouldCommit?.() === false) return false;
        const currentRefresh = await store.getItemAsync(REFRESH_TOKEN_KEY);
        if (options?.shouldCommit?.() === false) return false;
        if (currentRefresh !== expectedRefreshToken) return false;
        await Promise.all([
          store.deleteItemAsync(ACCESS_TOKEN_KEY),
          store.deleteItemAsync(REFRESH_TOKEN_KEY),
        ]);
        return true;
      });
    },
  };
}

/**
 * In-memory token store for Vitest unit tests and isolated runtime previews.
 */
export function createInMemoryTokenStorage(initial?: StoredTokens | null): TokenStorageAdapter {
  let current: StoredTokens | null = initial ? { ...initial } : null;
  return {
    async getTokens() {
      return current ? { ...current } : null;
    },
    async setTokens(tokens, options) {
      if (options?.shouldCommit?.() === false) return;
      current = { ...tokens };
    },
    async setTokensIfMatch(expectedRefreshToken, tokens, options) {
      if (options?.shouldCommit?.() === false) return false;
      if (current?.refreshToken !== expectedRefreshToken) return false;
      current = { ...tokens };
      return true;
    },
    async clearTokens() {
      current = null;
    },
    async clearTokensIfMatch(expectedRefreshToken, options) {
      if (options?.shouldCommit?.() === false) return false;
      if (current?.refreshToken !== expectedRefreshToken) return false;
      current = null;
      return true;
    },
  };
}
