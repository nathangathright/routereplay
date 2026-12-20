import * as THREE from 'three';
import { ASSET_MANIFEST_VERSION } from '../../shared/scene/constants';
import { type Quality, dayTextureWidth } from '../../shared/scene/surface';
import { probeCapabilities } from '../tier';

export type { Quality };
export { currentSurfaceMonth, journeySurfaceMonth } from '../../shared/scene/surface';

/**
 * Assets follow the renderer, not the record: every journey loads the current set, because the shaders are
 * tuned for it. Records still pin the version they were saved with, and old directories stay deployed so a
 * page loaded from an earlier build keeps working (docs/compatibility.md).
 */
// Follows Vite's base so the same build works at the site root ('/') and from a relative base ('./').
export const ASSET_BASE = `${import.meta.env.BASE_URL}assets/${ASSET_MANIFEST_VERSION}`;
export const LABEL_FONT_FAMILY = 'RouteReplayLabel';

export interface EarthTextures {
  day: THREE.Texture;
  /** City light: one channel, the light level 0–1, proportional to the light emitted (scripts/build-textures.py). */
  night: THREE.Texture;
  /** Open water (1) versus land (0), for sun glint and sky reflection: one channel, texel for texel with `day`. */
  water: THREE.Texture;
  /** Seasonal MODIS chlorophyll proxy and Natural Earth lake exclusion. */
  ocean: THREE.Texture;
  /** ETOPO land height and shelf depth, encoded by scripts/build-textures.py. */
  height: THREE.Texture;
  quality: Quality;
  /** Month (1–12) of the Blue Marble surface in `day`. */
  month: number;
}

/** The largest texture this device's WebGL 2 accepts, from the throwaway context the tier probe makes once (tier.ts). */
export function maxTextureSize(): number {
  return probeCapabilities().maxTextureSize;
}

const textureCache = new Map<string, Promise<THREE.Texture>>();
const setCache = new Map<string, Promise<EarthTextures>>();

/** `format`: what the GPU keeps. RedFormat and RGFormat store one or two channels of the image, a quarter or half of RGBA's memory. */
function loadTexture(
  url: string,
  colorSpace: THREE.ColorSpace = THREE.SRGBColorSpace,
  format: THREE.PixelFormat = THREE.RGBAFormat,
): Promise<THREE.Texture> {
  let p = textureCache.get(url);
  if (!p) {
    p = new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(
        url,
        (t) => {
          t.colorSpace = colorSpace;
          t.format = format;
          t.anisotropy = 4;
          t.wrapS = THREE.RepeatWrapping;
          resolve(t);
        },
        undefined,
        () => reject(new Error(`Failed to load ${url}`)),
      );
    });
    p.catch(() => textureCache.delete(url));
    textureCache.set(url, p);
  }
  return p;
}

/**
 * Same-origin, versioned Earth textures with the Blue Marble surface for `month` (1–12). Quality changes
 * resolution only, never timing. Only the requested month downloads.
 */
export function loadEarthTextures(quality: Quality, month: number): Promise<EarthTextures> {
  const mm = String(Math.min(12, Math.max(1, Math.round(month)))).padStart(2, '0');
  const limit = maxTextureSize();
  const width = dayTextureWidth(quality, limit);
  // Keep distant city networks visible when the high-resolution airport tiles fade.
  const nightMap = width >= 7200 ? '7200' : limit >= 3600 ? 'standard' : 'low';
  const key = `${quality}/${mm}/${width}/${nightMap}`;
  let p = setCache.get(key);
  if (!p) {
    p = Promise.all([
      loadTexture(`${ASSET_BASE}/earth-day-${mm}-${width}.webp`),
      loadTexture(`${ASSET_BASE}/earth-night-${nightMap}.webp`, THREE.NoColorSpace, THREE.RedFormat),
      loadTexture(`${ASSET_BASE}/earth-water-${width}.webp`, THREE.NoColorSpace, THREE.RedFormat),
      loadTexture(`${ASSET_BASE}/earth-ocean-${mm}.webp`, THREE.NoColorSpace, THREE.RGFormat),
      loadTexture(`${ASSET_BASE}/earth-coast-${width}.webp`, THREE.NoColorSpace, THREE.RedFormat),
    ]).then(([day, night, water, ocean, height]) => ({ day, night, water, ocean, height, quality, month: Number(mm) }));
    p.catch(() => setCache.delete(key));
    setCache.set(key, p);
  }
  return p;
}

let fontPromise: Promise<void> | null = null;

/**
 * Load the bundled OFL font for the split-flap airport codes (Barlow Condensed SemiBold, standing in for the offline
 * renderer's DIN Condensed Bold), so canvas-drawn labels look the same on every device.
 */
export function loadLabelFont(): Promise<void> {
  if (!fontPromise) {
    fontPromise = (async () => {
      if (typeof FontFace === 'undefined') return;
      const face = new FontFace(LABEL_FONT_FAMILY, `url(${ASSET_BASE}/BarlowCondensed-SemiBold.ttf)`, { weight: '600' });
      await face.load();
      document.fonts.add(face);
    })().catch(() => {
      // Fall back to the system font rather than blocking playback.
    });
  }
  return fontPromise;
}
