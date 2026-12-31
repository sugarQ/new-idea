import React, { useEffect } from 'react';
import { AppState } from 'react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { initializeAppRuntime } from '@/features/runtime/app-runtime';
import { captureException } from '@/services/error-monitor';
import { sharedQueryClient } from '@/services/query-client';
import { useAuthStore } from '@/store/authStore';
import { ThemeProvider, useTheme } from '@/theme/ThemeProvider';

function RootNavigator() {
  const { tokens, mode } = useTheme();
  const router = useRouter();
  const segments = useSegments();
  const isHydrated = useAuthStore((s) => s.isHydrated);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const hasCompletedOnboarding = useAuthStore((s) => s.hasCompletedOnboarding);

  useEffect(() => {
    let runtime: ReturnType<typeof initializeAppRuntime> | null = null;
    try {
      runtime = initializeAppRuntime();
      void useAuthStore.getState().hydrateSession();
    } catch (err) {
      // Allow graceful UI shell boot if native SQLite/SecureStore is unavailable.
      captureException(err, { tags: { stage: 'runtime_init' } });
      useAuthStore.setState({ isHydrated: true });
    }

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && runtime) {
        void runtime.syncEngine.flush('foreground');
        void runtime.healthKitCoordinator.runIncrementalSync();
        void runtime.telemetryFlush();
      }
    });

    return () => {
      appStateSub.remove();
      runtime?.dispose();
    };
  }, []);

  const user = useAuthStore((s) => s.user);

  useEffect(() => {
    if (!isHydrated || !isAuthenticated || hasCompletedOnboarding || !user) return;
    const currentRoute = segments[0];
    if (currentRoute === 'onboarding' || currentRoute === 'auth') return;
    router.replace('/onboarding');
  }, [isHydrated, isAuthenticated, hasCompletedOnboarding, user, segments, router]);

  return (
    <>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      <Stack
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: tokens.bgCanvas },
        }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="auth" />
        <Stack.Screen name="onboarding" />
        <Stack.Screen name="exercises/index" />
        <Stack.Screen name="exercises/create" />
        <Stack.Screen name="template/[id]" />
        <Stack.Screen name="workout/live" />
        <Stack.Screen name="workout/summary" />
        <Stack.Screen name="workout/[sessionId]" />
        <Stack.Screen name="cardio/import" />
        <Stack.Screen name="cardio/manual" />
        <Stack.Screen name="history/index" />
        <Stack.Screen name="history/[id]" />
        <Stack.Screen name="insights/load" />
        <Stack.Screen name="insights/heatmap" />
        <Stack.Screen name="insights/hexagon" />
        <Stack.Screen name="insights/prs" />
        <Stack.Screen name="insights/exercise/[id]" />
        <Stack.Screen name="insights/body" />
        <Stack.Screen name="poster/studio" />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={sharedQueryClient}>
        <ThemeProvider>
          <RootNavigator />
        </ThemeProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
