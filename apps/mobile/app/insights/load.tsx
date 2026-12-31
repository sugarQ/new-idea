import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DualLoadChart } from '@/components/DualLoadChart';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TraceabilityDrawer } from '@/components/TraceabilityDrawer';
import { buildTraceabilityEntry } from '@/features/insights/traceability-catalog';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import {
  buildGoldenM6DemoBundle,
  buildSameDayDoubleTip,
  sortInterferenceWarnings,
} from '@/features/insights/view-models';
import { INSIGHTS_QUERY_KEYS, type LoadSeriesRange } from '@/services/insights-api';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export default function LoadInsightsScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [range, setRange] = useState<LoadSeriesRange>('28d');
  const [traceOpen, setTraceOpen] = useState(false);

  const demoBundle = useMemo(() => buildGoldenM6DemoBundle(), []);

  const loadQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.loadSeries(range),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getLoadSeries(range);
    },
  });

  const isDemo = !loadQuery.data;
  const series = useMemo(() => {
    if (loadQuery.data) return loadQuery.data.series;
    if (range === '7d') return demoBundle.loadSeries.slice(-7);
    return demoBundle.loadSeries;
  }, [loadQuery.data, range, demoBundle.loadSeries]);

  const latest = series.length > 0 ? series[series.length - 1] : null;
  const sortedWarnings = useMemo(
    () => sortInterferenceWarnings(latest?.activeWarnings ?? []),
    [latest?.activeWarnings]
  );
  const sameDayTip = useMemo(() => buildSameDayDoubleTip(sortedWarnings), [sortedWarnings]);

  const latestBiometrics = useMemo(() => {
    const withHr = [...series].reverse().find((s) => s.restingHr !== null);
    const withHrv = [...series].reverse().find((s) => s.hrvSdnnMs !== null);
    return {
      restingHr: withHr?.restingHr ?? null,
      hrvSdnnMs: withHrv?.hrvSdnnMs ?? null,
    };
  }, [series]);

  const traceEntries = useMemo(
    () => [
      buildTraceabilityEntry('acwr'),
      buildTraceabilityEntry('load_au'),
      buildTraceabilityEntry('interference'),
    ],
    []
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title="双轨负荷趋势"
        eyebrow={isDemo ? demoBundle.labelZh : 'EWMA ACWR & LOAD'}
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
        <DualLoadChart
          series={series}
          range={range}
          onChangeRange={setRange}
          limitedByFreeTier={Boolean(loadQuery.data?.limitedByFreeTier)}
          onOpenTraceability={() => setTraceOpen(true)}
        />

        <View style={styles.bioRow}>
          <View style={[styles.bioCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.bioLabel, { color: tokens.textMuted }]}>最近静息心率</Text>
            <Text style={[styles.bioVal, tabularNumsStyle, { color: tokens.semanticCardioText }]}>
              {latestBiometrics.restingHr !== null ? `${latestBiometrics.restingHr} bpm` : '—'}
            </Text>
          </View>
          <View style={[styles.bioCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.bioLabel, { color: tokens.textMuted }]}>最近 HRV (SDNN)</Text>
            <Text style={[styles.bioVal, tabularNumsStyle, { color: tokens.brandAccent }]}>
              {latestBiometrics.hrvSdnnMs !== null ? `${latestBiometrics.hrvSdnnMs.toFixed(0)} ms` : '—'}
            </Text>
          </View>
        </View>

        <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>干扰规则与排课建议</Text>
          {sortedWarnings.length === 0 ? (
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              当前周期未触发高危或警戒级干扰规则，按计划推进双轨训练即可。
            </Text>
          ) : (
            sortedWarnings.map((w, idx) => {
              const color =
                w.severity === 'danger'
                  ? tokens.semanticDanger
                  : w.severity === 'caution'
                    ? tokens.semanticCaution
                    : tokens.semanticCardioText;
              return (
                <View
                  key={`${w.ruleId}-${idx}`}
                  style={[styles.warnBox, { backgroundColor: `${color}14`, borderColor: `${color}44` }]}
                >
                  <Text style={[styles.warnRule, { color }]}>{w.ruleId}</Text>
                  <Text style={[styles.warnTitle, { color: tokens.textPrimary }]}>{w.titleZh}</Text>
                  <Text style={[styles.body, { color: tokens.textSecondary }]}>{w.adviceZh}</Text>
                </View>
              );
            })
          )}
          {sameDayTip ? (
            <View style={[styles.warnBox, { borderColor: tokens.semanticCardioText }]}>
              <Text style={[styles.warnRule, { color: tokens.semanticCardioText }]}>
                同日双练间隔与补给
              </Text>
              <Text style={[styles.body, { color: tokens.textPrimary }]}>{sameDayTip.spacingText}</Text>
              <Text style={[styles.body, { color: tokens.textSecondary }]}>{sameDayTip.nutritionText}</Text>
            </View>
          ) : null}
        </View>

        <Pressable
          onPress={() => router.push('/poster/studio?type=hybrid_recap')}
          style={[styles.ctaBtn, { backgroundColor: tokens.brandAccent }]}
        >
          <Text style={[styles.ctaText, { color: tokens.brandAccentText }]}>生成周期混合战报</Text>
        </Pressable>
      </ScrollView>

      <TraceabilityDrawer
        visible={traceOpen}
        onClose={() => setTraceOpen(false)}
        entries={traceEntries}
        screen="load"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 36 },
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
  bioRow: { flexDirection: 'row', gap: 10 },
  bioCard: { flex: 1, borderRadius: 14, borderWidth: 1, padding: 14, gap: 4 },
  bioLabel: { fontSize: 11, fontWeight: '600' },
  bioVal: { fontSize: 22, fontWeight: '800' },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  warnBox: { borderRadius: 12, borderWidth: 1, padding: 12, gap: 4 },
  warnRule: { fontSize: 11, fontWeight: '800' },
  warnTitle: { fontSize: 14, fontWeight: '700' },
  body: { fontSize: 12, lineHeight: 18 },
  ctaBtn: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  ctaText: { fontSize: 14, fontWeight: '800' },
});
