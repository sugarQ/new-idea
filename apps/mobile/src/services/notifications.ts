export interface NotificationAdapter {
  requestPermissions(): Promise<boolean>;
  scheduleRestTimer(seconds: number, title: string, body: string): Promise<string | null>;
  cancelRestTimer(notificationId?: string): Promise<void>;
}

export interface ExpoNotificationsLike {
  getPermissionsAsync(): Promise<{ status: string; granted?: boolean }>;
  requestPermissionsAsync(): Promise<{ status: string; granted?: boolean }>;
  scheduleNotificationAsync(request: {
    content: { title: string; body: string; sound?: boolean };
    trigger: { type: 'timeInterval'; seconds: number; repeats: boolean };
  }): Promise<string>;
  cancelScheduledNotificationAsync(identifier: string): Promise<void>;
}

/**
 * Rest timer local notification adapter backed by lazy `expo-notifications`.
 * Uses a monotonic `scheduleSeq` token so concurrent schedules/cancels never
 * leave orphaned notifications behind, and rejects non-finite or `<= 0` durations.
 */
export function createNotificationAdapter(
  override?: ExpoNotificationsLike,
  options?: { loadModule?: () => Promise<ExpoNotificationsLike | null> }
): NotificationAdapter {
  let cachedModule: ExpoNotificationsLike | null = override ?? null;
  let activeNotificationId: string | null = null;
  let scheduleSeq = 0;

  async function loadModule(): Promise<ExpoNotificationsLike | null> {
    if (cachedModule) return cachedModule;
    try {
      const mod = options?.loadModule
        ? await options.loadModule()
        : ((await import('expo-notifications')) as unknown as ExpoNotificationsLike);
      if (mod) {
        cachedModule = mod;
      }
      return mod;
    } catch {
      return null;
    }
  }

  async function cancelSafe(mod: ExpoNotificationsLike, id: string): Promise<void> {
    try {
      await mod.cancelScheduledNotificationAsync(id);
    } catch {
      // Ignore already-delivered or canceled notification IDs.
    }
  }

  return {
    async requestPermissions(): Promise<boolean> {
      const mod = await loadModule();
      if (!mod) return false;
      try {
        const current = await mod.getPermissionsAsync();
        if (current.granted || current.status === 'granted') {
          return true;
        }
        const next = await mod.requestPermissionsAsync();
        return Boolean(next.granted || next.status === 'granted');
      } catch {
        return false;
      }
    },

    async scheduleRestTimer(seconds: number, title: string, body: string): Promise<string | null> {
      const token = ++scheduleSeq;
      const mod = await loadModule();
      if (!mod) return null;

      // Abort before touching activeNotificationId if a newer schedule or cancel won while loading.
      if (token !== scheduleSeq) {
        return null;
      }

      if (activeNotificationId) {
        const previousId = activeNotificationId;
        activeNotificationId = null;
        await cancelSafe(mod, previousId);
      }

      if (!Number.isFinite(seconds) || seconds <= 0) {
        return null;
      }

      if (token !== scheduleSeq) {
        return null;
      }

      const safeSeconds = Math.max(1, Math.min(3600, Math.round(seconds)));
      let id: string;
      try {
        id = await mod.scheduleNotificationAsync({
          content: { title, body, sound: true },
          trigger: {
            type: 'timeInterval',
            seconds: safeSeconds,
            repeats: false,
          },
        });
      } catch {
        return null;
      }

      // Immediately cancel superseded notification if another schedule or cancel raced in-flight.
      if (token !== scheduleSeq) {
        await cancelSafe(mod, id);
        return null;
      }

      activeNotificationId = id;
      return id;
    },

    async cancelRestTimer(notificationId?: string): Promise<void> {
      const isActiveCancel = !notificationId || notificationId === activeNotificationId;
      const targetId = notificationId ?? activeNotificationId;

      if (isActiveCancel) {
        scheduleSeq += 1;
        activeNotificationId = null;
      }

      if (!targetId) return;
      const mod = await loadModule();
      if (!mod) return;
      await cancelSafe(mod, targetId);
    },
  };
}

export const defaultNotificationAdapter = createNotificationAdapter();
