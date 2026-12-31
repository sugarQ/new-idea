import type { PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import type { HealthResponse } from '@forgestride/shared-types';
import type { AppEnvContext } from '../types';

const API_VERSION = '0.1.0';

export function createHealthRoutes(prisma: PrismaClient) {
  const router = new Hono<AppEnvContext>();

  const handler = async (c: import('hono').Context<AppEnvContext>) => {
    const uptimeSec = Math.max(0, Math.floor(process.uptime()));
    const timestamp = new Date().toISOString();
    try {
      await prisma.$queryRaw`SELECT 1`;
      const body: HealthResponse = {
        status: 'ok',
        version: API_VERSION,
        db: 'up',
        uptimeSec,
        timestamp,
      };
      return c.json(body, 200);
    } catch {
      const body: HealthResponse = {
        status: 'degraded',
        version: API_VERSION,
        db: 'down',
        uptimeSec,
        timestamp,
      };
      return c.json(body, 503);
    }
  };

  router.get('/health', handler);
  router.get('/v1/health', handler);

  return router;
}
