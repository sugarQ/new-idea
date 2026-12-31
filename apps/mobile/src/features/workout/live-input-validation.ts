export type LiveFieldKind = 'weight' | 'reps';

export const WEIGHT_INPUT_ERROR_ZH = '重量请输入有效的非负数字（最多两位小数）';
export const WEIGHT_MAX_ERROR_ZH = '重量不可超过 999999.99 kg';
export const REPS_INPUT_ERROR_ZH = '次数需为 1–32767 之间的整数';

export function makeLiveFieldKey(kind: LiveFieldKind, setClientId: string): string {
  return `${kind === 'weight' ? 'w' : 'r'}:${setClientId}`;
}

export function setFieldError(
  errors: Record<string, string>,
  key: string,
  message: string | null
): Record<string, string> {
  if (message === null) {
    if (!(key in errors)) return errors;
    const next = { ...errors };
    delete next[key];
    return next;
  }
  if (errors[key] === message) return errors;
  return { ...errors, [key]: message };
}

export function removeSetFieldErrors(
  errors: Record<string, string>,
  setClientIds: ReadonlyArray<string>
): Record<string, string> {
  if (setClientIds.length === 0) return errors;
  let next: Record<string, string> | null = null;
  for (const id of setClientIds) {
    const wKey = makeLiveFieldKey('weight', id);
    const rKey = makeLiveFieldKey('reps', id);
    if (wKey in errors) {
      next ??= { ...errors };
      delete next[wKey];
    }
    if (rKey in errors) {
      next ??= { ...errors };
      delete next[rKey];
    }
  }
  return next ?? errors;
}

export function getActiveFieldErrorMessages(errors: Record<string, string>): string[] {
  return Array.from(new Set(Object.values(errors).filter(Boolean)));
}

export function validateLiveWeightDraft(
  raw: string
): { valid: true; parsedKg: number | null } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { valid: true, parsedKg: 0 };
  }
  if (/^\d*(\.\d{0,2})?$/.test(trimmed)) {
    if (trimmed === '.') {
      return { valid: true, parsedKg: null };
    }
    const parsed = Number(trimmed);
    if (Number.isFinite(parsed) && parsed >= 0) {
      if (parsed > 999999.99) {
        return { valid: false, error: WEIGHT_MAX_ERROR_ZH };
      }
      return { valid: true, parsedKg: parsed };
    }
  }
  return { valid: false, error: WEIGHT_INPUT_ERROR_ZH };
}

export function validateLiveRepsDraft(
  raw: string
): { valid: true; parsedReps: number | null } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return { valid: true, parsedReps: null };
  }
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 32767) {
      return { valid: true, parsedReps: parsed };
    }
  }
  return { valid: false, error: REPS_INPUT_ERROR_ZH };
}
