import { describe, expect, it } from 'vitest';
import { EXPOSURE, adaptExposure, exposureProfile, meterGlobe, sampleExposure, targetExposure } from '../src/shared/timeline/exposure';
import { buildTimeline, exposureAt } from '../src/shared/timeline/evaluate';
import { leg, normalize, spec } from './helpers';

describe('exposure meter', () => {
  const camera = [0, 0, 3] as const;
  const down = [0, 0, -1] as const;
  const up = [0, 1, 0] as const;

  it('reads sunlit ground under an overhead Sun near its brightest, and night near nothing', () => {
    const day = meterGlobe(camera, down, up, Math.tan(Math.PI / 8), [0, 0, 1]);
    const night = meterGlobe(camera, down, up, Math.tan(Math.PI / 8), [0, 0, -1]);
    expect(day).toBeGreaterThan(0.2);
    expect(day).toBeLessThanOrEqual(0.246);
    expect(night).toBeCloseTo(0.006, 5);
  });

  it('meters only the globe, not the sky around it', () => {
    const tight = meterGlobe(camera, down, up, Math.tan(Math.PI / 16), [0, 0, 1]);
    const wide = meterGlobe(camera, down, up, Math.tan(Math.PI / 3), [0, 0, 1]);
    expect(wide).toBeGreaterThan(0.1);
    expect(Math.abs(tight - wide)).toBeLessThan(0.1);
  });

  it('protects bright ground under the same sunlight and ignores its colour at night', () => {
    const read = (value: number, z = 1) =>
      meterGlobe(camera, down, up, 0.3, [0, 0, z], () => [value, value, value]);
    expect(targetExposure(read(0.6))).toBeLessThan(targetExposure(read(0.01)));
    expect(read(0.6, -1)).toBe(read(0.01, -1));
  });

  it('closes faster toward bright sunlight than it opens into shadow', () => {
    const closing = Math.log(2 / adaptExposure(2, 1, 0.3));
    const opening = Math.log(adaptExposure(1, 2, 0.3));
    expect(closing).toBeGreaterThan(opening);
    expect(adaptExposure(2, 1, 0)).toBe(2);
  });

  it('anticipates bright cloud banks without changing the first frame or the night side', () => {
    const cover = () => 1;
    const day = [0, 0, 1] as const;
    const clear = meterGlobe(camera, down, up, 0.3, day);
    const bright = meterGlobe(camera, down, up, 0.3, day, null, cover);
    expect(targetExposure(bright)).toBeLessThan(targetExposure(clear));
    expect(meterGlobe(camera, down, up, 0.3, down, null, cover)).toBeCloseTo(0.006);
    const track = exposureProfile([clear, clear, clear, bright, bright], 4 / 30);
    expect(track[0]).toBeCloseTo(targetExposure(clear));
    expect(track[2]).toBeLessThan(track[0]!);
    expect(track[4]).toBeGreaterThan(targetExposure(bright));
  });

  it('eases between samples without overshooting a reversal or a hold', () => {
    const track = new Float32Array([1, 1.2, 2.2, 2.2, 0.62, 1]);
    for (let i = 0; i < track.length - 1; i++) {
      const a = track[i]!, b = track[i + 1]!;
      expect(sampleExposure(track, i)).toBe(a);
      for (let k = 1; k < 8; k++) {
        const exposure = sampleExposure(track, i + k / 8);
        expect(exposure).toBeGreaterThanOrEqual(Math.min(a, b));
        expect(exposure).toBeLessThanOrEqual(Math.max(a, b));
      }
    }
    expect(sampleExposure(track, -1)).toBe(1);
    expect(sampleExposure(track, 50)).toBe(1);
  });

  it('puts the metered globe at middle grey within bounds', () => {
    expect(targetExposure(0.09)).toBeCloseTo(2);
    expect(targetExposure(0.006)).toBe(EXPOSURE.max);
    expect(targetExposure(0.5)).toBe(EXPOSURE.min);
  });

  it('adapts smoothly in log exposure, covering 63 % in one adaptation time', () => {
    const e = adaptExposure(1, Math.E, EXPOSURE.adaptationSeconds);
    expect(Math.log(e)).toBeCloseTo(1 - Math.exp(-1), 6);
    const profile = exposureProfile([0.18, 0.18, 0.006, 0.006, 0.006], 0.25);
    expect(profile[0]).toBeCloseTo(1);
    expect(profile[2]).toBeGreaterThan(1);
    expect(profile[2]).toBeLessThan(profile[4]!);
    expect(profile[4]).toBeLessThan(EXPOSURE.max);
  });
});

describe('journey exposure', () => {
  // Chicago in the morning to Honolulu after dark.
  const scene = () =>
    normalize(
      spec([
        leg('ord-sfo', 'ORD', 'SFO', '2026-10-05T10:00:00-05:00', '2026-10-05T12:45:00-07:00'),
        leg('sfo-hnl', 'SFO', 'HNL', '2026-10-05T16:30:00-07:00', '2026-10-05T19:05:00-10:00'),
      ]),
    );

  it('is the same however playback seeks', () => {
    const a = buildTimeline(scene());
    const b = buildTimeline(scene());
    const times = [0, 1.3, 2.71, a.duration / 2, a.duration];
    const forward = times.map((t) => exposureAt(a, t));
    const backward = [...times].reverse().map((t) => exposureAt(b, t)).reverse();
    expect(backward).toEqual(forward);
    for (const e of forward) {
      expect(e).toBeGreaterThanOrEqual(EXPOSURE.min);
      expect(e).toBeLessThanOrEqual(EXPOSURE.max);
    }
  });

  it('reuses a surface profile across 60 fps seeks and refreshes it when the map changes', () => {
    const tl = buildTimeline(scene());
    let reads = 0;
    const sea = () => { reads++; return [0.01, 0.01, 0.01] as const; };
    const start = exposureAt(tl, 0, sea);
    const count = reads;
    const later = exposureAt(tl, 121 / 60, sea);
    expect(reads).toBe(count);
    expect(exposureAt(tl, 0, () => [0.6, 0.6, 0.6])).toBeLessThan(start);
    expect(exposureAt(tl, 121 / 60, sea)).toBe(later);
  });

  it('opens up for night: the arrival after dark is exposed longer than the morning departure', () => {
    const tl = buildTimeline(scene());
    expect(exposureAt(tl, tl.duration)).toBeGreaterThan(2);
    expect(exposureAt(tl, 0)).toBeLessThan(1.8);
  });
});
