import {
  RADAR_AXES,
  type PromotionTarget,
  type RadarAxis,
  type Sex,
} from '@forgestride/shared-types';
import { interpolateLinear } from './strength';
import type { HexagonInsightsSummary, RadarResult, TierMeta } from './types';

type AnchorList = ReadonlyArray<readonly [number, number]>;

const MALE_ANCHORS: Record<Exclude<RadarAxis, 'aerobic_endurance'>, AnchorList> = {
  upper_push: [
    [0.4, 0],
    [0.65, 25],
    [0.95, 50],
    [1.2, 70],
    [1.5, 85],
    [1.85, 100],
  ],
  upper_pull: [
    [0.6, 0],
    [0.9, 25],
    [1.15, 50],
    [1.35, 70],
    [1.6, 85],
    [1.9, 100],
  ],
  lower_strength: [
    [0.6, 0],
    [1.0, 25],
    [1.35, 50],
    [1.7, 70],
    [2.1, 85],
    [2.6, 100],
  ],
  core_functional: [
    [0.3, 0],
    [0.5, 25],
    [0.75, 50],
    [1.0, 70],
    [1.25, 85],
    [1.55, 100],
  ],
  aerobic_speed: [
    [22, 0],
    [30, 25],
    [38, 50],
    [45, 70],
    [53, 85],
    [62, 100],
  ],
};

const FEMALE_ANCHORS: Record<Exclude<RadarAxis, 'aerobic_endurance'>, AnchorList> = {
  upper_push: [
    [0.2, 0],
    [0.4, 25],
    [0.6, 50],
    [0.8, 70],
    [1.05, 85],
    [1.3, 100],
  ],
  upper_pull: [
    [0.4, 0],
    [0.65, 25],
    [0.85, 50],
    [1.05, 70],
    [1.25, 85],
    [1.5, 100],
  ],
  lower_strength: [
    [0.45, 0],
    [0.75, 25],
    [1.05, 50],
    [1.35, 70],
    [1.7, 85],
    [2.1, 100],
  ],
  core_functional: [
    [0.2, 0],
    [0.35, 25],
    [0.55, 50],
    [0.75, 70],
    [0.95, 85],
    [1.2, 100],
  ],
  aerobic_speed: [
    [18, 0],
    [25, 25],
    [33, 50],
    [40, 70],
    [47, 85],
    [55, 100],
  ],
};

const LONGEST_RUN_KM_ANCHORS: AnchorList = [
  [2, 0],
  [5, 25],
  [10, 50],
  [21.1, 75],
  [32, 90],
  [42.2, 100],
];

const WEEKLY_CARDIO_AU_ANCHORS: AnchorList = [
  [0, 0],
  [60, 25],
  [140, 50],
  [220, 70],
  [320, 85],
  [450, 100],
];

const EF_MALE_ANCHORS: AnchorList = [
  [0.9, 0],
  [1.1, 25],
  [1.3, 50],
  [1.5, 70],
  [1.7, 85],
  [1.95, 100],
];

const EF_FEMALE_ANCHORS: AnchorList = [
  [0.75, 0],
  [0.95, 25],
  [1.15, 50],
  [1.35, 70],
  [1.55, 85],
  [1.8, 100],
];

function midpointAnchors(a: AnchorList, b: AnchorList): AnchorList {
  return a.map((pair, idx) => {
    const other = b[idx] ?? pair;
    return [(pair[0] + other[0]) / 2, pair[1]] as const;
  });
}

function getAxisAnchors(
  sex: Sex,
  axis: Exclude<RadarAxis, 'aerobic_endurance'>
): AnchorList {
  if (sex === 'male') return MALE_ANCHORS[axis];
  if (sex === 'female') return FEMALE_ANCHORS[axis];
  return midpointAnchors(MALE_ANCHORS[axis], FEMALE_ANCHORS[axis]);
}

function getEfAnchors(sex: Sex): AnchorList {
  if (sex === 'male') return EF_MALE_ANCHORS;
  if (sex === 'female') return EF_FEMALE_ANCHORS;
  return midpointAnchors(EF_MALE_ANCHORS, EF_FEMALE_ANCHORS);
}

export const TIER_TABLE: ReadonlyArray<TierMeta> = [
  {
    id: 'iron',
    nameZh: '铁阶',
    nameEn: 'Iron',
    minScore: 0,
    maxScore: 25,
    descriptionZh: '刚踏入双修大门，建立基础动作与有氧习惯',
  },
  {
    id: 'bronze',
    nameZh: '青铜',
    nameEn: 'Bronze',
    minScore: 25,
    maxScore: 40,
    descriptionZh: '初步成型，开始具备稳定训练节奏',
  },
  {
    id: 'silver',
    nameZh: '白银',
    nameEn: 'Silver',
    minScore: 40,
    maxScore: 55,
    descriptionZh: '规律进阶，力量与耐力明显高于普通人群',
  },
  {
    id: 'gold',
    nameZh: '黄金',
    nameEn: 'Gold',
    minScore: 55,
    maxScore: 70,
    descriptionZh: '成熟双修玩家，可兼顾体态力量与 10km/半马',
  },
  {
    id: 'platinum',
    nameZh: '铂金',
    nameEn: 'Platinum',
    minScore: 70,
    maxScore: 82,
    descriptionZh: '强悍混合体能，HYROX 进阶竞争水准',
  },
  {
    id: 'diamond',
    nameZh: '钻石',
    nameEn: 'Diamond',
    minScore: 82,
    maxScore: 92,
    descriptionZh: '稀缺级全能选手，力量与心肺双双出众',
  },
  {
    id: 'apex',
    nameZh: '巅峰',
    nameEn: 'Apex',
    minScore: 92,
    maxScore: 100,
    descriptionZh: '精英级双修体能天花板',
  },
];

export function resolveTier(score: number): TierMeta {
  const clamped = Number.isNaN(score) ? 0 : Math.max(0, Math.min(100, score));
  for (let i = 0; i < TIER_TABLE.length - 1; i++) {
    const tier = TIER_TABLE[i];
    if (tier && clamped < tier.maxScore) {
      return tier;
    }
  }
  return TIER_TABLE[TIER_TABLE.length - 1]!;
}

/**
 * Converts a lift e1RM (or best session W_eff for carry/sled moves) into its
 * anchor-benchmark equivalent weight for hexagon radar scoring.
 */
export function applyRadarBenchmarkRatio(
  e1rmKg: number,
  radarBenchmarkRatio?: number | null
): number {
  if (!Number.isFinite(e1rmKg) || e1rmKg <= 0) {
    return 0;
  }
  if (
    typeof radarBenchmarkRatio === 'number' &&
    Number.isFinite(radarBenchmarkRatio) &&
    radarBenchmarkRatio > 0
  ) {
    return e1rmKg * radarBenchmarkRatio;
  }
  return e1rmKg;
}

/** Jack Daniels / Gilbert VDOT approximation for runs >= 3km. */
export function computeVDOT(distanceM: number, durationMin: number): number | null {
  if (
    !Number.isFinite(distanceM) ||
    !Number.isFinite(durationMin) ||
    distanceM < 3000 ||
    durationMin <= 0
  ) {
    return null;
  }
  const v = distanceM / durationMin; // m/min
  const vo2 = -4.6 + 0.182258 * v + 0.000104 * v * v;
  const pctMax =
    0.8 +
    0.1894393 * Math.exp(-0.012778 * durationMin) +
    0.2989558 * Math.exp(-0.1932605 * durationMin);
  if (!Number.isFinite(vo2) || vo2 <= 0 || !Number.isFinite(pctMax) || pctMax <= 0) {
    return null;
  }
  const vdot = vo2 / pctMax;
  return Number.isFinite(vdot) && vdot > 0 ? vdot : null;
}

export interface HexagonRadarInput {
  sex: Sex;
  bodyweightKg: number;
  upperPushE1rmKg?: number;
  upperPullE1rmKg?: number;
  lowerStrengthE1rmKg?: number;
  coreFunctionalTotalKg?: number;
  bestVdot?: number;
  longestRunKm?: number;
  weeklyAvgCardioAu?: number;
  bestEfficiencyFactor?: number;
}

const STRENGTH_AXES: ReadonlyArray<RadarAxis> = [
  'upper_push',
  'upper_pull',
  'lower_strength',
  'core_functional',
];

const CARDIO_AXES: ReadonlyArray<RadarAxis> = ['aerobic_speed', 'aerobic_endurance'];

export function computeHexagonRadar(input: HexagonRadarInput): RadarResult {
  const axisScores: Partial<Record<RadarAxis, number>> = {};
  const bw = input.bodyweightKg;

  if (Number.isFinite(bw) && bw > 0) {
    if (
      typeof input.upperPushE1rmKg === 'number' &&
      Number.isFinite(input.upperPushE1rmKg) &&
      input.upperPushE1rmKg > 0
    ) {
      axisScores.upper_push = interpolateLinear(
        input.upperPushE1rmKg / bw,
        getAxisAnchors(input.sex, 'upper_push')
      );
    }
    if (
      typeof input.upperPullE1rmKg === 'number' &&
      Number.isFinite(input.upperPullE1rmKg) &&
      input.upperPullE1rmKg > 0
    ) {
      axisScores.upper_pull = interpolateLinear(
        input.upperPullE1rmKg / bw,
        getAxisAnchors(input.sex, 'upper_pull')
      );
    }
    if (
      typeof input.lowerStrengthE1rmKg === 'number' &&
      Number.isFinite(input.lowerStrengthE1rmKg) &&
      input.lowerStrengthE1rmKg > 0
    ) {
      axisScores.lower_strength = interpolateLinear(
        input.lowerStrengthE1rmKg / bw,
        getAxisAnchors(input.sex, 'lower_strength')
      );
    }
    if (
      typeof input.coreFunctionalTotalKg === 'number' &&
      Number.isFinite(input.coreFunctionalTotalKg) &&
      input.coreFunctionalTotalKg > 0
    ) {
      axisScores.core_functional = interpolateLinear(
        input.coreFunctionalTotalKg / bw,
        getAxisAnchors(input.sex, 'core_functional')
      );
    }
  }

  if (
    typeof input.bestVdot === 'number' &&
    Number.isFinite(input.bestVdot) &&
    input.bestVdot > 0
  ) {
    axisScores.aerobic_speed = interpolateLinear(
      input.bestVdot,
      getAxisAnchors(input.sex, 'aerobic_speed')
    );
  }

  if (
    typeof input.longestRunKm === 'number' &&
    Number.isFinite(input.longestRunKm) &&
    input.longestRunKm >= 0 &&
    typeof input.weeklyAvgCardioAu === 'number' &&
    Number.isFinite(input.weeklyAvgCardioAu) &&
    input.weeklyAvgCardioAu >= 0 &&
    typeof input.bestEfficiencyFactor === 'number' &&
    Number.isFinite(input.bestEfficiencyFactor) &&
    input.bestEfficiencyFactor > 0
  ) {
    const sLongest = interpolateLinear(input.longestRunKm, LONGEST_RUN_KM_ANCHORS);
    const sWeeklyAu = interpolateLinear(input.weeklyAvgCardioAu, WEEKLY_CARDIO_AU_ANCHORS);
    const sEf = interpolateLinear(input.bestEfficiencyFactor, getEfAnchors(input.sex));
    axisScores.aerobic_endurance = 0.45 * sLongest + 0.35 * sWeeklyAu + 0.2 * sEf;
  }

  const unlockedAxes = RADAR_AXES.filter((axis) => typeof axisScores[axis] === 'number');
  const missingAxes = RADAR_AXES.filter((axis) => typeof axisScores[axis] !== 'number');

  const unlockedStrength = STRENGTH_AXES.map((a) => axisScores[a]).filter(
    (v): v is number => typeof v === 'number'
  );
  const unlockedCardio = CARDIO_AXES.map((a) => axisScores[a]).filter(
    (v): v is number => typeof v === 'number'
  );

  const strengthAvg =
    unlockedStrength.length > 0
      ? unlockedStrength.reduce((sum, v) => sum + v, 0) / unlockedStrength.length
      : null;
  const cardioAvg =
    unlockedCardio.length > 0
      ? unlockedCardio.reduce((sum, v) => sum + v, 0) / unlockedCardio.length
      : null;

  let strongestAxis: RadarAxis | null = null;
  let weakestAxis: RadarAxis | null = null;
  for (const axis of unlockedAxes) {
    const score = axisScores[axis]!;
    if (strongestAxis === null || score > axisScores[strongestAxis]!) {
      strongestAxis = axis;
    }
    if (weakestAxis === null || score < axisScores[weakestAxis]!) {
      weakestAxis = axis;
    }
  }

  // Case 1: missing either strength or cardio completely
  if (unlockedStrength.length === 0 || unlockedCardio.length === 0) {
    return {
      axisScores,
      unlockedAxes,
      missingAxes,
      strengthAvg,
      cardioAvg,
      gap: null,
      balanceModifier: 0,
      totalScore: null,
      tier: null,
      isProvisional: true,
      isEligibleForHybridTier: false,
      strongestAxis,
      weakestAxis,
      statusMessageZh:
        unlockedStrength.length === 0
          ? '待完成至少 1 次力量评估激活双修评估'
          : '待完成至少 1 次有氧激活双修评估',
    };
  }

  // Case 2: provisional (has both domains, but < 6 axes unlocked)
  if (missingAxes.length > 0) {
    const meanScore =
      unlockedAxes.reduce((sum, a) => sum + axisScores[a]!, 0) / unlockedAxes.length;
    const clamped = Math.max(0, Math.min(100, meanScore));
    return {
      axisScores,
      unlockedAxes,
      missingAxes,
      strengthAvg,
      cardioAvg,
      gap: Math.abs(strengthAvg! - cardioAvg!),
      balanceModifier: 0,
      totalScore: clamped,
      tier: resolveTier(clamped),
      isProvisional: true,
      isEligibleForHybridTier: true,
      strongestAxis,
      weakestAxis,
      statusMessageZh: `估算段位，待解锁 ${missingAxes.length} 项`,
    };
  }

  // Case 3: full certified 6-axis rating with balance modifier
  const meanScore =
    unlockedAxes.reduce((sum, a) => sum + axisScores[a]!, 0) / unlockedAxes.length;
  const gap = Math.abs(strengthAvg! - cardioAvg!);
  let balanceModifier = 0;
  if (gap <= 5.0) {
    balanceModifier = 2.0;
  } else if (gap > 10.0) {
    balanceModifier = -Math.min(8.0, (gap - 10.0) * 0.25);
  }
  const totalScore = Math.max(0, Math.min(100, meanScore + balanceModifier));
  const tier = resolveTier(totalScore);

  return {
    axisScores,
    unlockedAxes,
    missingAxes,
    strengthAvg,
    cardioAvg,
    gap,
    balanceModifier,
    totalScore,
    tier,
    isProvisional: false,
    isEligibleForHybridTier: true,
    strongestAxis,
    weakestAxis,
    statusMessageZh: `正式认证段位：${tier.nameZh}（${tier.nameEn}）`,
  };
}

const AXIS_LABEL_ZH: Record<RadarAxis, string> = {
  upper_push: '上肢推',
  upper_pull: '上肢拉',
  lower_strength: '下肢力量',
  core_functional: '核心与功能耐力',
  aerobic_speed: '有氧速度',
  aerobic_endurance: '有氧耐力',
};

const AXIS_UNLOCK_HINT_ZH: Record<RadarAxis, string> = {
  upper_push: '记录 1 次卧推或上肢推 benchmark 正式组以解锁上肢推维度',
  upper_pull: '记录 1 次引体向上或划船 benchmark 正式组以解锁上肢拉维度',
  lower_strength: '记录 1 次深蹲或硬拉 benchmark 正式组以解锁下肢力量维度',
  core_functional: '记录 1 次农夫行走/雪橇等核心功能动作以解锁核心与功能耐力维度',
  aerobic_speed: '完成 1 次 ≥3km 跑步并记录时长以解锁有氧速度维度',
  aerobic_endurance: '累计带心率 ≥20 分钟有氧及周负荷数据以解锁有氧耐力维度',
};

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function round1(value: number): number {
  const rounded = Math.round(value * 10) / 10;
  return rounded === 0 ? 0 : rounded;
}

function formatSecMmSs(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function inverseInterpolateLinear(targetScore: number, anchors: AnchorList): number {
  return interpolateLinear(
    targetScore,
    anchors.map(([x, y]) => [y, x] as const)
  );
}

/**
 * Bisects Daniels/Gilbert VDOT over [10, 90] min to estimate the equivalent
 * 5 km time in seconds. Returns null when targetVdot is out of range.
 */
function vdotTo5kSec(targetVdot: number): number | null {
  if (!Number.isFinite(targetVdot)) return null;
  let loMin = 10;
  let hiMin = 90;
  const maxVdot = computeVDOT(5000, loMin);
  const minVdot = computeVDOT(5000, hiMin);
  if (maxVdot === null || minVdot === null) return null;
  if (targetVdot > maxVdot || targetVdot < minVdot) return null;

  for (let i = 0; i < 50; i++) {
    const mid = (loMin + hiMin) / 2;
    const v = computeVDOT(5000, mid);
    if (v === null) return null;
    if (v > targetVdot) {
      loMin = mid;
    } else {
      hiMin = mid;
    }
  }
  return Math.round(((loMin + hiMin) / 2) * 60);
}

function getStrengthCurrentKg(
  input: HexagonRadarInput,
  axis: 'upper_push' | 'upper_pull' | 'lower_strength' | 'core_functional'
): number | undefined {
  switch (axis) {
    case 'upper_push':
      return input.upperPushE1rmKg;
    case 'upper_pull':
      return input.upperPullE1rmKg;
    case 'lower_strength':
      return input.lowerStrengthE1rmKg;
    case 'core_functional':
      return input.coreFunctionalTotalKg;
  }
}

export function diagnoseRadarImbalance(radar: RadarResult): string {
  if (radar.unlockedAxes.length === 0) {
    return '尚未解锁任何评估维度，请先完成力量与有氧训练以建立双修画像。';
  }
  if (radar.strengthAvg !== null && radar.cardioAvg === null) {
    return '当前仅解锁力量维度，待完成至少 1 次有氧训练（建议 ≥3km 跑步）以开启双修均衡评估。';
  }
  if (radar.cardioAvg !== null && radar.strengthAvg === null) {
    return '当前仅解锁有氧维度，待完成至少 1 次力量 benchmark 训练以开启双修均衡评估。';
  }

  const strengthAvg = radar.strengthAvg ?? 0;
  const cardioAvg = radar.cardioAvg ?? 0;
  const gap = radar.gap ?? Math.abs(strengthAvg - cardioAvg);
  const strongestLabel = radar.strongestAxis ? AXIS_LABEL_ZH[radar.strongestAxis] : '强项维度';
  const weakestLabel = radar.weakestAxis ? AXIS_LABEL_ZH[radar.weakestAxis] : '弱项维度';
  const suffix = radar.isProvisional ? '（基于已解锁维度估算）' : '';

  if (gap <= 5.0) {
    const bonusNote = !radar.isProvisional ? '，已获 +2.0 均衡奖励' : '';
    return `双修均衡型：力量与有氧差距仅 ${gap.toFixed(1)} 分${bonusNote}，继续维持全面进步${suffix}。`;
  }

  const leanLabel = strengthAvg >= cardioAvg ? '力量' : '有氧';
  if (gap <= 10.0) {
    return `${leanLabel}略高于${leanLabel === '力量' ? '有氧' : '力量'}（差距 ${gap.toFixed(1)} 分）：强项为${strongestLabel}，建议补强${weakestLabel}，将差距压至 5.0 分内可享 +2.0 均衡奖励${suffix}。`;
  }

  const skewLabel = strengthAvg >= cardioAvg ? '力量偏科型' : '铁人偏科型';
  const penaltyNote =
    !radar.isProvisional && radar.balanceModifier < 0
      ? `（当前扣分 ${Math.abs(radar.balanceModifier).toFixed(2)} 分）`
      : '';
  return `${skewLabel}：强项为${strongestLabel}，力量与有氧差距达 ${gap.toFixed(1)} 分${penaltyNote}，优先提升${weakestLabel}收益最大${suffix}。`;
}

function buildEnduranceTarget(
  currentScore: number,
  targetAxisScore: number,
  targetTier: TierMeta,
  input: HexagonRadarInput
): PromotionTarget {
  const gapPts = targetAxisScore - currentScore;
  const clampedCur = clampScore(currentScore);
  const longestKm =
    typeof input.longestRunKm === 'number' &&
    Number.isFinite(input.longestRunKm) &&
    input.longestRunKm >= 0
      ? input.longestRunKm
      : null;
  const weeklyAu =
    typeof input.weeklyAvgCardioAu === 'number' &&
    Number.isFinite(input.weeklyAvgCardioAu) &&
    input.weeklyAvgCardioAu >= 0
      ? input.weeklyAvgCardioAu
      : null;
  const ef =
    typeof input.bestEfficiencyFactor === 'number' &&
    Number.isFinite(input.bestEfficiencyFactor) &&
    input.bestEfficiencyFactor > 0
      ? input.bestEfficiencyFactor
      : null;

  if (longestKm !== null && weeklyAu !== null && ef !== null && gapPts > 0) {
    const sLongest = interpolateLinear(longestKm, LONGEST_RUN_KM_ANCHORS);
    const sWeeklyAu = interpolateLinear(weeklyAu, WEEKLY_CARDIO_AU_ANCHORS);
    const sEf = interpolateLinear(ef, getEfAnchors(input.sex));

    interface SubOption {
      neededSub: number;
      deltaValue: number;
      unit: string;
      actionZh: string;
    }

    const candidates: SubOption[] = [];

    const neededLongestSub = sLongest + gapPts / 0.45;
    if (neededLongestSub <= 100 && neededLongestSub > sLongest) {
      const targetKm = inverseInterpolateLinear(neededLongestSub, LONGEST_RUN_KM_ANCHORS);
      const deltaKm = round1(Math.max(0.5, targetKm - longestKm));
      const displayTargetKm = round1(longestKm + deltaKm);
      candidates.push({
        neededSub: neededLongestSub,
        deltaValue: deltaKm,
        unit: 'km',
        actionZh: `有氧耐力冲击${targetTier.nameZh}：单次最长跑提升至 ${displayTargetKm.toFixed(1)} km（+${deltaKm.toFixed(1)} km）`,
      });
    }

    const neededWeeklySub = sWeeklyAu + gapPts / 0.35;
    if (neededWeeklySub <= 100 && neededWeeklySub > sWeeklyAu) {
      const targetAu = Math.ceil(
        inverseInterpolateLinear(neededWeeklySub, WEEKLY_CARDIO_AU_ANCHORS)
      );
      const deltaAu = Math.max(1, Math.round(targetAu - weeklyAu));
      const displayTargetAu = Math.round(weeklyAu + deltaAu);
      candidates.push({
        neededSub: neededWeeklySub,
        deltaValue: deltaAu,
        unit: 'AU',
        actionZh: `有氧耐力冲击${targetTier.nameZh}：周均有氧负荷提升至 ${displayTargetAu} AU（+${deltaAu} AU）`,
      });
    }

    const neededEfSub = sEf + gapPts / 0.2;
    if (neededEfSub <= 100 && neededEfSub > sEf) {
      const targetEf =
        Math.ceil(inverseInterpolateLinear(neededEfSub, getEfAnchors(input.sex)) * 100) /
        100;
      const deltaEf = Math.max(0.01, Math.round((targetEf - ef) * 100) / 100);
      const displayTargetEf = Math.round((ef + deltaEf) * 100) / 100;
      candidates.push({
        neededSub: neededEfSub,
        deltaValue: deltaEf,
        unit: 'EF',
        actionZh: `有氧耐力冲击${targetTier.nameZh}：有氧效率系数 EF 提升至 ${displayTargetEf.toFixed(2)}（+${deltaEf.toFixed(2)}）`,
      });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.neededSub - b.neededSub);
      const best = candidates[0]!;
      return {
        axis: 'aerobic_endurance',
        currentScore: clampedCur,
        targetTier: targetTier.id,
        actionZh: best.actionZh,
        deltaValue: best.deltaValue,
        unit: best.unit,
      };
    }
  }

  const deltaPts = round1(Math.max(0, gapPts));
  return {
    axis: 'aerobic_endurance',
    currentScore: clampedCur,
    targetTier: targetTier.id,
    actionZh: `有氧耐力冲击${targetTier.nameZh}：协同拉长单次跑量、提高周负荷并稳步提升 EF（需 +${deltaPts.toFixed(1)} 分）`,
    deltaValue: deltaPts,
    unit: 'pts',
  };
}

function buildUnlockedTarget(
  axis: RadarAxis,
  currentScore: number,
  targetTier: TierMeta,
  tierThresholdScore: number,
  input: HexagonRadarInput
): PromotionTarget {
  const clampedCur = clampScore(currentScore);
  const targetAxisScore =
    clampedCur < tierThresholdScore
      ? tierThresholdScore
      : Math.min(100, clampedCur + 5);

  if (axis === 'aerobic_endurance') {
    return buildEnduranceTarget(clampedCur, targetAxisScore, targetTier, input);
  }

  if (axis === 'aerobic_speed') {
    const targetVdot = inverseInterpolateLinear(
      targetAxisScore,
      getAxisAnchors(input.sex, 'aerobic_speed')
    );
    const curVdot = input.bestVdot;
    if (
      typeof curVdot === 'number' &&
      Number.isFinite(curVdot) &&
      curVdot > 0
    ) {
      const cur5k = vdotTo5kSec(curVdot);
      const tgt5k = vdotTo5kSec(targetVdot);
      if (cur5k !== null && tgt5k !== null && cur5k > tgt5k) {
        const deltaSec = Math.max(1, cur5k - tgt5k);
        return {
          axis,
          currentScore: clampedCur,
          targetTier: targetTier.id,
          actionZh: `有氧速度冲击${targetTier.nameZh}：5km 等效成绩提升至 ${formatSecMmSs(tgt5k)}（快 ${deltaSec} 秒）`,
          deltaValue: deltaSec,
          unit: 'sec',
        };
      }
    }
    const deltaPts = round1(Math.max(0, targetAxisScore - clampedCur));
    return {
      axis,
      currentScore: clampedCur,
      targetTier: targetTier.id,
      actionZh: `有氧速度冲击${targetTier.nameZh}：VDOT 提升至 ${targetVdot.toFixed(1)}（约 +${deltaPts.toFixed(1)} 分）`,
      deltaValue: deltaPts,
      unit: 'pts',
    };
  }

  const label = AXIS_LABEL_ZH[axis];
  const bw = input.bodyweightKg;
  const currentKg = getStrengthCurrentKg(input, axis);
  if (
    Number.isFinite(bw) &&
    bw > 0 &&
    typeof currentKg === 'number' &&
    Number.isFinite(currentKg) &&
    currentKg > 0
  ) {
    const targetKg =
      inverseInterpolateLinear(targetAxisScore, getAxisAnchors(input.sex, axis)) * bw;
    if (Number.isFinite(targetKg) && targetKg > currentKg) {
      const diffKg = targetKg - currentKg;
      const deltaKg = Number.isFinite(diffKg * 2)
        ? Math.max(0.5, Math.ceil(diffKg * 2) / 2)
        : diffKg;
      const rawDisplayTargetKg = currentKg + deltaKg;
      if (
        Number.isFinite(deltaKg) &&
        Number.isFinite(rawDisplayTargetKg) &&
        Number.isFinite(rawDisplayTargetKg * 10)
      ) {
        const displayTargetKg = round1(rawDisplayTargetKg);
        if (Number.isFinite(displayTargetKg)) {
          return {
            axis,
            currentScore: clampedCur,
            targetTier: targetTier.id,
            actionZh: `${label}冲击${targetTier.nameZh}：等效 1RM 提升至 ${displayTargetKg.toFixed(1)} kg（+${deltaKg.toFixed(1)} kg）`,
            deltaValue: deltaKg,
            unit: 'kg',
          };
        }
      }
    }
  }

  const deltaPts = round1(Math.max(0, targetAxisScore - clampedCur));
  return {
    axis,
    currentScore: clampedCur,
    targetTier: targetTier.id,
    actionZh: `${label}冲击${targetTier.nameZh}：稳步提升至 ${targetAxisScore.toFixed(0)} 分（+${deltaPts.toFixed(1)} 分）`,
    deltaValue: deltaPts,
    unit: 'pts',
  };
}

export function computePromotionTargets(
  radar: RadarResult,
  input: HexagonRadarInput
): PromotionTarget[] {
  const MAX_TARGETS = 3;

  // Case 1: unranked (missing either domain completely)
  if (radar.tier === null) {
    let axes: RadarAxis[];
    if (radar.unlockedAxes.length === 0) {
      axes = ['upper_push', 'lower_strength', 'aerobic_speed'];
    } else if (radar.cardioAvg === null) {
      const third =
        radar.missingAxes.find((a) => STRENGTH_AXES.includes(a)) ??
        radar.weakestAxis ??
        'lower_strength';
      axes = ['aerobic_speed', 'aerobic_endurance', third];
    } else {
      const third =
        radar.missingAxes.find((a) => CARDIO_AXES.includes(a)) ??
        radar.weakestAxis ??
        'aerobic_endurance';
      axes = ['upper_push', 'lower_strength', third];
    }

    const uniqueAxes: RadarAxis[] = [];
    for (const axis of axes) {
      if (!uniqueAxes.includes(axis)) uniqueAxes.push(axis);
    }

    return uniqueAxes.slice(0, MAX_TARGETS).map((axis) => {
      const rawScore = radar.axisScores[axis];
      return {
        axis,
        currentScore: typeof rawScore === 'number' ? clampScore(rawScore) : null,
        targetTier: 'iron',
        actionZh:
          typeof rawScore === 'number'
            ? `保持${AXIS_LABEL_ZH[axis]}并补齐另一大类维度以激活双修段位`
            : AXIS_UNLOCK_HINT_ZH[axis],
      };
    });
  }

  const tierIdx = TIER_TABLE.findIndex((t) => t.id === radar.tier?.id);
  const isApex = tierIdx < 0 || tierIdx >= TIER_TABLE.length - 1;
  const targetTier = isApex ? TIER_TABLE[TIER_TABLE.length - 1]! : TIER_TABLE[tierIdx + 1]!;
  const thresholdScore = isApex ? 100 : targetTier.minScore;

  const sortedUnlocked = [...radar.unlockedAxes].sort((a, b) => {
    const scoreA = radar.axisScores[a] ?? 0;
    const scoreB = radar.axisScores[b] ?? 0;
    if (scoreA !== scoreB) return scoreA - scoreB;
    return RADAR_AXES.indexOf(a) - RADAR_AXES.indexOf(b);
  });

  // Case 2: provisional (has both domains, but some axes missing)
  if (radar.missingAxes.length > 0) {
    const targets: PromotionTarget[] = [];
    const chosenMissing = radar.missingAxes.slice(0, 2);
    for (const axis of chosenMissing) {
      targets.push({
        axis,
        currentScore: null,
        targetTier: targetTier.id,
        actionZh: AXIS_UNLOCK_HINT_ZH[axis],
      });
    }
    for (const axis of sortedUnlocked) {
      if (targets.length >= MAX_TARGETS) break;
      const score = radar.axisScores[axis];
      if (typeof score !== 'number') continue;
      targets.push(buildUnlockedTarget(axis, score, targetTier, thresholdScore, input));
    }
    return targets.slice(0, MAX_TARGETS);
  }

  // Case 3: certified 6-axis rating
  const improvable = sortedUnlocked.filter((a) => (radar.axisScores[a] ?? 100) < 100);
  if (improvable.length === 0) {
    return sortedUnlocked.slice(0, 2).map((axis) => ({
      axis,
      currentScore: 100,
      targetTier: 'apex',
      actionZh: `${AXIS_LABEL_ZH[axis]}已达巅峰满分，保持当前训练强度与恢复节律`,
      deltaValue: 0,
      unit: 'pts',
    }));
  }

  return improvable.slice(0, MAX_TARGETS).map((axis) =>
    buildUnlockedTarget(axis, radar.axisScores[axis] ?? 0, targetTier, thresholdScore, input)
  );
}

export function computeHexagonInsightsSummary(
  input: HexagonRadarInput
): HexagonInsightsSummary {
  const radar = computeHexagonRadar(input);
  return {
    radar,
    imbalanceDiagnosisZh: diagnoseRadarImbalance(radar),
    promotionTargets: computePromotionTargets(radar, input),
  };
}
