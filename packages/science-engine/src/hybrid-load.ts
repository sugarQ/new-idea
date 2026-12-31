import type { AcwrStatus } from '@forgestride/shared-types';
import type {
  EwmaStepResult,
  InterferenceSeverity,
  InterferenceWarning,
} from './types';

export const EWMA_LAMBDA_ACUTE = 2 / (7 + 1); // 0.25
export const EWMA_LAMBDA_CHRONIC = 2 / (28 + 1); // ~0.0689655
export const ACWR_CTL_FLOOR = 25;
export const ACWR_COLD_START_DAYS = 14;

export interface EwmaStepInput {
  prevAtl: number;
  prevCtl: number;
  dailyTotalLoadAu: number;
  daysSinceFirstWorkout: number;
}

export function classifyAcwrStatus(
  rawAcwr: number,
  daysSinceFirstWorkout: number
): AcwrStatus {
  if (
    !Number.isFinite(daysSinceFirstWorkout) ||
    daysSinceFirstWorkout < ACWR_COLD_START_DAYS ||
    !Number.isFinite(rawAcwr) ||
    rawAcwr < 0
  ) {
    return 'calibrating';
  }
  if (rawAcwr < 0.8) return 'undertraining';
  if (rawAcwr <= 1.3) return 'optimal';
  if (rawAcwr <= 1.5) return 'caution';
  return 'danger';
}

export function stepEwmaLoad(input: EwmaStepInput): EwmaStepResult {
  const prevAtl = Number.isFinite(input.prevAtl) ? Math.max(0, input.prevAtl) : 0;
  const prevCtl = Number.isFinite(input.prevCtl) ? Math.max(0, input.prevCtl) : 0;
  const dailyTotalLoadAu = Number.isFinite(input.dailyTotalLoadAu)
    ? Math.max(0, input.dailyTotalLoadAu)
    : 0;
  const daysSinceFirstWorkout = Number.isFinite(input.daysSinceFirstWorkout)
    ? Math.max(0, input.daysSinceFirstWorkout)
    : 0;
  const atl =
    prevAtl * (1 - EWMA_LAMBDA_ACUTE) +
    dailyTotalLoadAu * EWMA_LAMBDA_ACUTE;
  const ctl =
    prevCtl * (1 - EWMA_LAMBDA_CHRONIC) +
    dailyTotalLoadAu * EWMA_LAMBDA_CHRONIC;
  const rawAcwr = atl / Math.max(ctl, ACWR_CTL_FLOOR);
  const status = classifyAcwrStatus(rawAcwr, daysSinceFirstWorkout);

  return {
    atl,
    ctl,
    rawAcwr,
    acwrDisplay: status === 'calibrating' ? null : rawAcwr,
    status,
    daysSinceFirstWorkout,
  };
}

export interface DailyLoadInputRow {
  localDate: string;
  totalLoadAu: number;
  daysSinceFirstWorkout: number;
}

export interface DailyLoadSeriesRow extends EwmaStepResult {
  localDate: string;
  totalLoadAu: number;
}

export function computeEwmaSeries(
  dailyRows: ReadonlyArray<DailyLoadInputRow>,
  initialAtl = 0,
  initialCtl = 0
): DailyLoadSeriesRow[] {
  let prevAtl = initialAtl;
  let prevCtl = initialCtl;
  const results: DailyLoadSeriesRow[] = [];

  for (const row of dailyRows) {
    const step = stepEwmaLoad({
      prevAtl,
      prevCtl,
      dailyTotalLoadAu: row.totalLoadAu,
      daysSinceFirstWorkout: row.daysSinceFirstWorkout,
    });
    prevAtl = step.atl;
    prevCtl = step.ctl;
    results.push({
      localDate: row.localDate,
      totalLoadAu: row.totalLoadAu,
      ...step,
    });
  }

  return results;
}

export interface InterferenceContext {
  acwrStatus: AcwrStatus;
  rawAcwr: number;
  last3DaysTotalLoadAu: number;
  /** High-intensity lower-body strength sessions completed within last 24h */
  recentHeavyLowerSession?: {
    hoursAgo: number;
    maxQuadOrHamInitialFatigue: number;
  };
  /** High-intensity run completed or planned against that leg session */
  highIntensityRun?: {
    hrr?: number;
    distanceKm?: number;
    intensityFactor?: number;
  };
  /** High-intensity/long run completed within last 18h before planned squat/deadlift */
  recentHeavyRunBeforeLegs?: {
    hoursAgo: number;
    baseRunImpact: number;
    upcomingPrimaryLegSession: boolean;
  };
  /** 14-day load composition & main lift trend */
  last14DaysCardioRatio?: number;
  maxMainLiftE1rmDropPct4w?: number;
  /** True if same local calendar day contains both strength and cardio */
  hasSameDayDoubleSession?: boolean;
}

const SEVERITY_ORDER: Record<InterferenceSeverity, number> = {
  danger: 0,
  caution: 1,
  info: 2,
};

export function evaluateInterferenceRules(
  ctx: InterferenceContext
): InterferenceWarning[] {
  const warnings: InterferenceWarning[] = [];

  // INT_01_LEG_HI_RUN
  if (ctx.recentHeavyLowerSession && ctx.highIntensityRun) {
    const { hoursAgo, maxQuadOrHamInitialFatigue } = ctx.recentHeavyLowerSession;
    const { hrr = 0, distanceKm = 0, intensityFactor = 0 } = ctx.highIntensityRun;
    const isHardRun = hrr >= 0.77 || (distanceKm >= 8 && intensityFactor >= 1.2);
    if (
      Number.isFinite(hoursAgo) &&
      hoursAgo >= 0 &&
      hoursAgo <= 24 &&
      Number.isFinite(maxQuadOrHamInitialFatigue) &&
      maxQuadOrHamInitialFatigue >= 60 &&
      isHardRun
    ) {
      warnings.push({
        ruleId: 'INT_01_LEG_HI_RUN',
        severity: 'danger',
        titleZh: '下肢力量与高强度跑步干扰预警',
        adviceZh:
          '下肢离心疲劳叠加高强度跑步，干扰肌肥大并升高膝踝风险。建议改为 30 分钟 Z2 轻松跑或延后至 48h 后。',
        evidence: {
          hoursAgo,
          maxQuadOrHamInitialFatigue,
          hrr,
          distanceKm,
          intensityFactor,
        },
      });
    }
  }

  // INT_02_OVERREACH
  if (
    ctx.acwrStatus !== 'calibrating' &&
    Number.isFinite(ctx.rawAcwr) &&
    ctx.rawAcwr > 1.5 &&
    Number.isFinite(ctx.last3DaysTotalLoadAu) &&
    ctx.last3DaysTotalLoadAu >= 220
  ) {
    warnings.push({
      ruleId: 'INT_02_OVERREACH',
      severity: 'danger',
      titleZh: '急慢性负荷比过载预警',
      adviceZh: '急慢性负荷比突破 1.50，未来 48h 建议安排彻底休息或低心率主动恢复。',
      evidence: {
        rawAcwr: ctx.rawAcwr,
        last3DaysTotalLoadAu: ctx.last3DaysTotalLoadAu,
      },
    });
  }

  // INT_03_HI_RUN_BEFORE_LEG
  if (
    ctx.recentHeavyRunBeforeLegs &&
    Number.isFinite(ctx.recentHeavyRunBeforeLegs.hoursAgo) &&
    ctx.recentHeavyRunBeforeLegs.hoursAgo >= 0 &&
    ctx.recentHeavyRunBeforeLegs.hoursAgo <= 18 &&
    Number.isFinite(ctx.recentHeavyRunBeforeLegs.baseRunImpact) &&
    ctx.recentHeavyRunBeforeLegs.baseRunImpact >= 140 &&
    ctx.recentHeavyRunBeforeLegs.upcomingPrimaryLegSession
  ) {
    warnings.push({
      ruleId: 'INT_03_HI_RUN_BEFORE_LEG',
      severity: 'caution',
      titleZh: '高负荷跑后下肢主项提示',
      adviceZh: '糖原与神经系统尚未恢复，主项力量建议降重 10–15% 或改为上肢分化课。',
      evidence: {
        hoursAgo: ctx.recentHeavyRunBeforeLegs.hoursAgo,
        baseRunImpact: ctx.recentHeavyRunBeforeLegs.baseRunImpact,
      },
    });
  }

  // INT_04_CARDIO_CROWDING
  if (
    typeof ctx.last14DaysCardioRatio === 'number' &&
    Number.isFinite(ctx.last14DaysCardioRatio) &&
    typeof ctx.maxMainLiftE1rmDropPct4w === 'number' &&
    Number.isFinite(ctx.maxMainLiftE1rmDropPct4w) &&
    ctx.last14DaysCardioRatio > 0.75 &&
    ctx.maxMainLiftE1rmDropPct4w >= 3
  ) {
    warnings.push({
      ruleId: 'INT_04_CARDIO_CROWDING',
      severity: 'caution',
      titleZh: '有氧占比挤压力量表现',
      adviceZh:
        '耐力训练占比过高正在挤压力量表现，建议增加蛋白质摄入并保证每周 2 次高质量低次数力量刺激。',
      evidence: {
        last14DaysCardioRatio: ctx.last14DaysCardioRatio,
        maxMainLiftE1rmDropPct4w: ctx.maxMainLiftE1rmDropPct4w,
      },
    });
  }

  // INT_05_SAME_DAY_DOUBLE
  if (ctx.hasSameDayDoubleSession) {
    warnings.push({
      ruleId: 'INT_05_SAME_DAY_DOUBLE',
      severity: 'info',
      titleZh: '同日双练恢复与补能建议',
      adviceZh:
        '同日双练建议间隔 ≥ 6 小时，优先练当前核心目标项目，两练之间及时补充碳水 + 20–30g 蛋白质。',
      evidence: { hasSameDayDoubleSession: true },
    });
  }

  warnings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return warnings;
}
