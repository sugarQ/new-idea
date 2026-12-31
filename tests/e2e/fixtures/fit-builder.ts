import type { SyntheticTrackPoint } from './gps-tracks';

export const FIT_EPOCH_UNIX_SEC = 631_065_600; // 1989-12-31T00:00:00Z
export const FIT_HEADER_SIZE = 14;
export const FIT_PROTOCOL_V2 = 0x20;
export const FIT_PROFILE_VERSION = 2180;

const SEMICIRCLE_FACTOR = 2 ** 31 / 180;

const FIT_CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
] as const;

export function computeFitCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i] ?? 0;
    let tmp = FIT_CRC_TABLE[crc & 0x0f] ?? 0;
    crc = ((crc >> 4) & 0x0fff) ^ tmp ^ (FIT_CRC_TABLE[byte & 0x0f] ?? 0);
    tmp = FIT_CRC_TABLE[crc & 0x0f] ?? 0;
    crc = ((crc >> 4) & 0x0fff) ^ tmp ^ (FIT_CRC_TABLE[(byte >> 4) & 0x0f] ?? 0);
  }
  return crc & 0xffff;
}

export function degToSemicircles(deg: number): number {
  if (!Number.isFinite(deg) || deg < -180 || deg > 180) {
    throw new RangeError(`Latitude/longitude degree out of range [-180, 180]: ${deg}`);
  }
  return Math.max(-0x80000000, Math.min(0x7fffffff, Math.round(deg * SEMICIRCLE_FACTOR)));
}

function sanitizeFitHr(hr?: number): number {
  if (hr === undefined) {
    return 0xff;
  }
  if (!Number.isFinite(hr) || hr < 0 || hr > 254) {
    throw new RangeError(`FIT heart rate must be finite in [0, 254] (0xFF reserved for invalid): ${hr}`);
  }
  return Math.round(hr);
}

export function semicirclesToDeg(semicircles: number): number {
  return semicircles / SEMICIRCLE_FACTOR;
}

export function unixMsToFitTimestamp(unixMs: number): number {
  return Math.floor(unixMs / 1000) - FIT_EPOCH_UNIX_SEC;
}

export type FitSportName = 'generic' | 'running' | 'cycling' | 'swimming' | 'walking' | 'rowing' | 'hiking';

export const FIT_SPORT_ENUM: Record<FitSportName, number> = {
  generic: 0,
  running: 1,
  cycling: 2,
  swimming: 5,
  walking: 11,
  rowing: 15,
  hiking: 17,
};

interface FieldDef {
  defNum: number;
  size: number;
  baseType: number;
}

class ByteWriter {
  private readonly buf: number[] = [];

  u8(v: number): void {
    this.buf.push(v & 0xff);
  }

  u16LE(v: number): void {
    const x = v & 0xffff;
    this.buf.push(x & 0xff, (x >> 8) & 0xff);
  }

  u32LE(v: number): void {
    const x = v >>> 0;
    this.buf.push(x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >> 24) & 0xff);
  }

  i32LE(v: number): void {
    this.u32LE(v | 0);
  }

  bytes(arr: ReadonlyArray<number> | Uint8Array): void {
    for (let i = 0; i < arr.length; i++) {
      this.buf.push((arr[i] ?? 0) & 0xff);
    }
  }

  toUint8Array(): Uint8Array {
    return Uint8Array.from(this.buf);
  }
}

function writeDefinition(
  w: ByteWriter,
  localMsgNum: number,
  globalMsgNum: number,
  fields: ReadonlyArray<FieldDef>
): void {
  w.u8(0x40 | (localMsgNum & 0x0f));
  w.u8(0x00); // reserved
  w.u8(0x00); // little-endian
  w.u16LE(globalMsgNum);
  w.u8(fields.length);
  for (const f of fields) {
    w.u8(f.defNum);
    w.u8(f.size);
    w.u8(f.baseType);
  }
}

export interface FitActivityOptions {
  sport?: FitSportName;
  subSport?: number;
  startTimeIso: string;
  durationSec: number;
  distanceM: number;
  ascentM?: number;
  calories?: number;
  avgHr?: number;
  maxHr?: number;
  records: ReadonlyArray<SyntheticTrackPoint>;
  includeHr?: boolean;
  includeGps?: boolean;
  serialNumber?: number;
  manufacturer?: number;
  product?: number;
  numLaps?: number;
}

export function buildFitActivity(opts: FitActivityOptions): Uint8Array {
  const includeHr = opts.includeHr ?? true;
  const includeGps = opts.includeGps ?? true;
  const startUnixMs = Date.parse(opts.startTimeIso);
  if (!Number.isFinite(startUnixMs)) {
    throw new RangeError(`Invalid FIT startTimeIso: "${opts.startTimeIso}"`);
  }
  const startFitTs = unixMsToFitTimestamp(startUnixMs);
  if (startFitTs < 0 || startFitTs > 0xffffffff) {
    throw new RangeError(
      `FIT startTimeIso "${opts.startTimeIso}" out of uint32 FIT range (1989-12-31T00:00:00Z..2126-02-06T06:28:15.000Z)`
    );
  }
  if (
    !Number.isFinite(opts.durationSec) ||
    opts.durationSec < 0 ||
    opts.durationSec > 4_294_967.295 ||
    Math.round(opts.durationSec * 1000) > 0xffffffff
  ) {
    throw new RangeError(
      `FIT durationSec must be finite in [0, 4294967.295]: ${opts.durationSec}`
    );
  }
  if (
    !Number.isFinite(opts.distanceM) ||
    opts.distanceM < 0 ||
    opts.distanceM > 42_949_672.95 ||
    Math.round(opts.distanceM * 100) > 0xffffffff
  ) {
    throw new RangeError(
      `FIT distanceM must be finite in [0, 42949672.95]: ${opts.distanceM}`
    );
  }
  const endFitTs = startFitTs + Math.round(opts.durationSec);
  if (!Number.isFinite(endFitTs) || endFitTs > 0xffffffff) {
    throw new RangeError(
      `FIT end timestamp overflows uint32 (startTimeIso="${opts.startTimeIso}", durationSec=${opts.durationSec})`
    );
  }
  const sportCode = FIT_SPORT_ENUM[opts.sport ?? 'running'];
  const subSportCode = opts.subSport ?? 0;
  if (!Number.isInteger(subSportCode) || subSportCode < 0 || subSportCode > 0xff) {
    throw new RangeError(`FIT subSport must be an integer in [0, 255]: ${subSportCode}`);
  }
  const manufacturer = opts.manufacturer ?? 1;
  if (!Number.isInteger(manufacturer) || manufacturer < 0 || manufacturer > 0xffff) {
    throw new RangeError(`FIT manufacturer must be an integer in [0, 65535]: ${manufacturer}`);
  }
  const product = opts.product ?? 3415;
  if (!Number.isInteger(product) || product < 0 || product > 0xffff) {
    throw new RangeError(`FIT product must be an integer in [0, 65535]: ${product}`);
  }
  const serialNumber = opts.serialNumber ?? 987654321;
  if (!Number.isInteger(serialNumber) || serialNumber < 0 || serialNumber > 0xffffffff) {
    throw new RangeError(
      `FIT serialNumber must be an integer in [0, 4294967295]: ${serialNumber}`
    );
  }

  const hrValues = opts.records.map((r) => r.hr).filter((v): v is number => typeof v === 'number');
  for (const hr of hrValues) {
    sanitizeFitHr(hr);
  }
  const computedAvgHr =
    opts.avgHr !== undefined
      ? sanitizeFitHr(opts.avgHr)
      : hrValues.length > 0
        ? sanitizeFitHr(Math.round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length))
        : 0xff;
  const computedMaxHr =
    opts.maxHr !== undefined
      ? sanitizeFitHr(opts.maxHr)
      : hrValues.length > 0
        ? sanitizeFitHr(Math.max(...hrValues))
        : 0xff;
  const rawAscentM = opts.ascentM ?? 0;
  if (!Number.isFinite(rawAscentM) || rawAscentM < 0 || rawAscentM > 0xfffe) {
    throw new RangeError(`FIT ascentM must be finite in [0, 65534]: ${rawAscentM}`);
  }
  const ascentM = Math.round(rawAscentM);
  const rawCalories = opts.calories ?? 420;
  if (!Number.isFinite(rawCalories) || rawCalories < 0 || rawCalories > 0xfffe) {
    throw new RangeError(
      `FIT calories must be finite in [0, 65534] (0xFFFF reserved for invalid): ${rawCalories}`
    );
  }
  const calories = Math.round(rawCalories);
  const rawNumLaps = opts.numLaps ?? 1;
  if (!Number.isInteger(rawNumLaps) || rawNumLaps < 1 || rawNumLaps > 0xffff) {
    throw new RangeError(`FIT numLaps must be an integer in [1, 65535]: ${opts.numLaps}`);
  }
  const numLaps = rawNumLaps;

  const body = new ByteWriter();

  // Local 0 -> file_id (global 0)
  const fileIdFields: FieldDef[] = [
    { defNum: 0, size: 1, baseType: 0x00 }, // type (4 = activity)
    { defNum: 1, size: 2, baseType: 0x84 }, // manufacturer (1 = garmin)
    { defNum: 2, size: 2, baseType: 0x84 }, // product
    { defNum: 3, size: 4, baseType: 0x86 }, // serial_number
    { defNum: 4, size: 4, baseType: 0x86 }, // time_created
  ];
  writeDefinition(body, 0, 0, fileIdFields);
  body.u8(0); // data header local 0
  body.u8(4); // activity
  body.u16LE(manufacturer);
  body.u16LE(product);
  body.u32LE(serialNumber);
  body.u32LE(startFitTs);

  // Local 1 -> record (global 20)
  const recordFields: FieldDef[] = [{ defNum: 253, size: 4, baseType: 0x86 }]; // timestamp
  if (includeGps) {
    recordFields.push(
      { defNum: 0, size: 4, baseType: 0x85 }, // position_lat
      { defNum: 1, size: 4, baseType: 0x85 } // position_long
    );
  }
  recordFields.push({ defNum: 2, size: 2, baseType: 0x84 }); // altitude (scale 5, offset 500)
  if (includeHr) {
    recordFields.push({ defNum: 3, size: 1, baseType: 0x02 }); // heart_rate
  }
  recordFields.push(
    { defNum: 4, size: 1, baseType: 0x02 }, // cadence
    { defNum: 5, size: 4, baseType: 0x86 } // distance (scale 100)
  );
  writeDefinition(body, 1, 20, recordFields);

  for (const rec of opts.records) {
    if (!Number.isFinite(rec.timeOffsetSec)) {
      throw new RangeError(`FIT record timeOffsetSec must be finite: ${rec.timeOffsetSec}`);
    }
    const recFitTs = startFitTs + Math.round(rec.timeOffsetSec);
    if (!Number.isFinite(recFitTs) || recFitTs < 0 || recFitTs > 0xffffffff) {
      throw new RangeError(
        `FIT record timestamp out of uint32 range (startTimeIso="${opts.startTimeIso}", timeOffsetSec=${rec.timeOffsetSec})`
      );
    }
    if (!Number.isFinite(rec.elevationM)) {
      throw new RangeError(`FIT record elevationM must be finite: ${rec.elevationM}`);
    }
    const altRaw = Math.round((rec.elevationM + 500) * 5);
    if (altRaw < 0 || altRaw > 0xfffe) {
      throw new RangeError(
        `FIT record elevationM out of encoded uint16 range [-500, 12606.8]: ${rec.elevationM}`
      );
    }
    if (
      !Number.isFinite(rec.cumulativeDistanceM) ||
      rec.cumulativeDistanceM < 0 ||
      rec.cumulativeDistanceM > 42_949_672.95 ||
      Math.round(rec.cumulativeDistanceM * 100) > 0xffffffff
    ) {
      throw new RangeError(
        `FIT record cumulativeDistanceM must be finite in [0, 42949672.95]: ${rec.cumulativeDistanceM}`
      );
    }
    body.u8(1); // data header local 1
    body.u32LE(recFitTs);
    if (includeGps) {
      body.i32LE(degToSemicircles(rec.lat));
      body.i32LE(degToSemicircles(rec.lon));
    }
    body.u16LE(altRaw);
    if (includeHr) {
      body.u8(sanitizeFitHr(rec.hr));
    }
    if (rec.cadence !== undefined) {
      if (!Number.isFinite(rec.cadence) || rec.cadence < 0 || rec.cadence > 254) {
        throw new RangeError(
          `FIT cadence must be finite in [0, 254] (0xFF reserved for invalid): ${rec.cadence}`
        );
      }
      body.u8(Math.round(rec.cadence));
    } else {
      body.u8(0xff);
    }
    body.u32LE(Math.round(rec.cumulativeDistanceM * 100));
  }

  // Local 2 -> lap (global 19) — NOTE Garmin FIT SDK offset by 1 vs session for HR & ascent!
  const lapFields: FieldDef[] = [
    { defNum: 253, size: 4, baseType: 0x86 }, // timestamp
    { defNum: 2, size: 4, baseType: 0x86 }, // start_time
    { defNum: 7, size: 4, baseType: 0x86 }, // total_elapsed_time (*1000)
    { defNum: 8, size: 4, baseType: 0x86 }, // total_timer_time (*1000)
    { defNum: 9, size: 4, baseType: 0x86 }, // total_distance (*100)
    { defNum: 15, size: 1, baseType: 0x02 }, // avg_heart_rate (lap = 15)
    { defNum: 16, size: 1, baseType: 0x02 }, // max_heart_rate (lap = 16)
    { defNum: 21, size: 2, baseType: 0x84 }, // total_ascent (lap = 21)
  ];
  writeDefinition(body, 2, 19, lapFields);
  const totalDurationMs = Math.round(opts.durationSec * 1000);
  const totalDistanceCm = Math.round(opts.distanceM * 100);
  const baseDurMs = Math.floor(totalDurationMs / numLaps);
  const baseDistCm = Math.floor(totalDistanceCm / numLaps);
  const baseAscentM = Math.floor(ascentM / numLaps);
  let remainingDurMs = totalDurationMs;
  let remainingDistCm = totalDistanceCm;
  let remainingAscentM = ascentM;
  let lapStart = startFitTs;
  for (let i = 0; i < numLaps; i++) {
    const isLast = i === numLaps - 1;
    const lapDurMs = isLast ? remainingDurMs : baseDurMs;
    const lapDistCm = isLast ? remainingDistCm : baseDistCm;
    const lapAscent = isLast ? remainingAscentM : baseAscentM;
    remainingDurMs -= lapDurMs;
    remainingDistCm -= lapDistCm;
    remainingAscentM -= lapAscent;
    const lapEnd = isLast
      ? endFitTs
      : startFitTs + Math.round((opts.durationSec * (i + 1)) / numLaps);
    body.u8(2);
    body.u32LE(lapEnd);
    body.u32LE(lapStart);
    body.u32LE(lapDurMs);
    body.u32LE(lapDurMs);
    body.u32LE(lapDistCm);
    body.u8(includeHr ? computedAvgHr : 0xff);
    body.u8(includeHr ? computedMaxHr : 0xff);
    body.u16LE(lapAscent);
    lapStart = lapEnd;
  }

  // Local 3 -> session (global 18)
  const sessionFields: FieldDef[] = [
    { defNum: 253, size: 4, baseType: 0x86 }, // timestamp
    { defNum: 2, size: 4, baseType: 0x86 }, // start_time
    { defNum: 5, size: 1, baseType: 0x00 }, // sport
    { defNum: 6, size: 1, baseType: 0x00 }, // sub_sport
    { defNum: 7, size: 4, baseType: 0x86 }, // total_elapsed_time (*1000)
    { defNum: 8, size: 4, baseType: 0x86 }, // total_timer_time (*1000)
    { defNum: 9, size: 4, baseType: 0x86 }, // total_distance (*100)
    { defNum: 11, size: 2, baseType: 0x84 }, // total_calories
    { defNum: 16, size: 1, baseType: 0x02 }, // avg_heart_rate (session = 16)
    { defNum: 17, size: 1, baseType: 0x02 }, // max_heart_rate (session = 17)
    { defNum: 22, size: 2, baseType: 0x84 }, // total_ascent (session = 22)
  ];
  writeDefinition(body, 3, 18, sessionFields);
  body.u8(3);
  body.u32LE(endFitTs);
  body.u32LE(startFitTs);
  body.u8(sportCode);
  body.u8(subSportCode);
  body.u32LE(Math.round(opts.durationSec * 1000));
  body.u32LE(Math.round(opts.durationSec * 1000));
  body.u32LE(Math.round(opts.distanceM * 100));
  body.u16LE(calories);
  body.u8(includeHr ? computedAvgHr : 0xff);
  body.u8(includeHr ? computedMaxHr : 0xff);
  body.u16LE(ascentM);

  const dataBytes = body.toUint8Array();

  // Build 14-byte header
  const headerWriter = new ByteWriter();
  headerWriter.u8(FIT_HEADER_SIZE);
  headerWriter.u8(FIT_PROTOCOL_V2);
  headerWriter.u16LE(FIT_PROFILE_VERSION);
  headerWriter.u32LE(dataBytes.length);
  headerWriter.bytes([0x2e, 0x46, 0x49, 0x54]); // ".FIT"
  const headerPrefix = headerWriter.toUint8Array();
  const headerCrc = computeFitCrc16(headerPrefix);
  headerWriter.u16LE(headerCrc);
  const header14 = headerWriter.toUint8Array();

  // Trailing CRC over header + data (equals data-only CRC due to header CRC residual-zero property)
  const fileBody = new Uint8Array(header14.length + dataBytes.length + 2);
  fileBody.set(header14, 0);
  fileBody.set(dataBytes, header14.length);
  const fileCrc = computeFitCrc16(fileBody, 0, header14.length + dataBytes.length);
  fileBody[header14.length + dataBytes.length] = fileCrc & 0xff;
  fileBody[header14.length + dataBytes.length + 1] = (fileCrc >> 8) & 0xff;

  return fileBody;
}

export function buildCorruptFitBadMagic(validFit: Uint8Array): Uint8Array {
  const copy = new Uint8Array(validFit);
  copy[8] = 0x58; // 'X' instead of '.'
  copy[9] = 0x42; // 'B'
  copy[10] = 0x41; // 'A'
  copy[11] = 0x44; // 'D'
  // Recompute header CRC-16/ARC so magic is the SOLE defect (header & whole-file CRCs remain valid).
  const hCrc = computeFitCrc16(copy, 0, 12);
  copy[12] = hCrc & 0xff;
  copy[13] = (hCrc >> 8) & 0xff;
  return copy;
}

export function buildCorruptFitTruncatedHeader(): Uint8Array {
  return Uint8Array.from([14, FIT_PROTOCOL_V2, 0x84, 0x08, 0, 0, 0, 0, 0x2e, 0x46]);
}

export function buildCorruptFitBadHeaderCrc(validFit: Uint8Array): Uint8Array {
  const copy = new Uint8Array(validFit);
  copy[12] = (copy[12] ?? 0) ^ 0xff;
  return copy;
}

export function buildCorruptFitBadTrailingCrc(validFit: Uint8Array): Uint8Array {
  const copy = new Uint8Array(validFit);
  const last = copy.length - 1;
  copy[last] = (copy[last] ?? 0) ^ 0xff;
  return copy;
}

export function buildCorruptFitBadDataSize(validFit: Uint8Array): Uint8Array {
  const copy = new Uint8Array(validFit);
  // Set huge claimed dataSize exceeding actual buffer length
  copy[4] = 0xff;
  copy[5] = 0xff;
  copy[6] = 0x0f;
  copy[7] = 0x00;
  const hCrc = computeFitCrc16(copy, 0, 12);
  copy[12] = hCrc & 0xff;
  copy[13] = (hCrc >> 8) & 0xff;
  return copy;
}
