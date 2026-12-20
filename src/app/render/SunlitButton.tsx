import { useFrame, useThree } from '@react-three/fiber';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { moonPosition } from '../../shared/geo/solar';
import { type Vec3, normalize, scale, sub } from '../../shared/geo/vec';
import { EARTH_LIGHT, MOON_LIGHT, earthPhase, moonPhase, sunlightAt } from './sunlight';

const vertex = /* glsl */ `
uniform vec4 uRect;
uniform vec2 uResolution;
varying vec2 vPx;
void main() {
  // A quad just larger than the button, in drawing-buffer pixels.
  vPx = mix(uRect.xy - 2.0, uRect.zw + 2.0, uv);
  gl_Position = vec4(vPx / uResolution * 2.0 - 1.0, 0.0, 1.0);
}
`;

const fragment = /* glsl */ `
uniform vec4 uRect;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uMoonDir;
uniform vec3 uMoonColor;
uniform vec3 uEarthDir;
uniform vec3 uEarthColor;
uniform vec2 uTilt;
uniform float uHover;
uniform float uPress;
uniform float uAlpha;
varying vec2 vPx;

uniform sampler2D uSky;
uniform vec2 uOrigin;

void main() {
  vec2 centre = (uRect.xy + uRect.zw) * 0.5;
  vec2 halfSize = (uRect.zw - uRect.xy) * 0.5;
  float r = halfSize.y;
  vec2 p = vPx - centre;
  // Capsule: q runs from the nearest point on the core segment to this pixel.
  vec2 q = vec2(sign(p.x) * max(abs(p.x) - (halfSize.x - r), 0.0), p.y);
  float dist = length(q) - r; // negative inside
  float coverage = clamp(0.5 - dist, 0.0, 1.0);
  if (coverage <= 0.0) discard;

  // Sample the finished frame in display space. Pull rays inward most at
  // the curved ends, easing back to zero at the silhouette for a continuous
  // crossing. The slightly different RGB paths split bright pinpoints.
  vec2 xy = p / halfSize;
  vec2 outward = q / max(length(q), 0.001);
  float t = clamp(length(q) / r, 0.0, 1.0);
  float bend = smoothstep(0.12, 0.94, t) * (1.0 - smoothstep(0.88, 1.0, t));
  vec2 shift = (outward + 0.09 * uTilt) * r * bend * (0.23 + 0.19 * outward.x * outward.x) * (1.0 - 0.22 * uPress);
  vec2 size = vec2(textureSize(uSky, 0));
  vec2 uv = (vPx - uOrigin - shift) / size;
  vec2 fringe = 0.042 * shift / size;
  vec3 sky = vec3(texture2D(uSky, uv + fringe).r, texture2D(uSky, uv).g, texture2D(uSky, uv - fringe).b);

  // A uniform tint keeps broad light continuous across the glass. Isolate
  // pinpoints by comparing them with the light a few pixels away, so stars
  // can stay bright without carving a dark panel around the label.
  vec2 stepUV = vec2(0.09 * r) / size;
  vec3 surround = 0.25 * (texture2D(uSky, uv + stepUV).rgb + texture2D(uSky, uv - stepUV).rgb
    + texture2D(uSky, uv + vec2(stepUV.x, -stepUV.y)).rgb + texture2D(uSky, uv + vec2(-stepUV.x, stepUV.y)).rgb);
  float point = 1.0 - smoothstep(0.055, 0.24, dot(surround, vec3(0.2126, 0.7152, 0.0722)));
  vec3 color = sky * (0.26 + 0.72 * pow(t, 4.0));
  color += point * max(sky - surround, vec3(0.0)) * 0.88;
  color += vec3(0.084, 0.106, 0.147) + 0.038 * xy.y;
  color += uEarthColor * (0.36 + 0.30 * dot(xy, uEarthDir.xy));
  color += uMoonColor * (0.45 + 0.3 * dot(xy, uMoonDir.xy));
  vec2 offset = xy - uTilt;
  color += uHover * (0.024 + 0.075 * exp(-2.2 * dot(offset, offset)));
  color *= 1.0 - 0.13 * uPress;

  // Thin reflections follow the sky and the pointer along the meniscus.
  vec2 light = uSunDir.xy + uTilt * 0.32;
  float glint = smoothstep(0.23, 1.0, dot(outward, light));
  float sheen = dot(outward, normalize(vec2(-0.56, 0.83) + 0.36 * light));
  float arc = pow(abs(sheen), 4.0);
  float rim = smoothstep(0.924, 0.992, t);
  vec3 reflection = vec3(0.15, 0.19, 0.24) + arc * 0.52 + glint * uSunColor * 0.42;
  color += reflection * (rim + 0.19 * pow(t, 7.0));
  color += 0.08 * uSunColor * glint * bend;
  gl_FragColor = vec4(min(color, vec3(1.0)), coverage * uAlpha);
}
`;

const toVec3 = (v: THREE.Vector3): Vec3 => [v.x, v.y, v.z];

/**
 * Paints the landing page's button as a physical object floating in front of the camera, lit by the scene:
 * the real Sun (dimmed and reddened as it sets behind the Earth, gone while the planet eclipses it), the Moon at
 * its real phase, and blue earthlight from below. The DOM button stays the real control and keeps its label;
 * this refracts the scene underneath it and keeps the label itself sharp.
 *
 * `sun` is in the Earth's frame and `globe` is the group that turns the Earth's frame into the scene. The body fades
 * with the CSS opacity of `fade` (the hero around the button), which a transition can't apply to the canvas.
 */
export function SunlitButton({
  target,
  fade,
  globe,
  sun,
  utcMs,
  sunVisible,
}: {
  target: RefObject<HTMLElement | null>;
  fade?: RefObject<HTMLElement | null>;
  globe: RefObject<THREE.Group | null>;
  sun: Vec3;
  utcMs: number;
  sunVisible: number;
}) {
  const { camera, gl, invalidate } = useThree();
  const geometry = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: {
          uSky: { value: null as THREE.FramebufferTexture | null },
          uOrigin: { value: new THREE.Vector2() },
          uRect: { value: new THREE.Vector4() },
          uResolution: { value: new THREE.Vector2(1, 1) },
          uSunDir: { value: new THREE.Vector3() },
          uSunColor: { value: new THREE.Vector3() },
          uMoonDir: { value: new THREE.Vector3() },
          uMoonColor: { value: new THREE.Vector3() },
          uEarthDir: { value: new THREE.Vector3() },
          uEarthColor: { value: new THREE.Vector3() },
          uTilt: { value: new THREE.Vector2() },
          uHover: { value: 0 },
          uPress: { value: 0 },
          uAlpha: { value: 1 },
        },
        vertexShader: vertex,
        fragmentShader: fragment,
        transparent: true,
        depthTest: false,
        depthWrite: false,
      }),
    [],
  );
  useEffect(
    () => () => {
      material.uniforms.uSky!.value?.dispose();
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  // The latest scene state, read in the frame loop.
  const latest = useRef({ sun, utcMs, sunVisible });
  latest.current = { sun, utcMs, sunVisible };
  const pointer = useRef({ x: 0, y: 0, over: false, down: false });
  const eased = useRef({ x: 0, y: 0, hover: 0, press: 0 });

  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const p = pointer.current;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      p.x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1));
      p.y = Math.max(-1, Math.min(1, 1 - ((e.clientY - r.top) / r.height) * 2));
      p.over = true;
      invalidate();
    };
    const leave = () => {
      p.over = p.down = false;
      invalidate();
    };
    const down = () => {
      p.down = true;
      invalidate();
    };
    const up = () => {
      p.down = false;
      invalidate();
    };
    el.addEventListener('pointerenter', move);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerleave', leave);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', leave);
    return () => {
      el.removeEventListener('pointerenter', move);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerleave', leave);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', leave);
      delete el.dataset.sunlit;
    };
  }, [target, invalidate]);

  const tmp = useMemo(() => ({ v: new THREE.Vector3(), cam: new THREE.Vector3() }), []);
  const mesh = useRef<THREE.Mesh>(null);

  // This transparent mesh draws last. Copy only the patch under it on the GPU,
  // after tone mapping and before drawing the glass. No copy while chat is open.
  const capture = (renderer: THREE.WebGLRenderer) => {
    const u = material.uniforms;
    const rect = u.uRect!.value as THREE.Vector4;
    const origin = u.uOrigin!.value as THREE.Vector2;
    const { width, height } = renderer.domElement;
    const w = Math.min(width, Math.ceil(rect.z - rect.x + 4));
    const h = Math.min(height, Math.ceil(rect.w - rect.y + 4));
    origin.set(THREE.MathUtils.clamp(Math.floor(rect.x) - 2, 0, width - w), THREE.MathUtils.clamp(Math.floor(rect.y) - 2, 0, height - h));
    let sky = u.uSky!.value as THREE.FramebufferTexture | null;
    if (!sky || sky.image.width !== w || sky.image.height !== h) {
      sky?.dispose();
      sky = new THREE.FramebufferTexture(w, h);
      sky.minFilter = sky.magFilter = THREE.LinearFilter;
      u.uSky!.value = sky;
    }
    renderer.copyFramebufferToTexture(sky, origin);
  };

  useFrame((_, delta) => {
    const el = target.current;
    const g = globe.current;
    if (!el || !g) return;
    const u = material.uniforms;
    const alpha = fade?.current ? Number(getComputedStyle(fade.current).opacity) : 1;
    u.uAlpha!.value = alpha;
    if (mesh.current) mesh.current.visible = alpha > 0.001;

    // Where the button is, in the canvas's drawing-buffer pixels (origin bottom left).
    const canvas = gl.domElement;
    const c = canvas.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (c.width <= 0 || c.height <= 0 || b.width <= 0) return;
    const sx = canvas.width / c.width;
    const sy = canvas.height / c.height;
    (u.uRect!.value as THREE.Vector4).set((b.left - c.left) * sx, (c.bottom - b.bottom) * sy, (b.right - c.left) * sx, (c.bottom - b.top) * sy);
    (u.uResolution!.value as THREE.Vector2).set(canvas.width, canvas.height);

    // The lights, from the Earth's frame into view space (the button faces the viewer along +z).
    const { sun: s, utcMs: utc, sunVisible: visible } = latest.current;
    const observer = toVec3(g.worldToLocal(tmp.cam.copy(camera.position)));
    const toView = (out: THREE.Vector3, d: Vec3) =>
      out.set(d[0], d[1], d[2]).transformDirection(g.matrixWorld).transformDirection(camera.matrixWorldInverse);
    const moon = moonPosition(utc);
    const sunColor = sunlightAt(observer, s, visible);
    const moonColor = scale(MOON_LIGHT, moonPhase(observer, moon, s));
    const earthColor = scale(EARTH_LIGHT, earthPhase(observer, s));
    toView(u.uSunDir!.value as THREE.Vector3, s);
    toView(u.uMoonDir!.value as THREE.Vector3, normalize(sub(moon, observer)));
    toView(u.uEarthDir!.value as THREE.Vector3, normalize(scale(observer, -1)));
    (u.uSunColor!.value as THREE.Vector3).set(...sunColor);
    (u.uMoonColor!.value as THREE.Vector3).set(...moonColor);
    (u.uEarthColor!.value as THREE.Vector3).set(...earthColor);

    // Hovering tips the face toward the pointer; pressing dims it.
    const p = pointer.current;
    const e = eased.current;
    const k = 1 - Math.exp(-Math.min(delta, 0.1) * 14);
    e.x += ((p.over ? p.x : 0) - e.x) * k;
    e.y += ((p.over ? p.y : 0) - e.y) * k;
    e.hover += (Number(p.over) - e.hover) * k;
    e.press += ((p.down ? 1 : 0) - e.press) * k;
    (u.uTilt!.value as THREE.Vector2).set(e.x, e.y);
    u.uHover!.value = e.hover;
    u.uPress!.value = e.press;
    const settling =
      Math.abs((p.over ? p.x : 0) - e.x) + Math.abs((p.over ? p.y : 0) - e.y) +
      Math.abs(Number(p.over) - e.hover) + Math.abs(Number(p.down) - e.press) > 0.002;
    if (settling) invalidate(); // keeps easing when the globe only renders on demand

    if (el.dataset.sunlit !== 'true') el.dataset.sunlit = 'true';
  });

  return <mesh ref={mesh} geometry={geometry} material={material} onBeforeRender={capture} frustumCulled={false} renderOrder={1000} />;
}
