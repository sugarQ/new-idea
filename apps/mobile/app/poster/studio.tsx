import React, { useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { useLocalSearchParams } from 'expo-router';
import { encodePolyline } from '@forgestride/science-engine';
import {
  POSTER_RATIOS,
  POSTER_SKINS,
  POSTER_TEXT_COLORS,
  POSTER_TYPES,
  canAccessFeature,
  type PosterRatio,
  type PosterSkin,
  type PosterTextColor,
  type PosterType,
  type SessionDetail,
} from '@forgestride/shared-types';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CheckerboardUnderlay, PosterCanvas } from '@/components/PosterCanvas';
import { ScreenHeader } from '@/components/ScreenHeader';
import { GOLDEN_DEMO } from '@/data/demoFixture';
import {
  buildGoldenM6DemoBundle,
  formatDurationMmSs,
  formatPrValue,
} from '@/features/insights/view-models';
import { getAppRuntime } from '@/features/runtime/app-runtime';
import {
  DEFAULT_POSTER_WATERMARK_TEXT,
  buildPosterRenderSpec,
  createPosterRendererAdapter,
  createViewShotSnapshotEngine,
  type PosterPayload,
} from '@/services/poster-renderer';
import { QUERY_KEYS } from '@/services/query-client';
import { trackEvent } from '@/services/telemetry';
import { useActiveWorkoutStore } from '@/store/activeWorkoutStore';
import { useAuthStore } from '@/store/authStore';
import { useTheme } from '@/theme/ThemeProvider';
import { MIN_TOUCH_TARGET_PT, tabularNumsStyle } from '@/theme/tokens';

const TYPE_LABELS_ZH: Readonly<Record<PosterType, string>> = {
  strength_session: '单次力量',
  cardio_session: '单次有氧',
  hybrid_recap: '周期混合',
  hexagon_card: '六边形段位',
};

const SKIN_LABELS_ZH: Readonly<Record<PosterSkin, string>> = {
  cyber_dark: '暗黑机能',
  swiss_editorial: '瑞士白瓷',
  transparent_overlay: '透明贴纸',
};

const COLOR_LABELS_ZH: Readonly<Record<PosterTextColor, string>> = {
  white: '纯白字',
  black: '墨黑字',
  lime: '荧光绿',
};

const RATIO_LABELS_ZH: Readonly<Record<PosterRatio, string>> = {
  '3:4': '3:4 小红书',
  '9:16': '9:16 快拍',
  '1:1': '1:1 方形',
};

const DEMO_POLYLINE = encodePolyline([
  { lat: 31.2304, lon: 121.4737 },
  { lat: 31.2348, lon: 121.4781 },
  { lat: 31.2389, lon: 121.4842 },
  { lat: 31.2422, lon: 121.4810 },
  { lat: 31.2465, lon: 121.4893 },
  { lat: 31.2415, lon: 121.4950 },
  { lat: 31.2330, lon: 121.4875 },
  { lat: 31.2304, lon: 121.4737 },
]);

function normalizePosterType(param: string | undefined): PosterType {
  if (param && (POSTER_TYPES as readonly string[]).includes(param)) {
    return param as PosterType;
  }
  return 'strength_session';
}

function buildSessionPosterPayload(session: SessionDetail): PosterPayload {
  const durationMin = Math.round(session.durationSec / 60);
  const prs = (session.prs ?? []).map((p) => `${p.recordType} ${formatPrValue(p)}`);
  if (session.sessionType === 'cardio') {
    const cm = session.cardioMetrics;
    const distanceKm = (cm?.distanceM ?? session.distanceM ?? 0) / 1000;
    const avgHr = cm?.avgHr ?? session.avgHr;
    const paceText =
      cm?.avgPaceSecPerKm && Number.isFinite(cm.avgPaceSecPerKm)
        ? `${formatDurationMmSs(cm.avgPaceSecPerKm)}/km`
        : null;
    const metrics: Array<{ label: string; value: string; accent?: 'strength' | 'cardio' | 'neutral' }> = [
      { label: '总距离', value: `${distanceKm.toFixed(2)} km`, accent: 'cardio' },
      { label: '有氧负荷', value: `${session.loadAu.toFixed(1)} AU`, accent: 'cardio' },
      paceText
        ? { label: '平均配速', value: paceText, accent: 'neutral' }
        : { label: '训练时长', value: `${durationMin} min`, accent: 'neutral' },
      cm?.efficiencyFactor
        ? { label: '效率因子 EF', value: cm.efficiencyFactor.toFixed(3), accent: 'neutral' }
        : avgHr
          ? { label: '平均心率', value: `${avgHr} bpm`, accent: 'neutral' }
          : { label: 'PR 新纪录', value: `${prs.length} 项`, accent: 'cardio' },
    ];
    return {
      title: session.title,
      subtitle: `${session.sportSubtype ?? 'cardio'} · 时长 ${durationMin} min${avgHr ? ` · 均心率 ${avgHr} bpm` : ''}`,
      dateLabel: session.startedAt.slice(0, 10),
      metrics,
      routePolyline: cm?.routePolyline ?? null,
      prHighlights: prs,
    };
  }

  const completedSets =
    session.completedSets ?? session.strengthSets.filter((s) => s.isCompleted).length;
  const totalVolumeKg =
    session.totalVolumeKg ??
    session.strengthSets
      .filter((s) => s.isCompleted)
      .reduce((acc, s) => acc + s.weightEffectiveKg * s.reps, 0);
  return {
    title: session.title,
    subtitle: `完成 ${completedSets} 组 · 时长 ${durationMin} min`,
    dateLabel: session.startedAt.slice(0, 10),
    metrics: [
      { label: '训练负荷', value: `${session.loadAu.toFixed(1)} AU`, accent: 'strength' },
      { label: '总有效容量', value: `${Math.round(totalVolumeKg)} kg`, accent: 'neutral' },
      { label: '完成组数', value: `${completedSets} 组`, accent: 'neutral' },
      { label: 'PR 新纪录', value: `${prs.length} 项`, accent: 'strength' },
    ],
    prHighlights: prs,
  };
}

export default function PosterStudioScreen() {
  const params = useLocalSearchParams<{ type?: string; sessionId?: string }>();
  const { tokens } = useTheme();
  const user = useAuthStore((s) => s.user);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const lastSummary = useActiveWorkoutStore((s) => s.lastCompletedSummary);
  // Bundled custom .ttf font assets will attach here in M7; gate remains active for system font preload.
  const [fontsLoaded, fontError] = useFonts({});

  const tier = user?.membershipTier ?? 'founding_free';
  const canUseAllSkins = canAccessFeature(tier, 'poster_all_skins_stickers');
  const canRemoveWatermark = canAccessFeature(tier, 'poster_remove_watermark');
  const sessionId = typeof params.sessionId === 'string' && params.sessionId.trim().length > 0
    ? params.sessionId.trim()
    : null;
  const runtime = getAppRuntime();

  const sessionQuery = useQuery({
    queryKey: QUERY_KEYS.sessionDetail(sessionId ?? ''),
    enabled: Boolean(sessionId && runtime && isAuthenticated),
    queryFn: async () => {
      if (!runtime || !sessionId) throw new Error('暂无法读取训练详情');
      return runtime.apiClient.getSession(sessionId);
    },
  });

  const [posterType, setPosterType] = useState<PosterType>(() => normalizePosterType(params.type));
  const [skin, setSkin] = useState<PosterSkin>('cyber_dark');
  const [ratio, setRatio] = useState<PosterRatio>('3:4');
  const [textColor, setTextColor] = useState<PosterTextColor>('white');
  const [shadowOpacity, setShadowOpacity] = useState<number>(0.45);
  const [watermarkEnabled, setWatermarkEnabled] = useState<boolean>(user?.watermarkDefault ?? true);
  const [showPrHighlights, setShowPrHighlights] = useState<boolean>(
    lastSummary?.posterPrHighlightEnabled ?? true
  );
  const [showCheckerboard, setShowCheckerboard] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<'save' | 'share' | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const captureRef = useRef<React.ComponentRef<typeof View> | null>(null);
  const demoBundle = useMemo(() => buildGoldenM6DemoBundle(), []);

  const renderer = useMemo(
    () =>
      createPosterRendererAdapter({
        snapshotEngine: createViewShotSnapshotEngine(() => captureRef.current),
      }),
    []
  );

  const payload: PosterPayload = useMemo(() => {
    const todayLabel = new Date().toISOString().slice(0, 10);
    const fetchedSession = sessionQuery.data ?? null;
    if (
      fetchedSession &&
      ((posterType === 'strength_session' && fetchedSession.sessionType === 'strength') ||
        (posterType === 'cardio_session' && fetchedSession.sessionType === 'cardio'))
    ) {
      return buildSessionPosterPayload(fetchedSession);
    }

    if (posterType === 'strength_session') {
      if (lastSummary) {
        return {
          title: lastSummary.title,
          subtitle: `有效组 ${lastSummary.totalEffectiveSets.toFixed(1)} · 时长 ${lastSummary.durationMin.toFixed(0)} min`,
          dateLabel: lastSummary.startedAt.slice(0, 10),
          metrics: [
            { label: '训练负荷', value: `${lastSummary.loadAu.toFixed(1)} AU`, accent: 'strength' },
            { label: '总有效容量', value: `${lastSummary.totalVolumeKg.toFixed(0)} kg`, accent: 'neutral' },
            { label: '完成组数', value: `${lastSummary.totalCompletedSets} 组`, accent: 'neutral' },
            { label: 'PR 新纪录', value: `${lastSummary.prs.length} 项`, accent: 'strength' },
          ],
          prHighlights: lastSummary.prs.map((p) => `${p.recordType} ${p.value.toFixed(1)}kg`),
        };
      }
      return {
        title: '下肢力量课（示例）',
        subtitle: '深蹲 + RDL + 腿举 · 算例 A',
        dateLabel: '2026-11-04',
        metrics: [
          { label: '训练负荷', value: `${GOLDEN_DEMO.strLoad.value.toFixed(1)} AU`, accent: 'strength' },
          { label: '完成组数', value: '11 组', accent: 'neutral' },
          { label: '有效时长', value: '60 min', accent: 'neutral' },
          { label: 'PR 新纪录', value: '深蹲 e1RM', accent: 'strength' },
        ],
        prHighlights: ['深蹲 e1RM 120.0 kg'],
      };
    }

    if (posterType === 'cardio_session') {
      return {
        title: '10km 节奏跑',
        subtitle: 'GPS 简化轨迹 · Banister TRIMP',
        dateLabel: '2026-11-05',
        metrics: [
          { label: '总距离', value: '10.00 km', accent: 'cardio' },
          { label: '有氧负荷', value: `${GOLDEN_DEMO.cardioLoad.value.toFixed(1)} AU`, accent: 'cardio' },
          { label: '效率因子 EF', value: GOLDEN_DEMO.ef.toFixed(3), accent: 'neutral' },
          { label: 'VDOT 指数', value: GOLDEN_DEMO.vdot.toFixed(1), accent: 'neutral' },
        ],
        routePolyline: DEMO_POLYLINE,
        prHighlights: ['10km 48:00'],
      };
    }

    if (posterType === 'hexagon_card') {
      return {
        title: '混合体能六边形',
        subtitle: demoBundle.hexagon.imbalanceDiagnosisZh,
        dateLabel: todayLabel,
        metrics: [
          { label: '综合分', value: `${demoBundle.hexagon.radar.totalScore?.toFixed(1) ?? '—'}`, accent: 'strength' },
          { label: '平衡系数', value: `×${demoBundle.hexagon.radar.balanceModifier.toFixed(2)}`, accent: 'neutral' },
          { label: '力量均分', value: `${demoBundle.hexagon.radar.strengthAvg?.toFixed(1) ?? '—'}`, accent: 'strength' },
          { label: '有氧均分', value: `${demoBundle.hexagon.radar.cardioAvg?.toFixed(1) ?? '—'}`, accent: 'cardio' },
        ],
        tierName: demoBundle.hexagon.radar.tier
          ? `${demoBundle.hexagon.radar.tier.nameZh} · ${demoBundle.hexagon.radar.tier.nameEn}`
          : '待定级',
        totalScore: demoBundle.hexagon.radar.totalScore,
        axisScores: demoBundle.hexagon.radar.axisScores,
      };
    }

    const week = demoBundle.today.combined.weeklySummary;
    return {
      title: '双轨混合周期回顾',
      subtitle: `${week.weekStart} – ${week.weekEnd}`,
      dateLabel: todayLabel,
      metrics: [
        { label: '力量负荷', value: `${week.strengthLoadAu.toFixed(1)} AU`, accent: 'strength' },
        { label: '有氧负荷', value: `${week.cardioLoadAu.toFixed(1)} AU`, accent: 'cardio' },
        { label: '本周总负荷', value: `${week.totalLoadAu.toFixed(1)} AU`, accent: 'neutral' },
        { label: '有氧里程', value: `${(week.cardioDistanceM / 1000).toFixed(1)} km`, accent: 'cardio' },
      ],
      prHighlights: ['ACWR 追踪中'],
    };
  }, [posterType, lastSummary, demoBundle, sessionQuery.data]);

  const spec = useMemo(
    () =>
      buildPosterRenderSpec({
        posterType,
        skin,
        ratio,
        textColor,
        shadowOpacity,
        watermarkEnabled,
        watermarkText: DEFAULT_POSTER_WATERMARK_TEXT,
        fontsLoaded,
        tier,
        showPrHighlights,
        payload,
      }),
    [posterType, skin, ratio, textColor, shadowOpacity, watermarkEnabled, fontsLoaded, tier, showPrHighlights, payload]
  );

  const previewWidth = ratio === '9:16' ? 236 : 292;
  const previewHeight = Math.round(previewWidth * (spec.heightPx / spec.widthPx));

  const sessionNotice = useMemo(() => {
    if (!sessionId) return null;
    if (!isAuthenticated || !runtime) {
      return '未登录或本地运行时未就绪，暂无法加载该历史训练详情，当前显示示例数据。';
    }
    if (sessionQuery.isLoading) {
      return '正在加载历史训练详情以填充战报…';
    }
    if (sessionQuery.isError) {
      return `加载历史训练详情失败（${sessionQuery.error instanceof Error ? sessionQuery.error.message : '网络异常'}），已暂用示例数据。`;
    }
    return null;
  }, [sessionId, isAuthenticated, runtime, sessionQuery.isLoading, sessionQuery.isError, sessionQuery.error]);

  const handleExport = async (action: 'save' | 'share') => {
    if (!fontsLoaded) {
      setStatusMsg('字体仍在加载中，请稍后再导出。');
      return;
    }
    setBusyAction(action);
    setStatusMsg(null);
    let artifactUri: string | null = null;
    try {
      const artifact = await renderer.renderCard(spec);
      artifactUri = artifact.tmpFileUri;
      const result =
        action === 'save'
          ? await renderer.saveToPhotos(artifact.tmpFileUri, { cleanupAfter: true })
          : await renderer.shareFile(artifact.tmpFileUri, { cleanupAfter: true });
      setStatusMsg(
        `${result.message}（${artifact.widthPx}×${artifact.heightPx}px${artifact.hasAlpha ? ' · RGBA透明' : ''} · 已清理临时文件 ${result.cleanedCount} 个）`
      );
      if (result.ok) {
        trackEvent({
          eventName: 'poster_exported',
          occurredAt: new Date().toISOString(),
          properties: {
            poster_type: spec.posterType,
            skin: spec.skin,
            ratio: spec.ratio,
            watermark_enabled: spec.watermarkEnabled,
            text_color: spec.textColor,
            action,
          },
        });
      }
    } catch (err) {
      if (artifactUri) {
        try {
          await renderer.cleanupTempFiles([artifactUri]);
        } catch {
          // Do not mask the original export error if temp cleanup fails.
        }
      }
      setStatusMsg(err instanceof Error ? err.message : '海报导出失败（真机环境启用 ViewShot/Skia 渲染）');
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: tokens.bgCanvas }]} edges={['top']}>
      <ScreenHeader title="战报海报工坊" eyebrow="POSTER STUDIO · 4×3×3" />
      <ScrollView contentContainerStyle={styles.container}>
        {sessionNotice ? (
          <View style={[styles.noticeCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.semanticCaution }]}>
            <Text style={[styles.noticeText, { color: tokens.semanticCaution }]}>{sessionNotice}</Text>
          </View>
        ) : null}

        <View style={styles.previewWrap}>
          <View style={[styles.previewStage, { width: previewWidth, height: previewHeight }]}>
            {spec.skin === 'transparent_overlay' && showCheckerboard ? (
              <CheckerboardUnderlay
                width={previewWidth}
                height={previewHeight}
                borderRadius={16}
                variant={spec.textColor === 'black' ? 'light' : 'dark'}
              />
            ) : null}
            <View ref={captureRef} collapsable={false} style={styles.captureTarget}>
              <PosterCanvas
                spec={spec}
                previewWidth={previewWidth}
                showCheckerboard={false}
                forExport={spec.skin === 'transparent_overlay'}
              />
            </View>
          </View>
          <Text style={[styles.dimCaption, tabularNumsStyle, { color: tokens.textMuted }]}>
            锁定导出分辨率：{spec.widthPx} × {spec.heightPx} px（不随屏幕 DPR 缩放）
            {spec.hasAlpha ? ' · 支持透明 Alpha 通道' : ''}
          </Text>
        </View>

        {!fontsLoaded ? (
          <View style={[styles.noticeCard, { borderColor: tokens.semanticCaution }]}>
            <Text style={[styles.noticeText, { color: tokens.semanticCaution }]}>
              {fontError ? `字体加载异常：${fontError.message}` : '正在预加载海报字体，加载完成前暂禁用导出…'}
            </Text>
          </View>
        ) : null}

        <View style={[styles.panel, { backgroundColor: tokens.bgSurface, borderColor: tokens.borderSubtle }]}>
          <Text style={[styles.label, { color: tokens.textSecondary }]}>内容类型</Text>
          <View style={styles.chipRow}>
            {POSTER_TYPES.map((t) => {
              const active = posterType === t;
              return (
                <Pressable
                  key={t}
                  onPress={() => setPosterType(t)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                      borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text style={[styles.chipText, { color: active ? tokens.brandAccentText : tokens.textSecondary }]}>
                    {TYPE_LABELS_ZH[t]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>海报皮肤</Text>
          <View style={styles.chipRow}>
            {POSTER_SKINS.map((s) => {
              const active = spec.skin === s;
              const locked = s !== 'cyber_dark' && !canUseAllSkins;
              return (
                <Pressable
                  key={s}
                  onPress={() => setSkin(s)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                      borderColor: active
                        ? tokens.brandAccent
                        : locked
                          ? tokens.textMuted
                          : tokens.borderSubtle,
                      borderStyle: locked ? 'dashed' : 'solid',
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      {
                        color: active
                          ? tokens.brandAccentText
                          : locked
                            ? tokens.textMuted
                            : tokens.textSecondary,
                      },
                    ]}
                  >
                    {SKIN_LABELS_ZH[s]}{locked ? ' 🔒' : ''}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {spec.entitlements.skinLockedReason ? (
            <Text style={[styles.hint, { color: tokens.semanticCaution }]}>
              {spec.entitlements.skinLockedReason}
            </Text>
          ) : null}

          {spec.skin === 'transparent_overlay' ? (
            <>
              <Text style={[styles.label, { color: tokens.textSecondary }]}>贴纸文字色</Text>
              <View style={styles.chipRow}>
                {POSTER_TEXT_COLORS.map((c) => {
                  const active = textColor === c;
                  return (
                    <Pressable
                      key={c}
                      onPress={() => setTextColor(c)}
                      style={[
                        styles.chip,
                        {
                          backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                          borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                        },
                      ]}
                    >
                      <Text style={[styles.chipText, { color: active ? tokens.brandAccentText : tokens.textSecondary }]}>
                        {COLOR_LABELS_ZH[c]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <View style={styles.shadowRow}>
                <Text style={[styles.label, tabularNumsStyle, { color: tokens.textSecondary }]}>
                  轻投影：{Math.round(shadowOpacity * 100)}%
                </Text>
                <View style={styles.stepBtns}>
                  <Pressable
                    onPress={() => setShadowOpacity((v) => Math.max(0, Math.round((v - 0.1) * 10) / 10))}
                    style={[styles.stepBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
                  >
                    <Text style={[styles.stepText, { color: tokens.textPrimary }]}>-10%</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setShadowOpacity((v) => Math.min(1, Math.round((v + 0.1) * 10) / 10))}
                    style={[styles.stepBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
                  >
                    <Text style={[styles.stepText, { color: tokens.textPrimary }]}>+10%</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setShowCheckerboard((v) => !v)}
                    style={[styles.stepBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
                  >
                    <Text style={[styles.stepText, { color: tokens.textPrimary }]}>
                      {showCheckerboard ? '隐藏网格' : '显示网格'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            </>
          ) : null}

          <Text style={[styles.label, { color: tokens.textSecondary }]}>输出画幅比例</Text>
          <View style={styles.chipRow}>
            {POSTER_RATIOS.map((r) => {
              const active = ratio === r;
              return (
                <Pressable
                  key={r}
                  onPress={() => setRatio(r)}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: active ? tokens.brandAccent : tokens.bgElevated,
                      borderColor: active ? tokens.brandAccent : tokens.borderSubtle,
                    },
                  ]}
                >
                  <Text style={[styles.chipText, { color: active ? tokens.brandAccentText : tokens.textSecondary }]}>
                    {RATIO_LABELS_ZH[r]}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <View style={styles.toggleRow}>
            <Pressable
              onPress={() => {
                if (canRemoveWatermark) setWatermarkEnabled((v) => !v);
              }}
              style={[styles.toggleBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.toggleText, { color: tokens.textPrimary }]}>
                水印：{spec.watermarkEnabled ? '开启' : '关闭'}{!canRemoveWatermark ? ' 🔒' : ''}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setShowPrHighlights((v) => !v)}
              style={[styles.toggleBtn, { backgroundColor: tokens.bgElevated, borderColor: tokens.borderSubtle }]}
            >
              <Text style={[styles.toggleText, { color: tokens.textPrimary }]}>
                PR 高亮：{showPrHighlights ? '开启' : '关闭'}
              </Text>
            </Pressable>
          </View>
          {spec.entitlements.watermarkLockedReason ? (
            <Text style={[styles.hint, { color: tokens.semanticCaution }]}>
              {spec.entitlements.watermarkLockedReason}
            </Text>
          ) : null}
        </View>

        {statusMsg ? (
          <View style={[styles.noticeCard, { backgroundColor: tokens.bgSurface, borderColor: tokens.semanticCardioText }]}>
            <Text style={[styles.noticeText, { color: tokens.textPrimary }]}>{statusMsg}</Text>
          </View>
        ) : null}

        <View style={styles.actionRow}>
          <Pressable
            onPress={() => void handleExport('save')}
            disabled={!fontsLoaded || busyAction !== null}
            style={[
              styles.primaryBtn,
              {
                backgroundColor: tokens.brandAccent,
                opacity: !fontsLoaded || busyAction !== null ? 0.55 : 1,
              },
            ]}
          >
            <Text style={[styles.primaryBtnText, { color: tokens.brandAccentText }]}>
              {busyAction === 'save' ? '导出中…' : '保存至相册'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void handleExport('share')}
            disabled={!fontsLoaded || busyAction !== null}
            style={[
              styles.secondaryBtn,
              {
                backgroundColor: tokens.bgSurface,
                borderColor: tokens.borderSubtle,
                opacity: !fontsLoaded || busyAction !== null ? 0.55 : 1,
              },
            ]}
          >
            <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>
              {busyAction === 'share' ? '准备中…' : '系统分享 PNG'}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  container: { padding: 16, gap: 14, paddingBottom: 40 },
  previewWrap: { alignItems: 'center', gap: 8 },
  previewStage: { position: 'relative', borderRadius: 16, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  captureTarget: { backgroundColor: 'transparent' },
  dimCaption: { fontSize: 11, fontWeight: '600', textAlign: 'center' },
  noticeCard: { borderRadius: 12, borderWidth: 1, padding: 12 },
  noticeText: { fontSize: 12, lineHeight: 18, fontWeight: '600' },
  panel: { borderRadius: 18, borderWidth: 1, padding: 14, gap: 10 },
  label: { fontSize: 12, fontWeight: '700', marginTop: 2 },
  hint: { fontSize: 11, lineHeight: 16 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: MIN_TOUCH_TARGET_PT,
    minWidth: 74,
    flexGrow: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipText: { fontSize: 12, fontWeight: '700' },
  shadowRow: { gap: 6 },
  stepBtns: { flexDirection: 'row', gap: 8 },
  stepBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepText: { fontSize: 12, fontWeight: '700' },
  toggleRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  toggleBtn: {
    flex: 1,
    minHeight: MIN_TOUCH_TARGET_PT,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleText: { fontSize: 12, fontWeight: '700' },
  actionRow: { flexDirection: 'row', gap: 10 },
  primaryBtn: { flex: 1, minHeight: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  primaryBtnText: { fontSize: 14, fontWeight: '800' },
  secondaryBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryBtnText: { fontSize: 14, fontWeight: '700' },
});
