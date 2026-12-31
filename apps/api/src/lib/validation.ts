import { zValidator } from '@hono/zod-validator';
import type { Context } from 'hono';
import type { z } from 'zod';
import { jsonError } from './errors';

export const MAX_JSON_DEPTH = 32;

export type JsonHygieneError = 'null_byte' | 'lone_surrogate' | 'too_deep';

/**
 * Linear UTF-16 code-unit scan rejecting unpaired high/low surrogates while
 * preserving valid surrogate pairs (e.g. emoji like 💪).
 */
export function hasLoneSurrogate(str: string): boolean {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        i += 1;
      } else {
        return true;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

/**
 * Truncates `str` to at most `maxCodeUnits` UTF-16 code units without leaving a
 * trailing high surrogate (never splits a valid surrogate pair).
 */
export function truncateUtf16Safe(str: string, maxCodeUnits: number): string {
  if (maxCodeUnits <= 0) return '';
  if (str.length <= maxCodeUnits) return str;
  let end = maxCodeUnits;
  const lastCode = str.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  return str.slice(0, end);
}

export function jsonHygieneErrorMessage(error: JsonHygieneError): string {
  switch (error) {
    case 'null_byte':
      return 'Null bytes are not permitted in JSON payload';
    case 'lone_surrogate':
      return 'Unpaired UTF-16 surrogates are not permitted in JSON payload';
    case 'too_deep':
      return `JSON nesting depth exceeds maximum of ${MAX_JSON_DEPTH}`;
  }
}

export function inspectJsonHygiene(
  value: unknown,
  depth = 0,
): JsonHygieneError | null {
  if (depth > MAX_JSON_DEPTH) return 'too_deep';
  if (typeof value === 'string') {
    if (value.includes('\u0000')) return 'null_byte';
    if (hasLoneSurrogate(value)) return 'lone_surrogate';
    return null;
  }
  if (value === null || typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = inspectJsonHygiene(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key.includes('\u0000')) return 'null_byte';
    if (hasLoneSurrogate(key)) return 'lone_surrogate';
    const err = inspectJsonHygiene(val, depth + 1);
    if (err) return err;
  }
  return null;
}

export function inspectJsonDepth(value: unknown, depth = 0): JsonHygieneError | null {
  if (depth > MAX_JSON_DEPTH) return 'too_deep';
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const err = inspectJsonDepth(item, depth + 1);
      if (err) return err;
    }
    return null;
  }
  for (const val of Object.values(value as Record<string, unknown>)) {
    const err = inspectJsonDepth(val, depth + 1);
    if (err) return err;
  }
  return null;
}

/**
 * For POST /v1/sync/mutations: enforce nesting depth across the entire JSON body
 * and reject null bytes / lone surrogates on the outer envelope, while deferring
 * string hygiene inside `mutations[i]` so one malformed item becomes `rejected`
 * without failing the batch.
 */
export function inspectSyncEnvelopeHygiene(value: unknown): JsonHygieneError | null {
  const depthErr = inspectJsonDepth(value, 0);
  if (depthErr) return depthErr;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return inspectJsonHygiene(value, 0);
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (key.includes('\u0000')) return 'null_byte';
    if (hasLoneSurrogate(key)) return 'lone_surrogate';
    if (key === 'mutations' && Array.isArray(val)) {
      continue;
    }
    const err = inspectJsonHygiene(val, 1);
    if (err) return err;
  }
  return null;
}

const validationHook = (
  result:
    | { success: true; data: unknown }
    | { success: false; error: { issues: ReadonlyArray<{ message: string }> } },
  c: Context,
) => {
  if (!result.success) {
    const first = result.error.issues[0];
    return jsonError(
      c,
      400,
      'VALIDATION_ERROR',
      first?.message ?? 'Invalid request payload',
      { details: result.error.issues },
    );
  }
};

export const vJson = <T extends z.ZodType>(schema: T) =>
  zValidator('json', schema, validationHook);

export const vQuery = <T extends z.ZodType>(schema: T) =>
  zValidator('query', schema, validationHook);

export const vParam = <T extends z.ZodType>(schema: T) =>
  zValidator('param', schema, validationHook);

export function formatZodError(error: z.ZodError) {
  return {
    message: error.issues[0]?.message ?? 'Invalid request payload',
    issues: error.issues,
  };
}
