import { create } from 'zustand';
import type { UpdateUserProfile, UserProfile } from '@forgestride/shared-types';
import { ApiClientError, type ApiClient } from '@/services/api-client';
import type { AppleAuthAdapter } from '@/services/apple-auth-adapter';
import type { TokenStorageAdapter } from '@/services/secure-storage';

export interface AuthDeps {
  apiClient: ApiClient;
  tokenStorage: TokenStorageAdapter;
  appleAuthAdapter?: AppleAuthAdapter;
  readOnboardingFlag?: (userId: string) => boolean;
  writeOnboardingFlag?: (userId: string, done: boolean) => void;
  readLastUserId?: () => string | null;
  writeLastUserId?: (userId: string) => void;
  readCachedUserProfile?: () => UserProfile | null;
  writeCachedUserProfile?: (profile: UserProfile) => void;
  clearLocalCaches?: () => void;
}

export interface AuthState {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isHydrated: boolean;
  isLoading: boolean;
  hasCompletedOnboarding: boolean;
  authError: string | null;
  setDeps: (deps: AuthDeps) => void;
  clearError: () => void;
  hydrateSession: () => Promise<void>;
  sendSmsOtp: (phone: string) => Promise<{ cooldownSec: number; expiresInSec: number }>;
  loginWithSms: (phone: string, code: string, nickname?: string) => Promise<UserProfile>;
  loginWithApple: (options?: { nickname?: string }) => Promise<UserProfile>;
  completeOnboarding: (patch: UpdateUserProfile) => Promise<UserProfile>;
  updateProfile: (patch: UpdateUserProfile) => Promise<UserProfile>;
  logout: (allDevices?: boolean) => Promise<void>;
  deleteAccount: () => Promise<void>;
  handleAuthExpired: () => void;
}

type ActiveAuthKind = 'hydrate' | 'login' | 'logout' | 'delete' | null;

let activeDeps: AuthDeps | null = null;
let authActionSeq = 0;
let activeAuthKind: ActiveAuthKind = null;
let pendingAuthExpired = false;
let pendingCacheClear = false;
let pendingTokenClear = false;
let lastCompletedLoginSeq = 0;
let lastCompletedTerminationSeq = 0;
let lastCompletedTokenClearSeq = 0;

function isInteractiveAuthActive(): boolean {
  return (
    activeAuthKind === 'login' ||
    activeAuthKind === 'logout' ||
    activeAuthKind === 'delete'
  );
}

function resetPendingTermination(): void {
  pendingAuthExpired = false;
  pendingCacheClear = false;
  pendingTokenClear = false;
}

function clearActiveAuthKind(seq: number): void {
  if (seq === authActionSeq) {
    activeAuthKind = null;
  }
}

function recordTokenClearSuccess(seq: number): void {
  if (seq > lastCompletedTokenClearSeq) {
    lastCompletedTokenClearSeq = seq;
  }
}

async function handleSupersededTokenClearFailure(
  deps: AuthDeps,
  seq: number,
  set: (partial: Partial<AuthState>) => void
): Promise<void> {
  if (
    seq === authActionSeq ||
    lastCompletedLoginSeq > seq ||
    lastCompletedTokenClearSeq > seq
  ) {
    return;
  }
  if (isInteractiveAuthActive()) {
    pendingAuthExpired = true;
    pendingTokenClear = true;
    return;
  }
  // activeAuthKind is null or 'hydrate': a superseding failing action already
  // finished cache-only cleanup while clearTokens() was paused (e.g. a failing
  // login bypassed opChain). Retry clearTokens() once and supersede any
  // in-flight hydrateSession() so stranded tokens cannot resurrect the old user.
  const retrySeq = ++authActionSeq;
  activeAuthKind = 'logout';
  deps.apiClient.bumpAuthEpoch?.();
  pendingAuthExpired = true;
  pendingCacheClear = false;
  pendingTokenClear = false;
  try {
    await deps.tokenStorage.clearTokens();
    recordTokenClearSuccess(retrySeq);
  } catch {
    if (
      retrySeq !== authActionSeq &&
      lastCompletedLoginSeq <= retrySeq &&
      lastCompletedTokenClearSeq <= retrySeq &&
      isInteractiveAuthActive()
    ) {
      pendingAuthExpired = true;
      pendingTokenClear = true;
    }
    // Bounded single retry; preserve the caller's original clearTokens() error.
  } finally {
    if (retrySeq === authActionSeq) {
      activeAuthKind = null;
      resetPendingTermination();
      set({
        user: null,
        isAuthenticated: false,
        hasCompletedOnboarding: false,
        isHydrated: true,
        isLoading: false,
      });
    }
  }
}

async function clearTokensWithRecovery(
  deps: AuthDeps,
  seq: number,
  set: (partial: Partial<AuthState>) => void
): Promise<void> {
  try {
    await deps.tokenStorage.clearTokens();
    recordTokenClearSuccess(seq);
  } catch (err) {
    await handleSupersededTokenClearFailure(deps, seq, set);
    throw err;
  }
}

async function runPendingTerminationCleanup(
  deps: AuthDeps,
  seq: number,
  authError: string,
  tokensAlreadyCommitted: boolean,
  set: (partial: Partial<AuthState>) => void
): Promise<void> {
  const shouldClearCaches = pendingCacheClear;
  const shouldClearTokens = pendingTokenClear && !tokensAlreadyCommitted;
  if (shouldClearTokens) {
    deps.apiClient.bumpAuthEpoch?.();
    pendingAuthExpired = true;
    pendingCacheClear = shouldClearCaches;
    pendingTokenClear = false;
    try {
      await clearTokensWithRecovery(deps, seq, set);
    } catch {
      // Still wipe local caches and Zustand auth state even if Keychain delete fails.
    }
    if (seq !== authActionSeq) {
      return;
    }
  }
  resetPendingTermination();
  if (shouldClearCaches) {
    lastCompletedTerminationSeq = seq;
  }
  try {
    if (shouldClearCaches) {
      deps.clearLocalCaches?.();
    }
  } finally {
    if (seq === authActionSeq) {
      set({
        user: null,
        isAuthenticated: false,
        hasCompletedOnboarding: false,
        isHydrated: true,
        isLoading: false,
        authError,
      });
    }
  }
}

async function handleSupersededServerTermination(
  deps: AuthDeps,
  seq: number,
  kind: 'logout' | 'delete',
  set: (partial: Partial<AuthState>) => void
): Promise<void> {
  if (lastCompletedLoginSeq > seq || lastCompletedTerminationSeq > seq) {
    return;
  }
  if (
    activeAuthKind === 'login' ||
    activeAuthKind === 'logout' ||
    activeAuthKind === 'delete'
  ) {
    pendingAuthExpired = true;
    pendingCacheClear = true;
    pendingTokenClear = true;
    return;
  }
  // activeAuthKind is null or 'hydrate': supersede and clean up immediately so
  // confirmed server termination clears tokens/caches even if getMe() hangs.
  const cleanupSeq = ++authActionSeq;
  activeAuthKind = kind;
  deps.apiClient.bumpAuthEpoch?.();
  pendingAuthExpired = true;
  pendingCacheClear = true;
  pendingTokenClear = false;
  try {
    await clearTokensWithRecovery(deps, cleanupSeq, set);
  } finally {
    if (cleanupSeq === authActionSeq) {
      activeAuthKind = null;
      resetPendingTermination();
      lastCompletedTerminationSeq = cleanupSeq;
      try {
        deps.clearLocalCaches?.();
      } finally {
        set({
          user: null,
          isAuthenticated: false,
          hasCompletedOnboarding: false,
          isHydrated: true,
          isLoading: false,
        });
      }
    }
  }
}

function requireDeps(): AuthDeps {
  if (!activeDeps) {
    throw new Error('Auth store dependencies have not been configured');
  }
  return activeDeps;
}

function isDefinitiveAuthError(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    return (
      err.status === 401 ||
      err.status === 403 ||
      err.code === 'AUTH_EXPIRED' ||
      err.code === 'UNAUTHORIZED'
    );
  }
  return false;
}

function isTransientHydrateError(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    return (
      err.isNetworkError ||
      err.isTimeout ||
      err.status === 0 ||
      err.status === 408 ||
      err.status === 425 ||
      err.status === 429 ||
      err.status >= 500 ||
      err.code === 'INVALID_JSON' ||
      err.code === 'INVALID_RESPONSE'
    );
  }
  return true;
}

function inferOnboardingCompleted(user: UserProfile, isNewUser?: boolean): boolean {
  if (isNewUser) return false;
  const savedFlag = activeDeps?.readOnboardingFlag?.(user.id);
  if (savedFlag === true) return true;
  if (savedFlag === false) return false;
  return Boolean(user.birthYear !== null && user.heightCm !== null && user.currentWeightKg !== null);
}

function ensureTenantIsolation(
  deps: AuthDeps,
  previousInMemoryUserId: string | null,
  nextUser: UserProfile
): void {
  const previousUserId = deps.readLastUserId?.() ?? previousInMemoryUserId ?? null;
  if (previousUserId && previousUserId !== nextUser.id) {
    deps.clearLocalCaches?.();
  }
  deps.writeLastUserId?.(nextUser.id);
  deps.writeCachedUserProfile?.(nextUser);
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  isAuthenticated: false,
  isHydrated: false,
  isLoading: false,
  hasCompletedOnboarding: false,
  authError: null,

  setDeps: (deps) => {
    activeDeps = deps;
  },

  clearError: () => set({ authError: null }),

  hydrateSession: async () => {
    if (
      activeAuthKind === 'login' ||
      activeAuthKind === 'logout' ||
      activeAuthKind === 'delete'
    ) {
      return;
    }
    if (!activeDeps) {
      set({ isHydrated: true });
      return;
    }
    const deps = activeDeps;
    const seq = ++authActionSeq;
    activeAuthKind = 'hydrate';
    let initialRefreshToken: string | null = null;
    set({ isLoading: true, authError: null });
    try {
      const tokens = await deps.tokenStorage.getTokens();
      if (seq !== authActionSeq) return;
      if (!tokens) {
        set({
          user: null,
          isAuthenticated: false,
          hasCompletedOnboarding: false,
          isHydrated: true,
          isLoading: false,
        });
        return;
      }
      initialRefreshToken = tokens.refreshToken;

      const user = await deps.apiClient.getMe();
      if (seq !== authActionSeq) return;
      ensureTenantIsolation(deps, get().user?.id ?? null, user);
      set({
        user,
        isAuthenticated: true,
        hasCompletedOnboarding: inferOnboardingCompleted(user),
        isHydrated: true,
        isLoading: false,
      });
    } catch (err) {
      if (seq !== authActionSeq) return;
      if (isDefinitiveAuthError(err)) {
        deps.apiClient.bumpAuthEpoch?.();
        const shouldCommit = () => seq === authActionSeq;
        if (initialRefreshToken !== null && deps.tokenStorage.clearTokensIfMatch) {
          await deps.tokenStorage.clearTokensIfMatch(initialRefreshToken, { shouldCommit });
        } else if (seq === authActionSeq) {
          await deps.tokenStorage.clearTokens();
        }
        if (seq !== authActionSeq) return;
        set({
          user: null,
          isAuthenticated: false,
          hasCompletedOnboarding: false,
          isHydrated: true,
          isLoading: false,
        });
        return;
      }

      if (isTransientHydrateError(err)) {
        if (seq !== authActionSeq) return;
        const cachedUser = deps.readCachedUserProfile?.() ?? null;
        set({
          user: cachedUser,
          isAuthenticated: true,
          hasCompletedOnboarding: cachedUser ? inferOnboardingCompleted(cachedUser) : false,
          isHydrated: true,
          isLoading: false,
        });
        return;
      }

      if (seq !== authActionSeq) return;
      set({
        user: null,
        isAuthenticated: false,
        hasCompletedOnboarding: false,
        isHydrated: true,
        isLoading: false,
      });
    } finally {
      clearActiveAuthKind(seq);
    }
  },

  sendSmsOtp: async (phone) => {
    const deps = requireDeps();
    set({ authError: null });
    try {
      const res = await deps.apiClient.sendSmsOtp({ phone });
      return { cooldownSec: res.cooldownSec, expiresInSec: res.expiresInSec };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '验证码发送失败';
      set({ authError: msg });
      throw err;
    }
  },

  loginWithSms: async (phone, code, nickname) => {
    const deps = requireDeps();
    if (activeAuthKind === null) {
      resetPendingTermination();
    }
    const seq = ++authActionSeq;
    activeAuthKind = 'login';
    let tokensCommitted = false;
    set({ isLoading: true, authError: null });
    try {
      const res = await deps.apiClient.verifySmsOtp({ phone, code, nickname });
      tokensCommitted = true;
      if (seq !== authActionSeq) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: 'auth-state-changed',
        });
      }
      resetPendingTermination();
      lastCompletedLoginSeq = seq;
      ensureTenantIsolation(deps, get().user?.id ?? null, res.user);
      const done = inferOnboardingCompleted(res.user, res.isNewUser);
      deps.writeOnboardingFlag?.(res.user.id, done);
      set({
        user: res.user,
        isAuthenticated: true,
        hasCompletedOnboarding: done,
        isHydrated: true,
        isLoading: false,
      });
      return res.user;
    } catch (err) {
      if (seq === authActionSeq) {
        const msg = err instanceof Error ? err.message : '短信登录失败';
        if (pendingAuthExpired) {
          await runPendingTerminationCleanup(deps, seq, msg, tokensCommitted, set);
        } else {
          set({ isLoading: false, authError: msg });
        }
      }
      throw err;
    } finally {
      clearActiveAuthKind(seq);
    }
  },

  loginWithApple: async (options) => {
    const deps = requireDeps();
    if (!deps.appleAuthAdapter) {
      const msg = 'Apple 登录适配器未配置';
      set({ authError: msg });
      throw new Error(msg);
    }
    if (activeAuthKind === null) {
      resetPendingTermination();
    }
    const seq = ++authActionSeq;
    activeAuthKind = 'login';
    let tokensCommitted = false;
    set({ isLoading: true, authError: null });
    try {
      const cred = await deps.appleAuthAdapter.signIn({ useNonce: true });
      if (seq !== authActionSeq) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: 'auth-state-changed',
        });
      }
      const res = await deps.apiClient.signInWithApple({
        identityToken: cred.identityToken,
        authorizationCode: cred.authorizationCode,
        nonce: cred.rawNonce,
        nickname: options?.nickname ?? cred.fullName,
      });
      tokensCommitted = true;
      if (seq !== authActionSeq) {
        throw new ApiClientError({
          status: 401,
          code: 'AUTH_EXPIRED',
          message: '登录状态已变更，请重试',
          requestId: 'auth-state-changed',
        });
      }
      resetPendingTermination();
      lastCompletedLoginSeq = seq;
      ensureTenantIsolation(deps, get().user?.id ?? null, res.user);
      const done = inferOnboardingCompleted(res.user, res.isNewUser);
      deps.writeOnboardingFlag?.(res.user.id, done);
      set({
        user: res.user,
        isAuthenticated: true,
        hasCompletedOnboarding: done,
        isHydrated: true,
        isLoading: false,
      });
      return res.user;
    } catch (err) {
      if (seq === authActionSeq) {
        const msg = err instanceof Error ? err.message : 'Apple 登录失败';
        if (pendingAuthExpired) {
          await runPendingTerminationCleanup(deps, seq, msg, tokensCommitted, set);
        } else {
          set({ isLoading: false, authError: msg });
        }
      }
      throw err;
    } finally {
      clearActiveAuthKind(seq);
    }
  },

  completeOnboarding: async (patch) => {
    const deps = requireDeps();
    const seqAtStart = authActionSeq;
    set({ isLoading: true, authError: null });
    try {
      const updated = await deps.apiClient.updateMe(patch);
      if (seqAtStart !== authActionSeq) return updated;
      deps.writeOnboardingFlag?.(updated.id, true);
      deps.writeCachedUserProfile?.(updated);
      set({
        user: updated,
        hasCompletedOnboarding: true,
        isLoading: false,
      });
      return updated;
    } catch (err) {
      if (seqAtStart === authActionSeq) {
        const msg = err instanceof Error ? err.message : '保存生理档案失败';
        set({ isLoading: false, authError: msg });
      }
      throw err;
    }
  },

  updateProfile: async (patch) => {
    const deps = requireDeps();
    const seqAtStart = authActionSeq;
    set({ isLoading: true, authError: null });
    try {
      const updated = await deps.apiClient.updateMe(patch);
      if (seqAtStart !== authActionSeq) return updated;
      deps.writeCachedUserProfile?.(updated);
      set({ user: updated, isLoading: false });
      return updated;
    } catch (err) {
      if (seqAtStart === authActionSeq) {
        const msg = err instanceof Error ? err.message : '更新资料失败';
        set({ isLoading: false, authError: msg });
      }
      throw err;
    }
  },

  logout: async (allDevices = false) => {
    const deps = activeDeps;
    if (activeAuthKind === null) {
      resetPendingTermination();
    }
    const seq = ++authActionSeq;
    activeAuthKind = 'logout';
    set({ isLoading: true, authError: null });
    try {
      if (deps) {
        deps.apiClient.bumpAuthEpoch?.();
        let logoutConfirmedOnServer = false;
        try {
          await deps.apiClient.logout({ allDevices });
          logoutConfirmedOnServer = true;
        } catch {
          // Always clear local session credentials even when offline.
        }
        if (seq !== authActionSeq) {
          if (logoutConfirmedOnServer) {
            await handleSupersededServerTermination(deps, seq, 'logout', set);
          }
          return;
        }
        deps.apiClient.bumpAuthEpoch?.();
        pendingAuthExpired = true;
        pendingCacheClear = true;
        pendingTokenClear = false;
        try {
          await clearTokensWithRecovery(deps, seq, set);
        } finally {
          if (seq === authActionSeq) {
            resetPendingTermination();
            lastCompletedTerminationSeq = seq;
            deps.clearLocalCaches?.();
          }
        }
      }
    } finally {
      if (seq === authActionSeq) {
        activeAuthKind = null;
        resetPendingTermination();
        lastCompletedTerminationSeq = seq;
        set({
          user: null,
          isAuthenticated: false,
          hasCompletedOnboarding: false,
          isHydrated: true,
          isLoading: false,
          authError: null,
        });
      }
    }
  },

  deleteAccount: async () => {
    const deps = requireDeps();
    if (activeAuthKind === null) {
      resetPendingTermination();
    }
    const seq = ++authActionSeq;
    activeAuthKind = 'delete';
    set({ isLoading: true, authError: null });
    let deletedOnServer = false;
    try {
      await deps.apiClient.deleteMe();
      deletedOnServer = true;
      if (seq !== authActionSeq) {
        await handleSupersededServerTermination(deps, seq, 'delete', set);
        return;
      }
      deps.apiClient.bumpAuthEpoch?.();
      pendingAuthExpired = true;
      pendingCacheClear = true;
      pendingTokenClear = false;
      try {
        await clearTokensWithRecovery(deps, seq, set);
      } finally {
        if (seq === authActionSeq) {
          resetPendingTermination();
          lastCompletedTerminationSeq = seq;
          deps.clearLocalCaches?.();
        }
      }
      if (seq !== authActionSeq) return;
      resetPendingTermination();
      lastCompletedTerminationSeq = seq;
      set({
        user: null,
        isAuthenticated: false,
        hasCompletedOnboarding: false,
        isHydrated: true,
        isLoading: false,
      });
    } catch (err) {
      if (seq === authActionSeq) {
        const msg = err instanceof Error ? err.message : '注销账号失败';
        if (pendingAuthExpired) {
          await runPendingTerminationCleanup(deps, seq, msg, false, set);
        } else if (deletedOnServer) {
          set({
            user: null,
            isAuthenticated: false,
            hasCompletedOnboarding: false,
            isHydrated: true,
            isLoading: false,
            authError: msg,
          });
        } else {
          set({ isLoading: false, authError: msg });
        }
      }
      throw err;
    } finally {
      clearActiveAuthKind(seq);
    }
  },

  handleAuthExpired: () => {
    if (
      activeAuthKind === 'login' ||
      activeAuthKind === 'logout' ||
      activeAuthKind === 'delete'
    ) {
      pendingAuthExpired = true;
      return;
    }
    resetPendingTermination();
    authActionSeq += 1;
    activeAuthKind = null;
    activeDeps?.apiClient.bumpAuthEpoch?.();
    const current = get();
    if (!current.isAuthenticated && current.user === null) {
      if (current.isLoading || !current.isHydrated) {
        set({ isHydrated: true, isLoading: false });
      }
      return;
    }
    set({
      user: null,
      isAuthenticated: false,
      hasCompletedOnboarding: false,
      isHydrated: true,
      isLoading: false,
      authError: '登录状态已过期，请重新登录',
    });
  },
}));
