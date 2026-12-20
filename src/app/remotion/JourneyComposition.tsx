import { planDayDetail, planFineSurface } from '../../shared/timeline/dayDetail';
import { DayDetail } from '../render/dayDetail';
import { ThreeCanvas } from '@remotion/three';
import * as THREE from 'three';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, useDelayRender, useVideoConfig } from 'remotion';
import type { NormalizedSceneV1 } from '../../shared/scene/types';
import { buildTimeline } from '../../shared/timeline/evaluate';
import { planNightDetail } from '../../shared/timeline/nightDetail';
import { type EarthTextures, journeySurfaceMonth, loadEarthTextures, loadLabelFont } from '../render/assets';
import { type CloudSet, loadJourneyClouds } from '../render/Clouds';
import { LinearDisplay } from '../render/display';
import { JourneyScene, type SceneStats } from '../render/JourneyScene';
import { NightDetail } from '../render/nightDetail';
import { SceneSettingsProvider } from '../render/sceneSettings';
import type { TierSettings } from '../tier';

export interface JourneyProps extends Record<string, unknown> {
  scene: NormalizedSceneV1;
  /** The hardware tier's settings (tier.ts): textures, segments, steps, shadow maps, city-light tiles. */
  settings: TierSettings;
  /** Jittered samples per frame, averaged (display.tsx); 1 draws each frame once. */
  samples?: number;
  /** Device pixel ratio for the WebGL backing store; 1 during export. */
  dpr?: number;
  /** True during export so the canvas can be captured. */
  capture?: boolean;
  onContextLost?: () => void;
  stride?: number;
  onDraw?: () => void;
  onFrame?: (s: SceneStats) => void;
}

/** The empty sky's colour. */
const SKY = '#02040a';

/**
 * The one composition shared by playback (Remotion Player) and local export
 * (@remotion/web-renderer). Only the tier's settings, samples, and pixel ratio differ between them.
 */
export function JourneyComposition({ scene, settings, samples = 1, dpr = 1, capture = false, onContextLost, stride = 1, onDraw, onFrame }: JourneyProps) {
  const quality = settings.textures;
  const { width, height } = useVideoConfig();
  const timeline = useMemo(() => buildTimeline(scene), [scene]);
  const [textures, setTextures] = useState<EarthTextures | null>(null);
  const [clouds, setClouds] = useState<CloudSet | null>(null);
  const [detail, setDetail] = useState<{ textures: NightDetail; version: number } | null>(null);
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  // The Blue Marble month of the first departure, in the origin's local time.
  const month = journeySurfaceMonth(scene);

  useEffect(() => {
    let alive = true;
    const handle = delayRender('Loading Earth textures and label font');
    Promise.all([loadEarthTextures(quality, month), loadLabelFont()])
      .then(([t]) => {
        if (!alive) return;
        setTextures(t);
        continueRender(handle);
      })
      .catch((e: unknown) => cancelRender(e instanceof Error ? e : new Error(String(e))));
    return () => {
      alive = false;
      continueRender(handle);
    };
  }, [quality, month, delayRender, continueRender, cancelRender]);

  // Weather-model clouds load before the first frame, so playback and export draw the same sky.
  // If they can't be fetched, the journey plays without them rather than failing.
  useEffect(() => {
    let alive = true;
    const handle = delayRender('Loading clouds');
    loadJourneyClouds(scene)
      .catch(() => null)
      .then((c) => {
        if (alive) setClouds(c);
        continueRender(handle);
      });
    return () => {
      alive = false;
      continueRender(handle);
    };
  }, [scene, delayRender, continueRender]);

  // The global map can draw immediately during playback. Capture waits for all
  // workers, including any failed cells, so imagery never changes during export.
  const dayPlan = useMemo(() => planDayDetail(timeline, quality === 'low' ? 8 : 20), [timeline, quality]);
  // One 608² RGBA layer costs exactly one 1216² single-channel layer.
  // On dark phone journeys, reuse the unused monthly slots for city detail.
  const fineCap = quality === 'standard' ? 16 : dayPlan.length === 0 ? 13 : 5;
  const finePlan = useMemo(() => planFineSurface(timeline, fineCap), [timeline, fineCap]);
  const [surface, setSurface] = useState<{ atlas: DayDetail; version: number }>();
  useEffect(() => {
    const atlas = new DayDetail(dayPlan, month, finePlan, quality === 'low' ? 2 : 5);
    const controller = new AbortController();
    const handle = capture ? delayRender('Loading satellite imagery') : null;
    let waiting = handle !== null;
    const release = () => {
      if (waiting && handle !== null) continueRender(handle);
      waiting = false;
    };
    let version = 0;
    const publish = () => setSurface({ atlas, version: ++version });
    publish();
    // Leave time for the remaining capture setup inside Remotion's frame deadline.
    const timeout = window.setTimeout(() => controller.abort(), 12000);
    let active = true;
    atlas.load(controller.signal, () => {
      if (!capture) publish();
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) console.warn('Satellite imagery unavailable', error);
    }).finally(() => {
      window.clearTimeout(timeout);
      if (active) {
        publish();
        release();
      }
    });
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
      release();
      atlas.dispose();
    };
  }, [dayPlan, finePlan, month, quality, capture, delayRender, continueRender]);

  // Full-resolution city lights near the airports, in the order the camera reaches them. Export waits for all of
  // them; playback starts once the first frame's are in, and the rest arrive while it plays.
  //
  // When the plan changes (a live edit to a draft, or a quality switch), the previous tiles stay on screen until
  // the new plan's first frame's are in. Tiles are the same imagery whichever plan fetched them, so they are never
  // wrong, only incomplete, and the canvas never has to be torn down for them. Like clouds, the detail is
  // optional: a tile that fails to load leaves the global map in its cell rather than failing the journey.
  const plan = useMemo(() => planNightDetail(timeline, settings.nightDetailCap), [timeline, settings.nightDetailCap]);
  useEffect(() => {
    const night = new NightDetail(plan, quality);
    const controller = new AbortController();
    const handle = delayRender('Loading night detail');
    let waiting = true;
    const needed = capture ? night.tileCount : night.tilesBy(0);
    let version = 0;
    const show = () => {
      setDetail({ textures: night, version: ++version });
      if (waiting) {
        waiting = false;
        continueRender(handle);
      }
    };
    const update = (inOrder: number) => {
      if (inOrder >= needed) show();
    };
    update(0);
    night.load(controller.signal, update).catch((e: unknown) => {
      if (controller.signal.aborted) return;
      console.warn('Night detail incomplete; drawing the global night map where tiles are missing.', e);
      show();
    });
    return () => {
      controller.abort();
      if (waiting) {
        continueRender(handle);
        night.dispose();
      }
    };
  }, [plan, quality, capture, delayRender, continueRender]);

  // Free a replaced detail once the scene has drawn with its successor. The scene's own React root picks up new
  // props a little after this component commits, so the old textures get a moment's grace; freeing them while the
  // globe material still points at them would make three.js upload them again.
  const shown = useRef<NightDetail | null>(null);
  useEffect(() => {
    const previous = shown.current;
    shown.current = detail?.textures ?? null;
    if (previous && previous !== shown.current) setTimeout(() => previous.dispose(), 1000);
  }, [detail]);
  useEffect(() => () => shown.current?.dispose(), []);

  const onCreated = useCallback(
    (state: { gl: { domElement: HTMLCanvasElement } }) => {
      const canvas = state.gl.domElement;
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        onContextLost?.();
      });
    },
    [onContextLost],
  );

  return (
    <AbsoluteFill style={{ backgroundColor: SKY }}>
      {textures && detail && (
        <ThreeCanvas
          width={width}
          height={height}
          dpr={dpr}
          frameloop="demand"
          camera={{ fov: 30, near: 0.01, far: 200, position: [0, 0, 4] }}
          gl={{ antialias: true, preserveDrawingBuffer: capture, powerPreference: 'high-performance', toneMapping: THREE.ReinhardToneMapping }}
          onCreated={onCreated}
        >
          <SceneSettingsProvider value={settings}>
            <LinearDisplay background={SKY} samples={samples}>
              <JourneyScene
                stride={stride}
                onDraw={onDraw}
                timeline={timeline}
                textures={textures}
                clouds={clouds}
                detail={detail.textures}
                surface={surface?.atlas.plan === dayPlan && surface.atlas.month === textures.month ? surface.atlas : undefined}
                detailVersion={detail.version + (surface?.version ?? 0)}
                segments={settings.segments}
                aspect={width / height}
                onFrame={onFrame}
              />
            </LinearDisplay>
          </SceneSettingsProvider>
        </ThreeCanvas>
      )}
    </AbsoluteFill>
  );
}
