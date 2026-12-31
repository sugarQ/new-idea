export interface NetworkStatusAdapter {
  isOnline(): Promise<boolean>;
  subscribe(listener: (online: boolean) => void): () => void;
}

export interface ExpoNetworkStateLike {
  isConnected?: boolean | null;
  isInternetReachable?: boolean | null;
}

export interface ExpoNetworkLike {
  getNetworkStateAsync(): Promise<ExpoNetworkStateLike>;
  addNetworkStateListener(listener: (event: ExpoNetworkStateLike) => void): { remove(): void };
}

function resolveOnlineFlag(state: ExpoNetworkStateLike): boolean {
  if (state.isConnected === false) return false;
  if (state.isInternetReachable === false) return false;
  return true;
}

/**
 * NetworkStatusAdapter backed by `expo-network` (lazy dynamic import).
 * Gracefully reports online when native bridge is unavailable in Node/tests.
 */
export function createNetworkAdapter(override?: ExpoNetworkLike): NetworkStatusAdapter {
  let cachedModule: ExpoNetworkLike | null = override ?? null;

  async function loadModule(): Promise<ExpoNetworkLike | null> {
    if (cachedModule) return cachedModule;
    try {
      const mod = (await import('expo-network')) as unknown as ExpoNetworkLike;
      cachedModule = mod;
      return mod;
    } catch {
      return null;
    }
  }

  return {
    async isOnline(): Promise<boolean> {
      const mod = await loadModule();
      if (!mod) return true;
      try {
        const state = await mod.getNetworkStateAsync();
        return resolveOnlineFlag(state);
      } catch {
        return true;
      }
    },
    subscribe(listener: (online: boolean) => void): () => void {
      let active = true;
      let subscription: { remove(): void } | null = null;

      void loadModule().then((mod) => {
        if (!active || !mod) return;
        try {
          subscription = mod.addNetworkStateListener((event) => {
            if (!active) return;
            listener(resolveOnlineFlag(event));
          });
        } catch {
          // Graceful no-op when native listener isn't supported.
        }
      });

      return () => {
        active = false;
        subscription?.remove();
        subscription = null;
      };
    },
  };
}

export function createStaticNetworkAdapter(initialOnline = true): NetworkStatusAdapter & {
  setOnline(online: boolean): void;
} {
  let online = initialOnline;
  const listeners = new Set<(value: boolean) => void>();

  return {
    async isOnline() {
      return online;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setOnline(next) {
      if (online === next) return;
      online = next;
      for (const listener of listeners) {
        listener(next);
      }
    },
  };
}
