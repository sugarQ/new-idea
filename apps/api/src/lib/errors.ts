import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ApiErrorResponse } from '@forgestride/shared-types';

export class AppError extends Error {
  public readonly status: ContentfulStatusCode;
  public readonly code: string;
  public readonly details?: unknown;
  public readonly headers?: Record<string, string>;

  constructor(
    status: ContentfulStatusCode,
    code: string,
    message: string,
    options?: { details?: unknown; headers?: Record<string, string>; cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.headers = options?.headers;
  }
}

export function buildErrorEnvelope(
  requestId: string,
  code: string,
  message: string,
  details?: unknown,
): ApiErrorResponse {
  const error: ApiErrorResponse['error'] = {
    code,
    message,
    requestId,
  };
  if (details !== undefined) {
    error.details = details;
  }
  return { error };
}

export function jsonError(
  c: Context,
  status: ContentfulStatusCode,
  code: string,
  message: string,
  options?: { details?: unknown; headers?: Record<string, string> },
) {
  if (options?.headers) {
    for (const [k, v] of Object.entries(options.headers)) {
      c.header(k, v);
    }
  }
  const requestId = (c.get('requestId') as string | undefined) ?? 'unknown';
  return c.json(buildErrorEnvelope(requestId, code, message, options?.details), status);
}
