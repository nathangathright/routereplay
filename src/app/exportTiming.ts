export type ExportFps = 60 | 30;

/** Preserve the authored clip's rounded frame boundary, including the final hold. */
export function exportTiming(timeline: { durationInFrames: number; fps: number }, fps: ExportFps) {
  return { durationInFrames: Math.max(1, Math.round(timeline.durationInFrames * fps / timeline.fps)), fps };
}

/** Adjacent 60 Hz frames share motion detail. Allow 50% more bits per second. */
export function exportBitrate(pixels: number, fps: ExportFps, rugged: boolean, dark: boolean) {
  const base = Math.min(24_000_000, (rugged ? 26 : dark ? 25 : 18) * pixels);
  return Math.round(base * (fps === 60 ? 1.5 : 1));
}
