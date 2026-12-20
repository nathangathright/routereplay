import { FINE_LIGHT_CELLS } from '../scene/fineLights';
import { FINE_TILE_CELLS } from '../scene/fineTiles';
import { EARTH_RADIUS_KM } from '../geo/greatCircle';
import { dot, latLonToVec, length, normalize } from '../geo/vec';
import { DAY_TILE_CELLS } from '../scene/dayTiles';
import { FOCAL_PX, evaluate, type Timeline } from './evaluate';

export const DAY_FADE = [2.5, 4.9].map(k => k * FOCAL_PX / EARTH_RADIUS_KM);
export const FINE_FADE = [1.65, 3.2].map(k => k * FOCAL_PX / EARTH_RADIUS_KM);

function grid(cells: Set<number>, degrees: number, limit: number) {
  const columns = 360 / degrees;
  return {
    limit,
    margin: degrees * Math.PI * Math.SQRT2 / 360,
    centers: Array.from(cells, cell => ({
      cell,
      center: latLonToVec((Math.floor(cell / columns) + 0.5) * degrees - 90, (cell % columns + 0.5) * degrees - 180),
    })),
  };
}

const monthly = grid(DAY_TILE_CELLS, 10, DAY_FADE[1]!);
const fine = grid(FINE_TILE_CELLS, 5, FINE_FADE[1]!);
const lights = grid(FINE_LIGHT_CELLS, 5, FINE_FADE[1]!);

// Both sources use the same 5° layout and memory budget. At dusk prefer
// the source that contributes more to the centre of each cell.
export function planFineSurface(tl: Timeline, cap: number) {
  const day = planFineDetail(tl, cap);
  const night = planDayDetail(tl, cap, lights).map(tile => ({ ...tile, night: true }));
  return [...day, ...night]
    .sort((a, b) => a.score - b.score || a.frame - b.frame)
    .slice(0, cap)
    .sort((a, b) => a.frame - b.frame || a.score - b.score);
}

export function planFineDetail(tl: Timeline, cap: number) {
  return planDayDetail(tl, cap, fine);
}

/** Reserve the closest views across the whole trip before peripheral cells at departure.
 * Sample at quarter-second intervals, including both ends. A half-diagonal margin
 * includes cells that only partly intersect the visible or sunlit region. */
export function planDayDetail(tl: Timeline, cap: number, source = monthly) {
  const { centers, margin, limit } = source;
  const candidates = new Map<number, { cell: number; frame: number; score: number }>();
  const last = tl.durationInFrames - 1;
  const steps = Math.max(1, Math.ceil(tl.duration * 4));
  for (let i = 0; i <= steps; i++) {
    const frame = Math.round(last * i / steps);
    const { camera, sun } = evaluate(tl, frame / tl.fps);
    const d = length(camera.position);
    if (d - 1 >= limit) continue;
    const eye = normalize(camera.position);
    const radius = Math.acos((d * d + 1 + limit) / (d * (2 + limit)));
    const threshold = Math.cos(radius + margin);
    for (const { cell, center } of centers) {
      const cosine = dot(eye, center);
      if (cosine < threshold) continue;
      const light = dot(sun, center);
      if (source === lights ? light > margin : light < -0.1 - margin) continue;
      const penalty = source === lights ? Math.max(0, light + 0.06) : Math.max(0, -light - 0.06);
      const score = (1 - cosine) / (radius * radius) + (source === monthly ? 0 : 2 * penalty);
      const prior = candidates.get(cell);
      if (prior) prior.score = Math.min(prior.score, score);
      else candidates.set(cell, { cell, frame, score });
    }
  }
  return [...candidates.values()]
    .sort((a, b) => a.score - b.score || a.frame - b.frame)
    .slice(0, cap)
    .sort((a, b) => a.frame - b.frame || a.score - b.score);
}
