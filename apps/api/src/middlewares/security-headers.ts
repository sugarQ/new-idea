import type { MiddlewareHandler } from 'hono';
import type { AppEnvContext } from '../types';

const NO_STORE_PREFIXES = [
  '/v1/auth',
  '/v1/users',
  '/v1/templates',
  '/v1/export',
  '/v1/sessions',
  '/v1/insights',
  '/v1/body-logs',
  '/v1/sync',
  '/v1/cardio',
  '/v1/analytics',
];

export const securityHeadersMiddleware: MiddlewareHandler<AppEnvContext> = async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Frame-Options', 'DENY');
  const path = c.req.path;
  if (NO_STORE_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    c.header('Cache-Control', 'no-store');
  }
};
