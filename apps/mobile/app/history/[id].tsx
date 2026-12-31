import React, { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { decodePolyline } from '@forgestride/science-engine';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '@/components/ScreenHeader';
import { SPORT_SUBTYPE_LABELS_ZH, formatLocalDateTimeInput } from '@/features/cardio/cardio-import';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { QUERY_KEYS } from '@/services/query-client';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

export default function HistoryDetailScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const { tokens } = useTheme();
  const queryClient = useQueryClient();
  const runtime = getAppRuntime();
  const dedupToast = useSyncStore((s) => s.dedupToast);
  const clearDedupToast = useSyncStore((s) => s.clearDedupToast);

  const undoInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sessionId = params.id ?? '';

  const detailQuery = useQuery({
    queryKey: QUERY_KEYS.sessionDetail(sessionId),
    enabled: Boolean(runtime && sessionId),
    queryFn: async () => {
      if (!runtime) throw new Error('未初始化客户端');
      return runtime.apiClient.getSession(sessionId);
    },
  });

  const session = detailQuery.data;

  const polylineStats = useMemo(() => {
    const encoded = session?.cardioMetrics?.routePolyline;
    if (!encoded) return null;
    try {
      const pts = decodePolyline(encoded);
      if (pts.length === 0) return null;
      const lats = pts.map((p) => p.lat);
      const lons = pts.map((p) => p.lon);
      const formatLat = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? 'N' : 'S'}`;
      const formatLon = (v: number) => `${Math.abs(v).toFixed(4)}°${v >= 0 ? 'E' : 'W'}`;
      return {
        pointCount: pts.length,
        byteLength: encoded.length,
        latRange: `${formatLat(Math.min(...lats))}–${formatLat(Math.max(...lats))}`,
        lonRange: `${formatLon(Math.min(...lons))}–${formatLon(Math.max(...lons))}`,
      };
    } catch {
      return null;
    }
  }, [session?.cardioMetrics?.routePolyline]);

  const formattedStartedAt = useMemo(() => {
    if (!session?.startedAt) return '';
    const parsed = new Date(session.startedAt);
    return Number.isFinite(parsed.getTime())
      ? formatLocalDateTimeInput(parsed).replace('T', ' ')
      : session.startedAt.slice(0, 16).replace('T', ' ');
  }, [session?.startedAt]);

  const sortedStrengthSets = useMemo(
    () =>
      session?.strengthSets
        ? [...session.strengthSets].sort((a, b) => a.setIndex - b.setIndex)
        : [],
    [session?.strengthSets]
  );

  const isMergeToastMatch = Boolean(
    session &&
      dedupToast &&
      (dedupToast.sessionId === session.id || dedupToast.mergedIntoSessionId === session.id)
  );

  const handleSaveAsTemplate = async () => {
    if (!runtime || !session || saveInFlightRef.current || undoInFlightRef.current) return;
    saveInFlightRef.current = true;
    setActionBusy(true);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      const tpl = await runtime.apiClient.saveSessionAsTemplate(session.id, {
        name: `${session.title}（模板）`.slice(0, 120),
      });
      await queryClient.invalidateQueries({ queryKey: QUERY_KEYS.templates });
      setStatusMessage(`已保存为模板「${tpl.name}」`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存为模板失败');
    } finally {
      saveInFlightRef.current = false;
      setActionBusy(false);
    }
  };

  const handleUndoMerge = async () => {
    if (!runtime || !session || undoInFlightRef.current || saveInFlightRef.current) return;
    const initialToast = useSyncStore.getState().dedupToast;
    const matchedToast =
      initialToast &&
      (initialToast.sessionId === session.id || initialToast.mergedIntoSessionId === session.id)
        ? {
            sessionId: initialToast.sessionId,
            mergedIntoSessionId: initialToast.mergedIntoSessionId,
          }
        : null;
    undoInFlightRef.current = true;
    setActionBusy(true);
    setErrorMsg(null);
    setStatusMessage(null);
    let undone = false;
    try {
      await runtime.syncEngine.undoMerge(session.id);
      undone = true;
      const currentToast = useSyncStore.getState().dedupToast;
      if (
        matchedToast &&
        currentToast &&
        currentToast.sessionId === matchedToast.sessionId &&
        currentToast.mergedIntoSessionId === matchedToast.mergedIntoSessionId
      ) {
        clearDedupToast();
      }
      setStatusMessage('已撤销合并并保留两条独立有氧记录。');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '撤销合并失败');
    } finally {
      undoInFlightRef.current = false;
      setActionBusy(false);
    }
    if (undone) {
      try {
        await detailQuery.refetch();
      } catch {
        // Undo succeeded; keep confirmation status and avoid misreporting as undo failure.
      }
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="训练详情" eyebrow="SESSION DETAIL" />
      <ScrollView contentContainerStyle={styles.container}>
        {detailQuery.isLoading ? (
          <Text style={[styles.empty, { color: tokens.textMuted }]}>正在加载训练详情…</Text>
        ) : !session ? (
          <Text style={[styles.empty, { color: tokens.textMuted }]}>
            {detailQuery.error instanceof Error
              ? detailQuery.error.message
              : '未找到该条训练记录。'}
          </Text>
        ) : (
          <>
            <View
              style={[
                styles.card,
                { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
              ]}
            >
              <Text style={[styles.title, { color: tokens.textPrimary }]}>{session.title}</Text>
              <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
                {formattedStartedAt} ·{' '}
                {Math.round(session.durationSec / 60)} min · {session.loadAu.toFixed(2)} AU ·{' '}
                {session.sessionType === 'cardio' && session.sportSubtype
                  ? SPORT_SUBTYPE_LABELS_ZH[session.sportSubtype]
                  : '力量训练'}
              </Text>
              {session.notes ? (
                <Text style={[styles.notes, { color: tokens.textSecondary }]}>{session.notes}</Text>
              ) : null}
            </View>

            {session.mergedIntoSessionId ? (
              <View
                style={[
                  styles.mergeBox,
                  {
                    backgroundColor: `${tokens.semanticCaution}1A`,
                    borderColor: tokens.semanticCaution,
                  },
                ]}
              >
                <Text style={[styles.mergeText, { color: tokens.semanticCaution }]}>
                  此记录已智能合并至主记录（ID: {session.mergedIntoSessionId.slice(0, 8)}…）
                </Text>
                <Pressable
                  onPress={() => void handleUndoMerge()}
                  disabled={actionBusy}
                  style={[styles.actionBtn, { backgroundColor: tokens.semanticCaution }]}
                >
                  <Text style={[styles.actionBtnText, { color: getContrastTextOn(tokens.semanticCaution) }]}>
                    {actionBusy ? '处理中…' : '撤销合并/保留两条'}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {session.sessionType === 'strength' ? (
              <View
                style={[
                  styles.card,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
                  力量组明细（{session.strengthSets.length} 组）
                </Text>
                {sortedStrengthSets.map((s) => {
                  const exRef = s.exerciseSlug ?? s.exerciseId;
                  return (
                    <Pressable
                      key={s.id}
                      onPress={() =>
                        router.push(`/insights/exercise/${encodeURIComponent(exRef)}`)
                      }
                      style={[styles.setRow, { borderBottomColor: tokens.borderSubtle, minHeight: 44, justifyContent: 'center' }]}
                    >
                      <Text style={[styles.setExercise, { color: tokens.textPrimary }]} numberOfLines={1}>
                        {s.exerciseNameZh ?? s.exerciseSlug ?? s.exerciseId.slice(0, 8)} #{s.setIndex} →
                      </Text>
                      <Text style={[styles.setMetric, tabularNumsStyle, { color: tokens.textSecondary }]}>
                        {s.weightInputKg}kg (有效 {s.weightEffectiveKg}) × {s.reps}
                        {s.e1rmKg ? ` · e1RM ${s.e1rmKg}` : ''}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => void handleSaveAsTemplate()}
                  disabled={actionBusy}
                  style={[styles.actionBtn, { backgroundColor: tokens.brandAccent }]}
                >
                  <Text style={[styles.actionBtnText, { color: tokens.brandAccentText }]}>
                    {actionBusy ? '处理中…' : '保存为模板'}
                  </Text>
                </Pressable>
              </View>
            ) : session.cardioMetrics ? (
              <View
                style={[
                  styles.card,
                  { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
                ]}
              >
                <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>有氧指标</Text>
                <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  距离：
                  {session.cardioMetrics.distanceM !== null
                    ? `${(session.cardioMetrics.distanceM / 1000).toFixed(2)} km`
                    : '—'}{' '}
                  · 爬升：
                  {session.cardioMetrics.elevationGainM !== null
                    ? `${Math.round(session.cardioMetrics.elevationGainM)} m`
                    : '—'}
                </Text>
                <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  平均心率：{session.cardioMetrics.avgHr ?? '—'} bpm · 最大心率：
                  {session.cardioMetrics.maxHr ?? '—'} bpm
                </Text>
                <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  TRIMP：{session.cardioMetrics.trimpScore?.toFixed(2) ?? '—'} · 效率因子 EF：
                  {session.cardioMetrics.efficiencyFactor?.toFixed(3) ?? '—'} · VDOT：
                  {session.cardioMetrics.estimatedVdot?.toFixed(1) ?? '—'}
                </Text>
                {polylineStats ? (
                  <View style={[styles.polyBox, { backgroundColor: tokens.bgElevated }]}>
                    <Text style={[styles.polyTitle, { color: tokens.semanticCardioText }]}>
                      简化 GPS 轨迹摘要（Polyline）
                    </Text>
                    <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
                      {polylineStats.pointCount} 个采样点 · {polylineStats.byteLength} 字节
                    </Text>
                    <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textMuted }]}>
                      范围：{polylineStats.latRange}, {polylineStats.lonRange}
                    </Text>
                  </View>
                ) : null}
                {isMergeToastMatch && !session.mergedIntoSessionId ? (
                  <Pressable
                    onPress={() => void handleUndoMerge()}
                    disabled={actionBusy}
                    style={[styles.secondaryBtn, { borderColor: tokens.borderSubtle }]}
                  >
                    <Text style={[styles.secondaryBtnText, { color: tokens.textSecondary }]}>
                      {actionBusy ? '处理中…' : '撤销合并/保留两条'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            {statusMessage ? (
              <Text style={[styles.statusMsg, { color: tokens.brandAccent }]}>{statusMessage}</Text>
            ) : null}
            {errorMsg ? (
              <Text style={[styles.errMsg, { color: tokens.semanticDanger }]}>{errorMsg}</Text>
            ) : null}

            <Pressable
              onPress={() =>
                router.push(
                  `/poster/studio?type=${session.sessionType === 'cardio' ? 'cardio_session' : 'strength_session'}&sessionId=${encodeURIComponent(session.id)}`
                )
              }
              style={[styles.secondaryBtn, { borderColor: tokens.brandAccent }]}
            >
              <Text style={[styles.secondaryBtnText, { color: tokens.brandAccent }]}>
                生成战报海报 →
              </Text>
            </Pressable>

            <Pressable
              onPress={() => router.back()}
              style={[styles.secondaryBtn, { borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>返回列表</Text>
            </Pressable>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 40 },
  empty: { textAlign: 'center', fontSize: 13, paddingVertical: 32 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 10 },
  title: { fontSize: 20, fontWeight: '800' },
  meta: { fontSize: 13, lineHeight: 19 },
  notes: { fontSize: 13, lineHeight: 19, marginTop: 4 },
  mergeBox: { borderRadius: 14, borderWidth: 1, padding: 14, gap: 10 },
  mergeText: { fontSize: 13, fontWeight: '700' },
  sectionTitle: { fontSize: 16, fontWeight: '800' },
  setRow: { borderBottomWidth: 1, paddingVertical: 8, gap: 2 },
  setExercise: { fontSize: 14, fontWeight: '700' },
  setMetric: { fontSize: 12 },
  polyBox: { borderRadius: 10, padding: 12, gap: 3, marginTop: 4 },
  polyTitle: { fontSize: 12, fontWeight: '700' },
  actionBtn: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  actionBtnText: { fontSize: 14, fontWeight: '800' },
  secondaryBtn: {
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { fontSize: 13, fontWeight: '600' },
  statusMsg: { fontSize: 13, fontWeight: '700' },
  errMsg: { fontSize: 13, fontWeight: '700' },
});
