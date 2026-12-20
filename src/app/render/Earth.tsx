import { DAY_FADE } from '../../shared/timeline/dayDetail';
import { DAY_DETAIL_GLSL, emptyDay, type DayDetail } from './dayDetail';
import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import type { Vec3 } from '../../shared/geo/vec';
import type { EarthTextures } from './assets';
import { CLOUD_GLSL, CLOUD_RADIUS, type CloudFrame, cloudUniforms, setCloudUniforms } from './Clouds';
import { sceneDefines, useLinearScene } from './display';
import { AIR_GLSL, ATMOSPHERE_TOP, CITY_GLSL, LIGHT_GLSL, type SkyLights, lightUniforms, setLightUniforms } from './lighting';
import { NIGHT_DETAIL_GLSL, type NightDetailTextures, nightDetailUniforms, setNightDetailUniforms } from './nightDetail';
import { PLANE_SHADOW_GLSL, type ShadowCaster, planeShadowUniforms, setPlaneShadowUniforms } from './planeShadow';
import { useSceneSettings } from './sceneSettings';

export { ATMOSPHERE_TOP };

// At the homepage opening the foreground is about three Earth radii away.
// Keep that region in the journey renderer's full-detail range.
const HOME_DETAIL_SCALE = 0.105;

const earthVertex = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalL;
varying vec3 vEyeL;
void main() {
  vUv = uv;
  vNormalL = normal;
  vec4 world = modelMatrix * vec4(position, 1.0);
  // Rotate the eye vector back into the same Earth frame as wind and sunlight.
  vEyeL = (cameraPosition - world.xyz) * mat3(modelMatrix);
  gl_Position = projectionMatrix * viewMatrix * world;
}
`;

// Follow the atmosphere’s 7.2x stretch at low elevations, rolling off smoothly,
// keeping even high plateaus below the drawn cloud deck. Keep sea-level
// paths at night and near the silhouette, where the geometry stays round.
const TERRAIN_AIR_GLSL = /* glsl */ `
${DAY_DETAIL_GLSL}
// The global map stays resident. Near the route, monthly RGB tiles share
// their alpha channel with independent 1 arc minute ETOPO elevations.
uniform sampler2D heightMap;
// The homepage uses a much narrower lens than the journey camera. Match
// the detail range to its foreground, with mip selection still per pixel.
uniform float detailScale;
uniform float airglow;
float terrainKm(vec2 uv, float lod, float fineLod, float amount) {
  float base = max(textureLod(heightMap, uv, lod).r * 255.0 - 64.0, 0.0) * 0.04;
  if (amount <= 0.0) return base;
  // Each ray sample can cross a tile edge or the date line. Use the
  // adjacent layer when available, fading back to base across missing edges.
  vec2 pos = vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0));
  vec2 indexUV = vec2(pos.x, 0.5 + pos.y * 0.5);
  ivec2 size = textureSize(dayIndex, 0);
  vec2 entry = texelFetch(dayIndex, min(ivec2(indexUV * vec2(size)), size - 1), 0).rg;
  if (entry.y < 0.5) return base;
  float edge = smoothstep(0.5, 1.0, textureLod(dayIndex, indexUV, 0.0).g);
  vec2 dims = vec2(36.0, 18.0);
  int address = int(round(entry.x * 255.0));
  int slot = address >> 5;
  vec3 coord = vec3(withinTile(pos * dims, dims), float(address & 31));
  float high = textureLod(dayTiles, coord, fineLod).a * (255.0 * 0.035);
  if (slot > 0 && fineLod < 2.4) {
    // The 30 arc second layer has twice the resolution and twice the gutter.
    // Fade into the common 1 minute field at the edge and along distant rays.
    vec2 border = min(coord.xy, 1.0 - coord.xy) * 608.0 - 4.0;
    float weight = smoothstep(0.0, 9.0, min(border.x, border.y))
                 * (1.0 - smoothstep(1.4, 2.4, fineLod));
    float layer = float(textureSize(fineTiles, 0).z - slot);
    float detail = textureLod(fineTiles, vec3(coord.xy, layer), max(0.0, fineLod + 0.51)).r;
    high = mix(high, detail * (255.0 * 0.035), weight);
  }
  return mix(base, high, edge * amount);
}

void terrainFilter(vec2 uv, float footprint, float spread, float mu, out float amount, out float fineLod) {
  amount = (1.0 - smoothstep(${DAY_FADE.join(', ')}, spread)) * smoothstep(-0.08, 0.02, mu);
  // Leave the base sampling interval intact until elevation arrives.
  if (amount > 0.0) {
    vec2 indexUV = vec2(uv.x, 0.5 + uv.y * 0.5);
    amount *= smoothstep(0.5, 1.0, textureLod(dayIndex, indexUV, 0.0).g);
  }
  float fineKm = 40030.0 / 21600.0;
  // A compressed view can put both sides of a ridge in one pixel. Widen
  // the filter at that point while retaining narrow ridges in close views.
  float compressed = smoothstep(1.0, 2.1, footprint);
  fineLod = log2(max(0.5, 2.05 * footprint / fineKm)) + 0.32 * compressed;
}

float opticalRise(float km, float mu, float facing) {
  float rise = 24.0 * (1.0 - exp(-0.30 * km));
  return rise / 6371.0 * smoothstep(0.0, 0.105, mu) * smoothstep(0.16, 0.52, facing);
}
`;

const earthFragment = /* glsl */ `
uniform sampler2D dayMap;
uniform sampler2D nightMap;
uniform sampler2D waterMap;
uniform sampler2D oceanMap;
varying vec2 vUv;
varying vec3 vNormalL;
varying vec3 vEyeL;
${LIGHT_GLSL}
${AIR_GLSL}
${TERRAIN_AIR_GLSL}
${CITY_GLSL}
${CLOUD_GLSL}
${NIGHT_DETAIL_GLSL}
${PLANE_SHADOW_GLSL}

// Project a facet slope onto the wind ellipse. Reciprocal stretches keep
// the area fixed and the regularized response becomes isotropic in a calm.
float seaSlope(vec3 slope, vec3 wind, float stretch, float response) {
  float along = dot(slope, wind);
  return max(0.0, dot(slope, slope) * stretch - along * along * response * (1.0 + 1.0 / stretch));
}

float seaLobe(float slope2, float nh2, float width2) {
  float d = slope2 + nh2 * width2;
  return width2 / (PI * d * d);
}

// Model unresolved groups of wave facets. As the half vector sweeps across
// the ocean, different groups line up with it and flash in succession.
float glint(vec3 g, vec3 V, vec3 L, vec3 wind, float roughness, float footprint) {
  float nl = dot(g, L);
  float nv = max(dot(g, V), 0.0);
  if (nl <= 0.0 || nv <= 0.0) return 0.0;
  vec3 H = normalize(L + V);
  float nh = clamp(dot(g, H), 0.0, 1.0);
  float lh = clamp(dot(H, L), 0.0, 1.0);
  float response = 0.92 / (dot(wind, wind) + 64.0);
  float stretch = 1.0 + response * dot(wind, wind);
  vec3 slope = H - nh * g;
  float slope2 = seaSlope(slope, wind, stretch, response);
  float a2 = roughness * roughness;
  float nh2 = nh * nh;
  float distribution = seaLobe(slope2, nh2, a2 * 1.38);
  float core = 1.0 - smoothstep(0.045, 0.15, slope2);
  if (core > 0.0) {
    // Sample in Earth coordinates to avoid seams and screen-space swimming.
    // Keep drift bounded and continuous across midnight and timeline seeks.
    float phase = utcHours * (2.0 * PI / 24.0);
    vec3 p = g + wind * (300.0 / 6371000.0) * sin(phase);
    // Decorrelate the two lattices from the larger sea-state patches.
    p -= (2.0 / 21.0) * dot(p, vec3(4, -2, 1)) * vec3(4, -2, 1);
    vec3 q = p - (2.0 / 14.0) * dot(p, vec3(1, 2, 3)) * vec3(1, 2, 3);
    float resolved = 1.0 - smoothstep(2.0, 7.0, footprint);
    float fine = 1.0 - smoothstep(1.0, 2.7, footprint);
    vec3 tilt = vec3(0.0);
    float sparkle = 1.0;
    if (resolved > 0.0) {
      vec3 swell = vec3(geoNoise(q, 14.0, 825u), geoNoise(p, 11.0, 452u), geoNoise(q, 9.0, 901u)) - 0.5;
      tilt = (swell - g * dot(swell, g)) * (1.02 * roughness * resolved);
      if (fine > 0.0) {
        float facets = geoNoise(q, 4.6, 1747u) - 0.5;
        float grain = geoNoise(p, 3.2, 3781u) - 0.5;
        vec3 ripple = vec3(facets, grain, geoNoise(q, 3.8, 723u) - 0.5);
        tilt += (ripple - g * dot(g, ripple)) * (0.94 * roughness * fine);
        sparkle = exp2(3.8 * fine * (geoNoise(p.zxy, 4.1, 1259u) - 0.5) - 0.22 * fine * fine);
      }
    }
    // Return unresolved variance to the lobe instead of losing light as
    // the globe shrinks. The outer sheen stays broad even on still water.
    float tilted = seaSlope(slope - nh * tilt, wind, stretch, response);
    float narrow = a2 * (mix(0.36, 0.16, resolved) - 0.056 * fine);
    float glitter = seaLobe(tilted, nh2, narrow) * sparkle;
    distribution = mix(distribution, glitter, 0.48 * core);
  }
  float fresnel = 0.02 + 0.98 * pow(1.0 - lh, 5.0);
  float gl = 2.0 * nl / (nl + sqrt(a2 + (1.0 - a2) * nl * nl));
  float gv = 2.0 * nv / (nv + sqrt(a2 + (1.0 - a2) * nv * nv));
  return fresnel * distribution * gl * gv / (4.0 * nv) * 3.05;
}

// Sky reflectance rises toward the limb. Rougher water softens that rise.
float skyReflectance(float nv, float roughness) {
  float k = 2.29 * pow(1.0 - nv, 5.41);
  return 0.02 + (0.66 - 1.32 * roughness) * k / (1.0 + k);
}

// Skylight arriving at the ground point n from direction r: single scattering by air and haze along r, lit by
// sunlight whose own path to the ground has optical depth sunTau. Closed form for a flat, evenly mixed
// atmosphere: light scattered at a fraction t of the way down reaches the ground dimmed by
// e^-(t sunTau + (1 - t) viewTau). Blue overhead, paler toward the horizon, and orange toward a low Sun. Night
// is left to the terminator fade, as for the rest of the ground.
vec3 skyRadiance(vec3 n, vec3 r, vec3 s, vec3 sunTau) {
  vec2 col = columnUp(n, r);
  vec3 x = extinction(col) - sunTau;
  vec3 along = mix((1.0 - exp(-x)) / x, 1.0 - 0.5 * x, lessThan(abs(x), vec3(1e-3)));
  float c = dot(r, s);
  return SOLAR_RADIANCE * (BETA_R * col.x * airPhase(c) + BETA_M * col.y * hazePhase(c)) * exp(-sunTau) * along;
}

// Cloud between this ground point g and a light in direction s: where the beam crosses the cloud layer, and the
// high layer above it. Direct light keeps at least 32 % under thick cloud, as in routereplay's cloud_shadow.
vec3 cloudIntersection(vec3 g, vec3 s) {
  float gs = dot(g, s);
  return normalize(g + s * (-gs + sqrt(gs * gs + ${(CLOUD_RADIUS * CLOUD_RADIUS - 1).toFixed(6)})));
}

float cloudShadow(vec3 g, vec3 s) {
  float visibility = cloudVisibility(dot(g, normalize(sunDir)));
  if (visibility <= 0.0) return 1.0;
  vec3 shell = cloudIntersection(g, s);
  float transmission = (1.0 - 0.68 * cloudOpacity(shell, true)) * cirrusShadow(g, s);
  return mix(1.0, transmission, visibility);
}

// The monthly satellite composite resolves reefs and plumes but fills much of the
// open ocean with a constant colour. MODIS provides the regional background.
vec3 oceanAlbedo(vec3 base, float code, float pigment, float sunHeight, float viewDepth, float lod) {
  float depth = 12.0 * (exp2(max(64.0 - code, 0.0) / 16.0) - 1.0);
  // Sand can look like chlorophyll from orbit. Trust the measured cyan over banks.
  float cyan = min(base.g, base.b) - base.r;
  float bank = smoothstep(0.008, 0.115, cyan) * (1.0 - smoothstep(22.0, 68.0, depth));
  // Retain channels within a bank. Compare against a broader footprint in
  // the same monthly image and taper the contrast as the globe pulls away.
  if (bank > 0.0 && lod < 2.0) {
    vec3 local = textureLod(dayMap, vUv, lod + 1.65).rgb;
    float contrast = (cyan - (min(local.g, local.b) - local.r)) / (0.045 + cyan);
    float detail = clamp(contrast, -0.45, 0.55) * (1.0 - smoothstep(0.0, 2.0, lod));
    base *= 1.0 + bank * detail;
    bank = clamp(bank * (1.0 + detail), 0.0, 1.0);
  }
  float bloom = smoothstep(0.14, 0.92, pigment) * (1.0 - 0.93 * bank);
  vec3 sea = mix(vec3(0.0004, 0.002, 0.022), vec3(0.001, 0.016, 0.041), smoothstep(0.0, 0.55, bloom));
  sea = mix(sea, vec3(0.006, 0.049, 0.035), smoothstep(0.48, 1.0, bloom));

  // Approximate the two refracted paths through the water. Red disappears
  // fastest. Clear channels keep their blue long after the green falls away.
  vec2 cosines = vec2(max(sunHeight, 0.0), viewDepth);
  vec2 paths = inversesqrt(0.44 + 0.56 * cosines * cosines);
  float travel = depth * (paths.x + paths.y);
  vec3 absorption = mix(vec3(0.166, 0.047, 0.030), vec3(0.30, 0.125, 0.20), bloom);
  vec3 sand = mix(vec3(0.082, 0.345, 0.286), vec3(0.066, 0.100, 0.047), bloom);
  sea += sand * exp2(-travel * absorption) * (0.39 + 0.99 * bank);

  // Broad suspended colour follows productive shelves and warm river plumes.
  float shelf = 1.0 - smoothstep(0.0, 126.0, depth);
  float plume = smoothstep(0.015, 0.085, base.r - base.b * 0.55);
  float silt = max(smoothstep(0.78, 1.0, pigment), plume);
  sea += shelf * bloom * mix(vec3(0.002, 0.033, 0.035), vec3(0.078, 0.081, 0.029), silt);
  return sea + max(base - vec3(0.001, 0.0015, 0.007), 0.0) * vec3(0.88, 1.06, 1.10);
}

vec3 terrainNormal(vec3 g, vec2 uv, vec3 sun, float lod, float footprint, float spread, out float light, out float enclosure, out float height, out float basin, out float mistSun) {
  float mu = dot(g, sun);
  float amount, fineLod;
  terrainFilter(uv, footprint, spread, mu, amount, fineLod);
  float fineKm = 40030.0 / 21600.0;
  float compressed = smoothstep(1.0, 2.1, footprint);
  float coarseKm = exp2(lod) * 40030.0 / float(textureSize(heightMap, 0).x);
  float km = mix(coarseKm, max(fineKm * 0.62, 1.15 * footprint), amount);
  float parallel = max(length(g.xz), 0.05);
  vec3 east = normalize(vec3(g.z, 0.0, -g.x) + vec3(1e-7, 0.0, 0.0));
  vec3 north = cross(g, east);
  vec2 stepUv = vec2(1.0 / parallel, 2.0) * (km / 40030.0);
  height = terrainKm(uv, lod, fineLod, amount);
  vec2 x = vec2(stepUv.x, 0.0);
  vec2 y = vec2(0.0, stepUv.y);
  vec4 slopes = (vec4(terrainKm(uv + x, lod, fineLod, amount), terrainKm(uv - x, lod, fineLod, amount),
                      terrainKm(uv + y, lod, fineLod, amount), terrainKm(uv - y, lod, fineLod, amount)) - height) / km;
  // Opposing horizons distinguish a sheltered hollow from an exposed
  // hillside. Include broad valley walls as well as the nearest slopes.
  enclosure = 0.0;
  basin = 0.0;
  if (amount > 0.0 && mu > 0.0) {
    vec4 walls = (vec4(terrainKm(uv + 4.0*x, lod, fineLod+1.0, amount), terrainKm(uv - 4.0*x, lod, fineLod+1.0, amount),
                       terrainKm(uv + 4.0*y, lod, fineLod+1.0, amount), terrainKm(uv - 4.0*y, lod, fineLod+1.0, amount)) - height) / (4.0 * km);
    // Require higher ground on BOTH sides of one axis. A solitary
    // cliff should not collect a bright fringe along its foot.
    vec2 depth = min(walls.xz, walls.yw) * (4.0 * km);
    float hollow = smoothstep(0.025, 0.70, max(depth.x, depth.y));
    // A second, diagonal cross finds wider basins. Hold the span in
    // kilometres as the camera recedes. Filter the far walls over ~7 km.
    if (footprint < 9.0) {
      vec2 a = stepUv * (11.0 / km);
      vec2 b = a * vec2(1.0, -1.0);
      float farLod = max(lod, 0.6);
      float farFine = max(fineLod, 1.9);
      vec4 rim = vec4(terrainKm(uv+a, farLod, farFine, amount), terrainKm(uv-a, farLod, farFine, amount),
                      terrainKm(uv+b, farLod, farFine, amount), terrainKm(uv-b, farLod, farFine, amount));
      vec2 saddle = min(rim.xz, rim.yw);
      float pool = smoothstep(0.075, 1.1, max(saddle.x, saddle.y) - height);
      basin = amount * (0.55 * hollow + 0.45 * pool) * exp(-height / 4.2)
            * (1.0 - smoothstep(3.0, 9.0, footprint));
    }
    vec4 sky = max(walls, slopes);
    enclosure = amount * smoothstep(0.02, 0.32, max(sky.x + sky.y, sky.z + sky.w));
  }
  float dx = slopes.x - slopes.y;
  float dy = slopes.z - slopes.w;

  // Find the highest apparent ridge toward the Sun. Frequent near samples
  // resolve narrow valleys. Widen the footprint and penumbra farther out.
  float relief = mix(10.0, 4.0 - 0.55 * compressed, amount);
  light = 1.0;
  mistSun = 1.0;
  if (mu > 0.0 && mu < 0.86 && km < 45.0) {
    vec2 direction = vec2(dot(east, sun), dot(north, sun));
    vec2 ray = stepUv * normalize(direction);
    float slope = mu / length(direction);
    float blocked = 0.0;
    float mistBlocked = 0.0;
    for (int i = 0; i < 14; i++) {
      float d = exp2(float(i) * 0.49);
      float distanceKm = km * d;
      if (distanceKm > 155.0) break;
      float blur = max(0.0, float(i) * 0.49 - 3.0);
      float rise = terrainKm(uv + ray * d, lod + blur, fineLod + blur, amount) - height;
      float horizon = relief * rise / distanceKm - distanceKm / 12742.0;
      float shade = smoothstep(0.0, 0.13 + 0.046 * blur, horizon - slope);
      float reach = 1.0 - smoothstep(95.0, 155.0, distanceKm);
      blocked = max(blocked, shade * reach);
      // Integrate the fraction of the mist layer above the shadow line
      // using the same ridge samples as the ground, in physical km.
      float cutoff = (horizon - slope) * distanceKm / relief;
      mistBlocked = max(mistBlocked, smoothstep(0.0, 0.28 + 0.52 * basin, cutoff) * reach);
    }
    float fade = (1.0 - smoothstep(20.0, 45.0, km)) * (1.0 - smoothstep(0.62, 0.86, mu));
    light -= 0.87 * blocked * fade;
    mistSun -= mistBlocked * fade;
  }
  return normalize(g - (east * dx + north * dy) * (0.5 * relief));
}

// GFS wind aloft is a proxy for sea state. Vary the width of the glint
// in drifting patches, filtering out small scales at globe distance.
float seaRoughness(vec3 g, float footprint, out vec3 direction) {
  vec2 uv = gridUv(g);
  vec2 wind = mix(windAt(windA, uv), windAt(windB, uv), cloudBlend) * cloudPresence;
  vec3 east = cross(vec3(0, 1, 0), g);
  east /= max(length(east), 1e-4);
  direction = east * wind.x + cross(g, east) * wind.y;
  float phase = utcHours * (2.0 * PI / 24.0);
  vec3 p = drift(g, wind, 1500.0 * sin(phase));
  float chop = (geoNoise(p, 48.0, 371u) - 0.5) * (1.0 - smoothstep(12.0, 32.0, footprint));
  float fine = 1.0 - smoothstep(2.0, 6.0, footprint);
  if (fine > 0.0) chop += fine * 0.65 * (geoNoise(p, 12.0, 971u) - 0.5);
  return clamp(0.075 + 0.0024 * min(length(wind), 25.0) + 0.086 * chop, 0.045, 0.18);
}

// The global night map's light level. Where the map is magnified, bilinear sampling draws its texel grid as soft
// squares, so it is sampled through a cubic B-spline there; where it is minified, its mipmaps serve. The two blend
// over the last halving of magnification.
float globalLevel(vec2 uv) {
  vec2 size = vec2(textureSize(nightMap, 0));
  vec2 dx = dFdx(uv * size);
  vec2 dy = dFdy(uv * size);
  float lod = 0.5 * log2(max(dot(dx, dx), dot(dy, dy)));
  float smoothed = cubicSample(nightMap, uv, size, 0.0).r;
  return mix(smoothed, texture2D(nightMap, uv).r, smoothstep(-1.0, 0.0, lod));
}

// Night-side floor: a trace of the map so coasts still read (routereplay render.py, its lunar-mode level).
const vec3 NIGHT_FLOOR = vec3(0.00061, 0.00182, 0.00368);
// Diffuse light lingers on terrain as the ground loses direct sunlight.
// Shift toward blue in Earth's shadow and retain the underlying geography.
vec3 twilight(float mu, vec3 albedo) {
  float dusk = smoothstep(-0.18, -0.045, mu) * (1.0 - smoothstep(0.0, 0.12, mu));
  vec3 sky = mix(vec3(0.018, 0.038, 0.19), vec3(0.14, 0.058, 0.019), smoothstep(-0.045, 0.065, mu));
  return dusk * sky * (albedo + vec3(0.025));
}

void main() {
  vec3 V = normalize(vEyeL);
  // Light is measured in the Earth's own frame, so day and night stay on the ground however the globe is turned.
  vec3 g = normalize(vNormalL);
  vec3 s = normalize(sunDir);
  float mu = dot(g, s);
  float viewDepth = clamp(dot(g, V), 0.0, 1.0);
  float spread = detailScale * length(vEyeL) / max(viewDepth, 1e-3);
  vec3 albedo = daySurface(vUv, texture2D(dayMap, vUv).rgb, spread, mu);
  float water = texture2D(waterMap, vUv).r;
  vec2 ocean = texture2D(oceanMap, vUv).rg;
  float footprint = 6371.0 * max(length(dFdx(g)), length(dFdy(g)));
  float texels = footprint * float(textureSize(heightMap, 0).x) / 40030.0;
  float lod = log2(max(1.0, texels));
  float code = textureLod(heightMap, vUv, lod).r * 255.0;
  float ridge = 1.0;
  float enclosure = 0.0;
  float height = 0.0;
  float basin = 0.0;
  float mistSun = 1.0;
  vec3 n = g;
  if (water < 1.0) {
    vec3 terrain = terrainNormal(g, vUv, s, lod, footprint, spread, ridge, enclosure, height, basin, mistSun);
    n = normalize(mix(terrain, g, water));
    // Restore local contrast lost to filtering in valleys and river deltas.
    vec3 neighbourhood = textureLod(dayMap, vUv, lod + 1.6).rgb;
    vec3 detail = clamp(albedo - neighbourhood, -0.25 * albedo, 0.25 * albedo);
    // Steep faces already have strong local contrast from the moving Sun.
    // Avoid sharpening their satellite shading a second time.
    float steep = smoothstep(0.01, 0.18, 1.0 - dot(n, g));
    float highland = smoothstep(79.0, 122.0, code) * smoothstep(1.0, 2.1, footprint);
    albedo += mix(0.52, 0.08, max(steep, highland)) * detail * (1.0 - water);
  }
  vec3 wind = vec3(0.0);
  float roughness = 0.09;
  if (water > 0.0) {
    if (mu > 0.0 || (moonlight > 0.0 && dot(g, moonDir) > 0.0)) roughness = seaRoughness(g, footprint, wind);
    // Keep lakes, elevated terrain and bright ice in the monthly image.
    float marine = water * ocean.g * (1.0 - smoothstep(64.0, 65.0, code)) * (1.0 - smoothstep(0.25, 0.7, albedo.b));
    albedo = mix(albedo, oceanAlbedo(albedo, code, ocean.r, mu, viewDepth, lod), marine);
  }

  // Day: Lambert ground with a little skylight, reddened as the Sun gets low, shadowed by cloud and aircraft.
  float rise = opticalRise(height * (1.0 - water), mu, viewDepth);
  vec3 sun = groundLight(g * (1.0 + rise), s) * grazingSun(mu);
  float transmission = cloudShadow(g, s);
  float shadow = transmission * planeShadow(g) * mix(ridge, 1.0, water);
  vec3 day = albedo * (0.035 + 0.965 * max(dot(n, s), 0.0) * shadow) * sun;
  // Sky fill in mountain shade. Bright slopes scatter more light back into
  // snow-filled hollows, keeping the transition from sun to shadow legible.
  if (water < 1.0 && mu > 0.0) {
    float shade = 1.0 - ridge * smoothstep(-0.12, 0.36, dot(n, s));
    float bounce = smoothstep(0.10, 0.55, dot(albedo, vec3(0.21, 0.72, 0.07)));
    float relief = smoothstep(0.0, 0.17, 1.0 - dot(n, g) + 1.0 - ridge);
    day += albedo * vec3(0.70, 0.84, 1.0) * sun * (0.085 + 0.16 * bounce)
         * shade * relief * (1.0 - water) * transmission * smoothstep(0.0, 0.35, mu);
  }
  // Blue skylight reaches farther into shade than direct, warm sunlight.
  day *= 1.0 - vec3(0.29, 0.23, 0.15) * enclosure * (1.0 - water) * smoothstep(0.0, 0.16, mu);
  // Water also mirrors the sky, more of it toward the limb: what it reflects replaces light from below the
  // surface. The sky's light needs no cloud shadow; past the terminator band the day side isn't drawn.
  if (water > 0.0 && mu > -0.105) {
    vec3 reflected = reflect(-V, g);
    vec3 sky = skyRadiance(g, reflected, s, extinction(columnToLight(g, s)));
    sky *= grazingSun(mu);
    // The reflected ray meets the deck in a different place than the
    // shadow ray. Use the broad weather field for a soft cloud reflection.
    if (cloudPresence > 0.0 && mu > 0.0) {
      float cover = cloudOpacity(cloudIntersection(g, reflected), false);
      vec3 cloudLight = vec3(0.28, 0.31, 0.36) * sun * sqrt(mu);
      sky = mix(sky, cloudLight, 0.72 * cover * smoothstep(0.0, 0.09, mu));
    }
    day = mix(day, sky, water * skyReflectance(viewDepth, roughness));
  }
  if (water > 0.0 && mu > 0.0) {
    day += vec3(1.0, 0.96, 0.86) * glint(g, V, s, wind, roughness, footprint) * water * shadow * transmission * sun;
  }
  // Local aerosol layer below the clouds. The extra path through a
  // sheltered basin both attenuates the ground and scatters skylight.
  // Let warm direct light into the mist only where the ridge permits.
  if (basin > 0.0) {
    float lowSun = 1.0 - smoothstep(0.12, 0.68, mu);
    float depth = (0.21 + 0.18 * lowSun) * basin * (1.0 - water)
                * smoothstep(0.0, 0.12, mu) / max(viewDepth, 0.48);
    // Forward scatter brightens sun-facing views. A diffuse blue component
    // remains where the valley is too deep for the beam to clear the rim.
    float forward = max(0.0, -dot(V, s));
    vec3 diffuse = vec3(0.047, 0.093, 0.18) * smoothstep(0.0, 0.27, mu);
    vec3 beam = sun * (0.12 + 0.14 * lowSun + 0.36 * forward * forward) * mistSun;
    vec3 scatter = (diffuse * mix(0.55, 1.0, transmission) + beam * transmission) * planeShadow(g);
    day = mix(day, scatter, 1.0 - exp(-depth));
  }
  vec3 night = (albedo * 0.0036 + NIGHT_FLOOR) * (0.72 + 0.28 * viewDepth);
  vec3 color = mix(night, day, smoothstep(0.0, 1.0, (mu + 0.105) / 0.21));

  // Moonlight: the same ground and water response, at the Moon's phase and through the same air and cloud.
  float mm = dot(g, moonDir);
  if (moonlight > 0.0 && mm > -0.05) {
    vec3 moon = moonlight * groundLight(g, moonDir) * cloudShadow(g, moonDir);
    float silver = water > 0.0 ? glint(g, V, moonDir, wind, roughness, footprint) * water : 0.0;
    color += (0.965 * albedo * max(dot(n, moonDir), 0.0) + vec3(1.12, 1.38, 1.68) * silver) * moon;
  }

  color += twilight(mu, albedo);
  // City light from the global night map, or the full-resolution tiles where the camera is close.
  float level = nightLevel(vUv, globalLevel(vUv), spread);
  vec3 district;
  level = fineLights(vUv, level, spread, mu, district);
  // Keep the bright cores sharp and scatter a little of the regional light into the haze.
  float glow = textureLod(nightMap, vUv, log2(float(textureSize(nightMap, 0).x) / 1500.0)).r;
  // Keep the broad glow faint over water and put the rest near its sources.
  float haze = mix(glow, 0.52 * glow + 0.48 * district.y, district.x);
  haze *= 1.0 - 0.65 * district.x * water;
  // Low-resolution tiles spread the same energy over more faint pixels,
  // which the shoulder compresses less. Compensate before adding fine cores.
  float coarse = 1.0 - smoothstep(300.0, 600.0, nightLayout.x);
  float energy = 1.0 - 0.07 * coarse * (1.0 - district.x);
  vec3 lamps = cityLights(g, energy * (1.16 * level + 0.13 * haze));
  // Tiny bright sources have a near-white core inside their warmer halo.
  // Keep the full luminance detail without subpixel orange fringes in 4:2:0 video.
  float pinpoint = smoothstep(0.0, 0.025, level - glow);
  float luminance = dot(lamps, vec3(0.2126, 0.7152, 0.0722));
  vec3 distant = mix(lamps, vec3(luminance), 0.60 * pinpoint);
  // Separate cooler activity centres from warm residential light and haze.
  // The district's tint follows the ground and the existing local schedules.
  float dense = smoothstep(0.10, 0.62, district.y);
  float peak = smoothstep(0.02, 0.64, district.z);
  vec3 tint = mix(vec3(1.66, 0.87, 0.34), vec3(0.74, 1.04, 1.36),
                  smoothstep(0.1, 0.95, 0.52 * dense + 0.44 * peak + 0.27 * level));
  vec3 close = mix(lamps, luminance * tint, 0.70);
  // Roll saturated residential pinpoints toward white as they rise
  // above the local glow. Keep the district colour in the surrounding light.
  // In a wide view a lamp and its halo share a pixel. Ease the colour
  // of the core toward white before the film curve steepens that edge.
  float coreWhite = mix(0.18, 0.43, smoothstep(0.65, 1.5, footprint));
  close = mix(close, vec3(luminance), coreWhite * smoothstep(0.0, 0.025, level - 0.45 * district.y));
  color += mix(distant, close, district.x);

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const atmosphereVertex = /* glsl */ `
varying vec3 vPos;
varying vec3 vCamera;
void main() {
  vPos = position;
  // The camera in the Earth's own frame, where the planet is a unit sphere at the origin.
  vCamera = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/**
 * The view ray's path through the air, in Earth radii along it: from where it enters the air to its lowest point
 * (x to y), and from there to the ground or out to space (y to z). Splitting at the lowest point means every column
 * is taken looking up. A ray that meets the ground ends before its lowest point. False where the ray misses the air.
 */
const AIR_PATH_GLSL = /* glsl */ `
uniform vec3 sunDir;
${TERRAIN_AIR_GLSL}

bool airPath(vec3 ro, vec3 rd, out vec3 path, out float tGround) {
  vec2 shell = sphere(ro, rd, TOP);
  tGround = -1.0;
  if (shell.y <= 0.0) return false;
  float t0 = max(shell.x, 0.0);
  float t1 = shell.y;
  vec2 ground = sphere(ro, rd, 1.0);
  // Use the same streamed elevation as the ground in both air draws. Derive
  // footprint before branching and in 3D to avoid a date-line seam.
  vec3 hit = ro + rd * max(0.0, ground.x);
  float footprint = max(length(dFdx(hit)), length(dFdy(hit)));
  if (ground.y > ground.x && ground.x > 0.0) {
    tGround = ground.x;
    float facing = dot(hit, -rd);
    float mu = dot(hit, sunDir);
    if (mu > 0.0 && facing > 0.16) {
      vec2 uv = vec2(atan(-hit.z, hit.x), 2.0 * asin(clamp(hit.y, -1.0, 1.0))) / (2.0 * PI) + 0.5;
      float lod = log2(max(1.0, footprint * float(textureSize(heightMap, 0).x) / (2.0 * PI)));
      float amount, fineLod;
      terrainFilter(uv, footprint * 6371.0, detailScale * tGround / facing, mu, amount, fineLod);
      float km = terrainKm(uv, lod, fineLod, amount);
      float rise = opticalRise(km, mu, facing);
      if (rise > 0.0) tGround = max(t0, sphere(ro, rd, 1.0 + rise).x);
    }
    t1 = min(t1, tGround);
  }
  path = vec3(t0, clamp(-dot(ro, rd), t0, t1), t1);
  return true;
}
`;

/**
 * Single scattering by air (Rayleigh) and haze (Mie) with the offline renderer's constants (routereplay
 * atmosphere.py): heights spread 7.2× with extinction divided by 7.2, so vertical optical depth stays
 * physical; Henyey–Greenstein haze with g = 0.76; sunlight reddened by its path and blocked by the Earth with
 * a finite solar disc; and the same bounded secondary-scattering term. Lengths are in Earth radii.
 *
 * Each step's optical depth is exact: the Chapman function gives the column from a point to space, and a
 * segment is the difference of two columns taken looking up. So 8 steps per pixel suffice for the light
 * (AIR_STEPS, set by the hardware tier: half of them down to the ray's lowest point, half back up).
 */
const atmosphereFragment = /* glsl */ `
varying vec3 vPos;
varying vec3 vCamera;
${AIR_GLSL}
${AIR_PATH_GLSL}
${PLANE_SHADOW_GLSL}

void main() {
  vec3 ro = vCamera;
  vec3 rd = normalize(vPos - vCamera);
  vec3 s = normalize(sunDir);
  vec3 path;
  float tGround;
  if (!airPath(ro, rd, path, tGround)) discard;
  float t0 = path.x;
  float tLow = path.y;
  float t1 = path.z;

  float mu = dot(rd, s);
  float phaseR = airPhase(mu);
  float phaseM = hazePhase(mu);
  const float SECONDARY = 0.38 / (1.0 - 0.38);

  vec3 light = vec3(0.0);
  vec3 tau = vec3(0.0);
  const int HALF = AIR_STEPS / 2;
  const float SPAN = float(HALF);
  for (int i = 0; i < AIR_STEPS; i++) {
    bool descending = i < HALF;
    float a = descending ? mix(t0, tLow, float(i) / SPAN) : mix(tLow, t1, float(i - HALF) / SPAN);
    float b = descending ? mix(t0, tLow, float(i + 1) / SPAN) : mix(tLow, t1, float(i + 1 - HALF) / SPAN);
    if (b <= a) continue;
    vec3 pa = ro + rd * a;
    vec3 pb = ro + rd * b;
    vec2 col = descending ? columnUp(pb, -rd) - columnUp(pa, -rd) : columnUp(pa, rd) - columnUp(pb, rd);
    col = max(col, vec2(0.0));
    vec3 segment = extinction(col);
    vec3 p = ro + rd * (0.5 * (a + b));
    vec3 viewed = exp(-(tau + 0.5 * segment));
    // Sunlight reaching p: reddened along its path, and cut off by the Earth.
    float visible = discVisible(p, s);
    vec3 sunTau = visible > 0.0 ? extinction(columnToLight(p, s)) : vec3(8.0);
    vec3 sun = exp(-sunTau) * visible;
    vec3 single = sun * (BETA_R * col.x * phaseR + BETA_M * col.y * phaseM);
    // Light scattered more than once lingers briefly past the terminator, gone by ~10° of solar depression.
    float cosine = dot(p, s) / length(p);
    float hemisphere = smoothstep(0.0, 1.0, clamp((cosine + 0.18) / 0.30, 0.0, 1.0));
    vec3 secondary = (BETA_R * col.x + BETA_M * col.y) / (4.0 * PI) * SECONDARY * (1.0 - exp(-min(sunTau, vec3(8.0)))) * hemisphere;
    // Warm the directly lit air near the ground. Above the shadow, retain
    // the blue of the high atmosphere and let it dominate after sunset.
    float lowAir = exp(-max(length(p) - 1.0, 0.0) / H_R);
    single *= mix(vec3(1.0), grazingSun(cosine), lowAir);
    secondary *= twilightSky(cosine);
    // Long tangent paths pick up a narrow copper band below the blue upper air.
    // Tie it to illuminated haze so it follows the limb and vanishes in shadow.
    float horizon = 1.0 - smoothstep(0.0, 0.14, abs(cosine));
    single += sun * (BETA_M * col.y * phaseR * horizon) * vec3(18.0, 3.8, 0.55);
    light += viewed * (single + secondary);
    tau += segment;
  }
  light *= SOLAR_RADIANCE;
  // Faint night airglow. A ray tangent to the emitting shell sees the
  // longest luminous path. The near half alone is visible over land.
  vec3 tangent = ro + rd * tLow;
  float dark = 1.0 - smoothstep(-0.26, -0.04, dot(tangent, s));
  if (dark > 0.0) {
    vec2 outer = sphere(ro, rd, 1.018);
    vec2 inner = sphere(ro, rd, 1.012);
    float span = max(0.0, min(t1, outer.y) - max(t0, outer.x))
               - max(0.0, min(t1, inner.y) - max(t0, inner.x));
    light += vec3(0.009, 0.032, 0.035) * airglow * max(span, 0.0) * dark * exp(-tau * 0.5);
  }
  // The air over an aircraft's shadow is shaded with it (a stylized shadow volume), so the shadow shows through
  // the haze instead of being washed out by it.
  if (tGround > 0.0) light *= planeShadow(normalize(ro + rd * tGround));
  // In linear light this is added over what the transmittance draw let through (display.tsx). Drawn straight to the
  // frame, what lies behind (ground, clouds, stars) shows through one grey transmittance instead: the alpha.
  vec3 through = exp(-tau);
  float cover = 1.0 - dot(through, vec3(0.2126, 0.7152, 0.0722));
  gl_FragColor = vec4(light, cover);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifndef LINEAR_SCENE
    // Screen blending already attenuates the background by the encoded
    // sky colour. Apply the remaining extinction in display space.
    vec3 sky = gl_FragColor.rgb;
    float peak = max(sky.r, max(sky.g, sky.b));
    gl_FragColor.a = (1.0 - peak) * (1.0 - sqrt(max(0.0, 1.0 - cover)));
  #endif
}
`;

/**
 * The air's transmittance along each view ray, colour by colour, which multiplies what lies behind it before the
 * in-scattered light is added. The march sums its segments' optical depth; the segments telescope, so the total is
 * four Chapman columns, two on each side of the ray's lowest point, without the march's sunlight.
 *
 * Where the ray ends on the ground or a cloud, the air dims what lies behind by its diffuse transmittance
 * (surfaceExtinction in AIR_GLSL): light it scatters forward out of the ray is made up by the surface's light from
 * beside the ray. Rays that pass over the limb, to the stars and the Moon, lose all of it. The two meet over the
 * cloud deck's height, so clouds standing above the limb change smoothly.
 */
const transmittanceFragment = /* glsl */ `
varying vec3 vPos;
varying vec3 vCamera;
${AIR_GLSL}
${AIR_PATH_GLSL}

void main() {
  vec3 ro = vCamera;
  vec3 rd = normalize(vPos - vCamera);
  vec3 path;
  float tGround;
  if (!airPath(ro, rd, path, tGround)) discard;
  vec3 low = ro + rd * path.y;
  vec2 down = path.y > path.x ? max(columnUp(low, -rd) - columnUp(ro + rd * path.x, -rd), vec2(0.0)) : vec2(0.0);
  vec2 up = path.z > path.y ? max(columnUp(low, rd) - columnUp(ro + rd * path.z, rd), vec2(0.0)) : vec2(0.0);
  vec2 col = down + up;
  float surface = tGround > 0.0 ? 1.0 : 1.0 - smoothstep(1.0, ${CLOUD_RADIUS.toFixed(4)}, length(low));
  gl_FragColor = vec4(exp(-mix(extinction(col), surfaceExtinction(col), surface)), 1.0);
}
`;

/**
 * `lights`: the Sun, Moon, and clock in the Earth's own frame (see vec.ts), whatever the Earth's parent rotation.
 * `clouds`: the cloud layer's current frame, for cloud shadows on the ground.
 * `detail`: a journey's full-resolution city lights near its airports (nightDetail.ts), or none.
 * `shadows`: the aircraft that shade the ground (see planeShadow.ts).
 */
export function Earth({
  textures,
  lights,
  segments,
  clouds = null,
  detail = null,
  preview = false,
  surface = emptyDay,
  shadows = [],
}: {
  textures: EarthTextures;
  lights: SkyLights;
  segments: number;
  clouds?: CloudFrame | null;
  surface?: DayDetail;
  preview?: boolean;
  detail?: NightDetailTextures | null;
  shadows?: readonly ShadowCaster[];
}) {
  const linear = useLinearScene();
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        defines: sceneDefines(linear),
        uniforms: {
          detailScale: { value: 1 },
          dayTiles: { value: emptyDay.tiles },
          fineTiles: { value: emptyDay.fineTiles },
          dayIndex: { value: emptyDay.index },
          dayMap: { value: textures.day },
          nightMap: { value: textures.night },
          waterMap: { value: textures.water },
          oceanMap: { value: textures.ocean },
          heightMap: { value: textures.height },
          ...cloudUniforms(),
          ...lightUniforms(),
          ...nightDetailUniforms(),
          ...planeShadowUniforms(),
        },
        vertexShader: earthVertex,
        fragmentShader: earthFragment,
      }),
    [textures, linear],
  );
  setLightUniforms(material.uniforms, lights);
  setCloudUniforms(material.uniforms, clouds);
  material.uniforms.detailScale!.value = preview ? HOME_DETAIL_SCALE : 1;
  material.uniforms.dayTiles!.value = surface.tiles;
  material.uniforms.fineTiles!.value = surface.fineTiles;
  material.uniforms.dayIndex!.value = surface.index;
  setNightDetailUniforms(material.uniforms, detail, (textures.night.image as HTMLImageElement).width);
  setPlaneShadowUniforms(material.uniforms, shadows, lights.sun);
  return (
    <mesh material={material} renderOrder={0}>
      <sphereGeometry args={[1, segments, Math.round(segments / 2)]} />
    </mesh>
  );
}

/**
 * The air around the Earth, drawn over the ground, clouds, and sky behind it (and under planes, routes, and
 * labels): blue by day, white toward the limb, red where sunlight grazes through the terminator, with the
 * Earth's shadow cast on it, and the aircraft's (`shadows`, see planeShadow.ts). `sun` is in the Earth's own frame.
 *
 * In linear light (display.tsx) it takes two draws: its transmittance multiplies what lies behind, colour by colour,
 * then its in-scattered light is added. Drawn straight to the frame instead, it is one screen-blended draw with a grey
 * transmittance, since blending can't multiply by one colour and add another in one pass.
 */
export function Atmosphere({
  heightMap, surface = emptyDay, sun, segments, shadows = [], preview = false,
}: {
  heightMap: THREE.Texture;
  surface?: DayDetail;
  preview?: boolean;
  sun: Vec3;
  segments: number;
  shadows?: readonly ShadowCaster[];
}) {
  const linear = useLinearScene();
  const { airSteps } = useSceneSettings();
  const draws = useMemo(() => atmosphereDraws(linear, airSteps, heightMap), [linear, airSteps, heightMap]);
  const geometry = useMemo(() => new THREE.SphereGeometry(ATMOSPHERE_TOP, segments, Math.round(segments / 2)), [segments]);
  useEffect(() => () => draws.forEach((d) => d.material.dispose()), [draws]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  // Both air materials share these uniform objects.
  const light = draws[draws.length - 1]!.material;
  light.uniforms.detailScale!.value = preview ? HOME_DETAIL_SCALE : 1;
  light.uniforms.airglow!.value = preview ? 1.85 : 1;
  light.uniforms.dayTiles!.value = surface.tiles;
  light.uniforms.fineTiles!.value = surface.fineTiles;
  light.uniforms.dayIndex!.value = surface.index;
  (light.uniforms.sunDir!.value as THREE.Vector3).set(sun[0], sun[1], sun[2]);
  // Under a deck, the shadow's volume of air is hidden by the cloud over the aircraft (planeShadow.ts ShadowSurface).
  setPlaneShadowUniforms(light.uniforms, shadows, sun, 'air');
  return (
    <>
      {draws.map((d) => (
        <mesh key={d.order} geometry={geometry} material={d.material} renderOrder={d.order} />
      ))}
    </>
  );
}

/**
 * The atmosphere's draws, in order: in linear light its transmittance, then its light; otherwise its light alone.
 * `steps`: the march's steps, an even number.
 */
function atmosphereDraws(linear: boolean, steps: number, heightMap: THREE.Texture): { order: number; material: THREE.ShaderMaterial }[] {
  const base = {
    vertexShader: atmosphereVertex,
    side: THREE.BackSide,
    // Drawn over the ground and clouds wherever the air is, so it ignores their depth.
    depthTest: false,
    depthWrite: false,
    blending: THREE.CustomBlending,
  } as const;
  const air = {
    sunDir: { value: new THREE.Vector3() },
    heightMap: { value: heightMap },
    detailScale: { value: 1 },
    airglow: { value: 1 },
    dayTiles: { value: emptyDay.tiles },
    fineTiles: { value: emptyDay.fineTiles },
    dayIndex: { value: emptyDay.index },
  };
  const light = new THREE.ShaderMaterial({
    ...base,
    defines: { ...sceneDefines(linear), AIR_STEPS: String(2 * Math.max(1, Math.round(steps / 2))) },
    uniforms: { ...air, ...planeShadowUniforms() },
    fragmentShader: atmosphereFragment,
    // In linear light the in-scattered light is added; on the canvas only the remaining headroom is lit.
    blendSrc: linear ? THREE.OneFactor : THREE.OneMinusDstColorFactor,
    blendDst: linear ? THREE.OneFactor : THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  if (!linear) return [{ order: 0.75, material: light }];
  const transmittance = new THREE.ShaderMaterial({
    ...base,
    uniforms: air,
    fragmentShader: transmittanceFragment,
    // What lies behind, times the transmittance; the alpha is left alone.
    blendSrc: THREE.ZeroFactor,
    blendDst: THREE.SrcColorFactor,
    blendSrcAlpha: THREE.ZeroFactor,
    blendDstAlpha: THREE.OneFactor,
  });
  return [
    { order: 0.74, material: transmittance },
    { order: 0.75, material: light },
  ];
}
