import {
  ACWR_COLD_START_DAYS,
  MUSCLE_METADATA,
  computeEwmaSeries,
  computeHexagonInsightsSummary,
  computeMuscleRecoverySnapshot,
  computeWeeklyMuscleVolume,
  getHeatmapBand,
  type EwmaStepResult,
  type FatigueEventContributor,
  type InterferenceSeverity,
  type InterferenceWarning,
  type MuscleRecoveryItem,
  type RadarResult,
} from '@forgestride/science-engine';
import {
  MUSCLE_IDS,
  RADAR_AXES,
  type ExerciseTrendPoint,
  type HeatmapView,
  type HexagonInsightsResponse,
  type LoadSeriesPoint,
  type MuscleId,
  type MuscleVolumeItem,
  type PersonalRecord,
  type PersonalRecordType,
  type RadarAxis,
  type TodayInsightsResponse,
} from '@forgestride/shared-types';
import { GOLDEN_DEMO } from '@/data/demoFixture';

export const HEATMAP_VIEW_OPTIONS: ReadonlyArray<{
  id: HeatmapView;
  labelZh: string;
  descZh: string;
}> = [
  { id: 'combined', labelZh: '综合', descZh: '力量 + 有氧叠加' },
  { id: 'strength_only', labelZh: '仅力量', descZh: '抗阻训练疲劳' },
  { id: 'cardio_only', labelZh: '仅耐力冲击', descZh: '跑骑划等冲击' },
];

export const AXIS_LABELS_ZH: Readonly<Record<RadarAxis, string>> = {
  upper_push: '上肢推',
  upper_pull: '上肢拉',
  lower_strength: '下肢力量',
  core_functional: '核心功能',
  aerobic_speed: '有氧速度',
  aerobic_endurance: '有氧耐力',
};

export const AXIS_QUICK_ACTION_CTAS: Readonly<
  Record<RadarAxis, { labelZh: string; route: '/(tabs)/train' | '/cardio/manual' }>
> = {
  upper_push: { labelZh: '去测一组卧推/推举', route: '/(tabs)/train' },
  upper_pull: { labelZh: '去测一组引体/划船', route: '/(tabs)/train' },
  lower_strength: { labelZh: '去记录深蹲/硬拉', route: '/(tabs)/train' },
  core_functional: { labelZh: '去记录农夫走/推雪橇', route: '/(tabs)/train' },
  aerobic_speed: { labelZh: '去记录一次 ≥3km 跑步', route: '/cardio/manual' },
  aerobic_endurance: { labelZh: '去补充长距离有氧', route: '/cardio/manual' },
};

export const VOLUME_ZONE_LABELS_ZH: Readonly<
  Record<MuscleVolumeItem['zoneStatus'], string>
> = {
  below_mev: '低于 MEV',
  building: '累积期',
  optimal: 'MAV 黄金区',
  high: '接近 MRV',
  excessive: '超出 MRV',
};

export const PR_TYPE_LABELS_ZH: Readonly<Record<PersonalRecordType, string>> = {
  e1rm: '预估 1RM',
  max_weight: '最大负重',
  session_volume: '单次容量',
  cardio_5k: '5km 最佳',
  cardio_10k: '10km 最佳',
  cardio_half: '半马最佳',
  cardio_ef: '有氧效率 EF',
};

const SEVERITY_ORDER: Readonly<Record<InterferenceSeverity, number>> = {
  danger: 0,
  caution: 1,
  info: 2,
};

export function sortInterferenceWarnings(
  warnings: ReadonlyArray<InterferenceWarning>
): InterferenceWarning[] {
  return [...warnings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}

export interface AcwrStatusDisplay {
  labelZh: string;
  valueText: string;
  detailZh: string;
  tone: 'calibrating' | 'undertraining' | 'optimal' | 'caution' | 'danger';
  isCalibrating: boolean;
}

function safeNonNeg(value: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;
}

export function formatAcwrStatusLabel(acwr: EwmaStepResult): AcwrStatusDisplay {
  const rawDays = Number.isFinite(acwr.daysSinceFirstWorkout)
    ? Math.max(0, Math.floor(acwr.daysSinceFirstWorkout))
    : 0;
  const days = Math.min(ACWR_COLD_START_DAYS, rawDays);
  if (
    acwr.status === 'calibrating' ||
    !Number.isFinite(acwr.daysSinceFirstWorkout) ||
    acwr.daysSinceFirstWorkout < ACWR_COLD_START_DAYS
  ) {
    return {
      labelZh: `基线校准中（${days}/${ACWR_COLD_START_DAYS} 天）`,
      valueText: '—',
      detailZh: `已累积 ${days} 天训练记录，满 ${ACWR_COLD_START_DAYS} 天后启用 ACWR 风险灯号。`,
      tone: 'calibrating',
      isCalibrating: true,
    };
  }

  const ratio = acwr.acwrDisplay ?? acwr.rawAcwr;
  const valueText = typeof ratio === 'number' && Number.isFinite(ratio) ? ratio.toFixed(2) : '—';
  switch (acwr.status) {
    case 'undertraining':
      return {
        labelZh: '负荷偏低',
        valueText,
        detailZh: '近期负荷低于慢性基线，适合稳步递增。',
        tone: 'undertraining',
        isCalibrating: false,
      };
    case 'optimal':
      return {
        labelZh: '甜点区',
        valueText,
        detailZh: '急慢性负荷比处于 0.8–1.3 理想适应区。',
        tone: 'optimal',
        isCalibrating: false,
      };
    case 'caution':
      return {
        labelZh: '警戒区',
        valueText,
        detailZh: '短期负荷爬升偏快，建议控制高冲击里程或强度。',
        tone: 'caution',
        isCalibrating: false,
      };
    case 'danger':
      return {
        labelZh: '高危过载',
        valueText,
        detailZh: '急性负荷大幅高于基线，建议立即减载恢复。',
        tone: 'danger',
        isCalibrating: false,
      };
  }
}

export interface SameDayDoubleTip {
  titleZh: string;
  adviceZh: string;
  spacingText: string;
  nutritionText: string;
}

export function buildSameDayDoubleTip(
  warnings: ReadonlyArray<InterferenceWarning>
): SameDayDoubleTip | null {
  const hit = warnings.find((w) => w.ruleId === 'INT_05_SAME_DAY_DOUBLE');
  if (!hit) return null;
  return {
    titleZh: hit.titleZh || '同日双练恢复提示',
    adviceZh: hit.adviceZh,
    spacingText: '两次训练建议间隔 ≥6 小时；若目标为力量优先，先力量后有氧。',
    nutritionText: '首课结束后 30–60 分钟内补充碳水 1.0 g/kg + 蛋白质 0.3–0.4 g/kg。',
  };
}

export interface MuscleDrawerContributor {
  id: string;
  title: string;
  source: 'strength' | 'cardio';
  detailLine: string;
}

export interface MuscleDrawerModel {
  muscleId: MuscleId;
  nameZh: string;
  nameEn: string;
  recoveryPct: number;
  hoursToReady90: number;
  readyText: string;
  band: MuscleRecoveryItem['band'];
  strengthEffectiveSets: number;
  cardioEquivSets: number;
  totalEquivSets: number;
  zoneStatus: MuscleVolumeItem['zoneStatus'] | null;
  formulaId: string;
  topContributors: ReadonlyArray<MuscleDrawerContributor>;
}

export function buildMuscleDrawerModel(
  muscleId: MuscleId,
  recoveryItem: MuscleRecoveryItem,
  volumeItem?: MuscleVolumeItem | null
): MuscleDrawerModel {
  const meta = MUSCLE_METADATA[muscleId];
  const clampedPct = Number.isFinite(recoveryItem.recoveryPct)
    ? Math.max(0, Math.min(100, recoveryItem.recoveryPct))
    : 0;
  const roundedPct = Math.round(clampedPct);
  const band = getHeatmapBand(roundedPct);
  const hours = Number.isFinite(recoveryItem.hoursToReady90)
    ? Math.max(0, Math.round(recoveryItem.hoursToReady90))
    : 0;
  const readyText =
    roundedPct >= 90 || hours === 0 ? '已达 90% 就绪' : `预计约 ${hours} 小时后恢复至 90%`;

  let contributors: MuscleDrawerContributor[] = [];
  if (recoveryItem.topContributors.length > 0) {
    contributors = recoveryItem.topContributors.slice(0, 3).map((c: FatigueEventContributor) => ({
      id: c.eventId,
      title: c.title,
      source: c.source,
      detailLine: `${Math.round(safeNonNeg(c.hoursAgo))}h 前 · 残留疲劳 ${safeNonNeg(c.residualFatigue).toFixed(1)}（初始 ${safeNonNeg(c.initialFatigue).toFixed(1)}）`,
    }));
  } else if (volumeItem && volumeItem.topContributors.length > 0) {
    contributors = volumeItem.topContributors.slice(0, 3).map((c) => ({
      id: c.sessionId,
      title: c.title,
      source: c.sessionType,
      detailLine:
        c.sessionType === 'strength'
          ? `有效组 ${safeNonNeg(c.effectiveSets).toFixed(1)} 组`
          : `有氧等效 ${safeNonNeg(c.cardioEquivSets).toFixed(1)} 组`,
    }));
  }

  return {
    muscleId,
    nameZh: meta.nameZh,
    nameEn: meta.nameEn,
    recoveryPct: roundedPct,
    hoursToReady90: hours,
    readyText,
    band,
    strengthEffectiveSets: safeNonNeg(volumeItem?.strengthEffectiveSets ?? 0),
    cardioEquivSets: safeNonNeg(volumeItem?.cardioEquivSets ?? 0),
    totalEquivSets: safeNonNeg(volumeItem?.totalEquivSets ?? 0),
    zoneStatus: volumeItem?.zoneStatus ?? null,
    formulaId: volumeItem?.formulaId ?? 'MUSCLE_DECAY_14D_V1',
    topContributors: contributors,
  };
}

export interface StackedBarGeometryItem {
  localDate: string;
  x: number;
  width: number;
  strengthY: number;
  strengthH: number;
  cardioY: number;
  cardioH: number;
  atlX: number;
  atlY: number;
  ctlX: number;
  ctlY: number;
}

export interface StackedBarGeometry {
  bars: StackedBarGeometryItem[];
  atlPoints: string;
  ctlPoints: string;
  maxValue: number;
  yTicks: Array<{ value: number; y: number }>;
  xLabels: Array<{ label: string; x: number }>;
  plotLeft: number;
  plotRight: number;
  plotTop: number;
  plotBottom: number;
}

export function buildStackedBarGeometry(
  series: ReadonlyArray<LoadSeriesPoint>,
  width: number,
  height: number
): StackedBarGeometry {
  const plotLeft = 36;
  const plotRight = Math.max(plotLeft + 40, width - 12);
  const plotTop = 14;
  const plotBottom = Math.max(plotTop + 40, height - 26);
  const plotW = plotRight - plotLeft;
  const plotH = plotBottom - plotTop;

  const safeSeries = series.map((pt) => ({
    localDate: pt.localDate,
    strengthLoadAu: safeNonNeg(pt.strengthLoadAu),
    cardioLoadAu: safeNonNeg(pt.cardioLoadAu),
    atl: safeNonNeg(pt.atl),
    ctl: safeNonNeg(pt.ctl),
  }));

  let maxRaw = 60;
  for (const pt of safeSeries) {
    maxRaw = Math.max(maxRaw, pt.strengthLoadAu + pt.cardioLoadAu, pt.atl, pt.ctl);
  }
  const maxValue = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.ceil(maxRaw / 20) * 20 : 60;

  const yFor = (val: number): number =>
    plotBottom - (Math.max(0, Math.min(maxValue, safeNonNeg(val))) / maxValue) * plotH;

  const count = safeSeries.length;
  const slotW = count > 0 ? plotW / count : plotW;
  const barW = Math.max(3, Math.min(20, slotW * 0.62));

  const bars: StackedBarGeometryItem[] = [];
  const atlCoords: string[] = [];
  const ctlCoords: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const pt = safeSeries[i]!;
    const cx = plotLeft + i * slotW + slotW / 2;
    const x = cx - barW / 2;
    const strengthH = (pt.strengthLoadAu / maxValue) * plotH;
    const strengthY = plotBottom - strengthH;
    const cardioH = (pt.cardioLoadAu / maxValue) * plotH;
    const cardioY = strengthY - cardioH;
    const atlY = yFor(pt.atl);
    const ctlY = yFor(pt.ctl);

    bars.push({
      localDate: pt.localDate,
      x,
      width: barW,
      strengthY,
      strengthH,
      cardioY,
      cardioH,
      atlX: cx,
      atlY,
      ctlX: cx,
      ctlY,
    });
    atlCoords.push(`${cx.toFixed(1)},${atlY.toFixed(1)}`);
    ctlCoords.push(`${cx.toFixed(1)},${ctlY.toFixed(1)}`);
  }

  const labelStep = Math.max(1, Math.ceil(count / 5));
  const xLabels: Array<{ label: string; x: number }> = [];
  for (let i = 0; i < count; i += labelStep) {
    const pt = series[i];
    if (!pt) continue;
    const cx = plotLeft + i * slotW + slotW / 2;
    xLabels.push({ label: pt.localDate.slice(5), x: cx });
  }

  const yTicks = [0, maxValue / 2, maxValue].map((value) => ({
    value: Math.round(value),
    y: yFor(value),
  }));

  return {
    bars,
    atlPoints: atlCoords.join(' '),
    ctlPoints: ctlCoords.join(' '),
    maxValue,
    yTicks,
    xLabels,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
  };
}

export interface HexagonAxisGeometry {
  axis: RadarAxis;
  angleRad: number;
  outerX: number;
  outerY: number;
  labelX: number;
  labelY: number;
  valueX: number;
  valueY: number;
  score: number | null;
  unlocked: boolean;
}

export interface HexagonChartGeometry {
  cx: number;
  cy: number;
  radius: number;
  axes: HexagonAxisGeometry[];
  gridPolygons: string[];
  valuePolygon: string;
}

export function buildHexagonChartGeometry(
  axisScores: Partial<Record<RadarAxis, number>>,
  unlockedAxes: ReadonlyArray<RadarAxis>,
  size: number,
  radius: number
): HexagonChartGeometry {
  const cx = size / 2;
  const cy = size / 2;
  const unlockedSet = new Set<RadarAxis>(unlockedAxes);

  const axes: HexagonAxisGeometry[] = RADAR_AXES.map((axis, idx) => {
    const angleRad = -Math.PI / 2 + (idx * 2 * Math.PI) / RADAR_AXES.length;
    const rawScore = axisScores[axis];
    const unlocked = unlockedSet.has(axis) && typeof rawScore === 'number' && Number.isFinite(rawScore);
    const clampedScore = unlocked ? Math.max(0, Math.min(100, rawScore)) : 0;
    const r = (clampedScore / 100) * radius;
    return {
      axis,
      angleRad,
      outerX: cx + Math.cos(angleRad) * radius,
      outerY: cy + Math.sin(angleRad) * radius,
      labelX: cx + Math.cos(angleRad) * (radius + 24),
      labelY: cy + Math.sin(angleRad) * (radius + 24),
      valueX: cx + Math.cos(angleRad) * r,
      valueY: cy + Math.sin(angleRad) * r,
      score: unlocked ? clampedScore : null,
      unlocked,
    };
  });

  const gridPolygons = [0.25, 0.5, 0.75, 1].map((scale) =>
    axes
      .map(
        (a) =>
          `${(cx + Math.cos(a.angleRad) * radius * scale).toFixed(1)},${(
            cy +
            Math.sin(a.angleRad) * radius * scale
          ).toFixed(1)}`
      )
      .join(' ')
  );

  const valuePolygon = axes
    .map((a) => `${a.valueX.toFixed(1)},${a.valueY.toFixed(1)}`)
    .join(' ');

  return { cx, cy, radius, axes, gridPolygons, valuePolygon };
}

export function resolveTierDisplay(radar: RadarResult): {
  titleZh: string;
  subtitleEn: string;
  badgeText: string;
  isProvisional: boolean;
} {
  if (!radar.tier) {
    return {
      titleZh: '待定级',
      subtitleEn: 'Unranked',
      badgeText: '需同时具备力量与有氧数据',
      isProvisional: true,
    };
  }
  return {
    titleZh: radar.tier.nameZh,
    subtitleEn: radar.tier.nameEn,
    badgeText: radar.isProvisional ? '估算段位（待解锁全部维度）' : '正式混合段位',
    isProvisional: radar.isProvisional,
  };
}

export interface VolumeBarLayout {
  scaleMax: number;
  strengthPct: number;
  cardioPct: number;
  mevPct: number;
  mavMinPct: number;
  mavMaxPct: number;
  mrvPct: number;
  zoneLabelZh: string;
}

export function buildVolumeBarLayout(item: MuscleVolumeItem): VolumeBarLayout {
  const mev = safeNonNeg(item.mev);
  const mavMin = safeNonNeg(item.mavMin);
  const mavMax = safeNonNeg(item.mavMax);
  const mrv = safeNonNeg(item.mrv);
  const strengthEffectiveSets = safeNonNeg(item.strengthEffectiveSets);
  const cardioEquivSets = safeNonNeg(item.cardioEquivSets);
  const totalEquivSets = safeNonNeg(item.totalEquivSets);
  const scaleMax = Math.max(mrv * 1.15, totalEquivSets * 1.1, 10);
  const pct = (v: number) => Math.max(0, Math.min(100, (safeNonNeg(v) / scaleMax) * 100));
  return {
    scaleMax,
    strengthPct: pct(strengthEffectiveSets),
    cardioPct: pct(cardioEquivSets),
    mevPct: pct(mev),
    mavMinPct: pct(mavMin),
    mavMaxPct: pct(mavMax),
    mrvPct: pct(mrv),
    zoneLabelZh: VOLUME_ZONE_LABELS_ZH[item.zoneStatus],
  };
}

export function formatDurationMmSs(seconds: number): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) {
    return '—';
  }
  const safe = Math.max(0, Math.round(seconds));
  if (safe >= 3600) {
    const hours = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatPrValue(pr: Pick<PersonalRecord, 'recordType' | 'value'>): string {
  if (typeof pr.value !== 'number' || !Number.isFinite(pr.value)) {
    return '—';
  }
  switch (pr.recordType) {
    case 'e1rm':
    case 'max_weight':
    case 'session_volume':
      return `${pr.value.toFixed(1)} kg`;
    case 'cardio_5k':
    case 'cardio_10k':
    case 'cardio_half':
      return formatDurationMmSs(pr.value);
    case 'cardio_ef':
      return `${pr.value.toFixed(3)} m/bpm`;
  }
}

export type ExerciseTrendMetric = 'bestE1rmKg' | 'maxWeightKg' | 'sessionVolumeKg';

export interface ExerciseTrendGeometry {
  polylinePoints: string;
  dots: Array<{ x: number; y: number; value: number; localDate: string }>;
  minVal: number;
  maxVal: number;
}

export function buildExerciseTrendGeometry(
  points: ReadonlyArray<ExerciseTrendPoint>,
  metric: ExerciseTrendMetric,
  width: number,
  height: number
): ExerciseTrendGeometry {
  const padL = 40;
  const padR = 14;
  const padT = 14;
  const padB = 24;
  const plotW = Math.max(20, width - padL - padR);
  const plotH = Math.max(20, height - padT - padB);

  const valid = points
    .map((pt) => ({ localDate: pt.localDate, value: pt[metric] }))
    .filter(
      (entry): entry is { localDate: string; value: number } =>
        typeof entry.value === 'number' && Number.isFinite(entry.value) && entry.value > 0
    );

  if (valid.length === 0) {
    return { polylinePoints: '', dots: [], minVal: 0, maxVal: 0 };
  }

  const vals = valid.map((v) => v.value);
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const span = Math.max(5, rawMax - rawMin);
  const minVal = Math.max(0, rawMin - span * 0.15);
  const maxVal = rawMax + span * 0.15;

  const dots = valid.map((entry, idx) => {
    const x = valid.length === 1 ? padL + plotW / 2 : padL + (idx / (valid.length - 1)) * plotW;
    const y = padT + plotH - ((entry.value - minVal) / (maxVal - minVal)) * plotH;
    return { x, y, value: entry.value, localDate: entry.localDate };
  });

  return {
    polylinePoints: dots.map((d) => `${d.x.toFixed(1)},${d.y.toFixed(1)}`).join(' '),
    dots,
    minVal,
    maxVal,
  };
}

export interface GoldenM6DemoBundle {
  labelZh: string;
  today: Record<HeatmapView, TodayInsightsResponse>;
  loadSeries: LoadSeriesPoint[];
  muscleVolume: MuscleVolumeItem[];
  hexagon: HexagonInsightsResponse;
}

function buildIsoDay(baseIso: string, offsetDays: number): string {
  const ms = Date.parse(`${baseIso}T00:00:00Z`) + offsetDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export function buildGoldenM6DemoBundle(): GoldenM6DemoBundle {
  const endDate = '2026-11-05';
  const wedEndMs = Date.parse('2026-11-04T11:00:00Z');
  const thuRunMs = wedEndMs + 18 * 3_600_000;

  const fatigueEvents = [
    {
      id: 'demo-wed-legs',
      title: '下肢力量课（深蹲+RDL+腿举）',
      source: 'strength' as const,
      endedAtMs: wedEndMs,
      fatigueByMuscle: {
        quads: 88,
        hamstrings: 72,
        glutes: 84,
        abs: 28,
        adductors: 40,
        calves: 22,
      },
    },
    {
      id: 'demo-thu-tempo',
      title: '10km 节奏跑',
      source: 'cardio' as const,
      endedAtMs: thuRunMs,
      fatigueByMuscle: {
        quads: 36,
        hamstrings: 32,
        glutes: 24,
        calves: 54,
        tibialis: 44,
      },
    },
  ];

  const makeToday = (view: HeatmapView): TodayInsightsResponse => ({
    localDate: endDate,
    view,
    acwr: GOLDEN_DEMO.ewma,
    recoveryByMuscle: computeMuscleRecoverySnapshot(fatigueEvents, thuRunMs, view),
    activeWarnings: GOLDEN_DEMO.warnings,
    weeklySummary: {
      weekStart: '2026-11-02',
      weekEnd: '2026-11-08',
      strengthSessions: 2,
      cardioSessions: 2,
      strengthLoadAu: Number(GOLDEN_DEMO.strLoad.value.toFixed(1)),
      cardioLoadAu: Number(GOLDEN_DEMO.cardioLoad.value.toFixed(1)),
      totalLoadAu: Number((GOLDEN_DEMO.strLoad.value + GOLDEN_DEMO.cardioLoad.value).toFixed(1)),
      cardioDistanceM: 18500,
    },
    pendingCardioCount: 0,
  });

  const dailyLoads: Array<{ localDate: string; str: number; cardio: number }> = Array.from(
    { length: 28 },
    (_, i) => {
      const offset = i - 27;
      const localDate = buildIsoDay(endDate, offset);
      if (offset === -1) return { localDate, str: GOLDEN_DEMO.strLoad.value, cardio: 0 };
      if (offset === 0) return { localDate, str: 0, cardio: GOLDEN_DEMO.cardioLoad.value };
      const mod = i % 7;
      if (mod === 0 || mod === 3) return { localDate, str: 78, cardio: 0 };
      if (mod === 1 || mod === 5) return { localDate, str: 0, cardio: 62 };
      if (mod === 4) return { localDate, str: 54, cardio: 48 };
      return { localDate, str: 0, cardio: 0 };
    }
  );

  const ewmaRows = computeEwmaSeries(
    dailyLoads.map((d, idx) => ({
      localDate: d.localDate,
      totalLoadAu: d.str + d.cardio,
      daysSinceFirstWorkout: 4 + idx,
    })),
    46,
    46
  );

  const loadSeries: LoadSeriesPoint[] = dailyLoads.map((d, idx) => {
    const ewma = ewmaRows[idx]!;
    return {
      ...ewma,
      strengthLoadAu: Number(d.str.toFixed(1)),
      cardioLoadAu: Number(d.cardio.toFixed(1)),
      restingHr: idx % 2 === 0 ? 57 + (idx % 3) : null,
      hrvSdnnMs: idx % 2 === 0 ? 64 + (idx % 9) : null,
      activeWarnings: idx === dailyLoads.length - 1 ? GOLDEN_DEMO.warnings : [],
    };
  });

  const rawVol = computeWeeklyMuscleVolume([
    {
      sessionId: '00000000-0000-4000-8000-000000000001',
      title: '下肢力量课（深蹲+RDL+腿举）',
      sessionType: 'strength',
      startedAt: '2026-11-04T09:30:00Z',
      effectiveSetsByMuscle: {
        quads: 7,
        hamstrings: 4,
        glutes: 6,
        chest: 8,
        lats: 6,
        mid_back: 5,
        front_delts: 4,
        side_delts: 4,
        biceps: 3,
        triceps: 4,
        abs: 4,
        calves: 2,
      },
      cardioImpactByMuscle: {},
    },
    {
      sessionId: '00000000-0000-4000-8000-000000000002',
      title: '10km 节奏跑',
      sessionType: 'cardio',
      startedAt: '2026-11-05T05:00:00Z',
      effectiveSetsByMuscle: {},
      cardioImpactByMuscle: {
        quads: 36,
        hamstrings: 32,
        glutes: 24,
        calves: 54,
        tibialis: 44,
      },
    },
  ]);

  const rawVolById = new Map(rawVol.map((item) => [item.muscleId, item]));
  const muscleVolume: MuscleVolumeItem[] = MUSCLE_IDS.map((muscleId) => {
    const v = rawVolById.get(muscleId)!;
    return {
      muscleId,
      strengthEffectiveSets: v.strengthEffectiveSets,
      cardioEquivSets: v.cardioEquivSets,
      totalEquivSets: v.totalEquivSets,
      mev: v.mev,
      mavMin: v.mavMin,
      mavMax: v.mavMax,
      mrv: v.mrv,
      zoneStatus: v.zoneStatus,
      formulaId: 'CARDIO_EQUIV_SETS_V1',
      topContributors: v.topContributors.slice(0, 3).map((c) => ({
        sessionId: c.sessionId,
        title: c.title,
        sessionType: c.sessionType,
        startedAt: c.startedAt,
        effectiveSets: c.effectiveSets,
        cardioEquivSets: c.cardioEquivSets,
        totalEquivSets: c.totalEquivSets,
      })),
    };
  });

  const hexSummary = computeHexagonInsightsSummary({
    sex: 'male',
    bodyweightKg: 75,
    upperPushE1rmKg: 90,
    upperPullE1rmKg: 97.5,
    lowerStrengthE1rmKg: 120,
    coreFunctionalTotalKg: 65,
    bestVdot: GOLDEN_DEMO.vdot,
    longestRunKm: 14,
    weeklyAvgCardioAu: 185,
    bestEfficiencyFactor: GOLDEN_DEMO.ef,
  });

  return {
    labelZh: '算例 A 离线演示',
    today: {
      combined: makeToday('combined'),
      strength_only: makeToday('strength_only'),
      cardio_only: makeToday('cardio_only'),
    },
    loadSeries,
    muscleVolume,
    hexagon: {
      radar: hexSummary.radar,
      imbalanceDiagnosisZh: hexSummary.imbalanceDiagnosisZh,
      promotionTargets: hexSummary.promotionTargets.slice(0, 3),
      updatedAt: '2026-11-05T06:00:00Z',
    },
  };
}
