import { Canvas, invalidate, useFrame, useThree } from '@react-three/fiber';
import { type MutableRefObject, type PointerEvent, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { EARTH_RADIUS_KM, type GreatCircle } from '../../shared/geo/greatCircle';
import { moonPosition, sunDirection } from '../../shared/geo/solar';
import { adaptExposure, meterGlobe, targetExposure } from '../../shared/timeline/exposure';
import { cloudFieldAt, pinnedCloudRun } from '../../shared/weather/gfs';
import { type Vec3, dot, smoothstep } from '../../shared/geo/vec';
import type { AircraftType } from '../../shared/scene/aircraft';
import { coast, corridors, groundAt, nearbyTiles, openingTime, openingView, previewRate, surfaceTurn } from './homeGlobe';
import { DayDetail } from './dayDetail';
import { NightDetail } from './nightDetail';
import { HomeTrail } from './HomeTrail';
import { Aircraft } from './Aircraft';
import { type EarthTextures, type Quality, currentSurfaceMonth, loadEarthTextures } from './assets';
import { CIRRUS_RADIUS, CLOUD_RADIUS, type CloudSet, Clouds, type DeckLook, type WeatherStep, cloudFrameAt, loadWeatherStep, releaseWeatherStep } from './Clouds';
import { craftLight, meterCloudCover } from './craftLight';
import { dayAlbedo } from './dayAlbedo';
import { LinearDisplay } from './display';
import { Atmosphere, Earth } from './Earth';
import { skyLights } from './lighting';
import { Stars } from './Stars';
import { SunlitButton } from './SunlitButton';
import { Moon, Sun, sunVisibleFraction } from './SunAndMoon';
import type { ShadowCaster } from './planeShadow';

const DEG = Math.PI / 180;
const CAMERA_DISTANCE = 3.4;
const CAMERA_FOV = 32;
/** Where the camera starts when the visitor's location is unknown: over the middle of the contiguous United States. */
const DEFAULT_VIEW = { lat: 39.5 * DEG, lon: -98.35 * DEG };
const LAT_RANGE = [-70 * DEG, 80 * DEG] as const;
const TYPES: AircraftType[] = ['B789', 'A359', 'B77W'];
const CRUISE_KMH = 850;
/**
 * Display altitude of the planes here (Earth radii): always at cruise, above the cloud deck's top (0.004), so they
 * are never veiled by it (cloudCrossing.ts) and always shade its tops. The same rule as journeys, applied below.
 */
const FLIGHT_ALTITUDE = 0.006;
/** New planes start at least this far (about 12°) from planes already in the air. */
const MIN_SPACING_COS = Math.cos(12 * DEG);
const HOUR = 3_600_000;
/** Weather steps every 6 simulated hours, carried by the wind in between. */
const CLOUD_STEP_HOURS = 6;
/** Centred (beside the chat), the whole globe fills this share of the frame's shorter side. */
const CENTRED_FILL = 0.8;
/** How quickly the camera moves between the hero framing and the centred one (per second, exponential). */
const FRAMING_RATE = 3.2;

/** The camera distance at which the whole globe fills CENTRED_FILL of the frame's shorter side. */
function centredDistance(aspect: number): number {
  const halfV = (CAMERA_FOV * Math.PI) / 360;
  const halfH = Math.atan(Math.tan(halfV) * aspect);
  return 1 / Math.sin(CENTRED_FILL * Math.min(halfV, halfH));
}

/**
 * The part of a canvas this tall, at the top of the window, that's inside it, px. On a phone's homepage the scene
 * reaches below the window, under Safari's toolbar (styles.css): the view is framed for the part inside, and carries on
 * below.
 */
const frameHeight = (height: number) => Math.min(height, document.documentElement.clientHeight);

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
/** Smoothstep, so the move starts and ends gently. */
const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * How far below the camera's line of sight to place the globe so the planet's top edge
 * appears at `horizon`, a fraction of the frame height from the top. The edge is the surface
 * (radius 1): the atmosphere's faint outer glow, which varies with the lighting, sits just above it.
 */
function globeDrop(horizon: number): number {
  const half = (CAMERA_FOV * Math.PI) / 360;
  const below = Math.atan((2 * horizon - 1) * Math.tan(half));
  return (1 + CAMERA_DISTANCE * Math.sin(below)) / Math.cos(below);
}

/**
 * The place the camera hovers over is shown in the middle of the band of Earth visible below
 * the hero. This is how far above the globe's camera-facing equator that middle point is.
 */
function viewLatitude(horizon: number, drop: number): number {
  const tanHalf = Math.tan((CAMERA_FOV * Math.PI) / 360);
  const ndcY = (1 - 2 * horizon - 1) / 2; // halfway between the horizon and the bottom edge
  const dir = new THREE.Vector3(0, ndcY * tanHalf, -1).normalize();
  const hit = new THREE.Ray(new THREE.Vector3(0, 0, CAMERA_DISTANCE), dir).intersectSphere(
    new THREE.Sphere(new THREE.Vector3(0, -drop, 0), 1),
    new THREE.Vector3(),
  );
  if (!hit) return 45 * DEG;
  return Math.atan2(hit.y + drop, hit.z);
}

/** Where the camera hovers (radians), plus the momentum a flick leaves behind. */
interface View {
  lat: number;
  lon: number;
  vLat: number;
  vLon: number;
  dragging: boolean;
  projection?: { distance: number; lift: number; latitude: number };
}

interface Flight {
  id: number;
  route: number;
  type: AircraftType;
  circle: GreatCircle;
  /** Progress along the circle, 0 to 1. */
  f: number;
  opening: boolean;
  born: number;
}

const clampLat = (lat: number) => Math.min(LAT_RANGE[1], Math.max(LAT_RANGE[0], lat));
const toThree = (v: Vec3) => new THREE.Vector3(v[0], v[1], v[2]);

/**
 * Where the camera starts: over the visitor, as Cloudflare places them from their IP address. The Worker writes that
 * into the homepage (src/server/index.ts). Otherwise, as in local development, DEFAULT_VIEW.
 */
function startView(): { lat: number; lon: number } {
  const tag = document.querySelector<HTMLMetaElement>('meta[name="visitor-location"]');
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(tag?.content ?? '');
  return m ? openingView(Number(m[1]) * DEG, Number(m[2]) * DEG) : DEFAULT_VIEW;
}

/**
 * An endless, live Earth: the real Sun, Moon, sunlight, and turning sky for a shared clock that opens near local dawn,
 * seen from a camera that stays over one place (the globe never drifts on its own), with a few
 * unlabelled planes crossing the view.
 */
function LiveEarth({
  textures,
  horizon,
  centred,
  view,
  animate,
  sunlitTarget,
  sunlitFade,
}: {
  textures: EarthTextures;
  horizon: number;
  centred: boolean;
  view: MutableRefObject<View>;
  animate: boolean;
  sunlitTarget?: RefObject<HTMLElement | null>;
  sunlitFade?: RefObject<HTMLElement | null>;
}) {
  const { camera, gl, size } = useThree();
  // 0 with the hero (the globe rising from the bottom), 1 beside the chat (the whole globe in the middle).
  const framing = useRef(centred ? 1 : 0);
  const globe = useRef<THREE.Group>(null);
  // The camera's exposure, metered on the globe in view and adapting as a camera does (applied by display.tsx).
  const exposure = useRef(0);
  // Stars and the Sun ride with the camera so they sit at infinity.
  const sky = useRef<THREE.Group>(null);
  const sunVisible = useRef(1);
  const [now] = useState(Date.now);
  const [startUtc] = useState(() => openingTime(now, groundAt(view.current.lat, view.current.lon)));
  const [region, setRegion] = useState(() => ({ lat: view.current.lat, lon: view.current.lon }));
  const [atlas, setAtlas] = useState<{ day: DayDetail; night: NightDetail }>();
  const standard = textures.quality === 'standard';
  useEffect(() => {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined') return;
    const abort = new AbortController();
    let tiles: typeof atlas;
    const timer = setTimeout(() => {
      const plan = nearbyTiles(region.lat, region.lon, standard);
      tiles = { day: new DayDetail(plan.day, textures.month, [], 2), night: new NightDetail(plan.night, textures.quality) };
      setAtlas(tiles);
      const refresh = () => { if (!abort.signal.aborted) invalidate(); };
      // Individual detail failures must leave the global maps usable.
      void Promise.allSettled([tiles.day.load(abort.signal, refresh), tiles.night.load(abort.signal, refresh)]);
    }, standard ? 180 : 700);
    return () => {
      clearTimeout(timer);
      abort.abort();
      tiles?.day.dispose();
      tiles?.night.dispose();
      setAtlas(undefined);
    };
  }, [region, standard, textures.month, textures.quality]);
  // Real clouds: today's weather-model run, loaded a step ahead of the clock.
  const cloudRun = useMemo(() => pinnedCloudRun(now), [now]);
  const cloudSteps = useRef(new Map<number, WeatherStep>());
  const cloudRequested = useRef(new Set<number>());
  const cloudFade = useRef(0);
  const clock = useRef(0);
  const flights = useRef<Flight[]>([]);
  const nextSpawn = useRef(-1);
  const nextId = useRef(0);
  const [, setFrame] = useState(0);
  const frame = Math.max(1, frameHeight(size.height));
  const aspect = size.width / frame;
  const heroDrop = globeDrop(horizon);
  const heroLatitude = useMemo(() => viewLatitude(horizon, heroDrop), [horizon, heroDrop]);
  const f = ease(framing.current);
  const distance = mix(CAMERA_DISTANCE, centredDistance(aspect), f);
  const drop = mix(heroDrop, 0, f);
  const reach = Math.hypot(distance, drop) - 1;

  // Frame the view for the part of the canvas inside the window, and draw the rest of the canvas as more of it.
  useLayoutEffect(() => {
    const cam = camera as THREE.PerspectiveCamera & { manual?: boolean };
    cam.manual = true; // R3F would fit the view to the whole canvas
    const width = Math.max(1, size.width);
    if (size.height > frame) cam.setViewOffset(width, frame, 0, 0, width, size.height);
    else {
      cam.clearViewOffset();
      cam.aspect = width / frame;
      cam.updateProjectionMatrix();
    }
    invalidate();
  }, [camera, size.width, size.height, frame]);

  useFrame((_, delta) => {
    const g = globe.current;
    if (!g) return;
    const dt = Math.min(delta, 0.1);
    const v = view.current;
    // Move the camera between the two framings; without motion it simply cuts.
    const goal = centred ? 1 : 0;
    framing.current = animate ? mix(framing.current, goal, 1 - Math.exp(-FRAMING_RATE * dt)) : goal;
    if (Math.abs(goal - framing.current) < 0.001) framing.current = goal;
    const k = ease(framing.current);
    const dist = mix(CAMERA_DISTANCE, centredDistance(aspect), k);
    const lift = mix(heroDrop, 0, k);
    const centreLatitude = mix(heroLatitude, 0, k);
    v.projection = { distance: dist, lift, latitude: centreLatitude };
    if (camera.position.z !== dist) {
      camera.position.set(0, 0, dist);
      camera.updateMatrixWorld();
    }
    if (!v.dragging && (v.vLat || v.vLon)) {
      // A flick keeps turning the globe briefly, then the camera settles over the new place.
      const x = coast(v.vLon, dt);
      const y = coast(v.vLat, dt);
      v.lon += x.delta;
      v.lat = clampLat(v.lat + y.delta);
      v.vLon = x.speed;
      v.vLat = y.speed;
      if (Math.abs(v.vLon) + Math.abs(v.vLat) < 0.002) v.vLon = v.vLat = 0;
      else if (!animate) invalidate();
    }
    const focus = groundAt(v.lat, v.lon);
    if (!v.dragging && !v.vLon && !v.vLat && dot(focus, groundAt(region.lat, region.lon)) < Math.cos(7 * DEG)) {
      setRegion({ lat: v.lat, lon: v.lon });
    }
    const elapsed = animate ? dt * previewRate(dot(focus, sun)) : 0;
    clock.current += elapsed;
    const nowUtc = startUtc + clock.current * 1000;
    const step = CLOUD_STEP_HOURS * HOUR;
    // The two steps around now, and the next once we're halfway to it.
    const current = Math.floor(nowUtc / step) * step;
    const wanted = [current, current + step, ...(nowUtc - current > step / 2 ? [current + 2 * step] : [])];
    for (const v of wanted) {
      if (cloudRequested.current.has(v)) continue;
      cloudRequested.current.add(v);
      const field = cloudFieldAt(v, cloudRun);
      if (field) {
        void loadWeatherStep(field).then((s) => {
          if (!s) return;
          cloudSteps.current.set(v, s);
          invalidate(); // a paused scene redraws once with the new clouds
        });
      }
    }
    // Steps already passed are let go, textures and all.
    for (const v of cloudSteps.current.keys()) {
      if (v >= current) continue;
      cloudSteps.current.delete(v);
      cloudRequested.current.delete(v);
      const field = cloudFieldAt(v, cloudRun);
      if (field) releaseWeatherStep(field);
    }
    // Clouds fade in when they first arrive; without motion they simply appear.
    if (cloudSteps.current.size) cloudFade.current = animate ? Math.min(1, cloudFade.current + dt / 1.5) : 1;

    g.position.set(0, -lift, 0);
    g.rotation.set(v.lat - centreLatitude, -Math.PI / 2 - v.lon, 0);
    g.updateMatrixWorld(true);
    const cameraLocal = g.worldToLocal(camera.position.clone());
    sky.current?.position.copy(cameraLocal);
    const sunNow = sunDirection(startUtc + clock.current * 1000);
    sunVisible.current = sunVisibleFraction([cameraLocal.x, cameraLocal.y, cameraLocal.z], sunNow);
    const inverse = g.quaternion.clone().invert();
    const forward = camera.getWorldDirection(new THREE.Vector3()).applyQuaternion(inverse);
    const up = camera.up.clone().applyQuaternion(inverse);
    const albedo = dayAlbedo(gl, textures.day);
    const target = targetExposure(
      meterGlobe([cameraLocal.x, cameraLocal.y, cameraLocal.z], [forward.x, forward.y, forward.z], [up.x, up.y, up.z], Math.tan(((camera as THREE.PerspectiveCamera).fov * Math.PI) / 360), sunNow, albedo, meterCloudCover(clouds)),
    );
    exposure.current = exposure.current && animate ? adaptExposure(exposure.current, target, dt) : target;
    gl.toneMappingExposure = exposure.current;
    const onScreen = (p: Vec3) => {
      if (p[0] * cameraLocal.x + p[1] * cameraLocal.y + p[2] * cameraLocal.z < 1.02) return false; // behind the horizon
      const ndc = g.localToWorld(toThree(p)).project(camera);
      return Math.abs(ndc.x) < 1 && Math.abs(ndc.y) < 1;
    };

    // Stage one flight in the first light. Later arrivals favour different
    // corridors and fade in and out, including when both airports are visible.
    const opening = nextSpawn.current < 0;
    for (const fl of flights.current) fl.f += elapsed * CRUISE_KMH / (3600 * EARTH_RADIUS_KM * fl.circle.angle);
    flights.current = flights.current.filter(fl => fl.f < 1 && onScreen(fl.circle.at(fl.f)));
    const capacity = Math.abs(dot(focus, sunNow)) < 0.13 ? 1 : 2;
    if (flights.current.length < capacity && (clock.current >= nextSpawn.current || !animate)) {
      let best = -Infinity;
      let choice: Flight | undefined;
      const id = nextId.current;
      for (const [route, candidate] of corridors.entries()) {
        if (flights.current.some(fl => fl.route === route)) continue;
        for (const [index, point] of candidate.samples.entries()) {
          const near = dot(focus, point);
          if (near < 0.65 || !onScreen(point)) continue;
          if (flights.current.some(fl => dot(fl.circle.at(fl.f), point) > MIN_SPACING_COS)) continue;
          const score = near - 0.14 * Math.abs(dot(point, sunNow) - 0.05) + (opening ? 0 : 0.13 * Math.cos(route * 7 + id * 13));
          if (score <= best) continue;
          best = score;
          choice = { route, circle: candidate.circle, f: (index + 2) / 20, id, type: TYPES[route % TYPES.length]!, opening: opening || !animate, born: clock.current };
        }
      }
      if (choice) {
        nextId.current++;
        flights.current.push(choice);
      }
      nextSpawn.current = clock.current + (choice ? 1250 : 360);
    }
    setFrame((n) => n + 1);
  });

  const utc = startUtc + clock.current * 1000;
  const lights = skyLights(utc);
  const sun = lights.sun;
  const cloudSet: CloudSet = { stepHours: CLOUD_STEP_HOURS, steps: cloudSteps.current, originMs: startUtc };
  const cloudFrame = cloudFrameAt(cloudSet, utc);
  // Leave some surface visible beneath the forecast even on an overcast opening.
  const clouds = cloudFrame && { ...cloudFrame, presence: cloudFrame.presence * cloudFade.current * 0.82 };
  const planeSize = 0.027 * reach;
  const opacity = flights.current.map(fl => (fl.opening ? 1 : smoothstep(0, 410, clock.current - fl.born))
    * smoothstep(0, 0.085, (1 - fl.f) * fl.circle.angle));
  // The camera in the Earth's frame: the planes' night light is set in the frame's terms (craftLight.ts).
  const turned = globe.current?.quaternion.clone().invert() ?? new THREE.Quaternion();
  const screenUp = new THREE.Vector3(0, 1, 0).applyQuaternion(turned);
  const eye = globe.current ? globe.current.worldToLocal(camera.position.clone()) : camera.position.clone();
  const planeLights = flights.current.map((fl) =>
    craftLight({
      ground: fl.circle.at(fl.f),
      altitude: FLIGHT_ALTITUDE,
      lights,
      eye: [eye.x, eye.y, eye.z],
      screenUp: [screenUp.x, screenUp.y, screenUp.z],
      albedo: dayAlbedo(gl, textures.day),
      clouds: clouds && { frame: clouds, top: CLOUD_RADIUS, cirrus: CIRRUS_RADIUS },
    }),
  );
  // The planes here are always at cruise, and cast their shadows so.
  const shadows: ShadowCaster[] = flights.current.map((fl, i) => ({
    type: fl.type,
    ground: fl.circle.at(fl.f),
    heading: fl.circle.tangent(fl.f),
    altitude: FLIGHT_ALTITUDE,
    size: planeSize,
    aloft: 1,
    weight: opacity[i]!,
    submersion: planeLights[i]!.submersion,
    overhead: planeLights[i]!.overhead,
  }));
  const deck: DeckLook | null = clouds && { frame: clouds, lights, shadows };
  // Everything lives in the Earth's frame, so the Sun, Moon, stars, sunlight, and planes stay true
  // to the clock while the globe is turned to put the camera's place in front.
  return (
    <>
      <group ref={globe}>
        <group ref={sky}>
          <Stars seed={7} utcMs={utc} faint={4800} />
          <Sun direction={sun} visible={sunVisible.current} />
        </group>
        <Moon position={moonPosition(utc)} sun={sun} />
        <Earth surface={atlas?.day} detail={atlas?.night} preview textures={textures} lights={lights} segments={standard ? 224 : 144} clouds={clouds} shadows={shadows} />
        {clouds && <Clouds frame={clouds} lights={lights} segments={standard ? 192 : 128} shadows={shadows} />}
        <Atmosphere preview surface={atlas?.day} heightMap={textures.height} sun={sun} segments={standard ? 160 : 96} shadows={shadows} />
        {flights.current.map((fl, i) => (
          <HomeTrail key={fl.id} circle={fl.circle} progress={fl.f} sun={sun} opacity={opacity[i]!} size={planeSize} altitude={FLIGHT_ALTITUDE} />
        ))}
        {flights.current.map((fl, i) => (
          <Aircraft
            key={fl.id}
            opacity={opacity[i]}
            preview
            type={fl.type}
            ground={fl.circle.at(fl.f)}
            heading={fl.circle.tangent(fl.f)}
            altitude={FLIGHT_ALTITUDE}
            size={planeSize}
            light={planeLights[i]!}
            clock={animate ? performance.now() / 1000 + fl.id * 0.41 : 0}
            deck={deck}
          />
        ))}
      </group>
      {sunlitTarget && <SunlitButton target={sunlitTarget} fade={sunlitFade} globe={globe} sun={sun} utcMs={utc} sunVisible={sunVisible.current} />}
    </>
  );
}

/**
 * `horizon`: where Earth's top edge should sit, as a fraction of the frame height from the top, with the hero. The
 * frame is the part of the canvas inside the window (frameHeight).
 * `centred`: frame the whole globe in the middle instead (beside the chat); the camera moves between the two.
 * `sunlitTarget`: a button over the globe to paint as an object lit by the scene (SunlitButton), fading with the
 * opacity of `sunlitFade`.
 * `wheelArea`: where a two-finger trackpad drag turns the globe (the whole window when absent).
 */
export function IdleEarth({
  quality,
  horizon,
  centred = false,
  sunlitTarget,
  sunlitFade,
  wheelArea,
}: {
  quality: Quality;
  horizon: number;
  centred?: boolean;
  sunlitTarget?: RefObject<HTMLElement | null>;
  sunlitFade?: RefObject<HTMLElement | null>;
  wheelArea?: RefObject<HTMLElement | null>;
}) {
  const [textures, setTextures] = useState<EarthTextures | null>(null);
  useEffect(() => {
    let alive = true;
    let release: ReturnType<typeof setTimeout> | undefined;
    // This month's surface. Show the light set immediately, then upgrade on capable devices.
    const month = currentSurfaceMonth();
    loadEarthTextures('low', month)
      .then((low) => {
        if (alive) setTextures(low);
        if (quality !== 'standard') return;
        return loadEarthTextures('standard', month).then((t) => {
          if (!alive) return;
          setTextures(t);
          // Once the sharper set is on screen, free the light set's GPU copies (the day textures are large).
          // three.js uploads them again if anything uses them later.
          release = setTimeout(() => {
            for (const k of ['day', 'night', 'water', 'height'] as const) if (low[k] !== t[k]) low[k].dispose();
          }, 2000);
        });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      clearTimeout(release);
    };
  }, [quality]);
  const reduceMotion = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Rest when unseen: stop the render loop while the globe is off screen or the tab is hidden.
  const container = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    let onScreen = true;
    const update = () => setVisible(onScreen && !document.hidden);
    const io = typeof IntersectionObserver !== 'undefined' && container.current
      ? new IntersectionObserver(([entry]) => { onScreen = !!entry?.isIntersecting; update(); })
      : null;
    if (io && container.current) io.observe(container.current);
    document.addEventListener('visibilitychange', update);
    return () => {
      io?.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  // Dragging moves the camera to hover over a new place; the surface follows the pointer,
  // which looks like spinning the globe. A flick carries on briefly.
  const [start] = useState(startView);
  const view = useRef<View>({ ...start, vLat: 0, vLon: 0, dragging: false });
  const drag = useRef<{ x: number; y: number; time: number; id: number } | null>(null);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, time: e.timeStamp, id: e.pointerId };
    view.current.dragging = true;
    view.current.vLat = view.current.vLon = 0;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Capture only keeps the drag alive outside the element; dragging works without it.
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const height = Math.max(1, frameHeight(rect.height));
    const v = view.current;
    const projection = v.projection;
    const hit = (x: number, y: number): Vec3 | null => {
      if (!projection) return null;
      const px = 2 * Math.tan(CAMERA_FOV * DEG / 2) / height;
      const dir = new THREE.Vector3((x - rect.left - rect.width / 2) * px, (rect.top + height / 2 - y) * px, -1).normalize();
      const origin = new THREE.Vector3(0, projection.lift, projection.distance);
      const point = new THREE.Ray(origin, dir).intersectSphere(new THREE.Sphere(new THREE.Vector3(), 1), new THREE.Vector3());
      return point && [point.x, point.y, point.z];
    };
    const from = hit(d.x, d.y);
    const to = hit(e.clientX, e.clientY);
    const turn = from && to && projection && surfaceTurn(from, to, v.lat - projection.latitude);
    const dx = (d.x - e.clientX) * 2 / height;
    const dy = (e.clientY - d.y) * 2 / height;
    const reliable = turn && Math.hypot(turn.lat, turn.lon) <= 3 * Math.hypot(dx, dy);
    const dLon = reliable ? turn.lon : dx;
    const dLat = reliable ? turn.lat : dy;
    v.lon += dLon;
    v.lat = clampLat(v.lat + dLat);
    const seconds = Math.max(0.008, (e.timeStamp - d.time) / 1000);
    const blend = 1 - Math.exp(-seconds * 25);
    const gain = Math.min(1 / seconds, 3.5 / Math.max(1e-6, Math.hypot(dLon, dLat)));
    v.vLon = mix(v.vLon, dLon * gain, blend);
    v.vLat = mix(v.vLat, dLat * gain, blend);
    drag.current = { x: e.clientX, y: e.clientY, time: e.timeStamp, id: d.id };
    invalidate();
  };
  const onPointerEnd = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    // A pause before letting go means no flick.
    if (reduceMotion || e.type === 'pointercancel' || e.timeStamp - drag.current.time > 80) view.current.vLat = view.current.vLon = 0;
    drag.current = null;
    view.current.dragging = false;
    invalidate();
  };

  // A two-finger trackpad drag arrives as wheel events, not pointer events. It moves the view like a drag
  // anywhere over the globe and its hero, which never scroll (.landing in styles.css). The system sends its own momentum
  // afterwards, so there is no flick. A pinch (ctrlKey) stays the browser's zoom. Handling the event also keeps
  // a sideways swipe from going back in history.
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return;
      const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      if (!dx && !dy) return;
      e.preventDefault();
      // The same scale as a drag; scrolling right or down moves the view east or south, so the surface
      // follows the fingers with natural scrolling.
      const perPx = 2 / Math.max(1, frameHeight(container.current?.clientHeight ?? window.innerHeight));
      const v = view.current;
      v.vLat = v.vLon = 0;
      v.lon += dx * perPx;
      v.lat = clampLat(v.lat - dy * perPx);
      invalidate();
    };
    const area: HTMLElement | Window = wheelArea?.current ?? window;
    area.addEventListener('wheel', onWheel as EventListener, { passive: false });
    return () => area.removeEventListener('wheel', onWheel as EventListener);
  }, [wheelArea]);

  return (
    <div
      ref={container}
      className="globe-scrub"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      <Canvas
        dpr={[1, quality === 'standard' ? 2 : 1]}
        camera={{ fov: CAMERA_FOV, near: 0.1, far: 200, position: [0, 0, CAMERA_DISTANCE] }}
        frameloop={reduceMotion || !visible ? 'demand' : 'always'}
        // Follow the stage as the chat rail slides open: R3F's default waits for resizing to stop, which leaves the
        // globe off centre during the slide. The page never scrolls, so there's no scroll to track either. Layout
        // sizes, because a phone's floating window (pip.ts) shrinks the stage with a transform, not a resize.
        resize={{ scroll: false, debounce: 0, offsetSize: true }}
        gl={{ antialias: true, toneMapping: THREE.ReinhardToneMapping }}
        aria-hidden="true"
      >
        <LinearDisplay background="#02040a">
          {textures && (
            <LiveEarth
              textures={textures}
              horizon={horizon}
              centred={centred}
              view={view}
              animate={!reduceMotion}
              sunlitTarget={sunlitTarget}
              sunlitFade={sunlitFade}
            />
          )}
        </LinearDisplay>
      </Canvas>
    </div>
  );
}
