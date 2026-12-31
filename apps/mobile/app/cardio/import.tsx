import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { CardioDuplicateCheckResponse } from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DedupToastBanner } from '@/components/DedupToastBanner';
import { ScreenHeader } from '@/components/ScreenHeader';
import {
  SPORT_SUBTYPE_LABELS_ZH,
  enqueueCardioMutation,
  parseCardioFileForPreview,
  precheckCardioDuplicate,
  type CardioPreviewSummary,
} from '@/features/cardio/cardio-import';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import { createExpoFileReaderAdapter, pickCardioDocument } from '@/services/file-reader';
import { trackEvent } from '@/services/telemetry';
import { useAuthStore } from '@/store/authStore';
import { useSyncStore } from '@/store/syncStore';
import { useTheme } from '@/theme/ThemeProvider';
import { getContrastTextOn, tabularNumsStyle } from '@/theme/tokens';

const fileReader = createExpoFileReaderAdapter();

export default function CardioImportScreen() {
  const { tokens } = useTheme();
  const user = useAuthStore((s) => s.user);
  const applyOutboxSummary = useSyncStore((s) => s.applyOutboxSummary);

  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<CardioPreviewSummary | null>(null);
  const [dupResult, setDupResult] = useState<CardioDuplicateCheckResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const profile = {
    sex: user?.sex ?? 'male',
    hrRest: user?.hrRest ?? 58,
    hrMax: user?.hrMax ?? 192,
    thresholdPaceSecPerKm: user?.thresholdPaceSecPerKm ?? undefined,
  };

  const handlePickFile = async () => {
    setErrorMsg(null);
    setStatusMessage(null);
    setDupResult(null);
    setPreview(null);
    setFileName(null);
    setBusy(true);
    try {
      const picked = await pickCardioDocument();
      if (picked.canceled || !picked.uri || !picked.name) {
        return;
      }

      setFileName(picked.name);
      const isGpx = picked.name.toLowerCase().endsWith('.gpx');
      const parsedSummary = isGpx
        ? parseCardioFileForPreview({
            fileName: picked.name,
            text: await fileReader.readText(picked.uri),
            profile,
          })
        : parseCardioFileForPreview({
            fileName: picked.name,
            bytes: await fileReader.readBytes(picked.uri),
            profile,
          });

      setPreview(parsedSummary);

      const runtime = getAppRuntime();
      const precheck = await precheckCardioDuplicate(
        runtime?.apiClient ?? null,
        parsedSummary.payload
      );
      if (precheck.checkedOnline && precheck.response) {
        setDupResult(precheck.response);
      }
    } catch (err) {
      setPreview(null);
      setFileName(null);
      setDupResult(null);
      setErrorMsg(err instanceof Error ? err.message : '解析文件失败，请确认是有效的 .fit 或 .gpx 文件');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!preview) return;
    const runtime = getAppRuntime();
    if (!runtime) {
      setErrorMsg('本地数据库未就绪');
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setStatusMessage(null);
    try {
      enqueueCardioMutation(runtime.db, preview.payload);
      applyOutboxSummary(runtime.syncEngine.getSummary(), false);
      const report = await runtime.syncEngine.flush('enqueue');
      if (report.deadLetterCount === 0) {
        trackEvent({
          eventName: 'cardio_imported',
          occurredAt: new Date().toISOString(),
          properties: {
            source: preview.payload.source,
            has_hr:
              preview.payload.avgHr !== undefined ||
              (preview.payload.hrSamples?.length ?? 0) > 0,
            has_gps:
              Boolean(preview.payload.routePolyline) ||
              preview.activity.trackPoints.some((p) => p.lat !== undefined && p.lon !== undefined),
            sport_subtype: preview.payload.sportSubtype,
            is_duplicate: Boolean(dupResult?.hasDuplicate || report.mergedCardioEvents.length > 0),
            is_merged: report.mergedCardioEvents.length > 0,
          },
        });
      }
      if (report.skippedOffline) {
        setStatusMessage('已离线写入同步队列，联网后将自动上传并执行去重合并检查。');
      } else if (report.deadLetterCount > 0) {
        setErrorMsg('导入记录被服务端拒绝，请前往训练页同步队列查看错误详情或重试。');
      } else if (
        report.retryWaitCount > 0 ||
        report.summary.retryWaitCount > 0 ||
        report.summary.pendingCount > 0
      ) {
        setStatusMessage('已保存至本地同步队列，但云端同步暂未完成（等待网络或重试）。');
      } else if (report.mergedCardioEvents.length > 0) {
        setStatusMessage('已导入，检测到重复记录并已智能合并（可在上方撤销）。');
      } else if (report.syncedCount > 0 || report.conflictCount > 0) {
        setStatusMessage('已成功导入并同步至云端。');
      } else {
        setStatusMessage('已写入本地同步队列，等待云端确认。');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '导入失败');
    } finally {
      setBusy(false);
    }
  };

  const zones = preview?.payload.hrZonesSec;
  const totalZoneSec = zones ? zones.z1 + zones.z2 + zones.z3 + zones.z4 + zones.z5 : 0;

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="导入 FIT / GPX" eyebrow="CARDIO FILE PARSER" />
      <ScrollView contentContainerStyle={styles.container}>
        <DedupToastBanner />

        <View
          style={[
            styles.card,
            { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
          ]}
        >
          <Text style={[styles.cardTitle, { color: tokens.textPrimary }]}>
            本地离线解析 Garmin / 高驰 / Strava 文件
          </Text>
          <Text style={[styles.body, { color: tokens.textSecondary }]}>
            使用纯 TypeScript 解析器在手机端提取距离、爬升、心率区间、分段配速与简化 GPS 轨迹（&lt;4KB Polyline），并自动计算 SHA-256 指纹去重。
          </Text>
          <Pressable
            onPress={() => void handlePickFile()}
            disabled={busy}
            style={[styles.pickBtn, { backgroundColor: tokens.semanticCardio }]}
          >
            <Text style={[styles.pickBtnText, { color: getContrastTextOn(tokens.semanticCardio) }]}>
              {busy ? '处理中…' : fileName ? `重新选择文件（${fileName}）` : '选择 .fit 或 .gpx 文件'}
            </Text>
          </Pressable>
        </View>

        {dupResult?.hasDuplicate ? (
          <View
            style={[
              styles.dupBox,
              {
                backgroundColor: `${tokens.semanticCaution}1A`,
                borderColor: tokens.semanticCaution,
              },
            ]}
          >
            <Text style={[styles.dupTitle, { color: tokens.semanticCaution }]}>
              {dupResult.exactMatch
                ? '检测到完全相同文件指纹（精确重复）'
                : '检测到高度相似的有氧记录（模糊重复 ±5m / ±5%）'}
            </Text>
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              推荐策略：{dupResult.recommendation}。导入后系统会自动保留信息更完整的记录，并支持一键撤销合并保留两条。
            </Text>
          </View>
        ) : null}

        {preview ? (
          <View
            style={[
              styles.card,
              { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle },
            ]}
          >
            <Text style={[styles.cardTitle, { color: tokens.textPrimary }]}>
              {preview.payload.title}
            </Text>
            <Text style={[styles.meta, { color: tokens.semanticCardio }]}>
              {SPORT_SUBTYPE_LABELS_ZH[preview.payload.sportSubtype]} · {preview.payload.source} · SHA-256{' '}
              {(preview.payload.externalId ?? '').slice(0, 10)}…
            </Text>

            <View style={styles.kpiGrid}>
              <View style={styles.kpiCell}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>距离</Text>
                <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {preview.payload.distanceM !== undefined
                    ? `${(preview.payload.distanceM / 1000).toFixed(2)} km`
                    : '—'}
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>时长</Text>
                <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {preview.payload.durationMin.toFixed(1)} min
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>估算负荷</Text>
                <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.brandAccent }]}>
                  {preview.estimatedLoadAu.toFixed(1)} AU
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>爬升</Text>
                <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {preview.payload.elevationGainM !== undefined
                    ? `${Math.round(preview.payload.elevationGainM)} m`
                    : '—'}
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>平均 / 最大心率</Text>
                <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {preview.payload.avgHr ?? '—'} / {preview.payload.maxHr ?? '—'}
                </Text>
              </View>
              <View style={styles.kpiCell}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>GPS 轨迹</Text>
                <Text style={[styles.kpiVal, tabularNumsStyle, { color: tokens.textPrimary }]}>
                  {preview.pointCount} 点 · {preview.payload.splits?.length ?? 0} 段
                </Text>
              </View>
            </View>

            {zones && totalZoneSec > 0 ? (
              <View style={styles.zoneWrap}>
                <Text style={[styles.kpiLabel, { color: tokens.textMuted }]}>Karvonen 5 区间心率分布</Text>
                <View style={styles.zoneBar}>
                  {[
                    { key: 'z1', val: zones.z1, color: '#64748B' },
                    { key: 'z2', val: zones.z2, color: '#38BDF8' },
                    { key: 'z3', val: zones.z3, color: '#10B981' },
                    { key: 'z4', val: zones.z4, color: '#F59E0B' },
                    { key: 'z5', val: zones.z5, color: tokens.semanticDanger },
                  ].map((z) =>
                    z.val > 0 ? (
                      <View
                        key={z.key}
                        style={{
                          flex: z.val / totalZoneSec,
                          height: '100%',
                          backgroundColor: z.color,
                        }}
                      />
                    ) : null
                  )}
                </View>
              </View>
            ) : null}

            <Pressable
              onPress={() => void handleImport()}
              disabled={busy}
              style={[styles.importBtn, { backgroundColor: tokens.brandAccent }]}
            >
              <Text style={[styles.importBtnText, { color: tokens.brandAccentText }]}>
                {busy ? '导入中…' : '确认导入并同步'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {statusMessage ? (
          <Text style={[styles.statusMsg, { color: tokens.brandAccent }]}>{statusMessage}</Text>
        ) : null}
        {errorMsg ? (
          <Text style={[styles.errMsg, { color: tokens.semanticDanger }]}>{errorMsg}</Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 12, paddingBottom: 40 },
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 10 },
  cardTitle: { fontSize: 17, fontWeight: '800' },
  body: { fontSize: 13, lineHeight: 19 },
  meta: { fontSize: 12, fontWeight: '600' },
  pickBtn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  pickBtnText: { fontSize: 14, fontWeight: '800' },
  dupBox: { borderRadius: 14, borderWidth: 1, padding: 12, gap: 4 },
  dupTitle: { fontSize: 13, fontWeight: '800' },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  kpiCell: { width: '47%', gap: 2 },
  kpiLabel: { fontSize: 11, fontWeight: '600' },
  kpiVal: { fontSize: 16, fontWeight: '800' },
  zoneWrap: { gap: 6, marginTop: 4 },
  zoneBar: { flexDirection: 'row', height: 10, borderRadius: 999, overflow: 'hidden' },
  importBtn: { minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  importBtnText: { fontSize: 15, fontWeight: '800' },
  statusMsg: { fontSize: 13, fontWeight: '700' },
  errMsg: { fontSize: 13, fontWeight: '700' },
});
