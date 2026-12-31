export interface SyntheticTrackPoint {
  lat: number;
  lon: number;
  elevationM: number;
  timeOffsetSec: number;
  hr?: number;
  cadence?: number;
  cumulativeDistanceM: number;
}

export const SHANGHAI_CENTER = {
  lat: 31.2304,
  lon: 121.4737,
} as const;

const METERS_PER_DEG_LAT = 111_194.9266;

function metersPerDegLon(latDeg: number): number {
  return METERS_PER_DEG_LAT * Math.cos((latDeg * Math.PI) / 180);
}

export function offsetMeters(
  originLat: number,
  originLon: number,
  eastM: number,
  northM: number
): { lat: number; lon: number } {
  return {
    lat: originLat + northM / METERS_PER_DEG_LAT,
    lon: originLon + eastM / metersPerDegLon(originLat),
  };
}

export function haversineDistanceM(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const r = 6_371_000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  const clamped = Math.min(1, Math.max(0, a));
  return 2 * r * Math.atan2(Math.sqrt(clamped), Math.sqrt(1 - clamped));
}

function buildLinearRunTrack(opts: {
  totalDistanceM: number;
  totalDurationSec: number;
  totalAscentM: number;
  numPoints: number;
  hrStart: number;
  hrPeak: number;
  hrEnd: number;
  cadenceBase: number;
  amplitudeM?: number;
}): SyntheticTrackPoint[] {
  const pts: SyntheticTrackPoint[] = [];
  const amplitudeM = opts.amplitudeM ?? 40;

  for (let i = 0; i < opts.numPoints; i++) {
    const frac = opts.numPoints === 1 ? 0 : i / (opts.numPoints - 1);
    const eastM = frac * opts.totalDistanceM;
    const northM = Math.sin(frac * Math.PI * 2) * amplitudeM;
    const pos = offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, eastM, northM);
    const hr =
      frac <= 0.5
        ? Math.round(opts.hrStart + (opts.hrPeak - opts.hrStart) * (frac * 2))
        : Math.round(opts.hrPeak + (opts.hrEnd - opts.hrPeak) * ((frac - 0.5) * 2));
    const elevationM = Number((10 + frac * opts.totalAscentM).toFixed(1));
    const cumulativeDistanceM = Number((frac * opts.totalDistanceM).toFixed(1));

    pts.push({
      lat: Number(pos.lat.toFixed(6)),
      lon: Number(pos.lon.toFixed(6)),
      elevationM,
      timeOffsetSec: Math.round(frac * opts.totalDurationSec),
      hr,
      cadence: opts.cadenceBase + (i % 3 === 0 ? 1 : 0),
      cumulativeDistanceM,
    });
  }
  return pts;
}

export function buildShanghai10kmTempoTrack(numPoints = 97): SyntheticTrackPoint[] {
  return buildLinearRunTrack({
    totalDistanceM: 10_000,
    totalDurationSec: 48 * 60,
    totalAscentM: 80,
    numPoints,
    hrStart: 150,
    hrPeak: 174,
    hrEnd: 150, // symmetric triangle => record mean rounds to exactly 162 bpm (matches session header)
    cadenceBase: 89,
    amplitudeM: 12,
  });
}

export function buildShanghai5kmEasyTrack(numPoints = 71): SyntheticTrackPoint[] {
  return buildLinearRunTrack({
    totalDistanceM: 5_000,
    totalDurationSec: 35 * 60,
    totalAscentM: 20,
    numPoints,
    hrStart: 136,
    hrPeak: 146,
    hrEnd: 144,
    cadenceBase: 84,
    amplitudeM: 8,
  });
}

/**
 * Collinear track whose middle points deviate < 2m from the straight line (below DP default 8m epsilon).
 */
export function buildCollinearTrack(): Array<{ lat: number; lon: number }> {
  const result: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i <= 10; i++) {
    const eastM = i * 100;
    const northM = i === 0 || i === 10 ? 0 : (i % 2 === 0 ? 1.5 : -1.5);
    result.push(offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, eastM, northM));
  }
  return result;
}

/**
 * 4-point L-shape track whose 90-degree corner deviates >> 8m from the start-end chord.
 */
export function buildLShapeTrack(): Array<{ lat: number; lon: number }> {
  return [
    offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, 0, 0),
    offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, 500, 0),
    offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, 1000, 0),
    offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, 1000, 1000),
  ];
}

/**
 * Dense >3000-point zig-zag track spanning >10km to stress Douglas-Peucker <=300 pts & <4KB polyline budget.
 */
export function buildDenseZigZagTrack(numPoints = 3600): Array<{ lat: number; lon: number }> {
  const pts: Array<{ lat: number; lon: number }> = [];
  if (numPoints <= 0) {
    return pts;
  }
  for (let i = 0; i < numPoints; i++) {
    const frac = numPoints === 1 ? 0 : i / (numPoints - 1);
    const eastM = frac * 12_000;
    const northM = (i % 2 === 0 ? 1 : -1) * 45 + Math.sin(frac * Math.PI * 14) * 300;
    pts.push(offsetMeters(SHANGHAI_CENTER.lat, SHANGHAI_CENTER.lon, eastM, northM));
  }
  return pts;
}
