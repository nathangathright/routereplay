import { GreatCircle } from '../../shared/geo/greatCircle';
import { sunDirection } from '../../shared/geo/solar';
import { type Vec3, dot, latLonToVec, smoothstep } from '../../shared/geo/vec';
import { DAY_TILE_CELLS } from '../../shared/scene/dayTiles';
import { cellHasTile } from '../../shared/timeline/nightDetail';

const DEG = Math.PI / 180;
const HOUR = 3600000;

export function groundAt(lat: number, lon: number) {
  return latLonToVec(lat / DEG, lon / DEG);
}

// Keep the region in view but favour a nearby coast over open ocean. The
// monthly imagery index already tells us which ten-degree cells contain land.
export function openingView(latitude: number, lon: number) {
  const lat = Math.max(-56 * DEG, Math.min(56 * DEG, latitude));
  const here = groundAt(lat, lon);
  let best = { lat, lon };
  let score = Math.cos(26 * DEG);
  for (const cell of DAY_TILE_CELLS) {
    const y = (Math.floor(cell / 36) * 10 - 85) * DEG;
    const x = (cell % 36 * 10 - 175) * DEG;
    const near = dot(here, groundAt(y, x));
    if (near > Math.cos(8 * DEG)) return { lat, lon };
    if (near > score && Math.abs(y) <= 56 * DEG) {
      best = { lat: y, lon: x };
      score = near;
    }
  }
  return best;
}

// Find the next rising terminator using the same ephemeris as the renderer.
// At high latitudes a winter sunrise can be very shallow.
export function openingTime(now: number, ground: Vec3) {
  let best = now;
  let error = Infinity;
  for (let i = 0; i < 288; i++) {
    const time = now + i * HOUR / 12;
    const elevation = dot(ground, sunDirection(time));
    if (dot(ground, sunDirection(time + HOUR / 60)) <= elevation) continue;
    const distance = Math.abs(elevation - 0.035);
    if (distance < error) {
      best = time;
      error = distance;
    }
  }
  return best;
}

// Simulated seconds per second. All celestial bodies, weather and flights
// share this clock, including while lingering in the golden hour.
export function previewRate(elevation: number) {
  return 245 + 385 * smoothstep(0.06, 0.45, Math.abs(elevation));
}

export function coast(speed: number, dt: number) {
  const decay = Math.exp(-5 * dt);
  return { delta: speed * (1 - decay) / 5, speed: speed * decay };
}

export function nearbyTiles(lat: number, lon: number, standard: boolean) {
  const center = groundAt(lat, lon);
  function closest(degrees: number, cap: number, available: (cell: number) => boolean) {
    const columns = 360 / degrees;
    const tiles = [];
    for (let y = 0; y < columns / 2; y++) {
      const latitude = (y + 0.5) * degrees - 90;
      if (Math.abs(latitude * DEG - lat) > 24 * DEG) continue;
      for (let x = 0; x < columns; x++) {
        const cell = y * columns + x;
        if (!available(cell)) continue;
        const score = 1 - dot(center, latLonToVec(latitude, (x + 0.5) * degrees - 180));
        if (score < 1 - Math.cos(24 * DEG)) tiles.push({ cell, score, frame: 0, lit: true });
      }
    }
    return tiles.sort((a, b) => a.score - b.score).slice(0, cap);
  }
  return {
    day: closest(10, standard ? 8 : 3, cell => DAY_TILE_CELLS.has(cell)),
    night: closest(5, standard ? 14 : 5, cellHasTile),
  };
}

// Illustrative corridors, not a live timetable. Coordinates from the bundled airport table.
const hubs = {
  ADD: [8.978, 38.799],
  AKL: [-37.012, 174.786],
  ANC: [61.179, -149.993],
  ATH: [37.936, 23.945],
  ATL: [33.637, -84.428],
  BKK: [13.681, 100.747],
  BOG: [4.702, -74.147],
  BOM: [19.089, 72.868],
  BOS: [42.362, -71.008],
  CAI: [30.112, 31.397],
  CDG: [49.009, 2.554],
  CPT: [-33.974, 18.604],
  DEL: [28.556, 77.095],
  DEN: [39.860, -104.674],
  DOH: [25.273, 51.608],
  DXB: [25.250, 55.371],
  EZE: [-34.822, -58.536],
  FCO: [41.805, 12.252],
  FRA: [50.027, 8.558],
  GIG: [-22.810, -43.251],
  GRU: [-23.431, -46.470],
  HEL: [60.318, 24.963],
  HKG: [22.312, 113.915],
  HND: [35.550, 139.787],
  HNL: [21.318, -157.926],
  ICN: [37.469, 126.451],
  IST: [41.275, 28.732],
  JFK: [40.639, -73.779],
  JNB: [-26.140, 28.247],
  KEF: [63.985, -22.606],
  LAX: [33.943, -118.408],
  LHR: [51.471, -0.460],
  LIM: [-12.022, -77.114],
  LIS: [38.781, -9.136],
  LOS: [6.577, 3.321],
  MAD: [40.493, -3.572],
  MEL: [-37.671, 144.838],
  MEX: [19.436, -99.070],
  MIA: [25.796, -80.290],
  NAN: [-17.762, 177.438],
  NBO: [-1.319, 36.928],
  NRT: [35.769, 140.389],
  ORD: [41.979, -87.905],
  OSL: [60.194, 11.100],
  PEK: [40.077, 116.597],
  PER: [-31.940, 115.967],
  PPT: [-17.553, -149.607],
  SCL: [-33.393, -70.786],
  SEA: [47.448, -122.310],
  SFO: [37.620, -122.375],
  SIN: [1.350, 103.994],
  SYD: [-33.946, 151.177],
  TPE: [25.078, 121.233],
  YUL: [45.468, -73.742],
  YVR: [49.194, -123.184],
  YYZ: [43.676, -79.629],
} as const;
const links: [keyof typeof hubs, keyof typeof hubs][] = [
  ['SFO', 'JFK'],
  ['LAX', 'BOS'],
  ['SEA', 'MIA'],
  ['YVR', 'YYZ'],
  ['DEN', 'ATL'],
  ['ORD', 'SFO'],
  ['JFK', 'LHR'],
  ['BOS', 'CDG'],
  ['LAX', 'HNL'],
  ['HNL', 'NRT'],
  ['SEA', 'ICN'],
  ['SFO', 'TPE'],
  ['LAX', 'SYD'],
  ['YVR', 'HKG'],
  ['MEX', 'MAD'],
  ['MIA', 'BOG'],
  ['JFK', 'GRU'],
  ['LAX', 'LIM'],
  ['GRU', 'SCL'],
  ['GIG', 'EZE'],
  ['LIM', 'MAD'],
  ['EZE', 'MIA'],
  ['GRU', 'LIS'],
  ['JNB', 'GRU'],
  ['LHR', 'JNB'],
  ['CDG', 'CPT'],
  ['MAD', 'LOS'],
  ['ADD', 'LHR'],
  ['NBO', 'DXB'],
  ['JNB', 'PER'],
  ['LHR', 'DXB'],
  ['FRA', 'DEL'],
  ['HEL', 'HND'],
  ['IST', 'SIN'],
  ['FCO', 'JFK'],
  ['MAD', 'ATH'],
  ['OSL', 'LHR'],
  ['DXB', 'MEL'],
  ['DOH', 'BKK'],
  ['BOM', 'LHR'],
  ['DEL', 'HKG'],
  ['SIN', 'NRT'],
  ['HKG', 'SYD'],
  ['BKK', 'ICN'],
  ['PEK', 'FRA'],
  ['NRT', 'YVR'],
  ['SYD', 'PER'],
  ['MEL', 'AKL'],
  ['AKL', 'SCL'],
  ['AKL', 'SIN'],
  ['NAN', 'LAX'],
  ['PPT', 'AKL'],
  ['JNB', 'SIN'],
  ['CDG', 'YUL'],
  ['ANC', 'SEA'],
  ['YYZ', 'YVR'],
  ['LHR', 'KEF'],
  ['KEF', 'JFK'],
  ['DXB', 'CAI'],
  ['NBO', 'JNB'],
];

export const corridors = links.map(([a, b]) => {
  const circle = new GreatCircle(latLonToVec(hubs[a][0], hubs[a][1]), latLonToVec(hubs[b][0], hubs[b][1]));
  return { circle, samples: Array.from({ length: 17 }, (_, i) => circle.at((i + 2) / 20)) };
});

// Rotate the sphere so the grabbed point moves from one view-space hit to
// the next. Near a pole or the limb the inverse is ill-conditioned.
export function surfaceTurn(from: Vec3, to: Vec3, tilt: number) {
  const y = from[1] * Math.cos(tilt) + from[2] * Math.sin(tilt);
  const z = from[2] * Math.cos(tilt) - from[1] * Math.sin(tilt);
  const depth = 1 - y * y - to[0] * to[0];
  if (depth < 0.02 || z < 0.14) return null;
  const next = Math.sqrt(depth);
  return {
    lon: Math.atan2(from[0], z) - Math.atan2(to[0], next),
    lat: Math.atan2(y, next) - Math.atan2(to[1], to[2]) - tilt,
  };
}
