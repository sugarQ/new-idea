import {
  UserProfileSchema,
  type UserProfile,
} from '@forgestride/shared-types';
import {
  clearUserLocalCache,
  getSyncKv,
  getSyncKvJson,
  listCachedExercises,
  replaceCachedExercises,
  setSyncKv,
  setSyncKvJson,
} from '@/db/repositories';
import { SYNC_KV_KEYS } from '@/db/schema';
import {
  createExpoSqliteAdapter,
  initializeDatabase,
  type SqliteDatabase,
} from '@/db/sqlite-adapter';
import { createApiClient, type ApiClient } from '@/services/api-client';
import { defaultAppleAuthAdapter } from '@/services/apple-auth-adapter';
import { defaultCryptoAdapter } from '@/services/crypto-adapter';
import { defaultHapticsAdapter } from '@/services/haptics';
import {
  HealthKitSyncCoordinator,
  createUnavailableHealthKitAdapter,
  type HealthKitAdapter,
} from '@/services/healthkit-adapter';
import {
  clearErrorMonitorBuffers,
  installGlobalErrorHandler,
  captureException,
} from '@/services/error-monitor';
import { createInsightsApiFromClient } from '@/services/insights-api';
import { createNetworkAdapter, type NetworkStatusAdapter } from '@/services/network-adapter';
import { defaultNotificationAdapter } from '@/services/notifications';
import { sharedQueryClient } from '@/services/query-client';
import { createSecureStoreAdapter, type TokenStorageAdapter } from '@/services/secure-storage';
import { createSyncEngine, type SyncEngine } from '@/services/sync-engine';
import {
  clearBufferedTelemetryEvents,
  createBatchingApiTelemetrySink,
  resetTelemetrySink,
  setTelemetrySink,
} from '@/services/telemetry';
import { useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { SEED_EXERCISES } from '@/data/demoFixture';
import type { SearchableExercise } from '@/services/exercise-search';

export interface AppRuntime {
  db: SqliteDatabase;
  apiClient: ApiClient;
  tokenStorage: TokenStorageAdapter;
  networkAdapter: NetworkStatusAdapter;
  syncEngine: SyncEngine;
  healthKitAdapter: HealthKitAdapter;
  healthKitCoordinator: HealthKitSyncCoordinator;
  getExerciseCatalog: () => SearchableExercise[];
  refreshExerciseCatalogFromApi: () => Promise<SearchableExercise[]>;
  telemetryFlush: () => Promise<void>;
  dispose: () => void;
}

let singletonRuntime: AppRuntime | null = null;

export function getAppRuntime(): AppRuntime | null {
  return singletonRuntime;
}

function readValidatedCachedUserProfile(db: SqliteDatabase): UserProfile | null {
  const raw = getSyncKvJson<unknown>(db, SYNC_KV_KEYS.authUserProfile);
  if (!raw) return null;
  const parsed = UserProfileSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function initializeAppRuntime(): AppRuntime {
  if (singletonRuntime) {
    return singletonRuntime;
  }

  const db = createExpoSqliteAdapter('forgestride.db');
  initializeDatabase(db);

  const tokenStorage = createSecureStoreAdapter();
  const networkAdapter = createNetworkAdapter();
  const healthKitAdapter = createUnavailableHealthKitAdapter();
  const healthKitCoordinator = new HealthKitSyncCoordinator(healthKitAdapter, db);

  const apiClient = createApiClient({
    tokenStorage,
    crypto: defaultCryptoAdapter,
    onAuthExpired: () => {
      useAuthStore.getState().handleAuthExpired();
    },
  });

  const syncEngine = createSyncEngine({
    db,
    apiClient,
    networkAdapter,
    queryClient: sharedQueryClient,
    callbacks: {
      onStatusChange: (summary, isSyncing) => {
        useSyncStore.getState().applyOutboxSummary(summary, isSyncing);
      },
      onOnlineChange: (online) => {
        useSyncStore.getState().setOnline(online);
      },
      onDedupMerged: (toast) => {
        useSyncStore.getState().setDedupToast(toast);
      },
      onPendingNewCardioChange: (count) => {
        useSyncStore.getState().setPendingNewCardioCount(count);
      },
      onSyncedAt: (iso) => {
        useSyncStore.getState().setLastSyncedAt(iso);
      },
    },
  });

  const initialSummary = syncEngine.getSummary();
  useSyncStore.getState().applyOutboxSummary(initialSummary, false);
  const lastSynced = getSyncKv(db, SYNC_KV_KEYS.lastSyncCompletedAt);
  useSyncStore.getState().setLastSyncedAt(lastSynced);
  const pendingCardio = Number(getSyncKv(db, SYNC_KV_KEYS.pendingNewCardioCount) ?? '0');
  useSyncStore.getState().setPendingNewCardioCount(Number.isFinite(pendingCardio) ? pendingCardio : 0);

  let cacheEpoch = 0;
  let catalogRefreshSeq = 0;
  let telemetryAuthEpoch = 0;

  const computeAuthSignature = (state: {
    isAuthenticated: boolean;
    user: { id: string } | null;
  }): string => (state.isAuthenticated ? `auth:${state.user?.id ?? 'unknown'}` : 'signed_out');
  let lastAuthSignature = computeAuthSignature(useAuthStore.getState());
  const unsubscribeAuthEpoch = useAuthStore.subscribe((state) => {
    const nextSig = computeAuthSignature(state);
    if (nextSig !== lastAuthSignature) {
      lastAuthSignature = nextSig;
      telemetryAuthEpoch += 1;
    }
  });

  const telemetryInsightsApi = createInsightsApiFromClient({
    apiClient,
    tokenStorage,
    getAuthEpoch: () => telemetryAuthEpoch,
    getCurrentUserId: () => {
      const state = useAuthStore.getState();
      return state.isAuthenticated ? (state.user?.id ?? null) : null;
    },
  });

  const telemetryBatcher = createBatchingApiTelemetrySink({
    postBatch: (events) => telemetryInsightsApi.postAnalyticsEvents(events),
    hasAuthToken: async () => {
      if (!useAuthStore.getState().isAuthenticated) return false;
      const tokens = await tokenStorage.getTokens();
      return Boolean(tokens?.accessToken);
    },
    isOnline: () => useSyncStore.getState().isOnline,
    onError: (err) => {
      captureException(err, {
        level: 'warning',
        tags: { stage: 'telemetry_flush' },
      });
    },
  });
  setTelemetrySink(telemetryBatcher.sink);
  const uninstallGlobalErrorHandler = installGlobalErrorHandler();

  useAuthStore.getState().setDeps({
    apiClient,
    tokenStorage,
    appleAuthAdapter: defaultAppleAuthAdapter,
    readOnboardingFlag: (userId) =>
      getSyncKv(db, `${SYNC_KV_KEYS.onboardingCompletedPrefix}${userId}`) === '1',
    writeOnboardingFlag: (userId, done) => {
      setSyncKv(db, `${SYNC_KV_KEYS.onboardingCompletedPrefix}${userId}`, done ? '1' : '0');
    },
    readLastUserId: () => getSyncKv(db, SYNC_KV_KEYS.authUserId),
    writeLastUserId: (userId) => {
      setSyncKv(db, SYNC_KV_KEYS.authUserId, userId);
    },
    readCachedUserProfile: () => readValidatedCachedUserProfile(db),
    writeCachedUserProfile: (profile) => {
      setSyncKvJson(db, SYNC_KV_KEYS.authUserProfile, profile);
    },
    clearLocalCaches: () => {
      cacheEpoch += 1;
      catalogRefreshSeq += 1;
      telemetryBatcher.clear();
      clearBufferedTelemetryEvents();
      clearErrorMonitorBuffers();
      syncEngine.resetSessionState();
      apiClient.bumpAuthEpoch();
      clearUserLocalCache(db);
      useSyncStore.getState().reset();
      useActiveWorkoutStore.getState().discardWorkout();
      sharedQueryClient.clear();
    },
  });

  useActiveWorkoutStore.getState().setDeps({
    db,
    crypto: defaultCryptoAdapter,
    haptics: defaultHapticsAdapter,
    notifications: defaultNotificationAdapter,
    onWorkoutEnqueued: () => {
      useSyncStore.getState().applyOutboxSummary(syncEngine.getSummary(), false);
      void syncEngine.flush('enqueue');
    },
  });

  useActiveWorkoutStore.getState().hydrateDraft();

  const stopAutoSync = syncEngine.startAutoTriggers();
  // Subscribe after syncEngine.startAutoTriggers() so useSyncStore.isOnline updates before flush checks it.
  const unsubscribeTelemetryNetwork = networkAdapter.subscribe((online) => {
    if (online) {
      void telemetryBatcher.flush();
    }
  });

  const getExerciseCatalog = (): SearchableExercise[] => {
    const cached = listCachedExercises(db);
    return cached.length > 0 ? cached : SEED_EXERCISES;
  };

  const refreshExerciseCatalogFromApi = async (): Promise<SearchableExercise[]> => {
    const startEpoch = cacheEpoch;
    const seq = ++catalogRefreshSeq;
    try {
      const etag = getSyncKv(db, SYNC_KV_KEYS.exercisesDefaultEtag);
      // Include archived custom exercises in local cache so toggling "显示已归档" works.
      // `searchExercises()` still defaults to `includeArchived: false`.
      const res = await apiClient.getExercises({ includeArchived: true }, etag);
      if (startEpoch !== cacheEpoch || seq !== catalogRefreshSeq) {
        return getExerciseCatalog();
      }
      if (res.notModified) {
        return getExerciseCatalog();
      }
      replaceCachedExercises(db, res.items, res.etag);
      return res.items;
    } catch {
      return getExerciseCatalog();
    }
  };

  singletonRuntime = {
    db,
    apiClient,
    tokenStorage,
    networkAdapter,
    syncEngine,
    healthKitAdapter,
    healthKitCoordinator,
    getExerciseCatalog,
    refreshExerciseCatalogFromApi,
    telemetryFlush: () => telemetryBatcher.flush(),
    dispose: () => {
      uninstallGlobalErrorHandler();
      unsubscribeTelemetryNetwork();
      unsubscribeAuthEpoch();
      telemetryBatcher.dispose();
      resetTelemetrySink();
      stopAutoSync();
      singletonRuntime = null;
    },
  };

  return singletonRuntime;
}
