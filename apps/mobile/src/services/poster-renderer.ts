import {
  FREE_TIER_LIMITS,
  POSTER_RATIOS,
  POSTER_SKINS,
  POSTER_TEXT_COLORS,
  POSTER_TYPES,
  canAccessFeature,
  type MembershipTier,
  type PosterRatio,
  type PosterSkin,
  type PosterTextColor,
  type PosterType,
} from '@forgestride/shared-types';

export const DEFAULT_POSTER_WATERMARK_TEXT = 'ForgeStride · 混合体能';

export const LOCKED_POSTER_DIMENSIONS: Readonly<
  Record<PosterRatio, { readonly widthPx: number; readonly heightPx: number }>
> = {
  '3:4': { widthPx: 1242, heightPx: 1656 },
  '9:16': { widthPx: 1080, heightPx: 1920 },
  '1:1': { widthPx: 1080, heightPx: 1080 },
};

export interface PosterDimensions {
  widthPx: number;
  heightPx: number;
}

export function getLockedPosterDimensions(ratio: PosterRatio): PosterDimensions {
  const locked = LOCKED_POSTER_DIMENSIONS[ratio];
  return {
    widthPx: locked.widthPx,
    heightPx: locked.heightPx,
  };
}

export interface PosterEntitlementDecision {
  tier: MembershipTier;
  effectiveSkin: PosterSkin;
  skinLocked: boolean;
  skinLockedReason: string | null;
  effectiveWatermarkEnabled: boolean;
  watermarkLocked: boolean;
  watermarkLockedReason: string | null;
  allowedSkins: ReadonlyArray<PosterSkin>;
}

export function resolvePosterEntitlements(
  tier: MembershipTier,
  requestedSkin: PosterSkin,
  requestedWatermarkEnabled: boolean
): PosterEntitlementDecision {
  const canUseAllSkins = canAccessFeature(tier, 'poster_all_skins_stickers');
  const canRemoveWatermark = canAccessFeature(tier, 'poster_remove_watermark');

  const allowedSkins: ReadonlyArray<PosterSkin> = canUseAllSkins
    ? POSTER_SKINS
    : FREE_TIER_LIMITS.posterSkins;

  const skinAllowed = allowedSkins.includes(requestedSkin);
  const effectiveSkin: PosterSkin = skinAllowed ? requestedSkin : (allowedSkins[0] ?? 'cyber_dark');
  const skinLocked = !skinAllowed;
  const skinLockedReason = skinLocked
    ? '免费版仅支持暗黑机能皮肤，升级或内测身份可解锁瑞士白瓷与透明叠加贴纸。'
    : null;

  const watermarkLocked = !canRemoveWatermark && FREE_TIER_LIMITS.watermarkLocked;
  const effectiveWatermarkEnabled = watermarkLocked ? true : requestedWatermarkEnabled;
  const watermarkLockedReason =
    watermarkLocked && !requestedWatermarkEnabled
      ? '免费版需保留 ForgeStride 水印，升级后可自由关闭。'
      : null;

  return {
    tier,
    effectiveSkin,
    skinLocked,
    skinLockedReason,
    effectiveWatermarkEnabled,
    watermarkLocked,
    watermarkLockedReason,
    allowedSkins,
  };
}

export interface PosterPayload {
  title: string;
  subtitle: string;
  dateLabel: string;
  metrics: ReadonlyArray<{ label: string; value: string; accent?: 'strength' | 'cardio' | 'neutral' }>;
  routePolyline?: string | null;
  prHighlights?: ReadonlyArray<string>;
  tierName?: string | null;
  totalScore?: number | null;
  axisScores?: Readonly<Partial<Record<string, number>>>;
  muscleRecoveryPct?: Readonly<Partial<Record<string, number>>>;
}

export interface PosterRenderSpecInput {
  posterType: PosterType;
  skin: PosterSkin;
  ratio: PosterRatio;
  textColor?: PosterTextColor;
  shadowOpacity?: number;
  watermarkEnabled?: boolean;
  watermarkText?: string;
  fontsLoaded: boolean;
  tier?: MembershipTier;
  showPrHighlights?: boolean;
  payload: PosterPayload;
}

export interface PosterRenderSpec {
  posterType: PosterType;
  skin: PosterSkin;
  ratio: PosterRatio;
  widthPx: number;
  heightPx: number;
  hasAlpha: boolean;
  textColor: PosterTextColor;
  shadowOpacity: number;
  watermarkEnabled: boolean;
  watermarkText: string;
  fontsLoaded: boolean;
  isFontReady: boolean;
  showPrHighlights: boolean;
  tier?: MembershipTier;
  entitlements: PosterEntitlementDecision;
  payload: PosterPayload;
}

export class PosterFontNotReadyError extends Error {
  readonly code = 'POSTER_FONTS_NOT_LOADED';

  constructor(message = '海报字体尚未加载完成，请稍后再导出。') {
    super(message);
    this.name = 'PosterFontNotReadyError';
  }
}

export class PosterEntitlementError extends Error {
  readonly code = 'POSTER_ENTITLEMENT_DENIED';

  constructor(message = '当前会员等级无权使用该海报皮肤或关闭水印。') {
    super(message);
    this.name = 'PosterEntitlementError';
  }
}

export function clampShadowOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.35;
  return Math.min(1, Math.max(0, Math.round(value * 100) / 100));
}

export function buildPosterRenderSpec(input: PosterRenderSpecInput): PosterRenderSpec {
  const tier: MembershipTier = input.tier ?? 'founding_free';
  const requestedWatermark = input.watermarkEnabled ?? true;
  const entitlements = resolvePosterEntitlements(tier, input.skin, requestedWatermark);
  const dims = getLockedPosterDimensions(input.ratio);
  const textColor: PosterTextColor =
    entitlements.effectiveSkin === 'transparent_overlay'
      ? (input.textColor ?? 'white')
      : entitlements.effectiveSkin === 'swiss_editorial'
        ? 'black'
        : 'white';
  const shadowOpacity =
    entitlements.effectiveSkin === 'transparent_overlay'
      ? clampShadowOpacity(input.shadowOpacity ?? 0.35)
      : 0;

  return {
    posterType: input.posterType,
    skin: entitlements.effectiveSkin,
    ratio: input.ratio,
    widthPx: dims.widthPx,
    heightPx: dims.heightPx,
    hasAlpha: entitlements.effectiveSkin === 'transparent_overlay',
    textColor,
    shadowOpacity,
    watermarkEnabled: entitlements.effectiveWatermarkEnabled,
    watermarkText: input.watermarkText?.trim() || DEFAULT_POSTER_WATERMARK_TEXT,
    fontsLoaded: input.fontsLoaded,
    isFontReady: input.fontsLoaded,
    showPrHighlights: input.showPrHighlights ?? true,
    tier,
    entitlements,
    payload: input.payload,
  };
}

export interface RenderedPosterArtifact {
  tmpFileUri: string;
  widthPx: number;
  heightPx: number;
  hasAlpha: boolean;
  base64Png?: string;
  engine: 'view_shot' | 'skia' | 'spec_stub';
}

export interface PosterActionOutcome {
  ok: boolean;
  unavailable?: boolean;
  assetId?: string;
  cleanedCount: number;
  message: string;
}

export interface PosterSnapshotEngine {
  captureToTempFile(spec: PosterRenderSpec): Promise<RenderedPosterArtifact>;
}

export interface PosterMediaLibraryAdapter {
  requestWritePermission(): Promise<{ granted: boolean }>;
  createAsset(uri: string): Promise<{ id?: string }>;
}

export interface PosterSharingAdapter {
  isAvailable(): Promise<boolean>;
  shareFile(uri: string, options: { mimeType: string; UTI: string; dialogTitle: string }): Promise<void>;
}

export interface PosterFileSystemAdapter {
  /** Returns true when deleted, false when already absent; must throw on deletion error. */
  deleteIfExists(uri: string): Promise<boolean>;
}

export interface CleanupTempFilesResult {
  deleted: string[];
  failed: Array<{ uri: string; error: string }>;
}

export interface PosterRendererAdapter {
  renderCard(spec: PosterRenderSpec): Promise<RenderedPosterArtifact>;
  saveToPhotos(uri: string, opts?: { cleanupAfter?: boolean }): Promise<PosterActionOutcome>;
  shareFile(uri: string, opts?: { cleanupAfter?: boolean; dialogTitle?: string }): Promise<PosterActionOutcome>;
  cleanupTempFiles(uris?: ReadonlyArray<string>): Promise<CleanupTempFilesResult>;
  getTrackedTempFiles(): ReadonlyArray<string>;
}

export interface PosterRendererDeps {
  snapshotEngine?: PosterSnapshotEngine;
  mediaLibrary?: PosterMediaLibraryAdapter;
  sharing?: PosterSharingAdapter;
  fileSystem?: PosterFileSystemAdapter;
}

export const POSTER_OPTION_CATALOG = {
  types: POSTER_TYPES,
  skins: POSTER_SKINS,
  ratios: POSTER_RATIOS,
  textColors: POSTER_TEXT_COLORS,
} as const;

export function createExpoFileSystemAdapter(): PosterFileSystemAdapter {
  return {
    async deleteIfExists(uri) {
      if (!uri) return false;
      const fs = await import('expo-file-system');
      const file = new fs.File(uri);
      if (!file.exists) {
        return false;
      }
      file.delete();
      if (file.exists) {
        throw new Error(`Failed to delete temp file: ${uri}`);
      }
      return true;
    },
  };
}

export function createExpoMediaLibraryAdapter(): PosterMediaLibraryAdapter {
  return {
    async requestWritePermission() {
      const ml = await import('expo-media-library');
      const res = await ml.requestPermissionsAsync(true);
      return { granted: Boolean(res.granted) };
    },
    async createAsset(uri) {
      const ml = await import('expo-media-library');
      const asset = await ml.Asset.create(uri);
      return { id: asset?.id };
    },
  };
}

export function createExpoSharingAdapter(): PosterSharingAdapter {
  return {
    async isAvailable() {
      const sharing = await import('expo-sharing');
      return sharing.isAvailableAsync();
    },
    async shareFile(uri, options) {
      const sharing = await import('expo-sharing');
      await sharing.shareAsync(uri, options);
    },
  };
}

export interface NativeEngineProbeResult {
  viewShotAvailable: boolean;
  skiaAvailable: boolean;
}

export async function probePosterNativeEngines(): Promise<NativeEngineProbeResult> {
  let viewShotAvailable = false;
  let skiaAvailable = false;
  try {
    const viewShot = await import('react-native-view-shot');
    viewShotAvailable = typeof viewShot.captureRef === 'function';
  } catch {
    viewShotAvailable = false;
  }
  try {
    const skia = await import('@shopify/react-native-skia');
    skiaAvailable = Boolean(skia.Skia);
  } catch {
    skiaAvailable = false;
  }
  return { viewShotAvailable, skiaAvailable };
}

export async function loadPosterFonts(
  loader?: () => Promise<void>
): Promise<{ fontsLoaded: boolean; error: string | null }> {
  if (loader) {
    try {
      await loader();
      return { fontsLoaded: true, error: null };
    } catch (err) {
      return {
        fontsLoaded: false,
        error: err instanceof Error ? err.message : '字体加载失败',
      };
    }
  }
  try {
    await import('expo-font');
    return { fontsLoaded: true, error: null };
  } catch (err) {
    return {
      fontsLoaded: false,
      error: err instanceof Error ? err.message : 'expo-font 不可用',
    };
  }
}

export function createViewShotSnapshotEngine(
  getTargetRef: () => unknown
): PosterSnapshotEngine {
  return {
    async captureToTempFile(spec) {
      const viewShot = await import('react-native-view-shot');
      const target = getTargetRef();
      if (!target) {
        throw new Error('海报画布尚未挂载，请稍后重试。');
      }
      const captureRefFn = viewShot.captureRef as (
        viewRef: unknown,
        options?: {
          format?: 'png';
          quality?: number;
          result?: 'tmpfile';
          width?: number;
          height?: number;
        }
      ) => Promise<string>;
      const tmpFileUri = await captureRefFn(target, {
        format: 'png',
        quality: 1,
        result: 'tmpfile',
        width: spec.widthPx,
        height: spec.heightPx,
      });
      return {
        tmpFileUri,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        hasAlpha: spec.skin === 'transparent_overlay',
        engine: 'view_shot',
      };
    },
  };
}

function createUnavailableSnapshotEngine(): PosterSnapshotEngine {
  return {
    async captureToTempFile(spec) {
      return {
        tmpFileUri: `file:///tmp/forgestride-poster-${spec.posterType}-${spec.widthPx}x${spec.heightPx}-${Date.now()}.png`,
        widthPx: spec.widthPx,
        heightPx: spec.heightPx,
        hasAlpha: spec.skin === 'transparent_overlay',
        engine: 'spec_stub',
      };
    },
  };
}

export function createPosterRendererAdapter(deps: PosterRendererDeps = {}): PosterRendererAdapter {
  const snapshotEngine = deps.snapshotEngine ?? createUnavailableSnapshotEngine();
  const mediaLibrary = deps.mediaLibrary ?? createExpoMediaLibraryAdapter();
  const sharing = deps.sharing ?? createExpoSharingAdapter();
  const fileSystem = deps.fileSystem ?? createExpoFileSystemAdapter();
  const trackedTempFiles = new Set<string>();

  const cleanupTempFiles = async (
    uris?: ReadonlyArray<string>
  ): Promise<CleanupTempFilesResult> => {
    const targets = uris ? [...new Set(uris)] : [...trackedTempFiles];
    const deleted: string[] = [];
    const failed: Array<{ uri: string; error: string }> = [];
    for (const uri of targets) {
      try {
        const removed = await fileSystem.deleteIfExists(uri);
        trackedTempFiles.delete(uri);
        if (removed) {
          deleted.push(uri);
        }
      } catch (err) {
        failed.push({
          uri,
          error: err instanceof Error ? err.message : String(err),
        });
        trackedTempFiles.add(uri);
      }
    }
    return { deleted, failed };
  };

  const runSafeCleanupCount = async (uri: string): Promise<number> => {
    try {
      const res = await cleanupTempFiles([uri]);
      return res.deleted.length;
    } catch {
      return 0;
    }
  };

  return {
    async renderCard(spec) {
      if (!spec.fontsLoaded) {
        throw new PosterFontNotReadyError();
      }
      const effectiveTier = spec.tier ?? spec.entitlements?.tier;
      if (effectiveTier === 'free') {
        const allowedFreeSkins: readonly PosterSkin[] = FREE_TIER_LIMITS.posterSkins;
        if (!allowedFreeSkins.includes(spec.skin)) {
          throw new PosterEntitlementError('免费版仅支持暗黑机能皮肤，无权导出该皮肤。');
        }
        if (FREE_TIER_LIMITS.watermarkLocked && !spec.watermarkEnabled) {
          throw new PosterEntitlementError('免费版需保留 ForgeStride 水印，无权关闭水印导出。');
        }
      }
      const dims = getLockedPosterDimensions(spec.ratio);
      const lockedSpec: PosterRenderSpec = {
        ...spec,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        hasAlpha: spec.skin === 'transparent_overlay',
        shadowOpacity:
          spec.skin === 'transparent_overlay' ? clampShadowOpacity(spec.shadowOpacity) : 0,
        fontsLoaded: spec.fontsLoaded,
        isFontReady: spec.fontsLoaded,
      };
      const artifact = await snapshotEngine.captureToTempFile(lockedSpec);
      const normalized: RenderedPosterArtifact = {
        ...artifact,
        widthPx: dims.widthPx,
        heightPx: dims.heightPx,
        hasAlpha: lockedSpec.skin === 'transparent_overlay',
      };
      if (normalized.tmpFileUri) {
        trackedTempFiles.add(normalized.tmpFileUri);
      }
      return normalized;
    },

    async saveToPhotos(uri, opts) {
      const shouldCleanup = opts?.cleanupAfter ?? true;
      let outcome: PosterActionOutcome = {
        ok: false,
        cleanedCount: 0,
        message: '保存未完成',
      };
      try {
        const perm = await mediaLibrary.requestWritePermission();
        if (!perm.granted) {
          outcome = {
            ok: false,
            cleanedCount: 0,
            message: '未获得相册写入权限，请在系统设置中允许访问照片。',
          };
        } else {
          const asset = await mediaLibrary.createAsset(uri);
          outcome = {
            ok: true,
            assetId: asset.id,
            cleanedCount: 0,
            message: '海报已保存至系统相册。',
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '相册写入不可用';
        outcome = {
          ok: false,
          unavailable: true,
          cleanedCount: 0,
          message: `当前环境暂不支持直接保存至相册：${msg}`,
        };
      } finally {
        const cleaned = shouldCleanup ? await runSafeCleanupCount(uri) : 0;
        outcome = { ...outcome, cleanedCount: cleaned };
      }
      return outcome;
    },

    async shareFile(uri, opts) {
      const shouldCleanup = opts?.cleanupAfter ?? true;
      let outcome: PosterActionOutcome = {
        ok: false,
        cleanedCount: 0,
        message: '分享未完成',
      };
      try {
        const available = await sharing.isAvailable();
        if (!available) {
          outcome = {
            ok: false,
            unavailable: true,
            cleanedCount: 0,
            message: '当前设备或模拟器不支持系统分享面板。',
          };
        } else {
          await sharing.shareFile(uri, {
            mimeType: 'image/png',
            UTI: 'public.png',
            dialogTitle: opts?.dialogTitle ?? '分享 ForgeStride 训练战报',
          });
          outcome = {
            ok: true,
            cleanedCount: 0,
            message: '已调起系统分享面板。',
          };
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '系统分享失败';
        outcome = {
          ok: false,
          unavailable: true,
          cleanedCount: 0,
          message: `分享失败：${msg}`,
        };
      } finally {
        const cleaned = shouldCleanup ? await runSafeCleanupCount(uri) : 0;
        outcome = { ...outcome, cleanedCount: cleaned };
      }
      return outcome;
    },

    cleanupTempFiles,

    getTrackedTempFiles() {
      return [...trackedTempFiles];
    },
  };
}

export function sanitizeArchiveFilename(filename: string, format: 'json' | 'csv'): string {
  const trimmed = filename.trim();
  const isUnsafe =
    !trimmed ||
    trimmed.length > 128 ||
    trimmed === '.' ||
    trimmed === '..' ||
    trimmed.startsWith('.') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    /[\x00-\x1f\x7f"']/.test(trimmed) ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed);
  if (isUnsafe) {
    const todayIso = new Date().toISOString().slice(0, 10);
    return `forgestride-archive-${todayIso}.${format}`;
  }
  return trimmed;
}

export async function shareTextArchiveFile(
  filename: string,
  rawText: string,
  format: 'json' | 'csv'
): Promise<{ ok: boolean; unavailable?: boolean; message: string }> {
  try {
    const fs = await import('expo-file-system');
    const sharing = await import('expo-sharing');
    const available = await sharing.isAvailableAsync();
    if (!available) {
      return {
        ok: false,
        unavailable: true,
        message: '当前环境不支持系统分享，已为您生成可预览的原始数据。',
      };
    }
    const safeName = sanitizeArchiveFilename(filename, format);
    const tempFile = new fs.File(fs.Paths.cache, safeName);
    try {
      await tempFile.write(rawText);
      await sharing.shareAsync(tempFile.uri, {
        mimeType: format === 'csv' ? 'text/csv' : 'application/json',
        UTI: format === 'csv' ? 'public.comma-separated-values-text' : 'public.json',
        dialogTitle: `导出 ForgeStride 档案 (${format.toUpperCase()})`,
      });
      return { ok: true, message: `已调起导出分享：${safeName}` };
    } finally {
      try {
        if (tempFile.exists) {
          tempFile.delete();
        }
      } catch {
        // Non-fatal cleanup error; preserve share outcome.
      }
    }
  } catch (err) {
    return {
      ok: false,
      unavailable: true,
      message: err instanceof Error ? `导出分享不可用：${err.message}` : '导出分享不可用',
    };
  }
}
