/** Centre-weighted globe metering. The optional monthly map supplies broad
 * surface reflectance without waiting for streamed tiles or reading back frames.
 * Keep overlays, stars and the aircraft out of the meter.
 */
import { type Vec3, cross, dot, normalize } from '../geo/vec';

export const EXPOSURE = {
  middleGrey: 0.18,
  min: 0.62,
  max: 2.2,
  /** Seconds for the exposure to cover 63 % of a change. */
  adaptationSeconds: 0.85,
  highlightSeconds: 0.35,
} as const;

export type Albedo = (normal: Vec3) => readonly [number, number, number];

/** Broad cloud reflectance, evaluated once per meter time, never per display frame. */
export type CloudCover = (normal: Vec3) => number;
export type CloudMeter = (utcMs: number) => CloudCover | null;

/** Rays per side of the metered square. */
const GRID = 12;

/**
 * Weighted brightness of the globe in a square view, `tanHalf` its half-width's tangent, from `camera` (Earth
 * radii, Earth frame) looking along `forward` with `up` roughly up. Only rays that hit the Earth count, so a
 * small globe in a black sky is metered on itself. Higher moments protect the bright side.
 */
export function meterGlobe(
  camera: Vec3, forward: Vec3, up: Vec3, tanHalf: number, sun: Vec3,
  albedo: Albedo | null = null,
  cover: CloudCover | null = null,
): number {
  const f = normalize(forward);
  const right = normalize(cross(f, up));
  const u = cross(right, f);
  const cc = dot(camera, camera) - 1;
  let sum = 0;
  let weights = 0;
  let squares = 0;
  let fourth = 0;
  for (let i = 0; i < GRID; i++) {
    for (let j = 0; j < GRID; j++) {
      const x = ((i + 0.5) / GRID) * 2 - 1;
      const y = ((j + 0.5) / GRID) * 2 - 1;
      const d = normalize([
        f[0] + (right[0] * x + u[0] * y) * tanHalf,
        f[1] + (right[1] * x + u[1] * y) * tanHalf,
        f[2] + (right[2] * x + u[2] * y) * tanHalf,
      ]);
      const b = dot(camera, d);
      const disc = b * b - cc;
      if (disc < 0) continue;
      const t = -b - Math.sqrt(disc);
      if (t <= 0) continue;
      const p: Vec3 = [camera[0] + d[0] * t, camera[1] + d[1] * t, camera[2] + d[2] * t];
      const cosine = Math.max(0, dot(p, sun));
      let reflectance = 1;
      if (albedo && cosine > 0) {
        const [r, g, blue] = albedo(p);
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * blue;
        // Keep oceans dark and snow bright. Limit the authority of a
        // surface-only estimate that cannot see the overlying clouds.
        reflectance = 0.84 + 0.62 * luminance / (0.16 + luminance);
      }
      // The cloud field replaces the obscured ground. Its broad diffuse
      // return matters more than the isolated specular peaks on the ocean.
      if (cover && cosine > 0) reflectance += (1.88 - reflectance) * cover(p);
      const value = 0.24 * cosine * reflectance;
      // Soften rays entering at the limb as the globe recedes.
      const weight = Math.min(1, Math.sqrt(disc) * 5) / (1 + 1.8 * (x * x + y * y));
      sum += value * weight;
      const power = value * value;
      squares += power * weight;
      fourth += power * power * weight;
      weights += weight;
    }
  }
  if (!weights) return 0.002;
  // Give sunlit terrain some say even when a dark hemisphere fills the shot.
  // A fourth-power mean responds to bright snow, clouds or a thin lit
  // crescent without the jumps of a single brightest sample.
  const highlights = Math.sqrt(Math.sqrt(fourth / weights));
  return 0.006 + 0.50 * sum / weights + 0.24 * Math.sqrt(squares / weights) + 0.26 * highlights;
}

/** The exposure that puts a metered brightness at middle grey, within bounds. */
export function targetExposure(meter: number): number {
  return Math.min(EXPOSURE.max, Math.max(EXPOSURE.min, EXPOSURE.middleGrey / Math.max(meter, 1e-8)));
}

/** One step of adaptation toward `target` over `seconds`, in log exposure. */
export function adaptExposure(current: number, target: number, seconds: number): number {
  const tau = target < current ? EXPOSURE.highlightSeconds : EXPOSURE.adaptationSeconds;
  const w = -Math.expm1(-Math.max(0, seconds) / tau);
  return Math.exp(Math.log(current) + w * (Math.log(target) - Math.log(current)));
}

/** Exposure for each sample of a chronological series of meter readings `dt` seconds apart. */
export function exposureProfile(meters: ArrayLike<number>, dt: number): Float32Array {
  const out = new Float32Array(meters.length);
  if (!meters.length) return out;
  // Start at the actual departure exposure. Anticipate sustained bright
  // regions over two meter ticks, with a slower recovery behind them.
  const targets = Float64Array.from(meters, targetExposure);
  let e = targets[0]!;
  out[0] = e;
  for (let i = 1; i < meters.length; i++) {
    const next = targets[Math.min(i + 1, targets.length - 1)]!;
    const ahead = targets[Math.min(i + 2, targets.length - 1)]!;
    const current = targets[i]!;
    const target = Math.min(current, 0.45 * current + 0.35 * next + 0.20 * ahead);
    e = adaptExposure(e, target, dt);
    out[i] = e;
  }
  return out;
}

/** Cubic interpolation with monotone slopes. The iris eases through
 * changes of direction without overshooting a highlight or dark hold. */
export function sampleExposure(profile: Float32Array, tick: number): number {
  const x = Math.min(Math.max(0, tick), profile.length - 1);
  const i = Math.floor(x);
  const a = profile[i]!;
  const b = profile[i + 1] ?? a;
  const d = b - a;
  if (!d) return a;
  const slope = (v: number) => v * d <= 0 ? 0 : 2 * v * d / (v + d);
  const left = slope(a - (profile[i - 1] ?? a));
  const right = slope((profile[i + 2] ?? b) - b);
  const f = x - i;
  return a + d * f * f * (3 - 2 * f) + f * (1 - f) * ((1 - f) * left - f * right);
}
