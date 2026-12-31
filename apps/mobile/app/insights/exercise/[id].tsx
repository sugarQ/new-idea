import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ExerciseTrendChart } from '@/components/ExerciseTrendChart';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TraceabilityDrawer } from '@/components/TraceabilityDrawer';
import { buildTraceabilityEntry } from '@/features/insights/traceability-catalog';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import { PR_TYPE_LABELS_ZH, formatPrValue } from '@/features/insights/view-models';
import { INSIGHTS_QUERY_KEYS, type ExerciseTrendRange } from '@/services/insights-api';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export default function ExerciseTrendScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [range, setRange] = useState<ExerciseTrendRange>('3M');
  const [traceOpen, setTraceOpen] = useState(false);

  const exerciseRef = params.id ?? 'barbell_back_squat';

  const trendQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.exerciseTrend(exerciseRef, range),
    enabled: Boolean(insightsApi && isAuthenticated && exerciseRef),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getExerciseTrend(exerciseRef, range);
    },
  });

  const exerciseName = trendQuery.data?.exercise.nameZh ?? exerciseRef;
  const traceEntries = useMemo(() => [buildTraceabilityEntry('e1rm')], []);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title={exerciseName}
        eyebrow="EXERCISE TREND"
        rightAction={
          <Pressable
            onPress={() => setTraceOpen(true)}
            style={[styles.infoBtn, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}
          >
            <Text style={[styles.infoText, { color: tokens.brandAccent }]}>i 依据</Text>
          </Pressable>
        }
      />
      <ScrollView contentContainerStyle={styles.container}>
        {!isAuthenticated ? (
          <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.empty, { color: tokens.textSecondary }]}>
              登录后加载「{exerciseRef}」的历史 e1RM / 最大重量 / 总容量曲线与逐组明细。
            </Text>
          </View>
        ) : trendQuery.isLoading ? (
          <Text style={[styles.empty, { color: tokens.textMuted }]}>正在加载动作趋势…</Text>
        ) : trendQuery.error ? (
          <Text style={[styles.empty, { color: tokens.semanticDanger }]}>
            {trendQuery.error instanceof Error ? trendQuery.error.message : '加载动作趋势失败'}
          </Text>
        ) : (
          <>
            {trendQuery.data && trendQuery.data.currentPrs.length > 0 ? (
              <View style={styles.prRow}>
                {trendQuery.data.currentPrs.map((pr) => (
                  <View
                    key={pr.id}
                    style={[
                      styles.prChip,
                      { backgroundColor: tokens.bgSurface, borderColor: tokens.brandAccent },
                    ]}
                  >
                    <Text style={[styles.prChipLabel, { color: tokens.textMuted }]}>
                      {PR_TYPE_LABELS_ZH[pr.recordType]}
                    </Text>
                    <Text style={[styles.prChipVal, tabularNumsStyle, { color: tokens.brandAccent }]}>
                      {formatPrValue(pr)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            <ExerciseTrendChart
              points={trendQuery.data?.points ?? []}
              range={range}
              onChangeRange={setRange}
            />
          </>
        )}
      </ScrollView>

      <TraceabilityDrawer
        visible={traceOpen}
        onClose={() => setTraceOpen(false)}
        entries={traceEntries}
        screen="exercise_trend"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 36 },
  infoBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: MIN_TOUCH_TARGET_PT,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoText: { fontSize: 12, fontWeight: '700' },
  card: { borderRadius: 16, borderWidth: 1, padding: 16 },
  empty: { fontSize: 13, lineHeight: 19, textAlign: 'center', paddingVertical: 18 },
  prRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  prChip: {
    flexGrow: 1,
    minWidth: 100,
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
    gap: 2,
  },
  prChipLabel: { fontSize: 10, fontWeight: '700' },
  prChipVal: { fontSize: 16, fontWeight: '800' },
});
