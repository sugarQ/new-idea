import { useMemo } from 'react';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { createInsightsApiFromClient, type InsightsApi } from '@/services/insights-api';
import { useAuthStore } from '@/store/authStore';

let authEpochCounter = 0;
let lastAuthSignature: string | null = null;
let didSubscribeAuthStore = false;

function computeAuthSignature(state: { isAuthenticated: boolean; user: { id: string } | null }): string {
  return state.isAuthenticated ? `auth:${state.user?.id ?? 'unknown'}` : 'signed_out';
}

function ensureAuthEpochSubscription(): void {
  if (didSubscribeAuthStore) return;
  didSubscribeAuthStore = true;
  lastAuthSignature = computeAuthSignature(useAuthStore.getState());
  useAuthStore.subscribe((state) => {
    const nextSig = computeAuthSignature(state);
    if (nextSig !== lastAuthSignature) {
      lastAuthSignature = nextSig;
      authEpochCounter += 1;
    }
  });
}

function getAuthEpoch(): number {
  ensureAuthEpochSubscription();
  return authEpochCounter;
}

function getCurrentUserId(): string | null {
  const state = useAuthStore.getState();
  return state.isAuthenticated ? (state.user?.id ?? null) : null;
}

export function useInsightsApi(): InsightsApi | null {
  const runtime = getAppRuntime();
  ensureAuthEpochSubscription();
  return useMemo(() => {
    if (!runtime) return null;
    return createInsightsApiFromClient({
      apiClient: runtime.apiClient,
      tokenStorage: runtime.tokenStorage,
      getAuthEpoch,
      getCurrentUserId,
    });
  }, [runtime]);
}
