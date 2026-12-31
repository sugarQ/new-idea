import { RADAR_AXES, type RadarAxis, type Sex } from '@forgestride/shared-types';
import { interpolateLinear } from './strength';
import type { RadarResult, TierMeta } from './types';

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
    maxScore: 24.9999,
    descriptionZh: '刚踏入双修大门，建立基础动作与有氧习惯',
  },
  {
    id: 'bronze',
    nameZh: '青铜',
    nameEn: 'Bronze',
    minScore: 25,
    maxScore: 39.9999,
    descriptionZh: '初步成型，开始具备稳定训练节奏',
  },
  {
    id: 'silver',
    nameZh: '白银',
    nameEn: 'Silver',
    minScore: 40,
    maxScore: 54.9999,
    descriptionZh: '规律进阶，力量与耐力明显高于普通人群',
  },
  {
    id: 'gold',
    nameZh: '黄金',
    nameEn: 'Gold',
    minScore: 55,
    maxScore: 69.9999,
    descriptionZh: '成熟双修玩家，可兼顾体态力量与 10km/半马',
  },
  {
    id: 'platinum',
    nameZh: '铂金',
    nameEn: 'Platinum',
    minScore: 70,
    maxScore: 81.9999,
    descriptionZh: '强悍混合体能，HYROX 进阶竞争水准',
  },
  {
    id: 'diamond',
    nameZh: '钻石',
    nameEn: 'Diamond',
    minScore: 82,
    maxScore: 91.9999,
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
  const clamped = Math.max(0, Math.min(100, score));
  for (const tier of TIER_TABLE) {
    if (clamped >= tier.minScore && clamped <= tier.maxScore) {
      return tier;
    }
  }
  return TIER_TABLE[TIER_TABLE.length - 1]!;
}

/** Jack Daniels / Gilbert VDOT approximation for runs >= 3km. */
export function computeVDOT(distanceM: number, durationMin: number): number | null {
  if (distanceM < 3000 || durationMin <= 0) return null;
  const v = distanceM / durationMin; // m/min
  const vo2 = -4.6 + 0.182258 * v + 0.000104 * v * v;
  const pctMax =
    0.8 +
    0.1894393 * Math.exp(-0.012778 * durationMin) +
    0.2989558 * Math.exp(-0.1932605 * durationMin);
  if (pctMax <= 0) return null;
  return vo2 / pctMax;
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

  if (bw > 0) {
    if (typeof input.upperPushE1rmKg === 'number' && input.upperPushE1rmKg > 0) {
      axisScores.upper_push = interpolateLinear(
        input.upperPushE1rmKg / bw,
        getAxisAnchors(input.sex, 'upper_push')
      );
    }
    if (typeof input.upperPullE1rmKg === 'number' && input.upperPullE1rmKg > 0) {
      axisScores.upper_pull = interpolateLinear(
        input.upperPullE1rmKg / bw,
        getAxisAnchors(input.sex, 'upper_pull')
      );
    }
    if (typeof input.lowerStrengthE1rmKg === 'number' && input.lowerStrengthE1rmKg > 0) {
      axisScores.lower_strength = interpolateLinear(
        input.lowerStrengthE1rmKg / bw,
        getAxisAnchors(input.sex, 'lower_strength')
      );
    }
    if (
      typeof input.coreFunctionalTotalKg === 'number' &&
      input.coreFunctionalTotalKg > 0
    ) {
      axisScores.core_functional = interpolateLinear(
        input.coreFunctionalTotalKg / bw,
        getAxisAnchors(input.sex, 'core_functional')
      );
    }
  }

  if (typeof input.bestVdot === 'number' && input.bestVdot > 0) {
    axisScores.aerobic_speed = interpolateLinear(
      input.bestVdot,
      getAxisAnchors(input.sex, 'aerobic_speed')
    );
  }

  if (
    typeof input.longestRunKm === 'number' &&
    typeof input.weeklyAvgCardioAu === 'number' &&
    typeof input.bestEfficiencyFactor === 'number'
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
