import { describe, expect, it } from 'vitest';
import { coast, corridors, groundAt, nearbyTiles, openingTime, openingView, previewRate, surfaceTurn } from '../../src/app/render/homeGlobe';
import { dot, latLonToVec } from '../../src/shared/geo/vec';
import { sunDirection } from '../../src/shared/geo/solar';
import { cellHasTile } from '../../src/shared/timeline/nightDetail';
import { DAY_TILE_CELLS } from '../../src/shared/scene/dayTiles';

const deg = Math.PI / 180;

describe('homepage globe', () => {
  it('frames dawn even near a solstice, the poles or the date line', () => {
    for (const month of [2, 5, 8, 11]) {
      for (const [lat, lon] of [[89, 179], [-75, -179], [0, 0], [-33, 151], [40, -98]] as const) {
        const now = Date.UTC(2026, month, 21);
        const view = openingView(lat * deg, lon * deg);
        const point = groundAt(view.lat, view.lon);
        const start = openingTime(now, point);
        const elevation = dot(point, sunDirection(start));
        expect(start).toBeGreaterThanOrEqual(now);
        expect(start - now).toBeLessThan(86400000);
        expect(elevation).toBeCloseTo(0.035, 1);
        expect(dot(point, sunDirection(start + 60000))).toBeGreaterThan(elevation);
      }
    }
    expect(previewRate(0)).toBeLessThan(previewRate(-0.5));
    expect(previewRate(0.6)).toBeLessThan(900);
  });

  it('keeps local coordinates on land and caps each texture atlas', () => {
    const lat = 40 * deg;
    const lon = -98 * deg;
    expect(openingView(lat, lon)).toEqual({ lat, lon });
    for (const standard of [false, true]) {
      const { day, night } = nearbyTiles(lat, lon, standard);
      expect(day).toHaveLength(standard ? 8 : 3);
      expect(night).toHaveLength(standard ? 14 : 5);
      expect(day.every(tile => DAY_TILE_CELLS.has(tile.cell))).toBe(true);
      expect(night.every(tile => cellHasTile(tile.cell))).toBe(true);
      expect(nearbyTiles(lat, lon + 2 * Math.PI, standard).day.map(t => t.cell)).toEqual(day.map(t => t.cell));
    }
  });

  it('keeps a point under the finger and integrates momentum independently of frame rate', () => {
    const turn = surfaceTurn([0, 0, 1], [0.5, 0, Math.sqrt(0.75)], 0);
    expect(turn?.lon).toBeCloseTo(-30 * deg);
    expect(turn?.lat).toBeCloseTo(0);
    expect(surfaceTurn([0, 1, 0], [1, 0, 0], 0)).toBeNull();
    const half = coast(3, 1 / 60);
    expect(half.delta + coast(half.speed, 1 / 60).delta).toBeCloseTo(coast(3, 1 / 30).delta, 10);
  });

  it('has a flight crossing each of the main regions in the opening composition', () => {
    for (const [lat, lon] of [[39, -98], [50, 1], [34, 139], [-34, 151], [-23, -46], [-26, 28]] as const) {
      const point = latLonToVec(lat, lon);
      expect(corridors.some(route => route.samples.some(p => dot(p, point) > Math.cos(12 * deg)))).toBe(true);
    }
  });
});
