import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { RadarAxis } from '@forgestride/shared-types';
import { GOLDEN_DEMO } from '@/data/demoFixture';
import { useTheme } from '@/theme/ThemeProvider';
import { tabularNumsStyle } from '@/theme/tokens';

const AXIS_LABELS: Record<RadarAxis, string> = {
  upper_push: '上肢推',
  upper_pull: '上肢拉',
  lower_strength: '下肢力量',
  core_functional: '核心与功能耐力',
  aerobic_speed: '有氧速度 / VDOT',
  aerobic_endurance: '有氧耐力基础',
};

const AXIS_ORDER: ReadonlyArray<RadarAxis> = [
  'upper_push',
  'upper_pull',
  'lower_strength',
  'core_functional',
  'aerobic_speed',
  'aerobic_endurance',
];

export default function InsightsScreen() {
  const { tokens } = useTheme();
  const { radar } = GOLDEN_DEMO;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>M4 · 六边形混合体能段位</Text>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>科学洞察</Text>

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.tierRow}>
            <View>
              <Text style={[styles.cardLabel, { color: tokens.textSecondary }]}>
                当前段位（算例 A 实时演算）
              </Text>
              <Text style={[styles.tierName, { color: tokens.brandAccent }]}>
                {radar.tier?.nameZh} · {radar.tier?.nameEn}
              </Text>
            </View>
            <Text style={[styles.totalScore, tabularNumsStyle, { color: tokens.textPrimary }]}>
              {radar.totalScore?.toFixed(2)}
            </Text>
          </View>
          <Text style={[styles.desc, { color: tokens.textSecondary }]}>
            {radar.tier?.descriptionZh} · VDOT {GOLDEN_DEMO.vdot.toFixed(2)} · EF{' '}
            {GOLDEN_DEMO.ef.toFixed(3)}
          </Text>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.cardLabel, { color: tokens.textSecondary }]}>6 维能力分解</Text>
          <View style={styles.axesList}>
            {AXIS_ORDER.map((axis) => {
              const score = radar.axisScores[axis] ?? 0;
              const isCardio = axis === 'aerobic_speed' || axis === 'aerobic_endurance';
              const color = isCardio ? tokens.semanticCardio : tokens.brandAccent;
              return (
                <View key={axis} style={styles.axisRow}>
                  <View style={styles.axisHeader}>
                    <Text style={[styles.axisName, { color: tokens.textPrimary }]}>
                      {AXIS_LABELS[axis]}
                    </Text>
                    <Text style={[styles.axisScore, tabularNumsStyle, { color }]}>
                      {score.toFixed(2)}
                    </Text>
                  </View>
                  <View style={[styles.track, { backgroundColor: tokens.bgElevated }]}>
                    <View
                      style={[
                        styles.fill,
                        { width: `${Math.min(100, Math.max(0, score))}%`, backgroundColor: color },
                      ]}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        </View>

        <View style={styles.placeholderRow}>
          <View
            style={[
              styles.placeholderCard,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.placeholderTag, { color: tokens.textMuted }]}>W5 交付</Text>
            <Text style={[styles.placeholderTitle, { color: tokens.textPrimary }]}>
              18 肌群 SVG 热力图 & PR 曲线
            </Text>
          </View>
          <View
            style={[
              styles.placeholderCard,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.placeholderTag, { color: tokens.textMuted }]}>W6 交付</Text>
            <Text style={[styles.placeholderTitle, { color: tokens.textPrimary }]}>
              透明 PNG 战报工坊 & 身体面板
            </Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 32 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800' },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 10 },
  tierRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardLabel: { fontSize: 13, fontWeight: '600' },
  tierName: { fontSize: 22, fontWeight: '800', marginTop: 4 },
  totalScore: { fontSize: 38, fontWeight: '800' },
  desc: { fontSize: 12, lineHeight: 18 },
  axesList: { gap: 12 },
  axisRow: { gap: 6 },
  axisHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  axisName: { fontSize: 14, fontWeight: '600' },
  axisScore: { fontSize: 14, fontWeight: '700' },
  track: { height: 8, borderRadius: 999, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 999 },
  placeholderRow: { flexDirection: 'row', gap: 10 },
  placeholderCard: { flex: 1, borderRadius: 14, borderWidth: 1, padding: 12, gap: 4 },
  placeholderTag: { fontSize: 11, fontWeight: '700' },
  placeholderTitle: { fontSize: 13, fontWeight: '600', lineHeight: 18 },
});
