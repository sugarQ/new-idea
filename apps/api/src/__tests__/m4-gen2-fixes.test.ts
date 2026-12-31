import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { parseDbDate } from '../lib/date-time';
import { projectEwmaToDate } from '../services/recompute-engine';
import { createTestHarness, jsonHeaders, loginViaSms } from './helpers';

const harness = createTestHarness();
const { app, prisma, clock } = harness;

afterEach(async () => {
  await harness.resetTrackers();
});

afterAll(async () => {
  await harness.dispose();
});

describe('M4 Gen2 fixes (VJSON-TEXTPLAIN-EMPTY & LOW-01 rawAcwrUnrounded)', () => {
  it('rejects empty/whitespace/NBSP/BOM non-JSON and missing Content-Type on PUT /v1/body-logs/:localDate without wiping rows or creating phantom rows', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Seed baseline 2026-12-01 = 75 kg and latest 2026-12-20 = 82 kg / 15% BF / 140 g protein
    const seed1 = await app.request('/v1/body-logs/2026-12-01', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({
        weightKg: 75,
        source: 'manual',
        clientUpdatedAt: '2026-12-01T08:00:00Z',
      }),
    });
    expect(seed1.status).toBe(200);

    const seed2 = await app.request('/v1/body-logs/2026-12-20', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({
        weightKg: 82,
        bodyFatPct: 15,
        proteinGrams: 140,
        source: 'manual',
        clientUpdatedAt: '2026-12-20T08:00:00Z',
      }),
    });
    expect(seed2.status).toBe(200);
    expect(
      Number(
        (await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg,
      ),
    ).toBe(82);

    const rejectedCases: Array<{
      label: string;
      headers: Record<string, string>;
      body: string;
    }> = [
      {
        label: 'text/plain empty',
        headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' },
        body: '',
      },
      {
        label: 'text/plain ASCII whitespace',
        headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' },
        body: '   \t\r\n ',
      },
      {
        label: 'text/plain NBSP (U+00A0)',
        headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' },
        body: '\u00A0',
      },
      {
        label: 'text/plain BOM (U+FEFF)',
        headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' },
        body: '\uFEFF',
      },
      {
        label: 'application/octet-stream empty',
        headers: {
          authorization: `Bearer ${auth.accessToken}`,
          'content-type': 'application/octet-stream',
        },
        body: '',
      },
      {
        label: 'application/x-www-form-urlencoded empty',
        headers: {
          authorization: `Bearer ${auth.accessToken}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: '',
      },
      {
        label: 'missing Content-Type empty',
        headers: { authorization: `Bearer ${auth.accessToken}` },
        body: '',
      },
    ];

    for (const testCase of rejectedCases) {
      const res = await app.request('/v1/body-logs/2026-12-20', {
        method: 'PUT',
        headers: testCase.headers,
        body: testCase.body,
      });
      expect(res.status, testCase.label).toBe(400);
      const errBody = (await res.json()) as { error: { code: string; message: string } };
      expect(errBody.error.code, testCase.label).toBe('VALIDATION_ERROR');
      expect(errBody.error.message, testCase.label).toBe('Content-Type must be application/json');

      const row = await prisma.bodyNutritionLog.findUniqueOrThrow({
        where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-20') } },
      });
      expect(Number(row.weightKg), testCase.label).toBe(82);
      expect(Number(row.bodyFatPct), testCase.label).toBe(15);
      expect(row.proteinGrams, testCase.label).toBe(140);
      expect(row.source, testCase.label).toBe('manual');

      const user = await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } });
      expect(Number(user.currentWeightKg), testCase.label).toBe(82);
    }

    // New date (2026-12-28): non-JSON empty and missing Content-Type empty insert ZERO phantom rows
    const phantomCases: Array<{ label: string; headers: Record<string, string> }> = [
      {
        label: 'new date text/plain empty',
        headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' },
      },
      {
        label: 'new date missing Content-Type empty',
        headers: { authorization: `Bearer ${auth.accessToken}` },
      },
    ];
    for (const phantomCase of phantomCases) {
      const res = await app.request('/v1/body-logs/2026-12-28', {
        method: 'PUT',
        headers: phantomCase.headers,
        body: '',
      });
      expect(res.status, phantomCase.label).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
        'VALIDATION_ERROR',
      );
      const phantomRow = await prisma.bodyNutritionLog.findUnique({
        where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-28') } },
      });
      expect(phantomRow, phantomCase.label).toBeNull();
    }

    // Valid JSON Content-Type edge checks:
    // 1) application/json with empty body "" -> 400 and leaves row untouched
    const emptyJsonRes = await app.request('/v1/body-logs/2026-12-20', {
      method: 'PUT',
      headers: h,
      body: '',
    });
    expect(emptyJsonRes.status).toBe(400);
    expect(
      Number(
        (
          await prisma.bodyNutritionLog.findUniqueOrThrow({
            where: {
              userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-20') },
            },
          })
        ).weightKg,
      ),
    ).toBe(82);

    // 2) application/json; charset=utf-8 with explicit "{}" -> 200 and intentionally clears weightKg,
    //    reverting users.current_weight_kg to 75
    const clearJsonRes = await app.request('/v1/body-logs/2026-12-20', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: '{}',
    });
    expect(clearJsonRes.status).toBe(200);
    const clearJsonBody = (await clearJsonRes.json()) as { weightKg: number | null };
    expect(clearJsonBody.weightKg).toBeNull();
    expect(
      Number(
        (await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg,
      ),
    ).toBe(75);

    // 3) application/merge-patch+json (+json suffix) with valid JSON payload -> 200
    const mergePatchRes = await app.request('/v1/body-logs/2026-12-28', {
      method: 'PUT',
      headers: {
        authorization: `Bearer ${auth.accessToken}`,
        'content-type': 'application/merge-patch+json',
      },
      body: JSON.stringify({
        weightKg: 79.5,
        source: 'manual',
        clientUpdatedAt: '2026-12-28T08:00:00Z',
      }),
    });
    expect(mergePatchRes.status).toBe(200);
    const mergePatchBody = (await mergePatchRes.json()) as { weightKg: number };
    expect(mergePatchBody.weightKg).toBe(79.5);
    expect(
      Number(
        (await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg,
      ),
    ).toBe(79.5);
  });

  it('LOW-01: evaluates INT_02_OVERREACH against unrounded rawAcwr in (1.5, 1.5005) band on both today and load-series', async () => {
    // Unit checks on both branches of projectEwmaToDate
    const sameDay = projectEwmaToDate({
      priorAtl: 37.5075,
      priorCtl: 20,
      priorLocalDate: '2026-11-12',
      targetLocalDate: '2026-11-12',
      firstLocalDate: '2026-10-15',
    });
    expect(sameDay.status).toBe('danger');
    expect(sameDay.rawAcwr).toBe(1.5);
    expect(sameDay.rawAcwrUnrounded).toBeCloseTo(1.5003, 6);
    expect(sameDay.rawAcwrUnrounded).toBeGreaterThan(1.5);

    const nextDay = projectEwmaToDate({
      priorAtl: 50.01,
      priorCtl: 20,
      priorLocalDate: '2026-11-12',
      targetLocalDate: '2026-11-13',
      firstLocalDate: '2026-10-15',
    });
    expect(nextDay.status).toBe('danger');
    expect(nextDay.rawAcwr).toBe(1.5);
    expect(nextDay.rawAcwrUnrounded).toBeCloseTo(1.5003, 6);
    expect(nextDay.rawAcwrUnrounded).toBeGreaterThan(1.5);

    // Live PG16 + Hono integration reproduction with clock at 2026-11-13 (12:00 Asia/Shanghai)
    const baseMs = Date.UTC(2026, 10, 13, 4, 0, 0);
    clock.offsetMs = baseMs - Date.now();
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Anchor session on 2026-10-15 so firstLocalDate is 29d earlier (not calibrating)
    const anchorRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_low01_anchor',
            clientUpdatedAt: '2026-10-15T10:00:00Z',
            payload: {
              clientId: 'low01-anchor',
              source: 'manual',
              sportSubtype: 'run',
              title: 'Anchor Run',
              startedAt: '2026-10-15T01:00:00Z',
              endedAt: '2026-10-15T01:20:00Z',
              durationMin: 20,
              distanceM: 3000,
              rpe: 4,
            },
          },
        ],
      }),
    });
    expect(anchorRes.status).toBe(200);

    // Replace snapshots after 2026-10-15 with exact boundary snapshot on 2026-11-12
    await prisma.dailyLoadSnapshot.deleteMany({
      where: {
        userId: auth.user.id,
        localDate: { gt: parseDbDate('2026-10-15') },
      },
    });
    await prisma.dailyLoadSnapshot.create({
      data: {
        userId: auth.user.id,
        localDate: parseDbDate('2026-11-12'),
        strengthLoadAu: 250,
        cardioLoadAu: 0,
        totalLoadAu: 250,
        atl7d: 50.01,
        ctl28d: 20,
        acwr: 2.000,
        acwrStatus: 'danger',
        activeWarningsJson: [],
      },
    });

    const todayRes = await app.request('/v1/insights/today', { headers: h });
    expect(todayRes.status).toBe(200);
    const todayBody = (await todayRes.json()) as {
      localDate: string;
      acwr: { status: string; rawAcwr: number; acwrDisplay: number | null };
      activeWarnings: Array<{ ruleId: string }>;
    };
    expect(todayBody.localDate).toBe('2026-11-13');
    expect(todayBody.acwr.status).toBe('danger');
    expect(todayBody.acwr.rawAcwr).toBe(1.5);
    expect(todayBody.acwr.acwrDisplay).toBe(1.5);
    expect(todayBody.activeWarnings.some((w) => w.ruleId === 'INT_02_OVERREACH')).toBe(true);

    const loadRes = await app.request('/v1/insights/load-series?range=7d', { headers: h });
    expect(loadRes.status).toBe(200);
    const loadBody = (await loadRes.json()) as {
      series: Array<{
        localDate: string;
        status: string;
        rawAcwr: number;
        acwrDisplay: number | null;
        activeWarnings: Array<{ ruleId: string }>;
      }>;
    };
    const day13 = loadBody.series.find((r) => r.localDate === '2026-11-13');
    expect(day13).toBeDefined();
    expect(day13!.status).toBe('danger');
    expect(day13!.rawAcwr).toBe(1.5);
    expect(day13!.acwrDisplay).toBe(1.5);
    expect(day13!.activeWarnings.some((w) => w.ruleId === 'INT_02_OVERREACH')).toBe(true);
  });
});
