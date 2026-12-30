import * as THREE from 'three';
import type { PbrTextureSet } from './TextureLibrary';

export type ProceduralSurfaceKind = 'forest' | 'grass' | 'gravel' | 'rock' | 'snow' | 'bark' | 'wood';
export type SoftParticleKind = 'smoke' | 'spark' | 'mist' | 'rain';

// ============================================================================
// Deterministic PRNG & Seamless Periodic Noise Utilities
// ============================================================================

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2D(ix: number, iy: number, periodX: number, periodY: number, seed: number): number {
  const x = ((ix % periodX) + periodX) % periodX;
  const y = ((iy % periodY) + periodY) % periodY;
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  h = (h ^ (h >>> 13)) | 0;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Seamless tileable 2D value noise in [0, 1] over [0, 1)^2 */
function periodicValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = fade(x - x0);
  const fy = fade(y - y0);

  const n00 = hash2D(x0, y0, period, period, seed);
  const n10 = hash2D(x0 + 1, y0, period, period, seed);
  const n01 = hash2D(x0, y0 + 1, period, period, seed);
  const n11 = hash2D(x0 + 1, y0 + 1, period, period, seed);

  const nx0 = n00 + (n10 - n00) * fx;
  const nx1 = n01 + (n11 - n01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

/** Seamless tileable 2D value noise with independent X/Y periods */
function periodicValueNoiseXY(u: number, v: number, px: number, py: number, seed: number): number {
  const x = u * px;
  const y = v * py;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = fade(x - x0);
  const fy = fade(y - y0);

  const n00 = hash2D(x0, y0, px, py, seed);
  const n10 = hash2D(x0 + 1, y0, px, py, seed);
  const n01 = hash2D(x0, y0 + 1, px, py, seed);
  const n11 = hash2D(x0 + 1, y0 + 1, px, py, seed);

  const nx0 = n00 + (n10 - n00) * fx;
  const nx1 = n01 + (n11 - n01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

/** Seamless tileable FBM noise in [0, 1] */
function periodicFbm(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += amp * periodicValueNoise(u, v, p, seed + i * 31);
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

/** Seamless tileable ridged multifractal in [0, 1] */
function periodicRidged(u: number, v: number, basePeriod: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    const n = 1.0 - Math.abs(periodicValueNoise(u, v, p, seed + i * 47) * 2.0 - 1.0);
    sum += amp * n * n;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / norm;
}

interface WorleySample {
  f1: number;
  f2: number;
  cellId: number;
  cellX: number;
  cellY: number;
}

/** Seamless tileable Worley cellular noise */
function periodicWorley(u: number, v: number, cells: number, seed: number): WorleySample {
  const x = u * cells;
  const y = v * cells;
  const cx = Math.floor(x);
  const cy = Math.floor(y);

  let f1 = 1e9;
  let f2 = 1e9;
  let bestId = 0;
  let bestX = 0;
  let bestY = 0;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = cx + dx;
      const ny = cy + dy;
      const rx = hash2D(nx, ny, cells, cells, seed);
      const ry = hash2D(nx, ny, cells, cells, seed + 97);
      const px = nx + rx;
      const py = ny + ry;
      const ddx = px - x;
      const ddy = py - y;
      const dist = Math.hypot(ddx, ddy);
      if (dist < f1) {
        f2 = f1;
        f1 = dist;
        bestId = hash2D(nx, ny, cells, cells, seed + 193);
        bestX = rx;
        bestY = ry;
      } else if (dist < f2) {
        f2 = dist;
      }
    }
  }
  return { f1, f2, cellId: bestId, cellX: bestX, cellY: bestY };
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : v | 0;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// ============================================================================
// Texture & Canvas Helpers
// ============================================================================

function configureTexture(
  tex: THREE.Texture,
  renderer: THREE.WebGLRenderer,
  options: { srgb?: boolean; repeat?: boolean; anisotropy?: number; clamp?: boolean } = {}
): THREE.Texture {
  const { srgb = false, repeat = true, clamp = false } = options;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  if (clamp) {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  } else if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  const maxAniso = renderer?.capabilities?.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 4;
  tex.anisotropy = Math.min(options.anisotropy ?? 8, Math.max(1, maxAniso));
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function createCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('2D canvas context unavailable for procedural texture synthesis');
  }
  return [canvas, ctx];
}

function heightArrayToNormalTexture(
  heights: Float32Array,
  size: number,
  strength: number,
  renderer: THREE.WebGLRenderer,
  periodic = true,
  alphaSource?: Uint8ClampedArray
): THREE.Texture {
  const data = new Uint8Array(size * size * 4);
  const at = (x: number, y: number): number => {
    if (periodic) {
      const wx = ((x % size) + size) % size;
      const wy = ((y % size) + size) % size;
      return heights[wy * size + wx];
    }
    const cx = x < 0 ? 0 : x >= size ? size - 1 : x;
    const cy = y < 0 ? 0 : y >= size ? size - 1 : y;
    return heights[cy * size + cx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Sobel filter for crisp relief without harsh stair-stepping
      const tl = at(x - 1, y - 1);
      const t = at(x, y - 1);
      const tr = at(x + 1, y - 1);
      const l = at(x - 1, y);
      const r = at(x + 1, y);
      const bl = at(x - 1, y + 1);
      const b = at(x, y + 1);
      const br = at(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;

      let nx = -dx;
      let ny = dy; // OpenGL +Y up normal convention (canvas y goes downward)
      let nz = 1.0;
      const invLen = 1.0 / Math.hypot(nx, ny, nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      data[idx] = clampByte((nx * 0.5 + 0.5) * 255);
      data[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255);
      data[idx + 3] = alphaSource ? alphaSource[idx + 3] : 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  return configureTexture(tex, renderer, { srgb: false, repeat: periodic });
}

function rgbaDataToTexture(
  data: Uint8Array | Uint8ClampedArray,
  size: number,
  renderer: THREE.WebGLRenderer,
  srgb: boolean,
  repeat = true
): THREE.Texture {
  const copy = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  const tex = new THREE.DataTexture(copy, size, size, THREE.RGBAFormat);
  return configureTexture(tex, renderer, { srgb, repeat });
}

// ============================================================================
// 1. Photorealistic Procedural Fallback PBR Sets (512x512 seamless)
// ============================================================================

export function createProceduralPbrSet(
  kind: ProceduralSurfaceKind,
  renderer: THREE.WebGLRenderer
): PbrTextureSet {
  const size = 512;
  const count = size * size;
  const heights = new Float32Array(count);
  const albedo = new Uint8Array(count * 4);
  const rough = new Uint8Array(count * 4);
  const ao = new Uint8Array(count * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const p4 = idx * 4;

      let r = 0.5;
      let g = 0.5;
      let b = 0.5;
      let h = 0.5;
      let ro = 0.85;
      let occl = 1.0;

      if (kind === 'forest') {
        const macro = periodicFbm(u, v, 4, 4, 101);
        const fine = periodicFbm(u, v, 32, 3, 211);
        const mossPatch = smoothstep(0.48, 0.74, periodicFbm(u, v, 8, 4, 307));
        const soil = periodicFbm(u, v, 16, 4, 401);
        // Pine needle directional streaks
        const needle1 = periodicValueNoiseXY(u, v, 48, 12, 509);
        const needle2 = periodicValueNoiseXY(v, u, 44, 14, 613);
        const needleMask = smoothstep(0.58, 0.84, (needle1 + needle2) * 0.5);

        const baseR = lerp(0.21, 0.15, mossPatch);
        const baseG = lerp(0.16, 0.23, mossPatch);
        const baseB = lerp(0.11, 0.11, mossPatch);

        const shade = 0.76 + soil * 0.34 + fine * 0.14;
        r = lerp(baseR * shade, 0.31 + fine * 0.1, needleMask * 0.55);
        g = lerp(baseG * shade, 0.22 + fine * 0.08, needleMask * 0.55);
        b = lerp(baseB * shade, 0.12 + fine * 0.06, needleMask * 0.55);

        h = soil * 0.45 + fine * 0.25 + needleMask * 0.3;
        ro = 0.86 - mossPatch * 0.08 + (1 - fine) * 0.08;
        occl = 0.62 + smoothstep(0.2, 0.75, h) * 0.38 + macro * 0.06;
      } else if (kind === 'grass') {
        const macro = periodicFbm(u, v, 4, 4, 701);
        const tuft = periodicFbm(u, v, 16, 4, 809);
        const blade = periodicValueNoiseXY(u, v, 64, 24, 907) * 0.55 + periodicValueNoiseXY(v, u, 56, 28, 919) * 0.45;
        const dryPatch = smoothstep(0.62, 0.85, periodicFbm(u, v, 6, 3, 1021));

        const darkG = [0.16, 0.24, 0.11];
        const lushG = [0.27, 0.37, 0.16];
        const dryG = [0.39, 0.38, 0.21];

        const t = tuft * 0.65 + blade * 0.35;
        r = lerp(lerp(darkG[0], lushG[0], t), dryG[0], dryPatch * 0.5);
        g = lerp(lerp(darkG[1], lushG[1], t), dryG[1], dryPatch * 0.5);
        b = lerp(lerp(darkG[2], lushG[2], t), dryG[2], dryPatch * 0.5);

        const varScale = 0.85 + macro * 0.28;
        r *= varScale;
        g *= varScale;
        b *= varScale;

        h = blade * 0.55 + tuft * 0.45;
        ro = 0.78 + dryPatch * 0.14 - blade * 0.08;
        occl = 0.65 + smoothstep(0.15, 0.8, h) * 0.35;
      } else if (kind === 'gravel') {
        const w = periodicWorley(u, v, 18, 1201);
        const wSmall = periodicWorley(u, v, 42, 1303);
        const pebbleMask = 1.0 - smoothstep(0.32, 0.68, w.f1);
        const smallMask = (1.0 - smoothstep(0.3, 0.65, wSmall.f1)) * 0.65;
        const grit = periodicFbm(u, v, 48, 3, 1409);

        const dome = Math.sqrt(Math.max(0, 1 - Math.min(1, (w.f1 / 0.65) * (w.f1 / 0.65))));
        const hue = w.cellId;
        // Natural river stone tones: granite grey, slate, warm tan, charcoal
        const sr = lerp(0.29, 0.48, hue);
        const sg = lerp(0.28, 0.44, hue);
        const sb = lerp(0.26, 0.39, hue * 0.85);

        const crevice = smoothstep(0.02, 0.2, w.f2 - w.f1);
        const soilR = 0.2 + grit * 0.1;
        const soilG = 0.19 + grit * 0.09;
        const soilB = 0.16 + grit * 0.08;

        const mix = Math.max(pebbleMask, smallMask);
        const light = 0.72 + dome * 0.32;
        r = lerp(soilR, sr * light, mix);
        g = lerp(soilG, sg * light, mix);
        b = lerp(soilB, sb * light, mix);

        h = dome * pebbleMask * 0.72 + smallMask * 0.22 + grit * 0.06;
        ro = lerp(0.94, 0.68 + w.cellId * 0.18, mix);
        occl = lerp(0.32, 0.92, crevice) * (0.7 + dome * 0.3);
      } else if (kind === 'rock') {
        const base = periodicFbm(u, v, 8, 5, 1511);
        const ridge = periodicRidged(u, v, 6, 4, 1601);
        const crackW = periodicWorley(u, v, 10, 1709);
        const crack = smoothstep(0.03, 0.16, crackW.f2 - crackW.f1);
        const grain = periodicFbm(u, v, 32, 3, 1811);
        const lichen = smoothstep(0.64, 0.82, periodicFbm(u, v, 10, 4, 1907)) * smoothstep(0.4, 0.7, base);

        const stoneV = 0.27 + base * 0.28 + grain * 0.1;
        // Cool-warm alpine granite strata
        const strata = Math.sin(v * Math.PI * 14 + base * 5) * 0.04;
        r = lerp((stoneV + strata) * 1.02 * (0.65 + crack * 0.35), 0.24, lichen * 0.45);
        g = lerp((stoneV + strata) * 1.0 * (0.65 + crack * 0.35), 0.29, lichen * 0.45);
        b = lerp((stoneV + strata) * 0.97 * (0.65 + crack * 0.35), 0.21, lichen * 0.45);

        h = ridge * 0.55 + base * 0.3 + crack * 0.15;
        ro = 0.76 + (1 - grain) * 0.18 - lichen * 0.05;
        occl = (0.42 + crack * 0.58) * (0.78 + ridge * 0.22);
      } else if (kind === 'snow') {
        const drift = periodicFbm(u, v, 4, 4, 2003);
        const windRipple = Math.sin((u * 8 + v * 4 + drift * 1.4) * Math.PI * 2) * 0.5 + 0.5;
        const grain = periodicFbm(u, v, 32, 3, 2111);
        const sparkle = hash2D(x, y, size, size, 2203) > 0.992 ? 0.14 : 0;

        const base = 0.84 + drift * 0.11 + windRipple * 0.04 + grain * 0.03;
        r = Math.min(1, base * 0.96 + sparkle);
        g = Math.min(1, base * 0.98 + sparkle);
        b = Math.min(1, base * 1.02 + sparkle);

        h = drift * 0.5 + windRipple * 0.35 + grain * 0.15;
        ro = 0.58 + grain * 0.24 - sparkle * 1.2;
        occl = 0.84 + h * 0.16;
      } else if (kind === 'bark') {
        // Deeply furrowed conifer bark plates
        const warp = periodicFbm(u, v, 4, 3, 2309) * 0.14;
        const plateN = periodicValueNoiseXY(u + warp * 0.25, v * 0.45, 14, 6, 2411);
        const furrow = Math.pow(1.0 - Math.abs(plateN * 2.0 - 1.0), 0.7);
        const scales = periodicFbm(u, v, 24, 3, 2503);
        const moss = smoothstep(0.68, 0.86, periodicFbm(u, v, 8, 3, 2609));

        const ridgeVal = 0.16 + furrow * 0.25 + scales * 0.08;
        r = lerp(ridgeVal * 1.14, 0.2, moss * 0.4);
        g = lerp(ridgeVal * 0.88, 0.27, moss * 0.4);
        b = lerp(ridgeVal * 0.7, 0.16, moss * 0.4);

        h = furrow * 0.72 + scales * 0.28;
        ro = 0.88 + (1 - furrow) * 0.1;
        occl = 0.3 + smoothstep(0.2, 0.9, furrow) * 0.7;
      } else {
        // Weathered rough alpine timber
        const warp = periodicFbm(u, v, 4, 4, 2707) * 0.12;
        const rings = Math.sin((u * 14 + warp * 12) * Math.PI * 2) * 0.5 + 0.5;
        const fibers = periodicValueNoiseXY(u + warp * 0.3, v * 0.2, 48, 6, 2801);
        const crack = smoothstep(0.76, 0.92, periodicValueNoiseXY(u + warp * 0.15, v * 0.25, 18, 4, 2903));
        const weather = periodicFbm(u, v, 6, 3, 3001);

        const tone = 0.26 + rings * 0.12 + fibers * 0.14 - crack * 0.16;
        const grey = smoothstep(0.4, 0.8, weather);
        r = lerp(tone * 1.15, tone * 1.02, grey * 0.55);
        g = lerp(tone * 0.92, tone * 0.96, grey * 0.55);
        b = lerp(tone * 0.7, tone * 0.89, grey * 0.55);

        h = rings * 0.35 + fibers * 0.45 - crack * 0.35;
        ro = 0.78 + (1 - fibers) * 0.16 + grey * 0.06;
        occl = 0.45 + smoothstep(0.2, 0.85, h + 0.2) * 0.55;
      }

      heights[idx] = h;
      albedo[p4] = clampByte(r * 255);
      albedo[p4 + 1] = clampByte(g * 255);
      albedo[p4 + 2] = clampByte(b * 255);
      albedo[p4 + 3] = 255;

      const roByte = clampByte(ro * 255);
      rough[p4] = roByte;
      rough[p4 + 1] = roByte;
      rough[p4 + 2] = roByte;
      rough[p4 + 3] = 255;

      const aoByte = clampByte(Math.max(0.15, Math.min(1, occl)) * 255);
      ao[p4] = aoByte;
      ao[p4 + 1] = aoByte;
      ao[p4 + 2] = aoByte;
      ao[p4 + 3] = 255;
    }
  }

  return {
    albedo: rgbaDataToTexture(albedo, size, renderer, true, true),
    normal: heightArrayToNormalTexture(heights, size, kind === 'rock' || kind === 'bark' ? 3.2 : 2.2, renderer, true),
    roughness: rgbaDataToTexture(rough, size, renderer, false, true),
    ao: rgbaDataToTexture(ao, size, renderer, false, true),
  };
}

// ============================================================================
// 2. Micro-Detail Noise Texture (512x512 seamless RGBA for breaking PBR tiling)
// ============================================================================

export function createDetailNoiseTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = (y * size + x) * 4;

      // R: fine micro-grain FBM
      const r = periodicFbm(u, v, 16, 5, 4001);
      // G: broad organic macro-variation blotches
      const g = periodicFbm(u, v, 4, 4, 4099);
      // B: crisp cellular micro-pitting / roughness modulation
      const w = periodicWorley(u, v, 24, 4111);
      const b = Math.min(1, Math.max(0, (w.f2 - w.f1) * 1.4));
      // A: high-frequency mineral/dirt speckle
      const a = periodicRidged(u, v, 32, 3, 4211);

      data[p] = clampByte(r * 255);
      data[p + 1] = clampByte(g * 255);
      data[p + 2] = clampByte(b * 255);
      data[p + 3] = clampByte(a * 255);
    }
  }

  return rgbaDataToTexture(data, size, renderer, false, true);
}

// ============================================================================
// 3. Seamless Dual-Tileable Water Wave Normal Map (512x512)
// ============================================================================

export function createWaterNormalTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 512;
  const heights = new Float32Array(size * size);

  // Periodic directional wave spectrum (integer frequencies guarantee 100% seamless tiling)
  const waves = [
    { fx: 2, fy: 1, amp: 0.32, phase: 0.4 },
    { fx: -1, fy: 3, amp: 0.24, phase: 1.7 },
    { fx: 4, fy: -2, amp: 0.16, phase: 2.9 },
    { fx: 3, fy: 5, amp: 0.12, phase: 0.9 },
    { fx: -5, fy: 4, amp: 0.09, phase: 4.1 },
    { fx: 7, fy: -6, amp: 0.05, phase: 2.2 },
    { fx: -9, fy: -8, amp: 0.03, phase: 5.0 },
  ];

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      let h = 0;
      for (let i = 0; i < waves.length; i++) {
        const w = waves[i];
        h += Math.sin((u * w.fx + v * w.fy) * Math.PI * 2 + w.phase) * w.amp;
      }
      // Subtle organic capillary ripple modulation
      h += (periodicFbm(u, v, 8, 3, 5003) - 0.5) * 0.22;
      heights[y * size + x] = h;
    }
  }

  // High-quality tangent-space normal map calibrated for Mirrorwater Tarn & creek ripples
  return heightArrayToNormalTexture(heights, size, 4.4, renderer, true);
}

// ============================================================================
// 4. Organic Underwater Caustics Web Texture (512x512 seamless)
// ============================================================================

export function createCausticsTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 512;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const p = (y * size + x) * 4;

      // Domain-warped dual-scale Voronoi ridges produce luminous fluid caustic filaments
      const wx = (periodicFbm(u, v, 4, 3, 6007) - 0.5) * 0.16;
      const wy = (periodicFbm(u, v, 4, 3, 6011) - 0.5) * 0.16;

      const w1 = periodicWorley((u + wx + 1) % 1, (v + wy + 1) % 1, 7, 6037);
      const w2 = periodicWorley((u - wy + 1) % 1, (v + wx + 1) % 1, 11, 6043);
      const w3 = periodicWorley((u + wx * 0.5 + 1) % 1, (v - wy * 0.5 + 1) % 1, 5, 6053);

      const c1 = Math.pow(1.0 - smoothstep(0.0, 0.22, w1.f2 - w1.f1), 2.4);
      const c2 = Math.pow(1.0 - smoothstep(0.0, 0.26, w2.f2 - w2.f1), 2.2);
      const c3 = Math.pow(1.0 - smoothstep(0.0, 0.24, w3.f2 - w3.f1), 2.0);

      // Crisp bright intersection nodes + glowing web lines
      const web = Math.min(1.0, c1 * 0.58 + c2 * 0.45 + c3 * 0.35 + c1 * c2 * 0.65);
      const intensity = Math.pow(web, 1.35);

      // Glacial sunlit aqua-white caustic tone
      data[p] = clampByte(intensity * 218);
      data[p + 1] = clampByte(intensity * 250);
      data[p + 2] = clampByte(intensity * 255);
      data[p + 3] = clampByte(intensity * 255);
    }
  }

  return rgbaDataToTexture(data, size, renderer, true, true);
}

// ============================================================================
// 5. Botanical Spruce/Pine Needle Sprig Cutout PBR Set (512x512)
// ============================================================================

export function createNeedleFoliageTexture(renderer: THREE.WebGLRenderer): {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
} {
  const size = 512;
  const [canvas, ctx] = createCanvas(size);
  const [heightCanvas, hctx] = createCanvas(size);
  const [roughCanvas, rctx] = createCanvas(size);

  // Fill transparent cutout background
  ctx.clearRect(0, 0, size, size);
  hctx.fillStyle = 'rgb(0,0,0)';
  hctx.fillRect(0, 0, size, size);
  rctx.fillStyle = 'rgb(215,215,215)';
  rctx.fillRect(0, 0, size, size);

  const rng = mulberry32(7071);

  // Helper to draw a curved pine twig + dense whorls of individual needles
  const drawSprigBranch = (
    x0: number,
    y0: number,
    angle: number,
    length: number,
    needleLen: number,
    depthShade: number,
    twigWidth: number
  ) => {
    const steps = Math.max(10, Math.floor(length / 7));
    const curve = (rng() - 0.5) * 0.24;

    // Draw woody central twig stem
    ctx.save();
    ctx.strokeStyle = `rgb(${Math.round(62 * depthShade)}, ${Math.round(46 * depthShade)}, ${Math.round(33 * depthShade)})`;
    ctx.lineWidth = twigWidth;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    let cx = x0;
    let cy = y0;
    let cang = angle;
    const pts: Array<{ x: number; y: number; ang: number }> = [];
    for (let s = 1; s <= steps; s++) {
      cang = angle + curve * (s / steps);
      cx += Math.cos(cang) * (length / steps);
      cy += Math.sin(cang) * (length / steps);
      ctx.lineTo(cx, cy);
      pts.push({ x: cx, y: cy, ang: cang });
    }
    ctx.stroke();
    ctx.restore();

    // Draw twig height & roughness
    hctx.strokeStyle = 'rgb(175,175,175)';
    hctx.lineWidth = twigWidth;
    hctx.lineCap = 'round';
    hctx.beginPath();
    hctx.moveTo(x0, y0);
    for (const pt of pts) hctx.lineTo(pt.x, pt.y);
    hctx.stroke();

    rctx.strokeStyle = 'rgb(235,235,235)';
    rctx.lineWidth = twigWidth;
    rctx.lineCap = 'round';
    rctx.beginPath();
    rctx.moveTo(x0, y0);
    for (const pt of pts) rctx.lineTo(pt.x, pt.y);
    rctx.stroke();

    // Draw individual conifer needles radiating densely along the twig
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const t = (i + 1) / pts.length;
      const taper = Math.sin(Math.min(1, t * 1.15) * Math.PI * 0.82);
      const needlesPerNode = 7 + Math.floor(rng() * 4);

      for (let n = 0; n < needlesPerNode; n++) {
        const spread = (n / (needlesPerNode - 1) - 0.5) * 2.65; // ~±76 deg around twig
        const forwardLean = 0.42 + rng() * 0.25;
        const nAng = pt.ang + (spread * (1 - forwardLean * 0.35)) + (rng() - 0.5) * 0.22;
        const len = needleLen * (0.55 + 0.55 * taper) * (0.78 + rng() * 0.38);
        const droop = (rng() - 0.35) * 0.22;

        const nx0 = pt.x + (rng() - 0.5) * 2;
        const ny0 = pt.y + (rng() - 0.5) * 2;
        const nx1 = nx0 + Math.cos(nAng) * len;
        const ny1 = ny0 + Math.sin(nAng + droop) * len;

        // Rich alpine spruce palette: deep blue-pine interior → sunlit emerald-olive tips
        const sunTip = Math.max(0, Math.min(1, 0.32 + (1 - i / pts.length) * 0.15 + rng() * 0.55));
        const hueShift = (rng() - 0.5) * 0.14;
        const isNewGrowth = t > 0.78 && rng() > 0.55;

        let nr: number;
        let ng: number;
        let nb: number;
        if (isNewGrowth) {
          nr = (58 + sunTip * 46) * depthShade;
          ng = (92 + sunTip * 54) * depthShade;
          nb = (44 + sunTip * 26) * depthShade;
        } else {
          nr = (28 + sunTip * 38 + hueShift * 18) * depthShade;
          ng = (52 + sunTip * 62) * depthShade;
          nb = (32 + sunTip * 34 - hueShift * 10) * depthShade;
        }

        const midX = (nx0 + nx1) * 0.5;
        const midY = (ny0 + ny1) * 0.5;

        // Main needle body
        ctx.strokeStyle = `rgb(${clampByte(nr)}, ${clampByte(ng)}, ${clampByte(nb)})`;
        ctx.lineWidth = 2.0 + rng() * 1.4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(nx0, ny0);
        ctx.lineTo(midX, midY);
        ctx.lineTo(nx1, ny1);
        ctx.stroke();

        // Subtle sunlit needle highlight spine
        if (sunTip > 0.62) {
          ctx.strokeStyle = `rgba(${clampByte(nr * 1.32)}, ${clampByte(ng * 1.28)}, ${clampByte(nb * 1.18)}, 0.55)`;
          ctx.lineWidth = 1.0;
          ctx.beginPath();
          ctx.moveTo(midX, midY);
          ctx.lineTo(nx1, ny1);
          ctx.stroke();
        }

        // Height map for 3D needle micro-relief
        const hVal = clampByte(110 + sunTip * 130);
        hctx.strokeStyle = `rgb(${hVal},${hVal},${hVal})`;
        hctx.lineWidth = 2.6;
        hctx.lineCap = 'round';
        hctx.beginPath();
        hctx.moveTo(nx0, ny0);
        hctx.lineTo(nx1, ny1);
        hctx.stroke();

        // Waxy cuticle needle roughness (semi-glossy conifer needles!)
        const rVal = clampByte(122 + rng() * 46);
        rctx.strokeStyle = `rgb(${rVal},${rVal},${rVal})`;
        rctx.lineWidth = 2.6;
        rctx.beginPath();
        rctx.moveTo(nx0, ny0);
        rctx.lineTo(nx1, ny1);
        rctx.stroke();
      }
    }
  };

  // Compose a rich drooping alpine conifer bough fanning from bottom-center upward & outward
  const originX = size * 0.5;
  const originY = size * 0.94;

  // Back layer (slightly darker for natural self-shadowing depth)
  const backSubTwigs = [
    { ang: -Math.PI * 0.78, len: 165, nl: 44, shade: 0.72 },
    { ang: -Math.PI * 0.22, len: 165, nl: 44, shade: 0.72 },
    { ang: -Math.PI * 0.63, len: 185, nl: 48, shade: 0.78 },
    { ang: -Math.PI * 0.37, len: 185, nl: 48, shade: 0.78 },
  ];
  for (const bt of backSubTwigs) {
    const bx = originX + Math.cos(bt.ang) * 85;
    const by = originY + Math.sin(bt.ang) * 85;
    drawSprigBranch(originX, originY, bt.ang, bt.len, bt.nl, bt.shade, 4.0);
    drawSprigBranch(bx, by, bt.ang - 0.35, bt.len * 0.55, bt.nl * 0.85, bt.shade * 0.95, 2.5);
    drawSprigBranch(bx, by, bt.ang + 0.35, bt.len * 0.55, bt.nl * 0.85, bt.shade * 0.95, 2.5);
  }

  // Main central leader shoot + sunlit foreground lateral shoots
  drawSprigBranch(originX, originY, -Math.PI * 0.5, 395, 56, 1.0, 5.2);
  const frontSubTwigs = [
    { yOff: 70, ang: -Math.PI * 0.76, len: 195, nl: 54, shade: 0.96 },
    { yOff: 70, ang: -Math.PI * 0.24, len: 195, nl: 54, shade: 0.96 },
    { yOff: 145, ang: -Math.PI * 0.69, len: 185, nl: 52, shade: 1.0 },
    { yOff: 145, ang: -Math.PI * 0.31, len: 185, nl: 52, shade: 1.0 },
    { yOff: 225, ang: -Math.PI * 0.64, len: 145, nl: 48, shade: 1.04 },
    { yOff: 225, ang: -Math.PI * 0.36, len: 145, nl: 48, shade: 1.04 },
    { yOff: 295, ang: -Math.PI * 0.59, len: 95, nl: 42, shade: 1.08 },
    { yOff: 295, ang: -Math.PI * 0.41, len: 95, nl: 42, shade: 1.08 },
  ];
  for (const ft of frontSubTwigs) {
    const sx = originX + (rng() - 0.5) * 8;
    const sy = originY - ft.yOff;
    drawSprigBranch(sx, sy, ft.ang, ft.len, ft.nl, ft.shade, 3.4);
  }

  // Extract pixels to derive clean normal map & tighten alpha edges
  const albedoImg = ctx.getImageData(0, 0, size, size);
  const heightImg = hctx.getImageData(0, 0, size, size);
  const roughImg = rctx.getImageData(0, 0, size, size);
  const heights = new Float32Array(size * size);
  const roughData = new Uint8Array(size * size * 4);

  for (let i = 0; i < size * size; i++) {
    const p4 = i * 4;
    const alpha = albedoImg.data[p4 + 3];
    heights[i] = (heightImg.data[p4] / 255) * (alpha > 20 ? 1 : 0);
    const rv = roughImg.data[p4];
    roughData[p4] = rv;
    roughData[p4 + 1] = rv;
    roughData[p4 + 2] = rv;
    roughData[p4 + 3] = alpha;
  }

  const albedoTex = new THREE.CanvasTexture(canvas);
  configureTexture(albedoTex, renderer, { srgb: true, repeat: true, clamp: false, anisotropy: 8 });

  const normalTex = heightArrayToNormalTexture(heights, size, 2.6, renderer, false, albedoImg.data);
  const roughnessTex = rgbaDataToTexture(roughData, size, renderer, false, true);

  return { albedo: albedoTex, normal: normalTex, roughness: roughnessTex };
}

// ============================================================================
// 6. Woodland Fern Frond Cutout Texture (512x512)
// ============================================================================

export function createFernFoliageTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 512;
  const [canvas, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);
  const rng = mulberry32(8117);

  const baseX = size * 0.5;
  const baseY = size * 0.96;
  const tipY = size * 0.06;
  const frondHeight = baseY - tipY;

  // Subtle graceful arch curve for central rachis
  const rachisX = (t: number) => baseX + Math.sin(t * Math.PI) * 14;

  // Draw curved central stem (rachis)
  ctx.strokeStyle = '#4f6631';
  ctx.lineWidth = 4.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(rachisX(0), baseY);
  for (let s = 1; s <= 40; s++) {
    const t = s / 40;
    ctx.lineTo(rachisX(t), baseY - t * frondHeight);
  }
  ctx.stroke();

  // Draw 19 pairs of serrated woodland fern pinnae tapering naturally toward apex
  const pairs = 19;
  for (let i = 0; i < pairs; i++) {
    const t = 0.14 + (i / (pairs - 1)) * 0.83;
    const y = baseY - t * frondHeight;
    const x = rachisX(t);

    // Botanical fern silhouette envelope: broad in lower-mid, graceful taper at tip & base
    const env = Math.sin(Math.pow((t - 0.04) / 0.96, 0.72) * Math.PI);
    const leafletLen = Math.max(10, env * 205 * (0.92 + rng() * 0.14));
    const leafletWidth = Math.max(4.5, env * 24);
    const angleBase = -0.18 - t * 0.34; // sweep upward slightly toward tip

    for (const side of [-1, 1]) {
      const len = leafletLen * (0.94 + rng() * 0.12);
      const ang = side === 1 ? angleBase : Math.PI - angleBase;
      const dirX = Math.cos(ang);
      const dirY = Math.sin(ang);
      const perpX = -dirY;
      const perpY = dirX;

      // Rich alpine fern chlorophyll gradient (deeper base, luminous sunlit emerald-olive edges)
      const sunlit = 0.65 + t * 0.35 + (side === -1 ? 0.06 : 0);
      const rCol = clampByte((42 + sunlit * 46 + (rng() - 0.5) * 14));
      const gCol = clampByte((82 + sunlit * 68 + (rng() - 0.5) * 16));
      const bCol = clampByte((32 + sunlit * 26));

      // Build serrated pinna polygon
      const lobes = 7;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let l = 1; l <= lobes; l++) {
        const lt = l / lobes;
        const w = Math.sin(lt * Math.PI) * leafletWidth * (l % 2 === 0 ? 0.72 : 1.0);
        const px = x + dirX * (len * lt) + perpX * w;
        const py = y + dirY * (len * lt) + perpY * w;
        ctx.lineTo(px, py);
      }
      for (let l = lobes - 1; l >= 1; l--) {
        const lt = l / lobes;
        const w = Math.sin(lt * Math.PI) * leafletWidth * (l % 2 === 0 ? 0.72 : 1.0);
        const px = x + dirX * (len * lt) - perpX * w;
        const py = y + dirY * (len * lt) - perpY * w;
        ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = `rgb(${rCol},${gCol},${bCol})`;
      ctx.fill();

      // Subtle central vein + sunlit edge highlight
      ctx.strokeStyle = `rgba(${clampByte(rCol + 38)}, ${clampByte(gCol + 42)}, ${clampByte(bCol + 22)}, 0.55)`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + dirX * len * 0.92, y + dirY * len * 0.92);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  return configureTexture(tex, renderer, { srgb: true, repeat: false, clamp: true, anisotropy: 8 });
}

// ============================================================================
// 7. Multi-Blade Alpine Grass Tuft Cutout Texture (512x512)
// ============================================================================

export function createGrassBladeTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 512;
  const [canvas, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);
  const rng = mulberry32(9011);

  const blades = 26;
  // Draw darker rear blades first, then lush foreground blades
  for (let i = 0; i < blades; i++) {
    const depth = i / blades;
    const rootX = size * 0.12 + rng() * size * 0.76;
    const rootY = size * 0.99;
    const bladeH = size * (0.42 + rng() * 0.52);
    const lean = (rootX - size * 0.5) * 0.85 + (rng() - 0.5) * 85;
    const width = 9 + rng() * 11;
    const isDryTip = rng() > 0.68;

    const tipX = rootX + lean;
    const tipY = rootY - bladeH;
    const ctrlX = rootX + lean * 0.28;
    const ctrlY = rootY - bladeH * 0.58;

    const grad = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
    if (isDryTip) {
      grad.addColorStop(0.0, '#1d2814');
      grad.addColorStop(0.45, '#43582a');
      grad.addColorStop(0.82, '#768046');
      grad.addColorStop(1.0, '#9b8b5b');
    } else {
      const shade = 0.78 + depth * 0.26;
      grad.addColorStop(0.0, `rgb(${Math.round(24 * shade)},${Math.round(34 * shade)},${Math.round(16 * shade)})`);
      grad.addColorStop(
        0.45,
        `rgb(${Math.round(64 * shade)},${Math.round(96 * shade)},${Math.round(41 * shade)})`
      );
      grad.addColorStop(
        0.85,
        `rgb(${Math.round(104 * shade)},${Math.round(134 * shade)},${Math.round(61 * shade)})`
      );
      grad.addColorStop(
        1.0,
        `rgb(${Math.round(132 * shade)},${Math.round(150 * shade)},${Math.round(74 * shade)})`
      );
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(rootX - width * 0.5, rootY);
    ctx.quadraticCurveTo(ctrlX - width * 0.4, ctrlY, tipX, tipY);
    ctx.quadraticCurveTo(ctrlX + width * 0.4, ctrlY, rootX + width * 0.5, rootY);
    ctx.closePath();
    ctx.fill();

    // Subtle bright blade midrib
    ctx.strokeStyle = 'rgba(165, 190, 105, 0.25)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(rootX, rootY);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  return configureTexture(tex, renderer, { srgb: true, repeat: true, anisotropy: 8 });
}

// ============================================================================
// 8. Soft Organic Particle Textures (256x256: smoke, spark, mist, rain)
// ============================================================================

export function createSoftParticleTexture(
  renderer: THREE.WebGLRenderer,
  kind: SoftParticleKind
): THREE.Texture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const dx = u * 2 - 1;
      const dy = v * 2 - 1;
      const dist = Math.hypot(dx, dy);
      const p = (y * size + x) * 4;

      if (kind === 'smoke') {
        // Billowing organic FBM puff with wispy irregular silhouette
        const angle = Math.atan2(dy, dx) / (Math.PI * 2) + 0.5;
        const billow = periodicFbm(angle % 1, dist * 0.5 + 0.25, 4, 4, 10007);
        const detail = periodicFbm(u, v, 6, 4, 10009);
        const radial = Math.max(0, 1.0 - Math.pow(dist * (0.85 + (1 - billow) * 0.55), 1.35));
        const alpha = Math.pow(radial, 1.45) * (0.55 + 0.45 * detail);
        const shade = 0.84 + 0.16 * detail;
        data[p] = clampByte(232 * shade);
        data[p + 1] = clampByte(229 * shade);
        data[p + 2] = clampByte(224 * shade);
        data[p + 3] = clampByte(Math.max(0, Math.min(1, alpha)) * 255);
      } else if (kind === 'spark') {
        // Incandescent ember/spark with crisp hot core & warm amber falloff
        const core = Math.exp(-dist * dist * 26.0);
        const glow = Math.exp(-dist * dist * 4.5) * Math.max(0, 1 - dist);
        const intensity = Math.min(1, core * 1.25 + glow * 0.72);
        data[p] = clampByte(255 * Math.min(1, intensity * 1.3));
        data[p + 1] = clampByte((145 + core * 110) * Math.sqrt(intensity));
        data[p + 2] = clampByte((45 + core * 175) * core);
        data[p + 3] = clampByte(Math.min(1, core * 1.1 + glow * 0.9) * 255);
      } else if (kind === 'mist') {
        // Stratified wispy horizontal valley mist ribbon (wider horizontally)
        const sx = dx;
        const sy = dy * 1.95; // vertically compressed veil
        const r = Math.hypot(sx, sy);
        const wisp = periodicFbm(u * 1.2, v * 1.4, 4, 4, 10103);
        const edge = Math.max(0, 1.0 - smoothstep(0.15, 0.96, r));
        const softX = Math.max(0, 1.0 - Math.pow(Math.abs(dx), 2.2));
        const alpha = Math.pow(edge, 1.35) * (0.45 + 0.55 * wisp) * softX;
        data[p] = 235;
        data[p + 1] = 242;
        data[p + 2] = 246;
        data[p + 3] = clampByte(Math.max(0, Math.min(1, alpha)) * 255);
      } else {
        // Wind-slanted translucent raindrop streak
        const yFade = Math.sin(v * Math.PI);
        const xDist = Math.abs(dx);
        const streak = Math.exp(-xDist * xDist * 42.0);
        const highlight = Math.exp(-Math.pow((dx + 0.14) * 12.0, 2.0)) * 0.35;
        const alpha = Math.min(1, (streak + highlight) * Math.pow(yFade, 0.85)) * (1.0 - Math.pow(xDist, 3.0));
        data[p] = 225;
        data[p + 1] = 238;
        data[p + 2] = 252;
        data[p + 3] = clampByte(Math.max(0, alpha) * 255);
      }
    }
  }

  const isSrgb = kind === 'spark';
  return rgbaDataToTexture(data, size, renderer, isSrgb, false);
}

// ============================================================================
// 9. Grounded Radial AO Contact Shadow Texture (256x256)
// ============================================================================

export function createContactShadowTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const dx = u * 2 - 1;
      const dy = v * 2 - 1;
      const dist = Math.hypot(dx, dy);
      // Subtle organic irregular edge so ground shadows feel integrated with terrain
      const wobble = (periodicFbm(u, v, 4, 3, 11003) - 0.5) * 0.14;
      const r = Math.max(0, Math.min(1, dist + wobble));
      const core = Math.exp(-r * r * 4.2);
      const rim = Math.pow(Math.max(0, 1.0 - smoothstep(0.0, 0.98, r)), 1.75);
      const alpha = Math.min(1, core * 0.65 + rim * 0.45);

      const p = (y * size + x) * 4;
      data[p] = 0;
      data[p + 1] = 0;
      data[p + 2] = 0;
      data[p + 3] = clampByte(alpha * 255);
    }
  }

  return rgbaDataToTexture(data, size, renderer, false, false);
}

// ============================================================================
// 10. First-Person Expedition Tool PBR Textures (512x512: iron, flint, leather, cloth)
// ============================================================================

function generateIronPbr(renderer: THREE.WebGLRenderer): PbrTextureSet {
  const size = 512;
  const count = size * size;
  const heights = new Float32Array(count);
  const albedo = new Uint8Array(count * 4);
  const rough = new Uint8Array(count * 4);
  const ao = new Uint8Array(count * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const p4 = idx * 4;

      // Hand-hammered wrought iron dimples + fine forging scale + subtle patina
      const hammer = periodicWorley(u, v, 16, 12007);
      const dimple = Math.pow(Math.min(1, hammer.f1), 1.5);
      const scaleN = periodicFbm(u, v, 12, 4, 12011);
      const scratch = periodicValueNoiseXY(u, v, 64, 8, 12037);
      const edgeWear = smoothstep(0.42, 0.78, periodicFbm(u, v, 6, 3, 12041));

      const tone = 0.17 + dimple * 0.11 + scaleN * 0.07 + edgeWear * 0.16 + (scratch > 0.85 ? 0.09 : 0);
      // Subtle blued-steel / dark forged iron hue
      albedo[p4] = clampByte(tone * 240);
      albedo[p4 + 1] = clampByte(tone * 246);
      albedo[p4 + 2] = clampByte(tone * 255);
      albedo[p4 + 3] = 255;

      heights[idx] = dimple * 0.65 + scaleN * 0.35;
      const rVal = clampByte((0.34 + (1 - dimple) * 0.24 + (1 - edgeWear) * 0.1) * 255);
      rough[p4] = rVal;
      rough[p4 + 1] = rVal;
      rough[p4 + 2] = rVal;
      rough[p4 + 3] = 255;

      const aoVal = clampByte((0.68 + dimple * 0.32) * 255);
      ao[p4] = aoVal;
      ao[p4 + 1] = aoVal;
      ao[p4 + 2] = aoVal;
      ao[p4 + 3] = 255;
    }
  }

  return {
    albedo: rgbaDataToTexture(albedo, size, renderer, true, true),
    normal: heightArrayToNormalTexture(heights, size, 3.0, renderer, true),
    roughness: rgbaDataToTexture(rough, size, renderer, false, true),
    ao: rgbaDataToTexture(ao, size, renderer, false, true),
  };
}

function generateFlintPbr(renderer: THREE.WebGLRenderer): PbrTextureSet {
  const size = 512;
  const count = size * size;
  const heights = new Float32Array(count);
  const albedo = new Uint8Array(count * 4);
  const rough = new Uint8Array(count * 4);
  const ao = new Uint8Array(count * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const p4 = idx * 4;

      // Knapped alpine flint: fractured angular facets + subtle mineral banding + pale chalky cortex
      const cortexNoise = periodicFbm(u, v, 4, 4, 13001);
      const cortexMask = smoothstep(0.64, 0.82, cortexNoise);
      const warpU = u + (periodicFbm(u, v, 6, 3, 13003) - 0.5) * 0.08;
      const warpV = v + (periodicFbm(u, v, 6, 3, 13005) - 0.5) * 0.08;
      const facetW = periodicWorley((warpU + 1) % 1, (warpV + 1) % 1, 7, 13007);
      const facetPlane = Math.min(1, facetW.f1);
      const ridge = Math.pow(1.0 - smoothstep(0.02, 0.14, facetW.f2 - facetW.f1), 1.6);
      const striation = periodicRidged(warpU, warpV, 10, 4, 13017);
      const micro = periodicFbm(u, v, 28, 3, 13031);

      // Dark glassy charcoal-slate flint interior with subtle mineral sheen per chipped flake
      const coreTone = 0.09 + facetW.cellId * 0.085 + striation * 0.06 + micro * 0.035 - ridge * 0.04;
      // Pale weathered chalky limestone cortex patches
      const cortR = 0.42 + micro * 0.13;
      const cortG = 0.41 + micro * 0.12;
      const cortB = 0.37 + micro * 0.1;

      albedo[p4] = clampByte(lerp(coreTone * 225, cortR * 255, cortexMask));
      albedo[p4 + 1] = clampByte(lerp(coreTone * 234, cortG * 255, cortexMask));
      albedo[p4 + 2] = clampByte(lerp(coreTone * 246, cortB * 255, cortexMask));
      albedo[p4 + 3] = 255;

      heights[idx] = facetPlane * (1 - cortexMask) * 0.62 + striation * 0.22 + cortexMask * 0.55 + micro * 0.16;
      // Glassy sharp chipped fracture planes vs rough chalky cortex
      const ro = lerp(0.24 + facetW.cellId * 0.22 + ridge * 0.16, 0.9, cortexMask);
      const rByte = clampByte(ro * 255);
      rough[p4] = rByte;
      rough[p4 + 1] = rByte;
      rough[p4 + 2] = rByte;
      rough[p4 + 3] = 255;

      const aoVal = clampByte((0.68 + (1 - ridge) * 0.32) * 255);
      ao[p4] = aoVal;
      ao[p4 + 1] = aoVal;
      ao[p4 + 2] = aoVal;
      ao[p4 + 3] = 255;
    }
  }

  return {
    albedo: rgbaDataToTexture(albedo, size, renderer, true, true),
    normal: heightArrayToNormalTexture(heights, size, 3.0, renderer, true),
    roughness: rgbaDataToTexture(rough, size, renderer, false, true),
    ao: rgbaDataToTexture(ao, size, renderer, false, true),
  };
}

function generateLeatherPbr(renderer: THREE.WebGLRenderer): PbrTextureSet {
  const size = 512;
  const count = size * size;
  const heights = new Float32Array(count);
  const albedo = new Uint8Array(count * 4);
  const rough = new Uint8Array(count * 4);
  const ao = new Uint8Array(count * 4);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const p4 = idx * 4;

      // Oiled dark brown saddle leather: pebble grain + natural wear creases
      const pore = periodicWorley(u, v, 36, 14009);
      const pebble = 1.0 - smoothstep(0.15, 0.72, pore.f1);
      const crease = periodicRidged(u, v, 4, 3, 14033);
      const patina = periodicFbm(u, v, 6, 4, 14057);
      const scuff = smoothstep(0.62, 0.85, periodicFbm(u, v, 12, 3, 14071));

      // Warm rich oiled chestnut leather
      const r = 0.24 + patina * 0.14 + scuff * 0.1 - (1 - pebble) * 0.06 - crease * 0.05;
      const g = 0.14 + patina * 0.09 + scuff * 0.07 - (1 - pebble) * 0.04 - crease * 0.03;
      const b = 0.08 + patina * 0.05 + scuff * 0.04 - (1 - pebble) * 0.02;

      albedo[p4] = clampByte(r * 255);
      albedo[p4 + 1] = clampByte(g * 255);
      albedo[p4 + 2] = clampByte(b * 255);
      albedo[p4 + 3] = 255;

      heights[idx] = pebble * 0.55 + (1 - crease) * 0.3 + patina * 0.15;
      const ro = 0.48 + (1 - pebble) * 0.18 + scuff * 0.22;
      const rByte = clampByte(ro * 255);
      rough[p4] = rByte;
      rough[p4 + 1] = rByte;
      rough[p4 + 2] = rByte;
      rough[p4 + 3] = 255;

      const aoVal = clampByte((0.58 + pebble * 0.42) * 255);
      ao[p4] = aoVal;
      ao[p4 + 1] = aoVal;
      ao[p4 + 2] = aoVal;
      ao[p4 + 3] = 255;
    }
  }

  return {
    albedo: rgbaDataToTexture(albedo, size, renderer, true, true),
    normal: heightArrayToNormalTexture(heights, size, 2.4, renderer, true),
    roughness: rgbaDataToTexture(rough, size, renderer, false, true),
    ao: rgbaDataToTexture(ao, size, renderer, false, true),
  };
}

function generateClothPbr(renderer: THREE.WebGLRenderer): PbrTextureSet {
  const size = 512;
  const count = size * size;
  const heights = new Float32Array(count);
  const albedo = new Uint8Array(count * 4);
  const rough = new Uint8Array(count * 4);
  const ao = new Uint8Array(count * 4);

  const threads = 44; // visible rugged expedition weave

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const p4 = idx * 4;

      // Alternating over-under plain weave + subtle twill micro-variation
      const tx = u * threads;
      const ty = v * threads;
      const ix = Math.floor(tx);
      const iy = Math.floor(ty);
      const fx = tx - ix;
      const fy = ty - iy;
      const warpWave = Math.sin(fx * Math.PI);
      const weftWave = Math.sin(fy * Math.PI);
      const over = (ix + iy) % 2 === 0;
      const weaveH = over ? warpWave * 0.82 + weftWave * 0.18 : weftWave * 0.82 + warpWave * 0.18;

      const slub = periodicFbm(u, v, 8, 3, 15013);
      const twill = Math.sin((tx + ty) * Math.PI) * 0.04;

      // Rugged alpine expedition slate-olive waxed canvas
      const base = 0.27 + weaveH * 0.14 + slub * 0.09 + twill;
      albedo[p4] = clampByte(base * 222);
      albedo[p4 + 1] = clampByte(base * 230);
      albedo[p4 + 2] = clampByte(base * 208);
      albedo[p4 + 3] = 255;

      heights[idx] = weaveH * 0.75 + slub * 0.25;
      const rByte = clampByte((0.86 - weaveH * 0.08 + slub * 0.08) * 255);
      rough[p4] = rByte;
      rough[p4 + 1] = rByte;
      rough[p4 + 2] = rByte;
      rough[p4 + 3] = 255;

      const aoVal = clampByte((0.56 + weaveH * 0.44) * 255);
      ao[p4] = aoVal;
      ao[p4 + 1] = aoVal;
      ao[p4 + 2] = aoVal;
      ao[p4 + 3] = 255;
    }
  }

  return {
    albedo: rgbaDataToTexture(albedo, size, renderer, true, true),
    normal: heightArrayToNormalTexture(heights, size, 3.0, renderer, true),
    roughness: rgbaDataToTexture(rough, size, renderer, false, true),
    ao: rgbaDataToTexture(ao, size, renderer, false, true),
  };
}

export function createToolPbrTextures(renderer: THREE.WebGLRenderer): {
  iron: PbrTextureSet;
  flint: PbrTextureSet;
  leather: PbrTextureSet;
  cloth: PbrTextureSet;
} {
  return {
    iron: generateIronPbr(renderer),
    flint: generateFlintPbr(renderer),
    leather: generateLeatherPbr(renderer),
    cloth: generateClothPbr(renderer),
  };
}
