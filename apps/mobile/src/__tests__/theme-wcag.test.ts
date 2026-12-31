import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { getHeatmapBand } from '@forgestride/science-engine';
import {
  DARK_TOKENS,
  HEATMAP_BAND_COLORS_DARK,
  HEATMAP_BAND_COLORS_LIGHT,
  LIGHT_TOKENS,
  MIN_TOUCH_TARGET_PT,
  getContrastTextOn,
  getHeatmapBandColor,
} from '@/theme/tokens';

vi.mock('react-native', () => ({
  StyleSheet: {
    create: <T,>(styles: T): T => styles,
    absoluteFill: {},
  },
  Text: 'Text',
  View: 'View',
}));

vi.mock('react-native-svg', () => ({
  default: 'Svg',
  Circle: 'Circle',
  Line: 'Line',
  Polygon: 'Polygon',
  Polyline: 'Polyline',
  Rect: 'Rect',
}));

import { CHECKERBOARD_COLORS, getPosterCanvasPalette } from '@/components/PosterCanvas';

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function compositeOver(fgHex: string, bgHex: string, alpha: number): string {
  const [fr, fg, fb] = hexToRgb(fgHex);
  const [br, bg, bb] = hexToRgb(bgHex);
  const blend = (f: number, b: number) =>
    Math.round(f * alpha + b * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  return `#${blend(fr, br)}${blend(fg, bg)}${blend(fb, bb)}`;
}

function collectSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('Dual-theme WCAG 2.1 AA compliance & token parity', () => {
  it('enforces exact key parity between DARK_TOKENS and LIGHT_TOKENS', () => {
    expect(Object.keys(DARK_TOKENS).sort()).toEqual(Object.keys(LIGHT_TOKENS).sort());
    expect(MIN_TOUCH_TARGET_PT).toBeGreaterThanOrEqual(44);
  });

  it('passes >= 4.5:1 across all DARK_TOKENS surfaces and 0x22 tinted badges', () => {
    const bgs = [DARK_TOKENS.bgCanvas, DARK_TOKENS.bgSurface, DARK_TOKENS.bgElevated];
    const fgs = [
      DARK_TOKENS.textPrimary,
      DARK_TOKENS.textSecondary,
      DARK_TOKENS.textMuted,
      DARK_TOKENS.brandAccent,
      DARK_TOKENS.semanticCardio,
      DARK_TOKENS.semanticCardioText,
      DARK_TOKENS.semanticCaution,
      DARK_TOKENS.semanticDanger,
    ];
    for (const fg of fgs) {
      for (const bg of bgs) {
        expect(contrastRatio(fg, bg), `dark ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrastRatio(DARK_TOKENS.brandAccentText, DARK_TOKENS.brandAccent)).toBeGreaterThanOrEqual(4.5);

    const alpha = 0x22 / 255;
    for (const fg of [
      DARK_TOKENS.brandAccent,
      DARK_TOKENS.semanticCardio,
      DARK_TOKENS.semanticCaution,
      DARK_TOKENS.semanticDanger,
    ]) {
      for (const bg of [DARK_TOKENS.bgSurface, DARK_TOKENS.bgElevated]) {
        const badgeBg = compositeOver(fg, bg, alpha);
        expect(contrastRatio(fg, badgeBg), `dark badge ${fg} on ${badgeBg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('passes >= 4.5:1 across all LIGHT_TOKENS text-safe pairs, 0x22 badges, and heatmap colors', () => {
    const bgs = [LIGHT_TOKENS.bgCanvas, LIGHT_TOKENS.bgSurface, LIGHT_TOKENS.bgElevated];
    const fgs = [
      LIGHT_TOKENS.textPrimary,
      LIGHT_TOKENS.textSecondary,
      LIGHT_TOKENS.textMuted,
      LIGHT_TOKENS.brandAccent,
      LIGHT_TOKENS.semanticCardio,
      LIGHT_TOKENS.semanticCardioText,
      LIGHT_TOKENS.semanticCaution,
      LIGHT_TOKENS.semanticDanger,
    ];
    for (const fg of fgs) {
      for (const bg of bgs) {
        expect(contrastRatio(fg, bg), `light ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(contrastRatio(LIGHT_TOKENS.brandAccentText, LIGHT_TOKENS.brandAccent)).toBeGreaterThanOrEqual(4.5);

    const alpha = 0x22 / 255;
    for (const fg of [
      LIGHT_TOKENS.brandAccent,
      LIGHT_TOKENS.semanticCardio,
      LIGHT_TOKENS.semanticCardioText,
      LIGHT_TOKENS.semanticCaution,
      LIGHT_TOKENS.semanticDanger,
    ]) {
      for (const bg of [LIGHT_TOKENS.bgSurface, LIGHT_TOKENS.bgElevated]) {
        const badgeBg = compositeOver(fg, bg, alpha);
        expect(contrastRatio(fg, badgeBg), `light badge ${fg} on ${badgeBg}`).toBeGreaterThanOrEqual(4.5);
      }
    }

    for (const band of ['ready', 'good', 'fatigued', 'depleted'] as const) {
      const darkHex = getHeatmapBandColor(band, 'dark');
      const lightHex = getHeatmapBandColor(band, 'light');
      expect(darkHex).toBe(HEATMAP_BAND_COLORS_DARK[band]);
      expect(lightHex).toBe(HEATMAP_BAND_COLORS_LIGHT[band]);
      for (const bg of bgs) {
        expect(contrastRatio(lightHex, bg), `heatmap light ${band} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
      for (const bg of [LIGHT_TOKENS.bgSurface, LIGHT_TOKENS.bgElevated]) {
        const badgeBg = compositeOver(lightHex, bg, alpha);
        expect(
          contrastRatio(lightHex, badgeBg),
          `heatmap light 0x22 badge ${band} on ${badgeBg}`
        ).toBeGreaterThanOrEqual(4.5);
      }
      for (const bg of [DARK_TOKENS.bgSurface, DARK_TOKENS.bgElevated]) {
        const badgeBg = compositeOver(darkHex, bg, alpha);
        expect(
          contrastRatio(darkHex, badgeBg),
          `heatmap dark 0x22 badge ${band} on ${badgeBg}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('matches @forgestride/science-engine getHeatmapBand() colors across all 4 bands', () => {
    const samples: ReadonlyArray<{ score: number; band: 'ready' | 'good' | 'fatigued' | 'depleted' }> = [
      { score: 95, band: 'ready' },
      { score: 75, band: 'good' },
      { score: 50, band: 'fatigued' },
      { score: 20, band: 'depleted' },
    ];
    for (const { score, band } of samples) {
      const engineBand = getHeatmapBand(score);
      expect(engineBand.id).toBe(band);
      expect(HEATMAP_BAND_COLORS_DARK[band]).toBe(engineBand.colorDark);
      expect(HEATMAP_BAND_COLORS_LIGHT[band]).toBe(engineBand.colorLight);
    }
  });

  it('picks high-contrast solid button text via getContrastTextOn', () => {
    expect(getContrastTextOn(DARK_TOKENS.brandAccent)).toBe('#0A0B0E');
    expect(getContrastTextOn(LIGHT_TOKENS.brandAccent)).toBe('#FFFFFF');
    expect(getContrastTextOn(LIGHT_TOKENS.semanticCaution)).toBe('#FFFFFF');
    expect(getContrastTextOn(LIGHT_TOKENS.semanticDanger)).toBe('#FFFFFF');

    for (const [mode, palette] of [
      ['dark', DARK_TOKENS],
      ['light', LIGHT_TOKENS],
    ] as const) {
      for (const tokenName of [
        'brandAccent',
        'semanticCardio',
        'semanticCaution',
        'semanticDanger',
      ] as const) {
        const bg = palette[tokenName];
        const fg = getContrastTextOn(bg);
        expect(
          contrastRatio(fg, bg),
          `${mode} getContrastTextOn(${tokenName}=${bg}) -> ${fg}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('prevents hardcoded #0A0B0E/#FF4D4F text regressions on semantic or brand backgrounds', () => {
    const mobileRoot = fileURLToPath(new URL('../..', import.meta.url));
    const files = [
      ...collectSourceFiles(join(mobileRoot, 'app')),
      ...collectSourceFiles(join(mobileRoot, 'src')),
    ];
    const violations: string[] = [];

    for (const file of files) {
      const rel = relative(mobileRoot, file).replace(/\\/g, '/');
      if (rel === 'src/theme/tokens.ts') continue;
      const content = readFileSync(file, 'utf8');
      const lineOf = (offset: number) => content.slice(0, offset).split(/\r?\n/).length;

      for (const match of content.matchAll(/#ff4d4f/gi)) {
        violations.push(`${rel}:${lineOf(match.index ?? 0)}: hardcoded #FF4D4F`);
      }

      // Catch single-line and multiline color properties (including ternaries/calls with commas).
      const colorDeclRe = /\bcolor\s*:\s*(?:[^,;{}()]|\([^)]*\))+/gi;
      let allowlistedAuthCount = 0;
      for (const match of content.matchAll(colorDeclRe)) {
        const expr = match[0];
        if (!/['"]#0a0b0e['"]/i.test(expr)) continue;
        const normalized = expr.replace(/\s+/g, ' ').trim();
        // Apple button in auth.tsx explicitly renders #0A0B0E on a pure #FFFFFF background in dark mode.
        if (
          rel === 'app/auth.tsx' &&
          normalized === "color: tokens.mode === 'dark' ? '#0A0B0E' : '#FFFFFF'" &&
          allowlistedAuthCount === 0
        ) {
          allowlistedAuthCount += 1;
          continue;
        }
        violations.push(`${rel}:${lineOf(match.index ?? 0)}: hardcoded '#0A0B0E' text color`);
      }
    }

    expect(violations).toEqual([]);
  });

  it('passes >= 4.5:1 across PosterCanvas transparent sticker checkerboards and avoids archived row dimming', () => {
    const resolveColorOn = (fg: string, bg: string): string => {
      const rgbaMatch = /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/i.exec(fg);
      if (!rgbaMatch) return fg;
      const r = Number(rgbaMatch[1]).toString(16).padStart(2, '0');
      const g = Number(rgbaMatch[2]).toString(16).padStart(2, '0');
      const b = Number(rgbaMatch[3]).toString(16).padStart(2, '0');
      return compositeOver(`#${r}${g}${b}`, bg, Number(rgbaMatch[4]));
    };

    const lightTiles = [CHECKERBOARD_COLORS.light.base, CHECKERBOARD_COLORS.light.tile];
    const blackPalette = getPosterCanvasPalette('transparent_overlay', 'black');
    for (const bg of lightTiles) {
      for (const [label, fg] of [
        ['fgPrimary', blackPalette.fgPrimary],
        ['fgSecondary', blackPalette.fgSecondary],
        ['accent', blackPalette.accent],
        ['cardioAccent', blackPalette.cardioAccent],
      ] as const) {
        const effectiveFg = resolveColorOn(fg, bg);
        expect(
          contrastRatio(effectiveFg, bg),
          `light checkerboard black ${label} (${effectiveFg}) on ${bg}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    const darkTiles = [CHECKERBOARD_COLORS.dark.base, CHECKERBOARD_COLORS.dark.tile];
    for (const textColor of ['white', 'lime'] as const) {
      const palette = getPosterCanvasPalette('transparent_overlay', textColor);
      for (const bg of darkTiles) {
        for (const [label, fg] of [
          ['fgPrimary', palette.fgPrimary],
          ['fgSecondary', palette.fgSecondary],
          ['accent', palette.accent],
          ['cardioAccent', palette.cardioAccent],
        ] as const) {
          const effectiveFg = resolveColorOn(fg, bg);
          expect(
            contrastRatio(effectiveFg, bg),
            `dark checkerboard ${textColor} ${label} (${effectiveFg}) on ${bg}`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }

    const mobileRoot = fileURLToPath(new URL('../..', import.meta.url));
    const posterCanvasSrc = readFileSync(join(mobileRoot, 'src/components/PosterCanvas.tsx'), 'utf8');
    const studioSrc = readFileSync(join(mobileRoot, 'app/poster/studio.tsx'), 'utf8');
    const exercisesSrc = readFileSync(join(mobileRoot, 'app/exercises/index.tsx'), 'utf8');

    expect(posterCanvasSrc).toContain("isTransparent && spec.textColor === 'black' ? 'light' : 'dark'");
    expect(studioSrc).toContain("variant={spec.textColor === 'black' ? 'light' : 'dark'}");
    expect(studioSrc).toContain('showCheckerboard={false}');
    expect(studioSrc).toContain("forExport={spec.skin === 'transparent_overlay'}");
    expect(exercisesSrc).not.toMatch(/opacity\s*:\s*archived/);
    expect(exercisesSrc).not.toMatch(/opacity\s*:\s*0\.6\b/);
  });
});
