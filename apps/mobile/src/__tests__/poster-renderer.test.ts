import { describe, expect, it, vi } from 'vitest';
import {
  FREE_TIER_LIMITS,
  POSTER_RATIOS,
  POSTER_SKINS,
  POSTER_TEXT_COLORS,
  POSTER_TYPES,
} from '@forgestride/shared-types';
import {
  DEFAULT_POSTER_WATERMARK_TEXT,
  PosterFontNotReadyError,
  buildPosterRenderSpec,
  createPosterRendererAdapter,
  getLockedPosterDimensions,
} from '@/services/poster-renderer';

const BASE_PAYLOAD = {
  title: '下肢力量课',
  subtitle: '深蹲 + RDL',
  dateLabel: '2026-11-05',
  metrics: [{ label: '负荷', value: '82.1 AU', accent: 'strength' as const }],
};

describe('poster-renderer pure spec matrix & lifecycle', () => {
  it('supports full 4×3×3 matrix with locked exact pixels and alpha transparency flag', () => {
    const expectedDims = {
      '3:4': { widthPx: 1242, heightPx: 1656 },
      '9:16': { widthPx: 1080, heightPx: 1920 },
      '1:1': { widthPx: 1080, heightPx: 1080 },
    } as const;

    let count = 0;
    for (const posterType of POSTER_TYPES) {
      for (const skin of POSTER_SKINS) {
        for (const ratio of POSTER_RATIOS) {
          const spec = buildPosterRenderSpec({
            posterType,
            skin,
            ratio,
            fontsLoaded: true,
            tier: 'founding_free',
            payload: BASE_PAYLOAD,
          });
          expect(spec.widthPx).toBe(expectedDims[ratio].widthPx);
          expect(spec.heightPx).toBe(expectedDims[ratio].heightPx);
          expect(getLockedPosterDimensions(ratio)).toEqual(expectedDims[ratio]);
          expect(spec.hasAlpha).toBe(skin === 'transparent_overlay');
          expect(spec.watermarkText).toBe(DEFAULT_POSTER_WATERMARK_TEXT);
          count += 1;
        }
      }
    }
    expect(count).toBe(36);
  });

  it('supports all 3 sticker text colors and clamps drop shadow opacity', () => {
    for (const textColor of POSTER_TEXT_COLORS) {
      const spec = buildPosterRenderSpec({
        posterType: 'cardio_session',
        skin: 'transparent_overlay',
        ratio: '9:16',
        textColor,
        shadowOpacity: 1.8,
        fontsLoaded: true,
        tier: 'pro',
        payload: BASE_PAYLOAD,
      });
      expect(spec.textColor).toBe(textColor);
      expect(spec.shadowOpacity).toBe(1);
      expect(spec.hasAlpha).toBe(true);
    }
  });

  it('enforces FREE_TIER_LIMITS for free tier vs founding_free/pro', () => {
    const freeSpec = buildPosterRenderSpec({
      posterType: 'hybrid_recap',
      skin: 'transparent_overlay',
      ratio: '3:4',
      watermarkEnabled: false,
      fontsLoaded: true,
      tier: 'free',
      payload: BASE_PAYLOAD,
    });
    expect(FREE_TIER_LIMITS.posterSkins).toContain(freeSpec.skin);
    expect(freeSpec.skin).toBe('cyber_dark');
    expect(freeSpec.hasAlpha).toBe(false);
    expect(freeSpec.watermarkEnabled).toBe(true);
    expect(freeSpec.entitlements.skinLocked).toBe(true);
    expect(freeSpec.entitlements.watermarkLocked).toBe(true);

    const foundingSpec = buildPosterRenderSpec({
      posterType: 'hybrid_recap',
      skin: 'transparent_overlay',
      ratio: '3:4',
      watermarkEnabled: false,
      fontsLoaded: true,
      tier: 'founding_free',
      payload: BASE_PAYLOAD,
    });
    expect(foundingSpec.skin).toBe('transparent_overlay');
    expect(foundingSpec.hasAlpha).toBe(true);
    expect(foundingSpec.watermarkEnabled).toBe(false);
  });

  it('blocks export when fontsLoaded is false', async () => {
    const adapter = createPosterRendererAdapter();
    const spec = buildPosterRenderSpec({
      posterType: 'hexagon_card',
      skin: 'cyber_dark',
      ratio: '1:1',
      fontsLoaded: false,
      payload: BASE_PAYLOAD,
    });
    await expect(adapter.renderCard(spec)).rejects.toBeInstanceOf(PosterFontNotReadyError);
  });

  it('cleans up temp files in finally on BOTH success and error of saveToPhotos & shareFile', async () => {
    const deleted: string[] = [];
    const fileSystem = {
      deleteIfExists: vi.fn(async (uri: string) => {
        deleted.push(uri);
        return true;
      }),
    };
    const snapshotEngine = {
      captureToTempFile: vi.fn(async (spec) => ({
        tmpFileUri: `file:///tmp/${spec.posterType}.png`,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        hasAlpha: spec.hasAlpha,
        engine: 'view_shot' as const,
      })),
    };

    // Success path
    const okAdapter = createPosterRendererAdapter({
      snapshotEngine,
      fileSystem,
      mediaLibrary: {
        requestWritePermission: vi.fn(async () => ({ granted: true })),
        createAsset: vi.fn(async () => ({ id: 'asset-1' })),
      },
      sharing: {
        isAvailable: vi.fn(async () => true),
        shareFile: vi.fn(async () => {}),
      },
    });
    const spec = buildPosterRenderSpec({
      posterType: 'strength_session',
      skin: 'swiss_editorial',
      ratio: '3:4',
      fontsLoaded: true,
      payload: BASE_PAYLOAD,
    });
    const a1 = await okAdapter.renderCard(spec);
    const saveRes = await okAdapter.saveToPhotos(a1.tmpFileUri);
    expect(saveRes.ok).toBe(true);
    expect(saveRes.cleanedCount).toBe(1);
    expect(okAdapter.getTrackedTempFiles()).toHaveLength(0);

    const a2 = await okAdapter.renderCard(spec);
    const shareRes = await okAdapter.shareFile(a2.tmpFileUri);
    expect(shareRes.ok).toBe(true);
    expect(shareRes.cleanedCount).toBe(1);

    // Error path
    const errAdapter = createPosterRendererAdapter({
      snapshotEngine,
      fileSystem,
      mediaLibrary: {
        requestWritePermission: vi.fn(async () => ({ granted: true })),
        createAsset: vi.fn(async () => {
          throw new Error('Disk full');
        }),
      },
      sharing: {
        isAvailable: vi.fn(async () => true),
        shareFile: vi.fn(async () => {
          throw new Error('Sheet cancelled');
        }),
      },
    });
    const a3 = await errAdapter.renderCard(spec);
    const saveErr = await errAdapter.saveToPhotos(a3.tmpFileUri);
    expect(saveErr.ok).toBe(false);
    expect(saveErr.unavailable).toBe(true);
    expect(saveErr.cleanedCount).toBe(1);

    const a4 = await errAdapter.renderCard(spec);
    const shareErr = await errAdapter.shareFile(a4.tmpFileUri);
    expect(shareErr.ok).toBe(false);
    expect(shareErr.unavailable).toBe(true);
    expect(shareErr.cleanedCount).toBe(1);

    expect(deleted).toHaveLength(4);
    expect(errAdapter.getTrackedTempFiles()).toHaveLength(0);
  });

  it('continues cleanupTempFiles across throwing URIs, preserves failed URIs, and never overrides save/share outcomes', async () => {
    const adapter = createPosterRendererAdapter({
      snapshotEngine: {
        captureToTempFile: vi.fn(async (spec) => ({
          tmpFileUri: `file:///tmp/${spec.posterType}.png`,
          widthPx: spec.widthPx,
          heightPx: spec.heightPx,
          hasAlpha: spec.hasAlpha,
          engine: 'view_shot' as const,
        })),
      },
      fileSystem: {
        deleteIfExists: vi.fn(async (uri: string) => {
          if (uri.includes('strength_session') || uri.includes('fail-uri')) {
            throw new Error(`EPERM deleting ${uri}`);
          }
          return true;
        }),
      },
      mediaLibrary: {
        requestWritePermission: vi.fn(async () => ({ granted: true })),
        createAsset: vi.fn(async () => ({ id: 'asset-safe' })),
      },
      sharing: {
        isAvailable: vi.fn(async () => true),
        shareFile: vi.fn(async () => {}),
      },
    });

    const spec = buildPosterRenderSpec({
      posterType: 'strength_session',
      skin: 'cyber_dark',
      ratio: '3:4',
      fontsLoaded: true,
      payload: BASE_PAYLOAD,
    });
    const artifact = await adapter.renderCard(spec);

    // Cleanup throws on first URI, still cleans second URI, keeps failed URI tracked
    const batch = await adapter.cleanupTempFiles([
      artifact.tmpFileUri,
      'file:///tmp/ok-second.png',
    ]);
    expect(batch.deleted).toEqual(['file:///tmp/ok-second.png']);
    expect(batch.failed).toHaveLength(1);
    expect(batch.failed[0]?.uri).toBe(artifact.tmpFileUri);
    expect(adapter.getTrackedTempFiles()).toContain(artifact.tmpFileUri);

    // saveToPhotos and shareFile resolve ok: true even when deleteIfExists throws
    const saveRes = await adapter.saveToPhotos(artifact.tmpFileUri);
    expect(saveRes.ok).toBe(true);
    expect(saveRes.assetId).toBe('asset-safe');
    expect(saveRes.cleanedCount).toBe(0);

    const shareRes = await adapter.shareFile('file:///tmp/fail-uri.png');
    expect(shareRes.ok).toBe(true);
    expect(shareRes.cleanedCount).toBe(0);
  });

  it('rejects spoofed free-tier entitlements in renderCard, normalizes fallback textColor, and sanitizes archive filenames', async () => {
    const capture = vi.fn(async (spec) => ({
      tmpFileUri: 'file:///tmp/spoof.png',
      widthPx: spec.widthPx,
      heightPx: spec.heightPx,
      hasAlpha: spec.hasAlpha,
      engine: 'view_shot' as const,
    }));
    const adapter = createPosterRendererAdapter({
      snapshotEngine: { captureToTempFile: capture },
    });

    const baseFounding = buildPosterRenderSpec({
      posterType: 'hybrid_recap',
      skin: 'transparent_overlay',
      ratio: '3:4',
      textColor: 'black',
      shadowOpacity: Number.NaN,
      watermarkEnabled: false,
      fontsLoaded: true,
      tier: 'founding_free',
      payload: BASE_PAYLOAD,
    });
    expect(baseFounding.shadowOpacity).toBe(0.35);

    // Spoofed free tier with transparent_overlay
    await expect(
      adapter.renderCard({ ...baseFounding, tier: 'free' })
    ).rejects.toThrow(/免费版/);
    expect(capture).not.toHaveBeenCalled();

    // Spoofed free tier with cyber_dark but watermark disabled
    await expect(
      adapter.renderCard({
        ...baseFounding,
        tier: 'free',
        skin: 'cyber_dark',
        hasAlpha: false,
        watermarkEnabled: false,
      })
    ).rejects.toThrow(/水印/);
    expect(capture).not.toHaveBeenCalled();

    // Free-tier fallback resets stale 'black' sticker color to 'white' for cyber_dark
    const freeFallback = buildPosterRenderSpec({
      posterType: 'strength_session',
      skin: 'transparent_overlay',
      ratio: '3:4',
      textColor: 'black',
      fontsLoaded: true,
      tier: 'free',
      payload: BASE_PAYLOAD,
    });
    expect(freeFallback.skin).toBe('cyber_dark');
    expect(freeFallback.textColor).toBe('white');

    // sanitizeArchiveFilename rejects degenerate names
    const { sanitizeArchiveFilename } = await import('@/services/poster-renderer');
    expect(sanitizeArchiveFilename('ok-file_1.csv', 'csv')).toBe('ok-file_1.csv');
    for (const bad of ['', '.', '..', '.env', '../../etc/passwd', 'a/b.csv', 'bad"name.csv', 'x\ny.json']) {
      expect(sanitizeArchiveFilename(bad, 'csv')).toMatch(/^forgestride-archive-\d{4}-\d{2}-\d{2}\.csv$/);
    }
  });

  it('[T5-13] propagates expo-file-system deletion failures instead of silently returning false', async () => {
    let exists = true;
    let shouldThrow = false;
    vi.doMock('expo-file-system', () => ({
      File: class MockFile {
        constructor(public uri: string) {}
        get exists() {
          return exists;
        }
        delete() {
          if (shouldThrow) throw new Error('EPERM: locked');
          exists = false;
        }
      },
    }));
    const { createExpoFileSystemAdapter } = await import('@/services/poster-renderer');
    const fsAdapter = createExpoFileSystemAdapter();
    const adapter = createPosterRendererAdapter({
      snapshotEngine: {
        captureToTempFile: vi.fn(async (spec) => ({
          tmpFileUri: 'file:///tmp/t5-13.png',
          widthPx: spec.widthPx,
          heightPx: spec.heightPx,
          hasAlpha: spec.hasAlpha,
          engine: 'view_shot' as const,
        })),
      },
      fileSystem: fsAdapter,
    });
    const spec = buildPosterRenderSpec({
      posterType: 'strength_session',
      skin: 'cyber_dark',
      ratio: '3:4',
      fontsLoaded: true,
      payload: BASE_PAYLOAD,
    });
    await adapter.renderCard(spec);

    // Real FS error must fail & keep URI tracked
    shouldThrow = true;
    const failedRes = await adapter.cleanupTempFiles();
    expect(failedRes.deleted).toEqual([]);
    expect(failedRes.failed).toHaveLength(1);
    expect(failedRes.failed[0]?.uri).toBe('file:///tmp/t5-13.png');
    expect(adapter.getTrackedTempFiles()).toContain('file:///tmp/t5-13.png');

    // Already-absent file returns false -> untracked cleanly without failing
    shouldThrow = false;
    exists = false;
    const absentRes = await adapter.cleanupTempFiles();
    expect(absentRes.deleted).toEqual([]);
    expect(absentRes.failed).toEqual([]);
    expect(adapter.getTrackedTempFiles()).toEqual([]);
    vi.doUnmock('expo-file-system');
  });
});

