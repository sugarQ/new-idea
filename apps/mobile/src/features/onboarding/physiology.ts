import type { Sex, UpdateUserProfile } from '@forgestride/shared-types';

export const NON_MEDICAL_DISCLAIMER_ZH =
  '本应用所有心率区间、恢复度、急性/慢性负荷比 (ACWR) 与动作建议均基于运动科学算法计算，仅作为日常训练参考，不构成医疗诊断、治疗建议或临床依据。如有胸痛、头晕或运动损伤，请立即停止训练并咨询专业医师。';

export type PrimaryTrainingGoal = 'hypertrophy' | 'strength' | 'endurance' | 'hybrid';

export const TRAINING_GOALS: ReadonlyArray<{ id: PrimaryTrainingGoal; labelZh: string; descZh: string }> = [
  { id: 'hybrid', labelZh: '双轨混合', descZh: '力量与有氧平衡提升，兼顾六边形段位' },
  { id: 'hypertrophy', labelZh: '肌肥大塑形', descZh: '关注每周有效组与 MEV/MAV/MRV 区间' },
  { id: 'strength', labelZh: '最大力量', descZh: '以三大项 e1RM 与神经恢复为核心' },
  { id: 'endurance', labelZh: '耐力表现', descZh: '追踪 VDOT、有氧效率 EF 与配速进阶' },
];

/**
 * Tanaka et al. (2001) formula: `round(208 - 0.7 * age)`, clamped to `[120, 230]`.
 * Rejects non-finite, `NaN`, or out-of-range `birthYear` (`< 1900` or `> currentYear - 10`).
 */
export function estimateHrMax(
  birthYear: number,
  currentYear: number = new Date().getUTCFullYear()
): number {
  if (!Number.isFinite(birthYear) || !Number.isFinite(currentYear)) {
    throw new RangeError('出生年份和当前年份必须是有效数字');
  }
  const maxBirthYear = Math.floor(currentYear) - 10;
  const safeBirthYear = Math.floor(birthYear);
  if (safeBirthYear < 1900 || safeBirthYear > maxBirthYear) {
    throw new RangeError(`出生年份需在 1900–${maxBirthYear} 之间`);
  }
  const age = Math.max(10, Math.min(100, Math.floor(currentYear) - safeBirthYear));
  const raw = Math.round(208 - 0.7 * age);
  return Math.min(230, Math.max(120, raw));
}

export interface OnboardingDraft {
  nickname: string;
  sex: Sex;
  birthYear: string;
  heightCm: string;
  currentWeightKg: string;
  primaryGoal: PrimaryTrainingGoal;
  hrRest: string;
  hrMax: string;
  hrMaxOverridden: boolean;
  thresholdPaceSecPerKm: string;
  proteinTargetGPerKg: string;
}

export interface OnboardingValidationResult {
  valid: boolean;
  errors: Partial<Record<keyof OnboardingDraft, string>>;
  payload?: UpdateUserProfile;
}

export function formatPaceFromSec(secPerKm: number): string {
  const rounded = Math.round(secPerKm);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function parsePaceInputToSec(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) ? val : null;
  }
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(trimmed);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export function validateAndBuildOnboardingPayload(
  draft: OnboardingDraft,
  currentYear: number = new Date().getUTCFullYear()
): OnboardingValidationResult {
  const errors: Partial<Record<keyof OnboardingDraft, string>> = {};

  const nickname = draft.nickname.trim();
  if (nickname.length === 0 || nickname.length > 64) {
    errors.nickname = '请输入 1–64 个字符的昵称';
  }

  const birthYear = Number(draft.birthYear.trim());
  const maxBirthYear = currentYear - 10;
  if (!Number.isInteger(birthYear) || birthYear < 1900 || birthYear > maxBirthYear) {
    errors.birthYear = `请输入 1900–${maxBirthYear} 之间的出生年份`;
  }

  const heightCm = Number(draft.heightCm.trim());
  if (!Number.isFinite(heightCm) || heightCm < 50 || heightCm > 260) {
    errors.heightCm = '身高需在 50–260 cm 之间';
  }

  const weightKg = Math.round(Number(draft.currentWeightKg.trim()) * 100) / 100;
  if (!Number.isFinite(weightKg) || weightKg < 0.1 || weightKg > 300) {
    errors.currentWeightKg = '体重需在 0.1–300 kg 之间';
  }

  const hrRest = Number(draft.hrRest.trim());
  if (!Number.isInteger(hrRest) || hrRest < 30 || hrRest > 120) {
    errors.hrRest = '静息心率需为 30–120 bpm 之间的整数';
  }

  const computedHrMax =
    Number.isInteger(birthYear) && birthYear >= 1900 && birthYear <= maxBirthYear
      ? estimateHrMax(birthYear, currentYear)
      : 190;
  const hrMax = draft.hrMaxOverridden ? Number(draft.hrMax.trim()) : computedHrMax;
  if (!Number.isInteger(hrMax) || hrMax < 120 || hrMax > 230) {
    errors.hrMax = '最大心率需为 120–230 bpm 之间的整数';
  } else if (Number.isInteger(hrRest) && hrMax <= hrRest) {
    errors.hrMax = '最大心率必须大于静息心率';
  }

  let thresholdPace: number | null = null;
  if (draft.thresholdPaceSecPerKm.trim().length > 0) {
    const parsedPace = parsePaceInputToSec(draft.thresholdPaceSecPerKm);
    if (parsedPace === null || parsedPace < 120 || parsedPace > 900) {
      errors.thresholdPaceSecPerKm = '阈值配速格式支持如 4:30 或秒数（120–900）';
    } else {
      thresholdPace = Math.round(parsedPace);
    }
  }

  const proteinFactor = Math.round(Number(draft.proteinTargetGPerKg.trim()) * 100) / 100;
  if (!Number.isFinite(proteinFactor) || proteinFactor < 0.8 || proteinFactor > 3.5) {
    errors.proteinTargetGPerKg = '蛋白质系数需在 0.8–3.5 g/kg 之间';
  }

  if (Object.keys(errors).length > 0) {
    return { valid: false, errors };
  }

  const payload: UpdateUserProfile = {
    nickname,
    sex: draft.sex,
    birthYear,
    heightCm: Math.round(heightCm * 10) / 10,
    currentWeightKg: weightKg,
    hrRest,
    hrMax,
    thresholdPaceSecPerKm: thresholdPace,
    proteinTargetGPerKg: proteinFactor,
  };

  return { valid: true, errors: {}, payload };
}
