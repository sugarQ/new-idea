export interface HapticsAdapter {
  impactLight(): Promise<void>;
  timerComplete(): Promise<void>;
  prSuccess(): Promise<void>;
  selection(): Promise<void>;
}

export interface ExpoHapticsLike {
  impactAsync(style: 'light' | 'medium' | 'heavy'): Promise<void>;
  notificationAsync(type: 'success' | 'warning' | 'error'): Promise<void>;
  selectionAsync(): Promise<void>;
  ImpactFeedbackStyle?: { Light: 'light'; Medium: 'medium'; Heavy: 'heavy' };
  NotificationFeedbackType?: { Success: 'success'; Warning: 'warning'; Error: 'error' };
}

function defaultDelay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Tactile feedback adapter backed by lazy `expo-haptics`.
 * `timerComplete()` fires a distinct double pulse separated by a brief delay.
 */
export function createHapticsAdapter(
  override?: ExpoHapticsLike,
  delayFn: (ms: number) => Promise<void> = defaultDelay
): HapticsAdapter {
  let cachedModule: ExpoHapticsLike | null = override ?? null;

  async function loadModule(): Promise<ExpoHapticsLike | null> {
    if (cachedModule) return cachedModule;
    try {
      const mod = (await import('expo-haptics')) as unknown as ExpoHapticsLike;
      cachedModule = mod;
      return mod;
    } catch {
      return null;
    }
  }

  return {
    async impactLight(): Promise<void> {
      const mod = await loadModule();
      if (!mod) return;
      try {
        await mod.impactAsync(mod.ImpactFeedbackStyle?.Light ?? 'light');
      } catch {
        // Safe no-op on simulator / unsupported hardware.
      }
    },
    async timerComplete(): Promise<void> {
      const mod = await loadModule();
      if (!mod) return;
      try {
        const medium = mod.ImpactFeedbackStyle?.Medium ?? 'medium';
        await mod.impactAsync(medium);
        await delayFn(140);
        await mod.impactAsync(mod.ImpactFeedbackStyle?.Heavy ?? 'heavy');
      } catch {
        // Safe no-op on simulator / unsupported hardware.
      }
    },
    async prSuccess(): Promise<void> {
      const mod = await loadModule();
      if (!mod) return;
      try {
        await mod.notificationAsync(mod.NotificationFeedbackType?.Success ?? 'success');
      } catch {
        // Safe no-op on simulator / unsupported hardware.
      }
    },
    async selection(): Promise<void> {
      const mod = await loadModule();
      if (!mod) return;
      try {
        await mod.selectionAsync();
      } catch {
        // Safe no-op on simulator / unsupported hardware.
      }
    },
  };
}

export const defaultHapticsAdapter = createHapticsAdapter();
