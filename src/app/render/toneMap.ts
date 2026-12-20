/**
 * The frame's one display transform (display.tsx), and its inverse for display-referred things drawn among the
 * scene's light. Values are linear; the sRGB encoding follows separately.
 */

// Rational film curve. The toe controls the slope near black. The
// faster midtone rise eases into an asymptotic shoulder, with no hard clip.
// Divide through by (x + WIDTH) before multiplying to keep HDR values safe.
const TOE = 0.070;
const WIDTH = 0.15;
const GAIN = 1.54;
// Above unit density, reduce the slope continuously. This leaves room for
// colour differences between very bright channels before they reach white.
// The inverse shoulder is simply t + SHOULDER*t² above the knee.
const SHOULDER = 0.2;
// Continue along the tangent beyond the last textured highlights. Even
// tiny specular glints can reach white without a discontinuity in slope.
const END = 10;
const LIMIT = END + SHOULDER * END * END;
const SLOPE = 1 + 2 * SHOULDER * END;
export function filmic(light: number, exposure: number): number {
  const x = Math.max(0, light * exposure);
  const y = x * ((GAIN * x + TOE) / (x + WIDTH));
  const excess = Math.max(0, y - 1);
  const t = Math.min(excess, LIMIT);
  const density = Math.min(y, 1) + 2 * t / (1 + Math.sqrt(1 + 4 * SHOULDER * t)) + (excess - t) / SLOPE;
  return density / (1 + density);
}

/**
 * Several samples of one pixel (jittered exports, display.tsx): each tone mapped, then averaged, before the sRGB
 * encoding. Tone mapping first keeps a bright edge (glint, a city light) as bright as the share of the pixel it
 * covers; averaging the light first would let one bright sample whiten the whole pixel. One sample is filmic().
 */
export function averageDisplay(lights: readonly number[], exposure: number): number {
  let sum = 0;
  for (const light of lights) sum += filmic(light, exposure);
  return sum / Math.max(1, lights.length);
}

/** The brightest display value the inverse reaches: 1 would need unbounded light. It still encodes to 255. */
export const DISPLAY_LIMIT = 0.996;

/** The scene light that filmic() turns back into `display` at `exposure`. */
export function sceneFromDisplay(display: number, exposure: number): number {
  const c = Math.min(Math.max(display, 0), DISPLAY_LIMIT);
  // Positive root of GAIN*x² + (TOE-y)*x - WIDTH*y = 0.
  const density = c / (1 - c);
  const excess = Math.max(0, density - 1);
  const t = Math.min(excess, END);
  const y = density + SHOULDER * t * (2 * excess - t);
  const b = y - TOE;
  return (b + Math.sqrt(b * b + 4 * GAIN * WIDTH * y)) / (2 * GAIN * exposure);
}

/**
 * sceneFromDisplay() for shaders. `displayExposure` is the frame's exposure while drawing into linear light, and 0
 * when drawing straight to the frame, where display values are written as they are.
 */
export const SCENE_FROM_DISPLAY_GLSL = /* glsl */ `
uniform float displayExposure;
vec3 sceneFromDisplay(vec3 c) {
  if (displayExposure <= 0.0) return c;
  c = clamp(c, 0.0, ${DISPLAY_LIMIT.toFixed(3)});
  vec3 density = c / (1.0 - c);
  vec3 excess = max(density - 1.0, 0.0);
  vec3 t = min(excess, ${END.toFixed(1)});
  vec3 y = density + ${SHOULDER} * t * (2.0 * excess - t);
  vec3 b = y - ${TOE};
  return (b + sqrt(b * b + ${4 * GAIN * WIDTH} * y)) / (${2 * GAIN} * displayExposure);
}
`;

// Shared by preview and every jittered export sample. A small, bounded optical
// halo surrounds the brightest highlights, before labels and routes draw.
export const FINISH_GLSL = /* glsl */ `
uniform sampler2D light;
uniform float exposure;

float scatterFraction(float peak) {
  return 0.065 * (1.0 - smoothstep(0.2, 0.8, peak));
}

vec3 filmic(vec3 x) {
  vec3 y = x * ((${GAIN} * x + ${TOE}) / (x + ${WIDTH}));
  // Most of the nine samples are below the knee. Skip the shoulder
  // entirely there, especially on dark ocean and in space.
  if (max(y.r, max(y.g, y.b)) <= 1.0) return y / (1.0 + y);
  vec3 excess = max(y - 1.0, 0.0);
  vec3 t = min(excess, ${LIMIT.toFixed(1)});
  vec3 density = min(y, 1.0) + 2.0 * t / (1.0 + sqrt(1.0 + ${4 * SHOULDER} * t));
  density += (excess - t) / ${SLOPE.toFixed(1)};
  return density / (1.0 + density);
}

// Filter only fine colour detail in an approximately perceptual space.
// MP4 chroma shares a sample across a 2x2 block. Preserve the luminance
// edge of every light while easing colour transitions across that footprint.
vec3 scatteredLight(ivec2 p, inout vec3 neighbours) {
  ivec2 edge = textureSize(light, 0) - 1;
  vec3 c = texelFetch(light, clamp(p, ivec2(0), edge), 0).rgb * exposure;
  float peak = max(c.r, max(c.g, c.b));
  neighbours += sqrt(filmic(max(c, vec3(0.0))));
  // A fraction of each faint source falls in adjacent pixels. This keeps
  // pinpoint lights from flickering or losing their colour in motion.
  float scatter = scatterFraction(peak);
  float bloom = 0.009 * smoothstep(1.8, 6.0, peak) / (1.0 + peak);
  return c * (scatter + bloom);
}

vec3 colourAt(ivec2 p) {
  ivec2 edge = textureSize(light, 0) - 1;
  vec3 x = texelFetch(light, clamp(p, ivec2(0), edge), 0).rgb * exposure;
  return sqrt(filmic(max(x, vec3(0.0))));
}

vec3 finishLight(ivec2 p) {
  vec3 c = texelFetch(light, p, 0).rgb * exposure;
  vec3 neighbours = vec3(0.0);
  vec3 halo = scatteredLight(p + ivec2(1, 0), neighbours);
  halo += scatteredLight(p - ivec2(1, 0), neighbours);
  halo += scatteredLight(p + ivec2(0, 1), neighbours);
  halo += scatteredLight(p - ivec2(0, 1), neighbours);
  float peak = max(c.r, max(c.g, c.b));
  float retained = 1.0 - 4.0 * scatterFraction(peak);
  vec3 x = max(c * retained + halo, vec3(0.0));
  vec3 centre = sqrt(filmic(x));
  // A separable [0.3, 0.4, 0.3] kernel avoids a checkerboard response
  // along diagonals. The four axial samples also supply the optical halo.
  vec3 corners = colourAt(p + ivec2(1, 1)) + colourAt(p + ivec2(1, -1))
               + colourAt(p + ivec2(-1, 1)) + colourAt(p - ivec2(1, 1));
  vec3 delta = 0.12 * neighbours + 0.09 * corners - 0.84 * centre;
  // On small frames the whole highlight can fall in a single pixel.
  // Ease only those steep edges into the shoulder to reduce video shimmer.
  const vec3 luma = vec3(0.299, 0.587, 0.114);
  float edge = dot(delta, luma);
  float compact = 1.0 - smoothstep(720.0, 1080.0, float(min(textureSize(light, 0).x, textureSize(light, 0).y)));
  float roll = compact * smoothstep(0.012, 0.13, abs(edge));
  vec3 rgb = centre + delta - edge;
  rgb = mix(rgb, vec3(dot(rgb, luma)), 0.28 * roll);
  rgb = clamp(rgb + 0.16 * roll * edge, 0.0, 1.0);
  return rgb * rgb;
}
`;
