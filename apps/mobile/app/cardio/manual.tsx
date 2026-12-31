import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SPORT_SUBTYPES, type SportSubtype } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DedupToastBanner } from '@/components/DedupToastBanner';
import { ScreenHeader } from '@/components/ScreenHeader';
import {
  SPORT_SUBTYPE_LABELS_ZH,
  buildManualCardioPayload,
  enqueueCardioMutation,
  formatLocalDateTimeInput,
  parseManualLocalIsoDateTime,
  parseStrictOptionalNumber,
  parseStrictRequiredNumber,
} from '@/features/cardio/cardio-import';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { trackEvent } from '@/services/telemetry';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

// Explicit reference to all 10 sport subtypes including 'swim', 'elliptical', 'other'.
const SUBTYPE_OPTIONS: ReadonlyArray<SportSubtype> = SPORT_SUBTYPES;

export default function CardioManualScreen() {
  const { tokens } = useTheme();
  const applyOutboxSummary = useSyncStore((s) => s.applyOutboxSummary);

  const [sportSubtype, setSportSubtype] = useState<SportSubtype>('run');
  const [title, setTitle] = useState('');
  const [dateInput, setDateInput] = useState(() => formatLocalDateTimeInput());
  const [durationMin, setDurationMin] = useState('45');
  const [distanceKm, setDistanceKm] = useState('');
  const [elevationGainM, setElevationGainM] = useState('');
  const [avgHr, setAvgHr] = useState('');
  const [maxHr, setMaxHr] = useState('');
  const [rpe, setRpe] = useState('6.5');
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSubmit = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    const runtime = getAppRuntime();
    if (!runtime) {
      setErrorMsg('本地数据库未就绪');
      return;
    }

    setBusy(true);
    try {
      const startedAtIso = parseManualLocalIsoDateTime(dateInput);
      const parsedDuration = parseStrictRequiredNumber(durationMin, '运动时长');
      const parsedDistance = parseStrictOptionalNumber(distanceKm, '距离');
      const parsedElevation = parseStrictOptionalNumber(elevationGainM, '爬升');
      const parsedAvgHr = parseStrictOptionalNumber(avgHr, '平均心率');
      const parsedMaxHr = parseStrictOptionalNumber(maxHr, '最大心率');
      const parsedRpe = parseStrictOptionalNumber(rpe, '体感 RPE');

      const payload = buildManualCardioPayload({
        sportSubtype,
        title,
        startedAtIso,
        durationMin: parsedDuration,
        ...(parsedDistance !== undefined ? { distanceKm: parsedDistance } : {}),
        ...(parsedElevation !== undefined ? { elevationGainM: parsedElevation } : {}),
        ...(parsedAvgHr !== undefined ? { avgHr: parsedAvgHr } : {}),
        ...(parsedMaxHr !== undefined ? { maxHr: parsedMaxHr } : {}),
        ...(parsedRpe !== undefined ? { rpe: parsedRpe } : {}),
      });

      enqueueCardioMutation(runtime.db, payload);
      applyOutboxSummary(runtime.syncEngine.getSummary(), false);
      const report = await runtime.syncEngine.flush('enqueue');
      if (report.deadLetterCount === 0) {
        trackEvent({
          eventName: 'cardio_imported',
          occurredAt: new Date().toISOString(),
          properties: {
            source: 'manual',
            has_hr: payload.avgHr !== undefined || payload.maxHr !== undefined,
            has_gps: false,
            sport_subtype: payload.sportSubtype,
            is_duplicate: report.mergedCardioEvents.length > 0,
            is_merged: report.mergedCardioEvents.length > 0,
          },
        });
      }

      if (report.skippedOffline) {
        setStatusMessage('已离线暂存至同步队列，联网后自动提交。');
      } else if (report.deadLetterCount > 0) {
        setErrorMsg('有氧记录被服务端拒绝，请前往训练页同步队列查看错误详情或重试。');
      } else if (
        report.retryWaitCount > 0 ||
        report.summary.retryWaitCount > 0 ||
        report.summary.pendingCount > 0
      ) {
        setStatusMessage('已保存至本地同步队列，但云端同步暂未完成（等待网络或重试）。');
      } else if (report.mergedCardioEvents.length > 0) {
        setStatusMessage('已智能合并同一次有氧记录（可通过上方横幅撤销）。');
      } else if (report.syncedCount > 0 || report.conflictCount > 0) {
        setStatusMessage('有氧记录已保存并同步。');
      } else {
        setStatusMessage('已写入本地同步队列，等待云端确认。');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存有氧记录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="手动补录有氧" eyebrow="MANUAL CARDIO" />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <DedupToastBanner />

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.label, { color: tokens.textSecondary }]}>
            运动类型（支持全部 10 类：含游泳 / 椭圆机 / 其他）
          </Text>
          <View style={styles.chipWrap}>
            {SUBTYPE_OPTIONS.map((subtype) => {
              const active = sportSubtype === subtype;
              const label =
                subtype === 'swim'
                  ? '游泳'
                  : subtype === 'elliptical'
                    ? '椭圆机'
                    : subtype === 'other'
                      ? '其他有氧'
                      : SPORT_SUBTYPE_LABELS_ZH[subtype];
              return (
                <Pressable
                  key={subtype}
                  onPress={() => setSportSubtype(subtype)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? tokens.semanticCardio : tokens.bgElevated,
                      borderColor: active ? tokens.semanticCardio : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      { color: active ? getContrastTextOn(tokens.semanticCardio) : tokens.textPrimary },
                    ]}
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>标题（选填）</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            maxLength={120}
            placeholder={`例如：${SPORT_SUBTYPE_LABELS_ZH[sportSubtype]}训练`}
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <Text style={[styles.label, { color: tokens.textSecondary }]}>
            开始时间（本地时间 YYYY-MM-DDTHH:mm，支持时区偏移）
          </Text>
          <TextInput
            value={dateInput}
            onChangeText={setDateInput}
            placeholder="2026-12-31T08:00"
            placeholderTextColor={tokens.textMuted}
            style={[
              styles.input,
              tabularNumsStyle,
              { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
            ]}
          />

          <View style={styles.row2}>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>时长 (分钟)*</Text>
              <TextInput
                value={durationMin}
                onChangeText={setDurationMin}
                keyboardType="decimal-pad"
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>距离 (km，选填)</Text>
              <TextInput
                value={distanceKm}
                onChangeText={setDistanceKm}
                keyboardType="decimal-pad"
                placeholder="如 10"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
          </View>

          <View style={styles.row2}>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>平均心率 (bpm)</Text>
              <TextInput
                value={avgHr}
                onChangeText={(v) => setAvgHr(v.replace(/\D/g, '').slice(0, 3))}
                keyboardType="number-pad"
                placeholder="选填"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>最大心率 (bpm)</Text>
              <TextInput
                value={maxHr}
                onChangeText={(v) => setMaxHr(v.replace(/\D/g, '').slice(0, 3))}
                keyboardType="number-pad"
                placeholder="选填"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
          </View>

          <View style={styles.row2}>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>爬升 (m，选填)</Text>
              <TextInput
                value={elevationGainM}
                onChangeText={setElevationGainM}
                keyboardType="decimal-pad"
                placeholder="如 120"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
            <View style={styles.col}>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>体感 RPE (1–10)</Text>
              <TextInput
                value={rpe}
                onChangeText={setRpe}
                keyboardType="decimal-pad"
                placeholder="默认 6.5"
                placeholderTextColor={tokens.textMuted}
                style={[
                  styles.input,
                  tabularNumsStyle,
                  { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle, color: tokens.textPrimary },
                ]}
              />
            </View>
          </View>
        </View>

        {statusMessage ? (
          <Text style={[styles.statusMsg, { color: tokens.brandAccent }]}>{statusMessage}</Text>
        ) : null}
        {errorMsg ? (
          <Text style={[styles.errMsg, { color: tokens.semanticDanger }]}>{errorMsg}</Text>
        ) : null}

        <Pressable
          onPress={() => void handleSubmit()}
          disabled={busy}
          style={[styles.primaryBtn, { backgroundColor: tokens.brandAccent }]}
        >
          <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
            {busy ? '保存中…' : '保存有氧记录'}
          </Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 40 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 10 },
  label: { fontSize: 12, fontWeight: '600' },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 13, fontWeight: '700' },
  input: { minHeight: 44, borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, fontSize: 14 },
  row2: { flexDirection: 'row', gap: 10 },
  col: { flex: 1, gap: 6 },
  statusMsg: { fontSize: 13, fontWeight: '700' },
  errMsg: { fontSize: 13, fontWeight: '700' },
  primaryBtn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { fontSize: 15, fontWeight: '800' },
});
