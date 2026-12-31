import { QueryClient } from '@tanstack/react-query';

export const QUERY_KEYS = {
  me: ['me'] as const,
  exercises: ['exercises'] as const,
  templates: ['templates'] as const,
  sessions: ['sessions'] as const,
  sessionDetail: (id: string) => ['sessions', id] as const,
  history: ['history'] as const,
  today: ['today'] as const,
  insights: ['insights'] as const,
} as const;

export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        staleTime: 30_000,
        gcTime: 5 * 60_000,
      },
      mutations: {
        retry: 0,
      },
    },
  });
}

export const sharedQueryClient = createAppQueryClient();
