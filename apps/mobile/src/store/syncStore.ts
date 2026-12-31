import { create } from 'zustand';
import type { OutboxRow, OutboxSummary } from '@/db/outbox';
import type { DedupToastInfo } from '@/services/sync-engine';

export interface SyncState {
  isOnline: boolean;
  isSyncing: boolean;
  pendingCount: number;
  flushingCount: number;
  retryWaitCount: number;
  conflictResolvedCount: number;
  deadLetterCount: number;
  syncedCount: number;
  deadLetters: OutboxRow[];
  pendingNewCardioCount: number;
  lastSyncedAt: string | null;
  dedupToast: DedupToastInfo | null;
  setOnline: (online: boolean) => void;
  setSyncing: (syncing: boolean) => void;
  applyOutboxSummary: (summary: OutboxSummary, isSyncing?: boolean) => void;
  setPendingNewCardioCount: (count: number) => void;
  dismissPendingNewCardio: () => void;
  setLastSyncedAt: (iso: string | null) => void;
  setDedupToast: (toast: DedupToastInfo | null) => void;
  clearDedupToast: () => void;
  reset: () => void;
}

const INITIAL_SYNC_DATA = {
  isOnline: true,
  isSyncing: false,
  pendingCount: 0,
  flushingCount: 0,
  retryWaitCount: 0,
  conflictResolvedCount: 0,
  deadLetterCount: 0,
  syncedCount: 0,
  deadLetters: [] as OutboxRow[],
  pendingNewCardioCount: 0,
  lastSyncedAt: null as string | null,
  dedupToast: null as DedupToastInfo | null,
};

export const useSyncStore = create<SyncState>((set) => ({
  ...INITIAL_SYNC_DATA,
  setOnline: (isOnline) => set({ isOnline }),
  setSyncing: (isSyncing) => set({ isSyncing }),
  applyOutboxSummary: (summary, isSyncing) =>
    set((state) => ({
      pendingCount: summary.pendingCount,
      flushingCount: summary.flushingCount,
      retryWaitCount: summary.retryWaitCount,
      conflictResolvedCount: summary.conflictResolvedCount,
      deadLetterCount: summary.deadLetterCount,
      syncedCount: summary.syncedCount,
      deadLetters: summary.deadLetters,
      isSyncing: isSyncing ?? state.isSyncing,
    })),
  setPendingNewCardioCount: (pendingNewCardioCount) =>
    set({ pendingNewCardioCount: Math.max(0, Math.floor(pendingNewCardioCount)) }),
  dismissPendingNewCardio: () => set({ pendingNewCardioCount: 0 }),
  setLastSyncedAt: (lastSyncedAt) => set({ lastSyncedAt }),
  setDedupToast: (dedupToast) => set({ dedupToast }),
  clearDedupToast: () => set({ dedupToast: null }),
  reset: () => set({ ...INITIAL_SYNC_DATA }),
}));
