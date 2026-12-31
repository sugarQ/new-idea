import { afterEach, describe, expect, it, vi } from 'vitest';
import { fitCrc16, sha256Hex } from '@forgestride/science-engine';
import { SPORT_SUBTYPES } from '@forgestride/shared-types';
import { listOutboxRows } from '@/db/outbox';
import { initializeDatabase } from '@/db/sqlite-adapter';
import {
  buildManualCardioPayload,
  enqueueCardioMutation,
  formatLocalDateTimeInput,
  parseCardioFileForPreview,
  parseManualLocalIsoDateTime,
  parseStrictOptionalNumber,
  parseStrictRequiredNumber,
  precheckCardioDuplicate,
} from '@/features/cardio/cardio-import';
import {
  NON_MEDICAL_DISCLAIMER_ZH,
  estimateHrMax,
  validateAndBuildOnboardingPayload,
} from '@/features/onboarding/physiology';
import type { ApiClient } from '@/services/api-client';
import { createNodeSqliteTestDb } from './helpers/node-sqlite-db';

const FIT_EPOCH_UNIX_SEC = 631065600;

function pushU16LE(out: number[], v: number): void {
  out.push(v & 0xff, (v >>> 8) & 0xff);
}

function pushU32LE(out: number[], v: number): void {
  const u = v >>> 0;
  out.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
}

function buildMinimalValidFitBytes(): Uint8Array {
  const body: number[] = [];

  body.push(0x40, 0x00, 0x00);
  pushU16LE(body, 0);
  body.push(1, 0, 1, 0x00);
  body.push(0x00, 4);

  const startFitSec = Math.floor(Date.parse('2026-12-31T08:00:00Z') / 1000) - FIT_EPOCH_UNIX_SEC;
  body.push(0x41, 0x00, 0x00);
  pushU16LE(body, 18);
  body.push(
    6,
    253, 4, 0x86,
    2, 4, 0x86,
    5, 1, 0x00,
    7, 4, 0x86,
    9, 4, 0x86,
    16, 1, 0x02
  );
  body.push(0x01);
  pushU32LE(body, startFitSec + 1800);
  pushU32LE(body, startFitSec);
  body.push(1);
  pushU32LE(body, 1800 * 1000);
  pushU32LE(body, 5000 * 100);
  body.push(155);

  const header: number[] = [14, 0x20];
  pushU16LE(header, 2195);
  pushU32LE(header, body.length);
  header.push(0x2e, 0x46, 0x49, 0x54);
  const headerCrc = fitCrc16(new Uint8Array(header), 0, 12);
  pushU16LE(header, headerCrc);

  const withoutFileCrc = new Uint8Array([...header, ...body]);
  const fileCrc = fitCrc16(withoutFileCrc, 0, withoutFileCrc.length);
  const full = new Uint8Array(withoutFileCrc.length + 2);
  full.set(withoutFileCrc);
  full[full.length - 2] = fileCrc & 0xff;
  full[full.length - 1] = (fileCrc >>> 8) & 0xff;
  return full;
}

const SAMPLE_GPX = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="ForgeStrideTest" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk>
    <name>公园晨跑</name>
    <type>running</type>
    <trkseg>
      <trkpt lat="31.2304" lon="121.4737"><ele>10</ele><time>2026-12-31T08:00:00Z</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>142</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>
      <trkpt lat="31.2350" lon="121.4737"><ele>12</ele><time>2026-12-31T08:03:00Z</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>156</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>
      <trkpt lat="31.2400" lon="121.4737"><ele>15</ele><time>2026-12-31T08:06:00Z</time><extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>162</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>
    </trkseg>
  </trk>
</gpx>`;

describe('cardio import & onboarding physiology', () => {
  const openDbs: Array<{ close: () => void }> = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('parses synthetic valid FIT and GPX files via M3 parsers with SHA-256 externalId', async () => {
    const profile = { sex: 'male' as const, hrRest: 58, hrMax: 192 };

    const fitBytes = buildMinimalValidFitBytes();
    const fitPreview = parseCardioFileForPreview({
      fileName: 'morning.fit',
      bytes: fitBytes,
      profile,
    });
    expect(fitPreview.payload.source).toBe('fit_file');
    expect(fitPreview.payload.externalId).toBe(sha256Hex(fitBytes));
    expect(fitPreview.payload.distanceM).toBe(5000);
    expect(fitPreview.payload.avgHr).toBe(155);
    expect(fitPreview.estimatedLoadAu).toBeGreaterThan(0);

    const gpxPreview = parseCardioFileForPreview({
      fileName: 'park.gpx',
      text: SAMPLE_GPX,
      profile,
    });
    expect(gpxPreview.payload.source).toBe('gpx_file');
    expect(gpxPreview.payload.externalId).toBe(sha256Hex(SAMPLE_GPX));
    expect(gpxPreview.pointCount).toBe(3);
    expect(gpxPreview.payload.routePolyline).toBeTruthy();

    const ctx = createNodeSqliteTestDb();
    openDbs.push(ctx);
    initializeDatabase(ctx.db);
    enqueueCardioMutation(ctx.db, gpxPreview.payload);
    expect(listOutboxRows(ctx.db)[0]?.kind).toBe('upsert_cardio_session');

    const failingApi = {
      checkCardioDuplicate: vi.fn(async () => {
        throw new Error('offline');
      }),
    } as unknown as ApiClient;
    const precheck = await precheckCardioDuplicate(failingApi, gpxPreview.payload);
    expect(precheck).toEqual({ checkedOnline: false, response: null });
  });

  it('strictly parses manual local/ISO datetimes and rejects invalid calendar dates and garbage strings', () => {
    expect(parseManualLocalIsoDateTime('2026-12-30T08:00:00Z')).toBe('2026-12-30T08:00:00.000Z');
    expect(parseManualLocalIsoDateTime('2026-12-30T08:00+08:00')).toBe('2026-12-30T00:00:00.000Z');
    expect(parseManualLocalIsoDateTime('2026-12-30 08:15+08:00')).toBe('2026-12-30T00:15:00.000Z');

    // No offset uses local timezone offset rather than hardcoded Z, matching formatLocalDateTimeInput.
    const localSample = new Date(2026, 11, 30, 8, 5, 0);
    const formattedLocal = formatLocalDateTimeInput(localSample);
    expect(formattedLocal).toBe('2026-12-30T08:05');
    expect(Date.parse(parseManualLocalIsoDateTime(formattedLocal))).toBe(localSample.getTime());

    const localResult = parseManualLocalIsoDateTime('2026-12-30T08:00');
    expect(Date.parse(localResult)).toBe(new Date(2026, 11, 30, 8, 0, 0).getTime());

    for (const bad of [
      'not-a-date',
      'not-a-date:00Z',
      '2026-02-30T08:00',
      '2026-13-01T08:00',
      '2026-04-31T08:00Z',
      '2026-12-30T25:00Z',
      '2026-12-30T08:00+24:00',
    ]) {
      expect(() => parseManualLocalIsoDateTime(bad), bad).toThrow();
    }

    expect(() => parseStrictRequiredNumber('abc', '时长')).toThrow();
    expect(() => parseStrictOptionalNumber('abc', '距离')).toThrow();
    expect(parseStrictOptionalNumber('  ', '距离')).toBeUndefined();
  });

  it('builds valid manual cardio payloads for all 10 SPORT_SUBTYPES and rejects invalid/out-of-range fields', () => {
    for (const sportSubtype of SPORT_SUBTYPES) {
      const payload = buildManualCardioPayload({
        sportSubtype,
        startedAtIso: '2026-12-31T08:00:00Z',
        durationMin: 40,
        distanceKm: sportSubtype === 'other' ? undefined : 5,
        avgHr: 145,
        maxHr: 168,
        rpe: 7,
      });
      expect(payload.sportSubtype).toBe(sportSubtype);
      expect(payload.source).toBe('manual');
      expect(payload.endedAt).toBe('2026-12-31T08:40:00.000Z');
    }

    const badCases = [
      { sportSubtype: 'swim' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 30, avgHr: 170, maxHr: 150 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 0.004 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 10, distanceKm: -2 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 10, elevationGainM: -5 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 10, avgHr: 145.5 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 10, rpe: 15 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 10, rpe: 0 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-02-30T08:00:00Z', durationMin: 10 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 1e12 },
      { sportSubtype: 'run' as const, startedAtIso: '2026-12-31T08:00:00Z', durationMin: 30, distanceKm: 1e12 },
    ];
    for (const c of badCases) {
      expect(() => buildManualCardioPayload(c), JSON.stringify(c)).toThrow();
    }
    expect(() =>
      buildManualCardioPayload({
        sportSubtype: 'run',
        startedAtIso: '2026-12-31T08:00:00Z',
        durationMin: 1e12,
      })
    ).toThrow(/10080/);
    expect(() =>
      buildManualCardioPayload({
        sportSubtype: 'run',
        startedAtIso: '2026-12-31T08:00:00Z',
        durationMin: 30,
        distanceKm: 1e12,
      })
    ).toThrow(/1000 km/);
  });

  it('computes Tanaka HRmax rounded & clamped [120, 230], rejects invalid birthYears, and enforces hrMax > hrRest', () => {
    expect(estimateHrMax(1996, 2026)).toBe(187);
    expect(estimateHrMax(2016, 2026)).toBe(201);
    expect(estimateHrMax(1920, 2026)).toBe(138);
    expect(() => estimateHrMax(Number.NaN, 2026)).toThrow(RangeError);
    expect(() => estimateHrMax(Number.POSITIVE_INFINITY, 2026)).toThrow(RangeError);
    expect(() => estimateHrMax(1899, 2026)).toThrow(RangeError);
    expect(() => estimateHrMax(2020, 2026)).toThrow(RangeError);
    expect(NON_MEDICAL_DISCLAIMER_ZH).toMatch(/不构成医疗/);

    const badHr = validateAndBuildOnboardingPayload(
      {
        nickname: '铁步',
        sex: 'male',
        birthYear: '1994',
        heightCm: '175',
        currentWeightKg: '75',
        primaryGoal: 'hybrid',
        hrRest: '120',
        hrMax: '120',
        hrMaxOverridden: true,
        thresholdPaceSecPerKm: '4:45',
        proteinTargetGPerKg: '1.8',
      },
      2026
    );
    expect(badHr.valid).toBe(false);
    expect(badHr.errors.hrMax).toBeTruthy();

    const good = validateAndBuildOnboardingPayload(
      {
        nickname: '铁步测试',
        sex: 'female',
        birthYear: '1996',
        heightCm: '165',
        currentWeightKg: '56.5',
        primaryGoal: 'endurance',
        hrRest: '55',
        hrMax: '',
        hrMaxOverridden: false,
        thresholdPaceSecPerKm: '5:10',
        proteinTargetGPerKg: '1.6',
      },
      2026
    );
    expect(good.valid).toBe(true);
    expect(good.payload?.hrMax).toBe(187);
    expect(good.payload?.thresholdPaceSecPerKm).toBe(310);

    const tinyWeight = validateAndBuildOnboardingPayload(
      {
        nickname: '铁步',
        sex: 'male',
        birthYear: '1994',
        heightCm: '175',
        currentWeightKg: '0.01',
        primaryGoal: 'hybrid',
        hrRest: '58',
        hrMax: '180.5',
        hrMaxOverridden: true,
        thresholdPaceSecPerKm: '4:45',
        proteinTargetGPerKg: '1.8',
      },
      2026
    );
    expect(tinyWeight.valid).toBe(false);
    expect(tinyWeight.errors.currentWeightKg).toBeTruthy();
    expect(tinyWeight.errors.hrMax).toBeTruthy();
  });
});
