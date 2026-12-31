import { describe, expect, it } from 'vitest';
import { CardioSplitSchema } from '@forgestride/shared-types';
import {
  buildCardioSplits,
  ElevationGainTracker,
} from '../parsers/cardio-parser-utils';
import {
  decodePolyline,
  encodePolyline,
  haversineDistanceMeters,
  isValidGeoPoint,
  sha256Hex,
  simplifyTrackDouglasPeucker,
  utf8Decode,
  utf8Encode,
} from '../index';

describe('pure-TS FIPS 180-4 SHA-256 and RFC 3629 UTF-8', () => {
  it('matches all 14 NIST, padding-boundary, multibyte, lone-surrogate, 1MB, and subarray vectors', () => {
    const vectors: Array<[string, string | Uint8Array, string]> = [
      ['empty', '', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
      ['abc', 'abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
      ['55B', 'a'.repeat(55), '9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318'],
      ['56B', 'a'.repeat(56), 'b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a'],
      ['63B', 'a'.repeat(63), '7d3e74a05d7db15bce4ad9ec0658ea98e3f06eeecf16b4c6fff2da457ddc2f34'],
      ['64B', 'a'.repeat(64), 'ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb'],
      [
        'FIPS 448-bit',
        'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
        '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
      ],
      [
        'FIPS 112B',
        'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
        'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
      ],
      ['CJK 3B', '铁步', '8596a324aabb77f796476dafa0033a40292c4dbb3b920ad33f0cb804ac84490a'],
      ['Emoji+CJK', '🏃铁步', 'fcaa5a98f16deeaefee5e9979db8d737ad8c6bd6f9cf2c4dc8953fe9c4f07729'],
      ['1MB', 'a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
      ['lone high surrogate', '\uD800', '83d544ccc223c057d2bf80d3f2a32982c32c3c0db8e2674820da5064783fb097'],
      ['lone low surrogate', '\uDC00', '83d544ccc223c057d2bf80d3f2a32982c32c3c0db8e2674820da5064783fb097'],
      [
        'subarray offset>0',
        new Uint8Array([0, 1, 97, 98, 99, 2]).subarray(2, 5),
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      ],
    ];

    for (const [label, input, expected] of vectors) {
      expect(sha256Hex(input), label).toBe(expected);
    }
  });

  it('does not mutate input Uint8Array and enforces strict RFC 3629 UTF-8 encode/decode', () => {
    const raw = new Uint8Array([97, 98, 99]);
    const copy = new Uint8Array(raw);
    sha256Hex(raw);
    expect(raw).toEqual(copy);

    expect(Array.from(utf8Encode('\uD800'))).toEqual([0xef, 0xbf, 0xbd]);
    expect(Array.from(utf8Encode('\uDC00'))).toEqual([0xef, 0xbf, 0xbd]);
    expect(utf8Decode(utf8Encode('ForgeStride 铁步 🏃'))).toBe('ForgeStride 铁步 🏃');
    // Overlong 2-byte encoding of '/' and UTF-16 surrogate bytes rejected as U+FFFD
    expect(utf8Decode(new Uint8Array([0xc0, 0xaf]))).toBe('\uFFFD\uFFFD');
    expect(utf8Decode(new Uint8Array([0xed, 0xa0, 0x80]))).toBe('\uFFFD\uFFFD\uFFFD');
  });
});

describe('polyline hardening and Haversine distance', () => {
  it('computes accurate Haversine distances across equator, antimeridian, and antipodes', () => {
    const oneDegLat = haversineDistanceMeters({ lat: 0, lon: 0 }, { lat: 1, lon: 0 });
    expect(oneDegLat).toBeGreaterThan(111000);
    expect(oneDegLat).toBeLessThan(111400);

    const antimeridian = haversineDistanceMeters(
      { lat: 0, lon: 179.99 },
      { lat: 0, lon: -179.99 }
    );
    expect(antimeridian).toBeGreaterThan(2200);
    expect(antimeridian).toBeLessThan(2250);

    const antipodal = haversineDistanceMeters({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
    expect(Number.isFinite(antipodal)).toBe(true);
    expect(antipodal).toBeGreaterThan(20_000_000);
  });

  it('handles 15k-point tracks iteratively without stack overflow and keeps worst-case 300-pt zigzag < 4KB', () => {
    const sawtooth = Array.from({ length: 15_000 }, (_, i) => ({
      lat: 31.2 + i * 0.00001,
      lon: 121.4 + (i % 2 === 0 ? 0 : 0.0002),
    }));
    const simplified = simplifyTrackDouglasPeucker(sawtooth, 8, 300);
    expect(simplified.length).toBeLessThanOrEqual(300);
    expect(simplified.length).toBeGreaterThanOrEqual(2);

    const zigzag = Array.from({ length: 300 }, (_, i) => ({
      lat: i % 2 === 0 ? -89.99999 : 89.99999,
      lon: i % 2 === 0 ? -179.99999 : 179.99999,
    }));
    const encoded = encodePolyline(zigzag);
    expect(encoded.length).toBeLessThan(4096);
  });

  it('filters invalid coords, handles maxPoints < 2, antimeridian DP, and truncated decodePolyline', () => {
    expect(isValidGeoPoint({ lat: Number.NaN, lon: 0 })).toBe(false);
    expect(isValidGeoPoint({ lat: 91, lon: 0 })).toBe(false);
    expect(isValidGeoPoint({ lat: 0, lon: 181 })).toBe(false);

    const mixed = [
      { lat: 31.2304, lon: 121.4737 },
      { lat: Number.NaN, lon: 121.474 },
      { lat: 20000, lon: 0 },
      { lat: Number.POSITIVE_INFINITY, lon: 0 },
      { lat: 31.2314, lon: 121.4747 },
    ];
    const encoded = encodePolyline(mixed);
    const decoded = decodePolyline(encoded);
    expect(decoded).toHaveLength(2);
    expect(decoded[0]?.lat).toBeCloseTo(31.2304, 5);
    expect(decoded[1]?.lat).toBeCloseTo(31.2314, 5);

    // maxPoints < 2
    expect(simplifyTrackDouglasPeucker(mixed, 8, 0)).toEqual([]);
    expect(simplifyTrackDouglasPeucker(mixed, 8, 1)).toHaveLength(1);

    // Antimeridian collinear simplification keeps only endpoints
    const crossing = [
      { lat: 0, lon: 179.99 },
      { lat: 0, lon: 180 },
      { lat: 0, lon: -179.99 },
    ];
    expect(simplifyTrackDouglasPeucker(crossing, 8, 300)).toHaveLength(2);

    // Truncated stream with lat only must NOT emit bogus { lat, lon: 0 }
    expect(decodePolyline('_p~iF')).toEqual([]);
    expect(decodePolyline('')).toEqual([]);

    // M3 iter-2: fractional / NaN / +/-Infinity maxPoints handling
    const sample10 = Array.from({ length: 10 }, (_, i) => ({
      lat: 31 + i * 0.001,
      lon: 121 + (i % 2) * 0.001,
    }));
    expect(simplifyTrackDouglasPeucker(sample10, 8, 0.5)).toEqual([]);
    expect(simplifyTrackDouglasPeucker(sample10, 8, 1.5)).toHaveLength(1);
    expect(simplifyTrackDouglasPeucker(sample10, 8, 1.9)).toHaveLength(1);
    expect(simplifyTrackDouglasPeucker(sample10, 8, Number.NaN)).toEqual([]);
    expect(simplifyTrackDouglasPeucker(sample10, 8, Number.NEGATIVE_INFINITY)).toEqual([]);
    expect(simplifyTrackDouglasPeucker(sample10, 8, Number.POSITIVE_INFINITY)).toHaveLength(10);

    // M3 iter-2: shift > 30 corrupt varints and OOB decoded coordinates rejected
    expect(decodePolyline('~~~~~~?~~~~~~?')).toEqual([]);
    expect(decodePolyline('~~~~~~~~~?')).toEqual([]);

    // M3 iter-3: shift === 30 with dropped high bits (0x1c) must NOT wrap to { lat: 0, lon: 0 }
    expect(decodePolyline('______C______C')).toEqual([]);
    expect(decodePolyline('______C?')).toEqual([]);

    // M3 gen2: shift === 30 rejects bits 1..4 (0x1e), preventing bit-31 wrap via 0x02/0x03
    expect(decodePolyline('~~~~~~B~~~~~~B')).toEqual([]);
    expect(decodePolyline('~~~~~~B?')).toEqual([]);
    expect(decodePolyline('}~~~~~B}~~~~~B')).toEqual([]);
    for (let byte = 0x02; byte <= 0x1f; byte++) {
      const ch = String.fromCharCode(63 + byte);
      expect(decodePolyline(`~~~~~~${ch}?`), `byte=0x${byte.toString(16)}`).toEqual([]);
      expect(decodePolyline(`~~~~~~${ch}~~~~~~${ch}`), `pair byte=0x${byte.toString(16)}`).toEqual(
        []
      );
    }

    // Valid full-globe coordinate range (including ±360° lon delta) round-trips accurately
    const fullGlobe = [
      { lat: -90, lon: -180 },
      { lat: 90, lon: 180 },
      { lat: -90, lon: -180 },
    ];
    expect(decodePolyline(encodePolyline(fullGlobe))).toEqual(fullGlobe);

    // M3 gen2 iter-2: reject all 7th bytes (0x00..0x3f) at shift === 30 and overlong trailing-zero chunks
    const overlongRepros = [
      '______?______?',
      '______??',
      '?______?',
      '`_____?`_____?',
      'a_____?a_____?',
      'b_____?b_____?',
      'larsf_??',
      '`egxh_??',
      'zuoec_??',
      '______@______@',
      '_?_?',
      '_____?_____?',
      '`____?`____?',
      'a____?a____?',
      '_______?_______?',
    ];
    for (const bad of overlongRepros) {
      expect(decodePolyline(bad), `overlong=${bad}`).toEqual([]);
    }
    expect(decodePolyline(encodePolyline([{ lat: 90, lon: 180 }]) + '______?______?')).toEqual([
      { lat: 90, lon: 180 },
    ]);
    for (let byte = 0x00; byte <= 0x3f; byte++) {
      const ch = String.fromCharCode(63 + byte);
      expect(decodePolyline(`______${ch}?`), `zero-prefix byte=0x${byte.toString(16)}`).toEqual([]);
      expect(
        decodePolyline(`______${ch}______${ch}`),
        `zero-prefix pair byte=0x${byte.toString(16)}`
      ).toEqual([]);
      expect(decodePolyline(`~~~~~~${ch}?`), `tilde-prefix byte=0x${byte.toString(16)}`).toEqual(
        []
      );
      expect(
        decodePolyline(`~~~~~~${ch}~~~~~~${ch}`),
        `tilde-prefix pair byte=0x${byte.toString(16)}`
      ).toEqual([]);
    }
    for (let k = 1; k <= 6; k++) {
      const chunk = `${'_'.repeat(k)}?`;
      expect(decodePolyline(`${chunk}${chunk}`), `shift=${k * 5}`).toEqual([]);
    }

    // Valid canonical zero, continuation-'_' (0x20), and full-globe round-trips remain intact
    const roundTripCases = [
      [{ lat: 0, lon: 0 }],
      [{ lat: 0, lon: 0 }, { lat: 0, lon: 0 }],
      [{ lat: 0, lon: 167.77216 }], // encodes lon with '_____@' (intermediate 0x20 chunks)
      [{ lat: -90, lon: -180 }, { lat: 90, lon: 180 }, { lat: -90, lon: -180 }],
    ];
    for (const track of roundTripCases) {
      expect(decodePolyline(encodePolyline(track))).toEqual(track);
    }
  });

  it('guards buildCardioSplits and ElevationGainTracker against Infinity elevation overflow', () => {
    const cases = [
      [{ distM: 1000, dtSec: 300, elevGainM: 1e308 }],
      [
        { distM: 500, dtSec: 150, elevGainM: 1e307 },
        { distM: 500, dtSec: 150, elevGainM: 1e307 },
      ],
      [
        { distM: 0, dtSec: 60, elevGainM: 1e308 },
        { distM: 1000, dtSec: 240, elevGainM: 0 },
      ],
    ];
    for (const steps of cases) {
      const splits = buildCardioSplits(steps);
      expect(splits).toHaveLength(1);
      expect(Number.isFinite(splits[0]?.elevationGainM)).toBe(true);
      expect(CardioSplitSchema.safeParse(splits[0]).success).toBe(true);
    }

    const t1 = new ElevationGainTracker();
    expect(t1.push(-1e308)).toBe(0);
    expect(t1.push(1e308)).toBe(0);
    expect(t1.getTotalGainM()).toBe(0);

    const t2 = new ElevationGainTracker();
    expect(t2.push(-1e307)).toBe(0);
    expect(t2.push(1e307)).toBe(0);
    expect(t2.getTotalGainM()).toBe(0);
  });
});
