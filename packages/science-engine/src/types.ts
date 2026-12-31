import type {
  AcwrStatus,
  ConfidenceLevel,
  MuscleId,
  PromotionTarget,
  RadarAxis,
  TierId,
} from '@forgestride/shared-types';

export type { PromotionTarget };

export interface TraceableResult<T, B = Record<string, unknown>> {
  value: T;
  formulaId: string;
  formulaText: string;
  confidence: ConfidenceLevel;
  breakdown: B;
}

export type MuscleFatigueMap = Partial<Record<MuscleId, number>>;

export type HeatmapBandId = 'ready' | 'good' | 'fatigued' | 'depleted';

export interface HeatmapBand {
  id: HeatmapBandId;
  labelZh: string;
  labelEn: string;
  colorDark: string;
  colorLight: string;
  adviceZh: string;
}

export interface FatigueEventContributor {
  eventId: string;
  title: string;
  source: 'strength' | 'cardio';
  endedAtMs: number;
  hoursAgo: number;
  initialFatigue: number;
  residualFatigue: number;
}

export interface MuscleRecoveryItem {
  muscleId: MuscleId;
  residualFatigue: number;
  recoveryPct: number;
  hoursToReady90: number;
  band: HeatmapBand;
  topContributors: FatigueEventContributor[];
}

export type InterferenceSeverity = 'danger' | 'caution' | 'info';

export type InterferenceRuleId =
  | 'INT_01_LEG_HI_RUN'
  | 'INT_02_OVERREACH'
  | 'INT_03_HI_RUN_BEFORE_LEG'
  | 'INT_04_CARDIO_CROWDING'
  | 'INT_05_SAME_DAY_DOUBLE';

export interface InterferenceWarning {
  ruleId: InterferenceRuleId;
  severity: InterferenceSeverity;
  titleZh: string;
  adviceZh: string;
  evidence: Record<string, number | string | boolean>;
}

export interface EwmaStepResult {
  atl: number;
  ctl: number;
  rawAcwr: number;
  acwrDisplay: number | null;
  status: AcwrStatus;
  daysSinceFirstWorkout: number;
}

export interface TierMeta {
  id: TierId;
  nameZh: string;
  nameEn: string;
  minScore: number;
  maxScore: number;
  descriptionZh: string;
}

export interface RadarResult {
  axisScores: Partial<Record<RadarAxis, number>>;
  unlockedAxes: RadarAxis[];
  missingAxes: RadarAxis[];
  strengthAvg: number | null;
  cardioAvg: number | null;
  gap: number | null;
  balanceModifier: number;
  totalScore: number | null;
  tier: TierMeta | null;
  isProvisional: boolean;
  isEligibleForHybridTier: boolean;
  strongestAxis: RadarAxis | null;
  weakestAxis: RadarAxis | null;
  statusMessageZh: string;
}

export interface HexagonInsightsSummary {
  radar: RadarResult;
  imbalanceDiagnosisZh: string;
  promotionTargets: PromotionTarget[];
}
