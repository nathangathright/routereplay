import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { GreatCircle } from '../../shared/geo/greatCircle';
import { cross, dot, type Vec3, smoothstep } from '../../shared/geo/vec';

const STEPS = 32;
const DAYLIGHT = new THREE.Color(0.85, 0.92, 1);

/** A widening ribbon follows the actual flown arc. Depth testing hides it behind Earth. */
export function HomeTrail({ circle, progress, sun, opacity, size, altitude }: {
  circle: GreatCircle; progress: number; sun: Vec3; opacity: number; size: number; altitude: number;
}) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const indices = [];
    const uv = [];
    for (let i = 0; i <= STEPS; i++) {
      const a = i * 2;
      if (i) indices.push(a - 2, a - 1, a, a, a - 1, a + 1);
      uv.push(-1, i / STEPS, 1, i / STEPS);
    }
    g.setIndex(indices);
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((STEPS + 1) * 6), 3));
    return g;
  }, []);
  useEffect(() => () => geometry.dispose(), [geometry]);
  const positions = geometry.getAttribute('position');
  const length = Math.min(0.21, Math.max(0, progress * circle.angle - size * 0.38));
  const side = cross(circle.a, circle.tangent(0));
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const p = circle.at(progress - (size * 0.38 + length * t) / circle.angle);
    for (let j = 0; j < 2; j++) {
      const w = (2 * j - 1) * size * (0.046 + t * 0.11);
      positions.setXYZ(2 * i + j, p[0] * (1 + altitude) + w * side[0], p[1] * (1 + altitude) + w * side[1], p[2] * (1 + altitude) + w * side[2]);
    }
  }
  positions.needsUpdate = true;
  const mu = dot(circle.at(progress), sun);
  const uniforms = useMemo(() => ({ tint: { value: new THREE.Color() }, strength: { value: 0 } }), []);
  uniforms.tint.value.setRGB(1, 0.66, 0.39).lerp(DAYLIGHT, smoothstep(-0.04, 0.24, mu));
  uniforms.strength.value = opacity * smoothstep(-0.12, 0.04, mu) * 0.38;
  return (
    <mesh geometry={geometry} frustumCulled={false} renderOrder={4}>
      <shaderMaterial transparent depthWrite={false} side={THREE.DoubleSide} uniforms={uniforms}
        vertexShader={`varying vec2 trail;
          void main(){ trail = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`}
        fragmentShader={`varying vec2 trail;
          uniform vec3 tint;
          uniform float strength;
          void main(){
            float fade = smoothstep(0.0, 0.06, trail.y) * pow(1.0 - trail.y, 1.8);
            gl_FragColor = vec4(tint, strength * fade * exp(-4.0 * trail.x * trail.x));
            #include <colorspace_fragment>
          }`} />
    </mesh>
  );
}
