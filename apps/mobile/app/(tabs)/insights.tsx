import React, { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import { SafeAreaView } from 'react-native-safe-area-context';
import { HexagonRadarChart } from '@/components/HexagonRadarChart';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import {
  AXIS_LABELS_ZH,
  buildGoldenM6DemoBundle,
  resolveTierDisplay,
} from '@/features/insights/view-models';
import { INSIGHTS_QUERY_KEYS } from '@/services/insights-api';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

const HUB_ITEMS: ReadonlyArray<{
  route:
    | '/insights/load'
    | '/insights/heatmap'
    | '/insights/hexagon'
    | '/insights/prs'
    | '/insights/body'
    | '/poster/studio';
  tag: string;
  title: string;
  desc: string;
  accent: 'strength' | 'cardio';
}> = [
  {
    route: '/insights/load',
    tag: 'LOAD & ACWR',
    title: '双轨负荷趋势',
    desc: '7d / 28d / 90d 堆叠负荷、ATL/CTL 与干扰规则',
    accent: 'cardio',
  },
  {
    route: '/insights/heatmap',
    tag: 'HEATMAP & VOLUME',
    title: '18 肌群热力图 & 容量',
    desc: '三视图恢复衰减与每周 MEV / MAV / MRV',
    accent: 'strength',
  },
  {
    route: '/insights/hexagon',
    tag: 'HEXAGON TIER',
    title: '六边形体能段位',
    desc: '7 级混合段位、偏科诊断与晋级靶向目标',
    accent: 'strength',
  },
  {
    route: '/insights/prs',
    tag: 'PR ARCHIVE',
    title: '个人纪录档案',
    desc: '力量 e1RM / 最大重量与 5km / 10km / EF 纪录',
    accent: 'cardio',
  },
  {
    route: '/insights/body',
    tag: 'BODY & PROTEIN',
    title: '身体与蛋白质面板',
    desc: '7 日平均体重、瘦体重、蛋白目标与负荷关联',
    accent: 'strength',
  },
  {
    route: '/poster/studio',
    tag: 'POSTER STUDIO',
    title: '战报海报工坊',
    desc: '4 内容 × 3 皮肤（含透明贴纸）× 3 像素锁比例',
    accent: 'cardio',
  },
];

export default function InsightsScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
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
  const hexData = hexQuery.data ?? demoBundle.hexagon;
  const tierDisplay = resolveTierDisplay(hexData.radar);

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>
          {isDemo ? `SCIENCE HUB · ${demoBundle.labelZh}` : 'SCIENCE HUB · LIVE'}
        </Text>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>科学洞察</Text>

        <Pressable
          onPress={() => router.push('/insights/hexagon')}
          style={[
            styles.heroCard,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.heroHeader}>
            <View style={styles.heroTitleCol}>
              <Text style={[styles.cardLabel, { color: tokens.textSecondary }]}>
                六边形混合体能段位（{isDemo ? '演示' : '实时'}）
              </Text>
              <Text style={[styles.tierName, { color: tokens.brandAccent }]}>
                {tierDisplay.titleZh} · {tierDisplay.subtitleEn}
              </Text>
              <Text style={[styles.desc, { color: tokens.textSecondary }]}>
                {tierDisplay.badgeText}
              </Text>
            </View>
            <Text style={[styles.totalScore, tabularNumsStyle, { color: tokens.textPrimary }]}>
              {hexData.radar.totalScore !== null ? hexData.radar.totalScore.toFixed(1) : '—'}
            </Text>
          </View>

          <HexagonRadarChart radar={hexData.radar} size={172} compact />

          <View style={styles.axisPreviewRow}>
            {hexData.radar.strongestAxis ? (
              <Text style={[styles.axisPill, { color: tokens.brandAccent }]}>
                强项：{AXIS_LABELS_ZH[hexData.radar.strongestAxis]}
              </Text>
            ) : null}
            {hexData.radar.weakestAxis ? (
              <Text style={[styles.axisPill, { color: tokens.semanticCardioText }]}>
                待补：{AXIS_LABELS_ZH[hexData.radar.weakestAxis]}
              </Text>
            ) : null}
            <Text style={[styles.axisPill, { color: tokens.textSecondary }]}>查看详情 →</Text>
          </View>
        </Pressable>

        <View style={styles.grid}>
          {HUB_ITEMS.map((item) => {
            const tagColor =
              item.accent === 'cardio' ? tokens.semanticCardioText : tokens.brandAccent;
            return (
              <Pressable
                key={item.route}
                onPress={() => router.push(item.route)}
                style={[
                  styles.hubCard,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.hubTag, { color: tagColor }]}>{item.tag}</Text>
                <Text style={[styles.hubTitle, { color: tokens.textPrimary }]}>{item.title}</Text>
                <Text style={[styles.hubDesc, { color: tokens.textSecondary }]}>{item.desc}</Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 36 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800' },
  heroCard: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  heroHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  heroTitleCol: { flex: 1, gap: 3 },
  cardLabel: { fontSize: 12, fontWeight: '600' },
  tierName: { fontSize: 22, fontWeight: '800' },
  totalScore: { fontSize: 38, fontWeight: '800' },
  desc: { fontSize: 12, lineHeight: 17 },
  axisPreviewRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: 8,
  },
  axisPill: { fontSize: 12, fontWeight: '700' },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  hubCard: {
    width: '48%',
    flexGrow: 1,
    minHeight: 112,
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 5,
    justifyContent: 'center',
  },
  hubTag: { fontSize: 10, fontWeight: '800', letterSpacing: 0.7 },
  hubTitle: { fontSize: 15, fontWeight: '800' },
  hubDesc: { fontSize: 12, lineHeight: 16 },
});
