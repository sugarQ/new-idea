import { describe, expect, it } from 'vitest';
import {
  BodyLogRecordSchema,
  LoadSeriesResponseSchema,
  SyncMutationsResponseSchema,
  type BodyLogRecord,
} from '@forgestride/shared-types';
import {
  computeEfficiencyFactor,
  computeHexagonRadar,
  computeStrengthSessionLoad,
  computeVDOT,
  resolveTier,
} from '@forgestride/science-engine';
import {
  apiRequest,
  assertRequestId,
  assertSchema,
  expectErrorEnvelope,
  isJsonMediaType,
} from '../helpers/api-client';
import {
  buildRevokedRouteChecks,
  deleteCurrentUser,
  loginWithSmsMock,
  makeUniqueCnPhone,
  refreshSession,
} from '../helpers/auth';
import {
  listFilesRecursive,
  readRepoFileByAbsPath,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import { uniqueClientId } from '../helpers/test-data';

function parseBodyLogListResponse(data: unknown, context: string): BodyLogRecord[] {
  const rawItems = Array.isArray(data)
    ? data
    : data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)
      ? (data as { items: unknown[] }).items
      : null;
  if (rawItems === null) {
    throw new Error(`${context}: expected BodyLogRecord[] or { items: BodyLogRecord[] }`);
  }
  return rawItems.map((item, idx) =>
    assertSchema(BodyLogRecordSchema, item, `${context}[${idx}]`)
  );
}

describe('Tier 4 — Real-World Athlete Scenarios (6–8: 90d Progression, Cut Cycle, GDPR Portability & Deletion)', () => {
  it('Scenario 6: 90-day progression promotes Hexagon tier (Gold -> Platinum) and Poster Studio transparent PNG sticker spec exists', () => {
    const day1 = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 90,
      upperPullE1rmKg: 97.5,
      lowerStrengthE1rmKg: 120,
      coreFunctionalTotalKg: 65,
      bestVdot: computeVDOT(10_000, 48)!,
      longestRunKm: 14,
      weeklyAvgCardioAu: 185,
      bestEfficiencyFactor: computeEfficiencyFactor(10_000, 48, 162)!,
    });
    expect(day1.tier?.id).toBe('gold');

    const day90 = computeHexagonRadar({
      sex: 'male',
      bodyweightKg: 75,
      upperPushE1rmKg: 105,
      upperPullE1rmKg: 112.5,
      lowerStrengthE1rmKg: 142.5,
      coreFunctionalTotalKg: 75,
      bestVdot: computeVDOT(10_000, 43)!,
      longestRunKm: 21.1,
      weeklyAvgCardioAu: 240,
      bestEfficiencyFactor: computeEfficiencyFactor(10_000, 45, 158)!,
    });
    expect(day90.totalScore!).toBeGreaterThan(day1.totalScore!);
    expect(['platinum', 'diamond', 'apex']).toContain(resolveTier(day90.totalScore!).id);

    // Verify transparent PNG sticker renderer implementation landed (M6)
    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const posterFile = serviceFiles.find((f) => f.toLowerCase().includes('poster'));
    expect(posterFile, 'Missing PosterRendererAdapter service for transparent PNG sticker (pending M6)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(posterFile!), posterFile!);
    expect(src).toContain('transparent_overlay');
    expect(src).toContain('hasAlpha');
  });

  it('Scenario 7: Body/nutrition cut cycle logs 7 days, computes 7d MA & lean mass, and correlates with weekly hybrid load AU', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(97001));
    // 7 consecutive days ending 1 day ago so range=7d ALWAYS contains day 7 workout row
    const dates: string[] = [];
    for (let i = 0; i < 7; i++) {
      const dateStr = new Date(Date.now() - (7 - i) * 86_400_000).toISOString().slice(0, 10);
      dates.push(dateStr);
      const res = await apiRequest('PUT', `/v1/body-logs/${dateStr}`, {
        token: session.accessToken,
        body: {
          weightKg: Number((76 - i * 0.2).toFixed(1)),
          bodyFatPct: Number((16 - i * 0.1).toFixed(1)),
          proteinGrams: 145,
          proteinStatus: 'target',
          source: 'manual',
        },
      });
      expect(res.status).toBe(200);
      assertSchema(BodyLogRecordSchema, res.data, `PUT /v1/body-logs/${dateStr}`);
    }

    const day7 = dates[6]!;
    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('sc7-str'),
            clientUpdatedAt: `${day7}T10:00:00Z`,
            payload: {
              clientId: uniqueClientId('sc7-str-s'),
              title: '减脂期保持力量',
              startedAt: `${day7}T09:00:00Z`,
              endedAt: `${day7}T09:50:00Z`,
              durationMin: 50,
              sets: [{ clientId: uniqueClientId('sc7-set'), exerciseId: 'barbell_bench_press', setIndex: 1, setType: 'working', weightInputKg: 85, reps: 5, isCompleted: true }],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Scenario 7 sync');

    const bodyLogsRes = await apiRequest('GET', '/v1/body-logs', {
      token: session.accessToken,
      query: { range: '30d' },
    });
    expect(bodyLogsRes.status).toBe(200);
    const items = parseBodyLogListResponse(bodyLogsRes.data, 'Scenario 7 GET /v1/body-logs');
    expect(items.length).toBeGreaterThanOrEqual(7);
    for (let i = 0; i < 7; i++) {
      const row = items.find((r) => r.localDate === dates[i]);
      expect(row, `Missing body log for ${dates[i]}`).toBeDefined();
      expect(row!.weightKg).toBeCloseTo(76 - i * 0.2, 1);
    }
    const day7Log = items.find((r) => r.localDate === day7)!;
    // Day 7: weight=74.8, bodyFatPct=15.4% => leanMass=63.2808; 7d mean of [76.0..74.8]=75.4
    expect(day7Log.leanMassKg).toBeCloseTo(74.8 * (1 - 15.4 / 100), 2);
    expect(day7Log.weight7dMaKg).toBeCloseTo(75.4, 2);

    const loadRes = await apiRequest('GET', '/v1/insights/load-series', {
      token: session.accessToken,
      query: { range: '7d' },
    });
    expect(loadRes.status).toBe(200);
    assertRequestId(loadRes, 'Scenario 7 load-series');
    const loadBody = assertSchema(LoadSeriesResponseSchema, loadRes.data, 'Scenario 7 load-series');
    const day7Load = loadBody.series.find((r) => r.localDate === day7);
    expect(day7Load, `Missing load-series row for ${day7}`).toBeDefined();
    const expectedStrengthLoad = computeStrengthSessionLoad(50, [
      {
        exerciseId: 'barbell_bench_press',
        setIndex: 1,
        setType: 'working',
        weightInputKg: 85,
        reps: 5,
        isCompleted: true,
      },
    ]).value;
    expect(day7Load!.strengthLoadAu).toBeCloseTo(expectedStrengthLoad, 2);
    expect(day7Load!.totalLoadAu).toBeCloseTo(expectedStrengthLoad, 2);
  });

  it('Scenario 8: Full GDPR / App Store portability export (JSON + CSV) followed by permanent account deletion', async () => {
    const { phone, session } = await loginWithSmsMock(makeUniqueCnPhone(98001));
    const putBodyRes = await apiRequest('PUT', '/v1/body-logs/2026-11-05', {
      token: session.accessToken,
      body: { weightKg: 74.5, proteinGrams: 140, source: 'manual' },
    });
    expect(putBodyRes.status).toBe(200);

    const syncRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_strength_session',
            mutationId: uniqueClientId('sc8-m'),
            clientUpdatedAt: '2026-11-05T10:00:00Z',
            payload: {
              clientId: uniqueClientId('sc8-s'),
              title: '导出测试训练',
              startedAt: '2026-11-05T09:00:00Z',
              endedAt: '2026-11-05T09:45:00Z',
              durationMin: 45,
              sets: [{ clientId: uniqueClientId('sc8-set'), exerciseId: 'barbell_back_squat', setIndex: 1, setType: 'working', weightInputKg: 100, reps: 5, isCompleted: true }],
            },
          },
        ],
      },
    });
    expect(syncRes.status).toBe(200);
    assertSchema(SyncMutationsResponseSchema, syncRes.data, 'Scenario 8 sync');

    const jsonArchive = await apiRequest('GET', '/v1/export/archive', {
      token: session.accessToken,
      query: { format: 'json' },
    });
    expect(jsonArchive.status).toBe(200);
    assertRequestId(jsonArchive, 'Scenario 8 JSON export');
    expect(isJsonMediaType(jsonArchive.headers.get('content-type') ?? '')).toBe(true);
    expect(jsonArchive.data).not.toBeNull();
    expect(typeof jsonArchive.data).toBe('object');
    expect(Array.isArray(jsonArchive.data)).toBe(false);
    const archiveObj = jsonArchive.data as Record<string, unknown>;
    const archiveUser = archiveObj.user;
    expect(
      archiveUser !== null &&
        typeof archiveUser === 'object' &&
        !Array.isArray(archiveUser) &&
        typeof (archiveUser as Record<string, unknown>).id === 'string' &&
        ((archiveUser as Record<string, unknown>).id as string).trim().length > 0,
      'JSON export user must be an object with non-empty string id'
    ).toBe(true);
    expect(Array.isArray(archiveObj.sessions)).toBe(true);
    const archiveSessions = archiveObj.sessions as unknown[];
    expect(archiveSessions.length).toBeGreaterThanOrEqual(1);
    expect(
      archiveSessions.every(
        (row) => row !== null && typeof row === 'object' && !Array.isArray(row)
      ),
      'JSON export sessions must contain plain object rows'
    ).toBe(true);
    expect(
      archiveSessions.some((row) => {
        const s = row as Record<string, unknown>;
        return (
          typeof s.id === 'string' &&
          s.id.trim().length > 0 &&
          typeof s.title === 'string' &&
          s.title.includes('导出测试训练') &&
          typeof (s.sessionType ?? s.session_type) === 'string'
        );
      }),
      'JSON export sessions missing expected object row for "导出测试训练"'
    ).toBe(true);
    const archiveBodyLogs = archiveObj.bodyNutritionLogs;
    expect(Array.isArray(archiveBodyLogs), 'JSON export missing bodyNutritionLogs array').toBe(
      true
    );
    const archiveBodyRows = archiveBodyLogs as unknown[];
    expect(archiveBodyRows.length).toBeGreaterThanOrEqual(1);
    expect(
      archiveBodyRows.every(
        (row) => row !== null && typeof row === 'object' && !Array.isArray(row)
      ),
      'JSON export bodyNutritionLogs must contain plain object rows'
    ).toBe(true);
    expect(
      archiveBodyRows.some((row) => {
        const b = row as Record<string, unknown>;
        return (
          (b.localDate ?? b.local_date) === '2026-11-05' &&
          Number(b.weightKg ?? b.weight_kg) === 74.5
        );
      }),
      'JSON export bodyNutritionLogs missing expected object row for 2026-11-05 (weightKg=74.5)'
    ).toBe(true);
    expect(jsonArchive.rawText).toContain('导出测试训练');
    expect(jsonArchive.rawText).toContain('74.5');
    expect(jsonArchive.rawText).not.toContain(phone);
    expect(jsonArchive.rawText).not.toContain('phoneHash');
    expect(jsonArchive.rawText).not.toContain('phoneEncrypted');

    const csvArchive = await apiRequest('GET', '/v1/export/archive', {
      token: session.accessToken,
      query: { format: 'csv' },
    });
    expect(csvArchive.status).toBe(200);
    assertRequestId(csvArchive, 'Scenario 8 CSV export');
    expect(csvArchive.headers.get('content-type') ?? '').toContain('text/csv');
    expect(csvArchive.headers.get('content-disposition') ?? '').toContain('attachment');
    const csvLines = csvArchive.rawText.trim().split(/\r?\n/).filter((l) => l.length > 0);
    expect(csvLines.length).toBeGreaterThanOrEqual(2);
    const csvHeader = csvLines[0]!.toLowerCase();
    expect(csvHeader.split(',').length).toBeGreaterThanOrEqual(3);
    expect(csvHeader).toMatch(/title|session|type|date|started/);
    expect(csvArchive.rawText).toContain('导出测试训练');
    expect(csvArchive.rawText).toContain('74.5');
    expect(csvArchive.rawText).not.toContain(phone);

    const delRes = await deleteCurrentUser(session.accessToken);
    expect([200, 204]).toContain(delRes.status);

    for (const [method, path, body] of buildRevokedRouteChecks(uniqueClientId('sc8-revoked'))) {
      const res = await apiRequest(method, path, { token: session.accessToken, body });
      expectErrorEnvelope(res, 401, `Scenario 8 ${method} ${path} after deletion`);
    }
    expectErrorEnvelope(
      await refreshSession(session.refreshToken),
      401,
      'Scenario 8 POST /v1/auth/refresh after deletion'
    );
  });
});
