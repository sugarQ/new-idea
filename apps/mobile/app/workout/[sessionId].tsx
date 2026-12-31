import React from 'react';
import { Redirect, useLocalSearchParams } from 'expo-router';

export default function WorkoutSessionRedirectScreen() {
  const { sessionId } = useLocalSearchParams<{ sessionId?: string }>();
  if (!sessionId || sessionId === 'live') {
    return <Redirect href="/workout/live" />;
  }
  return <Redirect href={`/history/${encodeURIComponent(sessionId)}`} />;
}
