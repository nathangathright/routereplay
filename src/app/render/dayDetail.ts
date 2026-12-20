import * as THREE from 'three';
import { DAY_FADE, FINE_FADE } from '../../shared/timeline/dayDetail';
import { RUGGED_CELLS } from '../../shared/scene/ruggedTiles';
import { ASSET_BASE } from './assets';

const WIDTH = 72 * 4;
type Plan = readonly { cell: number; frame: number; score?: number; night?: boolean }[];

function layers(count: number, fine: boolean) {
  const size = count ? (fine ? 1216 : 608) : 1;
  const depth = Math.max(1, count);
  const pixels = new Uint8Array(size * size * depth * (fine ? 1 : 4));
  const texture = new THREE.DataArrayTexture(pixels, size, size, depth);
  if (fine) texture.format = THREE.RedFormat;
  else texture.colorSpace = THREE.SRGBColorSpace;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

// Only stream the nearest mountain cells. Limit extra R8 layers to two
// on phones and five on standard, including on multi-leg journeys.
export function ridgePlan(plan: Plan, cap: number) {
  return plan.map((tile, layer) => ({ ...tile, layer }))
    .filter(tile => RUGGED_CELLS.has(tile.cell) && (tile.score ?? 0) < 0.55)
    .sort((a, b) => (a.score ?? 0) - (b.score ?? 0) || a.frame - b.frame)
    .slice(0, cap);
}

/** The lower half indexes monthly RGB and fine daylight. The upper half indexes
 * elevation in monthly alpha (RG) and fine city lights (BA). */
export class DayDetail {
  readonly tiles: THREE.DataArrayTexture;
  readonly fineTiles: THREE.DataArrayTexture;
  readonly index: THREE.DataTexture;

  private readonly ridges: ReturnType<typeof ridgePlan>;

  constructor(readonly plan: Plan, readonly month: number, readonly finePlan: Plan = [], ridgeCap: 2 | 5 = 5) {
    this.ridges = ridgePlan(plan, ridgeCap);
    this.tiles = layers(plan.length, false);
    this.fineTiles = layers(finePlan.length + this.ridges.length, true);
    const index = new THREE.DataTexture(new Uint8Array(WIDTH * WIDTH * 4), WIDTH, WIDTH);
    index.wrapS = THREE.RepeatWrapping;
    index.magFilter = index.minFilter = THREE.LinearFilter;
    index.needsUpdate = true;
    this.index = index;
  }

  private cover(cell: number, layer: number, fine: boolean, upper: boolean, ridge = 0) {
    const columns = fine ? 72 : 36;
    const sub = WIDTH / columns;
    const offset = ((cell % columns) + Math.floor(cell / columns) * WIDTH) * sub + (upper ? WIDTH * WIDTH / 2 : 0);
    const data = this.index.image.data as Uint8Array;
    for (let y = 0; y < sub; y++) for (let x = 0; x < sub; x++) {
      const pos = (offset + y * WIDTH + x) * 4 + (fine ? 2 : 0);
      // Upper red packs the monthly layer in five bits and the optional
      // ridge slot in three. Either elevation request may finish first.
      data[pos] = upper && !fine ? layer + (ridge ? ridge * 32 : data[pos]! & 224) : layer;
      // A refinement needs the regular tile for the transition at its edge.
      if (!ridge) data[pos + 1] = 255;
    }
    this.index.needsUpdate = true;
  }

  async load(signal: AbortSignal, update: () => void) {
    const queue = (['monthly', 'fine', 'elevation'] as const).flatMap(kind =>
      (kind === 'fine' ? this.finePlan : this.plan).map(({ cell, frame, night = false }, layer) =>
        ({ cell, frame, layer, fine: kind === 'fine', elevation: kind === 'elevation', night, ridge: 0 })),
    );
    this.ridges.forEach(({ cell, frame, layer }, i) =>
      queue.push({ cell, frame, layer, fine: false, elevation: false, night: false, ridge: i + 1 }));
    queue.sort((a, b) => a.frame - b.frame || a.layer - b.layer || Number(a.fine) - Number(b.fine));
    if (!queue.length) return;
    const size = Math.max(this.tiles.image.width, this.fineTiles.image.width);
    const ctx = new OffscreenCanvas(size, size).getContext('2d', { willReadFrequently: true })!;
    const month = String(this.month).padStart(2, '0');
    let next = 0;
    const worker = async () => {
      while (!signal.aborted && next < queue.length) {
        const { cell, layer: indexLayer, fine, night, elevation, ridge } = queue[next++]!;
        const layer = ridge ? this.fineTiles.image.depth - ridge : indexLayer;
        const target = fine || ridge ? this.fineTiles : this.tiles;
        const side = target.image.width;
        try {
          const directory = ridge ? 'ridges' : elevation ? 'elevation' : night ? 'black-marble-fine' : 'blue-marble-' + (fine ? 'fine' : month);
          const response = await fetch(ASSET_BASE + '/' + directory + '/' + cell + '.webp', { signal });
          if (!response.ok) throw new Error(String(response.status));
          const image = await createImageBitmap(await response.blob(), { colorSpaceConversion: 'none' });
          try {
            signal.throwIfAborted();
            if (image.width !== side || image.height !== side) throw new Error('Unexpected tile size');
            ctx.setTransform(1, 0, 0, -1, 0, side);
            ctx.drawImage(image, 0, 0);
          } finally {
            image.close();
          }
          const rgba = ctx.getImageData(0, 0, side, side).data;
          const data = target.image.data as Uint8Array;
          // Either request can finish first. Publish only its own channels
          // and coverage so failed imagery never suppresses valid terrain.
          if (elevation) {
            const offset = layer * side * side * 4;
            for (let i = 0; i < rgba.length; i += 4) data[offset + i + 3] = rgba[i]!;
          } else if (fine || ridge) {
            const offset = layer * side * side;
            for (let i = 0; i < side * side; i++) data[offset + i] = rgba[4 * i]!;
          } else {
            const offset = layer * side * side * 4;
            for (let i = 3; i < rgba.length; i += 4) rgba[i] = data[offset + i]!;
            data.set(rgba, offset);
          }
          target.addLayerUpdate(layer);
          target.needsUpdate = true;
          this.cover(cell, indexLayer, fine, night || elevation || ridge > 0, ridge);
          update();
        } catch (error) {
          if (!signal.aborted) console.warn('Skipping unavailable satellite tile', cell, error);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  }

  dispose() {
    this.tiles.dispose();
    this.fineTiles.dispose();
    this.index.dispose();
  }
}

export const emptyDay = new DayDetail([], 0);

export const DAY_DETAIL_GLSL = /* glsl */ `
uniform sampler2DArray dayTiles;
uniform sampler2DArray fineTiles;
uniform sampler2D dayIndex;

vec2 withinTile(vec2 grid, vec2 dims) {
  vec2 local = grid - min(floor(grid), dims - 1.0);
  return (4.0 + local * 600.0) / 608.0;
}

// Resolve the measured light distribution at the screen footprint, with a
// wider shoulder for atmospheric scatter. The lower resolutions stay intact
// when the fine layer is absent, out of range, or still on its way.
float fineLights(vec2 uv, float base, float spread, float mu, out vec3 district) {
  district = vec3(0.0);
  vec2 grid = uv * vec2(72.0, 36.0);
  vec2 dx = dFdx(grid) * (1200.0 / 1216.0);
  vec2 dy = dFdy(grid) * (1200.0 / 1216.0);
  float weight = (1.0 - smoothstep(${FINE_FADE.join(', ')}, spread)) * (1.0 - smoothstep(-0.10, 0.0, mu));
  if (weight <= 0.0) return base;
  vec2 indexUV = vec2(uv.x, 0.5 + uv.y * 0.5);
  ivec2 size = textureSize(dayIndex, 0);
  vec2 entry = texelFetch(dayIndex, min(ivec2(indexUV * vec2(size)), size - 1), 0).ba;
  if (entry.y < 0.5) return base;
  weight *= smoothstep(0.5, 1.0, textureLod(dayIndex, indexUV, 0.0).a);
  vec3 coord = vec3(withinTile(grid, vec2(72.0, 36.0)), round(entry.x * 255.0));
  float core = textureGrad(fineTiles, coord, dx * 0.76, dy * 0.76).r;
  float halo = textureGrad(fineTiles, coord, dx * 1.85, dy * 1.85).r;
  // The first few grayscale levels include a broad pedestal around towns.
  // Roll it off gently, preserving small peaks and separating bright districts.
  float local = textureLod(fineTiles, coord, 3.0).r;
  // Fade subpixel contrast at distance before it can shimmer in motion.
  float footprint = max(length(dx), length(dy)) * 1216.0;
  float resolved = 1.0 - smoothstep(1.0, 5.0, footprint);
  float light = mix(core, halo, mix(0.30, 0.14, resolved));
  light *= mix(0.14, 1.0, smoothstep(0.0, 0.065, light));
  float prominence = (core - local) / (0.20 + local);
  light *= clamp(1.0 + mix(0.32, 0.85, resolved) * prominence, 0.48, 1.42);
  district = vec3(weight, local, prominence);
  return mix(base, light, weight);
}

vec3 daySurface(vec2 uv, vec3 base, float spread, float mu) {
  vec2 dims = vec2(36.0, 18.0);
  vec2 grid = uv * dims;
  vec2 dx = dFdx(grid) * (600.0 / 608.0);
  vec2 dy = dFdy(grid) * (600.0 / 608.0);
  float sun = smoothstep(-0.1, 0.04, mu);
  float amount = (1.0 - smoothstep(${DAY_FADE.join(', ')}, spread)) * sun;
  if (amount <= 0.0) return base;
  vec2 coverage = smoothstep(vec2(0.5), vec2(1.0), textureLod(dayIndex, vec2(uv.x, uv.y * 0.5), 0.0).ga);
  ivec2 size = textureSize(dayIndex, 0) / ivec2(1, 2);
  vec4 entry = texelFetch(dayIndex, min(ivec2(uv * vec2(size)), size - 1), 0);
  if (entry.g > 0.5) {
    vec3 coord = vec3(withinTile(grid, dims), round(entry.r * 255.0));
    base = mix(base, textureGrad(dayTiles, coord, dx, dy).rgb, amount * coverage.x);
  }
  float weight = coverage.y * sun * (1.0 - smoothstep(${FINE_FADE.join(', ')}, spread));
  // The two summer composites meet at the equator. Suppress the narrow
  // contrast line their different acquisition months could otherwise leave.
  weight *= smoothstep(0.0, 0.0007, abs(uv.y - 0.5));
  if (entry.a < 0.5 || weight <= 0.0) return base;

  // Keep the monthly colour and broad brightness. Recover only features
  // finer than the monthly imagery, filtering both bands at the screen footprint.
  vec3 coord = vec3(withinTile(grid * 2.0, dims * 2.0), round(entry.b * 255.0));
  float lod = log2(max(1.0, max(length(dx), length(dy)) * 2432.0));
  float sharp = textureLod(fineTiles, coord, max(0.0, lod - 0.45)).r;
  float broad = textureLod(fineTiles, coord, max(2.85, lod)).r;
  float contrast = (sharp - broad) / max(broad, 0.22);
  float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
  float snow = smoothstep(0.35, 0.85, luma);
  float gain = clamp(2.35 * contrast, -0.42, 0.60);
  return base * (1.0 + gain * weight * (1.0 - 0.8 * snow));
}
`;
