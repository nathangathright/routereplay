import { describe, expect, it } from 'vitest';
import { exportBitrate, exportTiming } from '../../src/app/exportTiming';

describe('video export timing', () => {
  const clip = { durationInFrames: 309, fps: 30 };

  it('preserves the authored duration and samples halfway between original frames', () => {
    const out = exportTiming(clip, 60);
    expect(out.durationInFrames).toBe(618);
    expect(out.durationInFrames / out.fps).toBe(clip.durationInFrames / clip.fps);
    expect(301 / out.fps).toBeGreaterThan(150 / clip.fps);
    expect(301 / out.fps).toBeLessThan(151 / clip.fps);
  });

  it('retains the original frame count on fallback and avoids doubling a 60 fps source', () => {
    expect(exportTiming(clip, 30)).toEqual(clip);
    const sixty = exportTiming(clip, 60);
    expect(exportTiming(sixty, 60)).toEqual(sixty);
  });

  it('budgets more bits for difficult terrain and lights within the per-rate caps', () => {
    const standard = 1280 * 720;
    expect(exportBitrate(standard, 60, true, false)).toBe(35_942_400);
    expect(exportBitrate(standard, 60, false, true)).toBe(34_560_000);
    expect(exportBitrate(standard, 60, false, false)).toBe(24_883_200);
    expect(exportBitrate(1920 * 1080, 60, false, false)).toBe(36_000_000);
    expect(exportBitrate(1920 * 1080, 30, true, true)).toBe(24_000_000);
  });
});
