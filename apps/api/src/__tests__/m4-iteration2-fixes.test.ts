import { Prisma } from '@prisma/client';
import { Hono } from 'hono';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { stepEwmaLoad } from '@forgestride/science-engine';
import {
  ExerciseTrendResponseSchema,
  HexagonInsightsResponseSchema,
  LoadSeriesResponseSchema,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  TodayInsightsResponseSchema,
  createCursorPageSchema,
} from '@forgestride/shared-types';
import {
  formatLocalDate,
  localMidnightToUtcMs,
  resolveWeekSpec,
} from '../lib/date-time';
import { handleError } from '../middlewares/error-handler';
import type { AppEnvContext } from '../types';
import {
  createTestHarness,
  jsonHeaders,
  loginViaSms,
} from './helpers';

const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);

function parseRfc4180Csv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && csv[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

describe('M4 Iteration 2 — Regression Tests for All Review & Challenger Findings', () => {
  const harness = createTestHarness({
    envOverrides: { MOCK_OTP_CODE: '334455' },
  });
  const { app, prisma } = harness;

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.resetTrackers();
  });

  afterAll(async () => {
    await harness.dispose();
  });

  it('projects EWMA forward on rest days in GET /v1/insights/today and load-series (HIGH-1 / F-6)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ timezone: 'UTC', currentWeightKg: 75, sex: 'male' }),
        })
      ).status,
    ).toBe(200);

    const syncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_rest_day_1',
            clientUpdatedAt: '2026-10-20T09:00:00Z',
            payload: {
              clientId: 'rest-day-w1',
              title: 'Day 0 Session',
              startedAt: '2026-10-20T08:00:00Z',
              endedAt: '2026-10-20T09:00:00Z',
              durationMin: 60,
              sessionRpe: 8,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 80,
                  reps: 8,
                },
              ],
            },
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);

    const day21 = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today', { headers: h })).json(),
    );
    expect(day21.acwr.status).toBe('undertraining');
    expect(day21.acwr.daysSinceFirstWorkout).toBe(21);
    expect(day21.acwr.acwrDisplay).not.toBeNull();

    // Advance clock 2 rest days with zero new writes/recomputes
    harness.clock.offsetMs = Date.parse('2026-11-12T10:00:00Z') - Date.now();
    const s1 = stepEwmaLoad({
      prevAtl: day21.acwr.atl,
      prevCtl: day21.acwr.ctl,
      dailyTotalLoadAu: 0,
      daysSinceFirstWorkout: 22,
    });
    const s2 = stepEwmaLoad({
      prevAtl: s1.atl,
      prevCtl: s1.ctl,
      dailyTotalLoadAu: 0,
      daysSinceFirstWorkout: 23,
    });

    const day23 = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today', { headers: h })).json(),
    );
    expect(day23.acwr.status).toBe('undertraining');
    expect(day23.acwr.daysSinceFirstWorkout).toBe(23);
    expect(day23.acwr.atl).toBeCloseTo(s2.atl, 1);
    expect(day23.acwr.ctl).toBeCloseTo(s2.ctl, 1);
    expect(day23.acwr.acwrDisplay).toBeCloseTo(s2.acwrDisplay!, 2);

    const series28 = LoadSeriesResponseSchema.parse(
      await (await app.request('/v1/insights/load-series?range=7d', { headers: h })).json(),
    );
    expect(series28.series).toHaveLength(7);
    expect(series28.series[series28.series.length - 1]?.localDate).toBe('2026-11-12');
    expect(series28.series[series28.series.length - 1]?.atl).toBeCloseTo(day23.acwr.atl, 2);
  });

  it('scores wall_ball & custom functional exercises by e1rmKg and requires working sets for carry/sled radar (MAJOR F-1)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-10T10:00:00Z') - Date.now();

    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ sex: 'male', currentWeightKg: 75, timezone: 'UTC' }),
        })
      ).status,
    ).toBe(200);

    // 1. wall_ball 60kg x 10 working -> e1RM = 80, ratio = 1.25 -> 100 kg -> 1.3333xBW -> ~90 (NOT 70 from W_eff=75!)
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_wb_1',
                clientUpdatedAt: '2026-11-10T09:00:00Z',
                payload: {
                  clientId: 'wb-sess-1',
                  title: 'Wall Ball Test',
                  startedAt: '2026-11-10T08:00:00Z',
                  endedAt: '2026-11-10T08:30:00Z',
                  durationMin: 30,
                  sets: [
                    {
                      exerciseId: 'wall_ball',
                      setIndex: 1,
                      setType: 'working',
                      weightInputKg: 60,
                      reps: 10,
                    },
                  ],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    const hexWb = HexagonInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/hexagon', { headers: h })).json(),
    );
    expect(hexWb.radar.axisScores.core_functional).toBeCloseTo(89.17, 1);

    // 2. Custom functional exercise on core_functional also uses e1rmKg
    const customExRes = await app.request('/v1/exercises', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        nameZh: '自定义药球推',
        nameEn: 'Custom Functional Thruster',
        category: 'functional',
        equipment: 'kettlebell',
        mechanics: 'compound',
        weightMode: 'total',
        bodyweightFactor: 0,
        primaryMuscles: [{ muscleId: 'abs', weight: 1 }],
        radarAxis: 'core_functional',
        radarBenchmarkRatio: 1.0,
      }),
    });
    expect(customExRes.status).toBe(201);
    const customEx = (await customExRes.json()) as { id: string };

    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_custom_func',
                clientUpdatedAt: '2026-11-10T09:10:00Z',
                payload: {
                  clientId: 'custom-func-1',
                  title: 'Custom Func',
                  startedAt: '2026-11-10T08:40:00Z',
                  endedAt: '2026-11-10T09:00:00Z',
                  durationMin: 20,
                  sets: [
                    {
                      exerciseId: customEx.id,
                      setIndex: 1,
                      setType: 'working',
                      weightInputKg: 90,
                      reps: 10, // e1RM = 120 kg -> 1.60 BW -> 100
                    },
                  ],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    const hexCustom = HexagonInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/hexagon', { headers: h })).json(),
    );
    expect(hexCustom.radar.axisScores.core_functional).toBe(100);

    // 3. Carry/sled dropset MUST be ignored (working-only)
    const { auth: auth2 } = await loginViaSms(harness);
    const h2 = jsonHeaders(auth2.accessToken);
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h2,
          body: JSON.stringify({ sex: 'male', currentWeightKg: 75, timezone: 'UTC' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h2,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_sled_drop',
                clientUpdatedAt: '2026-11-10T09:00:00Z',
                payload: {
                  clientId: 'sled-drop-1',
                  title: 'Sled Drop',
                  startedAt: '2026-11-10T08:00:00Z',
                  endedAt: '2026-11-10T08:30:00Z',
                  durationMin: 30,
                  sets: [
                    {
                      exerciseId: 'sled_push',
                      setIndex: 1,
                      setType: 'working',
                      weightInputKg: 100,
                      reps: 10,
                    },
                    {
                      exerciseId: 'sled_push',
                      setIndex: 2,
                      setType: 'dropset',
                      weightInputKg: 200,
                      reps: 10,
                    },
                  ],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    const hexSled = HexagonInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/hexagon', { headers: h2 })).json(),
    );
    // Only working 100kg * 0.55 = 55kg -> 0.7333 BW (dropset 200kg ignored!)
    expect(hexSled.radar.axisScores.core_functional).toBeCloseTo(48.33, 1);
  });

  it('bounds recompute date expansion, rejects years outside 1970..2099 cleanly, fixes 0001-W01 and midnight DST (RECOMPUTE-SPAN-DOS-01 / YEAR-10000)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-12-31T08:00:00Z') - Date.now();

    // Midnight spring-forward DST zones stay on the exact localDate (never shift -1h into previous day)
    const havanaStart = localMidnightToUtcMs('2025-03-09', 'America/Havana');
    expect(formatLocalDate(new Date(havanaStart), 'America/Havana')).toBe('2025-03-09');
    expect(formatLocalDate(new Date(havanaStart - 1000), 'America/Havana')).toBe('2025-03-08');

    const santiagoStart = localMidnightToUtcMs('2025-09-07', 'America/Santiago');
    expect(formatLocalDate(new Date(santiagoStart), 'America/Santiago')).toBe('2025-09-07');
    expect(formatLocalDate(new Date(santiagoStart - 1000), 'America/Santiago')).toBe('2025-09-06');

    expect(resolveWeekSpec('0001-W01', '2026-12-31')).toBeNull();
    expect(resolveWeekSpec('9999-W52', '2026-12-31')).toBeNull();
    expect(resolveWeekSpec('9999-12-31', '2026-12-31')).toBeNull();
    expect(resolveWeekSpec('2020-W53', '2026-12-31')?.weekStart).toBe('2020-12-28');
    expect(resolveWeekSpec('2026-W53', '2026-12-31')?.weekStart).toBe('2026-12-28');

    // Out-of-range HTTP rejections (zero 500s)
    expect(
      (
        await app.request('/v1/cardio/check-duplicate', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            source: 'healthkit',
            sportSubtype: 'run',
            startedAt: '9999-12-31T23:59:59Z',
            durationSec: 1800,
          }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request('/v1/cardio/check-duplicate', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            source: 'healthkit',
            sportSubtype: 'run',
            startedAt: '0001-01-01T00:00:00Z',
            durationSec: 1800,
          }),
        })
      ).status,
    ).toBe(400);

    for (const wk of ['9999-12-31', '9999-W52', '0001-W01']) {
      expect(
        (await app.request(`/v1/insights/muscle-volume?week=${wk}`, { headers: h })).status,
        wk,
      ).toBe(400);
    }
    for (const wk of ['2020-W53', '2026-W53']) {
      expect(
        (await app.request(`/v1/insights/muscle-volume?week=${wk}`, { headers: h })).status,
        wk,
      ).toBe(200);
    }

    for (const badDate of ['0001-01-01', '1900-01-01', '9999-12-31']) {
      expect(
        (
          await app.request(`/v1/body-logs/${badDate}`, {
            method: 'PUT',
            headers: h,
            body: JSON.stringify({ weightKg: 70, source: 'manual' }),
          })
        ).status,
        badDate,
      ).toBe(400);
    }

    // Sync rejects years 0001, 1900, 9999 with INVALID_DATE_RANGE (never MUTATION_FAILED)
    const rangeRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_yr_0001',
                clientUpdatedAt: '2026-12-31T08:00:00Z',
                payload: {
                  clientId: 'yr-0001',
                  title: 'Ancient',
                  startedAt: '0001-01-01T10:00:00Z',
                  endedAt: '0001-01-01T11:00:00Z',
                  durationMin: 60,
                  sets: [{ exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 60, reps: 5 }],
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_yr_9999',
                clientUpdatedAt: '2026-12-31T08:00:00Z',
                payload: {
                  clientId: 'yr-9999',
                  title: 'Far Future',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '9999-12-31T23:59:59Z',
                  endedAt: '9999-12-31T23:59:59.999Z',
                  durationMin: 1,
                },
              },
              {
                kind: 'upsert_body_log',
                mutationId: 'm_yr_1900',
                clientUpdatedAt: '2026-12-31T08:00:00Z',
                payload: {
                  localDate: '1900-01-01',
                  weightKg: 70,
                  source: 'manual',
                },
              },
              // Valid 2018 session -> bounded cluster expansion (no 3,287-row DoS!)
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_2018_ok',
                clientUpdatedAt: '2026-12-31T08:00:00Z',
                payload: {
                  clientId: 'sess-2018',
                  title: '2018 Session',
                  startedAt: '2018-01-01T10:00:00Z',
                  endedAt: '2018-01-01T11:00:00Z',
                  durationMin: 60,
                  sets: [{ exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 60, reps: 5 }],
                },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(rangeRes.results[0]).toMatchObject({ status: 'rejected', errorCode: 'INVALID_DATE_RANGE' });
    expect(rangeRes.results[1]).toMatchObject({ status: 'rejected', errorCode: 'INVALID_DATE_RANGE' });
    expect(rangeRes.results[2]).toMatchObject({ status: 'rejected', errorCode: 'INVALID_DATE_RANGE' });
    expect(rangeRes.results[3]?.status).toBe('accepted');

    const snapshotCount = await prisma.dailyLoadSnapshot.count({
      where: { userId: auth.user.id },
    });
    expect(snapshotCount).toBeLessThan(350);
    expect(rangeRes.dailyLoadDelta.length).toBeLessThan(350);

    const todayAfter2018 = TodayInsightsResponseSchema.parse(
      await (await app.request('/v1/insights/today', { headers: h })).json(),
    );
    expect(todayAfter2018.acwr.daysSinceFirstWorkout).toBeGreaterThan(3200);
    expect(todayAfter2018.acwr.status).toBe('undertraining');
  });

  it('closes text/plain null-byte/depth bypass on manual JSON parsers (MEDIUM-1)', async () => {
    const { auth } = await loginViaSms(harness);
    const hJson = jsonHeaders(auth.accessToken);
    const hPlain = { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' };

    // Seed a valid session for templates/from-session and healthkit-exported
    const seedRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: hJson,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_hyg_seed',
                clientUpdatedAt: '2026-11-10T08:00:00Z',
                payload: {
                  clientId: 'hyg-sess-1',
                  title: 'Hygiene Seed',
                  startedAt: '2026-11-10T07:00:00Z',
                  endedAt: '2026-11-10T07:45:00Z',
                  durationMin: 45,
                  sets: [{ exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 60, reps: 8 }],
                },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(seedRes.results[0]?.status).toBe('accepted');

    // Outer NUL key via text/plain -> 400 INVALID_INPUT
    const outerNulRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hPlain,
      body: '{"bad\\u0000key":1,"mutations":[]}',
    });
    expect(outerNulRes.status).toBe(400);
    expect(((await outerNulRes.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

    // Outer depth 40 via text/plain -> 400 INVALID_INPUT
    let deep: unknown = 'x';
    for (let i = 0; i < 40; i += 1) deep = { a: deep };
    const deepRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hPlain,
      body: JSON.stringify({ extra: deep, mutations: [] }),
    });
    expect(deepRes.status).toBe(400);
    expect(((await deepRes.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

    // Per-item NUL inside text/plain sync still returns HTTP 200 with rejected item
    const itemNulRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hPlain,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'delete_session',
            mutationId: 'm_item_nul',
            clientUpdatedAt: '2026-11-10T09:00:00Z',
            payload: { clientId: 'bad\u0000id' },
          },
        ],
      }),
    });
    expect(itemNulRes.status).toBe(200);
    expect(SyncMutationsResponseSchema.parse(await itemNulRes.json()).results[0]?.status).toBe('rejected');

    // Trailing slash normalized in guard (still 404 route or 400 invalid input before routing)
    const slashNul = await app.request('/v1/sync/mutations/', {
      method: 'POST',
      headers: hPlain,
      body: '{"bad\\u0000key":1,"mutations":[]}',
    });
    expect(slashNul.status).toBe(400);

    // templates/from-session with text/plain + NUL / lone surrogate -> 400 INVALID_INPUT
    const tplNul = await app.request('/v1/templates/from-session/hyg-sess-1', {
      method: 'POST',
      headers: hPlain,
      body: '{"name":"bad\\u0000name"}',
    });
    expect(tplNul.status).toBe(400);
    expect(((await tplNul.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

    const tplSurr = await app.request('/v1/templates/from-session/hyg-sess-1', {
      method: 'POST',
      headers: hPlain,
      body: '{"name":"bad\\uD800name"}',
    });
    expect(tplSurr.status).toBe(400);
    expect(((await tplSurr.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');

    // sessions/:id/healthkit-exported with text/plain + NUL -> 400 INVALID_INPUT
    const hkNul = await app.request('/v1/sessions/hyg-sess-1/healthkit-exported', {
      method: 'POST',
      headers: hPlain,
      body: '{"x":"\\u0000"}',
    });
    expect(hkNul.status).toBe(400);
    expect(((await hkNul.json()) as { error: { code: string } }).error.code).toBe('INVALID_INPUT');
  });

  it('rejects 0.001 rounding to 0 cleanly and truncates long reflected exerciseId refs (MEDIUM-2 / MEDIUM-3)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    expect(
      (
        await app.request('/v1/body-logs/2026-11-10', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ weightKg: 0.001, source: 'manual' }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ currentWeightKg: 0.001 }),
        })
      ).status,
    ).toBe(400);

    const syncRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_body_log',
                mutationId: 'm_wt_tiny',
                clientUpdatedAt: '2026-11-10T08:00:00Z',
                payload: { localDate: '2026-11-10', weightKg: 0.001, source: 'manual' },
              },
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_ex_huge',
                clientUpdatedAt: '2026-11-10T08:00:00Z',
                payload: {
                  clientId: 'huge-ex-1',
                  title: 'Huge Ref',
                  startedAt: '2026-11-10T07:00:00Z',
                  endedAt: '2026-11-10T07:30:00Z',
                  durationMin: 30,
                  sets: [
                    {
                      exerciseId: 'A'.repeat(50000),
                      setIndex: 1,
                      setType: 'working',
                      weightInputKg: 60,
                      reps: 5,
                    },
                  ],
                },
              },
            ],
          }),
        })
      ).json(),
    );

    expect(syncRes.results[0]).toMatchObject({
      status: 'rejected',
      errorCode: 'VALIDATION_ERROR',
    });
    expect(syncRes.results[1]?.status).toBe('rejected');
    expect(syncRes.results[1]?.errorCode).toBe('INVALID_EXERCISE_REF');
    expect((syncRes.results[1]?.errorMessage ?? '').length).toBeLessThanOrEqual(120);
  });

  it('unmerges edited cardio loser moved away from winner and preserves persisted healthkit session over sparser hrSampleCount import (MEDIUM-4 / DEDUP-HRSAMPLECOUNT-01)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-12T10:00:00Z') - Date.now();

    // 1. Auto-merge manual loser into FIT winner
    const init = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_ml_fit',
                clientUpdatedAt: '2026-11-10T08:00:00Z',
                payload: {
                  clientId: 'ml-fit',
                  title: 'FIT Run',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'ml-fit-ext',
                  startedAt: '2026-11-10T06:00:00Z',
                  endedAt: '2026-11-10T06:40:00Z',
                  durationMin: 40,
                  distanceM: 8000,
                  avgHr: 158,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_ml_man',
                clientUpdatedAt: '2026-11-10T08:05:00Z',
                payload: {
                  clientId: 'ml-man',
                  title: 'Manual Run',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '2026-11-10T06:01:00Z',
                  endedAt: '2026-11-10T06:41:00Z',
                  durationMin: 40,
                  distanceM: 8000,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    const fitId = init.results[0]!.serverId!;
    const manDetail1 = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/ml-man', { headers: h })).json(),
    );
    expect(manDetail1.mergedIntoSessionId).toBe(fitId);

    // Edit manual loser to next day -> no longer matches winner -> mergedIntoSessionId cleared!
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_ml_man_move',
                clientUpdatedAt: '2026-11-11T09:00:00Z',
                payload: {
                  clientId: 'ml-man',
                  title: 'Manual Run Moved',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '2026-11-11T06:00:00Z',
                  endedAt: '2026-11-11T06:40:00Z',
                  durationMin: 40,
                  distanceM: 8000,
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    const manDetail2 = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/ml-man', { headers: h })).json(),
    );
    expect(manDetail2.mergedIntoSessionId).toBeNull();
    const visibleAfterMove = SessionPageSchema.parse(
      await (await app.request('/v1/sessions', { headers: h })).json(),
    );
    expect(visibleAfterMove.items).toHaveLength(2);

    // 2. hrSampleCount tie-break parity: persisted 100-sample healthkit session MUST NOT lose to 5-sample healthkit import
    const hk100 = Array.from({ length: 100 }, () => ({ hr: 155, durationSec: 18 }));
    const hk5 = Array.from({ length: 5 }, () => ({ hr: 155, durationSec: 360 }));
    const hkRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_hk_100',
                clientUpdatedAt: '2026-11-12T08:00:00Z',
                payload: {
                  clientId: 'hk-100',
                  title: 'HK 100 Samples',
                  sportSubtype: 'run',
                  source: 'healthkit',
                  externalId: 'hk-100-ext',
                  startedAt: '2026-11-12T06:00:00Z',
                  endedAt: '2026-11-12T06:30:00Z',
                  durationMin: 30,
                  distanceM: 5000,
                  hrSamples: hk100,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_hk_5',
                clientUpdatedAt: '2026-11-12T08:05:00Z',
                payload: {
                  clientId: 'hk-5',
                  title: 'HK 5 Samples',
                  sportSubtype: 'run',
                  source: 'healthkit',
                  externalId: 'hk-5-ext',
                  startedAt: '2026-11-12T06:00:30Z',
                  endedAt: '2026-11-12T06:30:30Z',
                  durationMin: 30,
                  distanceM: 5000,
                  hrSamples: hk5,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    const hk100Id = hkRes.results[0]!.serverId!;
    const hk5Detail = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/hk-5', { headers: h })).json(),
    );
    const hk100Detail = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/hk-100', { headers: h })).json(),
    );
    expect(hk100Detail.mergedIntoSessionId).toBeNull();
    expect(hk5Detail.mergedIntoSessionId).toBe(hk100Id);
  });

  it('exports CSV with user timezone local_date, neutralized | and Unicode invisibles, and merged_into_session_id (BUG-1 / BUG-2 / EXPORT-CSV-MERGED-01)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-12-31T02:00:00Z') - Date.now();

    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ timezone: 'Asia/Shanghai' }),
        })
      ).status,
    ).toBe(200);

    const syncRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_csv_str',
                clientUpdatedAt: '2026-11-04T18:00:00Z',
                payload: {
                  clientId: 'csv-str',
                  title: '|cmd|\' /C calc\'!A0',
                  notes: '\u200B=1+1',
                  startedAt: '2026-11-04T17:00:00Z', // 2026-11-05 01:00 CST
                  endedAt: '2026-11-04T17:45:00Z',
                  durationMin: 45,
                  sets: [{ exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 60, reps: 8 }],
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_csv_fit',
                clientUpdatedAt: '2026-12-30T18:00:00Z',
                payload: {
                  clientId: 'csv-fit',
                  title: 'FIT Winner',
                  sportSubtype: 'run',
                  source: 'fit_file',
                  externalId: 'csv-fit-ext',
                  startedAt: '2026-12-30T17:00:00Z', // 2026-12-31 01:00 CST
                  endedAt: '2026-12-30T17:40:00Z',
                  durationMin: 40,
                  distanceM: 8000,
                  avgHr: 155,
                },
              },
              {
                kind: 'upsert_cardio_session',
                mutationId: 'm_csv_man',
                clientUpdatedAt: '2026-12-30T18:05:00Z',
                payload: {
                  clientId: 'csv-man',
                  title: 'Manual Loser',
                  sportSubtype: 'run',
                  source: 'manual',
                  startedAt: '2026-12-30T17:01:00Z',
                  endedAt: '2026-12-30T17:41:00Z',
                  durationMin: 40,
                  distanceM: 8000,
                },
              },
            ],
          }),
        })
      ).json(),
    );
    const fitId = syncRes.results[1]!.serverId!;

    const csvRes = await app.request('/v1/export/archive?format=csv', { headers: h });
    expect(csvRes.status).toBe(200);
    const rows = parseRfc4180Csv(await csvRes.text());
    const header = rows[0]!;
    const idxLocalDate = header.indexOf('local_date');
    const idxMerged = header.indexOf('merged_into_session_id');
    const idxTitle = header.indexOf('title');
    const idxNotes = header.indexOf('notes');
    expect(idxMerged).toBeGreaterThan(-1);

    for (const r of rows) {
      expect(r).toHaveLength(header.length);
    }

    const strRow = rows.find((r) => r[0] === 'strength_set')!;
    expect(strRow[idxLocalDate]).toBe('2026-11-05');
    expect(strRow[idxTitle]?.startsWith("'|cmd")).toBe(true);
    expect(strRow[idxNotes]?.startsWith("'\u200B=1+1")).toBe(true);

    const winnerRow = rows.find((r) => r[idxTitle] === 'FIT Winner')!;
    const loserRow = rows.find((r) => r[idxTitle] === 'Manual Loser')!;
    expect(winnerRow[idxLocalDate]).toBe('2026-12-31');
    expect(winnerRow[idxMerged]).toBe('');
    expect(loserRow[idxLocalDate]).toBe('2026-12-31');
    expect(loserRow[idxMerged]).toBe(fitId);
  });

  it('preserves bodyweightSnapshotKg=null across weight logs, edits, and PR recomputes (BW-SNAPSHOT-NULL-DRIFT-01)', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-11-12T10:00:00Z') - Date.now();

    // User has null currentWeightKg initially
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_null_bw_1',
                clientUpdatedAt: '2026-11-12T08:00:00Z',
                payload: {
                  clientId: 'null-bw-1',
                  title: 'Pullup Null BW',
                  startedAt: '2026-11-12T07:00:00Z',
                  endedAt: '2026-11-12T07:30:00Z',
                  durationMin: 30,
                  sets: [{ exerciseId: 'pull_up', setIndex: 1, setType: 'working', weightInputKg: 0, reps: 10 }],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    // Now log bodyweight 85 kg and edit the session's notes
    const editRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_body_log',
                mutationId: 'm_log_85',
                clientUpdatedAt: '2026-11-12T08:30:00Z',
                payload: { localDate: '2026-11-12', weightKg: 85, source: 'manual' },
              },
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_null_bw_edit',
                clientUpdatedAt: '2026-11-12T09:00:00Z',
                payload: {
                  clientId: 'null-bw-1',
                  title: 'Pullup Null BW',
                  notes: 'Edited notes',
                  startedAt: '2026-11-12T07:00:00Z',
                  endedAt: '2026-11-12T07:30:00Z',
                  durationMin: 30,
                  sets: [{ exerciseId: 'pull_up', setIndex: 1, setType: 'working', weightInputKg: 0, reps: 10 }],
                },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(editRes.newPRs).toHaveLength(0);

    const detail = SessionDetailSchema.parse(
      await (await app.request('/v1/sessions/null-bw-1', { headers: h })).json(),
    );
    expect(detail.bodyweightSnapshotKg).toBeNull();
    expect(detail.strengthSets[0]?.weightEffectiveKg).toBe(0);
    expect(detail.strengthSets[0]?.e1rmKg).toBe(0);
  });

  it('covers quick-wins: dup mutationId replay, mid-batch 401, template desc 1000, assisted_pull_up trend null e1rm, body-logs weight clear & LWW, no-store on templates, strict cursor, anchored error-handler regex', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    harness.clock.offsetMs = Date.parse('2026-12-20T12:00:00Z') - Date.now();

    // 1. Cache-Control: no-store on /v1/templates
    const tplListRes = await app.request('/v1/templates', { headers: h });
    expect(tplListRes.status).toBe(200);
    expect(tplListRes.headers.get('cache-control')).toBe('no-store');

    // 2. Consistent in-batch duplicate mutationId replay across Zod reject, DB reject, conflict, and accepted
    const dupRes = SyncMutationsResponseSchema.parse(
      await (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              // Zod reject followed by valid with same mutationId -> replays VALIDATION_ERROR!
              { kind: 'bad_kind', mutationId: 'm_dup_zod' },
              {
                kind: 'upsert_body_log',
                mutationId: 'm_dup_zod',
                clientUpdatedAt: '2026-12-20T08:00:00Z',
                payload: { localDate: '2026-12-18', weightKg: 70, source: 'manual' },
              },
              // DB reject followed by valid with same mutationId -> replays INVALID_EXERCISE_REF!
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_dup_db',
                clientUpdatedAt: '2026-12-20T08:00:00Z',
                payload: {
                  clientId: 'dup-db-1',
                  title: 'Unknown Ex',
                  startedAt: '2026-12-20T06:00:00Z',
                  endedAt: '2026-12-20T06:30:00Z',
                  durationMin: 30,
                  sets: [{ exerciseId: 'does_not_exist_slug_xyz', setIndex: 1, setType: 'working', weightInputKg: 50, reps: 5 }],
                },
              },
              {
                kind: 'upsert_body_log',
                mutationId: 'm_dup_db',
                clientUpdatedAt: '2026-12-20T08:00:00Z',
                payload: { localDate: '2026-12-18', weightKg: 70, source: 'manual' },
              },
              // Accepted followed by duplicate -> replays accepted!
              {
                kind: 'upsert_body_log',
                mutationId: 'm_dup_ok',
                clientUpdatedAt: '2026-12-20T08:00:00Z',
                payload: { localDate: '2026-12-19', weightKg: 70, source: 'manual' },
              },
              {
                kind: 'upsert_body_log',
                mutationId: 'm_dup_ok',
                clientUpdatedAt: '2026-12-20T08:00:00Z',
                payload: { localDate: '2026-12-19', weightKg: 72, source: 'manual' },
              },
              // Conflict followed by duplicate -> replays conflict!
              {
                kind: 'upsert_body_log',
                mutationId: 'm_dup_conf',
                clientUpdatedAt: '2026-12-19T00:00:00Z',
                payload: { localDate: '2026-12-19', weightKg: 65, source: 'manual' },
              },
              {
                kind: 'upsert_body_log',
                mutationId: 'm_dup_conf',
                clientUpdatedAt: '2026-12-20T12:00:00Z',
                payload: { localDate: '2026-12-19', weightKg: 99, source: 'manual' },
              },
            ],
          }),
        })
      ).json(),
    );
    expect(dupRes.results[0]).toMatchObject({ status: 'rejected', errorCode: 'VALIDATION_ERROR' });
    expect(dupRes.results[1]).toEqual(dupRes.results[0]);
    expect(dupRes.results[2]).toMatchObject({ status: 'rejected', errorCode: 'INVALID_EXERCISE_REF' });
    expect(dupRes.results[3]).toEqual(dupRes.results[2]);
    expect(dupRes.results[4]?.status).toBe('accepted');
    expect(dupRes.results[5]).toEqual(dupRes.results[4]);
    expect(dupRes.results[6]?.status).toBe('conflict');
    expect(dupRes.results[7]).toEqual(dupRes.results[6]);

    // 3. Body logs: nulling out latest weightKg reverts currentWeightKg; older clientUpdatedAt returns 409
    expect(
      (
        await app.request('/v1/body-logs/2026-12-20', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ weightKg: 75, source: 'manual', clientUpdatedAt: '2026-12-20T09:00:00Z' }),
        })
      ).status,
    ).toBe(200);
    expect(Number((await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg)).toBe(75);

    expect(
      (
        await app.request('/v1/body-logs/2026-12-20', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ weightKg: 60, source: 'manual', clientUpdatedAt: '2020-01-01T00:00:00Z' }),
        })
      ).status,
    ).toBe(409);

    expect(
      (
        await app.request('/v1/body-logs/2026-12-20', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ proteinGrams: 120, source: 'manual' }),
        })
      ).status,
    ).toBe(200);
    expect(Number((await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg)).toBe(70);

    // Sync parity: clearing 2026-12-19 weightKg reverts currentWeightKg to null
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_body_log',
                mutationId: 'm_clear_wt_sync',
                clientUpdatedAt: '2026-12-20T12:00:00Z',
                payload: { localDate: '2026-12-19', proteinGrams: 110, source: 'manual' },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg).toBeNull();

    // Protein-only log does NOT wipe profile currentWeightKg when no prior weight logs exist
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ currentWeightKg: 70 }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/v1/body-logs/2026-12-21', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ proteinGrams: 130, source: 'manual' }),
        })
      ).status,
    ).toBe(200);
    expect(Number((await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg)).toBe(70);

    // 4. Assisted pull-up trend returns bestE1rmKg: null when W_eff=0 & e1rm=0; template description 1000 allowed, 1001 rejected
    expect(
      (
        await app.request('/v1/sync/mutations', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({
            mutations: [
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_ast_pu',
                clientUpdatedAt: '2026-12-20T10:00:00Z',
                payload: {
                  clientId: 'ast-pu-1',
                  title: 'Assisted Pullup',
                  startedAt: '2026-12-20T09:00:00Z',
                  endedAt: '2026-12-20T09:30:00Z',
                  durationMin: 30,
                  sets: [{ exerciseId: 'assisted_pull_up', setIndex: 1, setType: 'working', weightInputKg: 90, reps: 8 }],
                },
              },
              {
                kind: 'upsert_strength_session',
                mutationId: 'm_ast_pu_2',
                clientUpdatedAt: '2026-12-20T10:05:00Z',
                payload: {
                  clientId: 'ast-pu-2',
                  title: 'Second Session',
                  startedAt: '2026-12-20T08:00:00Z',
                  endedAt: '2026-12-20T08:30:00Z',
                  durationMin: 30,
                  sets: [{ exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 60, reps: 8 }],
                },
              },
            ],
          }),
        })
      ).status,
    ).toBe(200);

    const trend = ExerciseTrendResponseSchema.parse(
      await (await app.request('/v1/insights/exercises/assisted_pull_up/trend', { headers: h })).json(),
    );
    expect(trend.points[0]?.maxWeightKg).toBeNull();
    expect(trend.points[0]?.bestE1rmKg).toBeNull();

    expect(
      (
        await app.request('/v1/templates/from-session/ast-pu-1', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ description: 'D'.repeat(1000) }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request('/v1/templates/from-session/ast-pu-1', {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ description: 'D'.repeat(1001) }),
        })
      ).status,
    ).toBe(400);

    // 5. Strict canonical base64url pagination cursor (trailing !!! rejected)
    const p1 = SessionPageSchema.parse(
      await (await app.request('/v1/sessions?limit=1', { headers: h })).json(),
    );
    expect(p1.nextCursor).not.toBeNull();
    expect(
      (
        await app.request(`/v1/sessions?limit=1&cursor=${encodeURIComponent(p1.nextCursor! + '!!!')}`, {
          headers: h,
        })
      ).status,
    ).toBe(400);

    // 6. Anchored error-handler regex keeps benign decoy 500 while mapping Postgres message 400
    const errApp = new Hono<AppEnvContext>();
    errApp.onError(handleError);
    errApp.get('/decoy', () => {
      throw new Prisma.PrismaClientUnknownRequestError(
        'Internal queue value out of range during pool resize',
        { clientVersion: '6.19.3' },
      );
    });
    errApp.get('/pg-range', () => {
      throw new Prisma.PrismaClientUnknownRequestError(
        'PostgresError { code: "22008", message: "date/time field value out of range" }',
        { clientVersion: '6.19.3' },
      );
    });
    expect((await errApp.request('/decoy')).status).toBe(500);
    expect((await errApp.request('/pg-range')).status).toBe(400);

    // 7. Mid-batch soft-delete rethrows HTTP 401 instead of returning HTTP 200 per-item reject
    const origTx = prisma.$transaction.bind(prisma);
    let callCount = 0;
    vi.spyOn(prisma, '$transaction').mockImplementation(((...args: Parameters<typeof origTx>) => {
      callCount += 1;
      if (callCount === 2) {
        // Simulate concurrent account deletion right after jwtAuth passed & priorPrKeyMap snapshotted
        return prisma.user
          .update({ where: { id: auth.user.id }, data: { deletedAt: new Date() } })
          .then(() => origTx(...args));
      }
      return origTx(...args);
    }) as typeof prisma.$transaction);

    const midBatch401 = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'delete_session',
            mutationId: 'm_mid_401',
            clientUpdatedAt: '2026-12-20T12:00:00Z',
            payload: { clientId: 'ast-pu-1' },
          },
        ],
      }),
    });
    expect(midBatch401.status).toBe(401);
  });
});
