import type { SyntheticTrackPoint } from './gps-tracks';

export function escapeXml(text: string): string {
  return text
    .replace(
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      ''
    )
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface GpxBuildOptions {
  name?: string;
  type?: string;
  startTimeIso: string;
  records: ReadonlyArray<SyntheticTrackPoint>;
  extensionVersion?: 'v1' | 'v2' | 'bare-hr' | 'none';
  includeElevation?: boolean;
  includeTime?: boolean;
  includeCadence?: boolean;
}

export function buildGpxDocument(opts: GpxBuildOptions): string {
  const extVer = opts.extensionVersion ?? 'v1';
  const includeEle = opts.includeElevation ?? true;
  const includeTime = opts.includeTime ?? true;
  const includeCad = opts.includeCadence ?? true;
  const startMs = Date.parse(opts.startTimeIso);

  const nsDecl =
    extVer === 'v2'
      ? 'xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v2"'
      : extVer === 'v1'
        ? 'xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1"'
        : '';

  if (includeTime && !Number.isFinite(startMs)) {
    throw new RangeError(`Invalid GPX startTimeIso: "${opts.startTimeIso}"`);
  }

  const trkpts = opts.records
    .map((pt) => {
      const lines: string[] = [`      <trkpt lat="${pt.lat.toFixed(6)}" lon="${pt.lon.toFixed(6)}">`];
      if (includeEle) {
        lines.push(`        <ele>${pt.elevationM.toFixed(1)}</ele>`);
      }
      if (includeTime) {
        const iso = new Date(startMs + pt.timeOffsetSec * 1000).toISOString();
        lines.push(`        <time>${iso}</time>`);
      }
      if (extVer === 'v1' || extVer === 'v2') {
        if (pt.hr !== undefined || (includeCad && pt.cadence !== undefined)) {
          lines.push('        <extensions>');
          lines.push('          <gpxtpx:TrackPointExtension>');
          if (pt.hr !== undefined) {
            lines.push(`            <gpxtpx:hr>${pt.hr}</gpxtpx:hr>`);
          }
          if (includeCad && pt.cadence !== undefined) {
            lines.push(`            <gpxtpx:cad>${pt.cadence}</gpxtpx:cad>`);
          }
          lines.push('          </gpxtpx:TrackPointExtension>');
          lines.push('        </extensions>');
        }
      } else if (extVer === 'bare-hr' && pt.hr !== undefined) {
        lines.push(`        <extensions><hr>${pt.hr}</hr></extensions>`);
      }
      lines.push('      </trkpt>');
      return lines.join('\n');
    })
    .join('\n');

  const emitMetadataTime = includeTime || Number.isFinite(startMs);
  const metadataBlock = emitMetadataTime
    ? ['  <metadata>', `    <time>${escapeXml(opts.startTimeIso)}</time>`, '  </metadata>']
    : [];

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<gpx version="1.1" creator="ForgeStride-E2E" xmlns="http://www.topografix.com/GPX/1/1"${nsDecl ? ` ${nsDecl}` : ''}>`,
    ...metadataBlock,
    '  <trk>',
    `    <name>${escapeXml(opts.name ?? 'Synthetic Run')}</name>`,
    `    <type>${escapeXml(opts.type ?? 'running')}</type>`,
    ...(opts.records.length > 0
      ? ['    <trkseg>', trkpts, '    </trkseg>']
      : ['    <trkseg></trkseg>']),
    '  </trk>',
    '</gpx>',
  ].join('\n');
}

export function buildEmptyGpx(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="ForgeStride-E2E" xmlns="http://www.topografix.com/GPX/1/1">',
    '  <trk><name>Empty</name><trkseg></trkseg></trk>',
    '</gpx>',
  ].join('\n');
}

export function buildMalformedGpx(): string {
  return '<?xml version="1.0"?><gpx><trk><trkseg><trkpt lat="31.23" lon="121.47"></gpx>';
}

export function buildInvalidCoordGpx(): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="ForgeStride-E2E" xmlns="http://www.topografix.com/GPX/1/1">',
    '  <trk><name>BadCoords</name><trkseg>',
    '    <trkpt lat="999.0" lon="-500.0"><time>2026-11-05T05:00:00Z</time></trkpt>',
    '    <trkpt lat="abc" lon="def"><time>2026-11-05T05:01:00Z</time></trkpt>',
    '  </trkseg></trk>',
    '</gpx>',
  ].join('\n');
}
