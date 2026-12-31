import { describe, expect, it } from 'vitest';
import {
  CardioSessionInputSchema,
  CardioSplitSchema,
  IsoTimestampSchema,
  type SportSubtype,
} from '@forgestride/shared-types';
import {
  decodePolyline,
  detectCardioPRs,
  fitCrc16,
  FitParseError,
  parseFitFile,
  parseGpxFile,
  sha256Hex,
  utf8Encode,
} from '../index';

const FIT_EPOCH_UNIX_SEC = 631065600;
const DEG_TO_SEMICIRCLE = 2147483648 / 180;

interface EncField {
  num: number;
  size: number;
  baseType: number;
  value: number | string;
}

class FitBuilder {
  private readonly chunks: number[] = [];

  private pushBytes(bytes: ReadonlyArray<number> | Uint8Array): void {
    for (let i = 0; i < bytes.length; i++) this.chunks.push(bytes[i]!);
  }

  private pushU16(v: number, isLE: boolean): void {
    if (isLE) this.chunks.push(v & 0xff, (v >>> 8) & 0xff);
    else this.chunks.push((v >>> 8) & 0xff, v & 0xff);
  }

  private pushI16(v: number, isLE: boolean): void {
    this.pushU16(v & 0xffff, isLE);
  }

  private pushU32(v: number, isLE: boolean): void {
    const u = v >>> 0;
    if (isLE) {
      this.chunks.push(u & 0xff, (u >>> 8) & 0xff, (u >>> 16) & 0xff, (u >>> 24) & 0xff);
    } else {
      this.chunks.push((u >>> 24) & 0xff, (u >>> 16) & 0xff, (u >>> 8) & 0xff, u & 0xff);
    }
  }

  addDefinition(
    localMesg: number,
    globalMesg: number,
    fields: ReadonlyArray<Pick<EncField, 'num' | 'size' | 'baseType'>>,
    options?: { isLE?: boolean; devFields?: ReadonlyArray<{ num: number; size: number; devIdx: number }> }
  ): void {
    const isLE = options?.isLE ?? true;
    const hasDev = (options?.devFields?.length ?? 0) > 0;
    this.chunks.push(0x40 | (hasDev ? 0x20 : 0) | (localMesg & 0x0f));
    this.chunks.push(0x00); // reserved
    this.chunks.push(isLE ? 0x00 : 0x01); // architecture
    this.pushU16(globalMesg, isLE);
    this.chunks.push(fields.length);
    for (const f of fields) {
      this.chunks.push(f.num, f.size, f.baseType);
    }
    if (hasDev) {
      this.chunks.push(options!.devFields!.length);
      for (const df of options!.devFields!) {
        this.chunks.push(df.num, df.size, df.devIdx);
      }
    }
  }

  addData(
    localMesg: number,
    fields: ReadonlyArray<EncField>,
    options?: { isLE?: boolean; devPayload?: ReadonlyArray<number>; compressedTimeOffset?: number }
  ): void {
    const isLE = options?.isLE ?? true;
    if (options?.compressedTimeOffset !== undefined) {
      this.chunks.push(0x80 | ((localMesg & 0x03) << 5) | (options.compressedTimeOffset & 0x1f));
    } else {
      this.chunks.push(localMesg & 0x0f);
    }
    for (const f of fields) {
      if (f.baseType === 0x07 && typeof f.value === 'string') {
        const raw = utf8Encode(f.value);
        for (let i = 0; i < f.size; i++) {
          this.chunks.push(i < raw.length ? raw[i]! : 0x00);
        }
      } else if (typeof f.value === 'number') {
        switch (f.baseType) {
          case 0x00:
          case 0x01:
          case 0x02:
          case 0x0a:
            this.chunks.push(f.value & 0xff);
            break;
          case 0x83:
            this.pushI16(f.value, isLE);
            break;
          case 0x84:
          case 0x8b:
            this.pushU16(f.value, isLE);
            break;
          case 0x85:
          case 0x86:
          case 0x8c:
            this.pushU32(f.value, isLE);
            break;
          case 0x88: {
            const tmp = new ArrayBuffer(4);
            new DataView(tmp).setFloat32(0, f.value, isLE);
            this.pushBytes(new Uint8Array(tmp));
            break;
          }
          case 0x89: {
            const tmp = new ArrayBuffer(8);
            new DataView(tmp).setFloat64(0, f.value, isLE);
            this.pushBytes(new Uint8Array(tmp));
            break;
          }
        }
      }
    }
    if (options?.devPayload) {
      this.pushBytes(options.devPayload);
    }
  }

  build(options?: {
    headerSize?: 12 | 14;
    protocolVersion?: number;
    zeroHeaderCrc?: boolean;
    corruptFileCrc?: boolean;
    corruptHeaderCrc?: boolean;
    trailingByte?: number;
  }): Uint8Array {
    const headerSize = options?.headerSize ?? 14;
    const protocolVersion = options?.protocolVersion ?? 0x20;
    const dataSize = this.chunks.length;
    const total = headerSize + dataSize + 2 + (options?.trailingByte !== undefined ? 1 : 0);
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);

    out[0] = headerSize;
    out[1] = protocolVersion;
    view.setUint16(2, 2100, true); // profile version
    view.setUint32(4, dataSize, true);
    out[8] = 0x2e; // .
    out[9] = 0x46; // F
    out[10] = 0x49; // I
    out[11] = 0x54; // T

    if (headerSize === 14) {
      let hCrc = options?.zeroHeaderCrc ? 0 : fitCrc16(out, 0, 12);
      if (options?.corruptHeaderCrc) hCrc ^= 0x00ff;
      view.setUint16(12, hCrc, true);
    }

    for (let i = 0; i < dataSize; i++) out[headerSize + i] = this.chunks[i]!;
    let fCrc = fitCrc16(out, 0, headerSize + dataSize);
    if (options?.corruptFileCrc) fCrc ^= 0xffff;
    view.setUint16(headerSize + dataSize, fCrc, true);

    if (options?.trailingByte !== undefined) out[total - 1] = options.trailingByte;
    return out;
  }
}

function unixToFit(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000) - FIT_EPOCH_UNIX_SEC;
}

describe('FIT CRC-16 table correctness', () => {
  it('matches bitwise reflected CRC-16 (poly 0xA001) across all 256 byte values (verifying 0xB401 at index 11)', () => {
    const bitwise = (buf: Uint8Array): number => {
      let crc = 0;
      for (const byte of buf) {
        crc ^= byte;
        for (let b = 0; b < 8; b++) {
          crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
        }
      }
      return crc & 0xffff;
    };
    const allBytes = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(fitCrc16(allBytes)).toBe(bitwise(allBytes));
    expect(fitCrc16(new Uint8Array([0x0b]))).toBe(bitwise(new Uint8Array([0x0b])));
  });
});

describe('pure-TS binary FIT v2.0 parser', () => {
  it('decodes 14B header, file_id, session, lap, records, dev data, unknown msgs, splits, hrZones, polyline, and passes Zod', () => {
    const startFit = unixToFit('2026-11-05T08:00:00Z');
    const fb = new FitBuilder();

    // file_id (0)
    fb.addDefinition(0, 0, [
      { num: 0, size: 1, baseType: 0x00 }, // type
      { num: 1, size: 2, baseType: 0x84 }, // manufacturer
      { num: 4, size: 4, baseType: 0x86 }, // time_created
      { num: 8, size: 12, baseType: 0x07 }, // product_name
    ]);
    fb.addData(0, [
      { num: 0, size: 1, baseType: 0x00, value: 4 },
      { num: 1, size: 2, baseType: 0x84, value: 1 },
      { num: 4, size: 4, baseType: 0x86, value: startFit },
      { num: 8, size: 12, baseType: 0x07, value: 'Forerunner' },
    ]);

    // unknown global mesg 206 (field_description) — must skip cleanly
    fb.addDefinition(5, 206, [{ num: 0, size: 4, baseType: 0x86 }]);
    fb.addData(5, [{ num: 0, size: 4, baseType: 0x86, value: 12345 }]);

    // record (20) with developer data (flag 0x20, 3 dev bytes)
    fb.addDefinition(
      1,
      20,
      [
        { num: 253, size: 4, baseType: 0x86 }, // timestamp
        { num: 0, size: 4, baseType: 0x85 }, // position_lat
        { num: 1, size: 4, baseType: 0x85 }, // position_long
        { num: 78, size: 4, baseType: 0x86 }, // enhanced_altitude
        { num: 3, size: 1, baseType: 0x02 }, // heart_rate
        { num: 4, size: 1, baseType: 0x02 }, // cadence
        { num: 53, size: 1, baseType: 0x02 }, // fractional_cadence
        { num: 5, size: 4, baseType: 0x86 }, // distance (cm)
      ],
      { devFields: [{ num: 0, size: 3, devIdx: 0 }] }
    );

    // 5.01km steady run in 2505s (~500s/km -> wait use 250s/km = 1250s!)
    const totalPoints = 26;
    for (let i = 0; i < totalPoints; i++) {
      const distM = i * 200; // 0..5000m (and trailing 20m below 50m skipped on extra pt)
      const ts = startFit + i * 50; // 0..1250s
      const lat = 31.2304 + i * 0.0018;
      const lon = 121.4737;
      const isSentinel = i === 12;
      fb.addData(
        1,
        [
          { num: 253, size: 4, baseType: 0x86, value: ts },
          {
            num: 0,
            size: 4,
            baseType: 0x85,
            value: isSentinel ? 0x7fffffff : Math.round(lat * DEG_TO_SEMICIRCLE),
          },
          {
            num: 1,
            size: 4,
            baseType: 0x85,
            value: isSentinel ? 0x7fffffff : Math.round(lon * DEG_TO_SEMICIRCLE),
          },
          { num: 78, size: 4, baseType: 0x86, value: isSentinel ? 0xffffffff : (10 + i * 2 + 500) * 5 },
          { num: 3, size: 1, baseType: 0x02, value: isSentinel ? 0xff : 152 + (i % 5) },
          { num: 4, size: 1, baseType: 0x02, value: isSentinel ? 0xff : 88 },
          { num: 53, size: 1, baseType: 0x02, value: 64 }, // +0.5 -> (88.5)*2 = 177 spm
          { num: 5, size: 4, baseType: 0x86, value: distM * 100 },
        ],
        { devPayload: [0xaa, 0xbb, 0xcc] }
      );
    }

    // Add tiny 20m trailing point -> must be dropped from splits (< 50m)
    fb.addData(
      1,
      [
        { num: 253, size: 4, baseType: 0x86, value: startFit + 1255 },
        { num: 0, size: 4, baseType: 0x85, value: Math.round(31.28 * DEG_TO_SEMICIRCLE) },
        { num: 1, size: 4, baseType: 0x85, value: Math.round(121.4737 * DEG_TO_SEMICIRCLE) },
        { num: 78, size: 4, baseType: 0x86, value: (60 + 500) * 5 },
        { num: 3, size: 1, baseType: 0x02, value: 155 },
        { num: 4, size: 1, baseType: 0x02, value: 88 },
        { num: 53, size: 1, baseType: 0x02, value: 64 },
        { num: 5, size: 4, baseType: 0x86, value: 5020 * 100 },
      ],
      { devPayload: [1, 2, 3] }
    );

    // session (18)
    fb.addDefinition(2, 18, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 2, size: 4, baseType: 0x86 },
      { num: 5, size: 1, baseType: 0x00 }, // sport = 1 (running)
      { num: 6, size: 1, baseType: 0x00 }, // sub_sport = 0
      { num: 8, size: 4, baseType: 0x86 }, // total_timer_time (ms)
      { num: 9, size: 4, baseType: 0x86 }, // total_distance (cm)
      { num: 11, size: 2, baseType: 0x84 }, // calories
      { num: 16, size: 1, baseType: 0x02 }, // avg_hr
      { num: 17, size: 1, baseType: 0x02 }, // max_hr
      { num: 18, size: 1, baseType: 0x02 }, // avg_cadence
      { num: 92, size: 1, baseType: 0x02 }, // avg_fractional_cadence
      { num: 22, size: 2, baseType: 0x84 }, // total_ascent
      { num: 110, size: 16, baseType: 0x07 }, // sport_profile_name
    ]);
    fb.addData(2, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 1255 },
      { num: 2, size: 4, baseType: 0x86, value: startFit },
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 6, size: 1, baseType: 0x00, value: 0 },
      { num: 8, size: 4, baseType: 0x86, value: 1255 * 1000 },
      { num: 9, size: 4, baseType: 0x86, value: 5020 * 100 },
      { num: 11, size: 2, baseType: 0x84, value: 360 },
      { num: 16, size: 1, baseType: 0x02, value: 156 },
      { num: 17, size: 1, baseType: 0x02, value: 165 },
      { num: 18, size: 1, baseType: 0x02, value: 88 },
      { num: 92, size: 1, baseType: 0x02, value: 64 },
      { num: 22, size: 2, baseType: 0x84, value: 50 },
      { num: 110, size: 16, baseType: 0x07, value: 'Morning Run' },
    ]);

    const bytes = fb.build({ headerSize: 14 });
    const parsed = parseFitFile(bytes, { hrRest: 58, hrMax: 192 });

    expect(parsed.source).toBe('fit_file');
    expect(parsed.externalId).toBe(sha256Hex(bytes));
    expect(parsed.sportSubtype).toBe('run');
    expect(parsed.title).toBe('Morning Run');
    expect(parsed.fileId?.productName).toBe('Forerunner');
    expect(parsed.avgCadence).toBe(177);
    expect(parsed.caloriesKcal).toBe(360);
    expect(parsed.elevationGainM).toBe(50);
    expect(parsed.splits).toHaveLength(5);
    parsed.splits.forEach((s) => expect(CardioSplitSchema.safeParse(s).success).toBe(true));
    expect(parsed.hrZonesSec).toBeDefined();
    expect(parsed.routePolyline).toBeDefined();
    expect(parsed.routePolyline!.length).toBeLessThan(4096);
    expect(IsoTimestampSchema.safeParse(parsed.startedAt).success).toBe(true);
    expect(IsoTimestampSchema.safeParse(parsed.endedAt).success).toBe(true);

    // Sentinel record at i=12 must NOT leak fake lat/lon/HR/altitude
    expect(parsed.trackPoints[12]?.lat).toBeUndefined();
    expect(parsed.trackPoints[12]?.lon).toBeUndefined();
    expect(parsed.trackPoints[12]?.hr).toBeUndefined();
    expect(parsed.trackPoints[12]?.elevationM).toBeUndefined();

    // Full shared-types schema round-trip
    expect(
      CardioSessionInputSchema.safeParse({ ...parsed, clientId: 'fit-1' }).success
    ).toBe(true);

    // Directly feeds detectCardioPRs sliding window
    const prs = detectCardioPRs({
      sportSubtype: parsed.sportSubtype,
      durationMin: parsed.durationMin,
      durationSec: parsed.durationSec,
      distanceM: parsed.distanceM,
      trackPoints: parsed.trackPoints,
    });
    expect(prs.some((p) => p.recordType === 'cardio_5k')).toBe(true);
  });

  it('supports 12B header, zero header CRC, big-endian architecture, and compressed timestamp rollover', () => {
    const startFit = unixToFit('2026-11-05T10:00:00Z');
    // Force prev5 === 29 so rollover to offset 2 adds +5s
    const tsRollStart = startFit - (startFit & 0x1f) + 29;
    const fb = new FitBuilder();

    fb.addDefinition(
      0,
      20,
      [
        { num: 253, size: 4, baseType: 0x86 },
        { num: 3, size: 1, baseType: 0x02 },
        { num: 4, size: 1, baseType: 0x02 },
      ],
      { isLE: false }
    );
    fb.addData(
      0,
      [
        { num: 253, size: 4, baseType: 0x86, value: tsRollStart },
        { num: 3, size: 1, baseType: 0x02, value: 145 },
        { num: 4, size: 1, baseType: 0x02, value: 90 },
      ],
      { isLE: false }
    );
    // Compressed timestamp header with timeOffset=2 (29 -> 2 = +5s)
    fb.addData(
      0,
      [
        { num: 253, size: 4, baseType: 0x86, value: 0xffffffff },
        { num: 3, size: 1, baseType: 0x02, value: 148 },
        { num: 4, size: 1, baseType: 0x02, value: 92 },
      ],
      { isLE: false, compressedTimeOffset: 2 }
    );
    // Big-endian session for cycling (sport=2)
    fb.addDefinition(
      1,
      18,
      [
        { num: 5, size: 1, baseType: 0x00 },
        { num: 8, size: 4, baseType: 0x86 },
        { num: 16, size: 1, baseType: 0x02 },
        { num: 17, size: 1, baseType: 0x02 },
      ],
      { isLE: false }
    );
    fb.addData(
      1,
      [
        { num: 5, size: 1, baseType: 0x00, value: 2 }, // cycling
        { num: 8, size: 4, baseType: 0x86, value: 5000 },
        { num: 16, size: 1, baseType: 0x02, value: 150 },
        { num: 17, size: 1, baseType: 0x02, value: 140 }, // test maxHr >= avgHr sanitizer!
      ],
      { isLE: false }
    );

    const bytes12 = fb.build({ headerSize: 12 });
    const parsed12 = parseFitFile(bytes12);
    expect(parsed12.sportSubtype).toBe('cycle');
    expect(parsed12.trackPoints[1]?.elapsedSec).toBe(5);
    expect(parsed12.avgCadence).toBe(91); // cycling NOT doubled!
    expect(parsed12.maxHr).toBe(150); // clamped >= avgHr
    expect(parsed12.routePolyline).toBeUndefined(); // indoor / no GPS

    const bytes14Zero = fb.build({ headerSize: 14, zeroHeaderCrc: true });
    expect(parseFitFile(bytes14Zero).durationSec).toBe(5);
  });

  it('maps all 10 SPORT_SUBTYPES cleanly', () => {
    const cases: Array<[number, number, string, SportSubtype]> = [
      [1, 0, '', 'run'],
      [1, 3, '', 'trail_run'],
      [2, 0, '', 'cycle'],
      [15, 0, '', 'row'],
      [17, 0, '', 'hike'],
      [11, 16, '', 'incline_walk'],
      [10, 0, 'HYROX Race', 'hyrox'],
      [5, 17, '', 'swim'],
      [4, 15, '', 'elliptical'],
      [0, 0, '', 'other'],
    ];

    for (const [sport, subSport, name, expected] of cases) {
      const fb = new FitBuilder();
      fb.addDefinition(0, 18, [
        { num: 5, size: 1, baseType: 0x00 },
        { num: 6, size: 1, baseType: 0x00 },
        { num: 8, size: 4, baseType: 0x86 },
        { num: 110, size: 12, baseType: 0x07 },
      ]);
      fb.addData(0, [
        { num: 5, size: 1, baseType: 0x00, value: sport },
        { num: 6, size: 1, baseType: 0x00, value: subSport },
        { num: 8, size: 4, baseType: 0x86, value: 600_000 },
        { num: 110, size: 12, baseType: 0x07, value: name },
      ]);
      const res = parseFitFile(fb.build());
      expect(res.sportSubtype, `${sport}/${subSport}/${name}`).toBe(expected);
    }
  });

  it('rejects empty, truncated, bad magic, corrupt CRC, bad header CRC, trailing bytes, unknown local mesg, and zero duration', () => {
    expect(() => parseFitFile(new Uint8Array([]))).toThrowError(FitParseError);
    expect(() => parseFitFile(new Uint8Array(10))).toThrowError(FitParseError);

    const fb = new FitBuilder();
    fb.addDefinition(0, 18, [{ num: 8, size: 4, baseType: 0x86 }]);
    fb.addData(0, [{ num: 8, size: 4, baseType: 0x86, value: 1000 }]);

    const valid = fb.build();
    const badMagic = new Uint8Array(valid);
    badMagic[8] = 0x58;
    expect(() => parseFitFile(badMagic)).toThrowError(FitParseError);

    expect(() => parseFitFile(valid.subarray(0, valid.length - 1))).toThrowError(FitParseError);
    expect(() => parseFitFile(fb.build({ corruptFileCrc: true }))).toThrowError(FitParseError);
    expect(() => parseFitFile(fb.build({ corruptHeaderCrc: true }))).toThrowError(FitParseError);
    expect(() => parseFitFile(fb.build({ trailingByte: 0x99 }))).toThrowError(FitParseError);

    // Zero duration session
    const zeroDur = new FitBuilder();
    zeroDur.addDefinition(0, 18, [{ num: 8, size: 4, baseType: 0x86 }]);
    zeroDur.addData(0, [{ num: 8, size: 4, baseType: 0x86, value: 0 }]);
    expect(() => parseFitFile(zeroDur.build())).toThrowError(FitParseError);

    // Undefined local message reference
    const badLocal = new FitBuilder();
    badLocal.addData(3, [{ num: 0, size: 1, baseType: 0x02, value: 1 }]);
    expect(() => parseFitFile(badLocal.build())).toThrowError(FitParseError);
  });

  it('handles M3 iter-2 regressions: sub-30ms durationMin, Trail Run profile name, 0xFF strings, teleport splits, totalDistanceM=0 fallback, and out-of-order firstRecTs', () => {
    // 1. Sub-30ms duration (10ms) keeps durationMin > 0
    const tiny = new FitBuilder();
    tiny.addDefinition(0, 18, [{ num: 8, size: 4, baseType: 0x86 }]);
    tiny.addData(0, [{ num: 8, size: 4, baseType: 0x86, value: 10 }]);
    const tinyParsed = parseFitFile(tiny.build());
    expect(tinyParsed.durationSec).toBe(0.01);
    expect(tinyParsed.durationMin).toBeGreaterThan(0);
    expect(
      CardioSessionInputSchema.safeParse({ ...tinyParsed, clientId: 'fit-tiny' }).success
    ).toBe(true);

    // 2. sport=1, sub_sport=0 with sport_profile_name="Trail Run" -> 'trail_run'
    const trail = new FitBuilder();
    trail.addDefinition(0, 18, [
      { num: 5, size: 1, baseType: 0x00 },
      { num: 6, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x86 },
      { num: 110, size: 16, baseType: 0x07 },
    ]);
    trail.addData(0, [
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 6, size: 1, baseType: 0x00, value: 0 },
      { num: 8, size: 4, baseType: 0x86, value: 600_000 },
      { num: 110, size: 16, baseType: 0x07, value: 'Trail Run' },
    ]);
    expect(parseFitFile(trail.build()).sportSubtype).toBe('trail_run');

    // 3. 0xFF-filled uninitialized FIT string field falls back to default sport label
    const ffBytes = Array.from(trail.build());
    // Overwrite the 16-byte sport_profile_name payload (just before the 2-byte file CRC) with 0xFF
    const strStart = ffBytes.length - 2 - 16;
    for (let i = 0; i < 16; i++) ffBytes[strStart + i] = 0xff;
    const ffArr = Uint8Array.from(ffBytes);
    const ffView = new DataView(ffArr.buffer);
    ffView.setUint16(ffArr.length - 2, fitCrc16(ffArr, 0, ffArr.length - 2), true);
    const ffParsed = parseFitFile(ffArr);
    expect(ffParsed.title).toBe('跑步训练');
    expect(ffParsed.title).not.toContain('\uFFFD');

    // 4. 300km teleport in 1s yields empty splits (no zero-duration/zero-pace schema failure)
    const startFit = unixToFit('2026-11-05T08:00:00Z');
    const tp = new FitBuilder();
    tp.addDefinition(0, 20, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 5, size: 4, baseType: 0x86 },
    ]);
    tp.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit },
      { num: 5, size: 4, baseType: 0x86, value: 0 },
    ]);
    tp.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 1 },
      { num: 5, size: 4, baseType: 0x86, value: 30_000_000 }, // 300 km in 1s
    ]);
    const tpParsed = parseFitFile(tp.build());
    expect(tpParsed.splits).toEqual([]);
    expect(
      CardioSessionInputSchema.safeParse({ ...tpParsed, clientId: 'fit-tp' }).success
    ).toBe(true);

    // 5. session.totalDistanceM=0 with positive records uses record distance; out-of-order firstRecTs uses true min
    const recDist = new FitBuilder();
    recDist.addDefinition(0, 20, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 5, size: 4, baseType: 0x86 },
    ]);
    recDist.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 60 },
      { num: 5, size: 4, baseType: 0x86, value: 0 },
    ]);
    recDist.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit }, // earlier timestamp!
      { num: 5, size: 4, baseType: 0x86, value: 0 },
    ]);
    recDist.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 300 },
      { num: 5, size: 4, baseType: 0x86, value: 1200 * 100 },
    ]);
    recDist.addDefinition(1, 18, [
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x86 },
      { num: 9, size: 4, baseType: 0x86 },
    ]);
    recDist.addData(1, [
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x86, value: 300_000 },
      { num: 9, size: 4, baseType: 0x86, value: 0 }, // unset 0 -> prefer record distance
    ]);
    const recDistParsed = parseFitFile(recDist.build());
    expect(recDistParsed.distanceM).toBe(1200);
    expect(recDistParsed.splits.length).toBeGreaterThanOrEqual(1);
    expect(recDistParsed.trackPoints[0]?.elapsedSec).toBe(60);
    // Backward dt < 0 record (startFit) is excluded from trackPoints, while still anchoring firstRecTs = startFit
    expect(recDistParsed.trackPoints.map((pt) => pt.elapsedSec)).toEqual([60, 300]);
  });

  it('handles M3 iter-3 regressions: out-of-range timestamps, elevation overflow, unsorted duration, partial 0xFF strings, negative sint32 distances, and avgPaceSecPerKm guards', () => {
    const startFit = unixToFit('2026-11-05T08:00:00Z');

    const expectInvalidTs = (bytes: Uint8Array): void => {
      let caught: unknown;
      try {
        parseFitFile(bytes);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FitParseError);
      expect((caught as FitParseError).code).toBe('INVALID_TIMESTAMP');
    };

    // 1. session.start_time as float64(1e20) -> FitParseError('INVALID_TIMESTAMP'), never TypeError
    const badStart = new FitBuilder();
    badStart.addDefinition(0, 18, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 2, size: 8, baseType: 0x89 },
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x86 },
    ]);
    badStart.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: 1_100_000_000 },
      { num: 2, size: 8, baseType: 0x89, value: 1e20 },
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x86, value: 1000 },
    ]);
    expectInvalidTs(badStart.build());

    // 2. record.timestamp as float64(1e14) -> FitParseError('INVALID_TIMESTAMP'), never TypeError
    const badRecTs = new FitBuilder();
    badRecTs.addDefinition(0, 20, [
      { num: 253, size: 8, baseType: 0x89 },
      { num: 5, size: 4, baseType: 0x86 },
    ]);
    badRecTs.addData(0, [
      { num: 253, size: 8, baseType: 0x89, value: 1e14 },
      { num: 5, size: 4, baseType: 0x86, value: 0 },
    ]);
    badRecTs.addData(0, [
      { num: 253, size: 8, baseType: 0x89, value: 1e14 + 100 },
      { num: 5, size: 4, baseType: 0x86, value: 100_000 },
    ]);
    expectInvalidTs(badRecTs.build());

    // 3. session.timestamp=1_100_000_000 + total_timer_time=float32(1e15) -> FitParseError, never 6-digit negative year
    const negYear = new FitBuilder();
    negYear.addDefinition(0, 18, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x88 },
    ]);
    negYear.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: 1_100_000_000 },
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x88, value: 1e15 },
    ]);
    expectInvalidTs(negYear.build());

    // 4. total_timer_time=float32(1e30) and ts<start+float32(1e20) -> FitParseError, never RangeError
    const hugeDur = new FitBuilder();
    hugeDur.addDefinition(0, 18, [
      { num: 2, size: 4, baseType: 0x86 },
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x88 },
    ]);
    hugeDur.addData(0, [
      { num: 2, size: 4, baseType: 0x86, value: 1_100_000_000 },
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x88, value: 1e30 },
    ]);
    expectInvalidTs(hugeDur.build());

    const tsBeforeStart = new FitBuilder();
    tsBeforeStart.addDefinition(0, 18, [
      { num: 253, size: 4, baseType: 0x88 },
      { num: 2, size: 4, baseType: 0x88 },
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x88 },
    ]);
    tsBeforeStart.addData(0, [
      { num: 253, size: 4, baseType: 0x88, value: 10 },
      { num: 2, size: 4, baseType: 0x88, value: 1000 },
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x88, value: 1e20 },
    ]);
    expectInvalidTs(tsBeforeStart.build());

    // 5. enhanced_altitude -1e308 -> 1e308 yields finite elevationGainM & Zod-valid splits
    const extremeAlt = new FitBuilder();
    extremeAlt.addDefinition(0, 20, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 5, size: 4, baseType: 0x86 },
      { num: 78, size: 8, baseType: 0x89 },
    ]);
    extremeAlt.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit },
      { num: 5, size: 4, baseType: 0x86, value: 0 },
      { num: 78, size: 8, baseType: 0x89, value: -1e308 },
    ]);
    extremeAlt.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 250 },
      { num: 5, size: 4, baseType: 0x86, value: 100_000 },
      { num: 78, size: 8, baseType: 0x89, value: 1e308 },
    ]);
    const altParsed = parseFitFile(extremeAlt.build());
    expect(Number.isFinite(altParsed.elevationGainM)).toBe(true);
    expect(altParsed.elevationGainM).toBe(0);
    altParsed.splits.forEach((s) => expect(CardioSplitSchema.safeParse(s).success).toBe(true));
    expect(
      CardioSessionInputSchema.safeParse({ ...altParsed, clientId: 'fit-alt' }).success
    ).toBe(true);

    // 6. Out-of-order records [0, 200, 50, 250] keep high-water mark -> durationSec = 250 (not 400)
    const unsorted = new FitBuilder();
    unsorted.addDefinition(0, 20, [{ num: 253, size: 4, baseType: 0x86 }]);
    for (const dt of [0, 200, 50, 250]) {
      unsorted.addData(0, [{ num: 253, size: 4, baseType: 0x86, value: startFit + dt }]);
    }
    expect(parseFitFile(unsorted.build()).durationSec).toBe(250);

    // 7. Partial UTF-8 followed by 0xFF padding decodes cleanly to "Trail"
    const partialStr = new FitBuilder();
    partialStr.addDefinition(0, 18, [
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x86 },
      { num: 110, size: 8, baseType: 0x07 },
    ]);
    partialStr.addData(0, [
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x86, value: 600_000 },
      { num: 110, size: 8, baseType: 0x07, value: 'Trail' },
    ]);
    const partialBytes = Array.from(partialStr.build());
    const pStart = partialBytes.length - 2 - 8;
    partialBytes[pStart + 5] = 0xff;
    partialBytes[pStart + 6] = 0xff;
    partialBytes[pStart + 7] = 0x00;
    const partialArr = Uint8Array.from(partialBytes);
    new DataView(partialArr.buffer).setUint16(
      partialArr.length - 2,
      fitCrc16(partialArr, 0, partialArr.length - 2),
      true
    );
    expect(parseFitFile(partialArr).title).toBe('Trail');

    // 8. Negative sint32 record distances (-1000m -> -10m) emit distanceM=undefined and splits=[]
    const negDist = new FitBuilder();
    negDist.addDefinition(0, 20, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 5, size: 4, baseType: 0x85 },
    ]);
    negDist.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit },
      { num: 5, size: 4, baseType: 0x85, value: -100_000 },
    ]);
    negDist.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 300 },
      { num: 5, size: 4, baseType: 0x85, value: -1_000 },
    ]);
    const negDistParsed = parseFitFile(negDist.build());
    expect(negDistParsed.distanceM).toBeUndefined();
    expect(negDistParsed.splits).toEqual([]);

    // 9. avgPaceSecPerKm is undefined when overflowing to Infinity or rounding to 0
    const tinyDist = new FitBuilder();
    tinyDist.addDefinition(0, 18, [
      { num: 8, size: 8, baseType: 0x89 },
      { num: 9, size: 8, baseType: 0x89 },
    ]);
    tinyDist.addData(0, [
      { num: 8, size: 8, baseType: 0x89, value: 1e10 },
      { num: 9, size: 8, baseType: 0x89, value: 1e-303 },
    ]);
    expect(parseFitFile(tinyDist.build()).avgPaceSecPerKm).toBeUndefined();

    const zeroPace = new FitBuilder();
    zeroPace.addDefinition(0, 18, [
      { num: 8, size: 4, baseType: 0x86 },
      { num: 9, size: 4, baseType: 0x86 },
    ]);
    zeroPace.addData(0, [
      { num: 8, size: 4, baseType: 0x86, value: 1000 },
      { num: 9, size: 4, baseType: 0x86, value: 30_000_000 },
    ]);
    expect(parseFitFile(zeroPace.build()).avgPaceSecPerKm).toBeUndefined();
  });

  it('handles M3 gen2 regression: 150-lap float64 distance sum overflow falls back to finite recordDistanceM or undefined', () => {
    const startFit = unixToFit('2026-11-05T08:00:00Z');

    const buildOverflowLaps = (opts: {
      includeSessionZeroDist: boolean;
      includeRecords: boolean;
    }): Uint8Array => {
      const fb = new FitBuilder();
      if (opts.includeSessionZeroDist) {
        fb.addDefinition(0, 18, [
          { num: 5, size: 1, baseType: 0x00 },
          { num: 8, size: 4, baseType: 0x86 },
          { num: 9, size: 4, baseType: 0x86 },
        ]);
        fb.addData(0, [
          { num: 5, size: 1, baseType: 0x00, value: 1 },
          { num: 8, size: 4, baseType: 0x86, value: 1500_000 },
          { num: 9, size: 4, baseType: 0x86, value: 0 },
        ]);
      }

      fb.addDefinition(1, 19, [
        { num: 8, size: 4, baseType: 0x86 },
        { num: 9, size: 8, baseType: 0x89 },
      ]);
      for (let i = 0; i < 150; i++) {
        fb.addData(1, [
          { num: 8, size: 4, baseType: 0x86, value: 10_000 },
          { num: 9, size: 8, baseType: 0x89, value: 1.7e308 }, // 1.7e306 m per lap -> sum overflows Infinity
        ]);
      }

      if (opts.includeRecords) {
        fb.addDefinition(2, 20, [
          { num: 253, size: 4, baseType: 0x86 },
          { num: 5, size: 4, baseType: 0x86 },
        ]);
        fb.addData(2, [
          { num: 253, size: 4, baseType: 0x86, value: startFit },
          { num: 5, size: 4, baseType: 0x86, value: 0 },
        ]);
        fb.addData(2, [
          { num: 253, size: 4, baseType: 0x86, value: startFit + 1500 },
          { num: 5, size: 4, baseType: 0x86, value: 5000 * 100 },
        ]);
      }

      return fb.build();
    };

    const withRecords = parseFitFile(
      buildOverflowLaps({ includeSessionZeroDist: true, includeRecords: true })
    );
    expect(withRecords.distanceM).toBe(5000);
    expect(
      CardioSessionInputSchema.safeParse({ ...withRecords, clientId: 'fit-lap-ovf-rec' }).success
    ).toBe(true);

    const noRecordsNoSession = parseFitFile(
      buildOverflowLaps({ includeSessionZeroDist: false, includeRecords: false })
    );
    expect(noRecordsNoSession.distanceM).toBeUndefined();
    expect(
      CardioSessionInputSchema.safeParse({ ...noRecordsNoSession, clientId: 'fit-lap-ovf-none' })
        .success
    ).toBe(true);

    const noRecordsSessionZero = parseFitFile(
      buildOverflowLaps({ includeSessionZeroDist: true, includeRecords: false })
    );
    expect(noRecordsSessionZero.distanceM).toBeUndefined();
    expect(
      CardioSessionInputSchema.safeParse({ ...noRecordsSessionZero, clientId: 'fit-lap-ovf-zero' })
        .success
    ).toBe(true);
  });

  it('matches GPX for cross-split elevationGainM and immediate post-pause climbs (no session/lap ascent)', () => {
    const baseUnixSec = Date.parse('2026-11-05T08:00:00Z') / 1000;
    const baseFitSec = baseUnixSec - FIT_EPOCH_UNIX_SEC;
    const encodeAltRaw = (altM: number) => Math.round((altM + 500) * 5);

    const buildFitRecords = (
      points: ReadonlyArray<{ dtFromStartSec: number; distM: number; altM: number }>
    ): Uint8Array => {
      const fb = new FitBuilder();
      fb.addDefinition(0, 20, [
        { num: 253, size: 4, baseType: 0x86 },
        { num: 5, size: 4, baseType: 0x86 },
        { num: 2, size: 2, baseType: 0x84 },
      ]);
      for (const p of points) {
        fb.addData(0, [
          { num: 253, size: 4, baseType: 0x86, value: baseFitSec + p.dtFromStartSec },
          { num: 5, size: 4, baseType: 0x86, value: Math.round(p.distM * 100) },
          { num: 2, size: 2, baseType: 0x84, value: encodeAltRaw(p.altM) },
        ]);
      }
      return fb.build();
    };

    // 1. Cross-split elevation retention: [0m/10m, 600m/15m, 1200m/27m] -> 17m total, km1=13, km2=4
    const crossSplitFit = parseFitFile(
      buildFitRecords([
        { dtFromStartSec: 0, distM: 0, altM: 10 },
        { dtFromStartSec: 180, distM: 600, altM: 15 },
        { dtFromStartSec: 360, distM: 1200, altM: 27 },
      ])
    );
    expect(crossSplitFit.elevationGainM).toBe(17);
    expect(crossSplitFit.splits.map((s) => s.elevationGainM)).toEqual([13, 4]);
    expect(crossSplitFit.splits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)).toBe(17);

    // 2. Post-pause re-anchor parity: [10, 14, 18 | (pause 400s) | 100, 120, 120, 120] -> both 28m
    const pausePoints = [
      { dtFromStartSec: 0, distM: 0, altM: 10 },
      { dtFromStartSec: 60, distM: 400, altM: 14 },
      { dtFromStartSec: 120, distM: 800, altM: 18 },
      { dtFromStartSec: 520, distM: 800, altM: 100 }, // 400s pause (> 300s MAX_PAUSE_GAP_SEC)
      { dtFromStartSec: 580, distM: 1200, altM: 120 },
      { dtFromStartSec: 640, distM: 1600, altM: 120 },
      { dtFromStartSec: 700, distM: 2000, altM: 120 },
    ];
    const fitPause = parseFitFile(buildFitRecords(pausePoints));

    const dLat400m = 400 / ((6371000 * Math.PI) / 180);
    const gpxPauseXml =
      `<gpx><trk><trkseg>` +
      pausePoints
        .map((p) => {
          const lat = 31.0 + (p.distM / 400) * dLat400m;
          const timeIso = new Date((baseUnixSec + p.dtFromStartSec) * 1000).toISOString();
          return `<trkpt lat="${lat.toFixed(7)}" lon="121.0"><ele>${p.altM}</ele><time>${timeIso}</time></trkpt>`;
        })
        .join('') +
      `</trkseg></trk></gpx>`;
    const gpxPause = parseGpxFile(gpxPauseXml);

    expect(fitPause.elevationGainM).toBe(28);
    expect(gpxPause.elevationGainM).toBe(28);
    expect(fitPause.splits.map((s) => s.elevationGainM)).toEqual([18, 10]);
    expect(gpxPause.splits.map((s) => s.elevationGainM)).toEqual([18, 10]);
    expect(fitPause.splits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)).toBe(28);
    expect(gpxPause.splits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)).toBe(28);
  });

  it('skips timeless records inside timed FIT tracks without bridging pauses or desyncing splits, while preserving timeless-only tracks', () => {
    const baseUnixSec = Date.parse('2026-11-05T08:00:00Z') / 1000;
    const baseFitSec = baseUnixSec - FIT_EPOCH_UNIX_SEC;
    const encodeAltRaw = (altM: number) => Math.round((altM + 500) * 5);

    const buildFitWithOptionalTs = (
      points: ReadonlyArray<{ dtFromStartSec?: number; distM: number; altM: number }>,
      sessionDurationMs?: number
    ): Uint8Array => {
      const fb = new FitBuilder();
      if (sessionDurationMs !== undefined) {
        fb.addDefinition(1, 18, [
          { num: 5, size: 1, baseType: 0x00 },
          { num: 8, size: 4, baseType: 0x86 },
        ]);
        fb.addData(1, [
          { num: 5, size: 1, baseType: 0x00, value: 1 },
          { num: 8, size: 4, baseType: 0x86, value: sessionDurationMs },
        ]);
      }
      fb.addDefinition(0, 20, [
        { num: 253, size: 4, baseType: 0x86 },
        { num: 5, size: 4, baseType: 0x86 },
        { num: 2, size: 2, baseType: 0x84 },
      ]);
      for (const p of points) {
        fb.addData(0, [
          {
            num: 253,
            size: 4,
            baseType: 0x86,
            value: p.dtFromStartSec === undefined ? 0xffffffff : baseFitSec + p.dtFromStartSec,
          },
          { num: 5, size: 4, baseType: 0x86, value: Math.round(p.distM * 100) },
          { num: 2, size: 2, baseType: 0x84, value: encodeAltRaw(p.altM) },
        ]);
      }
      return fb.build();
    };

    // 1. Pause with timeless intermediate record: [t=0/10m/0m, t=90/18m/300m, NO-TS/50m/300m, t=690/100m/300m, t=750/110m/600m]
    const pauseWithTimeless = parseFitFile(
      buildFitWithOptionalTs([
        { dtFromStartSec: 0, distM: 0, altM: 10 },
        { dtFromStartSec: 90, distM: 300, altM: 18 },
        { distM: 300, altM: 50 },
        { dtFromStartSec: 690, distM: 300, altM: 100 },
        { dtFromStartSec: 750, distM: 600, altM: 110 },
      ])
    );
    expect(pauseWithTimeless.elevationGainM).toBe(18);
    expect(pauseWithTimeless.splits.map((s) => s.elevationGainM)).toEqual([18]);
    expect(pauseWithTimeless.durationSec).toBe(150);
    expect(pauseWithTimeless.durationMin).toBe(2.5);
    expect(pauseWithTimeless.distanceM).toBe(600);

    // 2. Non-pause timeless intermediate record (Case O): dt=150s <= 300s
    const caseOFit = parseFitFile(
      buildFitWithOptionalTs([
        { dtFromStartSec: 0, distM: 0, altM: 10 },
        { dtFromStartSec: 90, distM: 300, altM: 20 },
        { distM: 300, altM: 40 },
        { dtFromStartSec: 240, distM: 600, altM: 40 },
        { dtFromStartSec: 360, distM: 900, altM: 55 },
      ])
    );
    expect(caseOFit.elevationGainM).toBe(45);
    expect(caseOFit.splits.map((s) => s.elevationGainM)).toEqual([45]);
    expect(
      caseOFit.splits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)
    ).toBe(caseOFit.elevationGainM);
    expect(caseOFit.durationSec).toBe(360);
    expect(caseOFit.distanceM).toBe(900);

    // 3. Leading timeless records before first timed record do not poison elevation anchor
    const leadingTimeless = parseFitFile(
      buildFitWithOptionalTs([
        { distM: 0, altM: 5 },
        { distM: 0, altM: 50 },
        { dtFromStartSec: 0, distM: 0, altM: 10 },
        { dtFromStartSec: 90, distM: 300, altM: 20 },
      ])
    );
    expect(leadingTimeless.elevationGainM).toBe(10);
    expect(leadingTimeless.splits.map((s) => s.elevationGainM)).toEqual([10]);

    // 4. All-timeless track with session duration continues to parse cleanly
    const timelessOnly = parseFitFile(
      buildFitWithOptionalTs(
        [
          { distM: 0, altM: 10 },
          { distM: 300, altM: 25 },
          { distM: 600, altM: 40 },
        ],
        180_000
      )
    );
    expect(timelessOnly.durationSec).toBe(180);
    expect(timelessOnly.distanceM).toBe(600);
    expect(timelessOnly.elevationGainM).toBe(30);
    expect(timelessOnly.trackPoints).toHaveLength(3);
  });

  it('T5-8/9: excludes skipped timeless and backward out-of-order FIT records from distanceM, maxHr, avgCadence, and routePolyline', () => {
    const startFit = unixToFit('2026-11-05T08:00:00Z');
    const fb = new FitBuilder();
    fb.addDefinition(1, 18, [
      { num: 5, size: 1, baseType: 0x00 }, // sport = running (1)
      { num: 8, size: 4, baseType: 0x86 }, // total_timer_time
      { num: 9, size: 4, baseType: 0x86 }, // total_distance = 0 (unset -> use records)
    ]);
    fb.addData(1, [
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x86, value: 240_000 },
      { num: 9, size: 4, baseType: 0x86, value: 0 },
    ]);
    fb.addDefinition(0, 20, [
      { num: 253, size: 4, baseType: 0x86 }, // timestamp
      { num: 0, size: 4, baseType: 0x85 },   // position_lat (semicircles)
      { num: 1, size: 4, baseType: 0x85 },   // position_long
      { num: 5, size: 4, baseType: 0x86 },   // distance (cm)
      { num: 3, size: 1, baseType: 0x02 },   // heart_rate
      { num: 4, size: 1, baseType: 0x02 },   // cadence
    ]);
    const semi = (deg: number) => Math.round((deg * 2 ** 31) / 180);
    // Valid point 1: t=0, d=0, hr=140, cad=85 (doubled -> 170)
    fb.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit },
      { num: 0, size: 4, baseType: 0x85, value: semi(31.0) },
      { num: 1, size: 4, baseType: 0x85, value: semi(121.0) },
      { num: 5, size: 4, baseType: 0x86, value: 0 },
      { num: 3, size: 1, baseType: 0x02, value: 140 },
      { num: 4, size: 1, baseType: 0x02, value: 85 },
    ]);
    // Valid point 2: t=120, d=600m, hr=150, cad=85
    fb.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 120 },
      { num: 0, size: 4, baseType: 0x85, value: semi(31.005) },
      { num: 1, size: 4, baseType: 0x85, value: semi(121.0) },
      { num: 5, size: 4, baseType: 0x86, value: 60_000 },
      { num: 3, size: 1, baseType: 0x02, value: 150 },
      { num: 4, size: 1, baseType: 0x02, value: 85 },
    ]);
    // Skipped timeless bogus point: hr=220, cad=120, bogus lat/lon
    fb.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: 0xffffffff },
      { num: 0, size: 4, baseType: 0x85, value: semi(40.0) },
      { num: 1, size: 4, baseType: 0x85, value: semi(130.0) },
      { num: 5, size: 4, baseType: 0x86, value: 999_900 },
      { num: 3, size: 1, baseType: 0x02, value: 220 },
      { num: 4, size: 1, baseType: 0x02, value: 120 },
    ]);
    // Backward out-of-order point (t=60 < 120): bogus d=5000m, hr=215, cad=115, bogus lat/lon
    fb.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 60 },
      { num: 0, size: 4, baseType: 0x85, value: semi(35.0) },
      { num: 1, size: 4, baseType: 0x85, value: semi(125.0) },
      { num: 5, size: 4, baseType: 0x86, value: 500_000 },
      { num: 3, size: 1, baseType: 0x02, value: 215 },
      { num: 4, size: 1, baseType: 0x02, value: 115 },
    ]);
    // Valid point 3: t=240, d=1200m, hr=155, cad=85
    fb.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 240 },
      { num: 0, size: 4, baseType: 0x85, value: semi(31.01) },
      { num: 1, size: 4, baseType: 0x85, value: semi(121.0) },
      { num: 5, size: 4, baseType: 0x86, value: 120_000 },
      { num: 3, size: 1, baseType: 0x02, value: 155 },
      { num: 4, size: 1, baseType: 0x02, value: 85 },
    ]);

    const parsed = parseFitFile(fb.build());
    expect(parsed.distanceM).toBe(1200);
    expect(parsed.splits.reduce((s, sp) => s + sp.distanceM, 0)).toBe(1200);
    expect(parsed.maxHr).toBe(155);
    expect(parsed.avgCadence).toBe(170);
    const decodedRoute = decodePolyline(parsed.routePolyline ?? '');
    expect(decodedRoute.length).toBeGreaterThanOrEqual(2);
    expect(decodedRoute.every((pt) => pt.lat < 32 && pt.lon < 122)).toBe(true);
    expect(parsed.trackPoints).toHaveLength(3);
    expect(parsed.trackPoints.map((pt) => pt.elapsedSec)).toEqual([0, 120, 240]);
    expect(parsed.trackPoints.map((pt) => pt.distanceM)).toEqual([0, 600, 1200]);
    expect(parsed.trackPoints.map((pt) => pt.hr)).toEqual([140, 150, 155]);

    // 20:00 (1200s) 5K run with skipped timeless & backward t=600 records must NOT emit a phantom 10:00 (600s) 5K PR
    const fb5k = new FitBuilder();
    fb5k.addDefinition(1, 18, [
      { num: 5, size: 1, baseType: 0x00 },
      { num: 8, size: 4, baseType: 0x86 },
      { num: 9, size: 4, baseType: 0x86 },
    ]);
    fb5k.addData(1, [
      { num: 5, size: 1, baseType: 0x00, value: 1 },
      { num: 8, size: 4, baseType: 0x86, value: 1_200_000 },
      { num: 9, size: 4, baseType: 0x86, value: 500_000 },
    ]);
    fb5k.addDefinition(0, 20, [
      { num: 253, size: 4, baseType: 0x86 },
      { num: 5, size: 4, baseType: 0x86 },
      { num: 3, size: 1, baseType: 0x02 },
    ]);
    fb5k.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit },
      { num: 5, size: 4, baseType: 0x86, value: 0 },
      { num: 3, size: 1, baseType: 0x02, value: 150 },
    ]);
    fb5k.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 1200 },
      { num: 5, size: 4, baseType: 0x86, value: 500_000 },
      { num: 3, size: 1, baseType: 0x02, value: 165 },
    ]);
    // Skipped timeless & backward t=600 (would share cumTrackDistM=5000m -> phantom 10:00 5K if pushed)
    fb5k.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: 0xffffffff },
      { num: 5, size: 4, baseType: 0x86, value: 500_000 },
      { num: 3, size: 1, baseType: 0x02, value: 210 },
    ]);
    fb5k.addData(0, [
      { num: 253, size: 4, baseType: 0x86, value: startFit + 600 },
      { num: 5, size: 4, baseType: 0x86, value: 500_000 },
      { num: 3, size: 1, baseType: 0x02, value: 205 },
    ]);
    const parsed5k = parseFitFile(fb5k.build());
    expect(parsed5k.trackPoints.map((pt) => pt.elapsedSec)).toEqual([0, 1200]);
    expect(
      detectCardioPRs(
        {
          sportSubtype: 'run',
          durationMin: parsed5k.durationMin,
          durationSec: parsed5k.durationSec,
          distanceM: parsed5k.distanceM,
          trackPoints: parsed5k.trackPoints,
        },
        { cardio5kSec: 900 }
      )
    ).toEqual([]);
    const freshPrs = detectCardioPRs({
      sportSubtype: 'run',
      durationMin: parsed5k.durationMin,
      durationSec: parsed5k.durationSec,
      distanceM: parsed5k.distanceM,
      trackPoints: parsed5k.trackPoints,
    });
    expect(freshPrs.find((p) => p.recordType === 'cardio_5k')?.value).toBe(1200);
  });
});

