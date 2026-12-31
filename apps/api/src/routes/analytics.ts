import type { Prisma, PrismaClient } from '@prisma/client';
import { Hono } from 'hono';
import {
  AnalyticsEventsBatchRequestSchema,
  type AnalyticsEventInput,
  type AnalyticsEventsResponse,
} from '@forgestride/shared-types';
import type { AppEnv } from '../config/env';
import { isSupportedTimestampMs } from '../lib/date-time';
import { AppError } from '../lib/errors';
import { vJson } from '../lib/validation';
import { createJwtAuthMiddleware } from '../middlewares/jwt-auth';
import type { AppEnvContext } from '../types';

function normalizeAnalyticsProperties(event: AnalyticsEventInput): Prisma.InputJsonValue {
  if (event.eventName === 'cardio_imported') {
    const source =
      event.properties.source === 'fit_file'
        ? 'fit'
        : event.properties.source === 'gpx_file'
          ? 'gpx'
          : event.properties.source;
    return {
      ...event.properties,
      source,
    } as Prisma.InputJsonValue;
  }
  return event.properties as Prisma.InputJsonValue;
}

export function createAnalyticsRoutes(env: AppEnv, prisma: PrismaClient) {
  const router = new Hono<AppEnvContext>();
  const jwtAuth = createJwtAuthMiddleware(env, prisma);

  router.use('*', jwtAuth);

  // POST /v1/analytics/events (single or batch, closed 11-event strict allowlist)
  router.post(
    '/events',
    vJson(AnalyticsEventsBatchRequestSchema),
    async (c) => {
      const authUser = c.get('authUser');
      const body = c.req.valid('json');
      const events = 'events' in body ? body.events : [body];
      for (const ev of events) {
        const occurredMs = Date.parse(ev.occurredAt);
        if (!isSupportedTimestampMs(occurredMs)) {
          throw new AppError(
            400,
            'VALIDATION_ERROR',
            'occurredAt must be between 1970-01-01 and 2099-12-31',
          );
        }
      }

      await prisma.analyticsEvent.createMany({
        data: events.map((ev) => ({
          userId: authUser.id,
          eventName: ev.eventName,
          propertiesJson: normalizeAnalyticsProperties(ev),
          occurredAt: new Date(ev.occurredAt),
        })),
      });

      const response: AnalyticsEventsResponse = { accepted: events.length };
      return c.json(response, 200);
    },
  );

  return router;
}
