export interface GeoPoint {
  lat: number;
  lon: number;
}

const EARTH_RADIUS_M = 6371000;

function toMeters(point: GeoPoint, refLatRad: number): { x: number; y: number } {
  const latRad = (point.lat * Math.PI) / 180;
  const lonRad = (point.lon * Math.PI) / 180;
  return {
    x: EARTH_RADIUS_M * lonRad * Math.cos(refLatRad),
    y: EARTH_RADIUS_M * latRad,
  };
}

function perpendicularDistanceMeters(
  point: GeoPoint,
  start: GeoPoint,
  end: GeoPoint
): number {
  const refLatRad = (((start.lat + end.lat) / 2) * Math.PI) / 180;
  const p = toMeters(point, refLatRad);
  const a = toMeters(start, refLatRad);
  const b = toMeters(end, refLatRad);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(p.x - a.x, p.y - a.y);
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}

function douglasPeucker(
  points: ReadonlyArray<GeoPoint>,
  epsilonMeters: number
): GeoPoint[] {
  if (points.length <= 2) return [...points];

  let maxDist = 0;
  let splitIdx = 0;
  const first = points[0]!;
  const last = points[points.length - 1]!;

  for (let i = 1; i < points.length - 1; i++) {
    const dist = perpendicularDistanceMeters(points[i]!, first, last);
    if (dist > maxDist) {
      maxDist = dist;
      splitIdx = i;
    }
  }

  if (maxDist > epsilonMeters) {
    const left = douglasPeucker(points.slice(0, splitIdx + 1), epsilonMeters);
    const right = douglasPeucker(points.slice(splitIdx), epsilonMeters);
    return [...left.slice(0, -1), ...right];
  }

  return [first, last];
}

export function simplifyTrackDouglasPeucker(
  points: ReadonlyArray<GeoPoint>,
  epsilonMeters = 8,
  maxPoints = 300
): GeoPoint[] {
  if (points.length <= 2) return [...points];
  let result = douglasPeucker(points, epsilonMeters);

  // Uniformly downsample if still over maxPoints (keeps start & end)
  if (result.length > maxPoints && maxPoints >= 2) {
    const sampled: GeoPoint[] = [result[0]!];
    const step = (result.length - 1) / (maxPoints - 1);
    for (let i = 1; i < maxPoints - 1; i++) {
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

/** Standard Google Encoded Polyline (precision 1e-5). */
export function encodePolyline(points: ReadonlyArray<GeoPoint>): string {
  let prevLat = 0;
  let prevLon = 0;
  let encoded = '';

  for (const pt of points) {
    const lat = Math.round(pt.lat * 1e5);
    const lon = Math.round(pt.lon * 1e5);
    encoded += encodeSignedValue(lat - prevLat);
    encoded += encodeSignedValue(lon - prevLon);
    prevLat = lat;
    prevLon = lon;
  }

  return encoded;
}

export function decodePolyline(encoded: string): GeoPoint[] {
  const points: GeoPoint[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;

  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dLat = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lat += dLat;

    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < encoded.length);
    const dLon = (result & 1) !== 0 ? ~(result >> 1) : result >> 1;
    lon += dLon;

    points.push({ lat: lat / 1e5, lon: lon / 1e5 });
  }

  return points;
}
