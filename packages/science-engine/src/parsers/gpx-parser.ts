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
  normalizeIsoTimestamp,
  type ParsedCardioActivity,
  type ParsedTrackPoint,
  roundPositiveDurationMin,
  sanitizeHrBounds,
  SPORT_DEFAULT_TITLE_ZH,
} from './cardio-parser-utils';
import { type GeoPoint, haversineDistanceMeters, isValidGeoPoint } from './polyline';
import { sha256Hex, utf8Decode } from './sha256';

export type GpxParseErrorCode =
  | 'EMPTY_INPUT'
  | 'UNSUPPORTED_DECLARATION'
  | 'MALFORMED_XML'
  | 'MAX_DEPTH_EXCEEDED'
  | 'NOT_GPX'
  | 'NO_TRACK_POINTS'
  | 'INVALID_TIMESTAMPS'
  | 'INVALID_DURATION';

export class GpxParseError extends Error {
  readonly code: GpxParseErrorCode;

  constructor(code: GpxParseErrorCode, message: string) {
    super(message);
    this.name = 'GpxParseError';
    this.code = code;
  }
}

export interface ParseGpxOptions {
  hrRest?: number;
  hrMax?: number;
  elevationDeadbandM?: number;
}

export interface ParsedGpxActivity extends ParsedCardioActivity {
  source: 'gpx_file';
  creator?: string;
  segmentCount: number;
  trackPointCount: number;
}

const MAX_XML_DEPTH = 64;

const NAMED_XML_ENTITIES: Record<string, string> = {
  lt: '<',
  gt: '>',
  amp: '&',
  quot: '"',
  apos: "'",
};

function isValidXml10CodePoint(cp: number): boolean {
  return (
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

/** Single-pass XML entity decoder (never recursively re-expands entities). */
function decodeXmlEntities(raw: string): string {
  return raw.replace(
    /&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g,
    (match, token: string) => {
      if (token.startsWith('#x')) {
        const cp = Number.parseInt(token.slice(2), 16);
        return isValidXml10CodePoint(cp) ? String.fromCodePoint(cp) : match;
      }
      if (token.startsWith('#')) {
        const cp = Number.parseInt(token.slice(1), 10);
        return isValidXml10CodePoint(cp) ? String.fromCodePoint(cp) : match;
      }
      return NAMED_XML_ENTITIES[token] ?? match;
    }
  );
}

function localName(tag: string): string {
  const idx = tag.indexOf(':');
  return idx >= 0 ? tag.slice(idx + 1).toLowerCase() : tag.toLowerCase();
}

function isXmlWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isNameChar(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (
    (c >= 0x41 && c <= 0x5a) ||
    (c >= 0x61 && c <= 0x7a) ||
    (c >= 0x30 && c <= 0x39) ||
    c === 0x5f || // _
    c === 0x2d || // -
    c === 0x2e || // .
    c === 0x3a // :
  );
}

interface RawGpxTrackPoint {
  lat: number;
  lon: number;
  eleM?: number;
  timeIso?: string;
  timeMs?: number;
  hr?: number;
  cadence?: number;
}

interface ParsedAttrs {
  attrs: Record<string, string>;
  selfClosing: boolean;
  nextIndex: number;
}

const MAX_DECIMAL_TOKEN_LEN = 64;
const DECIMAL_NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseStrictDecimal(raw: string | undefined): number {
  if (raw === undefined) return Number.NaN;
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_DECIMAL_TOKEN_LEN ||
    !DECIMAL_NUMBER_RE.test(trimmed)
  ) {
    return Number.NaN;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : Number.NaN;
}

function parseStartTagBody(xml: string, startIdx: number): ParsedAttrs {
  const len = xml.length;
  const attrs: Record<string, string> = {};
  let i = startIdx;
  let needWs = false;

  while (i < len) {
    const wsStart = i;
    while (i < len && isXmlWhitespace(xml.charCodeAt(i))) i++;
    const hadWs = i > wsStart;
    if (i >= len) {
      throw new GpxParseError('MALFORMED_XML', 'Unclosed XML start tag');
    }

    const ch = xml[i]!;
    if (ch === '>') {
      return { attrs, selfClosing: false, nextIndex: i + 1 };
    }
    if (ch === '/') {
      if (i + 1 >= len || xml[i + 1] !== '>') {
        throw new GpxParseError('MALFORMED_XML', 'Malformed self-closing XML tag');
      }
      return { attrs, selfClosing: true, nextIndex: i + 2 };
    }
    if (needWs && !hadWs) {
      throw new GpxParseError(
        'MALFORMED_XML',
        'Missing whitespace between XML attributes'
      );
    }

    const nameStart = i;
    while (i < len && isNameChar(xml[i]!)) i++;
    if (i === nameStart) {
      throw new GpxParseError('MALFORMED_XML', 'Invalid XML attribute name');
    }
    const attrName = xml.slice(nameStart, i);

    while (i < len && isXmlWhitespace(xml.charCodeAt(i))) i++;
    if (i >= len || xml[i] !== '=') {
      throw new GpxParseError('MALFORMED_XML', `Missing '=' for attribute ${attrName}`);
    }
    i++;
    while (i < len && isXmlWhitespace(xml.charCodeAt(i))) i++;

    if (i >= len || (xml[i] !== '"' && xml[i] !== "'")) {
      throw new GpxParseError('MALFORMED_XML', `Missing quote for attribute ${attrName}`);
    }
    const quote = xml[i]!;
    i++;
    const valStart = i;
    while (i < len && xml[i] !== quote) i++;
    if (i >= len) {
      throw new GpxParseError('MALFORMED_XML', `Unclosed quote for attribute ${attrName}`);
    }
    attrs[attrName] = decodeXmlEntities(xml.slice(valStart, i));
    i++;
    needWs = true;
  }

  throw new GpxParseError('MALFORMED_XML', 'Unclosed XML start tag');
}

function getAttrIgnoreCase(
  attrs: Record<string, string>,
  targetLocal: string
): string | undefined {
  for (const [k, v] of Object.entries(attrs)) {
    if (localName(k) === targetLocal) return v;
  }
  return undefined;
}

/** Pure-TS deterministic linear-time GPX 1.1 parser with zero DOM/Node/RN dependencies. */
export function parseGpxFile(
  input: string | Uint8Array,
  options?: ParseGpxOptions
): ParsedGpxActivity {
  const xml = typeof input === 'string' ? input : utf8Decode(input);
  const externalId = sha256Hex(input);
  if (xml.trim().length === 0) {
    throw new GpxParseError('EMPTY_INPUT', 'GPX input is empty');
  }

  const tagStack: string[] = [];
  let rootTagLocal: string | null = null;
  let rootClosed = false;
  let creator: string | undefined;

  let metadataName: string | undefined;
  let trackName: string | undefined;
  let trackType: string | undefined;

  const segments: RawGpxTrackPoint[][] = [];
  let currentSeg: RawGpxTrackPoint[] | null = null;
  let currentPt: RawGpxTrackPoint | null = null;
  let currentPtHasInvalidTime = false;
  let inMetadata = false;
  let inTrk = false;
  let extensionsDepth = 0;
  let activeTextField:
    | 'metadata_name'
    | 'trk_name'
    | 'trk_type'
    | 'ele'
    | 'time'
    | 'hr'
    | 'cad'
    | null = null;
  let activeTextDepth = -1;
  let activeTextHadChild = false;
  let textBuf = '';

  const len = xml.length;
  let i = 0;

  while (i < len) {
    const ch = xml[i]!;
    if (ch !== '<') {
      const nextLt = xml.indexOf('<', i);
      const end = nextLt === -1 ? len : nextLt;
      const slice = xml.slice(i, end);
      if (rootClosed && slice.trim().length > 0) {
        throw new GpxParseError(
          'MALFORMED_XML',
          'Unexpected trailing content after </gpx>'
        );
      }
      if (
        activeTextField !== null &&
        tagStack.length === activeTextDepth &&
        !activeTextHadChild
      ) {
        textBuf += decodeXmlEntities(slice);
      }
      i = end;
      continue;
    }

    // Comment <!-- ... -->
    if (xml.startsWith('<!--', i)) {
      const closeIdx = xml.indexOf('-->', i + 4);
      if (closeIdx === -1) {
        throw new GpxParseError('MALFORMED_XML', 'Unclosed XML comment');
      }
      i = closeIdx + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith('<![CDATA[', i)) {
      const closeIdx = xml.indexOf(']]>', i + 9);
      if (closeIdx === -1) {
        throw new GpxParseError('MALFORMED_XML', 'Unclosed CDATA section');
      }
      if (rootClosed) {
        throw new GpxParseError(
          'MALFORMED_XML',
          'Unexpected trailing CDATA after </gpx>'
        );
      }
      if (
        activeTextField !== null &&
        tagStack.length === activeTextDepth &&
        !activeTextHadChild
      ) {
        textBuf += xml.slice(i + 9, closeIdx);
      }
      i = closeIdx + 3;
      continue;
    }

    // Processing instruction <? ... ?>
    if (xml.startsWith('<?', i)) {
      const closeIdx = xml.indexOf('?>', i + 2);
      if (closeIdx === -1) {
        throw new GpxParseError('MALFORMED_XML', 'Unclosed processing instruction');
      }
      i = closeIdx + 2;
      continue;
    }

    // Declarations <!DOCTYPE / <!ENTITY (blocked outside comments/CDATA)
    if (xml.startsWith('<!', i)) {
      const head = xml.slice(i, i + 10).toUpperCase();
      if (head.startsWith('<!DOCTYPE') || head.startsWith('<!ENTITY')) {
        throw new GpxParseError(
          'UNSUPPORTED_DECLARATION',
          'DOCTYPE and ENTITY declarations are rejected for XML safety'
        );
      }
      throw new GpxParseError('UNSUPPORTED_DECLARATION', 'Unsupported XML declaration');
    }

    // Closing tag </...>
    if (xml.startsWith('</', i)) {
      let j = i + 2;
      const nameStart = j;
      while (j < len && isNameChar(xml[j]!)) j++;
      if (j === nameStart) {
        throw new GpxParseError('MALFORMED_XML', 'Invalid XML closing tag');
      }
      const closeTagRaw = xml.slice(nameStart, j);
      while (j < len && isXmlWhitespace(xml.charCodeAt(j))) j++;
      if (j >= len || xml[j] !== '>') {
        throw new GpxParseError('MALFORMED_XML', `Malformed closing tag </${closeTagRaw}>`);
      }

      const openTagRaw = tagStack.pop();
      if (openTagRaw !== closeTagRaw) {
        throw new GpxParseError(
          'MALFORMED_XML',
          `Mismatched closing tag </${closeTagRaw}> (expected </${openTagRaw ?? 'EOF'}>)`
        );
      }

      const lName = localName(closeTagRaw);
      const closedDepth = tagStack.length + 1;
      const isClosingActiveText =
        activeTextField !== null && closedDepth === activeTextDepth;
      const decoded = isClosingActiveText ? textBuf.trim() : '';

      if (isClosingActiveText) {
        if (activeTextField === 'metadata_name' && lName === 'name') {
          if (!metadataName && decoded.length > 0) metadataName = decoded;
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        } else if (activeTextField === 'trk_name' && lName === 'name') {
          if (!trackName && decoded.length > 0) trackName = decoded;
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        } else if (activeTextField === 'trk_type' && lName === 'type') {
          if (!trackType && decoded.length > 0) trackType = decoded;
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        } else if (activeTextField === 'ele' && lName === 'ele') {
          if (currentPt !== null && decoded.length > 0) {
            const eleVal = parseStrictDecimal(decoded);
            if (Number.isFinite(eleVal)) currentPt.eleM = eleVal;
          }
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        } else if (activeTextField === 'time' && lName === 'time') {
          if (currentPt !== null && decoded.length > 0) {
            const parsedTs = normalizeIsoTimestamp(decoded);
            if (parsedTs === null) {
              currentPtHasInvalidTime = true;
            } else {
              currentPt.timeIso = parsedTs.iso;
              currentPt.timeMs = parsedTs.ms;
            }
          }
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        } else if (activeTextField === 'hr' && (lName === 'hr' || lName === 'heartrate')) {
          if (currentPt !== null && decoded.length > 0) {
            const hrVal = parseStrictDecimal(decoded);
            if (isValidHrBpm(hrVal)) currentPt.hr = hrVal;
          }
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        } else if (activeTextField === 'cad' && (lName === 'cad' || lName === 'cadence')) {
          if (currentPt !== null && decoded.length > 0) {
            const cadVal = parseStrictDecimal(decoded);
            if (Number.isFinite(cadVal) && cadVal >= 0) currentPt.cadence = cadVal;
          }
          activeTextField = null;
          activeTextDepth = -1;
          activeTextHadChild = false;
          textBuf = '';
        }
      }

      if (lName === 'extensions' && extensionsDepth > 0) {
        extensionsDepth -= 1;
      } else if (lName === 'trkpt') {
        if (currentPtHasInvalidTime) {
          throw new GpxParseError('INVALID_TIMESTAMPS', 'Invalid ISO-8601 timestamp in GPX trkpt');
        }
        if (currentPt !== null && currentSeg !== null) {
          currentSeg.push(currentPt);
        }
        currentPt = null;
        extensionsDepth = 0;
      } else if (lName === 'trkseg') {
        if (currentSeg !== null && currentSeg.length > 0) {
          segments.push(currentSeg);
        }
        currentSeg = null;
      } else if (lName === 'trk') {
        inTrk = false;
      } else if (lName === 'metadata') {
        inMetadata = false;
      } else if (tagStack.length === 0) {
        rootClosed = true;
      }

      i = j + 1;
      continue;
    }

    // Opening or self-closing tag <tag ...>
    let j = i + 1;
    const nameStart = j;
    while (j < len && isNameChar(xml[j]!)) j++;
    if (j === nameStart) {
      throw new GpxParseError('MALFORMED_XML', 'Invalid XML tag name');
    }
    const rawTag = xml.slice(nameStart, j);
    const lName = localName(rawTag);

    if (rootClosed) {
      throw new GpxParseError('MALFORMED_XML', 'Multiple root elements in XML');
    }
    if (tagStack.length >= MAX_XML_DEPTH) {
      throw new GpxParseError(
        'MAX_DEPTH_EXCEEDED',
        `XML nesting depth exceeds maximum of ${MAX_XML_DEPTH}`
      );
    }

    const parsedTag = parseStartTagBody(xml, j);
    const isRoot = tagStack.length === 0;
    if (isRoot) {
      rootTagLocal = lName;
      if (lName !== 'gpx') {
        throw new GpxParseError('NOT_GPX', `Expected <gpx> root element, got <${rawTag}>`);
      }
      creator = getAttrIgnoreCase(parsedTag.attrs, 'creator')?.trim() || undefined;
    }

    if (
      activeTextField !== null &&
      tagStack.length >= activeTextDepth
    ) {
      activeTextHadChild = true;
    }

    if (lName === 'metadata' && !parsedTag.selfClosing) {
      inMetadata = true;
    } else if (lName === 'trk' && !parsedTag.selfClosing) {
      inTrk = true;
    } else if (lName === 'trkseg' && !parsedTag.selfClosing) {
      currentSeg = [];
    } else if (lName === 'trkpt') {
      const latRaw = getAttrIgnoreCase(parsedTag.attrs, 'lat');
      const lonRaw = getAttrIgnoreCase(parsedTag.attrs, 'lon');
      const lat = parseStrictDecimal(latRaw);
      const lon = parseStrictDecimal(lonRaw);
      if (isValidGeoPoint({ lat, lon })) {
        const pt: RawGpxTrackPoint = { lat, lon };
        if (parsedTag.selfClosing) {
          if (currentSeg !== null) currentSeg.push(pt);
        } else {
          currentPt = pt;
          currentPtHasInvalidTime = false;
          extensionsDepth = 0;
        }
      } else if (!parsedTag.selfClosing) {
        currentPt = null;
        currentPtHasInvalidTime = false;
        extensionsDepth = 0;
      }
    } else if (lName === 'extensions' && !parsedTag.selfClosing && currentPt !== null) {
      extensionsDepth += 1;
    } else if (!parsedTag.selfClosing && activeTextField === null) {
      if (inMetadata && !inTrk && lName === 'name' && tagStack[tagStack.length - 1] && localName(tagStack[tagStack.length - 1]!) === 'metadata') {
        activeTextField = 'metadata_name';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      } else if (inTrk && currentSeg === null && lName === 'name' && tagStack[tagStack.length - 1] && localName(tagStack[tagStack.length - 1]!) === 'trk') {
        activeTextField = 'trk_name';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      } else if (inTrk && currentSeg === null && lName === 'type' && tagStack[tagStack.length - 1] && localName(tagStack[tagStack.length - 1]!) === 'trk') {
        activeTextField = 'trk_type';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      } else if (currentPt !== null && extensionsDepth === 0 && lName === 'ele') {
        activeTextField = 'ele';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      } else if (currentPt !== null && extensionsDepth === 0 && lName === 'time') {
        activeTextField = 'time';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      } else if (currentPt !== null && extensionsDepth > 0 && (lName === 'hr' || lName === 'heartrate')) {
        activeTextField = 'hr';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      } else if (currentPt !== null && extensionsDepth > 0 && (lName === 'cad' || lName === 'cadence')) {
        activeTextField = 'cad';
        activeTextDepth = tagStack.length + 1;
        textBuf = '';
      }
    }

    if (!parsedTag.selfClosing) {
      tagStack.push(rawTag);
    } else if (isRoot) {
      rootClosed = true;
    }

    i = parsedTag.nextIndex;
  }

  if (tagStack.length > 0) {
    throw new GpxParseError('MALFORMED_XML', `Unclosed XML tag <${tagStack[tagStack.length - 1]}>`);
  }
  if (rootTagLocal !== 'gpx') {
    throw new GpxParseError('NOT_GPX', 'Document does not contain a <gpx> root element');
  }

  const totalTrackPoints = segments.reduce((sum, seg) => sum + seg.length, 0);
  if (totalTrackPoints === 0) {
    throw new GpxParseError('NO_TRACK_POINTS', 'GPX contains zero valid <trkpt> elements');
  }

  // Sport hint priority: <trk><type> -> <trk><name> -> <metadata><name>
  let sportSubtype = trackType ? mapSportHintToSubtype(trackType) : 'other';
  if (sportSubtype === 'other' && trackName) {
    sportSubtype = mapSportHintToSubtype(trackName);
  }
  if (sportSubtype === 'other' && metadataName) {
    sportSubtype = mapSportHintToSubtype(metadataName);
  }

  const doubleCadence = isRunningCadenceDoubledSport(sportSubtype);

  // Determine wall-clock bounds and verify timestamps exist
  let startedPt: { iso: string; ms: number } | null = null;
  let endedPt: { iso: string; ms: number } | null = null;
  let rawCadSum = 0;
  let rawCadCount = 0;

  for (const seg of segments) {
    for (const pt of seg) {
      if (pt.timeMs !== undefined && pt.timeIso !== undefined) {
        if (startedPt === null || pt.timeMs < startedPt.ms) {
          startedPt = { iso: pt.timeIso, ms: pt.timeMs };
        }
        if (endedPt === null || pt.timeMs > endedPt.ms) {
          endedPt = { iso: pt.timeIso, ms: pt.timeMs };
        }
      }
    }
  }

  if (startedPt === null || endedPt === null) {
    throw new GpxParseError(
      'INVALID_TIMESTAMPS',
      'GPX track points do not contain valid <time> timestamps'
    );
  }

  const elevTracker = new ElevationGainTracker(
    options?.elevationDeadbandM ?? DEFAULT_ELEVATION_DEADBAND_M
  );
  const routePoints: GeoPoint[] = [];
  const rawHrSamples: Array<{ hr: number; durationSec: number }> = [];
  const splitSteps: CardioSplitStep[] = [];
  const trackPoints: ParsedTrackPoint[] = [];

  let movingDurationSec = 0;
  let totalDistanceM = 0;
  let hrWeighted = 0;
  let hrDurSec = 0;
  let maxHrRaw: number | undefined;
  let hasAnyElevation = false;

  for (const seg of segments) {
    elevTracker.resetSegment();
    let prev: RawGpxTrackPoint | undefined;

    for (const pt of seg) {
      if (pt.timeMs === undefined) {
        // Skip timeless trackpoints so they cannot erase timed gaps or pollute route/HR/cadence.
        continue;
      }

      if (prev === undefined) {
        elevTracker.push(pt.eleM);
      } else if (prev.timeMs !== undefined) {
        const dtSec = (pt.timeMs - prev.timeMs) / 1000;
        if (dtSec < 0) {
          // Out-of-order backward timestamp: keep prev at high-water mark and skip completely.
          continue;
        } else if (dtSec > MAX_PAUSE_GAP_SEC) {
          // Treat long gap as watch pause; never bridge metrics across it
          elevTracker.resetSegment();
          elevTracker.push(pt.eleM);
        } else if (dtSec > 0) {
          const distM = haversineDistanceMeters(
            { lat: prev.lat, lon: prev.lon },
            { lat: pt.lat, lon: pt.lon }
          );
          const elevGain = elevTracker.push(pt.eleM);
          movingDurationSec += dtSec;
          totalDistanceM += distM;

          const sampleHr = pt.hr ?? prev.hr;
          if (isValidHrBpm(sampleHr)) {
            rawHrSamples.push({ hr: sampleHr, durationSec: dtSec });
            hrWeighted += sampleHr * dtSec;
            hrDurSec += dtSec;
          }

          splitSteps.push({
            distM,
            dtSec,
            hr: sampleHr,
            elevGainM: pt.eleM !== undefined ? elevGain : undefined,
          });
        }
        // dtSec === 0: skip duration & HR sample cleanly
      }

      if (pt.eleM !== undefined) hasAnyElevation = true;
      routePoints.push({ lat: pt.lat, lon: pt.lon });
      if (pt.hr !== undefined && (maxHrRaw === undefined || pt.hr > maxHrRaw)) {
        maxHrRaw = pt.hr;
      }
      if (pt.cadence !== undefined && Number.isFinite(pt.cadence) && pt.cadence >= 0) {
        rawCadSum += pt.cadence;
        rawCadCount += 1;
      }

      const elapsedSec = Math.max(0, (pt.timeMs - startedPt.ms) / 1000);
      trackPoints.push({
        elapsedSec,
        distanceM: Math.round(totalDistanceM * 100) / 100,
        timestampIso: pt.timeIso,
        timestampMs: pt.timeMs,
        lat: pt.lat,
        lon: pt.lon,
        elevationM: pt.eleM,
        hr: pt.hr,
        cadence: pt.cadence,
      });

      prev = pt;
    }
  }

  const meanRawCadence = rawCadCount > 0 ? rawCadSum / rawCadCount : undefined;
  const cadMultiplier =
    doubleCadence && meanRawCadence !== undefined && meanRawCadence > 0 && meanRawCadence <= 120
      ? 2
      : 1;
  for (const tp of trackPoints) {
    if (tp.cadence !== undefined) {
      tp.cadence = Math.min(300, Math.round(tp.cadence * cadMultiplier));
    }
  }

  const wallClockSpanSec = Math.max(0, (endedPt.ms - startedPt.ms) / 1000);
  if (movingDurationSec > wallClockSpanSec) {
    movingDurationSec = wallClockSpanSec;
  }

  if (!Number.isFinite(movingDurationSec) || movingDurationSec <= 0) {
    throw new GpxParseError('INVALID_DURATION', 'GPX moving duration must be > 0');
  }

  const avgHrRaw = hrDurSec > 0 ? hrWeighted / hrDurSec : undefined;
  const { avgHr, maxHr } = sanitizeHrBounds(avgHrRaw, maxHrRaw);
  const avgCadence =
    meanRawCadence !== undefined
      ? Math.min(300, Math.max(0, Math.round(meanRawCadence * cadMultiplier)))
      : undefined;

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

  const distanceM = Math.round(totalDistanceM * 100) / 100;
  const rawAvgPace =
    distanceM > 0 ? movingDurationSec / (distanceM / 1000) : undefined;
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
    source: 'gpx_file',
    externalId,
    title: clampTitle(trackName ?? metadataName, SPORT_DEFAULT_TITLE_ZH[sportSubtype]),
    sportSubtype,
    startedAt: startedPt.iso,
    endedAt: endedPt.iso,
    durationSec: Math.round(movingDurationSec * 100) / 100,
    durationMin: roundPositiveDurationMin(movingDurationSec),
    distanceM,
    elevationGainM: hasAnyElevation
      ? clampElevationGainM(elevTracker.getTotalGainM())
      : undefined,
    avgHr,
    maxHr,
    avgPaceSecPerKm,
    avgCadence,
    hrSamples,
    hrZonesSec,
    splits: buildCardioSplits(splitSteps),
    routePolyline: buildBoundedPolyline(routePoints),
    trackPoints,
    creator,
    segmentCount: segments.length,
    trackPointCount: totalTrackPoints,
  };
}
