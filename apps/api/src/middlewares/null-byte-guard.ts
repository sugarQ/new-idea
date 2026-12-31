import type { MiddlewareHandler } from 'hono';
import { jsonError } from '../lib/errors';
import {
  hasLoneSurrogate,
  inspectJsonHygiene,
  inspectSyncEnvelopeHygiene,
  jsonHygieneErrorMessage,
} from '../lib/validation';
import type { AppEnvContext } from '../types';

const JSON_MUTATION_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Matches Hono validator('json') media type regex verbatim (incl. RFC 6838 +json suffixes)
export const JSON_MEDIA_TYPE_RE = /^application\/([\w.-]+\+)?json$/i;

function containsEncodedNull(raw: string): boolean {
  return raw.toLowerCase().includes('%00') || raw.includes('\u0000');
}

export const nullByteGuardMiddleware: MiddlewareHandler<AppEnvContext> = async (c, next) => {
  // Check raw URL for %00 or literal NUL before routing/decoding can lose it
  if (containsEncodedNull(c.req.url)) {
    return jsonError(c, 400, 'INVALID_INPUT', 'Null bytes are not permitted in request URL');
  }
  if (hasLoneSurrogate(c.req.url)) {
    return jsonError(c, 400, 'INVALID_INPUT', 'Unpaired UTF-16 surrogates are not permitted in request URL');
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(c.req.path);
  } catch {
    return jsonError(c, 400, 'INVALID_INPUT', 'Malformed URL encoding in path');
  }
  if (decodedPath.includes('\u0000')) {
    return jsonError(c, 400, 'INVALID_INPUT', 'Null bytes are not permitted in request path');
  }
  if (hasLoneSurrogate(decodedPath)) {
    return jsonError(c, 400, 'INVALID_INPUT', 'Unpaired UTF-16 surrogates are not permitted in request path');
  }

  const queries = c.req.queries();
  for (const [key, values] of Object.entries(queries)) {
    if (key.includes('\u0000')) {
      return jsonError(c, 400, 'INVALID_INPUT', 'Null bytes are not permitted in query keys');
    }
    if (hasLoneSurrogate(key)) {
      return jsonError(c, 400, 'INVALID_INPUT', 'Unpaired UTF-16 surrogates are not permitted in query keys');
    }
    for (const val of values) {
      if (val.includes('\u0000')) {
        return jsonError(c, 400, 'INVALID_INPUT', 'Null bytes are not permitted in query values');
      }
      if (hasLoneSurrogate(val)) {
        return jsonError(c, 400, 'INVALID_INPUT', 'Unpaired UTF-16 surrogates are not permitted in query values');
      }
    }
  }

  if (JSON_MUTATION_METHODS.has(c.req.method)) {
    const contentType = c.req.header('content-type') ?? '';
    const mediaType = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
    const isJsonContentType = JSON_MEDIA_TYPE_RE.test(mediaType);
    const normalizedPath =
      decodedPath.length > 1 && decodedPath.endsWith('/')
        ? decodedPath.slice(0, -1)
        : decodedPath;
    const isSyncMutationsEndpoint =
      c.req.method === 'POST' && normalizedPath === '/v1/sync/mutations';
    const isManualJsonEndpoint =
      c.req.method === 'POST' &&
      (normalizedPath === '/v1/auth/logout' ||
        isSyncMutationsEndpoint ||
        /^\/v1\/templates\/from-session\/[^/]+$/.test(normalizedPath) ||
        /^\/v1\/sessions\/[^/]+\/healthkit-exported$/.test(normalizedPath));

    // Manual req.json()/req.text() routes parse JSON even when Content-Type is text/plain
    if (isJsonContentType || isManualJsonEndpoint) {
      const rawText = await c.req.text();
      if (rawText.trim().length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return jsonError(c, 400, 'INVALID_JSON', 'Malformed JSON request body');
        }
        const hygiene = isSyncMutationsEndpoint
          ? inspectSyncEnvelopeHygiene(parsed)
          : inspectJsonHygiene(parsed);
        if (hygiene) {
          return jsonError(c, 400, 'INVALID_INPUT', jsonHygieneErrorMessage(hygiene));
        }
      }
    }
  }

  await next();
};
