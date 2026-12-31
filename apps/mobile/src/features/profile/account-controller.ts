import {
  FEATURE_KEYS,
  FREE_TIER_LIMITS,
  canAccessFeature,
  type FeatureKey,
  type MembershipTier,
} from '@forgestride/shared-types';
import type { ExportArchiveFormat, ExportArchiveResult } from '@/services/insights-api';

export type ExportState =
  | { status: 'idle'; format: ExportArchiveFormat | null; filename: string | null; previewText: string | null; byteLength: number; error: string | null }
  | { status: 'exporting'; format: ExportArchiveFormat; filename: string | null; previewText: string | null; byteLength: number; error: string | null }
  | { status: 'ready'; format: ExportArchiveFormat; filename: string; previewText: string; byteLength: number; error: null }
  | { status: 'error'; format: ExportArchiveFormat; filename: string | null; previewText: string | null; byteLength: number; error: string };

export const INITIAL_EXPORT_STATE: ExportState = {
  status: 'idle',
  format: null,
  filename: null,
  previewText: null,
  byteLength: 0,
  error: null,
};

export async function runArchiveExportFlow(
  format: ExportArchiveFormat,
  fetcher: (fmt: ExportArchiveFormat) => Promise<ExportArchiveResult>,
  onState: (state: ExportState) => void
): Promise<ExportArchiveResult | null> {
  onState({
    status: 'exporting',
    format,
    filename: null,
    previewText: null,
    byteLength: 0,
    error: null,
  });
  try {
    const result = await fetcher(format);
    onState({
      status: 'ready',
      format: result.format,
      filename: result.filename,
      previewText: result.rawText.slice(0, 1200),
      byteLength: result.byteLength,
      error: null,
    });
    return result;
  } catch (err) {
    onState({
      status: 'error',
      format,
      filename: null,
      previewText: null,
      byteLength: 0,
      error: err instanceof Error ? err.message : '数据导出失败，请稍后重试。',
    });
    return null;
  }
}

export type DeletionStep =
  | 'idle'
  | 'confirm_step_1'
  | 'confirm_step_2'
  | 'deleting'
  | 'deleted'
  | 'error';

export interface AccountDeletionState {
  step: DeletionStep;
  confirmationInput: string;
  acknowledged: boolean;
  error: string | null;
}

export const INITIAL_DELETION_STATE: AccountDeletionState = {
  step: 'idle',
  confirmationInput: '',
  acknowledged: false,
  error: null,
};

export function isValidDeletionKeyword(input: string): boolean {
  return input === '注销' || input.toUpperCase() === 'DELETE';
}

export function canSubmitAccountDeletion(state: AccountDeletionState): boolean {
  return (
    (state.step === 'confirm_step_2' || state.step === 'error') &&
    state.acknowledged &&
    isValidDeletionKeyword(state.confirmationInput)
  );
}

export function openDeletionStep1(state: AccountDeletionState): AccountDeletionState {
  if (state.step === 'deleting' || state.step === 'deleted') return state;
  return {
    step: 'confirm_step_1',
    confirmationInput: '',
    acknowledged: false,
    error: null,
  };
}

export function advanceDeletionToStep2(state: AccountDeletionState): AccountDeletionState {
  if (state.step !== 'confirm_step_1') return state;
  return {
    ...state,
    step: 'confirm_step_2',
    error: null,
  };
}

export function updateDeletionInput(
  state: AccountDeletionState,
  confirmationInput: string
): AccountDeletionState {
  if (state.step !== 'confirm_step_2' && state.step !== 'error') return state;
  return {
    ...state,
    step: 'confirm_step_2',
    confirmationInput,
    error: null,
  };
}

export function updateDeletionAcknowledged(
  state: AccountDeletionState,
  acknowledged: boolean
): AccountDeletionState {
  if (state.step !== 'confirm_step_2' && state.step !== 'error') return state;
  return {
    ...state,
    step: 'confirm_step_2',
    acknowledged,
    error: null,
  };
}

export function cancelAccountDeletion(state: AccountDeletionState): AccountDeletionState {
  if (state.step === 'deleting') return state;
  return { ...INITIAL_DELETION_STATE };
}

export async function executeAccountDeletion(
  state: AccountDeletionState,
  deleteFn: () => Promise<void>,
  onState: (next: AccountDeletionState) => void
): Promise<boolean> {
  if (!canSubmitAccountDeletion(state)) {
    onState({
      ...state,
      error: '请输入「注销」或「DELETE」并勾选知情确认后再提交。',
    });
    return false;
  }
  onState({
    ...state,
    step: 'deleting',
    error: null,
  });
  try {
    await deleteFn();
    onState({
      step: 'deleted',
      confirmationInput: '',
      acknowledged: false,
      error: null,
    });
    return true;
  } catch (err) {
    onState({
      ...state,
      step: 'error',
      error: err instanceof Error ? err.message : '账号注销失败，请稍后重试。',
    });
    return false;
  }
}

export const FEATURE_KEY_LABELS_ZH: Readonly<Record<FeatureKey, string>> = {
  unlimited_templates: '无限训练模板',
  full_cardio_history_hrv: '完整有氧历史与 HRV 趋势',
  heatmap_three_views: '肌群热力图三视图切换',
  heatmap_recovery_curve: '肌群 14 天恢复预测曲线',
  dual_load_90d_history: '90 天双轨负荷趋势图',
  deep_interference_advice: '深度干扰分析与同日双练建议',
  hexagon_history_compare: '六边形段位历史对比',
  poster_all_skins_stickers: '战报全皮肤与透明贴纸',
  poster_remove_watermark: '移除战报品牌水印',
  body_nutrition_unlimited: '无限身体与营养历史记录',
  archive_full_export: '全量 JSON / CSV 档案导出',
};

export interface FeatureEntitlementRow {
  key: FeatureKey;
  labelZh: string;
  unlocked: boolean;
  freeLimitNote: string | null;
}

export interface FeatureEntitlementSummary {
  tier: MembershipTier;
  tierBadgeZh: string;
  unlockedCount: number;
  totalCount: number;
  freeTierLimits: typeof FREE_TIER_LIMITS;
  rows: FeatureEntitlementRow[];
}

export function buildFeatureEntitlementSummary(tier: MembershipTier): FeatureEntitlementSummary {
  const freeNotes: Partial<Record<FeatureKey, string>> = {
    unlimited_templates: `免费版上限 ${FREE_TIER_LIMITS.maxTemplates} 个模板`,
    dual_load_90d_history: `免费版保留近 ${FREE_TIER_LIMITS.loadHistoryDays} 天`,
    body_nutrition_unlimited: `免费版保留近 ${FREE_TIER_LIMITS.bodyLogHistoryDays} 天`,
    poster_all_skins_stickers: `免费版仅 ${FREE_TIER_LIMITS.posterSkins.join(', ')}`,
    poster_remove_watermark: FREE_TIER_LIMITS.watermarkLocked ? '免费版固定保留水印' : undefined,
  };

  const rows: FeatureEntitlementRow[] = FEATURE_KEYS.map((key) => ({
    key,
    labelZh: FEATURE_KEY_LABELS_ZH[key],
    unlocked: canAccessFeature(tier, key),
    freeLimitNote: freeNotes[key] ?? null,
  }));

  const tierBadgeZh =
    tier === 'founding_free'
      ? '创始内测会员'
      : tier === 'pro'
        ? 'Pro 专业会员'
        : '免费版';

  return {
    tier,
    tierBadgeZh,
    unlockedCount: rows.filter((r) => r.unlocked).length,
    totalCount: rows.length,
    freeTierLimits: FREE_TIER_LIMITS,
    rows,
  };
}
