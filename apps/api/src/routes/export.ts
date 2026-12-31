import type { PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import { ExportQuerySchema } from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { formatLocalDate } from '../lib/date-time';
import { vQuery } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import {
  buildUserArchiveCsv,
  buildUserArchiveJson,
} from '../services/export-service';
import type { AppEnvContext } from '../types';

export function createExportRoutes(
  env: AppEnv,
  prisma: PrismaClient,
  nowFn: () => number = Date.now,
) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  // GET /v1/export/archive?format=json|csv
  router.get('/archive', vQuery(ExportQuerySchema), async (c) => {
    const authUser = c.get('authUser');
    const query = c.req.valid('query');
    const nowMs = nowFn();
    const dateStamp = formatLocalDate(new Date(nowMs), authUser.row.timezone);
    const archive = await buildUserArchiveJson(prisma, authUser.id, nowMs);

    if (query.format === 'csv') {
      const csv = buildUserArchiveCsv(archive);
      return c.body(csv, 200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="forgestride-archive-${dateStamp}.csv"`,
      });
    }

    return c.body(JSON.stringify(archive, null, 2), 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="forgestride-archive-${dateStamp}.json"`,
    });
  });

  return router;
}
