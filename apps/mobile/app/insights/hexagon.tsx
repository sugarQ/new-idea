import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HexagonRadarChart } from '@/components/HexagonRadarChart';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TraceabilityDrawer } from '@/components/TraceabilityDrawer';
import { buildTraceabilityEntry } from '@/features/insights/traceability-catalog';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import {
  AXIS_LABELS_ZH,
  buildGoldenM6DemoBundle,
} from '@/features/insights/view-models';
import { INSIGHTS_QUERY_KEYS } from '@/services/insights-api';
import { trackEvent } from '@/services/telemetry';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export default function HexagonInsightsScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [traceOpen, setTraceOpen] = useState(false);

  const demoBundle = useMemo(() => buildGoldenM6DemoBundle(), []);

  const hexQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.hexagon(),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getHexagonInsights();
    },
  });

  const isDemo = !hexQuery.data;
  const data = hexQuery.data ?? demoBundle.hexagon;
  const trackedRef = useRef<string>('');
  const traceEntries = useMemo(
    () => [
      buildTraceabilityEntry('hexagon_tier'),
      buildTraceabilityEntry('aerobic_ef'),
      buildTraceabilityEntry('e1rm'),
    ],
    []
  );

  useEffect(() => {
    const sig = `${data.updatedAt}:${data.radar.unlockedAxes.length}:${data.radar.tier?.id ?? 'none'}`;
    if (trackedRef.current === sig) return;
    trackedRef.current = sig;
    trackEvent({
      eventName: 'hexagon_card_viewed',
      occurredAt: new Date().toISOString(),
      properties: {
        is_provisional: data.radar.isProvisional,
        unlocked_axes_count: data.radar.unlockedAxes.length,
        ...(data.radar.tier ? { tier: data.radar.tier.id } : {}),
      },
    });
  }, [data]);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title="六边形体能段位"
        eyebrow={isDemo ? demoBundle.labelZh : 'HEXAGON RADAR'}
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
        <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <HexagonRadarChart
            radar={data.radar}
            onUnlockAxisPress={(_axis, route) => router.push(route)}
          />
          <Text style={[styles.statusMsg, { color: tokens.textSecondary }]}>
            {data.radar.statusMessageZh}
          </Text>
        </View>

        <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>偏科诊断</Text>
          <Text style={[styles.body, { color: tokens.textSecondary }]}>
            {data.imbalanceDiagnosisZh}
          </Text>
          <View style={styles.splitRow}>
            <View style={[styles.splitBox, { backgroundColor: tokens.bgElevated }]}>
              <Text style={[styles.splitLabel, { color: tokens.textMuted }]}>力量均分</Text>
              <Text style={[styles.splitVal, tabularNumsStyle, { color: tokens.brandAccent }]}>
                {data.radar.strengthAvg !== null ? data.radar.strengthAvg.toFixed(1) : '—'}
              </Text>
            </View>
            <View style={[styles.splitBox, { backgroundColor: tokens.bgElevated }]}>
              <Text style={[styles.splitLabel, { color: tokens.textMuted }]}>有氧均分</Text>
              <Text style={[styles.splitVal, tabularNumsStyle, { color: tokens.semanticCardioText }]}>
                {data.radar.cardioAvg !== null ? data.radar.cardioAvg.toFixed(1) : '—'}
              </Text>
            </View>
            <View style={[styles.splitBox, { backgroundColor: tokens.bgElevated }]}>
              <Text style={[styles.splitLabel, { color: tokens.textMuted }]}>分差 Gap</Text>
              <Text style={[styles.splitVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                {data.radar.gap !== null ? data.radar.gap.toFixed(1) : '—'}
              </Text>
            </View>
          </View>
        </View>

        <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            晋级靶向目标（{data.promotionTargets.length}）
          </Text>
          {data.promotionTargets.length === 0 ? (
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              已处于巅峰均衡状态，继续保持周期化进阶！
            </Text>
          ) : (
            data.promotionTargets.map((target, idx) => (
              <View
                key={`${target.axis}-${idx}`}
                style={[styles.targetCard, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
              >
                <View style={styles.targetHead}>
                  <Text style={[styles.targetAxis, { color: tokens.textPrimary }]}>
                    {AXIS_LABELS_ZH[target.axis]}
                  </Text>
                  <Text style={[styles.targetScore, tabularNumsStyle, { color: tokens.brandAccent }]}>
                    {target.currentScore !== null ? `${target.currentScore.toFixed(1)} 分` : '待解锁'} → {target.targetTier.toUpperCase()}
                  </Text>
                </View>
                <Text style={[styles.body, { color: tokens.textSecondary }]}>{target.actionZh}</Text>
              </View>
            ))
          )}
        </View>

        <Pressable
          onPress={() => router.push('/poster/studio?type=hexagon_card')}
          style={[styles.ctaBtn, { backgroundColor: tokens.brandAccent }]}
        >
          <Text style={[styles.ctaText, { color: tokens.brandAccentText }]}>
            生成六边形段位战报卡片
          </Text>
        </Pressable>
      </ScrollView>

      <TraceabilityDrawer
        visible={traceOpen}
        onClose={() => setTraceOpen(false)}
        entries={traceEntries}
        screen="hexagon"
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
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  statusMsg: { fontSize: 12, lineHeight: 18 },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  body: { fontSize: 13, lineHeight: 19 },
  splitRow: { flexDirection: 'row', gap: 8 },
  splitBox: { flex: 1, borderRadius: 12, padding: 10, alignItems: 'center', gap: 2 },
  splitLabel: { fontSize: 11, fontWeight: '600' },
  splitVal: { fontSize: 18, fontWeight: '800' },
  targetCard: { borderRadius: 12, borderWidth: 1, padding: 12, gap: 4 },
  targetHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  targetAxis: { fontSize: 14, fontWeight: '800' },
  targetScore: { fontSize: 12, fontWeight: '700' },
  ctaBtn: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  ctaText: { fontSize: 14, fontWeight: '800' },
});
