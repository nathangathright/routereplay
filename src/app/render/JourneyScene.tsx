import type { DayDetail } from './dayDetail';
import { useFrame, useThree } from '@react-three/fiber';
import { memo, useEffect, useMemo, useRef } from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import * as THREE from 'three';
import { moonPosition } from '../../shared/geo/solar';
import { length } from '../../shared/geo/vec';
import { AIRCRAFT_SHORT_SIDE_FRACTION, CRUISE_DISPLAY, type Timeline, evaluate, exposureAt, isSurfaceMode } from '../../shared/timeline/evaluate';
import { displayedTick } from '../playback';
import { Aircraft } from './Aircraft';
import type { EarthTextures } from './assets';
import { CIRRUS_RADIUS, CLOUD_RADIUS, type CloudSet, Clouds, type DeckLook, cloudFrameAt } from './Clouds';
import { craftLight, meterCloudCover } from './craftLight';
import { dayAlbedo } from './dayAlbedo';
import type { NightDetailTextures } from './nightDetail';
import { Atmosphere, Earth } from './Earth';
import { Labels } from './Labels';
import { skyLights } from './lighting';
import { Routes } from './Routes';
import { Stars } from './Stars';
import type { ShadowCaster } from './planeShadow';
import { Moon, Sun, sunVisibleFraction } from './SunAndMoon';
import { Vehicle } from './Vehicle';

export interface SceneStats {
  frame: number;
  t: number;
}

interface SceneProps {
  onDraw?: () => void;
  timeline: Timeline;
  textures: EarthTextures;
  clouds?: CloudSet | null;
  /** Full-resolution city lights near the airports; `detailVersion` changes as tiles arrive. */
  surface?: DayDetail;
  detail?: NightDetailTextures | null;
  detailVersion?: number;
  segments: number;
  /** Width ÷ height of the frame: the camera frames the route for this shape. */
  aspect: number;
  onFrame?: (s: SceneStats) => void;
}

// Keep the timeline at its authored rate for exposure and tile planning.
// Memoize skipped ticks so a slower GPU actually gets fewer scene renders.
export function JourneyScene({ stride, ...props }: SceneProps & { stride: number }) {
  const tick = useCurrentFrame();
  const { fps } = useVideoConfig();
  const frame = displayedTick(tick, stride);
  return <JourneyFrame {...props} frame={frame} t={frame / fps} />;
}

const JourneyFrame = memo(function JourneyFrame({
  frame, t, onDraw,
  timeline,
  textures,
  clouds = null,
  detail = null,
  surface,
  detailVersion = 0,
  segments,
  aspect,
  onFrame,
}: SceneProps & SceneStats) {
  const lastDraw = useRef<number | null>(null);
  useFrame(() => {
    if (frame === lastDraw.current) return;
    lastDraw.current = frame;
    onDraw?.();
    if (window.__rrRenderedFrames !== undefined) window.__rrRenderedFrames++;
  });
  const state = useMemo(() => evaluate(timeline, t, aspect), [timeline, t, aspect]);
  const { camera, invalidate, gl } = useThree();
  const cam = state.camera;
  const camDist = length(cam.position);

  // Apply the evaluated camera before this frame renders.
  const pc = camera as THREE.PerspectiveCamera;
  pc.position.set(cam.position[0], cam.position[1], cam.position[2]);
  pc.up.set(cam.up[0], cam.up[1], cam.up[2]);
  pc.lookAt(cam.target[0], cam.target[1], cam.target[2]);
  pc.fov = cam.fovDeg;
  pc.near = Math.max(0.002, (camDist - 1) * 0.05);
  pc.far = 200;
  pc.updateProjectionMatrix();
  // The camera's exposure for this frame, metered over the whole journey in advance (applied by display.tsx).
  const albedo = useMemo(() => dayAlbedo(gl, textures.day), [gl, textures.day]);
  const cloudMeter = useMemo(() => clouds
    ? (utcMs: number) => meterCloudCover(cloudFrameAt(clouds, utcMs))
    : null, [clouds]);
  gl.toneMappingExposure = exposureAt(timeline, t, albedo, cloudMeter);

  useEffect(() => {
    invalidate();
    onFrame?.({ frame, t });
  }, [frame, t, invalidate, onFrame, state, detailVersion, surface]);

  const sun = state.sun;
  const lights = useMemo(() => skyLights(state.physicalUtcMs), [state.physicalUtcMs]);
  const cloudFrame = clouds ? cloudFrameAt(clouds, state.physicalUtcMs) : null;
  // A constant-size icon, as in the offline renderer: every model is one unit nose to tail and spans the same
  // fraction of the frame's short side at every zoom.
  const toAircraft = camDist - 1 - state.aircraft.altitude;
  const shortSide = toAircraft * 2 * Math.tan((35 * Math.PI) / 180);
  const aircraftSize = AIRCRAFT_SHORT_SIDE_FRACTION * shortSide;
  // Each aircraft drawn casts its shadow, in proportion while one type dissolves into the next. Vehicles on
  // surface legs draw their own.
  const { ground, heading, altitude } = state.aircraft;
  // The light on the aircraft or vehicle, from the same Sun, Moon, air, and clouds as the globe (craftLight.ts).
  const light = craftLight({
    ground,
    altitude,
    lights,
    eye: cam.position,
    screenUp: cam.up,
    albedo,
    clouds: cloudFrame && { frame: cloudFrame, top: CLOUD_RADIUS, cirrus: CIRRUS_RADIUS },
  });
  // Under the deck a shadow stays off the cloud tops, and lands on them as the plane breaks out (planeShadow.ts).
  const { submersion, overhead } = light;
  const shadows: ShadowCaster[] = state.aircraft.mix.flatMap((m) =>
    isSurfaceMode(m.type)
      ? []
      : [{ type: m.type, ground, heading, altitude, size: aircraftSize, aloft: altitude / CRUISE_DISPLAY, weight: m.weight, submersion, overhead }],
  );
  // The deck as drawn this frame, for its veil over a craft under it (Clouds.tsx veilMaterial).
  const deck: DeckLook | null = cloudFrame && { frame: cloudFrame, lights, shadows };

  return (
    <>
      {/* Centred on the camera so the stars and Sun sit at infinity. */}
      <group position={cam.position as [number, number, number]}>
        <Stars seed={timeline.scene.seed} utcMs={state.physicalUtcMs} />
        <Sun direction={sun} visible={sunVisibleFraction(cam.position, sun)} />
      </group>
      <Moon position={moonPosition(state.physicalUtcMs)} sun={sun} />
      {/* Keep point lights registered to the same ground mesh on every tier. */}
      <Earth surface={surface} textures={textures} lights={lights} segments={Math.max(144, segments)} clouds={cloudFrame} detail={detail} shadows={shadows} />
      {cloudFrame && <Clouds frame={cloudFrame} lights={lights} segments={segments} shadows={shadows} />}
      <Atmosphere surface={surface} heightMap={textures.height} sun={sun} segments={Math.max(48, segments / 2)} shadows={shadows} />
      <Routes timeline={timeline} trail={state.trail} />
      {state.aircraft.mix.map((m) =>
        isSurfaceMode(m.type) ? (
          <Vehicle key={m.type} mode={m.type} timeline={timeline} state={state} shortSide={shortSide} light={light} opacity={m.weight} deck={deck} />
        ) : (
          <Aircraft
            key={m.type}
            type={m.type}
            opacity={m.weight}
            ground={state.aircraft.ground}
            heading={state.aircraft.heading}
            altitude={state.aircraft.altitude}
            size={aircraftSize}
            light={light}
            clock={t}
            deck={deck}
          />
        ),
      )}
      <Labels labels={state.labels} />
    </>
  );
});
