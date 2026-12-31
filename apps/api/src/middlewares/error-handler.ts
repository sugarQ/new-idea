import { Prisma } from '@prisma/client';
import type { Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { AppError, jsonError } from '../lib/errors';
import type { AppEnvContext } from '../types';

export const PG_INPUT_SQLSTATES = new Set(['22003', '22008', '23514', '22P02', '22021', '22P05']);
export const PG_UNKNOWN_INPUT_SQLSTATE_RE =
  /(?:PostgresError\s*\{\s*code:\s*"|\bcode\s*[:=]\s*["'`]?|\bSQLSTATE\s+["'`]?)(22003|22008|23514|22P02|22021|22P05)(?=["'`\s,}]|$)/i;

export function handleError(err: Error, c: Context<AppEnvContext>) {
  if (err instanceof AppError) {
    return jsonError(c, err.status, err.code, err.message, {
      details: err.details,
      headers: err.headers,
    });
  }

  if (err instanceof HTTPException) {
    const status = err.status as ContentfulStatusCode;
    const code =
      status === 400
        ? 'BAD_REQUEST'
        : status === 401
          ? 'UNAUTHORIZED'
          : status === 403
            ? 'FORBIDDEN'
            : status === 404
              ? 'NOT_FOUND'
              : status === 413
                ? 'PAYLOAD_TOO_LARGE'
                : status === 429
                  ? 'RATE_LIMITED'
                  : 'HTTP_ERROR';
    const message = status >= 500 ? 'Internal server error' : err.message || 'Request failed';
    return jsonError(c, status, code, message);
  }

  if (err instanceof SyntaxError) {
    return jsonError(c, 400, 'INVALID_JSON', 'Malformed JSON request body');
  }

  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') {
      return jsonError(c, 409, 'CONFLICT', 'Resource conflict');
    }
    if (err.code === 'P2025') {
      return jsonError(c, 404, 'NOT_FOUND', 'Resource not found');
    }
    if (err.code === 'P2003') {
      return jsonError(c, 400, 'INVALID_REFERENCE', 'Referenced resource does not exist');
    }
    if (err.code === 'InvalidArg') {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid input value');
    }
    if (
      err.code === 'P2000' ||
      err.code === 'P2004' ||
      err.code === 'P2007' ||
      err.code === 'P2011'
    ) {
      return jsonError(c, 400, 'INVALID_INPUT', 'Invalid data constraint');
    }
    if (
      err.code === 'P2023' ||
      err.code === 'P2006' ||
      err.code === 'P2020' ||
      err.code === 'P2033'
    ) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid input value');
    }
    if (err.code === 'P2010') {
      const sqlState = (err.meta as { code?: string } | undefined)?.code;
      if (sqlState && PG_INPUT_SQLSTATES.has(sqlState)) {
        return jsonError(c, 400, 'INVALID_INPUT', 'Invalid input value');
      }
      if (sqlState === '23505') {
        return jsonError(c, 409, 'CONFLICT', 'Resource conflict');
      }
    }
  }

  if (err instanceof Prisma.PrismaClientValidationError) {
    return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid input value');
  }

  if (err instanceof Prisma.PrismaClientUnknownRequestError) {
    const msg = err.message ?? '';
    if (
      PG_UNKNOWN_INPUT_SQLSTATE_RE.test(msg) ||
      /unsupported unicode escape/i.test(msg) ||
      /out of range for type (?:smallint|integer|bigint|numeric|real|double precision)/i.test(msg) ||
      /(?:PostgresError\s*\{[^}]*message:\s*"|ERROR:\s*|(?:^|:\s))(?:date\/time field )?value out of range(?:\s+for\s+type\b|\s*[".,]|$)/i.test(msg) ||
      /integer out of range/i.test(msg) ||
      /numeric field overflow/i.test(msg) ||
      /violates check constraint/i.test(msg) ||
      /invalid input syntax/i.test(msg) ||
      /ConversionError/i.test(msg) ||
      /error creating uuid/i.test(msg)
    ) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Invalid input value');
    }
  }

  // Never leak stack traces, SQL, or secrets to clients
  const requestId = c.get('requestId') ?? 'unknown';
  if (process.env.NODE_ENV !== 'test') {
    console.error(`[api:error] requestId=${requestId} name=${err.name}`);
  }
  return jsonError(c, 500, 'INTERNAL_ERROR', 'Internal server error');
}

export function handleNotFound(c: Context<AppEnvContext>) {
  return jsonError(c, 404, 'NOT_FOUND', 'Route not found');
}
