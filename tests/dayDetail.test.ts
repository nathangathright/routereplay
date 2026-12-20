import { describe, expect, it } from 'vitest';
import { planDayDetail, planFineDetail, planFineSurface } from '../src/shared/timeline/dayDetail';
import { buildTimeline } from '../src/shared/timeline/evaluate';
import { leg, normalize, spec } from './helpers';

const flight = (from: string, to: string, departure: string, arrival: string) =>
  buildTimeline(normalize(spec([leg('a', from, to, departure, arrival)])));

describe('satellite imagery streaming', () => {
  it('uses only lights for a journey entirely in darkness', () => {
    const tl = flight('JFK', 'BOS', '2026-11-05T20:00:00-05:00', '2026-11-05T21:15:00-05:00');
    expect(planDayDetail(tl, 20)).toEqual([]);
    expect(planFineDetail(tl, 16)).toEqual([]);
    const plan = planFineSurface(tl, 5);
    expect(plan).toHaveLength(5);
    expect(plan.every(tile => 'night' in tile && tile.night)).toBe(true);
    expect(plan.map(tile => tile.cell)).toContain(26 * 72 + 21);
  });

  it('shares a single fine imagery budget as daylight changes', () => {
    const tl = flight('LHR', 'JNB', '2026-11-05T04:00:00+00:00', '2026-11-05T17:00:00+02:00');
    const plan = planFineSurface(tl, 16);
    expect(plan).toHaveLength(16);
    expect(plan.some(tile => 'night' in tile)).toBe(true);
    expect(plan.some(tile => !('night' in tile))).toBe(true);
    expect(plan).toEqual([...plan].sort((a, b) => a.frame - b.frame));
  });

  it('reserves both ends of a long journey even within the phone budget', () => {
    const tl = flight('LHR', 'JNB', '2026-11-05T07:00:00+00:00', '2026-11-05T18:00:00+02:00');
    const fine = planFineDetail(tl, 16);
    const ids = fine.map(c => c.cell);
    expect(ids).toContain(28 * 72 + 35);
    expect(ids).toContain(12 * 72 + 41);
    expect(new Set(ids).size).toBe(16);
    expect(fine).toEqual([...fine].sort((a, b) => a.frame - b.frame));
    const plan = planDayDetail(tl, 8);
    const cells = plan.map(c => c.cell);
    expect(cells).toContain(14 * 36 + 17);
    expect(cells).toContain(6 * 36 + 20);
    expect(new Set(cells).size).toBe(8);
    expect(plan).toEqual([...plan].sort((a,b) => a.frame - b.frame));
    expect(plan).toEqual(planDayDetail(tl, 8));
  });
});
