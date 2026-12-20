import { describe, expect, it } from 'vitest';
import { DrawWindow, displayedTick, playbackScale, seekTick } from '../../src/app/playback';

describe('journey playback', () => {
  it('doubles the preview clock on capable tiers only', () => {
    expect(playbackScale(30, 'laptop', false)).toBe(2);
    expect(playbackScale(30, 'desktop', false)).toBe(2);
    expect(playbackScale(30, 'phone', false)).toBe(1);
    expect(playbackScale(30, 'desktop', true)).toBe(1);
    expect(playbackScale(60, 'laptop', false)).toBe(1);
  });

  it('keeps seeks and the final frame aligned when falling back mid-journey', () => {
    expect(seekTick(5, 60, 600, 1)).toBe(300);
    expect(seekTick(5, 60, 600, 2)).toBe(300);
    expect(displayedTick(301, 1)).toBe(301);
    expect(displayedTick(301, 2)).toBe(300);
    expect(seekTick(10, 60, 600, 2) / 60).toBe(299 / 30);
    expect(seekTick(-1, 60, 600, 2)).toBe(0);
  });

  it('measures intervals over three seconds, then starts a fresh window', () => {
    const draws = new DrawWindow();
    for (const fps of [60, 45, 30, 15]) {
      for (let i = 0; i < fps * 3; i++) expect(draws.sample(i * 1000 / fps)).toBeNull();
      expect(draws.sample(3000)).toBe(fps);
    }
  });

  it('excludes time spent paused or in a hidden tab', () => {
    const draws = new DrawWindow();
    draws.sample(500);
    draws.sample(2500);
    draws.reset();
    expect(draws.sample(30000)).toBeNull();
    expect(draws.sample(32000)).toBeNull();
  });
});
