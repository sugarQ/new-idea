import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Polygon, Polyline, Rect } from 'react-native-svg';
import { decodePolyline } from '@forgestride/science-engine';
import { RADAR_AXES, type RadarAxis } from '@forgestride/shared-types';
import { buildHexagonChartGeometry } from '@/features/insights/view-models';
import type { PosterRenderSpec } from '@/services/poster-renderer';
import { tabularNumsStyle } from '@/theme/tokens';

export interface PosterCanvasProps {
  spec: PosterRenderSpec;
  previewWidth?: number;
  showCheckerboard?: boolean;
  forExport?: boolean;
}

export interface PosterCanvasPalette {
  bgColor: string;
  fgPrimary: string;
  fgSecondary: string;
  accent: string;
  cardioAccent: string;
  borderColor: string;
}

export function getPosterCanvasPalette(
  skin: PosterRenderSpec['skin'],
  textColor: PosterRenderSpec['textColor']
): PosterCanvasPalette {
  const isTransparent = skin === 'transparent_overlay';
  const isSwiss = skin === 'swiss_editorial';
  const isDarkInkSticker = isTransparent && textColor === 'black';

  return {
    bgColor: isTransparent ? 'transparent' : isSwiss ? '#F6F6F3' : '#0A0B0E',
    fgPrimary: isTransparent
      ? textColor === 'black'
        ? '#111318'
        : textColor === 'lime'
          ? '#C6FF00'
          : '#FFFFFF'
      : isSwiss
        ? '#111318'
        : '#F4F6FA',
    fgSecondary: isTransparent
      ? textColor === 'black'
        ? 'rgba(17,19,24,0.82)'
        : 'rgba(255,255,255,0.86)'
      : isSwiss
        ? '#4B525E'
        : '#9CA3AF',
    accent: isSwiss || isDarkInkSticker ? '#3C6200' : '#C6FF00',
    cardioAccent: isSwiss || isDarkInkSticker ? '#03629A' : '#38BDF8',
    borderColor: isTransparent
      ? isDarkInkSticker
        ? 'rgba(17,19,24,0.22)'
        : 'rgba(255,255,255,0.22)'
      : isSwiss
        ? 'rgba(17,24,39,0.12)'
        : 'rgba(255,255,255,0.10)',
  };
}

export const CHECKERBOARD_COLORS = {
  dark: { base: '#252A34', tile: '#363C48' },
  light: { base: '#FFFFFF', tile: '#E6E8EC' },
} as const;

export type CheckerboardVariant = keyof typeof CHECKERBOARD_COLORS;

/**
 * Preview-only checkerboard underlay rendered OUTSIDE `captureRef` so exported
 * `transparent_overlay` PNGs preserve true RGBA alpha transparency.
 */
export function CheckerboardUnderlay({
  width,
  height,
  borderRadius = 16,
  variant = 'dark',
}: {
  width: number;
  height: number;
  borderRadius?: number;
  variant?: CheckerboardVariant;
}) {
  const { base, tile } = CHECKERBOARD_COLORS[variant];
  const tiles = useMemo(() => {
    const cell = 18;
    const cols = Math.ceil(width / cell);
    const rows = Math.ceil(height / cell);
    const list: Array<{ x: number; y: number }> = [];
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if ((r + c) % 2 === 0) {
          list.push({ x: c * cell, y: r * cell });
        }
      }
    }
    return { cell, list };
  }, [width, height]);

  return (
    <View
      style={[
        StyleSheet.absoluteFill,
        { backgroundColor: base, borderRadius, overflow: 'hidden' },
      ]}
      pointerEvents="none"
    >
      <Svg width={width} height={height}>
        {tiles.list.map((t, i) => (
          <Rect key={i} x={t.x} y={t.y} width={tiles.cell} height={tiles.cell} fill={tile} />
        ))}
      </Svg>
    </View>
  );
}

function normalizePolylinePoints(encoded: string, w: number, h: number, pad = 16): string {
  try {
    const pts = decodePolyline(encoded);
    if (pts.length < 2) return '';
    const lats = pts.map((p) => p.lat);
    const lons = pts.map((p) => p.lon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const latSpan = Math.max(0.0001, maxLat - minLat);
    const lonSpan = Math.max(0.0001, maxLon - minLon);
    const innerW = w - pad * 2;
    const innerH = h - pad * 2;
    const scale = Math.min(innerW / lonSpan, innerH / latSpan);
    const offsetX = (w - lonSpan * scale) / 2;
    const offsetY = (h - latSpan * scale) / 2;
    return pts
      .map((p) => {
        const x = offsetX + (p.lon - minLon) * scale;
        const y = h - (offsetY + (p.lat - minLat) * scale);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  } catch {
    return '';
  }
}

export function PosterCanvas({
  spec,
  previewWidth = 312,
  showCheckerboard = true,
  forExport = false,
}: PosterCanvasProps) {
  const aspect = spec.heightPx / spec.widthPx;
  const previewHeight = Math.round(previewWidth * aspect);

  const isTransparent = spec.skin === 'transparent_overlay';
  const isSwiss = spec.skin === 'swiss_editorial';
  const palette = getPosterCanvasPalette(spec.skin, spec.textColor);
  const { bgColor, fgPrimary, fgSecondary, accent, cardioAccent, borderColor } = palette;
  const checkerboardVariant: CheckerboardVariant =
    isTransparent && spec.textColor === 'black' ? 'light' : 'dark';
  const renderCheckerboard = isTransparent && showCheckerboard && !forExport;

  const textShadowStyle =
    isTransparent && spec.shadowOpacity > 0
      ? {
          textShadowColor:
            spec.textColor === 'black'
              ? `rgba(255,255,255,${spec.shadowOpacity.toFixed(2)})`
              : `rgba(0,0,0,${spec.shadowOpacity.toFixed(2)})`,
          textShadowOffset: { width: 0, height: 2 },
          textShadowRadius: 6,
        }
      : undefined;

  const polylineStr = useMemo(() => {
    if (spec.posterType !== 'cardio_session' || !spec.payload.routePolyline) return '';
    return normalizePolylinePoints(spec.payload.routePolyline, previewWidth - 40, 120, 14);
  }, [spec.posterType, spec.payload.routePolyline, previewWidth]);

  const radarGeom = useMemo(() => {
    if (spec.posterType !== 'hexagon_card') return null;
    const axisScores: Partial<Record<RadarAxis, number>> = {};
    const unlocked: RadarAxis[] = [];
    for (const axis of RADAR_AXES) {
      const val = spec.payload.axisScores?.[axis];
      if (typeof val === 'number' && Number.isFinite(val)) {
        axisScores[axis] = val;
        unlocked.push(axis);
      }
    }
    return buildHexagonChartGeometry(axisScores, unlocked, 156, 56);
  }, [spec.posterType, spec.payload.axisScores]);

  return (
    <View
      style={[
        styles.frame,
        {
          width: previewWidth,
          height: previewHeight,
          backgroundColor: renderCheckerboard
            ? CHECKERBOARD_COLORS[checkerboardVariant].base
            : isTransparent
              ? 'transparent'
              : bgColor,
          borderColor: forExport && isTransparent ? 'transparent' : borderColor,
          borderWidth: forExport && isTransparent ? 0 : 1,
          borderRadius: forExport && isTransparent ? 0 : 16,
        },
      ]}
    >
      {renderCheckerboard ? (
        <CheckerboardUnderlay
          width={previewWidth}
          height={previewHeight}
          borderRadius={0}
          variant={checkerboardVariant}
        />
      ) : null}

      <View
        style={[
          styles.innerCanvas,
          { backgroundColor: bgColor },
        ]}
      >
        {!isTransparent ? (
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            <Svg width={previewWidth} height={previewHeight}>
              <Line x1={0} y1={52} x2={previewWidth} y2={52} stroke={borderColor} strokeWidth={1} />
              <Line
                x1={previewWidth - 46}
                y1={0}
                x2={previewWidth - 46}
                y2={previewHeight}
                stroke={borderColor}
                strokeWidth={0.75}
              />
              {!isSwiss ? (
                <Circle
                  cx={previewWidth - 20}
                  cy={24}
                  r={64}
                  fill={spec.posterType === 'cardio_session' ? cardioAccent : accent}
                  fillOpacity={0.08}
                />
              ) : null}
            </Svg>
          </View>
        ) : null}

        <View style={styles.topMeta}>
          <Text style={[styles.brandTag, textShadowStyle, { color: accent }]}>
            {spec.posterType === 'cardio_session'
              ? 'CARDIO TELEMETRY'
              : spec.posterType === 'hybrid_recap'
                ? 'HYBRID RECAP'
                : spec.posterType === 'hexagon_card'
                  ? 'HEXAGON TIER'
                  : 'STRENGTH SESSION'}
          </Text>
          <Text style={[styles.dateText, tabularNumsStyle, textShadowStyle, { color: fgSecondary }]}>
            {spec.payload.dateLabel}
          </Text>
        </View>

        <View style={styles.titleBlock}>
          <Text style={[styles.title, textShadowStyle, { color: fgPrimary }]} numberOfLines={2}>
            {spec.payload.title}
          </Text>
          <Text style={[styles.subtitle, textShadowStyle, { color: fgSecondary }]} numberOfLines={2}>
            {spec.payload.subtitle}
          </Text>
        </View>

        {spec.posterType === 'cardio_session' && polylineStr ? (
          <View
            style={[
              styles.visualBox,
              { borderColor, backgroundColor: isTransparent ? 'transparent' : 'rgba(56,189,248,0.06)' },
            ]}
          >
            <Svg width={previewWidth - 40} height={116}>
              <Polyline
                points={polylineStr}
                fill="none"
                stroke={cardioAccent}
                strokeWidth={3}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </Svg>
          </View>
        ) : null}

        {spec.posterType === 'hexagon_card' && radarGeom ? (
          <View style={styles.radarWrap}>
            <Svg width={156} height={156} viewBox="0 0 156 156">
              {radarGeom.gridPolygons.map((pts, i) => (
                <Polygon key={i} points={pts} fill="none" stroke={borderColor} strokeWidth={1} />
              ))}
              <Polygon
                points={radarGeom.valuePolygon}
                fill={accent}
                fillOpacity={0.28}
                stroke={accent}
                strokeWidth={2}
              />
            </Svg>
            {spec.payload.tierName ? (
              <Text style={[styles.tierLabel, tabularNumsStyle, textShadowStyle, { color: accent }]}>
                {spec.payload.tierName}
                {typeof spec.payload.totalScore === 'number' && Number.isFinite(spec.payload.totalScore)
                  ? ` · ${spec.payload.totalScore.toFixed(1)}`
                  : ''}
              </Text>
            ) : null}
          </View>
        ) : null}

        <View style={styles.metricsGrid}>
          {spec.payload.metrics.slice(0, 4).map((m) => {
            const valColor =
              m.accent === 'cardio'
                ? cardioAccent
                : m.accent === 'strength'
                  ? accent
                  : fgPrimary;
            return (
              <View
                key={m.label}
                style={[
                  styles.metricCell,
                  {
                    borderColor,
                    backgroundColor: isTransparent
                      ? 'rgba(0,0,0,0.0)'
                      : isSwiss
                        ? '#FFFFFF'
                        : 'rgba(255,255,255,0.04)',
                  },
                ]}
              >
                <Text style={[styles.metricLabel, textShadowStyle, { color: fgSecondary }]}>
                  {m.label}
                </Text>
                <Text style={[styles.metricVal, tabularNumsStyle, textShadowStyle, { color: valColor }]}>
                  {m.value}
                </Text>
              </View>
            );
          })}
        </View>

        {spec.showPrHighlights && spec.payload.prHighlights && spec.payload.prHighlights.length > 0 ? (
          <View style={[styles.prRow, { borderColor: accent }]}>
            <Text style={[styles.prText, textShadowStyle, { color: accent }]} numberOfLines={1}>
              PR · {spec.payload.prHighlights.slice(0, 2).join('  /  ')}
            </Text>
          </View>
        ) : null}

        <View style={styles.footerRow}>
          <Text
            style={[styles.dimMeta, tabularNumsStyle, textShadowStyle, { color: fgSecondary }]}
            numberOfLines={1}
          >
            {spec.widthPx}×{spec.heightPx} px · {spec.hasAlpha ? 'RGBA 透明通道' : 'PNG'}
          </Text>
          {spec.watermarkEnabled ? (
            <Text
              style={[styles.watermark, textShadowStyle, { color: fgSecondary }]}
              numberOfLines={1}
            >
              {spec.watermarkText}
            </Text>
          ) : null}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    alignSelf: 'center',
  },
  innerCanvas: {
    flex: 1,
    padding: 18,
    justifyContent: 'space-between',
    gap: 10,
  },
  topMeta: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  brandTag: { fontSize: 10, fontWeight: '800', letterSpacing: 1.2 },
  dateText: { fontSize: 10, fontWeight: '600' },
  titleBlock: { gap: 4 },
  title: { fontSize: 22, fontWeight: '900', letterSpacing: -0.4 },
  subtitle: { fontSize: 12, lineHeight: 16 },
  visualBox: {
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  radarWrap: { alignItems: 'center', gap: 2 },
  tierLabel: { fontSize: 13, fontWeight: '800' },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  metricCell: {
    width: '47%',
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
    gap: 2,
  },
  metricLabel: { fontSize: 10, fontWeight: '600' },
  metricVal: { fontSize: 17, fontWeight: '900' },
  prRow: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5,
    alignSelf: 'flex-start',
  },
  prText: { fontSize: 10, fontWeight: '800' },
  footerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 4,
  },
  dimMeta: { fontSize: 9, fontWeight: '600', flexShrink: 1 },
  watermark: { fontSize: 10, fontWeight: '700', letterSpacing: 0.4, flexShrink: 1 },
});
