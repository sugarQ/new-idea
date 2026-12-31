import type { TextStyle } from 'react-native';

export type ThemeMode = 'dark' | 'light';
export type HeatmapBandKey = 'ready' | 'good' | 'fatigued' | 'depleted';

export interface ThemeTokens {
  mode: ThemeMode;
  bgCanvas: string;
  bgSurface: string;
  bgElevated: string;
  borderSubtle: string;
  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  brandAccent: string;
  brandAccentText: string;
  semanticCardio: string;
  semanticCardioText: string;
  semanticCaution: string;
  semanticDanger: string;
}

export const DARK_TOKENS: ThemeTokens = {
  mode: 'dark',
  bgCanvas: '#0A0B0E',
  bgSurface: '#13161C',
  bgElevated: '#1C2029',
  borderSubtle: 'rgba(255,255,255,0.08)',
  textPrimary: '#F4F6FA',
  textSecondary: '#9CA3AF',
  textMuted: '#8891A1',
  brandAccent: '#C6FF00',
  brandAccentText: '#0A0B0E',
  semanticCardio: '#38BDF8',
  semanticCardioText: '#38BDF8',
  semanticCaution: '#F59E0B',
  semanticDanger: '#FF6B6D',
};

export const LIGHT_TOKENS: ThemeTokens = {
  mode: 'light',
  bgCanvas: '#F6F6F3',
  bgSurface: '#FFFFFF',
  bgElevated: '#EFEFE9',
  borderSubtle: 'rgba(17,24,39,0.08)',
  textPrimary: '#111318',
  textSecondary: '#4B525E',
  textMuted: '#606775',
  brandAccent: '#3C6200',
  brandAccentText: '#FFFFFF',
  semanticCardio: '#03629A',
  semanticCardioText: '#03629A',
  semanticCaution: '#8A4B00',
  semanticDanger: '#B91C1C',
};

export const HEATMAP_BAND_COLORS_DARK: Readonly<Record<HeatmapBandKey, string>> = {
  ready: '#38BDF8',
  good: '#A3E635',
  fatigued: '#F59E0B',
  depleted: '#FF6B6D',
};

export const HEATMAP_BAND_COLORS_LIGHT: Readonly<Record<HeatmapBandKey, string>> = {
  ready: '#03629A',
  good: '#3C6200',
  fatigued: '#8A4B00',
  depleted: '#B91C1C',
};

export function getHeatmapBandColor(
  band: HeatmapBandKey | { id: HeatmapBandKey; colorDark?: string; colorLight?: string },
  mode: ThemeMode
): string {
  const id = typeof band === 'string' ? band : band.id;
  if (mode === 'light') {
    return HEATMAP_BAND_COLORS_LIGHT[id];
  }
  return HEATMAP_BAND_COLORS_DARK[id];
}

function parseHexToRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  }
  if (/^[0-9a-fA-F]{3}$/.test(clean)) {
    const r = clean.charAt(0);
    const g = clean.charAt(1);
    const b = clean.charAt(2);
    return [
      Number.parseInt(r + r, 16),
      Number.parseInt(g + g, 16),
      Number.parseInt(b + b, 16),
    ];
  }
  return null;
}

function relativeLuminance(rgb: [number, number, number]): number {
  const transform = (channel: number): number => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * transform(rgb[0]) + 0.7152 * transform(rgb[1]) + 0.0722 * transform(rgb[2]);
}

function contrastRatioRgb(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

export function getContrastTextOn(solidHex: string): '#0A0B0E' | '#FFFFFF' {
  const bg = parseHexToRgb(solidHex);
  if (!bg) return '#FFFFFF';
  const darkContrast = contrastRatioRgb(bg, [10, 11, 14]);
  const whiteContrast = contrastRatioRgb(bg, [255, 255, 255]);
  return darkContrast >= whiteContrast ? '#0A0B0E' : '#FFFFFF';
}

export const MIN_TOUCH_TARGET_PT = 44;

export const tabularNumsStyle: TextStyle = {
  fontVariant: ['tabular-nums'],
};
