import * as THREE from 'three';
import type { PbrTextureSet } from './TextureLibrary';

export type ProceduralSurfaceKind = 'forest' | 'grass' | 'gravel' | 'rock' | 'snow' | 'bark' | 'wood';
export type SoftParticleKind = 'smoke' | 'spark' | 'mist' | 'rain';
export type ConiferFoliageSpecies = 'spruce' | 'fir' | 'pine';
export type AlpineFoliageClusterKind =
  | 'shrub'
  | 'berry_leaf'
  | 'herb_sage'
  | 'flower_daisy'
  | 'flower_lupine'
  | 'flower_buttercup'
  | 'grass_blade'
  | 'meadow_turf'
  | 'reed_blade';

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
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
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
// 2. Micro-Detail Noise Texture (256x256 seamless RGBA for breaking PBR tiling — fast startup)
// ============================================================================

export function createDetailNoiseTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 256;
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
// 3. Seamless Dual-Tileable Water Wave Normal Map (256x256 — fast startup)
// ============================================================================

export function createWaterNormalTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 256;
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
// 4. Organic Underwater Caustics Web Texture (256x256 seamless — fast startup)
// ============================================================================

export function createCausticsTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const size = 256;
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
// 5. Botanical Photorealistic Alpine Conifer Needle Sprig Cutout PBR Set (1024x1024)
// ============================================================================

export function createConiferSpeciesSprigTexture(
  renderer: THREE.WebGLRenderer,
  species: ConiferFoliageSpecies = 'spruce'
): {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
} {
  // 1024x1024 for Alpine Spruce hero needles, 512x512 for Fir & Pine (crisp + fast GPU texture cache!)
  const size = species === 'spruce' ? 1024 : 512;
  const sc = size / 1024;
  const [canvas, ctx] = createCanvas(size);
  const [heightCanvas, hctx] = createCanvas(size);
  const [roughCanvas, rctx] = createCanvas(size);

  ctx.clearRect(0, 0, size, size);
  hctx.fillStyle = 'rgb(0,0,0)';
  hctx.fillRect(0, 0, size, size);
  rctx.fillStyle = 'rgb(215,215,215)';
  rctx.fillRect(0, 0, size, size);

  const rng = mulberry32(species === 'pine' ? 61307 : species === 'fir' ? 94117 : 70713);

  // Authentic Alpine Spruce / Silver Fir / Scots Pine Forest Green palettes (1024x1024 calibrated in sRGB!)
  const palette =
    species === 'pine'
      ? {
          deep: [30, 56, 30],
          mid: [74, 114, 52],
          tip: [128, 152, 78],
          newGrowth: [146, 162, 86],
          twig: [68, 50, 38], // Subtle slender inner twig hidden inside lush pine needles (NO brown stick blobs!)
        }
      : species === 'fir'
      ? {
          deep: [30, 56, 38],
          mid: [72, 112, 68],
          tip: [122, 148, 88],
          newGrowth: [138, 160, 98],
          twig: [70, 52, 40],
        }
      : {
          // Alpine Norway Spruce (Picea abies): deep pine shadow -> rich natural spruce evergreen -> muted warm olive tips
          deep: [32, 58, 32],
          mid: [74, 114, 54],
          tip: [124, 150, 80],
          newGrowth: [142, 158, 88],
          twig: [76, 54, 40],
        };

  // Draw a finely tapered woody twig stem with subtle bark texture
  const drawWoodTwig = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    w0: number,
    w1: number,
    shade: number
  ) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;

    ctx.fillStyle = `rgb(${clampByte(palette.twig[0] * shade)}, ${clampByte(palette.twig[1] * shade)}, ${clampByte(palette.twig[2] * shade)})`;
    ctx.beginPath();
    ctx.moveTo(x0 + nx * w0 * 0.5, y0 + ny * w0 * 0.5);
    ctx.lineTo(x1 + nx * w1 * 0.5, y1 + ny * w1 * 0.5);
    ctx.lineTo(x1 - nx * w1 * 0.5, y1 - ny * w1 * 0.5);
    ctx.lineTo(x0 - nx * w0 * 0.5, y0 - ny * w0 * 0.5);
    ctx.closePath();
    ctx.fill();

    const hv = clampByte(150 * shade);
    hctx.strokeStyle = `rgb(${hv},${hv},${hv})`;
    hctx.lineWidth = Math.max(1.0, (w0 + w1) * 0.5);
    hctx.lineCap = 'round';
    hctx.beginPath();
    hctx.moveTo(x0, y0);
    hctx.lineTo(x1, y1);
    hctx.stroke();

    rctx.strokeStyle = 'rgb(236,236,236)';
    rctx.lineWidth = Math.max(1.0, (w0 + w1) * 0.5);
    rctx.beginPath();
    rctx.moveTo(x0, y0);
    rctx.lineTo(x1, y1);
    rctx.stroke();
  };

  // Batched stroke buckets (9 tonal buckets -> ultra-fast startup & silky tonal gradation)
  const SHADE_BUCKETS = 9;
  const colorBuckets: number[][] = Array.from({ length: SHADE_BUCKETS }, () => []);
  const brightTips: number[] = [];
  const hDarkSegs: number[] = [];
  const hBrightSegs: number[] = [];

  // Draw lacy, feathery radiating individual needle fascicles along a slender curved twig!
  const drawFineNeedleSpray = (
    x0: number,
    y0: number,
    angle: number,
    length: number,
    needleLen: number,
    depthShade: number,
    twigW: number,
    droopCurve: number,
    densityScale: number
  ) => {
    const segCount = Math.max(5, Math.floor((length / 22) * Math.max(0.65, sc)));
    const pts: Array<{ x: number; y: number; ang: number; t: number }> = [];
    let cx = x0;
    let cy = y0;
    for (let s = 0; s <= segCount; s++) {
      const t = s / segCount;
      const ang = angle + droopCurve * t * t;
      if (s > 0) {
        cx += Math.cos(ang) * (length / segCount);
        cy += Math.sin(ang) * (length / segCount);
      }
      pts.push({ x: cx, y: cy, ang, t });
    }

    for (let s = 0; s < segCount; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      const wA = Math.max(0.7, twigW * (1 - a.t * 0.72));
      const wB = Math.max(0.55, twigW * (1 - b.t * 0.72));
      drawWoodTwig(a.x, a.y, b.x, b.y, wA, wB, depthShade);
    }

    const stationStep = Math.max(5.6, (species === 'pine' ? 10.5 : 8.8) * sc);
    const totalStations = Math.max(4, Math.floor((length / stationStep) * densityScale));
    const minEdge = 6;
    const maxCoord = size - 6;

    for (let i = 0; i < totalStations; i++) {
      const t = (i + 0.25 + rng() * 0.5) / totalStations;
      const segF = t * segCount;
      const si = Math.min(segCount - 1, Math.floor(segF));
      const frac = segF - si;
      const px = lerp(pts[si].x, pts[si + 1].x, frac);
      const py = lerp(pts[si].y, pts[si + 1].y, frac);
      const pang = lerp(pts[si].ang, pts[si + 1].ang, frac);

      const taper = Math.sin(Math.pow(t, 0.72) * Math.PI * 0.88 + 0.16);
      const needlesPerNode = species === 'pine' ? 6 + Math.floor(rng() * 3) : 5 + Math.floor(rng() * 2);

      for (let n = 0; n < needlesPerNode; n++) {
        const isLeft = n % 2 === 0 ? -1 : 1;
        const forwardSweep = (species === 'pine' ? 0.24 : 0.46) + rng() * 0.34;
        const spread =
          species === 'pine'
            ? isLeft * (0.40 + rng() * 1.24)
            : isLeft * (0.36 + (1 - forwardSweep * 0.36) * 0.96 + (rng() - 0.5) * 0.34);
        const nAng = pang + spread;

        const nLen = needleLen * (0.58 + taper * 0.50) * (0.72 + rng() * 0.46);
        const curveBend = (rng() - 0.5) * (species === 'pine' ? 0.24 : 0.14);

        const nx0 = px + (rng() - 0.5) * 2.0 * sc;
        const ny0 = py + (rng() - 0.5) * 2.0 * sc;
        const midAng = nAng + curveBend * 0.5;
        const nxm = nx0 + Math.cos(midAng) * nLen * 0.55;
        const nym = ny0 + Math.sin(midAng) * nLen * 0.55;
        const nx1 = nx0 + Math.cos(nAng + curveBend) * nLen;
        const ny1 = ny0 + Math.sin(nAng + curveBend) * nLen;

        if (nx1 < minEdge || nx1 > maxCoord || ny1 < minEdge || ny1 > maxCoord) continue;

        const radialSun = Math.min(1, Math.abs(n - (needlesPerNode - 1) * 0.5) / Math.max(1, needlesPerNode * 0.5));
        const tipSun = Math.min(1, t * 0.44 + radialSun * 0.46 + rng() * 0.22);
        const lum = Math.max(0, Math.min(1, (0.24 + tipSun * 0.76) * depthShade));

        const bIdx = Math.min(SHADE_BUCKETS - 1, Math.floor(lum * SHADE_BUCKETS));
        const bucket = colorBuckets[bIdx];
        bucket.push(nx0, ny0, nxm, nym, nx1, ny1);

        if (lum > 0.68 && rng() > 0.42) {
          brightTips.push(nxm, nym, nx1, ny1);
        }
        if (lum > 0.52) {
          hBrightSegs.push(nx0, ny0, nx1, ny1);
        } else {
          hDarkSegs.push(nx0, ny0, nx1, ny1);
        }
      }
    }
  };

  const baseX = size * 0.5;
  const baseY = size * 0.96;
  const tipY = size * 0.04;

  if (species === 'pine') {
    // Iconic Alpine Scots Pine: lush, finely-needled, airy dark-evergreen pine fascicle fans on 1024x1024 canvas!
    // Fine dense pine needles dominate over thin subtle twigs -> holds gorgeous dark-green feathery silhouette at ALL distances (1m..120m)!
    const drawPineTuftBranch = (
      x0: number,
      y0: number,
      ang: number,
      len: number,
      shade: number,
      twigW: number
    ) => {
      const x1 = x0 + Math.cos(ang) * len;
      const y1 = y0 + Math.sin(ang) * len;
      drawFineNeedleSpray(x0, y0, ang, len, 86, shade * 0.94, twigW, (rng() - 0.5) * 0.18, 0.52);
      const bursts = 9 + Math.floor(rng() * 3);
      for (let b = 0; b < bursts; b++) {
        const ba = ang + (b / (bursts - 1) - 0.5) * 2.85 + (rng() - 0.5) * 0.26;
        const bl = (112 + rng() * 92);
        const sun = Math.max(0.54, Math.min(1.06, shade * (0.78 + rng() * 0.32)));
        drawFineNeedleSpray(x1, y1, ba, bl, (84 + rng() * 32), sun, 0.85, (rng() - 0.5) * 0.18, 0.48);
      }
    };

    // Slender subtle central pine twig (NEVER thick brown sticks!)
    drawWoodTwig(baseX, baseY, baseX - 10, baseY - 220, 4.8, 3.0, 0.88);
    drawWoodTwig(baseX - 10, baseY - 220, baseX + 8, baseY - 460, 3.0, 2.0, 0.94);
    drawWoodTwig(baseX + 8, baseY - 460, baseX - 4, tipY + 110, 2.0, 1.2, 0.98);

    const tufts = [
      { yOff: 145, xOff: -22, ang: -Math.PI * 0.78, len: 205, shade: 0.84, twigW: 3.0 },
      { yOff: 195, xOff: -10, ang: -Math.PI * 0.22, len: 205, shade: 0.88, twigW: 3.0 },
      { yOff: 310, xOff: 8, ang: -Math.PI * 0.82, len: 235, shade: 0.92, twigW: 2.6 },
      { yOff: 360, xOff: 18, ang: -Math.PI * 0.18, len: 225, shade: 0.95, twigW: 2.6 },
      { yOff: 495, xOff: 6, ang: -Math.PI * 0.74, len: 220, shade: 0.98, twigW: 2.2 },
      { yOff: 545, xOff: -4, ang: -Math.PI * 0.26, len: 210, shade: 1.00, twigW: 2.2 },
      { yOff: 675, xOff: -4, ang: -Math.PI * 0.66, len: 188, shade: 1.04, twigW: 1.8 },
      { yOff: 725, xOff: 4, ang: -Math.PI * 0.34, len: 180, shade: 1.06, twigW: 1.8 },
      { yOff: 840, xOff: -4, ang: -Math.PI * 0.50, len: 148, shade: 1.08, twigW: 1.4 },
    ];
    for (const tf of tufts) {
      drawPineTuftBranch(baseX + tf.xOff, baseY - tf.yOff, tf.ang, tf.len, tf.shade, tf.twigW);
    }
  } else {
    // Alpine Norway Spruce (Picea abies) & Silver Fir (Abies alba):
    // AUTHENTIC LACY FEATHERY NEEDLE SPRAY WITH GENEROUS OPEN SKY GAPS!
    const isFir = species === 'fir';
    const spineLen = baseY - tipY;
    const spineCurve = isFir ? 0.020 : 0.036;

    const spinePt = (t: number): { x: number; y: number } => ({
      x: baseX + Math.sin(t * Math.PI) * 16 * sc * (isFir ? 0.6 : 1.0) + (rng() - 0.5) * 4 * sc,
      y: baseY - t * (spineLen - 28 * sc),
    });
    const spineSteps = 16;
    for (let s = 0; s < spineSteps; s++) {
      const a = spinePt(s / spineSteps);
      const b = spinePt((s + 1) / spineSteps);
      const wa = Math.max(0.9, (isFir ? 5.4 : 4.4) * sc * (1 - (s / spineSteps) * 0.85));
      const wb = Math.max(0.6, (isFir ? 5.4 : 4.4) * sc * (1 - ((s + 1) / spineSteps) * 0.85));
      drawWoodTwig(a.x, a.y, b.x, b.y, wa, wb, 0.88);
    }

    drawFineNeedleSpray(
      baseX,
      baseY - 22 * sc,
      -Math.PI * 0.5,
      spineLen - 48 * sc,
      (isFir ? 26 : 22) * sc,
      0.94,
      2.6 * sc,
      spineCurve,
      0.58
    );

    // 12 staggered, lacy, gently sweeping feathery branchlets with OPEN TRANSPARENT SKY GAPS between every tier!
    const tiers = isFir ? 12 : 11;
    for (let i = 0; i < tiers; i++) {
      const t = (i + 0.55) / (tiers + 0.5);
      const sp = spinePt(t);
      const waveNotch = i % 2 === 0 ? 1.04 : 0.84;
      const env = Math.sin(Math.pow(t, isFir ? 0.56 : 0.64) * Math.PI * 0.92) * waveNotch * (0.82 + rng() * 0.22);
      const maxSide = (isFir ? 420 : 400) * sc * env;
      const needleBase = (isFir ? 32 : 29) * sc;

      for (let side = -1; side <= 1; side += 2) {
        const yJitter = (side === 1 ? 20 : -16) * sc + (rng() - 0.5) * 24 * sc;
        const lenJitter = (side === 1 ? 1.02 : 0.88) * (0.76 + rng() * 0.30);
        const sx = sp.x + (rng() - 0.5) * 8 * sc;
        const sy = sp.y + yJitter;
        const sweepFromUp = lerp(isFir ? 1.32 : 1.38, 0.46, t) + (rng() - 0.5) * 0.26;
        const ang = -Math.PI * 0.5 + side * sweepFromUp;
        const bLen = Math.max(46 * sc, maxSide * lenJitter);
        const droop = isFir ? side * 0.12 : side * 0.22;

        const frontShade = 0.86 + t * 0.18 + rng() * 0.12;
        drawFineNeedleSpray(
          sx,
          sy,
          ang,
          bLen,
          needleBase,
          frontShade,
          Math.max(1.0, 2.8 * sc * (1 - t * 0.55)),
          droop,
          0.62
        );

        // 2 airy lateral needle sub-twigs with generous open sky gaps between tiers!
        const subForks = 2;
        for (let f = 0; f < subForks; f++) {
          const ft = 0.34 + f * 0.35 + (rng() - 0.5) * 0.12;
          const fx = sx + Math.cos(ang) * bLen * ft;
          const fy = sy + Math.sin(ang) * bLen * ft;
          const upSubAng = ang - side * (0.42 + rng() * 0.22);
          const subLen = bLen * (0.44 - ft * 0.12) * (0.78 + rng() * 0.24);
          drawFineNeedleSpray(
            fx,
            fy,
            upSubAng,
            Math.max(30 * sc, subLen),
            needleBase * 0.80,
            frontShade * (0.88 + rng() * 0.14),
            Math.max(0.8, 1.6 * sc * (1 - t * 0.5)),
            -side * 0.05,
            0.54
          );
        }
      }
    }
  }

  // Crisp, fine botanical needle strokes on 1024px canvas — survives 40-120m mipmapping as lush alpine evergreen while staying feathery up close!
  const baseNeedleW = (species === 'pine' ? 3.3 : 2.3) * Math.max(0.95, sc * 1.05);
  ctx.lineCap = 'round';
  for (let b = 0; b < SHADE_BUCKETS; b++) {
    const arr = colorBuckets[b];
    if (arr.length === 0) continue;
    const lum = (b + 0.5) / SHADE_BUCKETS;
    let nr: number, ng: number, nb: number;
    if (lum < 0.5) {
      const k = lum * 2.0;
      nr = lerp(palette.deep[0], palette.mid[0], k);
      ng = lerp(palette.deep[1], palette.mid[1], k);
      nb = lerp(palette.deep[2], palette.mid[2], k);
    } else {
      const k = (lum - 0.5) * 2.0;
      nr = lerp(palette.mid[0], palette.tip[0], k);
      ng = lerp(palette.mid[1], palette.tip[1], k);
      nb = lerp(palette.mid[2], palette.tip[2], k);
    }
    ctx.strokeStyle = `rgb(${clampByte(nr)},${clampByte(ng)},${clampByte(nb)})`;
    ctx.lineWidth = baseNeedleW * (0.85 + 0.25 * (b / SHADE_BUCKETS));
    ctx.beginPath();
    for (let i = 0; i < arr.length; i += 6) {
      ctx.moveTo(arr[i], arr[i + 1]);
      ctx.lineTo(arr[i + 2], arr[i + 3]);
      ctx.lineTo(arr[i + 4], arr[i + 5]);
    }
    ctx.stroke();
  }

  if (brightTips.length > 0) {
    // Restrained natural warm olive-gold needle tips (NEVER fluorescent lime!)
    ctx.strokeStyle = `rgba(${clampByte(palette.tip[0] * 1.15 + 4)},${clampByte(palette.tip[1] * 1.12 + 4)},${clampByte(palette.tip[2] * 1.08 + 2)},0.58)`;
    ctx.lineWidth = Math.max(0.65, baseNeedleW * 0.52);
    ctx.beginPath();
    for (let i = 0; i < brightTips.length; i += 4) {
      ctx.moveTo(brightTips[i], brightTips[i + 1]);
      ctx.lineTo(brightTips[i + 2], brightTips[i + 3]);
    }
    ctx.stroke();
  }

  // Flush height & matte needle roughness in 4 batched strokes
  hctx.lineCap = 'round';
  hctx.lineWidth = baseNeedleW + 0.5;
  if (hDarkSegs.length > 0) {
    hctx.strokeStyle = 'rgb(128,128,128)';
    hctx.beginPath();
    for (let i = 0; i < hDarkSegs.length; i += 4) {
      hctx.moveTo(hDarkSegs[i], hDarkSegs[i + 1]);
      hctx.lineTo(hDarkSegs[i + 2], hDarkSegs[i + 3]);
    }
    hctx.stroke();
  }
  if (hBrightSegs.length > 0) {
    hctx.strokeStyle = 'rgb(196,196,196)';
    hctx.beginPath();
    for (let i = 0; i < hBrightSegs.length; i += 4) {
      hctx.moveTo(hBrightSegs[i], hBrightSegs[i + 1]);
      hctx.lineTo(hBrightSegs[i + 2], hBrightSegs[i + 3]);
    }
    hctx.stroke();
  }
  rctx.lineCap = 'round';
  rctx.lineWidth = baseNeedleW + 0.8;
  rctx.strokeStyle = 'rgb(212,212,212)';
  rctx.beginPath();
  for (let i = 0; i < hDarkSegs.length; i += 4) {
    rctx.moveTo(hDarkSegs[i], hDarkSegs[i + 1]);
    rctx.lineTo(hDarkSegs[i + 2], hDarkSegs[i + 3]);
  }
  for (let i = 0; i < hBrightSegs.length; i += 4) {
    rctx.moveTo(hBrightSegs[i], hBrightSegs[i + 1]);
    rctx.lineTo(hBrightSegs[i + 2], hBrightSegs[i + 3]);
  }
  rctx.stroke();

  // Generous transparent outer margin (16px) so cutout cards NEVER show hard rectangular edges
  const albedoImg = ctx.getImageData(0, 0, size, size);
  const heightImg = hctx.getImageData(0, 0, size, size);
  const roughImg = rctx.getImageData(0, 0, size, size);
  const heights = new Float32Array(size * size);
  const roughData = new Uint8Array(size * size * 4);
  const d = albedoImg.data;
  const marginPx = Math.max(6, Math.round(16 * sc));

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = Math.min(x, size - 1 - x, y, size - 1 - y);
      const idx = y * size + x;
      const p4 = idx * 4;
      if (edge < marginPx) {
        d[p4 + 3] = Math.floor(d[p4 + 3] * Math.max(0, (edge - marginPx * 0.2) / (marginPx * 0.8)));
      }
      const alpha = d[p4 + 3];
      heights[idx] = (heightImg.data[p4] / 255) * (alpha > 44 ? 1 : 0);
      const rv = Math.max(182, roughImg.data[p4]);
      roughData[p4] = rv;
      roughData[p4 + 1] = rv;
      roughData[p4 + 2] = rv;
      roughData[p4 + 3] = alpha;
    }
  }

  const albedoTex = new THREE.CanvasTexture(canvas);
  configureTexture(albedoTex, renderer, { srgb: true, clamp: true, anisotropy: 8 });

  // Restrained normal map (strength = 1.15) eliminates white sky specular blowout on conifer needles!
  const normSize = Math.min(size, 512);
  const heightsNorm = new Float32Array(normSize * normSize);
  const normAlpha = new Uint8ClampedArray(normSize * normSize * 4);
  const stepDown = size / normSize;
  for (let ny = 0; ny < normSize; ny++) {
    const sy = Math.min(size - 1, Math.floor(ny * stepDown));
    for (let nx = 0; nx < normSize; nx++) {
      const sx = Math.min(size - 1, Math.floor(nx * stepDown));
      const sIdx = sy * size + sx;
      const dIdx = ny * normSize + nx;
      heightsNorm[dIdx] = heights[sIdx];
      normAlpha[dIdx * 4 + 3] = d[sIdx * 4 + 3];
    }
  }
  const normalTex = heightArrayToNormalTexture(heightsNorm, normSize, 1.15, renderer, false, normAlpha);
  const roughnessTex = rgbaDataToTexture(roughData, size, renderer, false, false);
  configureTexture(roughnessTex, renderer, { srgb: false, clamp: true, anisotropy: 4 });

  return { albedo: albedoTex, normal: normalTex, roughness: roughnessTex };
}

export function createNeedleFoliageTexture(renderer: THREE.WebGLRenderer): {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
} {
  return createConiferSpeciesSprigTexture(renderer, 'spruce');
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
  const baseY = size * 0.97;
  const tipY = size * 0.04;
  const frondHeight = baseY - tipY;

  const rachisX = (t: number) => baseX + Math.sin(t * Math.PI) * 16;

  // Graceful tapered central rachis stem
  ctx.strokeStyle = '#3e572b';
  ctx.lineWidth = 3.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(rachisX(0), baseY);
  for (let s = 1; s <= 44; s++) {
    const t = s / 44;
    ctx.lineTo(rachisX(t), baseY - t * frondHeight);
  }
  ctx.stroke();

  // 23 pairs of finely serrated woodland fern pinnae tapering delicately toward apex
  const pairs = 23;
  for (let i = 0; i < pairs; i++) {
    const t = 0.12 + (i / (pairs - 1)) * 0.85;
    const y = baseY - t * frondHeight;
    const x = rachisX(t);

    const env = Math.sin(Math.pow((t - 0.03) / 0.97, 0.7) * Math.PI);
    const leafletLen = Math.max(8, env * 215 * (0.92 + rng() * 0.14));
    const leafletWidth = Math.max(3.5, env * 22);
    const angleBase = -0.16 - t * 0.32;

    for (const side of [-1, 1]) {
      const len = leafletLen * (0.94 + rng() * 0.12);
      const ang = side === 1 ? angleBase : Math.PI - angleBase;
      const dirX = Math.cos(ang);
      const dirY = Math.sin(ang);
      const perpX = -dirY;
      const perpY = dirX;

      const sunlit = 0.58 + t * 0.42 + (side === -1 ? 0.08 : 0);
      const rCol = clampByte(28 + sunlit * 46 + (rng() - 0.5) * 10);
      const gCol = clampByte(66 + sunlit * 72 + (rng() - 0.5) * 12);
      const bCol = clampByte(26 + sunlit * 28);

      // Serrated pinna polygon
      const lobes = 9;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let l = 1; l <= lobes; l++) {
        const lt = l / lobes;
        const w = Math.sin(lt * Math.PI) * leafletWidth * (l % 2 === 0 ? 0.7 : 1.0);
        ctx.lineTo(x + dirX * (len * lt) + perpX * w, y + dirY * (len * lt) + perpY * w);
      }
      for (let l = lobes - 1; l >= 1; l--) {
        const lt = l / lobes;
        const w = Math.sin(lt * Math.PI) * leafletWidth * (l % 2 === 0 ? 0.7 : 1.0);
        ctx.lineTo(x + dirX * (len * lt) - perpX * w, y + dirY * (len * lt) - perpY * w);
      }
      ctx.closePath();
      ctx.fillStyle = `rgb(${rCol},${gCol},${bCol})`;
      ctx.fill();

      // Crisp botanical midrib vein + side veinlets
      ctx.strokeStyle = `rgba(${clampByte(rCol + 36)},${clampByte(gCol + 44)},${clampByte(bCol + 20)},0.55)`;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + dirX * len * 0.92, y + dirY * len * 0.92);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  return configureTexture(tex, renderer, { srgb: true, clamp: true, anisotropy: 8 });
}

// ============================================================================
// 7. Multi-Blade Alpine Grass Tuft Cutout Texture (512x512)
// ============================================================================

export function createGrassBladeTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  return createAlpineFoliageClusterTexture(renderer, 'grass_blade');
}

// ============================================================================
// 7b. Botanical Alpine Shrub, Berry Leaf, Wildflowers, Grass Blade & Reed Textures
// ============================================================================

function drawSerratedAlpineLeaf(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  len: number,
  width: number,
  rCol: number,
  gCol: number,
  bCol: number,
  serrations = 5
): void {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const px = -dy;
  const py = dx;

  ctx.beginPath();
  ctx.moveTo(x, y);
  for (let i = 1; i <= serrations; i++) {
    const t = i / (serrations + 1);
    const env = Math.sin(t * Math.PI);
    const tooth = (i % 2 === 0 ? 1.0 : 0.78) * width * 0.5 * env;
    ctx.lineTo(x + dx * (len * t) + px * tooth, y + dy * (len * t) + py * tooth);
  }
  ctx.lineTo(x + dx * len, y + dy * len);
  for (let i = serrations; i >= 1; i--) {
    const t = i / (serrations + 1);
    const env = Math.sin(t * Math.PI);
    const tooth = (i % 2 === 0 ? 1.0 : 0.78) * width * 0.5 * env;
    ctx.lineTo(x + dx * (len * t) - px * tooth, y + dy * (len * t) - py * tooth);
  }
  ctx.closePath();

  // Natural organic leaf shading from dark petiole to luminous veined leaf tip
  const tipX = x + dx * len;
  const tipY = y + dy * len;
  const grad = ctx.createLinearGradient(x, y, tipX, tipY);
  grad.addColorStop(0, `rgb(${clampByte(rCol * 0.72)},${clampByte(gCol * 0.74)},${clampByte(bCol * 0.72)})`);
  grad.addColorStop(0.55, `rgb(${clampByte(rCol)},${clampByte(gCol)},${clampByte(bCol)})`);
  grad.addColorStop(1, `rgb(${clampByte(rCol * 1.16 + 5)},${clampByte(gCol * 1.15 + 6)},${clampByte(bCol * 1.08 + 3)})`);
  ctx.fillStyle = grad;
  ctx.fill();

  // Delicate central leaf midrib vein
  ctx.strokeStyle = `rgba(${clampByte(rCol * 1.25 + 14)},${clampByte(gCol * 1.22 + 16)},${clampByte(bCol * 1.15 + 8)},0.45)`;
  ctx.lineWidth = Math.max(1, width * 0.06);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + dx * len * 0.9, y + dy * len * 0.9);
  ctx.stroke();
}

export function createAlpineFoliageClusterTexture(
  renderer: THREE.WebGLRenderer,
  kind: AlpineFoliageClusterKind
): THREE.Texture {
  const size = kind === 'flower_buttercup' ? 256 : 512;
  const [canvas, ctx] = createCanvas(size);
  ctx.clearRect(0, 0, size, size);

  const seedMap: Record<AlpineFoliageClusterKind, number> = {
    shrub: 31091,
    berry_leaf: 42017,
    herb_sage: 47513,
    flower_daisy: 53029,
    flower_lupine: 64037,
    flower_buttercup: 75043,
    grass_blade: 86009,
    meadow_turf: 89023,
    reed_blade: 97001,
  };
  const rng = mulberry32(seedMap[kind]);

  if (kind === 'herb_sage') {
    // Graceful multi-stemmed botanical Alpine Sage (Salvia) & Wild Yarrow with crisp serrated veined leaves!
    const cx = size * 0.5;
    const baseY = size * 0.97;
    const stems: Array<{ x0: number; y0: number; x1: number; y1: number; ang: number; len: number; shade: number }> = [];

    // 6 curving slender woody-sage stems fanning organically from earthy root collar
    const stemCount = 6;
    for (let s = 0; s < stemCount; s++) {
      const frac = (s + 0.5) / stemCount - 0.5;
      const ang = -Math.PI * 0.5 + frac * 1.32 + (rng() - 0.5) * 0.18;
      const len = size * (0.54 + (1 - Math.abs(frac) * 1.45) * 0.28 + rng() * 0.08);
      const x0 = cx + frac * 44 + (rng() - 0.5) * 10;
      const y0 = baseY - rng() * 10;
      const x1 = x0 + Math.cos(ang) * len;
      const y1 = y0 + Math.sin(ang) * len;
      const shade = 0.82 + (1 - Math.abs(frac) * 1.2) * 0.26;

      // Curved sage-green stem
      const mx = (x0 + x1) * 0.5 + frac * 26;
      const my = (y0 + y1) * 0.5 - 16;
      ctx.strokeStyle = `rgb(${clampByte(74 * shade)},${clampByte(96 * shade)},${clampByte(58 * shade)})`;
      ctx.lineWidth = 3.0 + (1 - Math.abs(frac)) * 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(mx, my, x1, y1);
      ctx.stroke();

      stems.push({ x0, y0, x1, y1, ang, len, shade });

      // Paired crisp serrated veined alpine sage leaves along each curved stem
      const leafNodes = 4 + (s % 2);
      for (let n = 0; n < leafNodes; n++) {
        const t = 0.16 + (n / leafNodes) * 0.74;
        const omt = 1 - t;
        const lx = omt * omt * x0 + 2 * omt * t * mx + t * t * x1;
        const ly = omt * omt * y0 + 2 * omt * t * my + t * t * y1;
        const tAng = Math.atan2(
          2 * omt * (my - y0) + 2 * t * (y1 - my),
          2 * omt * (mx - x0) + 2 * t * (x1 - mx)
        );

        for (const side of [-1, 1]) {
          const lAng = tAng + side * (0.78 + (1 - t) * 0.42 + (rng() - 0.5) * 0.14);
          const lLen = (64 - t * 26 + (1 - Math.abs(frac)) * 14) * (0.86 + rng() * 0.22);
          const lW = lLen * 0.42;
          const sun = shade * (0.78 + t * 0.30 + (side === 1 ? 0.08 : 0));

          // Natural silvery-olive alpine sage leaf (calibrated sRGB for linear PBR — crisp veins, NEVER black!)
          const rC = 58 + sun * 42;
          const gC = 84 + sun * 52;
          const bC = 52 + sun * 36;
          drawSerratedAlpineLeaf(ctx, lx, ly, lAng, lLen, lW, rC, gC, bC, 6);

          // Fine branching lateral botanical leaf veins for crisp close-up realism!
          const dx = Math.cos(lAng);
          const dy = Math.sin(lAng);
          const px = -dy;
          const py = dx;
          ctx.strokeStyle = `rgba(${clampByte(rC * 1.26 + 18)},${clampByte(gC * 1.22 + 20)},${clampByte(bC * 1.16 + 12)},0.54)`;
          ctx.lineWidth = 1.15;
          for (let v = 1; v <= 3; v++) {
            const vt = v / 4.2;
            const vx = lx + dx * lLen * vt;
            const vy = ly + dy * lLen * vt;
            const vLen = lW * (0.38 - Math.abs(vt - 0.45) * 0.45);
            for (const vs of [-1, 1]) {
              ctx.beginPath();
              ctx.moveTo(vx, vy);
              ctx.lineTo(vx + dx * vLen * 0.65 + px * vs * vLen * 0.75, vy + dy * vLen * 0.65 + py * vs * vLen * 0.75);
              ctx.stroke();
            }
          }
        }
      }

      // Delicate muted cream-ivory yarrow flower umbels on 3 of the taller stems
      if (s === 1 || s === 2 || s === 4) {
        const umbelR = 22 + rng() * 14;
        const florets = 11;
        for (let fl = 0; fl < florets; fl++) {
          const fa = (fl / florets) * Math.PI * 2 + rng() * 0.35;
          const fd = Math.sqrt(fl / florets) * umbelR;
          const fx = x1 + Math.cos(fa) * fd;
          const fy = y1 + Math.sin(fa) * fd * 0.72;
          const fr = 3.2 + rng() * 2.4;
          const sh = 0.86 + rng() * 0.20;
          ctx.fillStyle = `rgb(${clampByte(204 * sh)},${clampByte(198 * sh)},${clampByte(168 * sh)})`;
          ctx.beginPath();
          ctx.arc(fx, fy, fr, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = `rgb(${clampByte(152 * sh)},${clampByte(146 * sh)},${clampByte(108 * sh)})`;
          ctx.beginPath();
          ctx.arc(fx, fy, fr * 0.38, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Subtle earthy root grounding collar along bottom edge
    const rootGrad = ctx.createLinearGradient(0, size * 0.80, 0, size);
    rootGrad.addColorStop(0, 'rgba(42, 48, 30, 0)');
    rootGrad.addColorStop(1, 'rgba(38, 44, 26, 0.56)');
    ctx.fillStyle = rootGrad;
    ctx.fillRect(0, size * 0.80, size, size * 0.22);
  } else if (kind === 'shrub' || kind === 'berry_leaf') {
    // Delicate organic feathery alpine blueberry / bilberry sprigs (airy, soft silhouette, tiny matte berries!)
    const hasBerries = kind === 'berry_leaf';
    const cx = size * 0.5;
    const baseY = size * 0.96;
    const stemCount = hasBerries ? 6 : 5;

    const stems: Array<{ x0: number; y0: number; x1: number; y1: number; ang: number; len: number; shade: number }> = [];
    for (let s = 0; s < stemCount; s++) {
      const frac = (s + 0.5) / stemCount - 0.5;
      const ang = -Math.PI * 0.5 + frac * 1.44 + (rng() - 0.5) * 0.24;
      const len = size * (0.50 + (1 - Math.abs(frac) * 1.4) * 0.24 + rng() * 0.12);
      const x0 = cx + (rng() - 0.5) * 24;
      const y0 = baseY - rng() * 12;
      const x1 = x0 + Math.cos(ang) * len;
      const y1 = y0 + Math.sin(ang) * len;
      const shade = 0.78 + (1 - Math.abs(frac) * 1.3) * 0.28;

      ctx.strokeStyle = `rgb(${clampByte(78 * shade)},${clampByte(62 * shade)},${clampByte(44 * shade)})`;
      ctx.lineWidth = 2.4 + (1 - Math.abs(frac)) * 1.1;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      const mx = (x0 + x1) * 0.5 + (rng() - 0.5) * 34;
      const my = (y0 + y1) * 0.5 - 14;
      ctx.quadraticCurveTo(mx, my, x1, y1);
      ctx.stroke();

      stems.push({ x0, y0, x1, y1, ang, len, shade });

      for (let f = 0; f < 2; f++) {
        const ft = 0.34 + f * 0.34 + (rng() - 0.5) * 0.08;
        const fx = lerp(x0, x1, ft);
        const fy = lerp(y0, y1, ft);
        const fAng = ang + (f === 0 ? -0.62 : 0.62) + (rng() - 0.5) * 0.22;
        const fLen = len * (0.30 + rng() * 0.16);
        const fx2 = fx + Math.cos(fAng) * fLen;
        const fy2 = fy + Math.sin(fAng) * fLen;
        ctx.strokeStyle = `rgb(${clampByte(84 * shade)},${clampByte(68 * shade)},${clampByte(48 * shade)})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(fx, fy);
        ctx.lineTo(fx2, fy2);
        ctx.stroke();
        stems.push({ x0: fx, y0: fy, x1: fx2, y1: fy2, ang: fAng, len: fLen, shade: shade * 0.94 });
      }
    }

    // Delicate small feathery alpine bilberry leaves with natural open sky gaps between sprigs
    for (let pass = 0; pass < 2; pass++) {
      const isFront = pass === 1;
      for (const st of stems) {
        const nodes = Math.max(4, Math.floor(st.len / 26));
        for (let i = 1; i <= nodes; i++) {
          const t = (i / nodes) * 0.92 + 0.05;
          const lx = lerp(st.x0, st.x1, t);
          const ly = lerp(st.y0, st.y1, t);
          for (let side = -1; side <= 1; side += 2) {
            if (!isFront && rng() > 0.62) continue;
            const leafAng = st.ang + side * (0.68 + rng() * 0.54);
            const leafLen = (23 + rng() * 18) * (1 - t * 0.22) * (isFront ? 1.0 : 0.92);
            const leafW = leafLen * 0.56;
            const sun = (isFront ? 0.92 : 0.66) * st.shade * (0.80 + t * 0.24 + rng() * 0.16);

            // Deep natural matte forest olive-green (calibrated sRGB — lush, NOT pitch black!)
            const rC = hasBerries ? 48 + sun * 42 : 44 + sun * 40;
            const gC = hasBerries ? 82 + sun * 54 : 78 + sun * 52;
            const bC = hasBerries ? 42 + sun * 30 : 38 + sun * 28;
            drawSerratedAlpineLeaf(ctx, lx, ly, leafAng, leafLen, leafW, rC, gC, bC, 4);
          }
        }
      }
    }

    // Tiny tucked matte dark-crimson lingonberries & dusty matte dark-indigo blueberries (ZERO glowing red beads!)
    if (hasBerries) {
      const clusterCount = 5;
      for (let c = 0; c < clusterCount; c++) {
        const st = stems[Math.floor(rng() * stems.length)];
        const t = 0.34 + rng() * 0.44;
        const bx = lerp(st.x0, st.x1, t) + (rng() - 0.5) * 14;
        const by = lerp(st.y0, st.y1, t) + (rng() - 0.5) * 10;
        const isBlueberry = c % 3 === 0;
        const berriesInCluster = 3 + Math.floor(rng() * 3);
        for (let b = 0; b < berriesInCluster; b++) {
          const ang = (b / berriesInCluster) * Math.PI * 2 + rng() * 0.5;
          const dist = 3 + rng() * 11;
          const px = bx + Math.cos(ang) * dist;
          const py = by + Math.sin(ang) * dist;
          const rad = 3.8 + rng() * 2.2;

          const grad = ctx.createRadialGradient(px - rad * 0.2, py - rad * 0.2, rad * 0.1, px, py, rad);
          if (isBlueberry) {
            grad.addColorStop(0, '#4c567a');
            grad.addColorStop(0.65, '#2e3558');
            grad.addColorStop(1, '#181d36');
          } else {
            grad.addColorStop(0, '#9c2e3c');
            grad.addColorStop(0.64, '#6e1c28');
            grad.addColorStop(1, '#420e16');
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(px, py, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  } else if (kind === 'flower_daisy') {
    // Delicate cream-white alpine mountain daisies with warm golden centers & fine green stems
    const blooms = [
      { x: size * 0.5, y: size * 0.23, stemX: size * 0.48, stemY: size * 0.96, r: 62, shade: 1.0 },
      { x: size * 0.26, y: size * 0.44, stemX: size * 0.46, stemY: size * 0.96, r: 48, shade: 0.92 },
      { x: size * 0.74, y: size * 0.39, stemX: size * 0.54, stemY: size * 0.96, r: 52, shade: 0.95 },
      { x: size * 0.38, y: size * 0.62, stemX: size * 0.48, stemY: size * 0.96, r: 38, shade: 0.86 },
    ];

    for (const bl of blooms) {
      const ctrlX = (bl.stemX + bl.x) * 0.5 + (bl.x < size * 0.5 ? 14 : -14);
      const ctrlY = (bl.stemY + bl.y) * 0.5;
      ctx.strokeStyle = `rgb(${clampByte(54 * bl.shade)},${clampByte(84 * bl.shade)},${clampByte(38 * bl.shade)})`;
      ctx.lineWidth = 3.8;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bl.stemX, bl.stemY);
      ctx.quadraticCurveTo(ctrlX, ctrlY, bl.x, bl.y + bl.r * 0.15);
      ctx.stroke();

      for (let l = 0; l < 3; l++) {
        const lt = 0.25 + l * 0.22;
        const lx = lerp(bl.stemX, bl.x, lt);
        const ly = lerp(bl.stemY, bl.y, lt);
        const side = l % 2 === 0 ? -1 : 1;
        drawSerratedAlpineLeaf(ctx, lx, ly, -Math.PI * 0.5 + side * 0.9, 40 - l * 8, 11, 42, 76, 34, 4);
      }

      const petals = 14;
      for (let p = 0; p < petals; p++) {
        const pa = (p / petals) * Math.PI * 2 + (rng() - 0.5) * 0.08;
        const pLen = bl.r * (0.86 + rng() * 0.16);
        const pW = bl.r * 0.27;
        const ca = Math.cos(pa);
        const sa = Math.sin(pa) * 0.86;

        ctx.save();
        ctx.translate(bl.x, bl.y);
        ctx.rotate(Math.atan2(sa, ca));
        const pGrad = ctx.createLinearGradient(bl.r * 0.22, 0, pLen, 0);
        const wh = bl.shade;
        pGrad.addColorStop(0, `rgb(${clampByte(214 * wh)},${clampByte(210 * wh)},${clampByte(192 * wh)})`);
        pGrad.addColorStop(0.55, `rgb(${clampByte(242 * wh)},${clampByte(239 * wh)},${clampByte(230 * wh)})`);
        pGrad.addColorStop(1, `rgb(${clampByte(248 * wh)},${clampByte(246 * wh)},${clampByte(240 * wh)})`);
        ctx.fillStyle = pGrad;
        ctx.beginPath();
        ctx.ellipse(pLen * 0.62, 0, pLen * 0.42, pW * 0.46, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const cGrad = ctx.createRadialGradient(bl.x - bl.r * 0.06, bl.y - bl.r * 0.06, bl.r * 0.05, bl.x, bl.y, bl.r * 0.34);
      cGrad.addColorStop(0, '#e6b842');
      cGrad.addColorStop(0.6, '#c99228');
      cGrad.addColorStop(1, '#8a5c14');
      ctx.fillStyle = cGrad;
      ctx.beginPath();
      ctx.ellipse(bl.x, bl.y, bl.r * 0.32, bl.r * 0.28, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'flower_lupine') {
    // Natural delicate Alpine Lupine (Lupinus alpinus): palmate leaves + graceful tiered lavender-periwinkle spire
    const stalks = [
      { x: size * 0.5, topY: size * 0.07, baseY: size * 0.97, bend: -10, spikeLen: size * 0.56, shade: 1.0 },
      { x: size * 0.32, topY: size * 0.25, baseY: size * 0.97, bend: -24, spikeLen: size * 0.42, shade: 0.88 },
      { x: size * 0.68, topY: size * 0.22, baseY: size * 0.97, bend: 22, spikeLen: size * 0.44, shade: 0.92 },
    ];

    for (const st of stalks) {
      ctx.strokeStyle = `rgb(${clampByte(54 * st.shade)},${clampByte(86 * st.shade)},${clampByte(40 * st.shade)})`;
      ctx.lineWidth = 4.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(st.x, st.baseY);
      ctx.quadraticCurveTo(st.x + st.bend * 0.4, (st.baseY + st.topY) * 0.5, st.x + st.bend, st.topY);
      ctx.stroke();

      const leafY = st.baseY - (st.baseY - st.topY) * 0.28;
      const leafX = st.x + st.bend * 0.3;
      for (let lf = 0; lf < 2; lf++) {
        const lcx = leafX + (lf === 0 ? -42 : 42);
        const lcy = leafY + (lf === 0 ? 14 : -10);
        ctx.strokeStyle = `rgb(${clampByte(58 * st.shade)},${clampByte(92 * st.shade)},${clampByte(42 * st.shade)})`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(leafX, leafY + 12);
        ctx.lineTo(lcx, lcy);
        ctx.stroke();
        const leaflets = 6;
        for (let f = 0; f < leaflets; f++) {
          const la = -Math.PI * 0.5 + (f / (leaflets - 1) - 0.5) * 2.4;
          drawSerratedAlpineLeaf(ctx, lcx, lcy, la, 34, 10, 40 * st.shade, 78 * st.shade, 34 * st.shade, 2);
        }
      }

      const tiers = 13;
      for (let t = tiers - 1; t >= 0; t--) {
        const frac = t / (tiers - 1);
        const fy = st.topY + frac * st.spikeLen;
        const fx = st.x + st.bend * (1 - frac * 0.45);
        const spread = (8 + frac * 26) * st.shade;
        const r = clampByte(lerp(212, 102, frac) * st.shade);
        const g = clampByte(lerp(200, 88, frac) * st.shade);
        const b = clampByte(lerp(222, 162, frac) * st.shade);

        for (let side = -1; side <= 1; side += 2) {
          for (let k = 0; k < 2; k++) {
            const px = fx + side * spread * (0.35 + k * 0.58) + (rng() - 0.5) * 4;
            const py = fy + k * 4 + (rng() - 0.5) * 3;
            const fw = (7.5 + frac * 6.5) * st.shade;
            const fh = (6.2 + frac * 4.8) * st.shade;

            const fGrad = ctx.createRadialGradient(px, py - 2, 1, px, py, fw);
            fGrad.addColorStop(0, `rgb(${clampByte(r * 1.14 + 10)},${clampByte(g * 1.12 + 10)},${clampByte(b * 1.08 + 8)})`);
            fGrad.addColorStop(1, `rgb(${clampByte(r * 0.82)},${clampByte(g * 0.80)},${clampByte(b * 0.86)})`);
            ctx.fillStyle = fGrad;
            ctx.beginPath();
            ctx.ellipse(px, py, fw, fh, side * 0.35, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
  } else if (kind === 'flower_buttercup') {
    // Delicate alpine meadow buttercups / mountain arnica accents (natural satin yellow — ZERO glow!)
    const blooms = [
      { x: size * 0.5, y: size * 0.32, r: 32, stemX: size * 0.48, shade: 1.0 },
      { x: size * 0.28, y: size * 0.56, r: 24, stemX: size * 0.44, shade: 0.9 },
      { x: size * 0.74, y: size * 0.48, r: 26, stemX: size * 0.56, shade: 0.94 },
    ];
    for (const bl of blooms) {
      ctx.strokeStyle = `rgb(${clampByte(48 * bl.shade)},${clampByte(80 * bl.shade)},${clampByte(34 * bl.shade)})`;
      ctx.lineWidth = 3.0;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(bl.stemX, size * 0.97);
      ctx.quadraticCurveTo((bl.stemX + bl.x) * 0.5, size * 0.65, bl.x, bl.y);
      ctx.stroke();

      for (let p = 0; p < 5; p++) {
        const pa = (p / 5) * Math.PI * 2 + 0.3;
        ctx.save();
        ctx.translate(bl.x, bl.y);
        ctx.rotate(pa);
        const grad = ctx.createLinearGradient(0, 0, bl.r, 0);
        grad.addColorStop(0, '#d8a228');
        grad.addColorStop(0.6, '#ead058');
        grad.addColorStop(1, '#f2de7a');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.ellipse(bl.r * 0.55, 0, bl.r * 0.46, bl.r * 0.32, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = '#b87c18';
      ctx.beginPath();
      ctx.arc(bl.x, bl.y, bl.r * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (kind === 'grass_blade') {
    // Fine, lush, velvety Alpine Meadow Grass tuft cutout (116 slender gracefully curved multi-blade alpine grasses!)
    // Calibrated in sRGB so linear PBR harmonizes organically with TerrainSystem meadow:
    // soft mossy root [74, 88, 56] -> natural olive-sage meadow [108, 132, 76] -> muted warm sunlit tips [144, 158, 98]
    const blades = 116;
    for (let i = 0; i < blades; i++) {
      const depth = i / blades;
      const rootX = size * 0.04 + rng() * size * 0.92;
      const rootY = size * 0.992;
      const centerBias = 1.0 - Math.abs(rootX - size * 0.5) / (size * 0.56);
      const bladeH = size * (0.32 + centerBias * 0.30 + Math.pow(rng(), 0.75) * 0.34);
      const lean = (rootX - size * 0.5) * 1.18 + (rng() - 0.5) * 96;
      const width = 2.2 + rng() * 2.2;
      const isDryTip = rng() < 0.16;

      const tipX = Math.max(8, Math.min(size - 8, rootX + lean));
      const tipY = Math.max(8, rootY - bladeH);
      const ctrlX = rootX + lean * 0.34;
      const ctrlY = rootY - bladeH * 0.58;

      const grad = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
      if (isDryTip) {
        // Gentle sunlit dry alpine meadow straw-olive blade tips
        grad.addColorStop(0.0, '#4a5636');
        grad.addColorStop(0.36, '#7e8652');
        grad.addColorStop(0.76, '#a8a46c');
        grad.addColorStop(1.0, '#bab478');
      } else {
        const shade = 0.88 + depth * 0.22;
        // Soft mossy root -> natural alpine olive-sage -> muted warm sunlit olive-green tip (ZERO neon lime!)
        grad.addColorStop(0.0, `rgb(${clampByte(74 * shade)},${clampByte(88 * shade)},${clampByte(56 * shade)})`);
        grad.addColorStop(0.30, `rgb(${clampByte(106 * shade)},${clampByte(130 * shade)},${clampByte(74 * shade)})`);
        grad.addColorStop(0.68, `rgb(${clampByte(124 * shade)},${clampByte(148 * shade)},${clampByte(84 * shade)})`);
        grad.addColorStop(0.92, `rgb(${clampByte(144 * shade)},${clampByte(158 * shade)},${clampByte(98 * shade)})`);
        grad.addColorStop(1.0, `rgb(${clampByte(152 * shade)},${clampByte(164 * shade)},${clampByte(106 * shade)})`);
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(rootX - width * 0.52, rootY);
      ctx.quadraticCurveTo(ctrlX - width * 0.32, ctrlY, tipX, tipY);
      ctx.quadraticCurveTo(ctrlX + width * 0.32, ctrlY, rootX + width * 0.52, rootY);
      ctx.closePath();
      ctx.fill();

      if (width > 3.2) {
        ctx.strokeStyle = 'rgba(162, 176, 112, 0.24)';
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(rootX, rootY);
        ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY);
        ctx.stroke();
      }
    }

    // Subtle mossy alpine root collar blending seamlessly into meadow soil
    const rootFade = ctx.createLinearGradient(0, size * 0.88, 0, size);
    rootFade.addColorStop(0, 'rgba(72, 86, 54, 0)');
    rootFade.addColorStop(1, 'rgba(72, 86, 54, 0.44)');
    ctx.fillStyle = rootFade;
    ctx.fillRect(0, size * 0.88, size, size * 0.12);
  } else if (kind === 'meadow_turf') {
    // Velvety Ground-Hugging Alpine Meadow Turf & Moss Cushion (512x512, radial feathered cutout!)
    // Seals ALL bare gray clay gaps across the hero 18m meadow carpet in `01`/`02`/`09`/`10` with lush green velvet!
    const cx = size * 0.5;
    const cy = size * 0.5;
    const maxR = size * 0.47;

    // 1. Soft velvety mossy-meadow cushion base (fades organically to 0 alpha before rim — ZERO hard circle!)
    const mossGrad = ctx.createRadialGradient(cx, cy, maxR * 0.08, cx, cy, maxR * 0.94);
    mossGrad.addColorStop(0.0, 'rgba(86, 118, 54, 0.86)');
    mossGrad.addColorStop(0.45, 'rgba(104, 138, 64, 0.72)');
    mossGrad.addColorStop(0.76, 'rgba(118, 148, 72, 0.34)');
    mossGrad.addColorStop(1.0, 'rgba(118, 148, 72, 0.0)');
    ctx.fillStyle = mossGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
    ctx.fill();

    // 2. 180 fine radiating curved alpine meadow micro-blades & moss sprigs radiating organically from center
    const sprigs = 180;
    for (let i = 0; i < sprigs; i++) {
      const ang = (i / sprigs) * Math.PI * 2 + (rng() - 0.5) * 0.22;
      const dist = Math.sqrt(rng()) * maxR * 0.84;
      const x0 = cx + Math.cos(ang) * dist;
      const y0 = cy + Math.sin(ang) * dist;
      const edgeFade = Math.max(0.12, 1.0 - Math.pow(dist / (maxR * 0.92), 1.75));
      const bAng = ang + (rng() - 0.5) * 1.15;
      const bLen = (28 + rng() * 52) * (0.65 + edgeFade * 0.55);
      const lean = (rng() - 0.5) * 24;
      const w = 3.0 + rng() * 3.4;
      const isGold = rng() < 0.22;

      const x1 = x0 + Math.cos(bAng) * bLen - Math.sin(bAng) * lean;
      const y1 = y0 + Math.sin(bAng) * bLen + Math.cos(bAng) * lean;
      if (x1 < 10 || x1 > size - 10 || y1 < 10 || y1 > size - 10) continue;

      const alpha = clampByte(255 * Math.min(1, edgeFade * 1.25));
      const grad = ctx.createLinearGradient(x0, y0, x1, y1);
      if (isGold) {
        grad.addColorStop(0, `rgba(96, 118, 54, ${alpha / 255})`);
        grad.addColorStop(0.6, `rgba(154, 164, 84, ${alpha / 255})`);
        grad.addColorStop(1, `rgba(184, 180, 106, ${(alpha / 255) * 0.85})`);
      } else {
        const sh = 0.86 + rng() * 0.24;
        grad.addColorStop(0, `rgba(${clampByte(78 * sh)}, ${clampByte(106 * sh)}, ${clampByte(50 * sh)}, ${alpha / 255})`);
        grad.addColorStop(0.55, `rgba(${clampByte(122 * sh)}, ${clampByte(156 * sh)}, ${clampByte(72 * sh)}, ${alpha / 255})`);
        grad.addColorStop(1, `rgba(${clampByte(162 * sh)}, ${clampByte(184 * sh)}, ${clampByte(96 * sh)}, ${(alpha / 255) * 0.88})`);
      }

      const nx = -Math.sin(bAng) * w * 0.5;
      const ny = Math.cos(bAng) * w * 0.5;
      const mx = (x0 + x1) * 0.5 - Math.sin(bAng) * lean * 0.45;
      const my = (y0 + y1) * 0.5 + Math.cos(bAng) * lean * 0.45;

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(x0 - nx, y0 - ny);
      ctx.quadraticCurveTo(mx - nx * 0.5, my - ny * 0.5, x1, y1);
      ctx.quadraticCurveTo(mx + nx * 0.5, my + ny * 0.5, x0 + nx, y0 + ny);
      ctx.closePath();
      ctx.fill();
    }

    // Guarantee silky radial alpha falloff to 0 near outer perimeter (ZERO hard circular disc edges!)
    const img = ctx.getImageData(0, 0, size, size);
    const d = img.data;
    const rInner = maxR * 0.68;
    const rOuter = maxR * 0.97;
    for (let py = 0; py < size; py++) {
      const dy = py - cy;
      for (let px = 0; px < size; px++) {
        const dx = px - cx;
        const dist = Math.hypot(dx, dy);
        if (dist >= rOuter) {
          d[(py * size + px) * 4 + 3] = 0;
        } else if (dist > rInner) {
          const t = 1.0 - (dist - rInner) / (rOuter - rInner);
          const smooth = t * t * (3.0 - 2.0 * t);
          const idx = (py * size + px) * 4 + 3;
          d[idx] = Math.floor(d[idx] * smooth);
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  } else {
    // reed_blade: Lush lakeshore reeds & sedge multi-blade clusters with dark wet roots, golden-green stalks & veins
    const blades = 13;
    for (let i = 0; i < blades; i++) {
      const frac = (i + 0.5) / blades - 0.5;
      const rootX = size * 0.5 + frac * size * 0.48;
      const rootY = size * 0.995;
      const bladeH = size * (0.60 + rng() * 0.37 - Math.abs(frac) * 0.16);
      const lean = frac * size * 0.78 + (rng() - 0.5) * 54;
      const width = 13 + rng() * 10;
      const isGolden = rng() < 0.30;

      const tipX = rootX + lean;
      const tipY = rootY - bladeH;
      const ctrlX = rootX + lean * 0.28;
      const ctrlY = rootY - bladeH * 0.62;

      const grad = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
      // Dark wet mud-olive root -> rich marsh green -> golden-green stalk & sunlit straw edge (sRGB calibrated!)
      grad.addColorStop(0.0, '#262f1d');
      if (isGolden) {
        grad.addColorStop(0.34, '#586434');
        grad.addColorStop(0.72, '#959658');
        grad.addColorStop(1.0, '#bab074');
      } else {
        const sh = 0.86 + rng() * 0.22;
        grad.addColorStop(0.32, `rgb(${clampByte(64 * sh)},${clampByte(88 * sh)},${clampByte(44 * sh)})`);
        grad.addColorStop(0.68, `rgb(${clampByte(106 * sh)},${clampByte(132 * sh)},${clampByte(68 * sh)})`);
        grad.addColorStop(0.92, `rgb(${clampByte(146 * sh)},${clampByte(154 * sh)},${clampByte(86 * sh)})`);
        grad.addColorStop(1.0, `rgb(${clampByte(168 * sh)},${clampByte(162 * sh)},${clampByte(104 * sh)})`);
      }

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(rootX - width * 0.5, rootY);
      ctx.quadraticCurveTo(ctrlX - width * 0.40, ctrlY, tipX, tipY);
      ctx.quadraticCurveTo(ctrlX + width * 0.40, ctrlY, rootX + width * 0.5, rootY);
      ctx.closePath();
      ctx.fill();

      // Crisp parallel longitudinal botanical veins
      for (let v = -1; v <= 1; v++) {
        ctx.strokeStyle = v === 0 ? 'rgba(176, 190, 118, 0.36)' : 'rgba(42, 54, 28, 0.34)';
        ctx.lineWidth = v === 0 ? 1.5 : 0.9;
        ctx.beginPath();
        ctx.moveTo(rootX + v * width * 0.22, rootY);
        ctx.quadraticCurveTo(ctrlX + v * width * 0.18, ctrlY, tipX, tipY + 8);
        ctx.stroke();
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  return configureTexture(tex, renderer, { srgb: true, clamp: true, anisotropy: 8 });
}

/**
 * Lush seamless Alpine Meadow Ground PBR texture set (512x512) matching calibrated emerald-olive meadow grass.
 */
export function createAlpineGrassGroundPbr(renderer: THREE.WebGLRenderer): PbrTextureSet {
  return createProceduralPbrSet('grass', renderer);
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
  const size = 256;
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
  const size = 256;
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
  const size = 256;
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

      // Warm sun-tanned oiled chestnut expedition leather (calibrated to stay rich & readable under PBR)
      const r = 0.39 + patina * 0.14 + scuff * 0.12 - (1 - pebble) * 0.05 - crease * 0.04;
      const g = 0.25 + patina * 0.11 + scuff * 0.09 - (1 - pebble) * 0.04 - crease * 0.03;
      const b = 0.15 + patina * 0.07 + scuff * 0.06 - (1 - pebble) * 0.03 - crease * 0.02;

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
  const size = 256;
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

      // Rugged alpine expedition warm oatmeal-slate woven canvas
      const base = 0.44 + weaveH * 0.14 + slub * 0.09 + twill;
      albedo[p4] = clampByte(base * 242);
      albedo[p4 + 1] = clampByte(base * 236);
      albedo[p4 + 2] = clampByte(base * 220);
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
