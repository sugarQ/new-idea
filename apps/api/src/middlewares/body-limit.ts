import type { MiddlewareHandler } from 'hono';
import { jsonError } from '../lib/errors';
import type { AppEnvContext } from '../types';

export const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_BODY_BIGINT = BigInt(MAX_BODY_BYTES);
const MAX_CONTENT_LENGTH_DIGITS = 16;
const CONTENT_LENGTH_RE = /^\d+$/;

export const bodyLimitMiddleware: MiddlewareHandler<AppEnvContext> = async (c, next) => {
  const rawCl = c.req.raw.headers.get('content-length');
  if (rawCl !== null) {
    const trimmed = rawCl.trim();
    if (!CONTENT_LENGTH_RE.test(trimmed)) {
      return jsonError(c, 400, 'VALIDATION_ERROR', 'Malformed Content-Length header');
    }
    if (trimmed.length > MAX_CONTENT_LENGTH_DIGITS || BigInt(trimmed) > MAX_BODY_BIGINT) {
      return jsonError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 2 MiB limit');
    }
  }

  if (!c.req.raw.body || c.req.method === 'GET' || c.req.method === 'HEAD') {
    await next();
    return;
  }

  // Always enforce actual streaming byte count so lying Content-Length headers cannot bypass the 2 MiB cap
  const rawReader = c.req.raw.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await rawReader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await rawReader.cancel().catch(() => undefined);
        return jsonError(c, 413, 'PAYLOAD_TOO_LARGE', 'Request body exceeds 2 MiB limit');
      }
      chunks.push(value);
    }
  } catch {
    return jsonError(c, 400, 'BAD_REQUEST', 'Failed to read request body');
  } finally {
    rawReader.releaseLock();
  }

  const buffer = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const headers = new Headers(c.req.raw.headers);
  if (rawCl !== null && BigInt(rawCl.trim()) !== BigInt(totalBytes)) {
    headers.delete('content-length');
  }
  headers.delete('transfer-encoding');

  c.req.raw = new Request(c.req.raw.url, {
    method: c.req.raw.method,
    headers,
    body: buffer,
  });

  await next();
};
