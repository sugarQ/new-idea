export interface GeoPoint {
  lat: number;
  lon: number;
}

const EARTH_RADIUS_M = 6371000;
const DEG_TO_RAD = Math.PI / 180;

export function isValidGeoPoint(point: GeoPoint): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lon) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lon >= -180 &&
    point.lon <= 180
  );
}

function wrapDeltaLonDeg(lonDeg: number, refLonDeg: number): number {
  return ((((lonDeg - refLonDeg) % 360) + 540) % 360) - 180;
}

/** Great-circle Haversine distance in meters (safe at antipodes and antimeridian). */
export function haversineDistanceMeters(a: GeoPoint, b: GeoPoint): number {
  if (!isValidGeoPoint(a) || !isValidGeoPoint(b)) {
    return 0;
  }
  const dLat = (b.lat - a.lat) * DEG_TO_RAD;
  const dLon = wrapDeltaLonDeg(b.lon, a.lon) * DEG_TO_RAD;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  const sinDLat = Math.sin(dLat / 2);
  const sinDLon = Math.sin(dLon / 2);
  const hRaw = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon;
  const h = Math.max(0, Math.min(1, hRaw));
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(h));
}

function douglasPeuckerIterative(
  points: ReadonlyArray<GeoPoint>,
  epsilonMeters: number
): GeoPoint[] {
  const n = points.length;
  if (n <= 2) return [...points];

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const pair = stack.pop()!;
    const startIdx = pair[0];
    const endIdx = pair[1];
    if (endIdx - startIdx <= 1) continue;

    const first = points[startIdx]!;
    const last = points[endIdx]!;
    const refLatRad = ((first.lat + last.lat) / 2) * DEG_TO_RAD;
    const cosRefLat = Math.cos(refLatRad);
    const refLonDeg = first.lon;

    const ax = 0;
    const ay = EARTH_RADIUS_M * first.lat * DEG_TO_RAD;
    const bx = EARTH_RADIUS_M * wrapDeltaLonDeg(last.lon, refLonDeg) * DEG_TO_RAD * cosRefLat;
    const by = EARTH_RADIUS_M * last.lat * DEG_TO_RAD;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    const midIdx = (startIdx + endIdx) >> 1;
    let maxDistSq = -1;
    let splitIdx = startIdx;

    for (let i = startIdx + 1; i < endIdx; i++) {
      const pt = points[i]!;
      const px = EARTH_RADIUS_M * wrapDeltaLonDeg(pt.lon, refLonDeg) * DEG_TO_RAD * cosRefLat;
      const py = EARTH_RADIUS_M * pt.lat * DEG_TO_RAD;
      let distSq: number;
      if (lenSq === 0) {
        const vx = px - ax;
        const vy = py - ay;
        distSq = vx * vx + vy * vy;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const vx = px - (ax + t * dx);
        const vy = py - (ay + t * dy);
        distSq = vx * vx + vy * vy;
      }
      if (
        distSq > maxDistSq + 1e-6 ||
        (Math.abs(distSq - maxDistSq) <= 1e-6 &&
          Math.abs(i - midIdx) < Math.abs(splitIdx - midIdx))
      ) {
        maxDistSq = distSq;
        splitIdx = i;
      }
    }

    if (
      maxDistSq > epsilonMeters * epsilonMeters &&
      splitIdx > startIdx &&
      splitIdx < endIdx
    ) {
      keep[splitIdx] = 1;
      stack.push([splitIdx, endIdx]);
      stack.push([startIdx, splitIdx]);
    }
  }

  const out: GeoPoint[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i] === 1) out.push(points[i]!);
  }
  return out;
}

export function simplifyTrackDouglasPeucker(
  points: ReadonlyArray<GeoPoint>,
  epsilonMeters = 8,
  maxPoints = 300
): GeoPoint[] {
  const valid = points.filter(isValidGeoPoint);
  if (valid.length === 0) return [];
  if (Number.isNaN(maxPoints) || maxPoints === Number.NEGATIVE_INFINITY) {
    return [];
  }
  const isUnbounded = maxPoints === Number.POSITIVE_INFINITY;
  const cap = isUnbounded ? Number.POSITIVE_INFINITY : Math.floor(maxPoints);
  if (cap <= 0) return [];
  if (cap === 1) return [valid[0]!];
  if (valid.length <= 2) return valid;

  const safeEpsilon =
    Number.isFinite(epsilonMeters) && epsilonMeters >= 0 ? epsilonMeters : 8;
  let result = douglasPeuckerIterative(valid, safeEpsilon);

  // Uniformly downsample if still over maxPoints (keeps start & end)
  if (!isUnbounded && result.length > cap && cap >= 2) {
    const sampled: GeoPoint[] = [result[0]!];
    const step = (result.length - 1) / (cap - 1);
    for (let i = 1; i < cap - 1; i++) {
      const idx = Math.round(i * step);
      sampled.push(result[idx]!);
    }
    sampled.push(result[result.length - 1]!);
    result = sampled;
  }

  return result;
}

function encodeSignedValue(value: number): string {
  let num = value < 0 ? ~(value << 1) : value << 1;
  let out = '';
  while (num >= 0x20) {
    out += String.fromCharCode((0x20 | (num & 0x1f)) + 63);
    num >>= 5;
  }
  out += String.fromCharCode(num + 63);
  return out;
}

/** Standard Google Encoded Polyline (precision 1e-5). Skips invalid/out-of-range coordinates. */
export function encodePolyline(points: ReadonlyArray<GeoPoint>): string {
  let prevLat = 0;
  let prevLon = 0;
  let encoded = '';

  for (const pt of points) {
    if (!isValidGeoPoint(pt)) continue;
    const lat = Math.round(pt.lat * 1e5);
    const lon = Math.round(pt.lon * 1e5);
    encoded += encodeSignedValue(lat - prevLat);
    encoded += encodeSignedValue(lon - prevLon);
    prevLat = lat;
    prevLon = lon;
  }

  return encoded;
}

function readSignedVarint(
  encoded: string,
  startIndex: number
): { value: number; nextIndex: number } | null {
  let index = startIndex;
  let shift = 0;
  let result = 0;
  let complete = false;

  while (index < encoded.length) {
    if (shift > 25) return null;
    const byte = encoded.charCodeAt(index++) - 63;
    if (byte < 0 || byte > 63) return null;
    if (shift > 0 && byte === 0x00) return null;
    result |= (byte & 0x1f) << shift;
    shift += 5;
    if (byte < 0x20) {
      complete = true;
      break;
    }
  }

  if (!complete) return null;
  const value = (result & 1) !== 0 ? ~(result >>> 1) : result >>> 1;
  return { value, nextIndex: index };
}

export function decodePolyline(encoded: string): GeoPoint[] {
  const points: GeoPoint[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    const dLatRes = readSignedVarint(encoded, index);
    if (dLatRes === null || dLatRes.nextIndex >= encoded.length) break;
    lat += dLatRes.value;

    const dLonRes = readSignedVarint(encoded, dLatRes.nextIndex);
    if (dLonRes === null) break;
    lon += dLonRes.value;

    const pt: GeoPoint = { lat: lat / 1e5, lon: lon / 1e5 };
    if (!isValidGeoPoint(pt)) break;
    points.push(pt);
    index = dLonRes.nextIndex;
  }

  return points;
}
