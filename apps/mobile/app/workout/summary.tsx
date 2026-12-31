import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { MUSCLE_METADATA } from '@forgestride/science-engine';
import type { MuscleId } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SEED_EXERCISES } from '@/data/demoFixture';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { exportStrengthWorkoutToHealthKit } from '@/features/workout/healthkit-export';
import { ApiClientError } from '@/services/api-client';
import { buildExerciseLookupMap } from '@/services/exercise-search';
import { getLocalHealthKitExportedAt } from '@/services/healthkit-adapter';
import { useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

const PR_TYPE_LABELS: Readonly<Record<string, string>> = {
  e1rm: '预估 1RM 新纪录',
  max_weight: '最大负重新纪录',
  session_volume: '单次容量新纪录',
};

export default function WorkoutSummaryScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const summary = useActiveWorkoutStore((s) => s.lastCompletedSummary);
  const togglePosterPrHighlight = useActiveWorkoutStore((s) => s.togglePosterPrHighlight);
  const markSummaryHealthKitExported = useActiveWorkoutStore((s) => s.markSummaryHealthKitExported);
  const user = useAuthStore((s) => s.user);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const pendingCount = useSyncStore((s) => s.pendingCount);
  const retryWaitCount = useSyncStore((s) => s.retryWaitCount);
  const deadLetterCount = useSyncStore((s) => s.deadLetterCount);

  const hkInFlightRef = useRef(false);
  const [hkStatus, setHkStatus] = useState<string | null>(null);
  const [hkIsError, setHkIsError] = useState(false);
  const [hkBusy, setHkBusy] = useState(false);

  const summaryClientId = summary?.sessionClientId?.trim() || null;
  useEffect(() => {
    setHkStatus(null);
    setHkIsError(false);
  }, [summaryClientId]);

  const runtime = getAppRuntime();
  const catalogMap = useMemo(() => {
    const catalog = runtime ? runtime.getExerciseCatalog() : SEED_EXERCISES;
    return buildExerciseLookupMap(catalog);
  }, [runtime]);

  if (!summary) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
        <ScreenHeader title="训练总结" />
        <View style={styles.emptyWrap}>
          <Text style={[styles.emptyText, { color: tokens.textSecondary }]}>
            暂无刚完成的训练摘要。
          </Text>
          <Pressable
            onPress={() => router.replace('/(tabs)/train')}
            style={[styles.primaryBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
              返回训练台
            </Text>
          </Pressable>
        </View>
      </SafeAreaView>
    );
  }

  const localExportedAt = runtime
    ? getLocalHealthKitExportedAt(runtime.db, summary.sessionClientId.trim())
    : null;
  const apiSyncedExportedAt = summary.healthkitExportedAt;
  const writeEnabled = Boolean(user?.healthkitWriteEnabled);

  const resolveExerciseName = (exerciseId: string): string => {
    const fromBreakdown = summary.setBreakdowns.find((b) => b.exerciseId === exerciseId)?.nameZh;
    if (fromBreakdown) return fromBreakdown;
    const fromCatalog = catalogMap.get(exerciseId)?.nameZh;
    return fromCatalog ?? exerciseId;
  };

  const fatigueEntries = (Object.entries(summary.fatigueByMuscle) as Array<[MuscleId, number]>)
    .filter(([, val]) => typeof val === 'number' && val > 0)
    .sort((a, b) => b[1] - a[1]);

  const handleEnableHealthKitWrite = async () => {
    if (hkInFlightRef.current || hkBusy) return;
    if (!user) {
      setHkIsError(true);
      setHkStatus('请先登录后再开启 Apple 健康回写设置。');
      return;
    }
    const targetClientId = summary.sessionClientId.trim();
    hkInFlightRef.current = true;
    setHkBusy(true);
    setHkStatus(null);
    setHkIsError(false);
    try {
      await updateProfile({ healthkitWriteEnabled: true });
      if (useActiveWorkoutStore.getState().lastCompletedSummary?.sessionClientId?.trim() === targetClientId) {
        setHkIsError(false);
        setHkStatus('已开启力量课回写权限，可点击下方按钮回写本次训练。');
      }
    } catch (err) {
      if (useActiveWorkoutStore.getState().lastCompletedSummary?.sessionClientId?.trim() === targetClientId) {
        setHkIsError(true);
        setHkStatus(err instanceof Error ? err.message : '开启回写设置失败');
      }
    } finally {
      hkInFlightRef.current = false;
      setHkBusy(false);
    }
  };

  const handleExportHealthKit = async () => {
    if (hkInFlightRef.current || hkBusy || apiSyncedExportedAt !== null) return;
    if (!runtime) {
      setHkIsError(true);
      setHkStatus('当前离线/模拟器环境不支持 HealthKit 回写。');
      return;
    }
    if (!writeEnabled) {
      setHkIsError(true);
      setHkStatus('尚未开启 Apple 健康力量回写开关，请先点击「开启回写授权」。');
      return;
    }
    const targetClientId = summary.sessionClientId.trim();
    hkInFlightRef.current = true;
    setHkBusy(true);
    setHkStatus(null);
    setHkIsError(false);
    try {
      const outcome = await exportStrengthWorkoutToHealthKit({
        db: runtime.db,
        apiClient: runtime.apiClient,
        healthKitAdapter: runtime.healthKitAdapter,
        workout: {
          sessionClientId: targetClientId,
          title: summary.title,
          startedAt: summary.startedAt,
          endedAt: summary.endedAt,
          durationSec: Math.round(summary.durationMin * 60),
          totalVolumeKg: summary.totalVolumeKg,
        },
      });
      if (outcome.status === 'synced') {
        markSummaryHealthKitExported(targetClientId, outcome.exportedAt);
      }
      if (useActiveWorkoutStore.getState().lastCompletedSummary?.sessionClientId?.trim() === targetClientId) {
        setHkIsError(false);
        setHkStatus(outcome.message);
      }
    } catch (err) {
      if (useActiveWorkoutStore.getState().lastCompletedSummary?.sessionClientId?.trim() !== targetClientId) {
        return;
      }
      const hasLocalExport = Boolean(
        localExportedAt || getLocalHealthKitExportedAt(runtime.db, targetClientId)
      );
      const isPermanentApiError =
        err instanceof ApiClientError &&
        err.status >= 400 &&
        err.status < 500 &&
        err.status !== 408 &&
        err.status !== 425 &&
        err.status !== 429;
      setHkIsError(true);
      if (hasLocalExport && isPermanentApiError) {
        setHkStatus(`已写入 Apple 健康，但云端标记同步失败：${err.message}`);
      } else if (hasLocalExport) {
        setHkStatus('已写入 Apple 健康，但云端标记暂未同步（稍后重试不会重复写入）。');
      } else {
        setHkStatus(err instanceof Error ? err.message : '回写失败，请同步后再试');
      }
    } finally {
      hkInFlightRef.current = false;
      setHkBusy(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader
        title="训练结算"
        eyebrow="OPTIMISTIC SUMMARY"
        onBack={() => router.replace('/(tabs)/train')}
      />
      <ScrollView contentContainerStyle={styles.container}>
        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sessionTitle, { color: tokens.textPrimary }]}>{summary.title}</Text>
          <Text style={[styles.metaLine, tabularNumsStyle, { color: tokens.textSecondary }]}>
            时长 {summary.durationMin.toFixed(1)} min · 完成 {summary.totalCompletedSets} 组 · 有效组{' '}
            {summary.totalEffectiveSets.toFixed(2)}
          </Text>
          <View style={styles.kpiRow}>
            <View style={styles.kpiCol}>
              <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>训练负荷</Text>
              <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.brandAccent }]}>
                {summary.loadAu.toFixed(2)} AU
              </Text>
            </View>
            <View style={styles.kpiCol}>
              <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>总有效容量</Text>
              <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                {summary.totalVolumeKg.toFixed(0)} kg
              </Text>
            </View>
          </View>
          <Text
            style={[
              styles.syncHint,
              {
                color:
                  deadLetterCount > 0
                    ? tokens.semanticDanger
                    : retryWaitCount > 0
                      ? tokens.semanticCaution
                      : tokens.textMuted,
              },
            ]}
          >
            {deadLetterCount > 0
              ? `同步失败 ${deadLetterCount} 条，请返回训练页同步队列查看错误或重试。`
              : retryWaitCount > 0
                ? `等待重试同步（重试队列 ${retryWaitCount} 条），网络恢复后自动校准服务器数据。`
                : pendingCount > 0
                  ? `已写入本地离线队列（待同步 ${pendingCount} 条），联网后自动校准服务器数据。`
                  : `已入队 ${summary.outboxMutationId.slice(0, 8)}… · 算法 ${summary.loadFormulaId}`}
          </Text>
        </View>

        {summary.prs.length > 0 ? (
          <View
            style={[
              styles.card,
              {
                backgroundColor: `${tokens.brandAccent}18`,
                borderColor: tokens.brandAccent,
              },
            ]}
          >
            <Text style={[styles.sectionTitle, { color: tokens.brandAccent }]}>
              PR 微成就（本地预判 {summary.prs.length} 项）
            </Text>
            {summary.prs.map((pr, idx) => (
              <Text
                key={`${pr.exerciseId}-${pr.recordType}-${idx}`}
                style={[styles.prLine, tabularNumsStyle, { color: tokens.textPrimary }]}
              >
                • {resolveExerciseName(pr.exerciseId)} · {PR_TYPE_LABELS[pr.recordType] ?? pr.recordType}：{pr.value.toFixed(2)} kg
              </Text>
            ))}
            <Pressable
              onPress={togglePosterPrHighlight}
              style={[
                styles.toggleBtn,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.toggleText, { color: tokens.textPrimary }]}>
                战报高亮 PR 角标：{summary.posterPrHighlightEnabled ? '已开启' : '已关闭'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>肌群即时疲劳分布</Text>
          {fatigueEntries.length === 0 ? (
            <Text style={[styles.metaLine, { color: tokens.textSecondary }]}>
              本次均为热身组或未匹配肌群权重。
            </Text>
          ) : (
            fatigueEntries.slice(0, 8).map(([muscleId, score]) => (
              <View key={muscleId} style={styles.fatigueRow}>
                <Text style={[styles.fatigueName, { color: tokens.textPrimary }]}>
                  {MUSCLE_METADATA[muscleId].nameZh}
                </Text>
                <View style={[styles.barTrack, { backgroundColor: tokens.bgElevated }]}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        width: `${Math.min(100, Math.max(4, score))}%`,
                        backgroundColor: tokens.brandAccent,
                      },
                    ]}
                  />
                </View>
                <Text style={[styles.fatigueVal, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  {score.toFixed(1)}
                </Text>
              </View>
            ))
          )}
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            Apple HealthKit 力量回写（可选）
          </Text>
          {!writeEnabled ? (
            <Text style={[styles.metaLine, { color: tokens.textSecondary }]}>
              默认关闭力量课回写。开启后仍仅在你手动点击确认时写入 Apple 健康。
            </Text>
          ) : null}
          {hkStatus ? (
            <Text
              style={[
                styles.metaLine,
                { color: hkIsError ? tokens.semanticDanger : tokens.semanticCardioText },
              ]}
            >
              {hkStatus}
            </Text>
          ) : null}
          {!writeEnabled && !apiSyncedExportedAt ? (
            <Pressable
              onPress={() => void handleEnableHealthKitWrite()}
              disabled={hkBusy}
              style={[
                styles.toggleBtn,
                { backgroundColor: tokens.bgElevated, borderColor: tokens.semanticCardioText },
              ]}
            >
              <Text style={[styles.toggleText, { color: tokens.semanticCardioText }]}>
                {hkBusy ? '开启中…' : '开启 Apple 健康力量回写授权'}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              onPress={() => void handleExportHealthKit()}
              disabled={hkBusy || apiSyncedExportedAt !== null}
              style={[
                styles.hkBtn,
                {
                  backgroundColor: apiSyncedExportedAt
                    ? tokens.bgElevated
                    : tokens.semanticCardio,
                },
              ]}
            >
              <Text
                style={[
                  styles.hkBtnText,
                  {
                    color: apiSyncedExportedAt
                      ? tokens.textMuted
                      : getContrastTextOn(tokens.semanticCardio),
                  },
                ]}
              >
                {apiSyncedExportedAt
                  ? '已回写 Apple 健康'
                  : localExportedAt
                    ? '重试同步云端回写标记'
                    : hkBusy
                      ? '回写中…'
                      : '确认回写至 Apple 健康'}
              </Text>
            </Pressable>
          )}
        </View>

        <Pressable
          onPress={() => router.push('/poster/studio?type=strength_session')}
          style={[
            styles.toggleBtn,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.brandAccent },
          ]}
        >
          <Text style={[styles.toggleText, { color: tokens.brandAccent }]}>
            生成本次训练战报海报 →
          </Text>
        </Pressable>

        <Pressable
          onPress={() => router.replace('/(tabs)/today')}
          style={[styles.primaryBtn, { backgroundColor: tokens.brandAccent }]}
        >
          <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
            完成并返回今日状态
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 40 },
  emptyWrap: { flex: 1, padding: 24, justifyContent: 'center', gap: 16 },
  emptyText: { textAlign: 'center', fontSize: 14 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 10 },
  sessionTitle: { fontSize: 20, fontWeight: '800' },
  metaLine: { fontSize: 13, lineHeight: 19 },
  kpiRow: { flexDirection: 'row', gap: 12, marginTop: 4 },
  kpiCol: { flex: 1, gap: 2 },
  kpiLabel: { fontSize: 11, fontWeight: '600' },
  kpiVal: { fontSize: 24, fontWeight: '800' },
  syncHint: { fontSize: 11, lineHeight: 16 },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  prLine: { fontSize: 13, fontWeight: '700' },
  toggleBtn: {
    minHeight: 44,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleText: { fontSize: 13, fontWeight: '700' },
  fatigueRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  fatigueName: { width: 78, fontSize: 13, fontWeight: '600' },
  barTrack: { flex: 1, height: 8, borderRadius: 999, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 999 },
  fatigueVal: { width: 42, textAlign: 'right', fontSize: 12 },
  hkBtn: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  hkBtnText: { fontSize: 14, fontWeight: '700' },
  primaryBtn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
});
