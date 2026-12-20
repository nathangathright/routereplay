import { afterEach, expect, it, vi } from 'vitest';
import { DayDetail, ridgePlan } from '../../src/app/render/dayDetail';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(['elevation first', 'monthly first', 'missing elevation', 'missing monthly'] as const)('keeps imagery and heights independent with %s', async (scenario) => {
  const atlas = new DayDetail([{ cell: 0, frame: 0 }], 10);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let release!: () => void;
  const published = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', async (url: string) => {
    const elevation = url.endsWith('/elevation/0.webp');
    const source = elevation ? 'elevation' : 'monthly';
    if (scenario === 'missing ' + source) return new Response(null, { status: 404 });
    if (scenario.endsWith(' first') && scenario !== source + ' first') await published;
    return new Response(elevation ? '77' : '123');
  });
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => ({
    width: 608, height: 608, value: Number(await blob.text()), close() {},
  }));
  vi.stubGlobal('OffscreenCanvas', class {
    value = 0;
    getContext() { return this; }
    setTransform() {}
    drawImage(image: { value: number }) { this.value = image.value; }
    getImageData() { return { data: new Uint8ClampedArray(608 * 608 * 4).fill(this.value) }; }
  });
  try {
    const updates: number[][] = [];
    await atlas.load(new AbortController().signal, () => {
      updates.push(Array.from(atlas.tiles.image.data!.slice(0, 4)));
      release();
    });
    const rgb = scenario === 'missing monthly' ? 0 : 123;
    const heightCode = scenario === 'missing elevation' ? 0 : 77;
    expect(updates.at(-1)).toEqual([rgb, rgb, rgb, heightCode]);
    if (scenario === 'elevation first') expect(updates[0]).toEqual([0, 0, 0, 77]);
    if (scenario === 'monthly first') expect(updates[0]).toEqual([123, 123, 123, 0]);
    const { data, width, height } = atlas.index.image;
    expect(data![1]).toBe(rgb ? 255 : 0);
    expect(data![width * height * 2 + 1]).toBe(heightCode ? 255 : 0);
    expect(warn).toHaveBeenCalledTimes(scenario.startsWith('missing') ? 1 : 0);
  } finally {
    atlas.dispose();
  }
});

it('reserves the closest rugged views across the trip within the phone budget', () => {
  const plan = [0, 422, 487, 486, 423].map((cell, frame) => ({ cell, frame, score: [0, 0.4, 0.2, 0.1, 0.8][frame]! }));
  expect(ridgePlan(plan, 2).map(tile => tile.cell)).toEqual([486, 487]);
  expect(ridgePlan(plan, 5).map(tile => tile.layer)).toEqual([3, 2, 1]);
});

it.each(['ridge first', 'base first', 'missing ridge'] as const)('loads the refinement without overwriting fine imagery with %s', async scenario => {
  const atlas = new DayDetail([{ cell: 0, frame: 0 }, { cell: 486, frame: 0 }], 10, [{ cell: 1, frame: 0 }]);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  vi.stubGlobal('fetch', async (url: string) => {
    const ridge = url.includes('/ridges/');
    if (ridge && scenario === 'missing ridge') return new Response(null, { status: 404 });
    if ((ridge && scenario === 'base first') || (url.endsWith('/elevation/486.webp') && scenario === 'ridge first')) await ready;
    return new Response(ridge ? '88' : url.includes('blue-marble-fine') ? '66' : '44');
  });
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const value = Number(await blob.text());
    const width = value === 44 ? 608 : 1216;
    return { width, height: width, value, close() {} };
  });
  vi.stubGlobal('OffscreenCanvas', class {
    value = 0;
    getContext() { return this; }
    setTransform() {}
    drawImage(image: { value: number }) { this.value = image.value; }
    getImageData(_x: number, _y: number, w: number) { return { data: new Uint8ClampedArray(w * w * 4).fill(this.value) }; }
  });
  try {
    const { width, height, data } = atlas.index.image;
    const pos = ((height / 2 + 13 * 8) * width + 18 * 8) * 4;
    await atlas.load(new AbortController().signal, () => {
      if (data![pos] || data![pos + 1]) release();
    });
    expect(data![pos]).toBe(scenario === 'missing ridge' ? 1 : 33);
    expect(data![pos + 1]).toBe(255);
    expect(atlas.fineTiles.image.data![0]).toBe(66);
    expect(atlas.fineTiles.image.data![1216 * 1216]).toBe(scenario === 'missing ridge' ? 0 : 88);
  } finally {
    atlas.dispose();
  }
});
