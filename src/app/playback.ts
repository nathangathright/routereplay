import type { Tier } from './tier';

// Keep the published timeline and export sampling intact. A double-rate
// player can return to every other tick without a seek, remount or clock jump.
export function playbackScale(fps: number, tier: Tier, pinned: boolean) {
  return fps === 30 && tier !== 'phone' && !pinned ? 2 : 1;
}

/** Count distinct scene draws during uninterrupted visible playback. */
export class DrawWindow {
  private start = 0;
  private draws = 0;

  reset() {
    this.draws = 0;
  }

  sample(now: number): number | null {
    if (!this.draws) this.start = now;
    const elapsed = now - this.start;
    this.draws++;
    if (elapsed < 3000) return null;
    const fps = (this.draws - 1) * 1000 / elapsed;
    this.reset();
    return fps;
  }
}

/** Snap both the renderer and control readout to the same displayed tick. */
export function displayedTick(tick: number, stride: number): number {
  return tick - tick % stride;
}

export function seekTick(seconds: number, fps: number, frames: number, stride: number): number {
  const frame = Math.round(seconds * (fps / stride));
  return Math.max(0, Math.min(frames - stride, frame * stride));
}
