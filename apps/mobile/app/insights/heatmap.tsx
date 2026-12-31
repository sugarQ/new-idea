import React, { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import type { HeatmapView, MuscleId, MuscleVolumeItem } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { MuscleDetailDrawer } from '@/components/MuscleDetailDrawer';
import { MuscleHeatmapSvg } from '@/components/MuscleHeatmapSvg';
import { ScreenHeader } from '@/components/ScreenHeader';
import { TraceabilityDrawer } from '@/components/TraceabilityDrawer';
import { WeeklyVolumeBars } from '@/components/WeeklyVolumeBars';
import { buildTraceabilityEntry } from '@/features/insights/traceability-catalog';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import {
  buildGoldenM6DemoBundle,
  buildMuscleDrawerModel,
} from '@/features/insights/view-models';
import { INSIGHTS_QUERY_KEYS } from '@/services/insights-api';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT } from '@/theme/tokens';

function shiftWeekIsoDate(weekOffset: number): string {
  if (weekOffset === 0) return 'current';
  const d = new Date();
  d.setDate(d.getDate() + weekOffset * 7);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function HeatmapScreen() {
  const { tokens } = useTheme();
  const insightsApi = useInsightsApi();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const [view, setView] = useState<HeatmapView>('combined');
  const [weekOffset, setWeekOffset] = useState<number>(0);
  const [selectedMuscleId, setSelectedMuscleId] = useState<MuscleId | null>(null);
  const [traceOpen, setTraceOpen] = useState(false);

  const demoBundle = useMemo(() => buildGoldenM6DemoBundle(), []);
  const weekParam = shiftWeekIsoDate(weekOffset);

  const todayQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.today(view),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getTodayInsights(view);
    },
  });

  const volumeQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.muscleVolume(weekParam),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getMuscleVolume(weekParam);
    },
  });

  const isDemo = !todayQuery.data || !volumeQuery.data;
  const recoveryByMuscle =
    todayQuery.data?.recoveryByMuscle ?? demoBundle.today[view].recoveryByMuscle;
  const volumeItems: ReadonlyArray<MuscleVolumeItem> =
    volumeQuery.data?.items ?? demoBundle.muscleVolume;

  const volumeMap = useMemo(() => {
    const map = new Map<MuscleId, MuscleVolumeItem>();
    for (const item of volumeItems) map.set(item.muscleId, item);
    return map;
  }, [volumeItems]);

  const drawerModel = useMemo(() => {
    if (!selectedMuscleId) return null;
    const recoveryItem = recoveryByMuscle[selectedMuscleId];
    if (!recoveryItem) return null;
    return buildMuscleDrawerModel(
      selectedMuscleId,
      recoveryItem,
      volumeMap.get(selectedMuscleId) ?? null
    );
  }, [selectedMuscleId, recoveryByMuscle, volumeMap]);

  const traceEntries = useMemo(
    () => [
      buildTraceabilityEntry('muscle_recovery'),
      buildTraceabilityEntry('weekly_volume'),
    ],
    []
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title="18 肌群热力图"
        eyebrow={isDemo ? demoBundle.labelZh : 'RECOVERY & VOLUME'}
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
          <MuscleHeatmapSvg
            recoveryByMuscle={recoveryByMuscle}
            view={view}
            onChangeView={setView}
            selectedMuscleId={selectedMuscleId}
            onSelectMuscle={setSelectedMuscleId}
            showChips
          />
        </View>

        <View style={styles.sectionHeader}>
          <View>
            <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
              每周有效组 vs MEV / MAV / MRV
            </Text>
            <Text style={[styles.sectionSub, { color: tokens.textSecondary }]}>
              {volumeQuery.data
                ? `${volumeQuery.data.weekStart} – ${volumeQuery.data.weekEnd}`
                : '示例周期（点击肌群查看 Top 3 贡献源）'}
            </Text>
          </View>
          <View style={styles.weekBtns}>
            <Pressable
              onPress={() => setWeekOffset((w) => Math.max(-12, w - 1))}
              style={[styles.weekBtn, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.weekBtnText, { color: tokens.textPrimary }]}>上周</Text>
            </Pressable>
            <Pressable
              onPress={() => setWeekOffset(0)}
              style={[
                styles.weekBtn,
                {
                  backgroundColor: weekOffset === 0 ? tokens.brandAccent : tokens.bgSurface,
                  borderColor: weekOffset === 0 ? tokens.brandAccent : tokens.borderSubtle,
                },
              ]}
            >
              <Text
                style={[
                  styles.weekBtnText,
                  { color: weekOffset === 0 ? tokens.brandAccentText : tokens.textPrimary },
                ]}
              >
                本周
              </Text>
            </Pressable>
          </View>
        </View>

        <WeeklyVolumeBars items={volumeItems} onSelectMuscle={setSelectedMuscleId} />
      </ScrollView>

      <MuscleDetailDrawer
        visible={selectedMuscleId !== null}
        onClose={() => setSelectedMuscleId(null)}
        model={drawerModel}
        view={view}
        onOpenTraceability={() => setTraceOpen(true)}
      />

      <TraceabilityDrawer
        visible={traceOpen}
        onClose={() => setTraceOpen(false)}
        entries={traceEntries}
        screen="heatmap"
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
  card: { borderRadius: 18, borderWidth: 1, padding: 14 },
  sectionHeader: { gap: 10 },
  sectionTitle: { fontSize: 17, fontWeight: '800' },
  sectionSub: { fontSize: 12, marginTop: 2 },
  weekBtns: { flexDirection: 'row', gap: 8 },
  weekBtn: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: 72,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
  },
  weekBtnText: { fontSize: 13, fontWeight: '700' },
});
