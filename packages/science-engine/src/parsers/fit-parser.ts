import type { SportSubtype } from '@forgestride/shared-types';
import { binHrSamplesIntoZones } from '../cardio';
import {
  buildBoundedHrSamples,
  buildBoundedPolyline,
  buildCardioSplits,
  type CardioSplitStep,
  clampElevationGainM,
  clampTitle,
  DEFAULT_ELEVATION_DEADBAND_M,
  ElevationGainTracker,
  hasPositiveHrZones,
  isRunningCadenceDoubledSport,
  isValidHrBpm,
  mapSportHintToSubtype,
  MAX_PAUSE_GAP_SEC,
  type ParsedCardioActivity,
  type ParsedTrackPoint,
  roundPositiveDurationMin,
  safeAddElevationGainM,
  sanitizeHrBounds,
  SPORT_DEFAULT_TITLE_ZH,
} from './cardio-parser-utils';
import { type GeoPoint, haversineDistanceMeters, isValidGeoPoint } from './polyline';
import { sha256Hex, utf8Decode } from './sha256';

export type FitParseErrorCode =
  | 'EMPTY_INPUT'
  | 'INVALID_HEADER_SIZE'
  | 'INVALID_MAGIC'
  | 'UNSUPPORTED_PROTOCOL'
  | 'TRUNCATED_FILE'
  | 'INVALID_HEADER_CRC'
  | 'INVALID_FILE_CRC'
  | 'INVALID_ARCHITECTURE'
  | 'UNKNOWN_LOCAL_MESSAGE'
  | 'NO_DATA_RECORDS'
  | 'INVALID_DURATION'
  | 'INVALID_TIMESTAMP'
  | 'TRAILING_DATA';

export class FitParseError extends Error {
  readonly code: FitParseErrorCode;

  constructor(code: FitParseErrorCode, message: string) {
    super(message);
    this.name = 'FitParseError';
    this.code = code;
  }
}

export interface ParseFitOptions {
  hrRest?: number;
  hrMax?: number;
  /** Default true. Validates header CRC (if 14B and non-zero) and file CRC-16. */
  validateCrc?: boolean;
  /** Default false. Rejects unexpected trailing bytes after the 2-byte file CRC. */
  allowTrailingBytes?: boolean;
  elevationDeadbandM?: number;
}

export interface FitFileIdInfo {
  type?: number;
  manufacturer?: number;
  product?: number;
  serialNumber?: number;
  timeCreatedIso?: string;
  productName?: string;
}

export interface ParsedFitActivity extends ParsedCardioActivity {
  source: 'fit_file';
  fileId?: FitFileIdInfo;
  lapCount: number;
  recordCount: number;
}

// FIT CRC-16 nibble lookup table (reflected polynomial 0xA001; index 11 is 0xB401).
const FIT_CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
] as const;

const FIT_EPOCH_UNIX_SEC = 631065600; // 1989-12-31T00:00:00Z
const SEMICIRCLE_TO_DEG = 180 / 2147483648;

export function fitCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i]!;
    let tmp = FIT_CRC_TABLE[crc & 0x0f]!;
    crc = ((crc >>> 4) & 0x0fff) ^ tmp ^ FIT_CRC_TABLE[byte & 0x0f]!;
    tmp = FIT_CRC_TABLE[crc & 0x0f]!;
    crc = ((crc >>> 4) & 0x0fff) ^ tmp ^ FIT_CRC_TABLE[(byte >>> 4) & 0x0f]!;
  }
  return crc & 0xffff;
}

const MIN_ISO_MS = Date.UTC(100, 0, 1); // 0100-01-01T00:00:00.000Z (4-digit year, no Date.UTC 1900 quirk)
const MAX_ISO_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

function epochMsToIso(ms: number): { iso: string; ms: number } | null {
  if (!Number.isFinite(ms) || ms < MIN_ISO_MS || ms > MAX_ISO_MS) return null;
  const date = new Date(ms);
  const time = date.getTime();
  if (!Number.isFinite(time) || time < MIN_ISO_MS || time > MAX_ISO_MS) return null;
  return { iso: date.toISOString(), ms: time };
}

function fitTimestampToIso(fitSec: number): { iso: string; ms: number } | null {
  if (!Number.isFinite(fitSec)) return null;
  return epochMsToIso((fitSec + FIT_EPOCH_UNIX_SEC) * 1000);
}

interface FitFieldDef {
  fieldDefNum: number;
  size: number;
  baseType: number;
}

interface FitLocalDef {
  globalMesgNum: number;
  isLE: boolean;
  fields: FitFieldDef[];
  devDataTotalBytes: number;
  totalDataBytes: number;
}

type FitFieldValue = number | string | undefined;

function readFitFieldValue(
  view: DataView,
  bytes: Uint8Array,
  offset: number,
  size: number,
  baseType: number,
  isLE: boolean
): FitFieldValue {
  switch (baseType) {
    case 0x00: // enum
    case 0x02: { // uint8
      if (size !== 1) return undefined;
      const v = view.getUint8(offset);
      return v === 0xff ? undefined : v;
    }
    case 0x01: { // sint8
      if (size !== 1) return undefined;
      const v = view.getInt8(offset);
      return v === 0x7f ? undefined : v;
    }
    case 0x83: { // sint16
      if (size !== 2) return undefined;
      const v = view.getInt16(offset, isLE);
      return v === 0x7fff ? undefined : v;
    }
    case 0x84: { // uint16
      if (size !== 2) return undefined;
      const v = view.getUint16(offset, isLE);
      return v === 0xffff ? undefined : v;
    }
    case 0x85: { // sint32
      if (size !== 4) return undefined;
      const v = view.getInt32(offset, isLE);
      return v === 0x7fffffff ? undefined : v;
    }
    case 0x86: { // uint32
      if (size !== 4) return undefined;
      const v = view.getUint32(offset, isLE);
      return v === 0xffffffff ? undefined : v;
    }
    case 0x07: { // string (null-terminated UTF-8; 0xFF is padding and never valid UTF-8)
      let end = offset;
      const limit = offset + size;
      while (end < limit && bytes[end] !== 0x00 && bytes[end] !== 0xff) {
        end++;
      }
      if (end === offset) return undefined;
      return utf8Decode(bytes.subarray(offset, end));
    }
    case 0x88: { // float32
      if (size !== 4) return undefined;
      const bits = view.getUint32(offset, isLE);
      if (bits === 0xffffffff) return undefined;
      const v = view.getFloat32(offset, isLE);
      return Number.isFinite(v) ? v : undefined;
    }
    case 0x89: { // float64
      if (size !== 8) return undefined;
      const w0 = view.getUint32(offset, isLE);
      const w1 = view.getUint32(offset + 4, isLE);
      if (w0 === 0xffffffff && w1 === 0xffffffff) return undefined;
      const v = view.getFloat64(offset, isLE);
      return Number.isFinite(v) ? v : undefined;
    }
    case 0x0a: { // uint8z
      if (size !== 1) return undefined;
      const v = view.getUint8(offset);
      return v === 0x00 ? undefined : v;
    }
    case 0x8b: { // uint16z
      if (size !== 2) return undefined;
      const v = view.getUint16(offset, isLE);
      return v === 0x0000 ? undefined : v;
    }
    case 0x8c: { // uint32z
      if (size !== 4) return undefined;
      const v = view.getUint32(offset, isLE);
      return v === 0x00000000 ? undefined : v;
    }
    default:
      // byte arrays (0x0D), 64-bit ints (0x8E..0x90), or unknown base types
      return undefined;
  }
}

function asNumber(value: FitFieldValue): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asString(value: FitFieldValue): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function mapFitSportToSubtype(
  sport: number | undefined,
  subSport: number | undefined,
  nameHint?: string
): SportSubtype {
  const hintMapped = nameHint ? mapSportHintToSubtype(nameHint) : 'other';
  if (hintMapped === 'hyrox') {
    return 'hyrox';
  }

  switch (sport) {
    case 1: // running
      if (
        subSport === 3 ||
        ((subSport === undefined || subSport === 0) && hintMapped === 'trail_run')
      ) {
        return 'trail_run';
      }
      return 'run';
    case 2: // cycling
    case 21: // e_biking
      return 'cycle';
    case 4: // fitness_equipment
      if (subSport === 15) return 'elliptical';
      if (subSport === 14) return 'row';
      if (subSport === 16) return 'incline_walk';
      if (subSport === 1) return 'run';
      if (subSport === 5 || subSport === 6) return 'cycle';
      return hintMapped;
    case 5: // swimming
      return 'swim';
    case 11: // walking
      if (subSport === 1 || subSport === 16) return 'incline_walk';
      return hintMapped === 'incline_walk' ? 'incline_walk' : 'hike';
    case 15: // rowing
      return 'row';
    case 17: // hiking
    case 37: // mountaineering
      return 'hike';
    case 0: // generic
      if (subSport === 15) return 'elliptical';
      if (subSport === 14) return 'row';
      if (subSport === 17 || subSport === 18) return 'swim';
      if (subSport === 3) return 'trail_run';
      if (subSport === 16) return 'incline_walk';
      return hintMapped;
    case 10: // training
      return hintMapped;
    default:
      return hintMapped;
  }
}

interface RawSessionMesg {
  timestampSec?: number;
  startTimeSec?: number;
  sport?: number;
  subSport?: number;
  totalElapsedTimeSec?: number;
  totalTimerTimeSec?: number;
  totalDistanceM?: number;
  totalCaloriesKcal?: number;
  avgHr?: number;
  maxHr?: number;
  avgCadence?: number;
  avgFractionalCadence?: number;
  totalAscentM?: number;
  sportProfileName?: string;
}

interface RawLapMesg {
  timestampSec?: number;
  startTimeSec?: number;
  sport?: number;
  subSport?: number;
  totalElapsedTimeSec?: number;
  totalTimerTimeSec?: number;
  totalDistanceM?: number;
  totalCaloriesKcal?: number;
  avgHr?: number;
  maxHr?: number;
  avgCadence?: number;
  avgFractionalCadence?: number;
  totalAscentM?: number;
}

interface RawRecordMesg {
  timestampSec?: number;
  lat?: number;
  lon?: number;
  altitudeM?: number;
  hr?: number;
  cadence?: number;
  distanceM?: number;
  speedMps?: number;
}

export function parseFitFile(
  bytes: Uint8Array,
  options?: ParseFitOptions
): ParsedFitActivity {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw new FitParseError('EMPTY_INPUT', 'FIT input is empty');
  }
  if (bytes.byteLength < 14) {
    throw new FitParseError('TRUNCATED_FILE', 'FIT input shorter than minimum 14 bytes');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerSize = view.getUint8(0);
  if (headerSize !== 12 && headerSize !== 14) {
    throw new FitParseError(
      'INVALID_HEADER_SIZE',
      `Unsupported FIT header size: ${headerSize}`
    );
  }

  const protocolVersion = view.getUint8(1);
  const protocolMajor = protocolVersion >>> 4;
  if (protocolMajor !== 1 && protocolMajor !== 2) {
    throw new FitParseError(
      'UNSUPPORTED_PROTOCOL',
      `Unsupported FIT protocol major version: ${protocolMajor}`
    );
  }

  const dataSize = view.getUint32(4, true);
  if (dataSize === 0) {
    throw new FitParseError('NO_DATA_RECORDS', 'FIT file contains zero data bytes');
  }

  // Verify ASCII '.FIT' magic at bytes 8..11
  if (
    bytes[8] !== 0x2e ||
    bytes[9] !== 0x46 ||
    bytes[10] !== 0x49 ||
    bytes[11] !== 0x54
  ) {
    throw new FitParseError('INVALID_MAGIC', 'Missing .FIT magic header bytes');
  }

  const validateCrc = options?.validateCrc ?? true;
  if (validateCrc && headerSize === 14) {
    const headerCrc = view.getUint16(12, true);
    if (headerCrc !== 0 && headerCrc !== fitCrc16(bytes, 0, 12)) {
      throw new FitParseError('INVALID_HEADER_CRC', 'FIT header CRC-16 mismatch');
    }
  }

  const dataStart = headerSize;
  const dataEnd = headerSize + dataSize;
  if (dataEnd + 2 > bytes.byteLength) {
    throw new FitParseError('TRUNCATED_FILE', 'FIT file is truncated');
  }
  if (options?.allowTrailingBytes !== true && bytes.byteLength > dataEnd + 2) {
    throw new FitParseError('TRAILING_DATA', 'Unexpected trailing bytes after FIT CRC');
  }

  if (validateCrc) {
    const expectedFileCrc = view.getUint16(dataEnd, true);
    const actualFileCrc = fitCrc16(bytes, 0, dataEnd);
    if (expectedFileCrc !== actualFileCrc) {
      throw new FitParseError('INVALID_FILE_CRC', 'FIT file CRC-16 mismatch');
    }
  }

  const localDefs: Array<FitLocalDef | undefined> = new Array(16);
  let lastTimestamp: number | null = null;
  let fileId: FitFileIdInfo | undefined;
  let sportMesgName: string | undefined;
  let sportMesgSport: number | undefined;
  let sportMesgSubSport: number | undefined;
  const sessions: RawSessionMesg[] = [];
  const laps: RawLapMesg[] = [];
  const records: RawRecordMesg[] = [];

  let offset = dataStart;
  while (offset < dataEnd) {
    const recordHeader = bytes[offset++]!;
    const isCompressedTs = (recordHeader & 0x80) !== 0;

    if (!isCompressedTs && (recordHeader & 0x40) !== 0) {
      // Definition message
      const hasDevData = (recordHeader & 0x20) !== 0;
      const localMesgType = recordHeader & 0x0f;
      if (offset + 5 > dataEnd) {
        throw new FitParseError('TRUNCATED_FILE', 'Truncated FIT definition message');
      }
      const architecture = bytes[offset + 1]!;
      if (architecture !== 0 && architecture !== 1) {
        throw new FitParseError(
          'INVALID_ARCHITECTURE',
          `Invalid FIT architecture byte: ${architecture}`
        );
      }
      const isLE = architecture === 0;
      const globalMesgNum = view.getUint16(offset + 2, isLE);
      const numFields = bytes[offset + 4]!;
      offset += 5;

      if (offset + numFields * 3 > dataEnd) {
        throw new FitParseError('TRUNCATED_FILE', 'Truncated FIT field definitions');
      }

      const fields: FitFieldDef[] = [];
      let totalDataBytes = 0;
      for (let i = 0; i < numFields; i++) {
        const fieldDefNum = bytes[offset]!;
        const size = bytes[offset + 1]!;
        const baseType = bytes[offset + 2]!;
        fields.push({ fieldDefNum, size, baseType });
        totalDataBytes += size;
        offset += 3;
      }

      let devDataTotalBytes = 0;
      if (hasDevData) {
        if (offset + 1 > dataEnd) {
          throw new FitParseError('TRUNCATED_FILE', 'Truncated FIT developer field count');
        }
        const numDevFields = bytes[offset++]!;
        if (offset + numDevFields * 3 > dataEnd) {
          throw new FitParseError('TRUNCATED_FILE', 'Truncated FIT developer field definitions');
        }
        for (let i = 0; i < numDevFields; i++) {
          devDataTotalBytes += bytes[offset + 1]!;
          offset += 3;
        }
        totalDataBytes += devDataTotalBytes;
      }

      localDefs[localMesgType] = {
        globalMesgNum,
        isLE,
        fields,
        devDataTotalBytes,
        totalDataBytes,
      };
      continue;
    }

    // Data message (normal or compressed timestamp)
    let localMesgType: number;
    let compressedTs: number | undefined;
    if (isCompressedTs) {
      localMesgType = (recordHeader >>> 5) & 0x03;
      const timeOffset = recordHeader & 0x1f;
      if (lastTimestamp !== null) {
        const baseTs: number = lastTimestamp;
        const prev5: number = baseTs & 0x1f;
        lastTimestamp =
          timeOffset >= prev5
            ? (baseTs - prev5 + timeOffset) >>> 0
            : (baseTs - prev5 + 0x20 + timeOffset) >>> 0;
        compressedTs = lastTimestamp;
      }
    } else {
      localMesgType = recordHeader & 0x0f;
    }

    const def = localDefs[localMesgType];
    if (!def) {
      throw new FitParseError(
        'UNKNOWN_LOCAL_MESSAGE',
        `FIT data message references undefined local message ${localMesgType}`
      );
    }

    if (offset + def.totalDataBytes > dataEnd) {
      throw new FitParseError('TRUNCATED_FILE', 'Truncated FIT data message');
    }

    const gmn = def.globalMesgNum;
    if (gmn === 0 || gmn === 12 || gmn === 18 || gmn === 19 || gmn === 20) {
      let fieldOffset = offset;
      const fieldVals = new Map<number, FitFieldValue>();

      for (const f of def.fields) {
        const val = readFitFieldValue(
          view,
          bytes,
          fieldOffset,
          f.size,
          f.baseType,
          def.isLE
        );
        if (val !== undefined) {
          fieldVals.set(f.fieldDefNum, val);
        }
        fieldOffset += f.size;
      }

      const explicitTs = asNumber(fieldVals.get(253));
      if (
        explicitTs !== undefined &&
        Number.isInteger(explicitTs) &&
        explicitTs >= 0 &&
        explicitTs <= 0xffffffff
      ) {
        lastTimestamp = explicitTs >>> 0;
      }
      const mesgTs = explicitTs ?? compressedTs;

      if (gmn === 0) {
        const tc = asNumber(fieldVals.get(4));
        fileId = {
          type: asNumber(fieldVals.get(0)),
          manufacturer: asNumber(fieldVals.get(1)),
          product: asNumber(fieldVals.get(2)),
          serialNumber: asNumber(fieldVals.get(3)),
          timeCreatedIso: tc !== undefined ? fitTimestampToIso(tc)?.iso : undefined,
          productName: asString(fieldVals.get(8)),
        };
      } else if (gmn === 12) {
        sportMesgSport = asNumber(fieldVals.get(0)) ?? sportMesgSport;
        sportMesgSubSport = asNumber(fieldVals.get(1)) ?? sportMesgSubSport;
        sportMesgName = asString(fieldVals.get(3)) ?? sportMesgName;
      } else if (gmn === 18) {
        const elapsedMs = asNumber(fieldVals.get(7));
        const timerMs = asNumber(fieldVals.get(8));
        const distCm = asNumber(fieldVals.get(9));
        const ascent = asNumber(fieldVals.get(22));
        sessions.push({
          timestampSec: mesgTs,
          startTimeSec: asNumber(fieldVals.get(2)),
          sport: asNumber(fieldVals.get(5)),
          subSport: asNumber(fieldVals.get(6)),
          totalElapsedTimeSec: elapsedMs !== undefined ? elapsedMs / 1000 : undefined,
          totalTimerTimeSec: timerMs !== undefined ? timerMs / 1000 : undefined,
          totalDistanceM:
            distCm !== undefined && distCm >= 0 ? distCm / 100 : undefined,
          totalCaloriesKcal: asNumber(fieldVals.get(11)),
          avgHr: asNumber(fieldVals.get(16)),
          maxHr: asNumber(fieldVals.get(17)),
          avgCadence: asNumber(fieldVals.get(18)),
          avgFractionalCadence: asNumber(fieldVals.get(92)),
          totalAscentM: ascent,
          sportProfileName: asString(fieldVals.get(110)),
        });
      } else if (gmn === 19) {
        const elapsedMs = asNumber(fieldVals.get(7));
        const timerMs = asNumber(fieldVals.get(8));
        const distCm = asNumber(fieldVals.get(9));
        laps.push({
          timestampSec: mesgTs,
          startTimeSec: asNumber(fieldVals.get(2)),
          sport: asNumber(fieldVals.get(25)),
          subSport: asNumber(fieldVals.get(39)),
          totalElapsedTimeSec: elapsedMs !== undefined ? elapsedMs / 1000 : undefined,
          totalTimerTimeSec: timerMs !== undefined ? timerMs / 1000 : undefined,
          totalDistanceM:
            distCm !== undefined && distCm >= 0 ? distCm / 100 : undefined,
          totalCaloriesKcal: asNumber(fieldVals.get(11)),
          avgHr: asNumber(fieldVals.get(15)),
          maxHr: asNumber(fieldVals.get(16)),
          avgCadence: asNumber(fieldVals.get(17)),
          avgFractionalCadence: asNumber(fieldVals.get(80)),
          totalAscentM: asNumber(fieldVals.get(21)),
        });
      } else if (gmn === 20) {
        const latSemi = asNumber(fieldVals.get(0));
        const lonSemi = asNumber(fieldVals.get(1));
        const lat =
          latSemi !== undefined ? latSemi * SEMICIRCLE_TO_DEG : undefined;
        const lon =
          lonSemi !== undefined ? lonSemi * SEMICIRCLE_TO_DEG : undefined;
        const validCoord =
          lat !== undefined && lon !== undefined && isValidGeoPoint({ lat, lon });

        const enhAltRaw = asNumber(fieldVals.get(78));
        const altRaw = asNumber(fieldVals.get(2));
        const altitudeM =
          enhAltRaw !== undefined
            ? enhAltRaw / 5 - 500
            : altRaw !== undefined
              ? altRaw / 5 - 500
              : undefined;

        const enhSpeedRaw = asNumber(fieldVals.get(73));
        const speedRaw = asNumber(fieldVals.get(6));
        const speedMps =
          enhSpeedRaw !== undefined
            ? enhSpeedRaw / 1000
            : speedRaw !== undefined
              ? speedRaw / 1000
              : undefined;

        const hrRaw = asNumber(fieldVals.get(3));
        const cadBase = asNumber(fieldVals.get(4));
        const cadFrac = asNumber(fieldVals.get(53));
        const cadence =
          cadBase !== undefined
            ? cadBase + (cadFrac !== undefined ? cadFrac / 128 : 0)
            : undefined;
        const distCm = asNumber(fieldVals.get(5));

        records.push({
          timestampSec: mesgTs,
          lat: validCoord ? lat : undefined,
          lon: validCoord ? lon : undefined,
          altitudeM,
          hr: isValidHrBpm(hrRaw) ? hrRaw : undefined,
          cadence,
          distanceM:
            distCm !== undefined && distCm >= 0 ? distCm / 100 : undefined,
          speedMps,
        });
      }
    }

    offset += def.totalDataBytes;
  }

  // V1.0 parses the first valid activity session when multisport files contain multiple sessions.
  const primarySession = sessions[0];
  const firstLap = laps[0];

  const sportRaw =
    primarySession?.sport ?? firstLap?.sport ?? sportMesgSport;
  const subSportRaw =
    primarySession?.subSport ?? firstLap?.subSport ?? sportMesgSubSport;
  const sportNameHint = primarySession?.sportProfileName ?? sportMesgName;
  const sportSubtype = mapFitSportToSubtype(sportRaw, subSportRaw, sportNameHint);
  const doubleCadence = isRunningCadenceDoubledSport(sportSubtype);

  // Build track points, HR samples, split steps, elevation gain, and route points
  const elevTracker = new ElevationGainTracker(
    options?.elevationDeadbandM ?? DEFAULT_ELEVATION_DEADBAND_M
  );
  const routePoints: GeoPoint[] = [];
  const rawHrSamples: Array<{ hr: number; durationSec: number }> = [];
  const splitSteps: CardioSplitStep[] = [];
  const trackPoints: ParsedTrackPoint[] = [];

  let recordMovingDurSec = 0;
  let recordHaversineDistM = 0;
  let recordMaxDistM = 0;
  let recordHrWeighted = 0;
  let recordHrDurSec = 0;
  let recordMaxHr: number | undefined;
  let recordCadSum = 0;
  let recordCadCount = 0;

  let firstRecTs: number | undefined;
  let lastRecTs: number | undefined;
  for (const rec of records) {
    if (rec.timestampSec !== undefined) {
      if (firstRecTs === undefined || rec.timestampSec < firstRecTs) {
        firstRecTs = rec.timestampSec;
      }
      if (lastRecTs === undefined || rec.timestampSec > lastRecTs) {
        lastRecTs = rec.timestampSec;
      }
    }
  }
  const hasAnyTimestamp = firstRecTs !== undefined;
  let prevRec: RawRecordMesg | undefined;
  let cumTrackDistM = 0;

  for (const rec of records) {
    const isSkippedTimeless = hasAnyTimestamp && rec.timestampSec === undefined;
    let isBackwardOutOfOrder = false;

    let stepDistM = 0;
    let stepDtSec = 0;
    let stepElevGain = 0;
    let isContinuous = false;

    let advancePrev = !isSkippedTimeless;
    if (!isSkippedTimeless) {
      if (prevRec !== undefined) {
        if (prevRec.timestampSec !== undefined && rec.timestampSec !== undefined) {
          const dt = rec.timestampSec - prevRec.timestampSec;
          if (dt < 0) {
            // Out-of-order backward timestamp: keep prevRec at high-water mark to avoid double-counting
            // and exclude from route/HR/cadence/distance aggregation.
            advancePrev = false;
            isBackwardOutOfOrder = true;
          } else if (dt > 0 && dt <= MAX_PAUSE_GAP_SEC) {
            stepDtSec = dt;
            isContinuous = true;
          } else if (dt > MAX_PAUSE_GAP_SEC) {
            // Treat long gap as watch pause; re-anchor elevation without bridging across it
            elevTracker.resetSegment();
            elevTracker.push(rec.altitudeM);
          }
        } else {
          isContinuous = true;
        }

        if (isContinuous) {
          if (
            prevRec.lat !== undefined &&
            prevRec.lon !== undefined &&
            rec.lat !== undefined &&
            rec.lon !== undefined
          ) {
            const havDist = haversineDistanceMeters(
              { lat: prevRec.lat, lon: prevRec.lon },
              { lat: rec.lat, lon: rec.lon }
            );
            recordHaversineDistM += havDist;
            stepDistM = havDist;
          }
          if (
            rec.distanceM !== undefined &&
            prevRec.distanceM !== undefined &&
            rec.distanceM >= prevRec.distanceM
          ) {
            stepDistM = rec.distanceM - prevRec.distanceM;
          }
          stepElevGain = elevTracker.push(rec.altitudeM);
        }
      } else {
        elevTracker.push(rec.altitudeM);
      }

      if (!isBackwardOutOfOrder) {
        if (rec.lat !== undefined && rec.lon !== undefined) {
          routePoints.push({ lat: rec.lat, lon: rec.lon });
        }
        if (rec.hr !== undefined && (recordMaxHr === undefined || rec.hr > recordMaxHr)) {
          recordMaxHr = rec.hr;
        }
        if (rec.cadence !== undefined && Number.isFinite(rec.cadence) && rec.cadence >= 0) {
          recordCadSum += rec.cadence;
          recordCadCount += 1;
        }
        if (rec.distanceM !== undefined && rec.distanceM > recordMaxDistM) {
          recordMaxDistM = rec.distanceM;
        }
        cumTrackDistM =
          rec.distanceM !== undefined ? Math.max(cumTrackDistM, rec.distanceM) : cumTrackDistM + stepDistM;
      }
    }

    if (isContinuous && stepDtSec > 0) {
      recordMovingDurSec += stepDtSec;
      const sampleHr = rec.hr ?? prevRec?.hr;
      if (isValidHrBpm(sampleHr)) {
        rawHrSamples.push({ hr: sampleHr, durationSec: stepDtSec });
        recordHrWeighted += sampleHr * stepDtSec;
        recordHrDurSec += stepDtSec;
      }
      splitSteps.push({
        distM: stepDistM,
        dtSec: stepDtSec,
        hr: sampleHr,
        elevGainM: rec.altitudeM !== undefined ? stepElevGain : undefined,
      });
    }

    const baseTs = primarySession?.startTimeSec ?? firstRecTs;
    const elapsedSec =
      rec.timestampSec !== undefined && baseTs !== undefined
        ? Math.max(0, rec.timestampSec - baseTs)
        : recordMovingDurSec;
    const tsInfo =
      rec.timestampSec !== undefined ? fitTimestampToIso(rec.timestampSec) : null;
    const scaledCad =
      rec.cadence !== undefined
        ? Math.min(300, Math.round(rec.cadence * (doubleCadence ? 2 : 1)))
        : undefined;

    if (!isSkippedTimeless && !isBackwardOutOfOrder) {
      trackPoints.push({
        elapsedSec,
        distanceM: cumTrackDistM,
        timestampIso: tsInfo?.iso,
        timestampMs: tsInfo?.ms,
        lat: rec.lat,
        lon: rec.lon,
        elevationM: rec.altitudeM,
        hr: rec.hr,
        cadence: scaledCad,
        speedMps: rec.speedMps,
      });
    }

    if (advancePrev) {
      prevRec = rec;
    }
  }

  // Fallback hierarchy: session -> laps -> records
  const lapTimerSum = laps.reduce((sum, l) => sum + (l.totalTimerTimeSec ?? 0), 0);
  const lapElapsedSum = laps.reduce((sum, l) => sum + (l.totalElapsedTimeSec ?? 0), 0);
  const durationSec =
    primarySession?.totalTimerTimeSec && primarySession.totalTimerTimeSec > 0
      ? primarySession.totalTimerTimeSec
      : primarySession?.totalElapsedTimeSec && primarySession.totalElapsedTimeSec > 0
        ? primarySession.totalElapsedTimeSec
        : lapTimerSum > 0
          ? lapTimerSum
          : lapElapsedSum > 0
            ? lapElapsedSum
            : recordMovingDurSec;

  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new FitParseError('INVALID_DURATION', 'FIT activity duration must be > 0');
  }

  let lapDistanceSum = 0;
  let lapDistanceOverflow = false;
  for (const l of laps) {
    if (
      l.totalDistanceM !== undefined &&
      Number.isFinite(l.totalDistanceM) &&
      l.totalDistanceM > 0
    ) {
      const next = lapDistanceSum + l.totalDistanceM;
      if (!Number.isFinite(next)) {
        lapDistanceOverflow = true;
        break;
      }
      lapDistanceSum = next;
    }
  }
  const sessionDistanceM =
    primarySession?.totalDistanceM !== undefined &&
    Number.isFinite(primarySession.totalDistanceM)
      ? primarySession.totalDistanceM
      : undefined;
  const recordDistanceM =
    recordMaxDistM > 0 && Number.isFinite(recordMaxDistM)
      ? recordMaxDistM
      : recordHaversineDistM > 0 && Number.isFinite(recordHaversineDistM)
        ? Math.round(recordHaversineDistM * 100) / 100
        : undefined;
  const validLapDistanceSum =
    !lapDistanceOverflow && Number.isFinite(lapDistanceSum) && lapDistanceSum > 0
      ? lapDistanceSum
      : undefined;
  const distanceM =
    sessionDistanceM !== undefined && sessionDistanceM > 0
      ? sessionDistanceM
      : validLapDistanceSum !== undefined
        ? validLapDistanceSum
        : recordDistanceM !== undefined && Number.isFinite(recordDistanceM)
          ? recordDistanceM
          : lapDistanceOverflow
            ? undefined
            : sessionDistanceM;

  const lapHasAscent = laps.some((l) => l.totalAscentM !== undefined);
  let lapAscentSum = 0;
  for (const l of laps) {
    if (
      l.totalAscentM !== undefined &&
      Number.isFinite(l.totalAscentM) &&
      l.totalAscentM > 0
    ) {
      lapAscentSum = safeAddElevationGainM(lapAscentSum, l.totalAscentM);
    }
  }
  const elevationGainM =
    primarySession?.totalAscentM !== undefined
      ? clampElevationGainM(primarySession.totalAscentM)
      : lapHasAscent
        ? clampElevationGainM(lapAscentSum)
        : records.some(
              (r) => (!hasAnyTimestamp || r.timestampSec !== undefined) && r.altitudeM !== undefined
            )
          ? clampElevationGainM(elevTracker.getTotalGainM())
          : undefined;

  const avgHrRaw =
    primarySession?.avgHr ??
    (recordHrDurSec > 0 ? recordHrWeighted / recordHrDurSec : undefined);
  const maxHrRaw =
    primarySession?.maxHr ??
    (laps.reduce<number | undefined>(
      (mx, l) => (l.maxHr !== undefined && (mx === undefined || l.maxHr > mx) ? l.maxHr : mx),
      undefined
    ) ?? recordMaxHr);
  const { avgHr, maxHr } = sanitizeHrBounds(avgHrRaw, maxHrRaw);

  let avgCadence: number | undefined;
  if (primarySession?.avgCadence !== undefined) {
    const raw =
      primarySession.avgCadence +
      (primarySession.avgFractionalCadence !== undefined
        ? primarySession.avgFractionalCadence / 128
        : 0);
    avgCadence = Math.min(300, Math.max(0, Math.round(raw * (doubleCadence ? 2 : 1))));
  } else if (recordCadCount > 0) {
    const raw = recordCadSum / recordCadCount;
    avgCadence = Math.min(300, Math.max(0, Math.round(raw * (doubleCadence ? 2 : 1))));
  }

  const lapHasCalories = laps.some((l) => l.totalCaloriesKcal !== undefined);
  const lapCaloriesSum = laps.reduce((sum, l) => sum + (l.totalCaloriesKcal ?? 0), 0);
  const caloriesRaw =
    primarySession?.totalCaloriesKcal ?? (lapHasCalories ? lapCaloriesSum : undefined);
  const caloriesKcal =
    caloriesRaw !== undefined && Number.isFinite(caloriesRaw) && caloriesRaw >= 0
      ? Math.min(20000, Math.round(caloriesRaw))
      : undefined;

  // Resolve timestamps guaranteeing IsoTimestampSchema and endedAt >= startedAt
  const startedFitSec =
    primarySession?.startTimeSec ??
    firstLap?.startTimeSec ??
    firstRecTs ??
    (primarySession?.timestampSec !== undefined
      ? primarySession.timestampSec - durationSec
      : undefined);

  const startedInfo =
    startedFitSec !== undefined
      ? fitTimestampToIso(startedFitSec)
      : fileId?.timeCreatedIso
        ? epochMsToIso(Date.parse(fileId.timeCreatedIso))
        : { iso: '1970-01-01T00:00:00.000Z', ms: 0 };
  if (startedInfo === null) {
    throw new FitParseError(
      'INVALID_TIMESTAMP',
      'FIT activity start timestamp is outside the valid ISO-8601 range'
    );
  }

  const endedFitSec =
    primarySession?.timestampSec ??
    lastRecTs ??
    (startedFitSec !== undefined ? startedFitSec + durationSec : undefined);
  const rawEndedInfo =
    endedFitSec !== undefined ? fitTimestampToIso(endedFitSec) : null;
  const fallbackEndedInfo =
    rawEndedInfo && rawEndedInfo.ms >= startedInfo.ms
      ? rawEndedInfo
      : epochMsToIso(startedInfo.ms + durationSec * 1000);
  if (fallbackEndedInfo === null) {
    throw new FitParseError(
      'INVALID_TIMESTAMP',
      'FIT activity end timestamp is outside the valid ISO-8601 range'
    );
  }
  const endedInfo = fallbackEndedInfo;

  const hrSamples = buildBoundedHrSamples(rawHrSamples);
  let hrZonesSec: ParsedCardioActivity['hrZonesSec'];
  if (
    hrSamples.length > 0 &&
    typeof options?.hrRest === 'number' &&
    typeof options?.hrMax === 'number' &&
    Number.isFinite(options.hrRest) &&
    Number.isFinite(options.hrMax) &&
    options.hrMax > options.hrRest
  ) {
    const zones = binHrSamplesIntoZones(hrSamples, options.hrRest, options.hrMax);
    if (hasPositiveHrZones(zones)) {
      hrZonesSec = zones;
    }
  }

  const splits = buildCardioSplits(splitSteps);
  const routePolyline = buildBoundedPolyline(routePoints);
  const rawAvgPace =
    distanceM !== undefined && distanceM > 0
      ? durationSec / (distanceM / 1000)
      : undefined;
  const roundedAvgPace =
    rawAvgPace !== undefined && Number.isFinite(rawAvgPace) && rawAvgPace > 0
      ? Math.round(rawAvgPace * 100) / 100
      : undefined;
  const avgPaceSecPerKm =
    roundedAvgPace !== undefined &&
    Number.isFinite(roundedAvgPace) &&
    roundedAvgPace > 0
      ? roundedAvgPace
      : undefined;

  return {
    source: 'fit_file',
    externalId: sha256Hex(bytes),
    title: clampTitle(
      primarySession?.sportProfileName ?? sportMesgName,
      SPORT_DEFAULT_TITLE_ZH[sportSubtype]
    ),
    sportSubtype,
    startedAt: startedInfo.iso,
    endedAt: endedInfo.iso,
    durationSec: Math.round(durationSec * 100) / 100,
    durationMin: roundPositiveDurationMin(durationSec),
    distanceM,
    elevationGainM,
    avgHr,
    maxHr,
    avgPaceSecPerKm,
    avgCadence,
    caloriesKcal,
    hrSamples,
    hrZonesSec,
    splits,
    routePolyline,
    trackPoints,
    fileId,
    lapCount: laps.length,
    recordCount: records.length,
  };
}
