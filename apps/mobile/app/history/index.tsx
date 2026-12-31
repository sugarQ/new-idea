import React, { useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useRouter } from 'expo-router';
import { useInfiniteQuery } from '@tanstack/react-query';
import type { SessionSummary, SessionType } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DedupToastBanner } from '@/components/DedupToastBanner';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SPORT_SUBTYPE_LABELS_ZH } from '@/features/cardio/cardio-import';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { QUERY_KEYS } from '@/services/query-client';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { tabularNumsStyle } from '@/theme/tokens';

export default function HistoryIndexScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const runtime = getAppRuntime();
  const [filterType, setFilterType] = useState<SessionType | 'all'>('all');

  const query = useInfiniteQuery({
    queryKey: [...QUERY_KEYS.history, filterType],
    enabled: Boolean(runtime && isAuthenticated),
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      if (!runtime) {
        return { items: [] as SessionSummary[], nextCursor: null, hasMore: false };
      }
      return runtime.apiClient.getSessions({
        cursor: pageParam,
        limit: 20,
        ...(filterType !== 'all' ? { type: filterType } : {}),
      });
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });

  const sessions = query.data?.pages.flatMap((page) => page.items) ?? [];

  const header = (
    <View style={styles.headerBlock}>
      <DedupToastBanner onUndone={() => void query.refetch()} />
      <View style={styles.filterRow}>
        {(
          [
            { id: 'all', label: '全部' },
            { id: 'strength', label: '力量' },
            { id: 'cardio', label: '有氧' },
          ] as const
        ).map((item) => {
          const active = filterType === item.id;
          return (
            <Pressable
              key={item.id}
              onPress={() => setFilterType(item.id)}
              style={[
                styles.chip,
                {
                  backgroundColor: active ? tokens.brandAccent : tokens.bgSurface,
                  borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                },
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  { color: active ? tokens.brandAccentText : tokens.textSecondary },
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="训练历史" eyebrow="SESSION HISTORY" />
      <FlatList
        data={sessions}
        keyExtractor={(item) => item.id}
        ListHeaderComponent={header}
        contentContainerStyle={styles.listContent}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) {
            void query.fetchNextPage();
          }
        }}
        onEndReachedThreshold={0.4}
        refreshControl={
          <RefreshControl
            refreshing={query.isRefetching}
            onRefresh={() => void query.refetch()}
            tintColor={tokens.brandAccent}
          />
        }
        renderItem={({ item }) => {
          const isCardio = item.sessionType === 'cardio';
          const accent = isCardio ? tokens.semanticCardio : tokens.brandAccent;
          return (
            <Pressable
              onPress={() => router.push(`/history/${item.id}`)}
              style={[
                styles.row,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <View style={styles.rowMain}>
                <View style={styles.titleRow}>
                  <Text style={[styles.title, { color: tokens.textPrimary }]} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <View style={[styles.typeBadge, { backgroundColor: `${accent}22` }]}>
                    <Text style={[styles.typeBadgeText, { color: accent }]}>
                      {isCardio && item.sportSubtype
                        ? SPORT_SUBTYPE_LABELS_ZH[item.sportSubtype]
                        : '力量'}
                    </Text>
                  </View>
                </View>
                <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  {item.startedAt.slice(0, 10)} · {Math.round(item.durationSec / 60)} min ·{' '}
                  {item.loadAu.toFixed(1)} AU
                  {item.distanceM ? ` · ${(item.distanceM / 1000).toFixed(2)} km` : ''}
                  {item.prCount ? ` · PR ×${item.prCount}` : ''}
                </Text>
              </View>
              <Text style={[styles.chevron, { color: tokens.textMuted }]}>›</Text>
            </Pressable>
          );
        }}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: tokens.textMuted }]}>
            {!isAuthenticated
              ? '请先登录以查看云端训练历史。'
              : query.isLoading
                ? '正在加载历史记录…'
                : '暂无训练记录。'}
          </Text>
        }
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  listContent: { padding: 16, gap: 8, paddingBottom: 36 },
  headerBlock: { gap: 10, marginBottom: 4 },
  filterRow: { flexDirection: 'row', gap: 8 },
  chip: {
    flex: 1,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 13, fontWeight: '700' },
  row: {
    minHeight: 68,
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowMain: { flex: 1, gap: 4 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 15, fontWeight: '700', flex: 1 },
  typeBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6 },
  typeBadgeText: { fontSize: 11, fontWeight: '700' },
  meta: { fontSize: 12 },
  chevron: { fontSize: 22, marginLeft: 8 },
  empty: { textAlign: 'center', fontSize: 13, paddingVertical: 28 },
});
