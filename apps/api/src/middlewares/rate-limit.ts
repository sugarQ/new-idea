import { isIP } from 'node:net';
import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, MiddlewareHandler } from 'hono';
import { jsonError } from '../lib/errors';
import type { AppEnvContext } from '../types';

export type ClientIpResolver = (c: Context<AppEnvContext>) => string;

/**
 * Resolves the client IP for rate limiting and OTP audit logging.
 * When `trustProxy` is true, prefers the rightmost non-empty valid IP entry in
 * `X-Forwarded-For` (appended by the trusted edge proxy) over `X-Real-IP`,
 * falling back to `X-Real-IP` only when `X-Forwarded-For` is absent or contains
 * no valid IP addresses.
 *
 * M7 Caddyfile requirement: deploy Caddy as the single trusted edge proxy so
 * it overwrites both `X-Forwarded-For` and `X-Real-IP` with `{remote_host}`
 * (`header_up X-Real-IP {remote_host}` and `header_up X-Forwarded-For {remote_host}`).
 * Do NOT add `header_up -X-Real-IP` in Caddy 2 — `delete` executes after `set`
 * and would erase `X-Real-IP` completely.
 */
const IPV4_MAPPED_RE = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/;

function canonicalizeIp(raw: string): string {
  const trimmed = raw.trim();
  const family = isIP(trimmed);
  if (family === 4) {
    return trimmed;
  }
  if (family === 6) {
    const zoneIdx = trimmed.indexOf('%');
    const addrPart = zoneIdx >= 0 ? trimmed.slice(0, zoneIdx) : trimmed;
    const zonePart = zoneIdx >= 0 ? trimmed.slice(zoneIdx).toLowerCase() : '';
    let canonical: string;
    try {
      canonical = new URL(`http://[${addrPart}]/`).hostname.slice(1, -1);
    } catch {
      return trimmed.toLowerCase().slice(0, 64);
    }
    if (zoneIdx === -1) {
      const mapped = IPV4_MAPPED_RE.exec(canonical);
      if (mapped?.[1] && mapped[2]) {
        const hi = parseInt(mapped[1], 16);
        const lo = parseInt(mapped[2], 16);
        return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
    return `${canonical}${zonePart}`.slice(0, 64);
  }
  return trimmed.slice(0, 64);
}

export function createClientIpResolver(
  trustProxy: boolean,
  override?: ClientIpResolver,
): ClientIpResolver {
  if (override) return override;
  return (c) => {
    if (trustProxy) {
      const xff = c.req.header('x-forwarded-for');
      if (xff) {
        const hops = xff.split(',');
        for (let i = hops.length - 1; i >= 0; i -= 1) {
          const candidate = hops[i]?.trim();
          if (candidate && isIP(candidate) !== 0) {
            return canonicalizeIp(candidate);
          }
        }
      }
      const realIp = c.req.header('x-real-ip')?.trim();
      if (realIp && isIP(realIp) !== 0) {
        return canonicalizeIp(realIp);
      }
    }
    try {
      const info = getConnInfo(c);
      const addr = info.remote.address;
      if (addr) return canonicalizeIp(addr);
    } catch {
      // In-process app.request() has no Node HTTP socket
    }
    return 'unknown';
  };
}

export interface IpRateLimiterOptions {
  windowMs: number;
  max: number;
  maxKeys?: number;
  nowFn?: () => number;
  resolveIp: ClientIpResolver;
}

interface Bucket {
  count: number;
  resetAt: number;
}

export function createIpRateLimiter(
  options: IpRateLimiterOptions,
): MiddlewareHandler<AppEnvContext> {
  const maxKeys = options.maxKeys ?? 50_000;
  const nowFn = options.nowFn ?? Date.now;
  const buckets = new Map<string, Bucket>();
  let opCount = 0;

  const prune = (now: number) => {
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= maxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  return async (c, next) => {
    const now = nowFn();
    opCount += 1;
    if (opCount % 256 === 0 || buckets.size >= maxKeys) {
      prune(now);
    }

    const ip = options.resolveIp(c);
    c.set('clientIp', ip);

    const existing = buckets.get(ip);
    if (!existing || existing.resetAt <= now) {
      buckets.set(ip, { count: 1, resetAt: now + options.windowMs });
      await next();
      return;
    }

    if (existing.count >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      return jsonError(c, 429, 'RATE_LIMITED', 'Too many requests, please retry later', {
        details: { retryAfterSec },
        headers: { 'Retry-After': String(retryAfterSec) },
      });
    }

    existing.count += 1;
    await next();
  };
}
