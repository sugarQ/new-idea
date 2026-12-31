import { describe, expect, it } from 'vitest';
import {
  CardioSessionInputSchema,
  CardioSplitSchema,
  IsoTimestampSchema,
  type SportSubtype,
} from '@forgestride/shared-types';
import {
  buildCardioSplits,
  clampTitle,
} from '../parsers/cardio-parser-utils';
import {
  GpxParseError,
  mapSportHintToSubtype,
  normalizeIsoTimestamp,
  parseGpxFile,
  sha256Hex,
} from '../index';

describe('GPX timestamp normalization and bilingual sport mapping', () => {
  it('normalizes compact TZ offsets and rejects invalid calendar dates and offsets', () => {
    expect(normalizeIsoTimestamp('2026-11-05T16:00:00+0800')?.iso).toBe(
      '2026-11-05T16:00:00+08:00'
    );
    expect(normalizeIsoTimestamp('2026-11-05T16:00:00-0530')?.iso).toBe(
      '2026-11-05T16:00:00-05:30'
    );
    expect(normalizeIsoTimestamp('2026-11-05T16:00:00+08')?.iso).toBe(
      '2026-11-05T16:00:00+08:00'
    );
    expect(normalizeIsoTimestamp('2026-11-05T16:00:00z')?.iso).toBe(
      '2026-11-05T16:00:00Z'
    );
    expect(normalizeIsoTimestamp('2026-11-05T16:00:00')?.iso).toBe(
      '2026-11-05T16:00:00Z'
    );
    expect(normalizeIsoTimestamp('2024-02-29T12:00:00Z')).not.toBeNull();

    expect(normalizeIsoTimestamp('2026-02-30T10:00:00Z')).toBeNull();
    expect(normalizeIsoTimestamp('2025-02-29T10:00:00Z')).toBeNull();
    expect(normalizeIsoTimestamp('2026-11-05T10:00:00+2500')).toBeNull();
  });

  it('handles M3 gen2 regressions: strict whitespace rejection when allowCompactOffset=false and years 0000-0099 Zod v4 parity', () => {
    const paddedInputs = [
      ' 2026-03-02T08:00:00Z',
      '2026-03-02T08:00:00Z ',
      '\t2026-03-02T08:00:00Z',
      '2026-03-02T08:00:00Z\n',
      '\u00A02026-03-02T08:00:00Z',
    ];
    for (const raw of paddedInputs) {
      expect(
        normalizeIsoTimestamp(raw, { requireTimezone: true, allowCompactOffset: false }),
        `strict reject ${JSON.stringify(raw)}`
      ).toBeNull();
      expect(IsoTimestampSchema.safeParse(raw).success, `zod reject ${JSON.stringify(raw)}`).toBe(
        false
      );
      // Default / allowCompactOffset=true retains trimming for XML/text inputs
      expect(normalizeIsoTimestamp(raw)?.iso, `default trim ${JSON.stringify(raw)}`).toBe(
        '2026-03-02T08:00:00Z'
      );
    }

    // GPX <time> with surrounding XML whitespace still parses cleanly
    const paddedGpx = parseGpxFile(
      '<gpx><trk><trkseg>' +
        '<trkpt lat="31.0" lon="121.0"><time>\n  2026-11-05T16:00:00Z  \n</time></trkpt>' +
        '<trkpt lat="31.001" lon="121.0"><time>\t2026-11-05T16:01:00Z </time></trkpt>' +
        '</trkseg></trk></gpx>'
    );
    expect(paddedGpx.startedAt).toBe('2026-11-05T16:00:00Z');
    expect(paddedGpx.endedAt).toBe('2026-11-05T16:01:00Z');

    // Years 0000-0099 validate without Date.UTC +1900 shift and match Zod v4
    const validLowYears: Array<[string, number]> = [
      ['0000-02-29T00:00:00Z', 0],
      ['0024-02-29T00:00:00Z', 24],
      ['0050-06-01T12:00:00Z', 50],
    ];
    for (const [iso, expectedYear] of validLowYears) {
      const parsed = normalizeIsoTimestamp(iso, {
        requireTimezone: true,
        allowCompactOffset: false,
      });
      expect(parsed, iso).not.toBeNull();
      expect(new Date(parsed!.ms).getUTCFullYear(), iso).toBe(expectedYear);
      expect(IsoTimestampSchema.safeParse(iso).success, `zod accept ${iso}`).toBe(true);
    }

    for (const invalidIso of ['0025-02-29T00:00:00Z', '0100-02-29T00:00:00Z']) {
      expect(
        normalizeIsoTimestamp(invalidIso, { requireTimezone: true, allowCompactOffset: false }),
        invalidIso
      ).toBeNull();
      expect(IsoTimestampSchema.safeParse(invalidIso).success, `zod reject ${invalidIso}`).toBe(
        false
      );
    }
  });

  it('maps ZH and EN hints to all 10 SPORT_SUBTYPES', () => {
    const cases: Array<[string, SportSubtype]> = [
      ['morning_run', 'run'],
      ['晨跑', 'run'],
      ['trail_running', 'trail_run'],
      ['越野跑', 'trail_run'],
      ['爬坡走', 'incline_walk'],
      ['HYROX', 'hyrox'],
      ['椭圆机', 'elliptical'],
      ['游泳', 'swim'],
      ['划船', 'row'],
      ['骑行', 'cycle'],
      ['徒步', 'hike'],
      ['unrecognized_activity', 'other'],
      // Compound cycling hints must win over generic 越野 / 爬坡
      ['越野骑行', 'cycle'],
      ['越野山地车', 'cycle'],
      ['山地车', 'cycle'],
      ['爬坡骑行', 'cycle'],
      ['公路车', 'cycle'],
      ['动感单车', 'cycle'],
    ];
    for (const [hint, expected] of cases) {
      expect(mapSportHintToSubtype(hint), hint).toBe(expected);
    }
  });
});

describe('pure-TS GPX 1.1 parser', () => {
  it('parses Garmin gpxtpx, Coros ns3, bare hr, compact TZ, single-pass entities, comments, and passes Zod', () => {
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<!-- <!DOCTYPE safe-comment-ignored> -->
<gpx version="1.1" creator="ForgeStride Test" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <metadata><name>Fallback &amp;lt;Name&amp;gt;</name></metadata>
  <trk>
    <name>上海 &amp;lt;晨跑&amp;gt; &#x5929;</name>
    <type>running</type>
    <trkseg>
      <trkpt lon='121.4737' lat='31.2304'>
        <ele>10.0</ele>
        <time>2026-11-05T16:00:00+0800</time>
        <extensions>
          <gpxtpx:TrackPointExtension>
            <gpxtpx:atemp>21.5</gpxtpx:atemp>
            <gpxtpx:hr>152</gpxtpx:hr>
            <gpxtpx:cad>89</gpxtpx:cad>
          </gpxtpx:TrackPointExtension>
        </extensions>
      </trkpt>
      <trkpt lat="31.2394" lon="121.4737">
        <ele>11.5</ele>
        <time>2026-11-05T16:05:00+0800</time>
        <extensions><ns3:TrackPointExtension><ns3:hr>158</ns3:hr><ns3:cad>91</ns3:cad></ns3:TrackPointExtension></extensions>
      </trkpt>
      <trkpt lat="31.2394" lon="121.4737">
        <ele>9.5</ele>
        <time>2026-11-05T16:05:00+0800</time>
        <extensions><hr>160</hr></extensions>
      </trkpt>
      <trkpt lat="31.2484" lon="121.4737">
        <ele>10.0</ele>
        <time>2026-11-05T16:09:30+0800</time>
        <extensions><hr>164</hr></extensions>
      </trkpt>
    </trkseg>
    <trkseg />
  </trk>
</gpx>`;

    const parsed = parseGpxFile(gpx, { hrRest: 58, hrMax: 192 });
    expect(parsed.source).toBe('gpx_file');
    expect(parsed.externalId).toBe(sha256Hex(gpx));
    expect(parsed.creator).toBe('ForgeStride Test');
    // Single-pass entity decode MUST NOT double-unescape &amp;lt; to <
    expect(parsed.title).toBe('上海 &lt;晨跑&gt; 天');
    expect(parsed.sportSubtype).toBe('run');
    expect(parsed.startedAt).toBe('2026-11-05T16:00:00+08:00');
    expect(parsed.endedAt).toBe('2026-11-05T16:09:30+08:00');
    // ±1.5m jitter around 10m stays inside 3.0m hysteresis deadband -> 0m gain!
    expect(parsed.elevationGainM).toBe(0);
    // Running cadence heuristic: mean(89, 91) = 90 <= 120 -> doubled to 180 spm
    expect(parsed.avgCadence).toBe(180);
    expect(parsed.distanceM).toBeGreaterThan(1900);
    expect(parsed.splits.length).toBeGreaterThanOrEqual(2);
    parsed.splits.forEach((s) => expect(CardioSplitSchema.safeParse(s).success).toBe(true));
    expect(parsed.hrZonesSec).toBeDefined();
    expect(parsed.routePolyline).toBeDefined();
    expect(IsoTimestampSchema.safeParse(parsed.startedAt).success).toBe(true);
    expect(IsoTimestampSchema.safeParse(parsed.endedAt).success).toBe(true);
    expect(
      CardioSessionInputSchema.safeParse({ ...parsed, clientId: 'gpx-1' }).success
    ).toBe(true);
  });

  it('isolates multi-trkseg and >300s pause gaps, tracks steady elevation climb, and handles self-closing trkpt', () => {
    const gpx = `<gpx>
      <trk>
        <type>trail_running</type>
        <trkseg>
          <trkpt lat="31.0" lon="121.0"><ele>100</ele><time>2026-11-05T08:00:00Z</time></trkpt>
          <trkpt lat="31.001" lon="121.0"><ele>150</ele><time>2026-11-05T08:01:00Z</time></trkpt>
          <trkpt lat="31.05" lon="121.0"><ele>200</ele><time>2026-11-05T08:11:00Z</time></trkpt>
          <trkpt lat="31.051" lon="121.0"><ele>250</ele><time>2026-11-05T08:12:00Z</time></trkpt>
        </trkseg>
        <trkseg>
          <trkpt lat="32.0" lon="122.0"><ele>10</ele><time>2026-11-05T08:20:00Z</time></trkpt>
          <trkpt lat="32.0" lon="122.0" />
        </trkseg>
      </trk>
    </gpx>`;

    const parsed = parseGpxFile(gpx);
    expect(parsed.sportSubtype).toBe('trail_run');
    // Only the two 60s segments count (120s); neither the 10-min pause nor the jump to seg2 is bridged!
    expect(parsed.durationSec).toBe(120);
    expect(parsed.elevationGainM).toBe(100);
    expect(parsed.distanceM).toBeLessThan(300);
  });

  it('rejects XXE declarations, deep nesting, empty/non-GPX/malformed XML, missing/invalid timestamps, and zero duration', () => {
    expect(() => parseGpxFile('')).toThrowError(GpxParseError);
    expect(() => parseGpxFile('   ')).toThrowError(GpxParseError);
    expect(() =>
      parseGpxFile('<!DOCTYPE gpx [<!ENTITY xxe "boom">]><gpx></gpx>')
    ).toThrowError(GpxParseError);
    expect(() =>
      parseGpxFile('<!ENTITY xxe "boom"><gpx></gpx>')
    ).toThrowError(GpxParseError);
    expect(() => parseGpxFile('<html><body>nope</body></html>')).toThrowError(GpxParseError);
    expect(() => parseGpxFile('<gpx><trk><trkseg></gpx>')).toThrowError(GpxParseError);
    expect(() => parseGpxFile('<gpx><trk></trk></gpx>')).toThrowError(GpxParseError);

    // Route-only GPX without <time>
    expect(() =>
      parseGpxFile('<gpx><trk><trkseg><trkpt lat="31" lon="121"/></trkseg></trk></gpx>')
    ).toThrowError(GpxParseError);

    // Invalid calendar date in <time>
    expect(() =>
      parseGpxFile(
        '<gpx><trk><trkseg><trkpt lat="31" lon="121"><time>2026-02-30T10:00:00Z</time></trkpt></trkseg></trk></gpx>'
      )
    ).toThrowError(GpxParseError);

    // Single point -> zero moving duration
    expect(() =>
      parseGpxFile(
        '<gpx><trk><trkseg><trkpt lat="31" lon="121"><time>2026-11-05T10:00:00Z</time></trkpt></trkseg></trk></gpx>'
      )
    ).toThrowError(GpxParseError);

    // Depth > 64
    const open = '<a>'.repeat(70);
    const close = '</a>'.repeat(70);
    expect(() => parseGpxFile(`<gpx>${open}${close}</gpx>`)).toThrowError(GpxParseError);
  });

  it('handles M3 iter-2 regressions: strict coords, CDATA literals, sub-30ms durationMin, nested extensions, non-monotonic time, trailing text, attr spacing, nested child text, buildCardioSplits, and clampTitle surrogates', () => {
    // 1. Blank / whitespace / hex / overflowing lat & lon must NOT coerce to (0, 0)
    expect(() =>
      parseGpxFile(
        '<gpx><trk><trkseg>' +
          '<trkpt lat="" lon=""><time>2026-06-01T08:00:00Z</time></trkpt>' +
          '<trkpt lat="   " lon="   "><time>2026-06-01T08:01:00Z</time></trkpt>' +
          '<trkpt lat="0x1F" lon="0x79"><time>2026-06-01T08:02:00Z</time></trkpt>' +
          '<trkpt lat="1e999" lon="121.0"><time>2026-06-01T08:03:00Z</time></trkpt>' +
          '</trkseg></trk></gpx>'
      )
    ).toThrowError(GpxParseError);

    // 2. CDATA entities stay literal; mixed normal text still decodes once
    const cdata = parseGpxFile(
      '<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk>' +
        '<name><![CDATA[A &amp; B &lt;script&gt;]]></name>' +
        '<trkseg>' +
        '<trkpt lat="31.200" lon="121.400"><ele>100<x>200</x></ele><time>2026-06-01T08:00:00Z</time>' +
        '<extensions><custom><extensions><foo>1</foo></extensions></custom><gpxtpx:hr>162</gpxtpx:hr></extensions></trkpt>' +
        '<trkpt lat="31.201" lon="121.401"><time>2026-06-01T08:01:00Z</time></trkpt>' +
        '</trkseg></trk></gpx>'
    );
    expect(cdata.title).toBe('A &amp; B &lt;script&gt;');
    // Nested <extensions> must NOT prematurely drop gpxtpx:hr
    expect(cdata.trackPoints[0]?.hr).toBe(162);
    // Nested <x>200</x> inside <ele> must NOT concatenate into 100200
    expect(cdata.trackPoints[0]?.elevationM).toBe(100);

    // 3. Sub-30ms duration keeps durationMin > 0 and satisfies CardioSessionInputSchema
    const tiny = parseGpxFile(
      '<gpx><trk><trkseg>' +
        '<trkpt lat="31.0" lon="121.0"><time>2026-11-05T08:00:00.000Z</time></trkpt>' +
        '<trkpt lat="31.0001" lon="121.0"><time>2026-11-05T08:00:00.020Z</time></trkpt>' +
        '</trkseg></trk></gpx>'
    );
    expect(tiny.durationSec).toBe(0.02);
    expect(tiny.durationMin).toBeGreaterThan(0);
    expect(CardioSessionInputSchema.safeParse({ ...tiny, clientId: 'tiny' }).success).toBe(true);

    // 4. Non-monotonic timestamps (T=0, T=10, T=5, T=15) must NOT double-count beyond wall clock (15s)
    const nonMono = parseGpxFile(
      '<gpx><trk><trkseg>' +
        '<trkpt lat="31.0000" lon="121.0"><time>2026-11-05T08:00:00Z</time></trkpt>' +
        '<trkpt lat="31.0005" lon="121.0"><time>2026-11-05T08:00:10Z</time></trkpt>' +
        '<trkpt lat="31.0002" lon="121.0"><time>2026-11-05T08:00:05Z</time></trkpt>' +
        '<trkpt lat="31.0010" lon="121.0"><time>2026-11-05T08:00:15Z</time></trkpt>' +
        '</trkseg></trk></gpx>'
    );
    expect(nonMono.durationSec).toBe(15);

    // 5. Trailing non-whitespace after </gpx> and missing whitespace between attributes rejected
    expect(() =>
      parseGpxFile(
        '<gpx><trk><trkseg>' +
          '<trkpt lat="31.0" lon="121.0"><time>2026-11-05T08:00:00Z</time></trkpt>' +
          '<trkpt lat="31.001" lon="121.0"><time>2026-11-05T08:01:00Z</time></trkpt>' +
          '</trkseg></trk></gpx>GARBAGE'
      )
    ).toThrowError(GpxParseError);
    expect(() =>
      parseGpxFile(
        '<gpx><trk><trkseg>' +
          '<trkpt lat="31.0"lon="121.0"><time>2026-11-05T08:00:00Z</time></trkpt>' +
          '<trkpt lat="31.001" lon="121.0"><time>2026-11-05T08:01:00Z</time></trkpt>' +
          '</trkseg></trk></gpx>'
      )
    ).toThrowError(GpxParseError);

    // 6. GPX 333km teleport in 1s must NOT emit zero-duration/zero-pace schema-invalid splits
    const teleport = parseGpxFile(
      '<gpx><trk><trkseg>' +
        '<trkpt lat="31.200" lon="121.400"><time>2026-06-01T08:00:00Z</time></trkpt>' +
        '<trkpt lat="34.200" lon="121.400"><time>2026-06-01T08:00:01Z</time></trkpt>' +
        '</trkseg></trk></gpx>'
    );
    expect(teleport.splits).toEqual([]);
    expect(
      CardioSessionInputSchema.safeParse({ ...teleport, clientId: 'tp' }).success
    ).toBe(true);

    // 7. buildCardioSplits terminates immediately on dtSec=0, subnormal 1e-320, and zero-rounding splits
    expect(buildCardioSplits([{ distM: 1500, dtSec: 0 }])).toEqual([]);
    expect(buildCardioSplits([{ distM: 5000, dtSec: 1e-320 }])).toEqual([]);
    expect(buildCardioSplits([{ distM: 5000, dtSec: 0.01, hr: 150, elevGainM: 0 }])).toEqual([]);

    // 8. clampTitle never leaves a dangling UTF-16 high surrogate at index 119
    const clamped = clampTitle('a' + '🏃'.repeat(70), 'fallback');
    const tail = clamped.charCodeAt(clamped.length - 1);
    expect(tail >= 0xd800 && tail <= 0xdbff).toBe(false);
    expect(clamped.length).toBe(119);
  });

  it('handles M3 iter-3 regressions: ReDoS coord rejection, hex ele/hr/cad rejection, nested child text stop, and extreme elevation overflow', () => {
    // 1. ReDoS guard: 50,000-digit invalid coord rejects in < 50ms
    const redosInput =
      `<gpx><trk><trkseg>` +
      `<trkpt lat="${'1'.repeat(50_000)}x" lon="121.0"><time>2026-11-05T08:00:00Z</time></trkpt>` +
      `</trkseg></trk></gpx>`;
    const t0 = performance.now();
    let caught: unknown;
    try {
      parseGpxFile(redosInput);
    } catch (err) {
      caught = err;
    }
    expect(performance.now() - t0).toBeLessThan(50);
    expect(caught).toBeInstanceOf(GpxParseError);
    expect((caught as GpxParseError).code).toBe('NO_TRACK_POINTS');

    // 2. Hex literals in <ele>, <hr>, <cad> rejected; nested child does not concatenate trailing digits
    const strictNum = parseGpxFile(
      `<gpx><trk><trkseg>` +
        `<trkpt lat="31.0" lon="121.0">` +
        `<ele>0x10</ele><time>2026-11-05T08:00:00Z</time>` +
        `<extensions><gpxtpx:hr>0x96</gpxtpx:hr><gpxtpx:cad>0xB4</gpxtpx:cad></extensions>` +
        `</trkpt>` +
        `<trkpt lat="31.001" lon="121.0">` +
        `<ele>10<foo>999</foo>5</ele><time>2026-11-05T08:01:00Z</time>` +
        `</trkpt>` +
        `</trkseg></trk></gpx>`
    );
    expect(strictNum.trackPoints[0]?.elevationM).toBeUndefined();
    expect(strictNum.trackPoints[0]?.hr).toBeUndefined();
    expect(strictNum.trackPoints[0]?.cadence).toBeUndefined();
    expect(strictNum.trackPoints[1]?.elevationM).toBe(10);

    // 3. Extreme elevation jumps (-1e307->1e307 and -1e308->1e308) stay finite and Zod-valid
    for (const bound of ['1e307', '1e308']) {
      const parsed = parseGpxFile(
        `<gpx><trk><trkseg>` +
          `<trkpt lat="31.0" lon="121.0"><ele>-${bound}</ele><time>2026-11-05T08:00:00Z</time></trkpt>` +
          `<trkpt lat="31.01" lon="121.0"><ele>${bound}</ele><time>2026-11-05T08:05:00Z</time></trkpt>` +
          `</trkseg></trk></gpx>`
      );
      expect(Number.isFinite(parsed.elevationGainM)).toBe(true);
      expect(parsed.elevationGainM).toBe(0);
      parsed.splits.forEach((s) => expect(CardioSplitSchema.safeParse(s).success).toBe(true));
      expect(
        CardioSessionInputSchema.safeParse({ ...parsed, clientId: `gpx-${bound}` }).success
      ).toBe(true);
    }
  });

  it('preserves elevationGainM across split boundaries in buildCardioSplits and parseGpxFile', () => {
    // 1. Single split boundary crossing: [900m/+5m, 400m/+12m] -> km1=8, km2=9 (sum 17)
    const twoSplits = buildCardioSplits([
      { distM: 900, dtSec: 270, elevGainM: 5 },
      { distM: 400, dtSec: 120, elevGainM: 12 },
    ]);
    expect(twoSplits.map((s) => s.elevationGainM)).toEqual([8, 9]);
    expect(twoSplits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)).toBe(17);

    // 2. Multi-split boundary crossing: [900m/+5m, 1600m/+16m] -> km1=6, km2=10, km3=5 (sum 21)
    const threeSplits = buildCardioSplits([
      { distM: 900, dtSec: 270, elevGainM: 5 },
      { distM: 1600, dtSec: 480, elevGainM: 16 },
    ]);
    expect(threeSplits.map((s) => s.elevationGainM)).toEqual([6, 10, 5]);
    expect(threeSplits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)).toBe(21);

    // 3. Flat track WITH explicit 0 elevation emits 0 (not null) across every split
    const flatWithElev = buildCardioSplits([
      { distM: 900, dtSec: 270, elevGainM: 0 },
      { distM: 1600, dtSec: 480, elevGainM: 0 },
    ]);
    expect(flatWithElev.map((s) => s.elevationGainM)).toEqual([0, 0, 0]);

    // 4. Track WITHOUT elevation data still emits null across every split
    const noElev = buildCardioSplits([
      { distM: 900, dtSec: 270 },
      { distM: 1600, dtSec: 480 },
    ]);
    expect(noElev.map((s) => s.elevationGainM)).toEqual([null, null, null]);

    // 5. Mixed step (first has elev, second omits elev): km1 retains 5, km2/km3 emit null
    const mixedElev = buildCardioSplits([
      { distM: 900, dtSec: 270, elevGainM: 5 },
      { distM: 1600, dtSec: 480 },
    ]);
    expect(mixedElev.map((s) => s.elevationGainM)).toEqual([5, null, null]);

    // 6. End-to-end parseGpxFile on [0m/10m, 600m/15m, 1200m/27m] -> activity=17, km1=13, km2=4
    const dLat600m = 600 / ((6371000 * Math.PI) / 180);
    const gpxXml =
      `<gpx><trk><trkseg>` +
      `<trkpt lat="31.0" lon="121.0"><ele>10</ele><time>2026-11-05T08:00:00Z</time></trkpt>` +
      `<trkpt lat="${(31.0 + dLat600m).toFixed(7)}" lon="121.0"><ele>15</ele><time>2026-11-05T08:03:00Z</time></trkpt>` +
      `<trkpt lat="${(31.0 + 2 * dLat600m).toFixed(7)}" lon="121.0"><ele>27</ele><time>2026-11-05T08:06:00Z</time></trkpt>` +
      `</trkseg></trk></gpx>`;
    const parsed = parseGpxFile(gpxXml);
    expect(parsed.elevationGainM).toBe(17);
    expect(parsed.splits.map((s) => s.elevationGainM)).toEqual([13, 4]);
    expect(parsed.splits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)).toBe(17);

    // 7. End-to-end parseGpxFile without <ele> tags emits undefined activity elev and null split elev
    const gpxNoEle =
      `<gpx><trk><trkseg>` +
      `<trkpt lat="31.0" lon="121.0"><time>2026-11-05T08:00:00Z</time></trkpt>` +
      `<trkpt lat="${(31.0 + dLat600m).toFixed(7)}" lon="121.0"><time>2026-11-05T08:03:00Z</time></trkpt>` +
      `<trkpt lat="${(31.0 + 2 * dLat600m).toFixed(7)}" lon="121.0"><time>2026-11-05T08:06:00Z</time></trkpt>` +
      `</trkseg></trk></gpx>`;
    const parsedNoEle = parseGpxFile(gpxNoEle);
    expect(parsedNoEle.elevationGainM).toBeUndefined();
    expect(parsedNoEle.splits.map((s) => s.elevationGainM)).toEqual([null, null]);
  });

  it('skips timeless trkpt entries inside timed GPX tracks without erasing pause gaps or desyncing splits', () => {
    const baseUnixSec = Date.parse('2026-11-05T08:00:00Z') / 1000;
    const dLatPerMeter = 1 / ((6371000 * Math.PI) / 180);
    const buildGpx = (
      points: ReadonlyArray<{ dtFromStartSec?: number; distM: number; altM: number }>
    ): string =>
      `<gpx><trk><trkseg>` +
      points
        .map((p) => {
          const lat = 31.0 + p.distM * dLatPerMeter;
          const timeTag =
            p.dtFromStartSec === undefined
              ? ''
              : `<time>${new Date((baseUnixSec + p.dtFromStartSec) * 1000).toISOString()}</time>`;
          return `<trkpt lat="${lat.toFixed(7)}" lon="121.0"><ele>${p.altM}</ele>${timeTag}</trkpt>`;
        })
        .join('') +
      `</trkseg></trk></gpx>`;

    // 1. Pause with timeless intermediate point: [t=0/10m/0m, t=90/18m/300m, NO-TS/50m/300m, t=690/100m/300m, t=750/110m/600m]
    const pauseWithTimeless = parseGpxFile(
      buildGpx([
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
    expect(pauseWithTimeless.distanceM).toBeCloseTo(600, 1);

    // 2. Non-pause timeless intermediate point (Case O): dt=150s <= 300s
    const caseOGpx = parseGpxFile(
      buildGpx([
        { dtFromStartSec: 0, distM: 0, altM: 10 },
        { dtFromStartSec: 90, distM: 300, altM: 20 },
        { distM: 300, altM: 40 },
        { dtFromStartSec: 240, distM: 600, altM: 40 },
        { dtFromStartSec: 360, distM: 900, altM: 55 },
      ])
    );
    expect(caseOGpx.elevationGainM).toBe(45);
    expect(caseOGpx.splits.map((s) => s.elevationGainM)).toEqual([45]);
    expect(
      caseOGpx.splits.reduce((sum, s) => sum + (s.elevationGainM ?? 0), 0)
    ).toBe(caseOGpx.elevationGainM);
    expect(caseOGpx.durationSec).toBe(360);
    expect(caseOGpx.distanceM).toBeCloseTo(900, 1);

    // 3. Leading timeless points before first timed point do not poison elevation anchor
    const leadingTimeless = parseGpxFile(
      buildGpx([
        { distM: 0, altM: 5 },
        { distM: 0, altM: 50 },
        { dtFromStartSec: 0, distM: 0, altM: 10 },
        { dtFromStartSec: 90, distM: 300, altM: 20 },
      ])
    );
    expect(leadingTimeless.elevationGainM).toBe(10);
    expect(leadingTimeless.splits.map((s) => s.elevationGainM)).toEqual([10]);

    // 4. All-timeless GPX track still rejects with INVALID_TIMESTAMPS
    let caught: unknown;
    try {
      parseGpxFile(
        buildGpx([
          { distM: 0, altM: 10 },
          { distM: 300, altM: 25 },
        ])
      );
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(GpxParseError);
    expect((caught as GpxParseError).code).toBe('INVALID_TIMESTAMPS');
  });

  it('T5-9: excludes skipped timeless and backward out-of-order GPX trackpoints from maxHr, avgCadence, and trackPoints', () => {
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="test" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
  <trk><name>Run</name><type>running</type><trkseg>
    <trkpt lat="31.0000" lon="121.0000">
      <time>2026-11-05T08:00:00Z</time>
      <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>140</gpxtpx:hr><gpxtpx:cad>85</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
    </trkpt>
    <trkpt lat="31.0050" lon="121.0000">
      <time>2026-11-05T08:02:00Z</time>
      <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>150</gpxtpx:hr><gpxtpx:cad>85</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
    </trkpt>
    <trkpt lat="40.0000" lon="130.0000">
      <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>225</gpxtpx:hr><gpxtpx:cad>120</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
    </trkpt>
    <trkpt lat="35.0000" lon="125.0000">
      <time>2026-11-05T08:01:00Z</time>
      <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>218</gpxtpx:hr><gpxtpx:cad>115</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
    </trkpt>
    <trkpt lat="31.0100" lon="121.0000">
      <time>2026-11-05T08:04:00Z</time>
      <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>155</gpxtpx:hr><gpxtpx:cad>85</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions>
    </trkpt>
  </trkseg></trk>
</gpx>`;

    const parsed = parseGpxFile(gpx);
    expect(parsed.maxHr).toBe(155);
    expect(parsed.avgCadence).toBe(170);
    expect(parsed.trackPoints).toHaveLength(3);
    expect(parsed.trackPoints.every((tp) => tp.lat !== undefined && tp.lat < 32)).toBe(true);
  });
});

