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
