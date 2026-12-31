import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { HeatmapView, MuscleId } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MuscleDetailDrawer } from '@/components/MuscleDetailDrawer';
import { MuscleHeatmapSvg } from '@/components/MuscleHeatmapSvg';
import { TraceabilityDrawer } from '@/components/TraceabilityDrawer';
import { GOLDEN_DEMO } from '@/data/demoFixture';
import { buildTraceabilityEntry } from '@/features/insights/traceability-catalog';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import {
  buildGoldenM6DemoBundle,
  buildMuscleDrawerModel,
  buildSameDayDoubleTip,
  formatAcwrStatusLabel,
  sortInterferenceWarnings,
} from '@/features/insights/view-models';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { INSIGHTS_QUERY_KEYS } from '@/services/insights-api';
import { trackEvent } from '@/services/telemetry';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

export default function TodayScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const localPendingCardioCount = useSyncStore((s) => s.pendingNewCardioCount);
  const dismissPendingLocal = useSyncStore((s) => s.dismissPendingNewCardio);

  const [heatmapView, setHeatmapView] = useState<HeatmapView>('combined');
  const [selectedMuscleId, setSelectedMuscleId] = useState<MuscleId | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);
  const [dismissedServerCount, setDismissedServerCount] = useState<number>(0);

  const demoBundle = useMemo(() => buildGoldenM6DemoBundle(), []);

  const todayQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.today(heatmapView),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getTodayInsights(heatmapView);
    },
  });

  const isDemo = !todayQuery.data;
  const data = todayQuery.data ?? demoBundle.today[heatmapView];

  const acwrDisplay = formatAcwrStatusLabel(data.acwr);
  const acwrColor =
    acwrDisplay.tone === 'danger'
      ? tokens.semanticDanger
      : acwrDisplay.tone === 'caution'
        ? tokens.semanticCaution
        : acwrDisplay.tone === 'optimal'
          ? tokens.brandAccent
          : tokens.semanticCardioText;

  const sortedWarnings = useMemo(
    () => sortInterferenceWarnings(data.activeWarnings),
    [data.activeWarnings]
  );
  const sameDayTip = useMemo(() => buildSameDayDoubleTip(sortedWarnings), [sortedWarnings]);

  const warningTrackedRef = useRef<string>('');
  useEffect(() => {
    const first = sortedWarnings[0];
    if (!first) return;
    const key = `${data.localDate}:${first.ruleId}`;
    if (warningTrackedRef.current === key) return;
    warningTrackedRef.current = key;
    trackEvent({
      eventName: 'interference_warning_viewed',
      occurredAt: new Date().toISOString(),
      properties: {
        rule_id: first.ruleId,
        severity: first.severity,
        screen: 'today',
      },
    });
  }, [data.localDate, sortedWarnings]);

  const rawServerPending = data.pendingCardioCount ?? 0;
  useEffect(() => {
    if (rawServerPending < dismissedServerCount) {
      setDismissedServerCount(0);
    }
  }, [rawServerPending, dismissedServerCount]);

  const serverPendingUnread = Math.max(0, rawServerPending - dismissedServerCount);
  const pendingCardioDisplayCount = Math.max(localPendingCardioCount, serverPendingUnread);

  const handleDismissPendingCardio = () => {
    const runtime = getAppRuntime();
    if (runtime) {
      runtime.syncEngine.clearPendingNewCardio();
    } else {
      dismissPendingLocal();
    }
    setDismissedServerCount(data.pendingCardioCount ?? 0);
  };

  const selectedDrawerModel = useMemo(() => {
    if (!selectedMuscleId) return null;
    const recoveryItem = data.recoveryByMuscle[selectedMuscleId];
    if (!recoveryItem) return null;
    return buildMuscleDrawerModel(selectedMuscleId, recoveryItem, null);
  }, [selectedMuscleId, data.recoveryByMuscle]);

  const traceEntries = useMemo(
    () => [
      buildTraceabilityEntry('acwr', {
        breakdownLines: [
          `ATL 7d = ${data.acwr.atl.toFixed(2)} AU`,
          `CTL 28d = ${data.acwr.ctl.toFixed(2)} AU`,
          `原始 ACWR = ${data.acwr.rawAcwr.toFixed(2)} · 历史天数 = ${data.acwr.daysSinceFirstWorkout} 天`,
        ],
      }),
      buildTraceabilityEntry('load_au', {
        breakdownLines: isDemo
          ? [
              `演示力量课：${GOLDEN_DEMO.strLoad.value.toFixed(2)} AU（${GOLDEN_DEMO.strLoad.formulaId}）`,
              `演示节奏跑：${GOLDEN_DEMO.cardioLoad.value.toFixed(2)} AU（${GOLDEN_DEMO.cardioLoad.formulaId}）`,
            ]
          : [
              `本周力量负荷：${data.weeklySummary.strengthLoadAu.toFixed(1)} AU（${data.weeklySummary.strengthSessions} 次）`,
              `本周有氧负荷：${data.weeklySummary.cardioLoadAu.toFixed(1)} AU（${data.weeklySummary.cardioSessions} 次）`,
            ],
      }),
      buildTraceabilityEntry('muscle_recovery'),
    ],
    [data, isDemo]
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.headerRow}>
          <View style={styles.titleBlock}>
            <Text style={[styles.eyebrow, { color: tokens.textMuted }]}>
              {isDemo ? `FORGESTRIDE · ${demoBundle.labelZh}` : `FORGESTRIDE · ${data.localDate}`}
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

        {isDemo ? (
          <View
            style={[
              styles.demoBanner,
              { backgroundColor: `${tokens.semanticCardioText}16`, borderColor: `${tokens.semanticCardioText}44` },
            ]}
          >
            <Text style={[styles.demoBannerText, { color: tokens.semanticCardioText }]}>
              {isAuthenticated
                ? '当前离线或接口暂未返回，已切换至「算例 A 离线演示」数据供预览。'
                : '未登录预览模式：当前展示「算例 A 离线演示」科学算法结果。'}
            </Text>
          </View>
        ) : null}

        {/* F-30: Pending newly synced cardio notification card */}
        {pendingCardioDisplayCount > 0 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: `${tokens.semanticCardioText}16`,
                borderColor: tokens.semanticCardioText,
              },
            ]}
          >
            <Text style={[styles.pendingEyebrow, { color: tokens.semanticCardioText }]}>
              有氧自动同步提醒
            </Text>
            <Text style={[styles.pendingTitle, tabularNumsStyle, { color: tokens.textPrimary }]}>
              已同步 {pendingCardioDisplayCount} 条有氧训练
            </Text>
            <Text style={[styles.hint, { color: tokens.textSecondary }]}>
              已自动完成心率负荷与肌群冲击估算，点击查看历史详情或更新热力图。
            </Text>
            <View style={styles.pendingActions}>
              <Pressable
                onPress={() => router.push('/history')}
                style={[styles.pendingPrimaryBtn, { backgroundColor: tokens.brandAccent }]}
              >
                <Text style={[styles.pendingPrimaryText, { color: tokens.brandAccentText }]}>
                  查看记录
                </Text>
              </Pressable>
              <Pressable
                onPress={handleDismissPendingCardio}
                style={[
                  styles.pendingSecondaryBtn,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.pendingSecondaryText, { color: tokens.textSecondary }]}>
                  知道了
                </Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Quick Actions */}
        <View style={styles.quickRow}>
          <Pressable
            onPress={() => router.push('/workout/live')}
            style={[styles.quickPrimary, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.quickPrimaryText, { color: tokens.brandAccentText }]}>
              快速开始力量训练
            </Text>
          </Pressable>
          <Pressable
            onPress={() => router.push('/poster/studio?type=hybrid_recap')}
            style={[
              styles.quickSecondary,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.quickSecondaryText, { color: tokens.textPrimary }]}>
              战报海报
            </Text>
          </Pressable>
        </View>

        {/* ACWR Status Card */}
        <Pressable
          onPress={() => router.push('/insights/load')}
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
              <Text style={[styles.badgeText, { color: acwrColor }]}>{acwrDisplay.labelZh}</Text>
            </View>
          </View>
          <Text style={[styles.bigMetric, tabularNumsStyle, { color: tokens.textPrimary }]}>
            {acwrDisplay.valueText}
          </Text>
          <Text style={[styles.hint, tabularNumsStyle, { color: tokens.textSecondary }]}>
            ATL 7d {data.acwr.atl.toFixed(1)} · CTL 28d {data.acwr.ctl.toFixed(1)} · 本周力量{' '}
            {data.weeklySummary.strengthLoadAu.toFixed(1)} AU · 有氧{' '}
            {data.weeklySummary.cardioLoadAu.toFixed(1)} AU
          </Text>
          <Text style={[styles.linkHint, { color: tokens.brandAccent }]}>
            查看 7d / 28d / 90d 双轨负荷曲线 →
          </Text>
        </Pressable>

        {/* Interference Warnings (INT_01 - INT_05) */}
        {sortedWarnings.map((warning, idx) => {
          const warnColor =
            warning.severity === 'danger'
              ? tokens.semanticDanger
              : warning.severity === 'caution'
                ? tokens.semanticCaution
                : tokens.semanticCardioText;
          return (
            <View
              key={`${warning.ruleId}-${idx}`}
              style={[
                styles.card,
                {
                  backgroundColor: `${warnColor}14`,
                  borderColor: `${warnColor}55`,
                },
              ]}
            >
              <Text style={[styles.warningRule, { color: warnColor }]}>
                {warning.ruleId} ·{' '}
                {warning.severity === 'danger'
                  ? '高危干扰预警'
                  : warning.severity === 'caution'
                    ? '警戒提示'
                    : '排课建议'}
              </Text>
              <Text style={[styles.warningTitle, { color: tokens.textPrimary }]}>
                {warning.titleZh}
              </Text>
              <Text style={[styles.warningBody, { color: tokens.textSecondary }]}>
                {warning.adviceZh}
              </Text>
            </View>
          );
        })}

        {sameDayTip ? (
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.semanticCardioText },
            ]}
          >
            <Text style={[styles.warningRule, { color: tokens.semanticCardioText }]}>
              INT_05 · 同日双练执行指南
            </Text>
            <Text style={[styles.warningBody, { color: tokens.textPrimary }]}>
              {sameDayTip.spacingText}
            </Text>
            <Text style={[styles.warningBody, { color: tokens.textSecondary }]}>
              {sameDayTip.nutritionText}
            </Text>
          </View>
        ) : null}

        {/* Compact 18-Muscle Anatomical Heatmap */}
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <View style={styles.cardTopRow}>
            <Text style={[styles.cardLabel, { color: tokens.textSecondary }]}>
              18 肌群恢复热力图（点击查看详情）
            </Text>
            <Pressable
              onPress={() => router.push('/insights/heatmap')}
              style={styles.inlineLinkBtn}
            >
              <Text style={[styles.inlineLinkText, { color: tokens.brandAccent }]}>
                展开容量 →
              </Text>
            </Pressable>
          </View>
          <MuscleHeatmapSvg
            recoveryByMuscle={data.recoveryByMuscle}
            view={heatmapView}
            onChangeView={setHeatmapView}
            selectedMuscleId={selectedMuscleId}
            onSelectMuscle={setSelectedMuscleId}
            compact
            showChips={false}
          />
        </View>
      </ScrollView>

      <MuscleDetailDrawer
        visible={selectedMuscleId !== null}
        onClose={() => setSelectedMuscleId(null)}
        model={selectedDrawerModel}
        view={heatmapView}
        onOpenTraceability={() => setTraceOpen(true)}
      />

      <TraceabilityDrawer
        visible={traceOpen}
        onClose={() => setTraceOpen(false)}
        entries={traceEntries}
        screen="today"
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 36 },
  headerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10 },
  titleBlock: { flex: 1 },
  eyebrow: { fontSize: 11, fontWeight: '600', letterSpacing: 1 },
  title: { fontSize: 28, fontWeight: '800', marginTop: 2 },
  infoBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: MIN_TOUCH_TARGET_PT,
    justifyContent: 'center',
  },
  infoBtnText: { fontSize: 12, fontWeight: '700' },
  demoBanner: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  demoBannerText: { fontSize: 12, fontWeight: '600', lineHeight: 17 },
  card: { borderRadius: 18, borderWidth: 1, padding: 16, gap: 8 },
  pendingEyebrow: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  pendingTitle: { fontSize: 18, fontWeight: '800' },
  pendingActions: { flexDirection: 'row', gap: 8, marginTop: 4 },
  pendingPrimaryBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pendingPrimaryText: { fontSize: 13, fontWeight: '800' },
  pendingSecondaryBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: 86,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  pendingSecondaryText: { fontSize: 13, fontWeight: '700' },
  quickRow: { flexDirection: 'row', gap: 10 },
  quickPrimary: {
    flex: 1.4,
    minHeight: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickPrimaryText: { fontSize: 14, fontWeight: '800' },
  quickSecondary: {
    flex: 0.8,
    minHeight: 46,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  quickSecondaryText: { fontSize: 13, fontWeight: '700' },
  cardTopRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  cardLabel: { fontSize: 13, fontWeight: '600', flex: 1 },
  badge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  badgeText: { fontSize: 12, fontWeight: '700' },
  bigMetric: { fontSize: 42, fontWeight: '800', lineHeight: 48 },
  hint: { fontSize: 12, lineHeight: 18 },
  linkHint: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  warningRule: { fontSize: 11, fontWeight: '700', letterSpacing: 0.6 },
  warningTitle: { fontSize: 16, fontWeight: '700' },
  warningBody: { fontSize: 13, lineHeight: 19 },
  inlineLinkBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: MIN_TOUCH_TARGET_PT,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  inlineLinkText: { fontSize: 12, fontWeight: '700' },
});
