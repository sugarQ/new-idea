import { describe, expect, it, vi } from 'vitest';
import { FEATURE_KEYS, FREE_TIER_LIMITS } from '@forgestride/shared-types';
import {
  INITIAL_DELETION_STATE,
  advanceDeletionToStep2,
  buildFeatureEntitlementSummary,
  canSubmitAccountDeletion,
  cancelAccountDeletion,
  executeAccountDeletion,
  openDeletionStep1,
  runArchiveExportFlow,
  updateDeletionAcknowledged,
  updateDeletionInput,
  type AccountDeletionState,
  type ExportState,
} from '@/features/profile/account-controller';

describe('profile account controller (export, deletion & entitlements)', () => {
  it('transitions export state machine cleanly for json/csv and error', async () => {
    const states: ExportState[] = [];
    const res = await runArchiveExportFlow(
      'csv',
      async (fmt) => ({
        format: fmt,
        contentType: 'text/csv; charset=utf-8',
        filename: 'forgestride-archive-2026-11-05.csv',
        rawText: 'record_type,local_date\r\nbody_log,2026-11-05',
        byteLength: 44,
      }),
      (s) => states.push(s)
    );
    expect(res?.format).toBe('csv');
    expect(states.map((s) => s.status)).toEqual(['exporting', 'ready']);

    const errStates: ExportState[] = [];
    const errRes = await runArchiveExportFlow(
      'json',
      async () => {
        throw new Error('网络断开');
      },
      (s) => errStates.push(s)
    );
    expect(errRes).toBeNull();
    expect(errStates.map((s) => s.status)).toEqual(['exporting', 'error']);
    expect(errStates[1]?.error).toContain('网络断开');
  });

  it('enforces double-confirm deletion flow with keyword, ack checkbox, cancel, and error recovery', async () => {
    let s: AccountDeletionState = INITIAL_DELETION_STATE;
    s = openDeletionStep1(s);
    expect(s.step).toBe('confirm_step_1');
    s = cancelAccountDeletion(s);
    expect(s.step).toBe('idle');

    s = advanceDeletionToStep2(openDeletionStep1(s));
    expect(s.step).toBe('confirm_step_2');
    expect(canSubmitAccountDeletion(s)).toBe(false);

    s = updateDeletionInput(s, 'wrong');
    s = updateDeletionAcknowledged(s, true);
    expect(canSubmitAccountDeletion(s)).toBe(false);

    s = updateDeletionInput(s, 'delete');
    expect(canSubmitAccountDeletion(s)).toBe(true);

    const errTrace: AccountDeletionState[] = [];
    const failed = await executeAccountDeletion(
      s,
      async () => {
        throw new Error('Server 500');
      },
      (next) => errTrace.push(next)
    );
    expect(failed).toBe(false);
    expect(errTrace.map((x) => x.step)).toEqual(['deleting', 'error']);

    // Retry must stay enabled directly from 'error' state without forcing input edits
    const errorState = errTrace[errTrace.length - 1]!;
    expect(canSubmitAccountDeletion(errorState)).toBe(true);
    const retryFn = vi.fn(async () => {});
    const retryTrace: AccountDeletionState[] = [];
    const retried = await executeAccountDeletion(errorState, retryFn, (next) => retryTrace.push(next));
    expect(retried).toBe(true);
    expect(retryFn).toHaveBeenCalledTimes(1);
    expect(retryTrace.map((x) => x.step)).toEqual(['deleting', 'deleted']);

    // Strict whitespace rejection on keyword
    expect(canSubmitAccountDeletion(updateDeletionInput(s, 'DELETE '))).toBe(false);
    expect(canSubmitAccountDeletion(updateDeletionInput(s, ' DELETE'))).toBe(false);
    expect(canSubmitAccountDeletion(updateDeletionInput(s, '注销 '))).toBe(false);
    expect(canSubmitAccountDeletion(updateDeletionInput(s, 'DELETE\n'))).toBe(false);

    const zhConfirm = updateDeletionInput(s, '注销');
    const okTrace: AccountDeletionState[] = [];
    const deleteFn = vi.fn(async () => {});
    const ok = await executeAccountDeletion(zhConfirm, deleteFn, (next) => okTrace.push(next));
    expect(ok).toBe(true);
    expect(deleteFn).toHaveBeenCalledTimes(1);
    expect(okTrace.map((x) => x.step)).toEqual(['deleting', 'deleted']);
  });

  it('summarizes all 11 FEATURE_KEYS and FREE_TIER_LIMITS across tiers', () => {
    const founding = buildFeatureEntitlementSummary('founding_free');
    expect(founding.totalCount).toBe(FEATURE_KEYS.length);
    expect(founding.unlockedCount).toBe(11);
    expect(founding.freeTierLimits).toEqual(FREE_TIER_LIMITS);
    expect(founding.tierBadgeZh).toBe('创始内测会员');

    const free = buildFeatureEntitlementSummary('free');
    expect(free.unlockedCount).toBe(0);
    expect(free.totalCount).toBe(11);
    expect(free.rows.find((r) => r.key === 'unlimited_templates')?.freeLimitNote).toContain('3');
  });
});
