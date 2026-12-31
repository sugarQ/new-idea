import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  CardioDuplicateCheckResponseSchema,
  CardioHrZonesSecSchema,
  CardioSplitSchema,
  SPORT_SUBTYPES,
  SessionDetailSchema,
  SessionSummarySchema,
  SyncMutationsResponseSchema,
  UndoMergeResponseSchema,
  createCursorPageSchema,
} from '@forgestride/shared-types';
import {
  decodePolyline,
  encodePolyline,
  simplifyTrackDouglasPeucker,
} from '@forgestride/science-engine';
import { buildFitActivity } from '../fixtures/fit-builder';
import { buildGpxDocument } from '../fixtures/gpx-builder';
import {
  buildDenseZigZagTrack,
  buildShanghai10kmTempoTrack,
  buildShanghai5kmEasyTrack,
} from '../fixtures/gps-tracks';
import { apiRequest, assertRequestId, assertSchema } from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import { loadScienceEngine, requirePublicFn } from '../helpers/public-exports';
import {
  listFilesRecursive,
  readRepoFileByAbsPath,
  readRepoText,
  repoFileExists,
  repoPath,
  stripCodeComments,
} from '../helpers/repo-paths';
import { EXPECTED_SPORT_SUBTYPES, uniqueClientId } from '../helpers/test-data';

const SessionPageSchema = createCursorPageSchema(SessionSummarySchema);

describe('Tier 1 — Cardio Import, FIT/GPX Parsers, SHA-256, Polyline & Dedup (F-28, F-30..F-35)', () => {
  it('[F-28] HealthKit adapter contract includes 5-minute foreground throttle & incremental anchor persistence (M5)', () => {
    const serviceFiles = listFilesRecursive(repoPath('apps', 'mobile', 'src', 'services'));
    const hkFile = serviceFiles.find((f) => f.toLowerCase().includes('healthkit'));
    expect(hkFile, 'Missing apps/mobile/src/services/*healthkit* (pending M5)').toBeTruthy();
    const src = stripCodeComments(readRepoFileByAbsPath(hkFile!), hkFile!);
    expect(src).toMatch(/queryIncrementalChanges/);
    expect(src).toMatch(/exportStrengthWorkout/);
    expect(src).toMatch(/300_?000|5\s*\*\s*60/);
  });

  it('[F-30] Today screen renders pending-sync cardio notification card when new cardio arrives (M6)', () => {
    expect(repoFileExists('apps', 'mobile', 'app', '(tabs)', 'today.tsx')).toBe(true);
    const todaySrc = stripCodeComments(
      readRepoText('apps', 'mobile', 'app', '(tabs)', 'today.tsx'),
      'today.tsx'
    );
    expect(todaySrc, 'Missing pending-sync cardio notification card in today.tsx (pending M6)').toMatch(
      /已同步.*有氧|pendingCardio|pendingSync/
    );
  });

  it('[F-31] Pure-TS .fit parser decodes synthetic Garmin FIT v2.0 10km tempo run (file_id/session/lap/record)', async () => {
    const engine = await loadScienceEngine();
    const parseFitFile = requirePublicFn<
      (bytes: Uint8Array, profile?: { hrRest: number; hrMax: number }) => Record<string, unknown>
    >(engine, '@forgestride/science-engine', 'parseFitFile');

    const fitBytes = buildFitActivity({
      sport: 'running',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 48 * 60,
      distanceM: 10_000,
      ascentM: 80,
      avgHr: 162,
      maxHr: 174,
      records: buildShanghai10kmTempoTrack(), // symmetric 150->174->150, record mean rounds to 162
      numLaps: 10,
    });

    const parsed = parseFitFile(fitBytes, { hrRest: 58, hrMax: 192 });
    expect(parsed.sportSubtype).toBe('run');
    expect(Number(parsed.durationMin)).toBeCloseTo(48, 1);
    expect(Number(parsed.distanceM)).toBeCloseTo(10_000, 0);
    expect(Number(parsed.elevationGainM)).toBeCloseTo(80, 0);
    expect(Number(parsed.avgHr)).toBe(162);
    expect(Number(parsed.maxHr)).toBe(174);

    // Locked field name: splits (NO splitsJson fallback)
    expect(Array.isArray(parsed.splits)).toBe(true);
    const splits = (parsed.splits as unknown[]).map((s, idx) =>
      assertSchema(CardioSplitSchema, s, `parseFitFile.splits[${idx}]`)
    );
    expect(splits.length).toBeGreaterThanOrEqual(10);
    expect(splits[0]!.km).toBe(1);
    expect(splits[0]!.distanceM).toBeGreaterThan(900);
    expect(splits[0]!.durationSec).toBeGreaterThan(200);
    expect(splits[0]!.paceSecPerKm).toBeGreaterThan(200);

    const zones = assertSchema(
      CardioHrZonesSecSchema,
      parsed.hrZonesSec,
      'parseFitFile.hrZonesSec'
    );
    const totalZoneSec = zones.z1 + zones.z2 + zones.z3 + zones.z4 + zones.z5;
    expect(totalZoneSec).toBeGreaterThan(0);

    expect(typeof parsed.routePolyline).toBe('string');
    const decoded = decodePolyline(parsed.routePolyline as string);
    expect(decoded.length).toBeGreaterThanOrEqual(2);
  });

  it('[F-32] Pure-TS .gpx parser decodes synthetic GPX 1.1 TrackPointExtension v1 with elevation, splits, HR zones & polyline', async () => {
    const engine = await loadScienceEngine();
    const parseGpxFile = requirePublicFn<
      (
        xml: string,
        profile?: { hrRest: number; hrMax: number; elevationDeadbandM?: number }
      ) => Record<string, unknown>
    >(engine, '@forgestride/science-engine', 'parseGpxFile');

    const gpxXml = buildGpxDocument({
      name: '5km Easy Run',
      type: 'running',
      startTimeIso: '2026-11-06T06:00:00Z',
      records: buildShanghai5kmEasyTrack(), // true mean = 142.96 bpm
      extensionVersion: 'v1',
    });

    const parsed = parseGpxFile(gpxXml, { hrRest: 62, hrMax: 194 });
    expect(parsed.sportSubtype).toBe('run');
    expect(Number(parsed.durationMin)).toBeCloseTo(35, 1);
    expect(Number(parsed.distanceM)).toBeGreaterThan(4800);
    expect(Number(parsed.distanceM)).toBeLessThan(5200);
    // DEFAULT_ELEVATION_DEADBAND_M = 3.0 hysteresis triggers 6x at 13.1/16.3/19.4/22.6/25.7/28.9m; trailing 1.1m is suppressed.
    expect(Number(parsed.elevationGainM)).toBeCloseTo(18.9, 1);
    const parsedRawElev = parseGpxFile(gpxXml, {
      hrRest: 62,
      hrMax: 194,
      elevationDeadbandM: 0,
    });
    expect(Number(parsedRawElev.elevationGainM)).toBeCloseTo(20, 1);
    // Tightened around true mean 142.96 bpm (rejects buggy minHr=136 or maxHr=146 parsers)
    expect(Number(parsed.avgHr)).toBeGreaterThanOrEqual(141);
    expect(Number(parsed.avgHr)).toBeLessThanOrEqual(145);

    expect(Array.isArray(parsed.splits)).toBe(true);
    const splits = (parsed.splits as unknown[]).map((s, idx) =>
      assertSchema(CardioSplitSchema, s, `parseGpxFile.splits[${idx}]`)
    );
    expect(splits.length).toBeGreaterThanOrEqual(5);

    const zones = assertSchema(
      CardioHrZonesSecSchema,
      parsed.hrZonesSec,
      'parseGpxFile.hrZonesSec'
    );
    expect(zones.z1 + zones.z2 + zones.z3 + zones.z4 + zones.z5).toBeGreaterThan(0);

    expect(typeof parsed.routePolyline).toBe('string');
    expect(decodePolyline(parsed.routePolyline as string).length).toBeGreaterThanOrEqual(2);
  });

  it('[F-33] Pure-TS sha256Hex matches Node crypto digest for FIT binary and Douglas-Peucker polyline stays <4KB', async () => {
    const dense = buildDenseZigZagTrack(3600);
    const simplified = simplifyTrackDouglasPeucker(dense, 8, 300);
    expect(simplified.length).toBeLessThanOrEqual(300);
    expect(simplified[0]).toEqual(dense[0]);
    expect(simplified[simplified.length - 1]).toEqual(dense[dense.length - 1]);

    const encoded = encodePolyline(simplified);
    const byteLen = new TextEncoder().encode(encoded).byteLength;
    expect(byteLen).toBeLessThan(4096);

    const decoded = decodePolyline(encoded);
    expect(decoded.length).toBe(simplified.length);
    const midIdx = Math.floor(simplified.length / 2);
    const lastIdx = simplified.length - 1;
    expect(decoded[0]!.lat).toBeCloseTo(simplified[0]!.lat, 5);
    expect(decoded[0]!.lon).toBeCloseTo(simplified[0]!.lon, 5);
    expect(decoded[midIdx]!.lat).toBeCloseTo(simplified[midIdx]!.lat, 5);
    expect(decoded[midIdx]!.lon).toBeCloseTo(simplified[midIdx]!.lon, 5);
    expect(decoded[lastIdx]!.lat).toBeCloseTo(simplified[lastIdx]!.lat, 5);
    expect(decoded[lastIdx]!.lon).toBeCloseTo(simplified[lastIdx]!.lon, 5);
    for (let i = 0; i < simplified.length; i++) {
      expect(Math.abs(decoded[i]!.lat - simplified[i]!.lat)).toBeLessThanOrEqual(1e-5);
      expect(Math.abs(decoded[i]!.lon - simplified[i]!.lon)).toBeLessThanOrEqual(1e-5);
    }

    const engine = await loadScienceEngine();
    const sha256Hex = requirePublicFn<(bytes: Uint8Array) => string>(
      engine,
      '@forgestride/science-engine',
      'sha256Hex'
    );
    const fitBytes = buildFitActivity({
      sport: 'running',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 1200,
      distanceM: 3000,
      records: buildShanghai5kmEasyTrack(15),
    });
    const expectedDigest = createHash('sha256').update(fitBytes).digest('hex');
    expect(sha256Hex(fitBytes)).toBe(expectedDigest);
  });

  it('[F-34] SPORT_SUBTYPES includes all 10 subtypes (including swim & elliptical) for manual backfill', () => {
    expect(SPORT_SUBTYPES).toHaveLength(10);
    for (const subtype of EXPECTED_SPORT_SUBTYPES) {
      expect(SPORT_SUBTYPES).toContain(subtype);
    }
  });

  it('[F-34] Manual cardio backfill syncs swim, elliptical, and other subtypes and reads them back', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(34001));
    const subtypes = ['swim', 'elliptical', 'other'] as const;
    const clientIds = subtypes.map((st) => uniqueClientId(`man-${st}`));
    const mutations = subtypes.map((st, idx) => ({
      kind: 'upsert_cardio_session',
      mutationId: uniqueClientId(`m-man-${st}`),
      clientUpdatedAt: new Date().toISOString(),
      payload: {
        clientId: clientIds[idx]!,
        title: `手动补录 ${st}`,
        sportSubtype: st,
        source: 'manual',
        startedAt: `2026-11-0${idx + 1}T08:00:00Z`,
        endedAt: `2026-11-0${idx + 1}T08:45:00Z`,
        durationMin: 45,
        rpe: 7,
      },
    }));

    const res = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: { mutations },
    });
    expect(res.status).toBe(200);
    assertRequestId(res, 'POST /v1/sync/mutations ([F-34])');
    const syncParsed = assertSchema(
      SyncMutationsResponseSchema,
      res.data,
      'POST /v1/sync/mutations ([F-34])'
    );
    expect(syncParsed.results).toHaveLength(3);
    expect(syncParsed.results.every((r) => r.status === 'accepted')).toBe(true);

    const listRes = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio', limit: 20 },
    });
    expect(listRes.status).toBe(200);
    const page = assertSchema(SessionPageSchema, listRes.data, 'GET /v1/sessions?type=cardio ([F-34])');
    const returnedSubtypes = new Set(page.items.map((s) => s.sportSubtype));
    for (const st of subtypes) {
      expect(returnedSubtypes.has(st), `Missing persisted cardio subtype "${st}"`).toBe(true);
    }

    expect(repoFileExists('apps', 'mobile', 'app', 'cardio', 'manual.tsx')).toBe(true);
    const manualSrc = stripCodeComments(
      readRepoText('apps', 'mobile', 'app', 'cardio', 'manual.tsx'),
      'manual.tsx'
    );
    for (const st of subtypes) {
      expect(manualSrc, `manual.tsx missing subtype "${st}"`).toContain(st);
    }
  });

  it('[F-35] Cross-source cardio dedup check-duplicate, auto-merge winner precedence, and undo-merge', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(35001));
    const startIso = '2026-11-05T05:00:00Z';
    const endIso = '2026-11-05T05:48:00Z';

    // Import HealthKit first
    const hkRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('m-hk-run'),
            clientUpdatedAt: '2026-11-05T06:00:00Z',
            payload: {
              clientId: uniqueClientId('hk-run'),
              title: 'Apple Watch 10km',
              sportSubtype: 'run',
              source: 'healthkit',
              externalId: `hk-${uniqueClientId('ext')}`,
              startedAt: startIso,
              endedAt: endIso,
              durationMin: 48,
              distanceM: 10_000,
              avgHr: 162,
            },
          },
        ],
      },
    });
    expect(hkRes.status).toBe(200);
    const hkParsed = assertSchema(
      SyncMutationsResponseSchema,
      hkRes.data,
      'POST /v1/sync/mutations (healthkit)'
    );
    expect(hkParsed.results[0]?.status).toBe('accepted');
    const hkServerId = hkParsed.results[0]!.serverId!;

    // Check duplicate API matching M1 CardioDuplicateCheckRequestSchema / ResponseSchema
    const dupCheck = await apiRequest('POST', '/v1/cardio/check-duplicate', {
      token: session.accessToken,
      body: {
        sportSubtype: 'run',
        source: 'fit_file',
        startedAt: '2026-11-05T05:02:00Z',
        durationSec: 2910, // 48.5 min
        hasHr: true,
        hasPolyline: true,
        hrSampleCount: 20,
      },
    });
    expect(dupCheck.status).toBe(200);
    assertRequestId(dupCheck, 'POST /v1/cardio/check-duplicate');
    const dupBody = assertSchema(
      CardioDuplicateCheckResponseSchema,
      dupCheck.data,
      'POST /v1/cardio/check-duplicate'
    );
    expect(dupBody.hasDuplicate).toBe(true);
    expect(dupBody.exactMatch).toBeNull();
    expect(dupBody.fuzzyMatches).toHaveLength(1);
    expect(dupBody.fuzzyMatches[0]!.sessionId).toBe(hkServerId);
    expect(dupBody.fuzzyMatches[0]!.matchType).toBe('fuzzy');
    expect(dupBody.recommendation).toBe('merge_prefer_candidate');

    // Import higher-priority FIT file with polyline -> auto-merges loser
    const fitRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('m-fit-run'),
            clientUpdatedAt: '2026-11-05T06:05:00Z',
            payload: {
              clientId: uniqueClientId('fit-run'),
              title: 'Garmin 10km FIT',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId: `fit-${uniqueClientId('ext')}`,
              startedAt: '2026-11-05T05:02:00Z',
              endedAt: '2026-11-05T05:50:30Z',
              durationMin: 48.5,
              distanceM: 10_050,
              avgHr: 162,
              routePolyline: encodePolyline(
                simplifyTrackDouglasPeucker(buildShanghai10kmTempoTrack(20))
              ),
            },
          },
        ],
      },
    });
    expect(fitRes.status).toBe(200);
    const fitParsed = assertSchema(
      SyncMutationsResponseSchema,
      fitRes.data,
      'POST /v1/sync/mutations (fit_file)'
    );
    const fitServerId = fitParsed.results[0]!.serverId!;

    const listMerged = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(listMerged.status).toBe(200);
    const mergedPage = assertSchema(
      SessionPageSchema,
      listMerged.data,
      'GET /v1/sessions?type=cardio (merged)'
    );
    expect(mergedPage.items).toHaveLength(1);
    expect(mergedPage.items[0]!.source).toBe('fit_file');
    expect(mergedPage.items[0]!.id).toBe(fitServerId);

    // Loser session records mergedIntoSessionId pointing to winner
    const loserDetailRes = await apiRequest('GET', `/v1/sessions/${hkServerId}`, {
      token: session.accessToken,
    });
    expect(loserDetailRes.status).toBe(200);
    const loserDetail = assertSchema(
      SessionDetailSchema,
      loserDetailRes.data,
      'GET /v1/sessions/:loserId'
    );
    expect(loserDetail.mergedIntoSessionId).toBe(fitServerId);

    // Undo merge restores both sessions
    const undoRes = await apiRequest('POST', `/v1/sessions/${fitServerId}/undo-merge`, {
      token: session.accessToken,
    });
    expect(undoRes.status).toBe(200);
    assertRequestId(undoRes, 'POST /v1/sessions/:id/undo-merge');
    const undoBody = assertSchema(
      UndoMergeResponseSchema,
      undoRes.data,
      'POST /v1/sessions/:id/undo-merge'
    );
    expect(undoBody.restoredWinnerSessionId).toBe(fitServerId);
    expect(undoBody.restoredLoserSessionId).toBe(hkServerId);

    const listRestored = await apiRequest('GET', '/v1/sessions', {
      token: session.accessToken,
      query: { type: 'cardio' },
    });
    expect(listRestored.status).toBe(200);
    const restoredPage = assertSchema(
      SessionPageSchema,
      listRestored.data,
      'GET /v1/sessions?type=cardio (restored)'
    );
    expect(restoredPage.items).toHaveLength(2);
    expect(restoredPage.items.every((s) => s.mergedIntoSessionId === null)).toBe(true);
  });
});
