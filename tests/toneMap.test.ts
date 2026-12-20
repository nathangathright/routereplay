import { describe, expect, it } from 'vitest';
import { DISPLAY_LIMIT, averageDisplay, filmic, sceneFromDisplay } from '../src/app/render/toneMap';

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
const EXPOSURES = [0.8, 1, 1.5, 2.2];

describe('the display transform', () => {
  it('deepens shadows, lifts midtones and compresses highlights without clipping', () => {
    expect(filmic(0.01, 1)).toBeLessThan(0.008);
    expect(filmic(0.18, 1)).toBeCloseTo(0.16, 2);
    expect(filmic(1, 1)).toBeGreaterThan(0.55);
    expect(filmic(0.5, 2)).toBe(filmic(1, 1));
    expect(filmic(4, 1)).toBeGreaterThan(0.8);
    expect(filmic(8, 1) - filmic(4, 1)).toBeLessThan(filmic(4, 1) - filmic(2, 1));
    expect(filmic(-1, 1)).toBe(0);
    expect(filmic(1e4, 2.2)).toBeLessThan(1);
  });

  it('retains separation through the highlight shoulder and stays invertible across the knee', () => {
    expect(filmic(20, 1) - filmic(10, 1)).toBeGreaterThan(0.035);
    for (let i = 1; i < 996; i++) {
      const x = sceneFromDisplay(i / 1000, 1);
      expect(x).toBeGreaterThan(sceneFromDisplay((i - 1) / 1000, 1));
      expect(filmic(x, 1)).toBeCloseTo(i / 1000, 7);
    }
  });

  it('gives display-referred things (stars, the Moon, the empty sky) back their display values at every exposure', () => {
    for (const e of EXPOSURES) {
      for (const display of [0, 0.001, 0.05, 0.3, 0.72, 0.99]) {
        expect(filmic(sceneFromDisplay(display, e), e)).toBeCloseTo(display, 6);
      }
    }
  });

  it('stops short of the unbounded light a display value of 1 would need, which still encodes to 255', () => {
    for (const e of EXPOSURES) {
      const light = sceneFromDisplay(1.6, e);
      expect(Number.isFinite(light)).toBe(true);
      expect(light).toBeLessThan(65504); // half float
      expect(Math.round(255 * toSrgb(filmic(light, e)))).toBe(255);
    }
    expect(sceneFromDisplay(1, 1)).toBe(sceneFromDisplay(DISPLAY_LIMIT, 1));
  });

  it('averages jittered samples after tone mapping each, so one sample is the frame as it was', () => {
    for (const e of EXPOSURES) {
      for (const light of [0, 0.01, 0.3, 1, 12, 4000]) expect(averageDisplay([light], e)).toBe(filmic(light, e));
      // Identical samples average to themselves.
      expect(averageDisplay([0.4, 0.4, 0.4, 0.4], e)).toBeCloseTo(filmic(0.4, e), 12);
    }
  });

  it('keeps a bright edge as bright as the share of the pixel it covers, inside the display range', () => {
    // Ocean glint over a dark sea: one of eight samples hits the glint.
    const e = 1;
    const sea = 0.02;
    const glint = 5000;
    const samples = [glint, ...Array<number>(7).fill(sea)];
    const average = averageDisplay(samples, e);
    expect(average).toBeLessThanOrEqual(1);
    expect(average).toBeCloseTo((filmic(glint, e) + 7 * filmic(sea, e)) / 8, 12);
    expect(average).toBeLessThan(0.15);
    // Averaging the light first would turn the whole pixel nearly white.
    const lightFirst = filmic(samples.reduce((s, x) => s + x, 0) / 8, e);
    expect(lightFirst).toBeGreaterThan(0.99);
    // And it encodes inside 0–255.
    expect(Math.round(255 * toSrgb(average))).toBeLessThanOrEqual(255);
  });

  it('keeps the empty sky #02040a at every exposure', () => {
    const sky = [0x02, 0x04, 0x0a];
    for (const e of EXPOSURES) {
      const shown = sky.map((c) => Math.round(255 * toSrgb(filmic(sceneFromDisplay(toLinear(c / 255), e), e))));
      expect(shown).toEqual(sky);
    }
  });
});
