import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { PersonalRecord } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import { PR_TYPE_LABELS_ZH, formatPrValue } from '@/features/insights/view-models';
import { INSIGHTS_QUERY_KEYS } from '@/services/insights-api';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export default function PrArchiveScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [tab, setTab] = useState<'current' | 'history'>('current');

  const prQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.prs(),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getPrArchive();
    },
  });

  const list: ReadonlyArray<PersonalRecord> =
    tab === 'current' ? (prQuery.data?.current ?? []) : (prQuery.data?.history ?? []);

  const strengthPrs = list.filter((pr) => pr.exerciseId !== null);
  const cardioPrs = list.filter((pr) => pr.exerciseId === null);

  const renderPrCard = (pr: PersonalRecord) => {
    const isStrength = pr.exerciseId !== null;
    const title = isStrength
      ? (pr.exerciseNameZh ?? pr.exerciseSlug ?? '力量动作')
      : PR_TYPE_LABELS_ZH[pr.recordType];
    const targetRef = pr.exerciseSlug ?? pr.exerciseId;

    const inner = (
      <View
        style={[
          styles.prCard,
          { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
        ]}
      >
        <View style={styles.prLeft}>
          <Text style={[styles.prTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
            {title}
          </Text>
          <Text style={[styles.prMeta, tabularNumsStyle, { color: tokens.textMuted }]}>
            {PR_TYPE_LABELS_ZH[pr.recordType]} · {pr.achievedAt.slice(0, 10)}
            {pr.isCurrent ? ' · 当前最佳' : ''}
          </Text>
        </View>
        <View style={styles.prRight}>
          <Text
            style={[
              styles.prVal,
              tabularNumsStyle,
              { color: isStrength ? tokens.brandAccent : tokens.semanticCardioText },
            ]}
          >
            {formatPrValue(pr)}
          </Text>
          {isStrength && targetRef ? (
            <Text style={[styles.arrow, { color: tokens.textMuted }]}>趋势 →</Text>
          ) : null}
        </View>
      </View>
    );

    if (isStrength && targetRef) {
      return (
        <Pressable
          key={pr.id}
          onPress={() => router.push(`/insights/exercise/${encodeURIComponent(targetRef)}`)}
          style={styles.pressWrap}
        >
          {inner}
        </Pressable>
      );
    }
    return <View key={pr.id}>{inner}</View>;
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="个人纪录档案" eyebrow="PERSONAL RECORDS" />
      <ScrollView contentContainerStyle={styles.container}>
        <View style={[styles.tabBar, { backgroundColor: tokens.bgElevated }]}>
          <Pressable
            onPress={() => setTab('current')}
            style={[
              styles.tabBtn,
              tab === 'current' && {
                backgroundColor: tokens.bgSurface,
                borderColor: tokens.brandAccent,
                borderWidth: 1,
              },
            ]}
          >
            <Text
              style={[
                styles.tabText,
                { color: tab === 'current' ? tokens.brandAccent : tokens.textSecondary },
              ]}
            >
              当前纪录（{prQuery.data?.current.length ?? 0}）
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setTab('history')}
            style={[
              styles.tabBtn,
              tab === 'history' && {
                backgroundColor: tokens.bgSurface,
                borderColor: tokens.brandAccent,
                borderWidth: 1,
              },
            ]}
          >
            <Text
              style={[
                styles.tabText,
                { color: tab === 'history' ? tokens.brandAccent : tokens.textSecondary },
              ]}
            >
              全部历史（{prQuery.data?.history.length ?? 0}）
            </Text>
          </Pressable>
        </View>

        {!isAuthenticated ? (
          <View style={[styles.emptyCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.emptyText, { color: tokens.textSecondary }]}>
              登录后自动同步云端 7 类个人纪录（e1RM / 最大重量 / 单次容量 / 5km / 10km / 半马 / 有氧效率 EF）。
            </Text>
            <Pressable
              onPress={() => router.push('/insights/exercise/barbell_back_squat')}
              style={[styles.demoBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.demoBtnText, { color: tokens.brandAccent }]}>
                预览深蹲动作趋势页 →
              </Text>
            </Pressable>
          </View>
        ) : prQuery.isLoading ? (
          <Text style={[styles.emptyText, { color: tokens.textMuted }]}>正在加载个人纪录…</Text>
        ) : prQuery.isError ? (
          <View style={[styles.emptyCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.semanticDanger }]}>
            <Text style={[styles.emptyText, { color: tokens.semanticDanger }]}>
              加载个人纪录失败：{prQuery.error instanceof Error ? prQuery.error.message : '网络异常'}
            </Text>
            <Pressable
              onPress={() => void prQuery.refetch()}
              style={[styles.demoBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.demoBtnText, { color: tokens.brandAccent }]}>重试</Text>
            </Pressable>
          </View>
        ) : list.length === 0 ? (
          <Text style={[styles.emptyText, { color: tokens.textMuted }]}>
            暂无纪录数据，完成一次力量或有氧训练后将自动计算 PR。
          </Text>
        ) : (
          <>
            {strengthPrs.length > 0 ? (
              <View style={styles.group}>
                <Text style={[styles.groupTitle, { color: tokens.textPrimary }]}>
                  力量 PR（点击查看单动作趋势）
                </Text>
                {strengthPrs.map(renderPrCard)}
              </View>
            ) : null}
            {cardioPrs.length > 0 ? (
              <View style={styles.group}>
                <Text style={[styles.groupTitle, { color: tokens.textPrimary }]}>耐力与效率 PR</Text>
                {cardioPrs.map(renderPrCard)}
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 36 },
  tabBar: { flexDirection: 'row', borderRadius: 12, padding: 4, gap: 4 },
  tabBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabText: { fontSize: 13, fontWeight: '700' },
  emptyCard: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 12 },
  emptyText: { fontSize: 13, lineHeight: 19, textAlign: 'center', paddingVertical: 10 },
  demoBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  demoBtnText: { fontSize: 13, fontWeight: '700' },
  group: { gap: 8 },
  groupTitle: { fontSize: 15, fontWeight: '800' },
  pressWrap: { minHeight: MIN_TOUCH_TARGET_PT },
  prCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  prLeft: { flex: 1, gap: 3 },
  prTitle: { fontSize: 15, fontWeight: '800' },
  prMeta: { fontSize: 11, fontWeight: '600' },
  prRight: { alignItems: 'flex-end', gap: 2 },
  prVal: { fontSize: 17, fontWeight: '800' },
  arrow: { fontSize: 11, fontWeight: '600' },
});
