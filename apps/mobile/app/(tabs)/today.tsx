import React, { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MUSCLE_METADATA } from '@forgestride/science-engine';
import type { MuscleId } from '@forgestride/shared-types';
import { GOLDEN_DEMO } from '@/data/demoFixture';
import { useTheme } from '@/theme/ThemeProvider';
import { tabularNumsStyle } from '@/theme/tokens';

const FEATURED_MUSCLES: ReadonlyArray<MuscleId> = [
  'quads',
  'hamstrings',
  'glutes',
  'calves',
  'tibialis',
];

export default function TodayScreen() {
  const { tokens } = useTheme();
  const [traceOpen, setTraceOpen] = useState(false);

  const acwrColor =
    GOLDEN_DEMO.ewma.status === 'danger'
      ? tokens.semanticDanger
      : GOLDEN_DEMO.ewma.status === 'caution'
        ? tokens.semanticCaution
        : GOLDEN_DEMO.ewma.status === 'optimal'
          ? tokens.brandAccent
          : tokens.semanticCardio;

  const primaryWarning = GOLDEN_DEMO.warnings[0];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.headerRow}>
          <View>
            <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>
              FORGESTRIDE · W1 实时算法演示
            </Text>
            <Text style={[styles.title, { color: tokens.textPrimary }]}>今日状态</Text>
          </View>
          <Pressable
            onPress={() => setTraceOpen(true)}
            style={[
              styles.infoBtn,
              {
                backgroundColor: tokens.bgSurface,
                borderColor: tokens.borderSubtle,
              },
            ]}
          >
            <Text style={[styles.infoBtnText, { color: tokens.brandAccent }]}>i 算法依据</Text>
          </Pressable>
        </View>

        {/* ACWR Status Card */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.cardTopRow}>
            <Text style={[styles.cardLabel, { color: tokens.textSecondary }]}>
              双轨急慢性负荷比 (ACWR)
            </Text>
            <View style={[styles.badge, { backgroundColor: `${acwrColor}22` }]}>
              <Text style={[styles.badgeText, { color: acwrColor }]}>
                {GOLDEN_DEMO.ewma.status === 'caution' ? '警戒区' : GOLDEN_DEMO.ewma.status}
              </Text>
            </View>
          </View>
          <Text style={[styles.bigMetric, tabularNumsStyle, { color: tokens.textPrimary }]}>
            {GOLDEN_DEMO.ewma.rawAcwr.toFixed(2)}
          </Text>
          <Text style={[styles.hint, { color: tokens.textSecondary }]}>
            ATL 7d {GOLDEN_DEMO.ewma.atl.toFixed(1)} · CTL 28d {GOLDEN_DEMO.ewma.ctl.toFixed(1)} ·
            周三力量 {GOLDEN_DEMO.strLoad.value.toFixed(1)} AU · 周四节奏跑{' '}
            {GOLDEN_DEMO.cardioLoad.value.toFixed(1)} AU
          </Text>
        </View>

        {/* Active Interference Alert */}
        {primaryWarning ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: `${tokens.semanticDanger}14`,
                borderColor: `${tokens.semanticDanger}55`,
              },
            ]}
          >
            <Text style={[styles.warningRule, { color: tokens.semanticDanger }]}>
              {primaryWarning.ruleId} · 干扰预警
            </Text>
            <Text style={[styles.warningTitle, { color: tokens.textPrimary }]}>
              {primaryWarning.titleZh}
            </Text>
            <Text style={[styles.warningBody, { color: tokens.textSecondary }]}>
              {primaryWarning.adviceZh}
            </Text>
          </View>
        ) : null}

        {/* Muscle Recovery Snapshot */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.cardLabel, { color: tokens.textSecondary }]}>
            重点肌群恢复度（周四 10km 跑后即时）
          </Text>
          <View style={styles.muscleList}>
            {FEATURED_MUSCLES.map((muscleId) => {
              const item = GOLDEN_DEMO.recovery[muscleId];
              const meta = MUSCLE_METADATA[muscleId];
              const barColor =
                tokens.mode === 'dark' ? item.band.colorDark : item.band.colorLight;
              return (
                <View key={muscleId} style={styles.muscleRow}>
                  <View style={styles.muscleHeader}>
                    <Text style={[styles.muscleName, { color: tokens.textPrimary }]}>
                      {meta.nameZh}
                    </Text>
                    <Text style={[styles.musclePct, tabularNumsStyle, { color: barColor }]}>
                      {Math.round(item.recoveryPct)}% · {item.band.labelZh}
                    </Text>
                  </View>
                  <View style={[styles.track, { backgroundColor: tokens.bgElevated }]}>
                    <View
                      style={[
                        styles.fill,
                        { width: `${Math.max(4, item.recoveryPct)}%`, backgroundColor: barColor },
                      ]}
                    />
                  </View>
                </View>
              );
            })}
          </View>
        </View>
      </ScrollView>

      {/* Traceability Drawer Modal */}
      <Modal
        visible={traceOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setTraceOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalSheet,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>
              科学算法依据（实时溯源）
            </Text>
            <Text style={[styles.formulaTitle, { color: tokens.brandAccent }]}>
              {GOLDEN_DEMO.strLoad.formulaId}
            </Text>
            <Text style={[styles.formulaText, { color: tokens.textSecondary }]}>
              {GOLDEN_DEMO.strLoad.formulaText}
            </Text>
            <Text style={[styles.breakdownLine, tabularNumsStyle, { color: tokens.textPrimary }]}>
              代入：时长 {GOLDEN_DEMO.strLoad.breakdown.durationMin}min × RPE{' '}
              {GOLDEN_DEMO.strLoad.breakdown.effectiveSessionRpe} × 0.10 + 有效组{' '}
              {GOLDEN_DEMO.strLoad.breakdown.totalEffectiveSets.toFixed(2)} × 3.2 ={' '}
              {GOLDEN_DEMO.strLoad.value.toFixed(2)} AU
            </Text>

            <View style={[styles.divider, { backgroundColor: tokens.borderSubtle }]} />

            <Text style={[styles.formulaTitle, { color: tokens.semanticCardio }]}>
              {GOLDEN_DEMO.cardioLoad.formulaId}（可信度：{GOLDEN_DEMO.cardioLoad.confidence}）
            </Text>
            <Text style={[styles.formulaText, { color: tokens.textSecondary }]}>
              {GOLDEN_DEMO.cardioLoad.formulaText}
            </Text>
            <Text style={[styles.breakdownLine, tabularNumsStyle, { color: tokens.textPrimary }]}>
              代入：HRR {(GOLDEN_DEMO.cardioLoad.breakdown.hrr ?? 0).toFixed(4)} → TRIMP{' '}
              {(GOLDEN_DEMO.cardioLoad.breakdown.trimpScore ?? 0).toFixed(2)} ×{' '}
              {GOLDEN_DEMO.cardioLoad.breakdown.cSex} = {GOLDEN_DEMO.cardioLoad.value.toFixed(2)} AU
            </Text>

            <Pressable
              onPress={() => setTraceOpen(false)}
              style={[styles.closeBtn, { backgroundColor: tokens.brandAccent }]}
            >
              <Text style={[styles.closeBtnText, { color: tokens.brandAccentText }]}>知道了</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 32 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800', marginTop: 2 },
  infoBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    minHeight: 36,
    justifyContent: 'center',
  },
  infoBtnText: { fontSize: 12, fontWeight: '700' },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 8 },
  cardTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  cardLabel: { fontSize: 13, fontWeight: '600' },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  bigMetric: { fontSize: 44, fontWeight: '800', lineHeight: 50 },
  hint: { fontSize: 12, lineHeight: 18 },
  warningRule: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  warningTitle: { fontSize: 16, fontWeight: '700' },
  warningBody: { fontSize: 13, lineHeight: 19 },
  muscleList: { gap: 12, marginTop: 4 },
  muscleRow: { gap: 6 },
  muscleHeader: { flexDirection: 'row', justifyContent: 'space-between' },
  muscleName: { fontSize: 14, fontWeight: '600' },
  musclePct: { fontSize: 13, fontWeight: '700' },
  track: { height: 8, borderRadius: 999, overflow: 'hidden' },
  fill: { height: '100%', borderRadius: 999 },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.65)',
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: 1,
    padding: 20,
    gap: 10,
    paddingBottom: 34,
  },
  modalTitle: { fontSize: 18, fontWeight: '800', marginBottom: 4 },
  formulaTitle: { fontSize: 12, fontWeight: '700' },
  formulaText: { fontSize: 12, fontFamily: 'Courier' },
  breakdownLine: { fontSize: 13, lineHeight: 19 },
  divider: { height: 1, marginVertical: 6 },
  closeBtn: {
    marginTop: 12,
    borderRadius: 12,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeBtnText: { fontSize: 15, fontWeight: '700' },
});
