import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import seedData from '@forgestride/shared-types/exercises.seed.json' with { type: 'json' };
import {
  ExerciseDefinitionSchema,
  ExerciseSeedListSchema,
  SyncMutationsResponseSchema,
  type ExerciseDefinition,
} from '@forgestride/shared-types';
import {
  decodePolyline,
  encodePolyline,
  simplifyTrackDouglasPeucker,
} from '@forgestride/science-engine';
import {
  buildCorruptFitBadDataSize,
  buildCorruptFitBadHeaderCrc,
  buildCorruptFitBadMagic,
  buildCorruptFitBadTrailingCrc,
  buildCorruptFitTruncatedHeader,
  buildFitActivity,
  computeFitCrc16,
  degToSemicircles,
  semicirclesToDeg,
} from '../fixtures/fit-builder';
import {
  buildEmptyGpx,
  buildGpxDocument,
  buildInvalidCoordGpx,
  buildMalformedGpx,
} from '../fixtures/gpx-builder';
import {
  SHANGHAI_CENTER,
  buildCollinearTrack,
  buildDenseZigZagTrack,
  buildLShapeTrack,
  buildShanghai10kmTempoTrack,
  buildShanghai5kmEasyTrack,
} from '../fixtures/gps-tracks';
import { apiRequest, assertSchema } from '../helpers/api-client';
import { loginWithSmsMock, makeUniqueCnPhone } from '../helpers/auth';
import { loadScienceEngine, requirePublicFn } from '../helpers/public-exports';
import { uniqueClientId } from '../helpers/test-data';

const baseExercise = (seedData as ExerciseDefinition[])[0]!;

function expectDomainParseError(fn: () => unknown, label: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, `${label} must throw an Error`).toBeInstanceOf(Error);
  expect(caught, `${label} threw TypeError instead of a domain/parse Error`).not.toBeInstanceOf(
    TypeError
  );
  expect(
    caught,
    `${label} threw ReferenceError instead of a domain/parse Error`
  ).not.toBeInstanceOf(ReferenceError);
  expect((caught as Error).message.trim().length, `${label} error message must be non-empty`).toBeGreaterThan(
    0
  );
}

describe('Tier 2 — Seed Schema, Binary FIT/GPX Fixture Invariants, Parsers, SHA-256, Polyline & Dedup Boundaries', () => {
  it.each([
    { label: 'duplicate primary/secondary overlap', patch: { secondaryMuscles: [{ muscleId: 'chest', weight: 0.4 }] } },
    { label: 'duplicate primary muscles', patch: { primaryMuscles: [{ muscleId: 'chest', weight: 1.0 }, { muscleId: 'chest', weight: 1.0 }] } },
    { label: 'primary weight != 1.0', patch: { primaryMuscles: [{ muscleId: 'chest', weight: 0.8 }] } },
    { label: 'secondary weight > 0.5', patch: { secondaryMuscles: [{ muscleId: 'triceps', weight: 0.6 }] } },
    { label: 'secondary weight < 0.3', patch: { secondaryMuscles: [{ muscleId: 'triceps', weight: 0.2 }] } },
    { label: 'bodyweight mode with bwFactor=0', patch: { weightMode: 'bodyweight', bodyweightFactor: 0 } },
    { label: 'assisted mode with bwFactor=0', patch: { weightMode: 'assisted', bodyweightFactor: 0 } },
    { label: 'invalid uppercase id regex', patch: { id: 'Bad-Exercise-ID!' } },
    { label: 'defaultRestSec below 15', patch: { defaultRestSec: 10 } },
  ])('[F-11] ExerciseDefinitionSchema rejects $label', ({ patch }) => {
    const candidate = { ...baseExercise, id: 'test_invalid_ex', ...patch };
    expect(ExerciseDefinitionSchema.safeParse(candidate).success).toBe(false);
  });

  it('[F-11] ExerciseSeedListSchema rejects duplicate exercise IDs', () => {
    const dup = [baseExercise, { ...baseExercise }];
    expect(ExerciseSeedListSchema.safeParse(dup).success).toBe(false);
  });

  it('[F-31] Synthetic FIT fixture satisfies CRC-16/ARC test vectors, residual-zero property, isolated bad-magic CRC, and semicircle round-trip', () => {
    const ascii123456789 = new TextEncoder().encode('123456789');
    expect(computeFitCrc16(ascii123456789)).toBe(0xbb3d);

    const sampleHeaderPrefix = Uint8Array.from([
      14, 0x20, 0x84, 0x08, 0, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54,
    ]);
    expect(computeFitCrc16(sampleHeaderPrefix)).toBe(0x78bd);

    const fitBytes = buildFitActivity({
      sport: 'running',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 48 * 60,
      distanceM: 10_000,
      records: buildShanghai10kmTempoTrack(25),
    });
    expect(fitBytes[0]).toBe(14);
    expect(new TextDecoder().decode(fitBytes.slice(8, 12))).toBe('.FIT');
    // Whole-file CRC-16/ARC residual MUST equal 0x0000 when header & trailing CRCs are valid
    expect(computeFitCrc16(fitBytes.slice(0, 14))).toBe(0);
    expect(computeFitCrc16(fitBytes)).toBe(0);

    // badMagic fixture MUST isolate magic as the sole defect (header & whole-file CRCs valid)
    const badMagic = buildCorruptFitBadMagic(fitBytes);
    expect(new TextDecoder().decode(badMagic.slice(8, 12))).toBe('XBAD');
    expect(computeFitCrc16(badMagic.slice(0, 14))).toBe(0);
    expect(computeFitCrc16(badMagic)).toBe(0);

    const latSc = degToSemicircles(SHANGHAI_CENTER.lat);
    const lonSc = degToSemicircles(SHANGHAI_CENTER.lon);
    expect(semicirclesToDeg(latSc)).toBeCloseTo(SHANGHAI_CENTER.lat, 6);
    expect(semicirclesToDeg(lonSc)).toBeCloseTo(SHANGHAI_CENTER.lon, 6);
  });

  it('[F-31] parseFitFile handles swim/cycle/row sports, missing HR/GPS, and rejects corrupt binary fixtures with domain errors', async () => {
    const engine = await loadScienceEngine();
    const parseFitFile = requirePublicFn<
      (bytes: Uint8Array) => Record<string, unknown>
    >(engine, '@forgestride/science-engine', 'parseFitFile');

    const validFit = buildFitActivity({
      sport: 'running',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 1800,
      distanceM: 5000,
      records: buildShanghai5kmEasyTrack(20),
    });

    const noHrNoGps = buildFitActivity({
      sport: 'cycling',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 1800,
      distanceM: 12000,
      records: buildShanghai5kmEasyTrack(10),
      includeHr: false,
      includeGps: false,
    });
    const parsedCycle = parseFitFile(noHrNoGps);
    expect(parsedCycle.sportSubtype).toBe('cycle');
    expect(parsedCycle.avgHr ?? null).toBeNull();

    const swimFit = buildFitActivity({
      sport: 'swimming',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 1800,
      distanceM: 1500,
      records: buildShanghai5kmEasyTrack(10),
      includeGps: false,
    });
    expect(parseFitFile(swimFit).sportSubtype).toBe('swim');

    const rowFit = buildFitActivity({
      sport: 'rowing',
      startTimeIso: '2026-11-05T05:00:00Z',
      durationSec: 1200,
      distanceM: 5000,
      records: buildShanghai5kmEasyTrack(10),
      includeGps: false,
    });
    expect(parseFitFile(rowFit).sportSubtype).toBe('row');

    const corruptCases: Array<[string, Uint8Array]> = [
      ['bad magic', buildCorruptFitBadMagic(validFit)],
      ['truncated header', buildCorruptFitTruncatedHeader()],
      ['bad header CRC', buildCorruptFitBadHeaderCrc(validFit)],
      ['bad trailing CRC', buildCorruptFitBadTrailingCrc(validFit)],
      ['invalid dataSize', buildCorruptFitBadDataSize(validFit)],
    ];
    for (const [name, buf] of corruptCases) {
      expectDomainParseError(() => parseFitFile(buf), `parseFitFile(${name})`);
    }
  });

  it('[F-32] parseGpxFile supports TrackPointExtension v2 & no-HR minimal GPX, and rejects empty/malformed/invalid XML with domain errors', async () => {
    const engine = await loadScienceEngine();
    const parseGpxFile = requirePublicFn<(xml: string) => Record<string, unknown>>(
      engine,
      '@forgestride/science-engine',
      'parseGpxFile'
    );

    const v2Gpx = buildGpxDocument({
      name: 'V2 Tempo',
      type: 'running',
      startTimeIso: '2026-11-05T05:00:00Z',
      records: buildShanghai5kmEasyTrack(20),
      extensionVersion: 'v2',
    });
    const parsedV2 = parseGpxFile(v2Gpx);
    expect(Number(parsedV2.avgHr)).toBeGreaterThanOrEqual(141);
    expect(Number(parsedV2.avgHr)).toBeLessThanOrEqual(145);

    const minimalNoHr = buildGpxDocument({
      name: 'Minimal Run',
      startTimeIso: '2026-11-05T05:00:00Z',
      records: buildShanghai5kmEasyTrack(10),
      extensionVersion: 'none',
      includeElevation: false,
    });
    const parsedMin = parseGpxFile(minimalNoHr);
    expect(parsedMin.avgHr ?? null).toBeNull();

    expectDomainParseError(() => parseGpxFile(buildEmptyGpx()), 'parseGpxFile(empty)');
    expectDomainParseError(() => parseGpxFile(buildMalformedGpx()), 'parseGpxFile(malformed)');
    expectDomainParseError(() => parseGpxFile(buildInvalidCoordGpx()), 'parseGpxFile(invalidCoords)');
  });

  it('[F-33] sha256Hex matches exact NIST FIPS 180-4 vectors and Node crypto', async () => {
    const engine = await loadScienceEngine();
    const sha256Hex = requirePublicFn<(bytes: Uint8Array) => string>(
      engine,
      '@forgestride/science-engine',
      'sha256Hex'
    );
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    const abc = new TextEncoder().encode('abc');
    expect(sha256Hex(abc)).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );

    const payload = buildShanghai10kmTempoTrack(5);
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    expect(sha256Hex(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('[F-33] Douglas-Peucker simplifies collinear <8m to 2 pts, keeps L-shape corner >8m, handles 0/1/2-pt identical-coord tracks & <4KB cap', () => {
    expect(simplifyTrackDouglasPeucker([], 8, 300)).toEqual([]);
    const single = [{ lat: 31.2304, lon: 121.4737 }];
    expect(simplifyTrackDouglasPeucker(single, 8, 300)).toEqual(single);

    const twoIdentical = [
      { lat: 31.2304, lon: 121.4737 },
      { lat: 31.2304, lon: 121.4737 },
    ];
    expect(simplifyTrackDouglasPeucker(twoIdentical, 8, 300)).toEqual(twoIdentical);

    const threeIdentical = [
      { lat: 31.2304, lon: 121.4737 },
      { lat: 31.2304, lon: 121.4737 },
      { lat: 31.2304, lon: 121.4737 },
    ];
    const zeroLenSimplified = simplifyTrackDouglasPeucker(threeIdentical, 8, 300);
    expect(zeroLenSimplified).toHaveLength(2);
    expect(Number.isFinite(zeroLenSimplified[0]!.lat)).toBe(true);

    const collinear = buildCollinearTrack();
    expect(simplifyTrackDouglasPeucker(collinear, 8, 300)).toHaveLength(2);

    const lShape = buildLShapeTrack();
    expect(simplifyTrackDouglasPeucker(lShape, 8, 300)).toHaveLength(3);

    const dense = buildDenseZigZagTrack(3600);
    const simplified = simplifyTrackDouglasPeucker(dense, 8, 300);
    expect(simplified.length).toBeLessThanOrEqual(300);
    const encoded = encodePolyline(simplified);
    expect(new TextEncoder().encode(encoded).byteLength).toBeLessThan(4096);
    const decoded = decodePolyline(encoded);
    expect(decoded).toHaveLength(simplified.length);
  });

  it('[F-35] Fuzzy dedup comparator enforces 300s vs 301s, 5.0% vs 5.01%/5.1% duration, zero-duration guard, and full winner tie-break matrix', async () => {
    const engine = await loadScienceEngine();
    const isFuzzyDuplicate = requirePublicFn<
      (a: Record<string, unknown>, b: Record<string, unknown>) => boolean
    >(engine, '@forgestride/science-engine', 'isFuzzyCardioDuplicate');
    const selectWinner = requirePublicFn<
      (
        a: Record<string, unknown>,
        b: Record<string, unknown>
      ) => { winner: Record<string, unknown>; loser: Record<string, unknown> }
    >(engine, '@forgestride/science-engine', 'selectCardioDedupWinner');

    const base = {
      id: 'a',
      sportSubtype: 'run',
      source: 'healthkit',
      startedAt: '2026-11-05T05:00:00Z',
      durationSec: 1000,
      avgHr: 155,
    };
    expect(isFuzzyDuplicate(base, { ...base, id: 'b', source: 'fit_file', startedAt: '2026-11-05T05:05:00Z', durationSec: 950 })).toBe(true); // 300s, 5.0%
    expect(isFuzzyDuplicate(base, { ...base, id: 'b', source: 'fit_file', startedAt: '2026-11-05T05:05:01Z', durationSec: 1000 })).toBe(false); // 301s
    expect(isFuzzyDuplicate(base, { ...base, id: 'b', source: 'fit_file', startedAt: '2026-11-05T05:00:00Z', durationSec: 949.9 })).toBe(false); // 5.01%
    expect(isFuzzyDuplicate(base, { ...base, id: 'b', source: 'fit_file', startedAt: '2026-11-05T05:00:00Z', durationSec: 949 })).toBe(false); // 5.1%
    expect(isFuzzyDuplicate({ ...base, durationSec: 0 }, { ...base, id: 'b', source: 'fit_file', durationSec: 0 })).toBe(false); // max=0 guard
    expect(isFuzzyDuplicate(base, { ...base, id: 'b', source: 'fit_file', sportSubtype: 'cycle' })).toBe(false); // different subtype

    // Tie-break matrix from PROJECT.md §3 #12:
    // 1) fit_file > healthkit (tied on polyline & HR)
    expect(
      selectWinner(
        { ...base, id: 'hk', source: 'healthkit', routePolyline: 'abc', avgHr: 160, hrSampleCount: 100 },
        { ...base, id: 'fit', source: 'fit_file', routePolyline: 'abc', avgHr: 160, hrSampleCount: 100 }
      ).winner.id
    ).toBe('fit');

    // 2) healthkit w/ HR > gpx_file > manual
    expect(
      selectWinner(
        { ...base, id: 'gpx', source: 'gpx_file', routePolyline: 'abc', avgHr: undefined },
        { ...base, id: 'hk-hr', source: 'healthkit', routePolyline: undefined, avgHr: 160 }
      ).winner.id
    ).toBe('hk-hr');

    expect(
      selectWinner(
        { ...base, id: 'man', source: 'manual', avgHr: 160 },
        { ...base, id: 'gpx', source: 'gpx_file', avgHr: undefined }
      ).winner.id
    ).toBe('gpx');

    // 3) Within top tier (fit_file vs healthkit w/ HR): hasPolyline breaks tie
    expect(
      selectWinner(
        { ...base, id: 'fit-no-poly', source: 'fit_file', routePolyline: undefined, avgHr: 160 },
        { ...base, id: 'hk-poly', source: 'healthkit', routePolyline: 'xyz', avgHr: 160 }
      ).winner.id
    ).toBe('hk-poly');

    // 4) Tied polyline: higher hrSampleCount wins
    expect(
      selectWinner(
        { ...base, id: 'fit-low-hr', source: 'fit_file', routePolyline: 'abc', avgHr: 160, hrSampleCount: 10 },
        { ...base, id: 'hk-hi-hr', source: 'healthkit', routePolyline: 'abc', avgHr: 160, hrSampleCount: 500 }
      ).winner.id
    ).toBe('hk-hi-hr');

    // 5) avgHr present beats avgHr absent (same top tier & polyline)
    expect(
      selectWinner(
        { ...base, id: 'fit-no-hr', source: 'fit_file', routePolyline: 'abc', avgHr: undefined },
        { ...base, id: 'hk-with-hr', source: 'healthkit', routePolyline: 'abc', avgHr: 160 }
      ).winner.id
    ).toBe('hk-with-hr');
  });

  it('[F-35] Soft-deleted cardio session does NOT block re-import of the same (source, externalId)', async () => {
    const { session } = await loginWithSmsMock(makeUniqueCnPhone(35901));
    const externalId = `reimport-${uniqueClientId('ext')}`;
    const firstClientId = uniqueClientId('cardio-a');

    const createRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('m1'),
            clientUpdatedAt: '2026-11-05T06:00:00Z',
            payload: {
              clientId: firstClientId,
              title: '可重导跑步',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId,
              startedAt: '2026-11-05T05:00:00Z',
              endedAt: '2026-11-05T05:30:00Z',
              durationMin: 30,
            },
          },
        ],
      },
    });
    expect(createRes.status).toBe(200);
    const created = assertSchema(
      SyncMutationsResponseSchema,
      createRes.data,
      'POST /v1/sync/mutations (create)'
    );
    expect(created.results[0]?.status).toBe('accepted');

    const delRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'delete_session',
            mutationId: uniqueClientId('m-del'),
            clientUpdatedAt: '2026-11-05T06:01:00Z',
            payload: { clientId: firstClientId },
          },
        ],
      },
    });
    expect(delRes.status).toBe(200);
    const deleted = assertSchema(
      SyncMutationsResponseSchema,
      delRes.data,
      'POST /v1/sync/mutations (delete)'
    );
    expect(deleted.results[0]?.status).toBe('accepted');

    const reimportRes = await apiRequest('POST', '/v1/sync/mutations', {
      token: session.accessToken,
      body: {
        mutations: [
          {
            kind: 'upsert_cardio_session',
            mutationId: uniqueClientId('m-re'),
            clientUpdatedAt: '2026-11-05T06:02:00Z',
            payload: {
              clientId: uniqueClientId('cardio-b'),
              title: '重导跑步',
              sportSubtype: 'run',
              source: 'fit_file',
              externalId,
              startedAt: '2026-11-05T05:00:00Z',
              endedAt: '2026-11-05T05:30:00Z',
              durationMin: 30,
            },
          },
        ],
      },
    });
    expect(reimportRes.status).toBe(200);
    const reimported = assertSchema(
      SyncMutationsResponseSchema,
      reimportRes.data,
      'POST /v1/sync/mutations (reimport)'
    );
    expect(reimported.results[0]?.status).toBe('accepted');
    expect(reimported.results[0]?.serverId).not.toBe(created.results[0]?.serverId);
  });
});
