import { Prisma } from '@prisma/client';
import { Hono } from 'hono';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { hasLoneSurrogate, truncateUtf16Safe } from '../lib/validation';
import {
  PG_INPUT_SQLSTATES,
  PG_UNKNOWN_INPUT_SQLSTATE_RE,
  handleError,
} from '../middlewares/error-handler';
import { neutralizeCsvCell } from '../services/export-service';
import { addLocalDays, formatLocalDate, parseDbDate } from '../lib/date-time';
import type { AppEnvContext } from '../types';
import { createTestHarness, jsonHeaders, loginViaSms } from './helpers';

const harness = createTestHarness();
const { app, prisma, clock } = harness;

afterEach(async () => {
  await harness.resetTrackers();
});

afterAll(async () => {
  await harness.dispose();
});

/**
 * Minimal RFC 4180 CSV parser returning array of rows (each row array of unquoted strings).
 */
function parseCsvRfc4180(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csv.length; i += 1) {
    const ch = csv[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csv[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      if (csv[i + 1] === '\n') i += 1;
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

describe('M4 Iteration 3 surgical fixes & regression coverage (real PG16)', () => {
  it('DE-01: neutralizes all Unicode control/format/separator/default-ignorable/filler prefixes in CSV (unit + live HTTP)', async () => {
    const invisiblePrefixes: Array<[string, number]> = [
      ['U+0000', 0x0000],
      ['U+007F', 0x007f],
      ['U+0085', 0x0085],
      ['U+00AD', 0x00ad],
      ['U+034F', 0x034f],
      ['U+061C', 0x061c],
      ['U+115F', 0x115f],
      ['U+1160', 0x1160],
      ['U+180E', 0x180e],
      ['U+200B', 0x200b],
      ['U+200C', 0x200c],
      ['U+200D', 0x200d],
      ['U+200E', 0x200e],
      ['U+200F', 0x200f],
      ['U+202A', 0x202a],
      ['U+202B', 0x202b],
      ['U+202C', 0x202c],
      ['U+202D', 0x202d],
      ['U+202E', 0x202e],
      ['U+2060', 0x2060],
      ['U+2061', 0x2061],
      ['U+2062', 0x2062],
      ['U+2063', 0x2063],
      ['U+2064', 0x2064],
      ['U+2066', 0x2066],
      ['U+2067', 0x2067],
      ['U+2068', 0x2068],
      ['U+2069', 0x2069],
      ['U+3164', 0x3164],
      ['U+FEFF', 0xfeff],
      ['U+FFA0', 0xffa0],
      ['U+00A0', 0x00a0],
      ['U+3000', 0x3000],
    ];

    // Unit-level checks across all prefixes and formula triggers
    for (const [label, cp] of invisiblePrefixes) {
      const ch = String.fromCodePoint(cp);
      for (const trigger of ['=1+1', '+1+1', '-1+1', '@SUM(1)', '|cmd']) {
        const input = `${ch}${trigger}`;
        const out = neutralizeCsvCell(input);
        const unquoted = out.startsWith('"') && out.endsWith('"') ? out.slice(1, -1).replaceAll('""', '"') : out;
        expect(unquoted.startsWith(`'${ch}`), `${label} with ${trigger}`).toBe(true);
      }
    }

    // Direct triggers still neutralized
    for (const raw of ['=1', '+1', '-1', '@A1', '|calc', '\t=1', '\r=1', '\n=1']) {
      const out = neutralizeCsvCell(raw);
      const unquoted = out.startsWith('"') && out.endsWith('"') ? out.slice(1, -1).replaceAll('""', '"') : out;
      expect(unquoted.startsWith("'"), `direct ${JSON.stringify(raw)}`).toBe(true);
    }

    // Numbers and benign text are NOT altered
    expect(neutralizeCsvCell(-123)).toBe('-123');
    expect(neutralizeCsvCell(45.6)).toBe('45.6');
    expect(neutralizeCsvCell('深蹲训练 💪')).toBe('深蹲训练 💪');

    // Live HTTP export verification (note: U+0000 is already blocked by null-byte-guard at HTTP boundary)
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    const httpPrefixes = invisiblePrefixes.filter(([, cp]) => cp !== 0x0000);
    const mutations = httpPrefixes.map(([label, cp], idx) => {
      const ch = String.fromCodePoint(cp);
      return {
        kind: 'upsert_strength_session' as const,
        mutationId: `m_csv_${idx}`,
        clientUpdatedAt: '2026-12-20T10:00:00Z',
        payload: {
          clientId: `csv-sec-${idx}`,
          title: `${ch}=CMD()|' /C calc'!A0`,
          notes: `${ch}+SUM(1,2) ${label}`,
          startedAt: '2026-12-20T09:00:00Z',
          endedAt: '2026-12-20T09:30:00Z',
          durationMin: 30,
          sets: [
            {
              exerciseId: 'barbell_bench_press',
              setIndex: 1,
              setType: 'working' as const,
              weightInputKg: 60,
              reps: 8,
              isCompleted: true,
            },
          ],
        },
      };
    });

    const syncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ mutations }),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as { results: Array<{ status: string }> };
    expect(syncBody.results.every((r) => r.status === 'accepted')).toBe(true);

    const exportRes = await app.request('/v1/export/archive?format=csv', { headers: h });
    expect(exportRes.status).toBe(200);
    const csvText = await exportRes.text();
    const rows = parseCsvRfc4180(csvText);
    const header = rows[0]!;
    const titleCol = header.indexOf('title');
    const notesCol = header.indexOf('notes');
    expect(titleCol).toBeGreaterThanOrEqual(0);
    expect(notesCol).toBeGreaterThanOrEqual(0);
    expect(rows.length).toBe(httpPrefixes.length + 1);

    for (let i = 1; i < rows.length; i += 1) {
      const row = rows[i]!;
      expect(row.length).toBe(header.length);
      expect(row[titleCol]!.startsWith("'"), `row ${i} title`).toBe(true);
      expect(row[notesCol]!.startsWith("'"), `row ${i} notes`).toBe(true);
    }
  });

  it('DEDUP-WINNER-ORPHAN: unmerges diverged children on winner edit and recomputes both dates while keeping matching children merged', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // 1. Create fit_file winner + 2 manual run children (childA at 01:58Z, childB at 02:02Z)
    const setupRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_w_create',
            clientUpdatedAt: '2026-12-22T03:00:00Z',
            payload: {
              clientId: 'dedup-win-1',
              source: 'fit_file',
              externalId: 'fit-win-1',
              sportSubtype: 'run',
              title: 'Morning Run FIT',
              startedAt: '2026-12-22T02:00:00Z',
              endedAt: '2026-12-22T02:30:00Z',
              durationMin: 30,
              distanceM: 5000,
              avgHr: 150,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_c1_create',
            clientUpdatedAt: '2026-12-22T03:01:00Z',
            payload: {
              clientId: 'dedup-child-a',
              source: 'manual',
              sportSubtype: 'run',
              title: 'Manual Run A',
              startedAt: '2026-12-22T01:58:00Z',
              endedAt: '2026-12-22T02:28:00Z',
              durationMin: 30,
              distanceM: 5000,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_c2_create',
            clientUpdatedAt: '2026-12-22T03:02:00Z',
            payload: {
              clientId: 'dedup-child-b',
              source: 'manual',
              sportSubtype: 'run',
              title: 'Manual Run B',
              startedAt: '2026-12-22T02:04:00Z',
              endedAt: '2026-12-22T02:34:00Z',
              durationMin: 30,
              distanceM: 5000,
            },
          },
        ],
      }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as {
      results: Array<{ status: string; serverId: string }>;
    };
    expect(setupBody.results.every((r) => r.status === 'accepted')).toBe(true);
    const winnerId = setupBody.results[0]!.serverId;
    const childAId = setupBody.results[1]!.serverId;
    const childBId = setupBody.results[2]!.serverId;

    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childAId } })).mergedIntoSessionId).toBe(winnerId);
    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childBId } })).mergedIntoSessionId).toBe(winnerId);

    // 2. Shift winner forward 4 min (02:00 -> 02:04): childA is now 6 min away (>300s -> unmerged),
    //    childB is 0 min away (still matches -> stays merged!)
    const shiftRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_w_shift',
            clientUpdatedAt: '2026-12-22T04:00:00Z',
            payload: {
              clientId: 'dedup-win-1',
              source: 'fit_file',
              externalId: 'fit-win-1',
              sportSubtype: 'run',
              title: 'Morning Run FIT Shifted',
              startedAt: '2026-12-22T02:04:00Z',
              endedAt: '2026-12-22T02:34:00Z',
              durationMin: 30,
              distanceM: 5000,
              avgHr: 150,
            },
          },
        ],
      }),
    });
    expect(shiftRes.status).toBe(200);
    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childAId } })).mergedIntoSessionId).toBeNull();
    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childBId } })).mergedIntoSessionId).toBe(winnerId);

    // 3. Edit winner to cycle on a later day -> childB unmerges & both dates recompute!
    const editRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_w_cycle',
            clientUpdatedAt: '2026-12-24T04:00:00Z',
            payload: {
              clientId: 'dedup-win-1',
              source: 'fit_file',
              externalId: 'fit-win-1',
              sportSubtype: 'cycle',
              title: 'Morning Ride FIT',
              startedAt: '2026-12-24T02:00:00Z',
              endedAt: '2026-12-24T03:30:00Z',
              durationMin: 90,
              distanceM: 30000,
              avgHr: 150,
            },
          },
        ],
      }),
    });
    expect(editRes.status).toBe(200);
    expect((await prisma.workoutSession.findUniqueOrThrow({ where: { id: childBId } })).mergedIntoSessionId).toBeNull();

    // All 3 sessions are now visible in GET /v1/sessions
    const listRes = await app.request('/v1/sessions?limit=10', { headers: h });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listBody.items.map((s) => s.id).sort()).toEqual([winnerId, childAId, childBId].sort());

    // Both 2026-12-22 (unmerged runs) and 2026-12-24 (moved cycle) have non-zero cardio load snapshots
    const snap22 = await prisma.dailyLoadSnapshot.findUniqueOrThrow({
      where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-22') } },
    });
    const snap24 = await prisma.dailyLoadSnapshot.findUniqueOrThrow({
      where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-24') } },
    });
    expect(Number(snap22.cardioLoadAu)).toBeGreaterThan(0);
    expect(Number(snap24.cardioLoadAu)).toBeGreaterThan(0);
  });

  it('DELTA-CAP-420: caps dailyLoadDelta strictly at 400 sorted ascending rows even with 420 active dates and chunks >500 snapshots cleanly', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);
    const startDate = '2025-07-01'; // spans > 500 calendar days to today (2026-12-31)

    const allMutations = Array.from({ length: 420 }, (_, i) => {
      const ld = addLocalDays(startDate, i);
      return {
        kind: 'upsert_cardio_session' as const,
        mutationId: `m_420_${i}`,
        clientUpdatedAt: `${ld}T10:00:00Z`,
        payload: {
          clientId: `cap420-${i}`,
          source: 'manual' as const,
          sportSubtype: 'run' as const,
          title: `Run ${i}`,
          startedAt: `${ld}T06:00:00Z`,
          endedAt: `${ld}T06:30:00Z`,
          durationMin: 30,
          distanceM: 5000,
        },
      };
    });

    for (let i = 0; i < allMutations.length; i += 100) {
      const chunkRes = await app.request('/v1/sync/mutations', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ mutations: allMutations.slice(i, i + 100) }),
      });
      expect(chunkRes.status).toBe(200);
    }

    // Edit earliest session (day 0) to trigger recompute across all 420 active dates (>500 calendar span)
    const editRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_420_edit_first',
            clientUpdatedAt: '2026-12-30T10:00:00Z',
            payload: {
              clientId: 'cap420-0',
              source: 'manual',
              sportSubtype: 'run',
              title: 'Run 0 Updated',
              startedAt: `${startDate}T06:00:00Z`,
              endedAt: `${startDate}T06:45:00Z`,
              durationMin: 45,
              distanceM: 7500,
            },
          },
        ],
      }),
    });
    expect(editRes.status).toBe(200);
    const editBody = (await editRes.json()) as {
      dailyLoadDelta: Array<{ localDate: string }>;
    };
    expect(editBody.dailyLoadDelta.length).toBe(400);

    // Strictly ascending order and ends at most recent snapshot date
    for (let i = 1; i < editBody.dailyLoadDelta.length; i += 1) {
      expect(
        editBody.dailyLoadDelta[i]!.localDate > editBody.dailyLoadDelta[i - 1]!.localDate,
      ).toBe(true);
    }
    const todayLocal = formatLocalDate(new Date(), auth.user.timezone);
    expect(editBody.dailyLoadDelta[399]!.localDate).toBe(todayLocal);

    // Confirm chunked snapshot insert persisted >500 rows cleanly
    const totalSnaps = await prisma.dailyLoadSnapshot.count({ where: { userId: auth.user.id } });
    expect(totalSnaps).toBeGreaterThan(500);
  });

  it('projects INT_02_OVERREACH on load-series and INT_04_CARDIO_CROWDING on both today & load-series without cold-start false positives', async () => {
    const baseMs = Date.UTC(2026, 10, 20, 4, 0, 0); // 2026-11-20T04:00:00Z (12:00 Asia/Shanghai)
    clock.offsetMs = baseMs - Date.now();
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Part A: INT_02_OVERREACH on load-series?range=7d when latest snapshot is startLocalDate - 1 (2026-11-13)
    const syncOverreach = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_or_anchor',
            clientUpdatedAt: '2026-10-15T10:00:00Z',
            payload: {
              clientId: 'or-anchor',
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
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_or_1',
            clientUpdatedAt: '2026-11-12T10:00:00Z',
            payload: {
              clientId: 'or-1',
              source: 'fit_file',
              sportSubtype: 'run',
              title: 'Heavy Run 1',
              startedAt: '2026-11-12T01:00:00Z',
              endedAt: '2026-11-12T02:30:00Z',
              durationMin: 90,
              distanceM: 18000,
              avgHr: 175,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_or_2',
            clientUpdatedAt: '2026-11-13T10:00:00Z',
            payload: {
              clientId: 'or-2',
              source: 'fit_file',
              sportSubtype: 'run',
              title: 'Heavy Run 2',
              startedAt: '2026-11-13T01:00:00Z',
              endedAt: '2026-11-13T02:30:00Z',
              durationMin: 90,
              distanceM: 18000,
              avgHr: 175,
            },
          },
        ],
      }),
    });
    expect(syncOverreach.status).toBe(200);

    // Delete snapshots after 2026-11-13 to simulate clock advancing 7 rest days with no new sync
    await prisma.dailyLoadSnapshot.deleteMany({
      where: {
        userId: auth.user.id,
        localDate: { gt: parseDbDate('2026-11-13') },
      },
    });

    const loadRes = await app.request('/v1/insights/load-series?range=7d', { headers: h });
    expect(loadRes.status).toBe(200);
    const loadBody = (await loadRes.json()) as {
      series: Array<{ localDate: string; activeWarnings: Array<{ ruleId: string }> }>;
    };
    const day14 = loadBody.series.find((r) => r.localDate === '2026-11-14');
    expect(day14).toBeDefined();
    expect(day14!.activeWarnings.some((w) => w.ruleId === 'INT_02_OVERREACH')).toBe(true);

    // Part B: INT_04_CARDIO_CROWDING on projected rest days in BOTH today & load-series
    const { auth: authCrowd } = await loginViaSms(harness);
    const hCrowd = jsonHeaders(authCrowd.accessToken);
    const crowdSync = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hCrowd,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_cr_prior',
            clientUpdatedAt: '2026-10-10T10:00:00Z',
            payload: {
              clientId: 'cr-prior',
              title: 'Strong Squat',
              startedAt: '2026-10-10T02:00:00Z',
              endedAt: '2026-10-10T02:45:00Z',
              durationMin: 45,
              sets: [
                {
                  exerciseId: 'barbell_back_squat',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 120,
                  reps: 5,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_cr_recent',
            clientUpdatedAt: '2026-11-10T10:00:00Z',
            payload: {
              clientId: 'cr-recent',
              title: 'Weaker Squat',
              startedAt: '2026-11-10T02:00:00Z',
              endedAt: '2026-11-10T02:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: 'barbell_back_squat',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 100,
                  reps: 5,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_cr_run1',
            clientUpdatedAt: '2026-11-16T10:00:00Z',
            payload: {
              clientId: 'cr-run-1',
              source: 'fit_file',
              sportSubtype: 'run',
              title: 'Long Run 1',
              startedAt: '2026-11-16T02:00:00Z',
              endedAt: '2026-11-16T03:30:00Z',
              durationMin: 90,
              distanceM: 18000,
              avgHr: 170,
            },
          },
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_cr_run2',
            clientUpdatedAt: '2026-11-17T10:00:00Z',
            payload: {
              clientId: 'cr-run-2',
              source: 'fit_file',
              sportSubtype: 'run',
              title: 'Long Run 2',
              startedAt: '2026-11-17T02:00:00Z',
              endedAt: '2026-11-17T03:30:00Z',
              durationMin: 90,
              distanceM: 18000,
              avgHr: 170,
            },
          },
        ],
      }),
    });
    expect(crowdSync.status).toBe(200);
    await prisma.dailyLoadSnapshot.deleteMany({
      where: {
        userId: authCrowd.user.id,
        localDate: { gt: parseDbDate('2026-11-17') },
      },
    });

    const todayCrowdRes = await app.request('/v1/insights/today', { headers: hCrowd });
    expect(todayCrowdRes.status).toBe(200);
    const todayCrowdBody = (await todayCrowdRes.json()) as {
      activeWarnings: Array<{ ruleId: string }>;
    };
    expect(todayCrowdBody.activeWarnings.some((w) => w.ruleId === 'INT_04_CARDIO_CROWDING')).toBe(true);

    const loadCrowdRes = await app.request('/v1/insights/load-series?range=7d', { headers: hCrowd });
    expect(loadCrowdRes.status).toBe(200);
    const loadCrowdBody = (await loadCrowdRes.json()) as {
      series: Array<{ localDate: string; activeWarnings: Array<{ ruleId: string }> }>;
    };
    const projToday = loadCrowdBody.series.find((r) => r.localDate === '2026-11-20');
    expect(projToday).toBeDefined();
    expect(projToday!.activeWarnings.some((w) => w.ruleId === 'INT_04_CARDIO_CROWDING')).toBe(true);

    // Part C: Cold-start user (<14d) on projected rest day emits NO INT_02_OVERREACH / INT_04_CARDIO_CROWDING
    const { auth: authCold } = await loginViaSms(harness);
    const hCold = jsonHeaders(authCold.accessToken);
    await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: hCold,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: 'm_cold_1',
            clientUpdatedAt: '2026-11-17T10:00:00Z',
            payload: {
              clientId: 'cold-1',
              source: 'fit_file',
              sportSubtype: 'run',
              title: 'Cold Heavy 1',
              startedAt: '2026-11-17T02:00:00Z',
              endedAt: '2026-11-17T03:30:00Z',
              durationMin: 90,
              distanceM: 18000,
              avgHr: 180,
            },
          },
        ],
      }),
    });
    await prisma.dailyLoadSnapshot.deleteMany({
      where: {
        userId: authCold.user.id,
        localDate: { gt: parseDbDate('2026-11-17') },
      },
    });
    const coldTodayRes = await app.request('/v1/insights/today', { headers: hCold });
    expect(coldTodayRes.status).toBe(200);
    const coldTodayBody = (await coldTodayRes.json()) as {
      acwr: { status: string };
      activeWarnings: Array<{ ruleId: string }>;
    };
    expect(coldTodayBody.acwr.status).toBe('calibrating');
    expect(coldTodayBody.activeWarnings).toEqual([]);
  });

  it('truncates from-session notes and safeRefPreview without splitting UTF-16 surrogate pairs', async () => {
    // Unit verification
    const boundarySplit = `${'A'.repeat(999)}💪${'Z'.repeat(500)}`;
    const truncated = truncateUtf16Safe(boundarySplit, 1000);
    expect(truncated.length).toBe(999);
    expect(hasLoneSurrogate(truncated)).toBe(false);

    const exactFit = `${'A'.repeat(998)}💪B`;
    const truncatedFit = truncateUtf16Safe(exactFit, 1000);
    expect(truncatedFit.length).toBe(1000);
    expect(hasLoneSurrogate(truncatedFit)).toBe(false);

    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    const syncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_note_emoji',
            clientUpdatedAt: '2026-12-20T10:00:00Z',
            payload: {
              clientId: 'note-emoji-1',
              title: 'Emoji Notes',
              notes: boundarySplit,
              startedAt: '2026-12-20T09:00:00Z',
              endedAt: '2026-12-20T09:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_note_plain',
            clientUpdatedAt: '2026-12-20T10:01:00Z',
            payload: {
              clientId: 'note-plain-1',
              title: 'Long Plain Notes',
              notes: 'N'.repeat(1500),
              startedAt: '2026-12-20T10:00:00Z',
              endedAt: '2026-12-20T10:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_ref_surrogate',
            clientUpdatedAt: '2026-12-20T10:02:00Z',
            payload: {
              clientId: 'ref-surrogate-1',
              title: 'Bad Ref Emoji',
              startedAt: '2026-12-20T11:00:00Z',
              endedAt: '2026-12-20T11:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: `${'X'.repeat(63)}💪!`,
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    const syncBody = (await syncRes.json()) as {
      results: Array<{ status: string; errorCode?: string; errorMessage?: string }>;
    };
    expect(syncBody.results[0]!.status).toBe('accepted');
    expect(syncBody.results[1]!.status).toBe('accepted');
    expect(syncBody.results[2]!.status).toBe('rejected');
    expect(syncBody.results[2]!.errorCode).toBe('INVALID_EXERCISE_REF');
    expect(hasLoneSurrogate(syncBody.results[2]!.errorMessage!)).toBe(false);
    expect(syncBody.results[2]!.errorMessage!.endsWith('X...')).toBe(true);

    const tplEmojiRes = await app.request('/v1/templates/from-session/note-emoji-1', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ name: 'FromEmojiNotes' }),
    });
    expect(tplEmojiRes.status).toBe(201);
    const tplEmoji = (await tplEmojiRes.json()) as { description: string };
    expect(tplEmoji.description.length).toBe(999);
    expect(hasLoneSurrogate(tplEmoji.description)).toBe(false);

    const tplPlainRes = await app.request('/v1/templates/from-session/note-plain-1', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ name: 'FromLongPlainNotes' }),
    });
    expect(tplPlainRes.status).toBe(201);
    const tplPlain = (await tplPlainRes.json()) as { description: string };
    expect(tplPlain.description.length).toBe(1000);
  });

  it('fixes BODY-PROT-STALE (PUT + sync), BODY-EQ-PARITY, and VJSON-TEXTPLAIN-EMPTY', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Ensure known proteinTargetGPerKg = 1.8
    expect(
      (
        await app.request('/v1/users/me', {
          method: 'PATCH',
          headers: h,
          body: JSON.stringify({ proteinTargetGPerKg: 1.8 }),
        })
      ).status,
    ).toBe(200);

    // Log 2026-12-20 = 75 kg, 2026-12-22 = 80 kg
    expect(
      (
        await app.request('/v1/body-logs/2026-12-20', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ weightKg: 75, source: 'manual', clientUpdatedAt: '2026-12-20T08:00:00Z' }),
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request('/v1/body-logs/2026-12-22', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ weightKg: 80, source: 'manual', clientUpdatedAt: '2026-12-22T08:00:00Z' }),
        })
      ).status,
    ).toBe(200);

    // BODY-PROT-STALE on PUT: clear 80 kg & log 150g protein -> derived against reverted 75 kg (150 > 75*1.8*1.1=148.5 -> 'high')
    const clearPutRes = await app.request('/v1/body-logs/2026-12-22', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ proteinGrams: 150, source: 'manual', clientUpdatedAt: '2026-12-22T09:00:00Z' }),
    });
    expect(clearPutRes.status).toBe(200);
    const clearPut = (await clearPutRes.json()) as { weightKg: number | null; proteinStatus: string | null };
    expect(clearPut.weightKg).toBeNull();
    expect(clearPut.proteinStatus).toBe('high');
    expect(Number((await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg)).toBe(75);

    // BODY-PROT-STALE on sync: clear remaining weight log (2026-12-20) -> currentWeightKg=null, proteinStatus=null
    const clearSyncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_body_log',
            mutationId: 'm_bp_clear',
            clientUpdatedAt: '2026-12-22T10:00:00Z',
            payload: { localDate: '2026-12-20', proteinGrams: 150, source: 'manual' },
          },
        ],
      }),
    });
    expect(clearSyncRes.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: auth.user.id } })).currentWeightKg).toBeNull();
    const row20 = await prisma.bodyNutritionLog.findUniqueOrThrow({
      where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-20') } },
    });
    expect(row20.proteinStatus).toBeNull();

    // BODY-EQ-PARITY on PUT: equal clientUpdatedAt is an idempotent no-op (never overwrites)
    const eqTs = '2026-12-25T09:00:00Z';
    const eq1 = await app.request('/v1/body-logs/2026-12-25', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ weightKg: 77, source: 'manual', clientUpdatedAt: eqTs }),
    });
    expect(eq1.status).toBe(200);
    const eq2 = await app.request('/v1/body-logs/2026-12-25', {
      method: 'PUT',
      headers: h,
      body: JSON.stringify({ weightKg: 99, source: 'manual', clientUpdatedAt: eqTs }),
    });
    expect(eq2.status).toBe(200);
    const eq2Body = (await eq2.json()) as { weightKg: number };
    expect(eq2Body.weightKg).toBe(77);
    const row25 = await prisma.bodyNutritionLog.findUniqueOrThrow({
      where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-25') } },
    });
    expect(Number(row25.weightKg)).toBe(77);

    // VJSON-TEXTPLAIN-EMPTY: non-JSON Content-Type with non-empty body returns 400 and does NOT wipe existing row
    expect(
      (
        await app.request('/v1/body-logs/2026-12-29', {
          method: 'PUT',
          headers: h,
          body: JSON.stringify({ weightKg: 82, proteinGrams: 140, source: 'manual' }),
        })
      ).status,
    ).toBe(200);

    const textPlainRes = await app.request('/v1/body-logs/2026-12-29', {
      method: 'PUT',
      headers: { authorization: `Bearer ${auth.accessToken}`, 'content-type': 'text/plain' },
      body: JSON.stringify({ weightKg: 99, source: 'manual' }),
    });
    expect(textPlainRes.status).toBe(400);
    expect(((await textPlainRes.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

    const missingCtRes = await app.request('/v1/body-logs/2026-12-29', {
      method: 'PUT',
      headers: { authorization: `Bearer ${auth.accessToken}` },
      body: JSON.stringify({ weightKg: 99, source: 'manual' }),
    });
    expect(missingCtRes.status).toBe(400);

    const row29 = await prisma.bodyNutritionLog.findUniqueOrThrow({
      where: { userId_localDate: { userId: auth.user.id, localDate: parseDbDate('2026-12-29') } },
    });
    expect(Number(row29.weightKg)).toBe(82);
    expect(row29.proteinGrams).toBe(140);
  });

  it('covers polish fixes: CURSOR-TRIM, /v1/analytics no-store, SQLSTATE 22008, and occurredAt/exportedAt year bounds', async () => {
    const { auth } = await loginViaSms(harness);
    const h = jsonHeaders(auth.accessToken);

    // Seed 2 sessions for pagination cursor
    const syncRes = await app.request('/v1/sync/mutations', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_cur_1',
            clientUpdatedAt: '2026-12-20T10:00:00Z',
            payload: {
              clientId: 'cur-1',
              title: 'S1',
              startedAt: '2026-12-20T09:00:00Z',
              endedAt: '2026-12-20T09:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
          {
            kind: 'upsert_strength_session',
            mutationId: 'm_cur_2',
            clientUpdatedAt: '2026-12-21T10:00:00Z',
            payload: {
              clientId: 'cur-2',
              title: 'S2',
              startedAt: '2026-12-21T09:00:00Z',
              endedAt: '2026-12-21T09:30:00Z',
              durationMin: 30,
              sets: [
                {
                  exerciseId: 'barbell_bench_press',
                  setIndex: 1,
                  setType: 'working',
                  weightInputKg: 60,
                  reps: 8,
                  isCompleted: true,
                },
              ],
            },
          },
        ],
      }),
    });
    expect(syncRes.status).toBe(200);
    const curSyncBody = (await syncRes.json()) as { results: Array<{ status: string }> };
    expect(curSyncBody.results.every((r) => r.status === 'accepted')).toBe(true);

    const page1Res = await app.request('/v1/sessions?limit=1', { headers: h });
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as { nextCursor: string };
    expect(page1.nextCursor).toBeTruthy();

    // CURSOR-TRIM: leading/trailing whitespace or newline rejected 400
    for (const badCursor of [
      ` ${page1.nextCursor}`,
      `${page1.nextCursor} `,
      `${page1.nextCursor}\n`,
    ]) {
      const res = await app.request(`/v1/sessions?limit=1&cursor=${encodeURIComponent(badCursor)}`, {
        headers: h,
      });
      expect(res.status, `cursor ${JSON.stringify(badCursor)}`).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    }

    // /v1/analytics Cache-Control: no-store & occurredAt bounds [1970, 2099]
    const analyticsOk = await app.request('/v1/analytics/events', {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ eventName: 'hexagon_card_viewed', occurredAt: '2026-12-20T10:00:00Z' }),
    });
    expect(analyticsOk.status).toBe(200);
    expect(analyticsOk.headers.get('cache-control')).toBe('no-store');

    for (const badTs of ['1969-12-31T23:59:59Z', '2100-01-01T00:00:00Z']) {
      const badAnalytics = await app.request('/v1/analytics/events', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({
          events: [
            { eventName: 'hexagon_card_viewed', occurredAt: '2026-12-20T10:00:00Z' },
            { eventName: 'hexagon_card_viewed', occurredAt: badTs },
          ],
        }),
      });
      expect(badAnalytics.status, `analytics ${badTs}`).toBe(400);
      expect(((await badAnalytics.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');

      const badHk = await app.request('/v1/sessions/cur-1/healthkit-exported', {
        method: 'POST',
        headers: h,
        body: JSON.stringify({ exportedAt: badTs }),
      });
      expect(badHk.status, `hk ${badTs}`).toBe(400);
      expect(((await badHk.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
    }
    // Atomic rejection: only the 1 valid event from earlier was stored
    expect(await prisma.analyticsEvent.count({ where: { userId: auth.user.id } })).toBe(1);

    // SQLSTATE 22008 mapped cleanly to 400 through real Hono onError
    expect(PG_INPUT_SQLSTATES.has('22008')).toBe(true);
    expect(PG_UNKNOWN_INPUT_SQLSTATE_RE.test('PostgresError { code: "22008", message: "date/time field value out of range" }')).toBe(true);
    const errApp = new Hono<AppEnvContext>();
    errApp.onError(handleError);
    errApp.get('/boom', () => {
      throw new Prisma.PrismaClientUnknownRequestError(
        'PostgresError { code: "22008", message: "datetime field overflow" }',
        { clientVersion: '6.19.3' },
      );
    });
    const errRes = await errApp.request('/boom');
    expect(errRes.status).toBe(400);
    expect(((await errRes.json()) as { error: { code: string } }).error.code).toBe('VALIDATION_ERROR');
  });
});
