import { randomUUID } from 'node:crypto';
import type { MiddlewareHandler } from 'hono';
import type { AppEnvContext } from '../types';

const VALID_REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;

export const requestIdMiddleware: MiddlewareHandler<AppEnvContext> = async (c, next) => {
  const incoming = c.req.header('x-request-id');
  const requestId = incoming && VALID_REQUEST_ID_RE.test(incoming) ? incoming : randomUUID();
  c.set('requestId', requestId);
  c.header('X-Request-Id', requestId);
  await next();
};
