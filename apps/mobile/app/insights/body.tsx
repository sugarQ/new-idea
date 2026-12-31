import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProteinStatus } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { BodyLoadCorrelationChart } from '@/components/BodyLoadCorrelationChart';
import { ScreenHeader } from '@/components/ScreenHeader';
import { enqueueMutation } from '@/db/outbox';
import {
  PROTEIN_STATUS_LABELS_ZH,
  classifyProteinStatus,
  computeLeanMassKg,
  computeProteinTargetRange,
  computeWeight7dMovingAverage,
  correlateBodyWithWeeklyLoad,
  isValidIsoCalendarDate,
  mergeBodyLogPatch,
} from '@/features/body-nutrition/math';
import { useInsightsApi } from '@/features/insights/useInsightsApi';
import { buildGoldenM6DemoBundle } from '@/features/insights/view-models';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { ApiClientError } from '@/services/api-client';
import { defaultCryptoAdapter } from '@/services/crypto-adapter';
import {
  INSIGHTS_QUERY_KEYS,
  type BodyLogsRange,
} from '@/services/insights-api';
import { trackEvent } from '@/services/telemetry';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

const RANGE_OPTIONS: ReadonlyArray<{ id: BodyLogsRange; label: string }> = [
  { id: '30d', label: '30天' },
  { id: '90d', label: '90天' },
  { id: '1y', label: '1年' },
];

function getLocalTodayIso(timeZone?: string | null): string {
  const now = new Date();
  if (timeZone) {
    try {
      const formatted = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(now);
      if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) {
        return formatted;
      }
    } catch {
      // Fall back to device local calendar date.
    }
  }
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isTransientSyncError(err: unknown): boolean {
  if (err instanceof ApiClientError) {
    return (
      err.isNetworkError ||
      err.isTimeout ||
      err.status === 0 ||
      err.status === 408 ||
      err.status === 425 ||
      err.status === 429 ||
      err.status >= 500
    );
  }
  return err instanceof TypeError;
}

export default function BodyNutritionScreen() {
  const { tokens } = useTheme();
  const queryClient = useQueryClient();
  const insightsApi = useInsightsApi();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const applyOutboxSummary = useSyncStore((s) => s.applyOutboxSummary);

  const todayIso = useMemo(() => getLocalTodayIso(user?.timezone), [user?.timezone]);
  const [range, setRange] = useState<BodyLogsRange>('90d');
  const [localDate, setLocalDate] = useState(todayIso);
  const [weightInput, setWeightInput] = useState('');
  const [bodyFatInput, setBodyFatInput] = useState('');
  const [proteinInput, setProteinInput] = useState('');
  const [manualProteinStatus, setManualProteinStatus] = useState<ProteinStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; isError: boolean } | null>(null);

  const demoBundle = useMemo(() => buildGoldenM6DemoBundle(), []);
  const targetGPerKg = user?.proteinTargetGPerKg ?? 1.8;

  const bodyQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.bodyLogs(range),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getBodyLogs(range);
    },
  });

  const loadQuery = useQuery({
    queryKey: INSIGHTS_QUERY_KEYS.loadSeries('90d'),
    enabled: Boolean(insightsApi && isAuthenticated),
    queryFn: async () => {
      if (!insightsApi) throw new Error('Insights API 不可用');
      return insightsApi.getLoadSeries('90d');
    },
  });

  const logsWithMa = useMemo(
    () => computeWeight7dMovingAverage(bodyQuery.data?.items ?? []),
    [bodyQuery.data?.items]
  );

  const latestLog = logsWithMa.length > 0 ? logsWithMa[logsWithMa.length - 1] : null;
  const existingForDate = useMemo(
    () => logsWithMa.find((item) => item.localDate === localDate) ?? null,
    [logsWithMa, localDate]
  );

  const referenceWeightKg =
    latestLog?.weightKg ?? user?.currentWeightKg ?? 75;
  const proteinRange = computeProteinTargetRange(referenceWeightKg, targetGPerKg);

  const parsedInputWeight = weightInput.trim() ? Number(weightInput.trim()) : null;
  const parsedInputFat = bodyFatInput.trim() ? Number(bodyFatInput.trim()) : null;
  const parsedInputProtein = proteinInput.trim() ? Number(proteinInput.trim()) : null;

  const previewWeight =
    parsedInputWeight !== null && Number.isFinite(parsedInputWeight) && parsedInputWeight > 0
      ? parsedInputWeight
      : (existingForDate?.weightKg ?? referenceWeightKg);
  const previewLeanMass = computeLeanMassKg(
    previewWeight,
    parsedInputFat !== null && Number.isFinite(parsedInputFat)
      ? parsedInputFat
      : existingForDate?.bodyFatPct
  );
  const previewProteinStatus =
    manualProteinStatus ??
    classifyProteinStatus(
      parsedInputProtein !== null && Number.isFinite(parsedInputProtein)
        ? parsedInputProtein
        : (existingForDate?.proteinGrams ?? null),
      previewWeight,
      targetGPerKg
    );

  const earliestLoadedDate = logsWithMa.length > 0 ? logsWithMa[0]!.localDate : null;
  const isBodyHistoryUnloaded = Boolean(isAuthenticated && !bodyQuery.data);
  const isDateOutsideLoadedWindow = Boolean(
    isAuthenticated &&
      bodyQuery.data &&
      isValidIsoCalendarDate(localDate.trim()) &&
      !existingForDate &&
      earliestLoadedDate &&
      localDate.trim() < earliestLoadedDate
  );

  const correlationLoadSeries = isAuthenticated
    ? (loadQuery.data?.series ?? [])
    : demoBundle.loadSeries;

  const correlationPoints = useMemo(
    () =>
      correlateBodyWithWeeklyLoad(
        isAuthenticated ? logsWithMa : [],
        correlationLoadSeries,
        targetGPerKg
      ),
    [isAuthenticated, logsWithMa, correlationLoadSeries, targetGPerKg]
  );

  const handleSave = async () => {
    const normalizedDate = localDate.trim();
    if (!isValidIsoCalendarDate(normalizedDate)) {
      setFeedback({ text: '请输入有效的公历日期（YYYY-MM-DD）', isError: true });
      return;
    }

    const patchWeight = weightInput.trim() ? Number(weightInput.trim()) : undefined;
    const patchFat = bodyFatInput.trim() ? Number(bodyFatInput.trim()) : undefined;
    const patchProtein = proteinInput.trim() ? Number(proteinInput.trim()) : undefined;

    if (
      patchWeight === undefined &&
      patchFat === undefined &&
      patchProtein === undefined &&
      manualProteinStatus === null
    ) {
      setFeedback({ text: '请至少填写体重、体脂率、蛋白质克数或选择蛋白质状态之一。', isError: true });
      return;
    }

    if (patchWeight !== undefined && (!Number.isFinite(patchWeight) || patchWeight <= 0 || patchWeight > 300)) {
      setFeedback({ text: '体重需在 0.1–300 kg 之间', isError: true });
      return;
    }
    if (patchFat !== undefined && (!Number.isFinite(patchFat) || patchFat < 2 || patchFat > 70)) {
      setFeedback({ text: '体脂率需在 2–70% 之间', isError: true });
      return;
    }
    if (patchProtein !== undefined && (!Number.isFinite(patchProtein) || patchProtein < 0 || patchProtein > 600)) {
      setFeedback({ text: '蛋白质克数需在 0–600 g 之间', isError: true });
      return;
    }

    const mergedPayload = mergeBodyLogPatch(
      normalizedDate,
      existingForDate,
      {
        ...(patchWeight !== undefined ? { weightKg: patchWeight } : {}),
        ...(patchFat !== undefined ? { bodyFatPct: patchFat } : {}),
        ...(patchProtein !== undefined ? { proteinGrams: Math.round(patchProtein) } : {}),
        ...(manualProteinStatus !== null ? { proteinStatus: manualProteinStatus } : {}),
        source: 'manual',
      },
      targetGPerKg
    );

    setSaving(true);
    setFeedback(null);
    const clientUpdatedAt = new Date().toISOString();

    try {
      if (insightsApi && isAuthenticated) {
        await insightsApi.upsertBodyLog(mergedPayload.localDate, {
          ...mergedPayload,
          clientUpdatedAt,
        });
        await queryClient.invalidateQueries({ queryKey: ['insights', 'bodyLogs'] });
        setFeedback({
          text: isBodyHistoryUnloaded
            ? `已同步 ${mergedPayload.localDate}（历史记录未加载，未填写字段可能已被覆盖为 null）`
            : `已同步 ${mergedPayload.localDate} 身体与蛋白质记录`,
          isError: false,
        });
      } else {
        const runtime = getAppRuntime();
        if (!runtime) {
          throw new Error('请登录后保存身体与营养记录');
        }
        enqueueMutation(runtime.db, {
          mutationId: defaultCryptoAdapter.randomUuid(),
          kind: 'upsert_body_log',
          entityClientId: `body:${mergedPayload.localDate}`,
          payload: mergedPayload,
          clientUpdatedAt,
        });
        applyOutboxSummary(runtime.syncEngine.getSummary(), false);
        setFeedback({
          text: isBodyHistoryUnloaded
            ? '历史记录尚未加载完成，本次提交可能覆盖同日未填写字段；已写入本地离线队列，联网后自动同步。'
            : '已写入本地离线队列，联网后自动同步',
          isError: false,
        });
      }

      trackEvent({
        eventName: 'body_nutrition_logged',
        occurredAt: clientUpdatedAt,
        properties: {
          has_weight: mergedPayload.weightKg !== undefined,
          has_body_fat: mergedPayload.bodyFatPct !== undefined,
          has_protein_grams: mergedPayload.proteinGrams !== undefined,
          ...(mergedPayload.proteinStatus ? { protein_status: mergedPayload.proteinStatus } : {}),
          source: 'manual',
        },
      });
      setWeightInput('');
      setBodyFatInput('');
      setProteinInput('');
      setManualProteinStatus(null);
    } catch (err) {
      const runtime = getAppRuntime();
      if (runtime && isAuthenticated && isTransientSyncError(err)) {
        try {
          enqueueMutation(runtime.db, {
            mutationId: defaultCryptoAdapter.randomUuid(),
            kind: 'upsert_body_log',
            entityClientId: `body:${mergedPayload.localDate}`,
            payload: mergedPayload,
            clientUpdatedAt,
          });
          applyOutboxSummary(runtime.syncEngine.getSummary(), false);
          setFeedback({
            text: isBodyHistoryUnloaded
              ? '历史记录尚未加载完成，未填写字段可能覆盖同日已有记录；网络暂不可用，已缓存至离线队列等待重传。'
              : '网络暂不可用，已缓存至离线队列等待重传。',
            isError: false,
          });
          trackEvent({
            eventName: 'body_nutrition_logged',
            occurredAt: clientUpdatedAt,
            properties: {
              has_weight: mergedPayload.weightKg !== undefined,
              has_body_fat: mergedPayload.bodyFatPct !== undefined,
              has_protein_grams: mergedPayload.proteinGrams !== undefined,
              ...(mergedPayload.proteinStatus ? { protein_status: mergedPayload.proteinStatus } : {}),
              source: 'manual',
            },
          });
        } catch {
          setFeedback({
            text: err instanceof Error ? err.message : '保存身体记录失败',
            isError: true,
          });
        }
      } else {
        setFeedback({
          text: err instanceof Error ? err.message : '保存身体记录失败',
          isError: true,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const proteinColor = (status: ProteinStatus | null) =>
    status === 'low'
      ? tokens.semanticDanger
      : status === 'high'
        ? tokens.semanticCardioText
        : status === 'target'
          ? tokens.brandAccent
          : tokens.textMuted;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="身体与蛋白质面板" eyebrow="BODY-LOGS & LOAD CORRELATION" />
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.kpiRow}>
          <View style={[styles.kpiCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>7日平均体重</Text>
            <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
              {latestLog?.weight7dMaKg !== null && latestLog?.weight7dMaKg !== undefined
                ? `${latestLog.weight7dMaKg.toFixed(2)}`
                : previewWeight.toFixed(1)}
              <Text style={[styles.kpiUnit, { color: tokens.textMuted }]}> kg</Text>
            </Text>
          </View>
          <View style={[styles.kpiCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>估算瘦体重</Text>
            <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.brandAccent }]}>
              {latestLog?.leanMassKg !== null && latestLog?.leanMassKg !== undefined
                ? `${latestLog.leanMassKg.toFixed(2)}`
                : previewLeanMass !== null
                  ? `${previewLeanMass.toFixed(2)}`
                  : '—'}
              <Text style={[styles.kpiUnit, { color: tokens.textMuted }]}> kg</Text>
            </Text>
          </View>
        </View>

        <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>
            蛋白质推荐目标（1.6–2.0 g/kg）
          </Text>
          <Text style={[styles.meta, tabularNumsStyle, { color: tokens.textSecondary }]}>
            基于 {referenceWeightKg.toFixed(1)} kg 体重：推荐范围 {proteinRange.minG}–{proteinRange.maxG} g/天（当前系数 {targetGPerKg.toFixed(1)} g/kg → {proteinRange.recommendedG} g）。
          </Text>
          {previewProteinStatus ? (
            <View
              style={[
                styles.statusBadge,
                {
                  backgroundColor: `${proteinColor(previewProteinStatus)}22`,
                  borderColor: `${proteinColor(previewProteinStatus)}44`,
                },
              ]}
            >
              <Text style={[styles.statusBadgeText, { color: proteinColor(previewProteinStatus) }]}>
                当前状态：{PROTEIN_STATUS_LABELS_ZH[previewProteinStatus]}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>记录今日身体与营养</Text>
          <Text style={[styles.hint, { color: tokens.textMuted }]}>
            仅填写要更新的项即可，系统自动保留该日其它已记录字段（避免 PUT 全量覆盖丢失）。
          </Text>

          <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>日期 (YYYY-MM-DD)</Text>
          <TextInput
            value={localDate}
            onChangeText={setLocalDate}
            placeholder="2026-11-05"
            placeholderTextColor={tokens.textMuted}
            style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
          />
          {isBodyHistoryUnloaded ? (
            <Text style={[styles.hint, { color: tokens.semanticCaution }]}>
              历史身体记录尚未加载完成：PUT 提交会将未填写字段覆盖为 null，建议等待加载完成或补齐同日其它字段后再保存。
            </Text>
          ) : null}
          {isDateOutsideLoadedWindow ? (
            <Text style={[styles.hint, { color: tokens.semanticCaution }]}>
              该日期不在当前已加载窗口（{range}）内，无法自动合并历史字段；保存将仅写入本次填写项。建议先切换至更长范围。
            </Text>
          ) : null}

          <View style={styles.inputRow}>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>体重 (kg)</Text>
              <TextInput
                value={weightInput}
                onChangeText={setWeightInput}
                keyboardType="decimal-pad"
                placeholder={existingForDate?.weightKg ? String(existingForDate.weightKg) : '75.0'}
                placeholderTextColor={tokens.textMuted}
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
            <View style={styles.inputCol}>
              <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>体脂率 (%)</Text>
              <TextInput
                value={bodyFatInput}
                onChangeText={setBodyFatInput}
                keyboardType="decimal-pad"
                placeholder={existingForDate?.bodyFatPct ? String(existingForDate.bodyFatPct) : '15.4'}
                placeholderTextColor={tokens.textMuted}
                style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
              />
            </View>
          </View>

          <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>蛋白质摄入 (g)</Text>
          <TextInput
            value={proteinInput}
            onChangeText={setProteinInput}
            keyboardType="number-pad"
            placeholder={existingForDate?.proteinGrams ? String(existingForDate.proteinGrams) : String(proteinRange.recommendedG)}
            placeholderTextColor={tokens.textMuted}
            style={[styles.input, tabularNumsStyle, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary }]}
          />

          <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>或快捷选择蛋白质状态</Text>
          <View style={styles.statusPicker}>
            {(['low', 'target', 'high'] as const).map((status) => {
              const active = manualProteinStatus === status;
              const col = proteinColor(status);
              return (
                <Pressable
                  key={status}
                  onPress={() => setManualProteinStatus(active ? null : status)}
                  style={[
                    styles.statusChip,
                    {
                      backgroundColor: active ? `${col}22` : tokens.bgElevated,
                      borderColor: active ? col : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text style={[styles.statusChipText, { color: active ? col : tokens.textSecondary }]}>
                    {PROTEIN_STATUS_LABELS_ZH[status]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {feedback ? (
            <Text style={[styles.feedback, { color: feedback.isError ? tokens.semanticDanger : tokens.brandAccent }]}>
              {feedback.text}
            </Text>
          ) : null}

          <Pressable
            onPress={() => void handleSave()}
            disabled={saving}
            style={[styles.saveBtn, { backgroundColor: tokens.brandAccent }]}
          >
            <Text style={[styles.saveBtnText, { color: tokens.brandAccentText }]}>
              {saving ? '保存中…' : '保存身体与蛋白质记录'}
            </Text>
          </Pressable>
        </View>

        <View style={styles.rangeRow}>
          {RANGE_OPTIONS.map((opt) => {
            const active = range === opt.id;
            return (
              <Pressable
                key={opt.id}
                onPress={() => setRange(opt.id)}
                style={[
                  styles.rangeChip,
                  {
                    backgroundColor: active ? tokens.brandAccent : tokens.bgSurface,
                    borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.rangeText,
                    { color: active ? tokens.brandAccentText : tokens.textSecondary },
                  ]}
                >
                  {opt.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {!isAuthenticated ? (
          <View style={[styles.card, { borderColor: tokens.semanticCardioText }]}>
            <Text style={[styles.meta, { color: tokens.semanticCardioText }]}>
              未登录预览模式：以下关联图展示「算例 A 离线演示」训练负荷数据，登录后将加载您的真实记录。
            </Text>
          </View>
        ) : loadQuery.isError ? (
          <View style={[styles.card, { borderColor: tokens.semanticDanger }]}>
            <Text style={[styles.meta, { color: tokens.semanticDanger }]}>
              训练负荷数据加载失败（{loadQuery.error instanceof Error ? loadQuery.error.message : '网络异常'}），暂未叠加演示负荷。
            </Text>
          </View>
        ) : null}

        {bodyQuery.data?.limitedByFreeTier ? (
          <View style={[styles.card, { borderColor: tokens.semanticCaution }]}>
            <Text style={[styles.meta, { color: tokens.semanticCaution }]}>
              免费版展示近 30 天身体记录，升级或内测身份解锁完整历史。
            </Text>
          </View>
        ) : null}

        <BodyLoadCorrelationChart points={correlationPoints} />

        {logsWithMa.length > 0 ? (
          <View style={[styles.card, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
            <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>近期记录明细</Text>
            {[...logsWithMa].reverse().slice(0, 10).map((item) => (
              <View key={item.localDate} style={[styles.logRow, { borderBottomColor: tokens.borderSubtle }]}>
                <Text style={[styles.logDate, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {item.localDate}
                </Text>
                <Text style={[styles.logVals, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  {item.weightKg !== null ? `${item.weightKg.toFixed(1)}kg` : '—'}
                  {item.bodyFatPct !== null ? ` · 体脂 ${item.bodyFatPct.toFixed(1)}%` : ''}
                  {item.proteinGrams !== null ? ` · 蛋白 ${item.proteinGrams}g` : ''}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 38 },
  kpiRow: { flexDirection: 'row', gap: 10 },
  kpiCard: { flex: 1, borderRadius: 16, borderWidth: 1, padding: 14, gap: 4 },
  kpiLabel: { fontSize: 11, fontWeight: '600' },
  kpiVal: { fontSize: 26, fontWeight: '800' },
  kpiUnit: { fontSize: 13, fontWeight: '600' },
  card: { borderRadius: 16, borderWidth: 1, padding: 14, gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: '800' },
  meta: { fontSize: 12, lineHeight: 18 },
  hint: { fontSize: 11, lineHeight: 16 },
  statusBadge: { alignSelf: 'flex-start', borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 4 },
  statusBadgeText: { fontSize: 12, fontWeight: '700' },
  fieldLabel: { fontSize: 12, fontWeight: '600', marginTop: 2 },
  input: {
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  inputRow: { flexDirection: 'row', gap: 10 },
  inputCol: { flex: 1, gap: 6 },
  statusPicker: { flexDirection: 'row', gap: 8 },
  statusChip: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusChipText: { fontSize: 13, fontWeight: '700' },
  feedback: { fontSize: 12, fontWeight: '700' },
  saveBtn: { minHeight: 46, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  saveBtnText: { fontSize: 14, fontWeight: '800' },
  rangeRow: { flexDirection: 'row', gap: 8 },
  rangeChip: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rangeText: { fontSize: 12, fontWeight: '700' },
  logRow: { borderBottomWidth: 1, paddingVertical: 8, flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  logDate: { fontSize: 12, fontWeight: '700' },
  logVals: { fontSize: 12 },
});
