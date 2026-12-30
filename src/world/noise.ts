/**
 * Deterministic mathematical noise & procedural world shaping primitives.
 * Zero external dependencies, 100% deterministic across runs and platforms.
 */

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function smootherstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function saturate(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Mulberry32 deterministic PRNG */
export function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fast integer lattice hash -> [0, 1) */
export function hash2i(ix: number, iz: number, seed = 1337): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) >>> 0;
  h = Math.imul(h, 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Fast 2D gradient dot product for smooth gradient noise */
function grad2Dot(ix: number, iz: number, dx: number, dz: number, seed: number): number {
  const angle = hash2i(ix, iz, seed) * Math.PI * 2;
  return Math.cos(angle) * dx + Math.sin(angle) * dz;
}

/** Smooth 2D Gradient Noise in roughly [-1, 1] */
export function gradientNoise2D(x: number, z: number, seed = 42): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;

  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uz = fz * fz * fz * (fz * (fz * 6 - 15) + 10);

  const n00 = grad2Dot(ix, iz, fx, fz, seed);
  const n10 = grad2Dot(ix + 1, iz, fx - 1, fz, seed);
  const n01 = grad2Dot(ix, iz + 1, fx, fz - 1, seed);
  const n11 = grad2Dot(ix + 1, iz + 1, fx - 1, fz - 1, seed);

  const nx0 = n00 + (n10 - n00) * ux;
  const nx1 = n01 + (n11 - n01) * ux;
  return (nx0 + (nx1 - nx0) * uz) * 1.41421356;
}

/** Smooth 2D Value Noise in [0, 1] */
export function valueNoise2D(x: number, z: number, seed = 101): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const v00 = hash2i(ix, iz, seed);
  const v10 = hash2i(ix + 1, iz, seed);
  const v01 = hash2i(ix, iz + 1, seed);
  const v11 = hash2i(ix + 1, iz + 1, seed);

  return lerp(lerp(v00, v10, ux), lerp(v01, v11, ux), uz);
}

/** Fractal Brownian Motion (FBM) in roughly [-1, 1] */
export function fbm2D(
  x: number,
  z: number,
  octaves = 5,
  lacunarity = 2.02,
  gain = 0.5,
  seed = 42
): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * gradientNoise2D(x * freq, z * freq, seed + i * 131);
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Ridged multifractal noise in [0, 1] — ideal for alpine granite ridges & crags */
export function ridgedFbm2D(
  x: number,
  z: number,
  octaves = 5,
  lacunarity = 2.08,
  gain = 0.52,
  seed = 777
): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let weight = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(gradientNoise2D(x * freq, z * freq, seed + i * 197));
    n = n * n * weight;
    weight = clamp(n * 1.65, 0.15, 1.0);
    sum += n * amp;
    norm += amp;
    freq *= lacunarity;
    amp *= gain;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Domain-warped FBM for organic natural topography & shorelines */
export function warpedFbm2D(
  x: number,
  z: number,
  octaves = 4,
  warpStrength = 0.45,
  seed = 2025
): number {
  const wx = fbm2D(x + 11.7, z - 4.3, 3, 2.0, 0.5, seed + 19);
  const wz = fbm2D(x - 7.9, z + 13.1, 3, 2.0, 0.5, seed + 73);
  return fbm2D(x + wx * warpStrength, z + wz * warpStrength, octaves, 2.03, 0.5, seed);
}

/** Segment distance helper: returns distance to segment AB and parameter t in [0, 1] */
export function pointToSegment2D(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): { dist: number; t: number } {
  const abx = bx - ax;
  const abz = bz - az;
  const lenSq = abx * abx + abz * abz;
  if (lenSq < 1e-8) {
    return { dist: Math.hypot(px - ax, pz - az), t: 0 };
  }
  const t = clamp(((px - ax) * abx + (pz - az) * abz) / lenSq, 0, 1);
  const cx = ax + abx * t;
  const cz = az + abz * t;
  return { dist: Math.hypot(px - cx, pz - cz), t };
}

/** Catmull-Rom spline evaluation for 2D or 3D control points */
export function catmullRom1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export interface CalibratedSolarState {
  elevation: number; // radians above horizon
  azimuth: number;   // radians (0 = North -Z, PI/2 = East +X, PI = South +Z, 3PI/2 = West -X)
  dirX: number;
  dirY: number;
  dirZ: number;
  isDaylight: boolean;
}

interface SolarKeyframe {
  hour: number;
  compassDeg: number; // 0 = North (-Z), 90 = East (+X), 180 = South (+Z), 270 = West (-X)
  elevRad: number;
}

/**
 * Calibrated Alpine summer solar arc:
 * - Morning (06:45-07:45): Rises in the East-Northeast (+0.88X, +0.36Y, -0.22Z) so warm golden side-frontal
 *   cross-light illuminates the jagged Dolomite peaks, sunlit meadow, and grazing deer with crisp grounded shadows
 *   (NEVER shining from behind the camera lens or causing nuclear whiteout!).
 * - Noon (12:30): High crisp Alpine sun in South.
 * - Late Afternoon (16:57, Frostspire Summit): West-Northwest raking sculpted alpine relief.
 * - Golden Hour (17:15-18:15): Low (7-10 deg, ~0.15 rad) in West-Northwest (-X, -Z), visible ahead-left
 *   across Mirrorwater Tarn, casting Alpenglow on Dolomites peaks & liquid gold across the lake!
 * - Night (19:45-05:15): Below horizon for deep starry alpine sky.
 */
const SOLAR_KEYFRAMES: ReadonlyArray<SolarKeyframe> = [
  { hour: 0.0, compassDeg: 25.0, elevRad: -0.34 },
  { hour: 4.8, compassDeg: 58.0, elevRad: -0.20 },
  { hour: 5.6, compassDeg: 66.5, elevRad: 0.04 },
  { hour: 6.3, compassDeg: 72.0, elevRad: 0.23 },
  { hour: 6.75, compassDeg: 75.5, elevRad: 0.335 },
  { hour: 7.45, compassDeg: 76.5, elevRad: 0.37 },
  { hour: 9.5, compassDeg: 128.0, elevRad: 0.66 },
  { hour: 12.5, compassDeg: 192.0, elevRad: 1.00 },
  { hour: 15.0, compassDeg: 268.0, elevRad: 0.58 },
  { hour: 16.2, compassDeg: 298.0, elevRad: 0.30 },
  { hour: 16.95, compassDeg: 322.0, elevRad: 0.21 },
  { hour: 17.45, compassDeg: 344.0, elevRad: 0.155 },
  { hour: 18.15, compassDeg: 352.0, elevRad: 0.112 },
  { hour: 18.9, compassDeg: 357.0, elevRad: -0.06 },
  { hour: 19.6, compassDeg: 358.0, elevRad: -0.18 },
  { hour: 22.0, compassDeg: 15.0, elevRad: -0.32 },
  { hour: 24.0, compassDeg: 25.0, elevRad: -0.34 },
];

export function computeCalibratedSolarState(hours: number): CalibratedSolarState {
  const h = ((hours % 24) + 24) % 24;

  let k0 = SOLAR_KEYFRAMES[0];
  let k1 = SOLAR_KEYFRAMES[SOLAR_KEYFRAMES.length - 1];
  for (let i = 0; i < SOLAR_KEYFRAMES.length - 1; i++) {
    if (h >= SOLAR_KEYFRAMES[i].hour && h <= SOLAR_KEYFRAMES[i + 1].hour) {
      k0 = SOLAR_KEYFRAMES[i];
      k1 = SOLAR_KEYFRAMES[i + 1];
      break;
    }
  }

  const span = Math.max(k1.hour - k0.hour, 1e-5);
  const t = smootherstep(0, 1, clamp((h - k0.hour) / span, 0, 1));
  const compassDeg = lerp(k0.compassDeg, k1.compassDeg, t);
  const elevation = lerp(k0.elevRad, k1.elevRad, t);

  const compassRad = (compassDeg * Math.PI) / 180;
  // Map compass azimuth (0 = North -Z, 90 = East +X) to Three.js sunAzimuth (sin=East, -cos=North)
  const azimuth = compassRad;
  const cosE = Math.cos(elevation);
  const dirX = cosE * Math.sin(azimuth);
  const dirY = Math.sin(elevation);
  const dirZ = -cosE * Math.cos(azimuth);
  const invLen = 1 / Math.max(Math.hypot(dirX, dirY, dirZ), 1e-6);

  return {
    elevation,
    azimuth,
    dirX: dirX * invLen,
    dirY: dirY * invLen,
    dirZ: dirZ * invLen,
    isDaylight: elevation > -0.05,
  };
}

/**
 * Calibrated luminous Alpine full/gibbous Moon direction positioned cleanly in unobstructed
 * starry night sky well clear of the top compass HUD bar in `08_night_campfire_lake.jpg`,
 * overlooking Mirrorwater Tarn so the glowing silver lunar disc and its organic liquid reflection align 100%!
 * Shared by SkyWeatherSystem (sky dome + moonlight) and WaterSystem (silver lunar lake reflection)
 * so the visible moon in the sky and its shimmering reflection on Mirrorwater Tarn align 100%!
 */
export function computeCalibratedMoonDirection(hours: number): { x: number; y: number; z: number } {
  const h = ((hours % 24) + 24) % 24;
  // Gentle natural overnight drift centered around 22:00 keeping the moon cleanly clear of the compass HUD bar
  const rel = h >= 16 ? h - 22.0 : h + 2.0;
  const driftX = Math.sin(rel * 0.22) * 0.024;
  const driftY = Math.sin(rel * 0.16) * 0.010;

  const mx = 0.805 + driftX;
  const my = 0.270 + driftY;
  const mz = -0.525;
  const invLen = 1 / Math.max(Math.hypot(mx, my, mz), 1e-6);
  return { x: mx * invLen, y: my * invLen, z: mz * invLen };
}
