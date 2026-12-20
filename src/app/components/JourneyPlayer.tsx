import { Player, type PlayerRef } from '@remotion/player';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { DrawWindow, displayedTick, playbackScale, seekTick } from '../playback';
import { RENDER_SIZES } from '../../shared/scene/constants';
import type { NormalizedSceneV1 } from '../../shared/scene/types';
import { buildTimeline } from '../../shared/timeline/evaluate';
import { JourneyComposition, type JourneyProps } from '../remotion/JourneyComposition';
import type { SceneStats } from '../render/JourneyScene';
import { TIERS, type Tier, pixelRatio, rememberStepDown, stepDown, tierDecision } from '../tier';

/** 'auto' follows the device's tier (tier.ts) and steps down if playback is slow; a tier holds it there. */
export type QualityMode = 'auto' | Tier;

export interface JourneyPlayerHandle {
  seekSeconds(seconds: number, pause?: boolean): number;
  pause(): void;
  play(): void;
  /** Show a moment: jump to `seconds`, pausing there unless `playing` is true; or just play (true) or pause (false). */
  show(seconds?: number, playing?: boolean): void;
  currentSeconds(): number;
  isPlaying(): boolean;
  /** Resolves once a frame of the given scene object has rendered with loaded assets. */
  whenRendered(scene: NormalizedSceneV1, timeoutMs?: number): Promise<boolean>;
  /** The hardware tier playback is drawing at now. */
  tier(): Tier;
  targetFps(): number;
}

export { webglAvailable } from '../device';

interface Props {
  scene: NormalizedSceneV1;
  qualityMode: QualityMode;
  onQualityDowngrade?: () => void;
  onFrame?: (frame: number) => void;
  onContextLost?: () => void;
  onPlayingChange?: (playing: boolean) => void;
  autoPlay?: boolean;
  /** Fill the parent edge to edge, framing the scene for its shape, with no built-in controls. */
  fill?: boolean;
}

/**
 * Layout size of an element in CSS pixels, kept current as it resizes. Transforms don't count: a phone's floating
 * window (pip.ts) shrinks the stage with one, and the journey should keep its frame.
 */
function useElementSize(ref: React.RefObject<HTMLElement | null>, enabled: boolean) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!enabled || !el) return;
    const measure = () => {
      const width = el.offsetWidth;
      const height = el.offsetHeight;
      if (width > 0 && height > 0) setSize((s) => (s?.width === width && s.height === height ? s : { width, height }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, enabled]);
  return size;
}

export const JourneyPlayer = forwardRef<JourneyPlayerHandle, Props>(function JourneyPlayer(
  { scene, qualityMode, onQualityDowngrade, onFrame, onContextLost, onPlayingChange, autoPlay = false, fill = false },
  ref,
) {
  const playerRef = useRef<PlayerRef>(null);
  const shell = useRef<HTMLDivElement>(null);
  const fillSize = useElementSize(shell, fill);
  const [decision] = useState(tierDecision);
  const [autoTier, setAutoTier] = useState<Tier>(decision.tier);
  const tier: Tier = qualityMode === 'auto' ? autoTier : qualityMode;
  const settings = TIERS[tier];
  const currentTier = useRef(tier);
  currentTier.current = tier;
  const timeline = useMemo(() => buildTimeline(scene), [scene]);
  const scale = playbackScale(timeline.fps, decision.tier, decision.pinned);
  const clockFps = timeline.fps * scale;
  const clockFrames = timeline.durationInFrames * scale;
  const [slow, setSlow] = useState(false);
  const stride = slow || tier === 'phone' ? scale : 1;
  const drawWindow = useMemo(() => new DrawWindow(), [scene, tier, stride, qualityMode]);
  const onDraw = useCallback(() => {
    if (!playerRef.current?.isPlaying() || document.hidden) {
      drawWindow.reset();
      return;
    }
    const fps = drawWindow.sample(performance.now());
    if (fps === null) return;
    if (scale === 2 && stride === 1) {
      if (fps < 52) setSlow(true);
      return;
    }
    const next = stepDown(tier);
    if (fps < 20 && next && qualityMode === 'auto' && !decision.pinned) {
      setAutoTier(next);
      rememberStepDown(tier, next);
      onQualityDowngrade?.();
    }
  }, [drawWindow, scale, stride, tier, qualityMode, decision.pinned, onQualityDowngrade]);
  // Boxed players show the default 16:9 frame; a filling player takes the shape of its parent.
  const size = fill ? fillSize : RENDER_SIZES['16:9'];
  const renderedScene = useRef<NormalizedSceneV1 | null>(null);
  const waiters = useRef<{ scene: NormalizedSceneV1; resolve: (v: boolean) => void }[]>([]);

  const handleFrame = useCallback(
    (s: SceneStats) => {
      renderedScene.current = scene;
      waiters.current = waiters.current.filter((w) => {
        if (w.scene === scene) {
          w.resolve(true);
          return false;
        }
        return true;
      });
      onFrame?.(s.frame);
    },
    [scene, onFrame],
  );

  // ?debug renders at export pixel ratio with a readable drawing buffer for frame comparison checks.
  const debugCapture = useMemo(() => new URLSearchParams(location.search).has('debug'), []);
  const dpr = debugCapture ? 1 : pixelRatio(settings, window.devicePixelRatio);
  // ?samples=N draws each frame N times, jittered and averaged, as an export does (for comparisons).
  const samples = decision.samples ?? 1;
  const inputProps: JourneyProps = useMemo(
    () => ({ scene, settings, samples, dpr, capture: debugCapture, stride, onDraw, onContextLost, onFrame: handleFrame }),
    [scene, settings, samples, dpr, debugCapture, stride, onDraw, onContextLost, handleFrame],
  );

  useEffect(() => {
    const p = playerRef.current;
    const reset = () => drawWindow.reset();
    p?.addEventListener('pause', reset);
    p?.addEventListener('seeked', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      p?.removeEventListener('pause', reset);
      p?.removeEventListener('seeked', reset);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [drawWindow, size !== null]);

  // Report play and pause so custom controls can follow along.
  useEffect(() => {
    const p = playerRef.current;
    if (!p || !onPlayingChange) return;
    const onPlay = () => onPlayingChange(true);
    const onPause = () => onPlayingChange(false);
    p.addEventListener('play', onPlay);
    p.addEventListener('pause', onPause);
    onPlayingChange(p.isPlaying());
    return () => {
      p.removeEventListener('play', onPlay);
      p.removeEventListener('pause', onPause);
    };
  }, [onPlayingChange, size !== null]);

  useImperativeHandle(
    ref,
    () => ({
      seekSeconds(seconds: number, pause = true) {
        const p = playerRef.current;
        const frame = seekTick(seconds, clockFps, clockFrames, stride);
        if (p) {
          if (pause) p.pause();
          p.seekTo(frame);
        }
        return frame;
      },
      pause: () => playerRef.current?.pause(),
      play: () => playerRef.current?.play(),
      show(seconds?: number, playing?: boolean) {
        const p = playerRef.current;
        if (!p) return;
        if (seconds !== undefined) {
          if (playing !== true) p.pause();
          p.seekTo(seekTick(seconds, clockFps, clockFrames, stride));
        }
        if (playing === true) p.play();
        else if (playing === false) p.pause();
      },
      currentSeconds: () => displayedTick(playerRef.current?.getCurrentFrame() ?? 0, stride) / clockFps,
      isPlaying: () => playerRef.current?.isPlaying() ?? false,
      whenRendered(target, timeoutMs = 15000) {
        if (renderedScene.current === target) return Promise.resolve(true);
        return new Promise<boolean>((resolve) => {
          const entry = { scene: target, resolve };
          waiters.current.push(entry);
          setTimeout(() => {
            waiters.current = waiters.current.filter((w) => w !== entry);
            resolve(false);
          }, timeoutMs);
        });
      },
      tier: () => currentTier.current,
      targetFps: () => clockFps / stride,
    }),
    [clockFrames, clockFps, stride],
  );

  return (
    <div ref={shell} className={fill ? 'player-fill' : 'player-shell'}>
      {size && (
        <Player
          ref={playerRef}
          component={JourneyComposition as unknown as React.ComponentType<Record<string, unknown>>}
          inputProps={inputProps}
          durationInFrames={clockFrames}
          fps={clockFps}
          compositionWidth={size.width}
          compositionHeight={size.height}
          style={fill ? { width: '100%', height: '100%', display: 'block' } : { width: '100%', aspectRatio: `${size.width} / ${size.height}`, display: 'block' }}
          controls={!fill}
          loop
          autoPlay={autoPlay}
          clickToPlay={!fill}
          doubleClickToFullscreen={!fill}
          allowFullscreen={!fill}
          showVolumeControls={false}
          // Journeys are silent; muting keeps playback independent of the audio device.
          initiallyMuted
          numberOfSharedAudioTags={0}
          spaceKeyToPlayOrPause={!fill}
          acknowledgeRemotionLicense
        />
      )}
    </div>
  );
});
