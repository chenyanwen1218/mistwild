import type { GameSnapshot, PlacedStructure, Vec3 } from '../types/game';
import { DEFAULT_LANDMARKS, WORLD_CONFIG } from '../types/game';

export interface MinimapRenderOptions {
  structures?: PlacedStructure[];
  playerPos?: Vec3;
  playerYaw?: number;
  playerWarmingByFire?: boolean;
  nearestFireDistance?: number;
}

type HeightSamplerFn = (x: number, z: number) => number;
type WaterLevelFn = (x: number, z: number) => number;

/**
 * Deterministic hash & smooth value noise fallback matching the 440m x 440m MISTWILD alpine valley.
 * Used immediately on construction and seamlessly replaced when TerrainSystem supplies getHeight(x, z).
 */
function hash2(ix: number, iz: number): number {
  const n = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothNoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * (smoothNoise(x * freq, z * freq) * 2 - 1);
    freq *= 2.04;
    amp *= 0.5;
  }
  return value;
}

function distToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number
): number {
  const vx = bx - ax;
  const vz = bz - az;
  const wx = px - ax;
  const wz = pz - az;
  const lenSq = vx * vx + vz * vz;
  const t = lenSq > 1e-6 ? Math.max(0, Math.min(1, (wx * vx + wz * vz) / lenSq)) : 0;
  const dx = px - (ax + vx * t);
  const dz = pz - (az + vz * t);
  return Math.hypot(dx, dz);
}

/** Winding creek control points from CREEK_START to CREEK_END */
const CREEK_POINTS: ReadonlyArray<{ x: number; z: number }> = [
  { x: WORLD_CONFIG.CREEK_START.x, z: WORLD_CONFIG.CREEK_START.z },
  { x: -22, z: -96 },
  { x: -34, z: -76 },
  { x: -14, z: -56 },
  { x: -10, z: -45 },
  { x: WORLD_CONFIG.CREEK_END.x, z: WORLD_CONFIG.CREEK_END.z },
];

function distToCreek(x: number, z: number): number {
  let best = 1e9;
  for (let i = 0; i < CREEK_POINTS.length - 1; i++) {
    const a = CREEK_POINTS[i];
    const b = CREEK_POINTS[i + 1];
    const d = distToSegment(x, z, a.x, a.z, b.x, b.z);
    if (d < best) best = d;
  }
  return best;
}

function lakeNormalizedDist(x: number, z: number): number {
  const dx = (x - WORLD_CONFIG.LAKE_CENTER.x) / WORLD_CONFIG.LAKE_RADIUS_X;
  const dz = (z - WORLD_CONFIG.LAKE_CENTER.z) / WORLD_CONFIG.LAKE_RADIUS_Z;
  const angle = Math.atan2(dz, dx);
  const warp =
    1.0 +
    0.14 * Math.sin(angle * 3 + 0.6) +
    0.09 * Math.cos(angle * 5 - 1.1) +
    0.05 * Math.sin(angle * 7 + 2.4);
  return Math.hypot(dx, dz) / warp;
}

export function estimateValleyHeight(x: number, z: number): number {
  const baseNoise = fbm(x * 0.014 + 3.1, z * 0.014 - 2.4, 4) * 6.5;
  const detailNoise = fbm(x * 0.045 - 1.7, z * 0.045 + 4.2, 2) * 1.4;

  // Surrounding alpine valley rim rising smoothly outside radius ~115m toward 220m
  const radial = Math.hypot(x * 0.96, z * 0.96);
  const rim = Math.max(0, (radial - 112) / 108);
  const rimRise = Math.pow(Math.min(1.35, rim), 1.65) * 56 * (0.78 + 0.32 * fbm(x * 0.018, z * 0.018, 3));

  let h = 5.2 + baseNoise + detailNoise + rimRise;

  // Spawn southern bluff (~6.5m at -14, 38)
  const spawnD = Math.hypot(x - WORLD_CONFIG.SPAWN_POS.x, z - WORLD_CONFIG.SPAWN_POS.z);
  const spawnMask = Math.exp(-(spawnD * spawnD) / (34 * 34));
  h = h * (1 - spawnMask * 0.55) + 6.5 * (spawnMask * 0.55);

  // Frostspire Summit peak (~34m at -64, -78)
  const summitD = Math.hypot(x + 64, z + 78);
  const summitPeak = Math.exp(-(summitD * summitD) / (44 * 44)) * 28.5;
  const summitRidge = Math.exp(-(summitD * summitD) / (92 * 92)) * 8.0;
  h += summitPeak + summitRidge;

  // Standing Stones western hollow (~9.5m at -58, -20)
  const hollowD = Math.hypot(x + 58, z + 20);
  const hollowMask = Math.exp(-(hollowD * hollowD) / (28 * 28));
  h = h * (1 - hollowMask * 0.5) + 9.5 * (hollowMask * 0.5);

  // Abandoned Surveyor Camp eastern terrace (~3.5m at 34, -38)
  const campD = Math.hypot(x - 34, z + 38);
  const campMask = Math.exp(-(campD * campD) / (26 * 26));
  h = h * (1 - campMask * 0.55) + 3.5 * (campMask * 0.55);

  // Mirrorwater Tarn glacial lake basin (down to -4.5m)
  const ld = lakeNormalizedDist(x, z);
  if (ld < 1.38) {
    const basinBlend = Math.max(0, Math.min(1, (1.32 - ld) / 0.45));
    const smoothBlend = basinBlend * basinBlend * (3 - 2 * basinBlend);
    const lakeFloor = -4.5 + Math.pow(Math.min(1, ld), 2.1) * 4.5 + detailNoise * 0.25;
    h = h * (1 - smoothBlend) + lakeFloor * smoothBlend;
  }

  // Winding mountain creek carved from CREEK_START to CREEK_END
  const cd = distToCreek(x, z);
  if (cd < 12 && z > -126 && z < -32) {
    const t = Math.max(0, Math.min(1, (z - WORLD_CONFIG.CREEK_START.z) / (WORLD_CONFIG.CREEK_END.z - WORLD_CONFIG.CREEK_START.z)));
    const creekBed = 18.5 * Math.pow(1 - t, 1.35) + 0.4 - 0.35;
    const creekMask = Math.exp(-(cd * cd) / (3.4 * 3.4));
    const valleyMask = Math.exp(-(cd * cd) / (11 * 11)) * 0.45;
    h = h * (1 - valleyMask) + Math.min(h, creekBed + 1.4) * valleyMask;
    h = h * (1 - creekMask * 0.92) + creekBed * (creekMask * 0.92);
  }

  return h;
}

export class MinimapRenderer {
  private heightSampler: HeightSamplerFn;
  private waterLevelSampler: WaterLevelFn | null = null;
  private cachedBaseCanvas: HTMLCanvasElement | null = null;
  private cachedBaseKey = '';
  private cachedGrid: Float32Array | null = null;
  private cachedWaterMask: Float32Array | null = null;
  private readonly sampleGridRes = 160;

  constructor() {
    this.heightSampler = estimateValleyHeight;
  }

  /**
   * Connect the real 3D TerrainSystem heightfield (and optional water level sampler)
   * so topographic contours and shorelines align 1:1 with the playable 3D world.
   */
  setHeightSampler(sampler: HeightSamplerFn, waterLevelSampler?: WaterLevelFn): void {
    this.heightSampler = sampler;
    this.waterLevelSampler = waterLevelSampler ?? null;
    this.invalidateCache();
  }

  invalidateCache(): void {
    this.cachedBaseCanvas = null;
    this.cachedBaseKey = '';
    this.cachedGrid = null;
    this.cachedWaterMask = null;
  }

  sampleHeightAt(x: number, z: number): number {
    return this.heightSampler(x, z);
  }

  /**
   * Renders the complete 440m x 440m dark pine-parchment topographic expedition map
   * with elevation contours, Mirrorwater Tarn, winding mountain creek, forest hints,
   * 5 landmark markers, built campfires/shelters/cairns, and rotating player heading arrow.
   */
  render(
    canvas: HTMLCanvasElement,
    snapshot: GameSnapshot,
    options?: MinimapRenderOptions
  ): void {
    if (!canvas) return;
    if (canvas.width < 16) canvas.width = 160;
    if (canvas.height < 16) canvas.height = 160;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const w = canvas.width;
    const h = canvas.height;
    const minDim = Math.min(w, h);
    const isCompact = minDim < 220;
    const margin = Math.max(6, Math.round(minDim * (isCompact ? 0.065 : 0.05)));
    const mapW = w - margin * 2;
    const mapH = h - margin * 2;

    const toX = (wx: number) => margin + ((wx + WORLD_CONFIG.HALF_SIZE) / WORLD_CONFIG.SIZE) * mapW;
    const toY = (wz: number) => margin + ((wz + WORLD_CONFIG.HALF_SIZE) / WORLD_CONFIG.SIZE) * mapH;

    // 1. Cartographic dark pine-parchment frame background
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // Deep pine-parchment outer border
    const bgGrad = ctx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, '#141e19');
    bgGrad.addColorStop(0.5, '#0f1714');
    bgGrad.addColorStop(1, '#131c18');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle outer hairline frame
    ctx.strokeStyle = 'rgba(218, 198, 162, 0.24)';
    ctx.lineWidth = Math.max(1, minDim / 240);
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

    // 2. Cached topographic base layer (contours, hillshading, lake, creek, forest texture)
    const baseCanvas = this.getOrBuildBaseLayer(mapW, mapH);
    ctx.drawImage(baseCanvas, margin, margin, mapW, mapH);

    // 3. Map neatline border & subtle coordinate grid ticks
    this.drawMapFrameAndGrid(ctx, w, h, margin, mapW, mapH, isCompact);

    // 4. Compass rose (North indicator) & scale bar
    this.drawCompassAndScale(ctx, w, h, margin, mapW, mapH, isCompact);

    // 5. Built structures (campfires, shelters, cairns)
    const playerPos = options?.playerPos ?? snapshot.player.position;
    const playerYaw = options?.playerYaw ?? snapshot.player.yaw;
    const structures =
      options?.structures ??
      (snapshot as GameSnapshot & { structures?: PlacedStructure[] }).structures ??
      [];

    this.drawStructures(
      ctx,
      structures,
      snapshot,
      toX,
      toY,
      minDim,
      playerPos,
      playerYaw,
      options?.playerWarmingByFire ?? snapshot.vitals.isWarmingByFire,
      options?.nearestFireDistance ?? snapshot.nearestFireDistance
    );

    // 6. Five landmarks (discovered = glowing amber diamond + Chinese name; undiscovered = subtle compass mark)
    const landmarks =
      snapshot.landmarks && snapshot.landmarks.length > 0 ? snapshot.landmarks : DEFAULT_LANDMARKS;
    this.drawLandmarks(
      ctx,
      landmarks,
      toX,
      toY,
      w,
      h,
      margin,
      isCompact,
      toX(snapshot.player.position.x),
      toY(snapshot.player.position.z)
    );

    // 7. Rotating player heading arrow + subtle FOV view cone
    this.drawPlayerMarker(ctx, playerPos, playerYaw, toX, toY, minDim);

    // 8. Subtle parchment vignette inside map frame
    const vig = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      minDim * 0.28,
      w * 0.5,
      h * 0.5,
      minDim * 0.72
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(6, 10, 8, 0.34)');
    ctx.fillStyle = vig;
    ctx.fillRect(margin, margin, mapW, mapH);

    ctx.restore();
  }

  private ensureSampleGrid(): { heights: Float32Array; water: Float32Array; res: number } {
    if (this.cachedGrid && this.cachedWaterMask) {
      return { heights: this.cachedGrid, water: this.cachedWaterMask, res: this.sampleGridRes };
    }
    const res = this.sampleGridRes;
    const heights = new Float32Array(res * res);
    const water = new Float32Array(res * res);

    const half = WORLD_CONFIG.HALF_SIZE;
    const size = WORLD_CONFIG.SIZE;

    for (let gz = 0; gz < res; gz++) {
      const wz = -half + ((gz + 0.5) / res) * size;
      for (let gx = 0; gx < res; gx++) {
        const wx = -half + ((gx + 0.5) / res) * size;
        const idx = gz * res + gx;
        const ht = this.heightSampler(wx, wz);
        heights[idx] = ht;

        let isWater = 0;
        if (this.waterLevelSampler) {
          const wl = this.waterLevelSampler(wx, wz);
          if (wl > -50 && ht < wl + 0.08) {
            isWater = Math.max(0.15, Math.min(1, (wl - ht) / 3.5 + 0.22));
          }
        } else {
          const ld = lakeNormalizedDist(wx, wz);
          const cd = distToCreek(wx, wz);
          const hasCustomHeight = this.heightSampler !== estimateValleyHeight;
          if (ht < WORLD_CONFIG.LAKE_LEVEL && (hasCustomHeight ? ld < 1.55 : ld < 1.15)) {
            isWater = Math.max(0.18, Math.min(1, (WORLD_CONFIG.LAKE_LEVEL - ht) / 4.2 + 0.24));
          } else if (cd < 2.1 && wz > -122 && wz < -36) {
            isWater = Math.max(0.25, 1 - cd / 2.4);
          }
        }
        water[idx] = isWater;
      }
    }

    this.cachedGrid = heights;
    this.cachedWaterMask = water;
    return { heights, water, res };
  }

  private getOrBuildBaseLayer(targetW: number, targetH: number): HTMLCanvasElement {
    // Build a crisp square 448x448 cartographic base once, scaled smoothly to fit any canvas aspect!
    const baseRes = 448;
    const key = `base_${baseRes}`;
    if (this.cachedBaseCanvas && this.cachedBaseKey === key) {
      return this.cachedBaseCanvas;
    }

    const base = document.createElement('canvas');
    base.width = baseRes;
    base.height = baseRes;
    const ctx = base.getContext('2d');
    if (!ctx) return base;

    const { heights, water, res } = this.ensureSampleGrid();
    const img = ctx.createImageData(baseRes, baseRes);
    const data = img.data;

    const sampleBilinear = (arr: Float32Array, u: number, v: number): number => {
      const fx = Math.max(0, Math.min(res - 1.001, u * (res - 1)));
      const fy = Math.max(0, Math.min(res - 1.001, v * (res - 1)));
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const x1 = Math.min(res - 1, x0 + 1);
      const y1 = Math.min(res - 1, y0 + 1);
      const tx = fx - x0;
      const ty = fy - y0;
      const a = arr[y0 * res + x0];
      const b = arr[y0 * res + x1];
      const c = arr[y1 * res + x0];
      const d = arr[y1 * res + x1];
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    };

    // First pass: build interpolated height array at baseRes for crisp gradients & contours
    const fullH = new Float32Array(baseRes * baseRes);
    const fullW = new Float32Array(baseRes * baseRes);
    for (let py = 0; py < baseRes; py++) {
      const v = py / (baseRes - 1);
      for (let px = 0; px < baseRes; px++) {
        const u = px / (baseRes - 1);
        const idx = py * baseRes + px;
        fullH[idx] = sampleBilinear(heights, u, v);
        fullW[idx] = sampleBilinear(water, u, v);
      }
    }

    // Second pass: hypsometric tint + NW hillshade + anti-aliased elevation contours + lake bathymetry
    const contourMinor = 4.5;
    const contourMajor = 15.0;
    const sunDx = -0.68; // light from NW (top-left)
    const sunDy = -0.73;

    for (let py = 0; py < baseRes; py++) {
      const pyUp = Math.max(0, py - 1);
      const pyDn = Math.min(baseRes - 1, py + 1);
      for (let px = 0; px < baseRes; px++) {
        const pxL = Math.max(0, px - 1);
        const pxR = Math.min(baseRes - 1, px + 1);
        const idx = py * baseRes + px;
        const elev = fullH[idx];
        const wMask = fullW[idx];

        // Local relief slope for hillshading & cliff contour damping
        const dHx = (fullH[py * baseRes + pxR] - fullH[py * baseRes + pxL]) * 0.5;
        const dHy = (fullH[pyDn * baseRes + px] - fullH[pyUp * baseRes + px]) * 0.5;
        const slopeMag = Math.hypot(dHx, dHy);

        let r: number;
        let g: number;
        let b: number;

        if (wMask > 0.08) {
          // Glacial Mirrorwater Tarn & mountain creek bathymetry (deep pine-teal cartographic ink)
          const depth = Math.max(0, Math.min(1, wMask));
          r = 28 * (1 - depth) + 11 * depth;
          g = 74 * (1 - depth) + 35 * depth;
          b = 90 * (1 - depth) + 48 * depth;

          // Bathymetric depth contour rings
          const bPhase = (depth * 5.0) % 1;
          const bLine = Math.pow(Math.abs(bPhase - 0.5) * 2, 5.0);
          r += bLine * 10;
          g += bLine * 18;
          b += bLine * 22;

          // Crisp glacial shoreline highlight
          if (wMask < 0.28) {
            const shore = 1 - (wMask - 0.08) / 0.2;
            r += shore * 68;
            g += shore * 84;
            b += shore * 92;
          }
        } else {
          // Hypsometric dark pine-parchment elevation ramp
          if (elev < 6) {
            const t = Math.max(0, elev / 6);
            r = 20 + t * 12;
            g = 33 + t * 14;
            b = 27 + t * 9;
          } else if (elev < 16) {
            const t = (elev - 6) / 10;
            r = 32 + t * 15;
            g = 47 + t * 11;
            b = 36 + t * 6;
          } else if (elev < 27) {
            const t = (elev - 16) / 11;
            r = 47 + t * 22;
            g = 58 + t * 16;
            b = 42 + t * 15;
          } else {
            const t = Math.min(1, (elev - 27) / 26);
            r = 69 + t * 54;
            g = 74 + t * 64;
            b = 57 + t * 73;
          }

          // Directional NW hillshading (tactile relief engraving)
          const nx = -dHx * 2.1;
          const ny = -dHy * 2.1;
          const nz = 1.0;
          const invLen = 1 / Math.hypot(nx, ny, nz);
          const shade = (nx * sunDx + ny * sunDy + nz * 0.85) * invLen;
          const relief = (shade - 0.72) * 42;
          r = Math.max(8, Math.min(235, r + relief));
          g = Math.max(12, Math.min(240, g + relief * 0.96));
          b = Math.max(10, Math.min(244, b + relief * 0.86));

          // Elevation contour bands (minor 4.5m & major 15m), damped slightly on vertical cliffs
          const cliffDamp = 1 / (1 + slopeMag * 1.15);
          const mDist = Math.abs(((elev % contourMinor) + contourMinor) % contourMinor - contourMinor * 0.5);
          const mThick = 0.22 + Math.min(0.35, slopeMag * 0.14);
          if (mDist < contourMinor * 0.5 - mThick) {
            const intensity = Math.max(0, 1 - (contourMinor * 0.5 - mThick - mDist) / 0.45) * cliffDamp;
            r += intensity * 34;
            g += intensity * 30;
            b += intensity * 22;
          }

          const majDist = Math.abs(((elev % contourMajor) + contourMajor) % contourMajor - contourMajor * 0.5);
          const majThick = 0.34 + Math.min(0.42, slopeMag * 0.16);
          if (majDist < contourMajor * 0.5 - majThick) {
            const intensity = Math.max(0, 1 - (contourMajor * 0.5 - majThick - majDist) / 0.55) * cliffDamp;
            r += intensity * 52;
            g += intensity * 44;
            b += intensity * 31;
          }

          // Subtle shoreline rim on land right next to water
          const nearWater =
            fullW[py * baseRes + pxL] > 0.12 ||
            fullW[py * baseRes + pxR] > 0.12 ||
            fullW[pyUp * baseRes + px] > 0.12 ||
            fullW[pyDn * baseRes + px] > 0.12;
          if (nearWater) {
            r += 44;
            g += 62;
            b += 72;
          }
        }

        // Subtle tactile paper/parchment grain
        const grain = (hash2(px * 0.73, py * 0.73) - 0.5) * 7.5;
        const o = idx * 4;
        data[o] = Math.max(0, Math.min(255, Math.round(r + grain)));
        data[o + 1] = Math.max(0, Math.min(255, Math.round(g + grain)));
        data[o + 2] = Math.max(0, Math.min(255, Math.round(b + grain * 0.9)));
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);

    // Vector overlays baked crisply into the base map:
    const half = WORLD_CONFIG.HALF_SIZE;
    const size = WORLD_CONFIG.SIZE;
    const bx = (wx: number) => ((wx + half) / size) * baseRes;
    const bz = (wz: number) => ((wz + half) / size) * baseRes;

    // Subtle 80m coordinate grid lines across the valley
    ctx.save();
    ctx.strokeStyle = 'rgba(218, 200, 168, 0.09)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 6]);
    for (let v = -160; v <= 160; v += 80) {
      const p = bx(v);
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, baseRes);
      ctx.stroke();

      const pz = bz(v);
      ctx.beginPath();
      ctx.moveTo(0, pz);
      ctx.lineTo(baseRes, pz);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.restore();

    // Forest texture hints: delicate evergreen conifer stippling across forested valley slopes
    this.drawForestStippling(ctx, baseRes, baseRes, half, size, fullH, fullW);

    // Crisp vector winding mountain creek ribbon (layered dark bank + glacial water + highlight)
    this.drawCreekRibbon(ctx, bx, bz, baseRes);

    this.cachedBaseCanvas = base;
    this.cachedBaseKey = key;
    return base;
  }

  private drawForestStippling(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    half: number,
    size: number,
    fullH: Float32Array,
    fullW: Float32Array
  ): void {
    // Deterministic conifer woodland clusters where elevation is 2.6m..24m and away from open lake/meadow/spawn
    let seed = 421937;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    ctx.save();
    const count = 520;
    for (let i = 0; i < count; i++) {
      const u = 0.03 + rand() * 0.94;
      const v = 0.03 + rand() * 0.94;
      const wx = -half + u * size;
      const wz = -half + v * size;

      const px = Math.min(w - 1, Math.floor(u * w));
      const py = Math.min(h - 1, Math.floor(v * h));
      const idx = py * w + px;
      const elev = fullH[idx];
      const wMask = fullW[idx];

      if (wMask > 0.05 || elev < 2.4 || elev > 25.5) continue;

      // Keep spawn overlook bluff & camp terrace lightly open
      const spawnD = Math.hypot(wx - WORLD_CONFIG.SPAWN_POS.x, wz - WORLD_CONFIG.SPAWN_POS.z);
      if (spawnD < 13) continue;
      const campD = Math.hypot(wx - 34, wz + 38);
      if (campD < 10) continue;
      const summitD = Math.hypot(wx + 64, wz + 78);
      if (summitD < 15) continue;

      // Organic woodland density modulation
      const cluster = fbm(wx * 0.035 + 5.2, wz * 0.035 - 3.7, 2);
      if (cluster < -0.08 && rand() < 0.72) continue;

      const sx = u * w;
      const sy = v * h;
      const s = 2.0 + rand() * 2.2;

      // Tiny stylized alpine conifer silhouette (shadow + warm moss crest)
      ctx.fillStyle = 'rgba(9, 17, 13, 0.56)';
      ctx.beginPath();
      ctx.moveTo(sx, sy - s * 1.25);
      ctx.lineTo(sx + s * 0.78, sy + s * 0.6);
      ctx.lineTo(sx - s * 0.78, sy + s * 0.6);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(124, 156, 122, 0.22)';
      ctx.beginPath();
      ctx.moveTo(sx - 0.3, sy - s * 1.05);
      ctx.lineTo(sx - s * 0.62, sy + s * 0.45);
      ctx.lineTo(sx + 0.1, sy + s * 0.45);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  private drawCreekRibbon(
    ctx: CanvasRenderingContext2D,
    bx: (wx: number) => number,
    bz: (wz: number) => number,
    baseRes: number
  ): void {
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const tracePath = () => {
      ctx.beginPath();
      ctx.moveTo(bx(CREEK_POINTS[0].x), bz(CREEK_POINTS[0].z));
      for (let i = 1; i < CREEK_POINTS.length - 1; i++) {
        const curr = CREEK_POINTS[i];
        const next = CREEK_POINTS[i + 1];
        const mx = (curr.x + next.x) * 0.5;
        const mz = (curr.z + next.z) * 0.5;
        ctx.quadraticCurveTo(bx(curr.x), bz(curr.z), bx(mx), bz(mz));
      }
      const last = CREEK_POINTS[CREEK_POINTS.length - 1];
      ctx.lineTo(bx(last.x), bz(last.z));
    };

    // Outer wet gravel bank shadow
    tracePath();
    ctx.strokeStyle = 'rgba(9, 22, 28, 0.65)';
    ctx.lineWidth = Math.max(3, baseRes * 0.012);
    ctx.stroke();

    // Glacial stream body
    tracePath();
    ctx.strokeStyle = 'rgba(92, 162, 184, 0.78)';
    ctx.lineWidth = Math.max(2, baseRes * 0.0068);
    ctx.stroke();

    // Bright cascade highlight thread
    tracePath();
    ctx.strokeStyle = 'rgba(196, 228, 238, 0.56)';
    ctx.lineWidth = Math.max(1, baseRes * 0.0024);
    ctx.stroke();

    ctx.restore();
  }

  private drawMapFrameAndGrid(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    margin: number,
    mapW: number,
    mapH: number,
    isCompact: boolean
  ): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(218, 198, 162, 0.34)';
    ctx.lineWidth = Math.max(1, Math.min(w, h) / 260);
    ctx.strokeRect(margin + 0.5, margin + 0.5, mapW - 1, mapH - 1);

    // Subtle brass border tick marks
    ctx.strokeStyle = 'rgba(232, 168, 85, 0.42)';
    ctx.lineWidth = 1;
    const tick = isCompact ? 4 : 7;
    const positions = [0.25, 0.5, 0.75];
    for (const t of positions) {
      const x = margin + mapW * t;
      ctx.beginPath();
      ctx.moveTo(x, margin);
      ctx.lineTo(x, margin + tick);
      ctx.moveTo(x, margin + mapH);
      ctx.lineTo(x, margin + mapH - tick);
      ctx.stroke();

      const y = margin + mapH * t;
      ctx.beginPath();
      ctx.moveTo(margin, y);
      ctx.lineTo(margin + tick, y);
      ctx.moveTo(margin + mapW, y);
      ctx.lineTo(margin + mapW - tick, y);
      ctx.stroke();
    }

    // Corner bracket accents on full field map
    if (!isCompact) {
      const bLen = 10;
      ctx.strokeStyle = 'rgba(232, 168, 85, 0.52)';
      ctx.lineWidth = 1.4;
      const corners = [
        [margin + 1, margin + 1, 1, 1],
        [margin + mapW - 1, margin + 1, -1, 1],
        [margin + 1, margin + mapH - 1, 1, -1],
        [margin + mapW - 1, margin + mapH - 1, -1, -1],
      ];
      for (const [cx, cy, dx, dy] of corners) {
        ctx.beginPath();
        ctx.moveTo(cx + dx * bLen, cy);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx, cy + dy * bLen);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  private drawCompassAndScale(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    margin: number,
    mapW: number,
    mapH: number,
    isCompact: boolean
  ): void {
    ctx.save();
    // Compass North Rose in top-right corner of map
    const cx = margin + mapW - (isCompact ? 14 : 24);
    const cy = margin + (isCompact ? 15 : 26);
    const r = isCompact ? 6.5 : 11;

    // Subtle dark backing badge
    ctx.fillStyle = 'rgba(11, 18, 15, 0.72)';
    ctx.beginPath();
    ctx.arc(cx, cy + (isCompact ? 2 : 3), r + (isCompact ? 5 : 8), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(218, 198, 162, 0.32)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // North arrow needle
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.95);
    ctx.lineTo(cx + r * 0.48, cy + r * 0.65);
    ctx.lineTo(cx, cy + r * 0.25);
    ctx.lineTo(cx - r * 0.48, cy + r * 0.65);
    ctx.closePath();
    ctx.fillStyle = '#e8a855';
    ctx.fill();
    ctx.strokeStyle = 'rgba(12, 18, 15, 0.85)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Chinese North label "北"
    ctx.font = `700 ${isCompact ? Math.max(8, Math.round(w * 0.056)) : 12}px "Noto Serif SC", "Songti SC", serif`;
    ctx.fillStyle = '#f0e8da';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('北', cx, cy - r * 0.72);

    // Scale bar (100m) on larger Field Map
    if (!isCompact) {
      const barMeters = 100;
      const barPx = (barMeters / WORLD_CONFIG.SIZE) * mapW;
      const sx = margin + 14;
      const sy = margin + mapH - 14;

      ctx.fillStyle = 'rgba(11, 18, 15, 0.72)';
      ctx.fillRect(sx - 6, sy - 15, barPx + 12, 22);
      ctx.strokeStyle = 'rgba(218, 198, 162, 0.26)';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx - 6, sy - 15, barPx + 12, 22);

      ctx.strokeStyle = 'rgba(235, 220, 195, 0.78)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 4);
      ctx.lineTo(sx, sy);
      ctx.lineTo(sx + barPx, sy);
      ctx.lineTo(sx + barPx, sy - 4);
      ctx.moveTo(sx + barPx * 0.5, sy - 2.5);
      ctx.lineTo(sx + barPx * 0.5, sy);
      ctx.stroke();

      ctx.font = '500 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = '#dfd5c3';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText('100 m', sx + barPx * 0.5, sy - 4);

      // Subtle grid coordinate labels
      ctx.font = '500 9px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = 'rgba(218, 202, 174, 0.45)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const wx of [-120, 0, 120]) {
        const px = margin + ((wx + WORLD_CONFIG.HALF_SIZE) / WORLD_CONFIG.SIZE) * mapW;
        ctx.fillText(`${wx >= 0 ? '+' : ''}${wx}`, px, 2);
      }
    }

    ctx.restore();
  }

  private drawStructures(
    ctx: CanvasRenderingContext2D,
    structures: PlacedStructure[],
    snapshot: GameSnapshot,
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    minDim: number,
    playerPos: Vec3,
    playerYaw: number,
    warmingByFire: boolean,
    nearestFireDist: number
  ): void {
    ctx.save();
    const scale = Math.max(0.65, minDim / 340);
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.005);

    const drawOne = (type: PlacedStructure['type'], sx: number, sy: number, lit: boolean, warmthRadius: number) => {
      if (type === 'campfire') {
        if (lit) {
          const mapRadius = Math.max(8 * scale, (warmthRadius / WORLD_CONFIG.SIZE) * minDim);
          const grad = ctx.createRadialGradient(sx, sy, 1, sx, sy, mapRadius);
          grad.addColorStop(0, `rgba(242, 174, 92, ${0.34 + pulse * 0.1})`);
          grad.addColorStop(0.55, 'rgba(232, 168, 85, 0.12)');
          grad.addColorStop(1, 'rgba(232, 168, 85, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(sx, sy, mapRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        const r = 3.6 * scale;
        ctx.fillStyle = lit ? '#f4b25e' : '#7b6b5c';
        ctx.strokeStyle = '#131915';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (lit) {
          ctx.fillStyle = '#fff4de';
          ctx.beginPath();
          ctx.arc(sx, sy, r * 0.45, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (type === 'shelter') {
        const s = 4.8 * scale;
        ctx.fillStyle = '#d9cdb8';
        ctx.strokeStyle = '#111714';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sx, sy - s);
        ctx.lineTo(sx + s * 0.95, sy + s * 0.7);
        ctx.lineTo(sx - s * 0.95, sy + s * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        // cairn
        const s = 3.8 * scale;
        ctx.fillStyle = '#b9b3a6';
        ctx.strokeStyle = '#111714';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sx, sy - s * 0.85);
        ctx.lineTo(sx + s * 0.8, sy + s * 0.7);
        ctx.lineTo(sx - s * 0.8, sy + s * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    };

    if (structures.length > 0) {
      for (const s of structures) {
        drawOne(s.type, toX(s.x), toY(s.z), s.lit, s.warmthRadius || 7);
      }
    } else if (snapshot.craftedStructuresCount > 0 && warmingByFire && nearestFireDist < 9) {
      // Subtle fallback campfire indicator when live structure array wasn't injected externally
      const dist = Math.min(nearestFireDist, 5);
      const fx = playerPos.x - Math.sin(playerYaw) * dist;
      const fz = playerPos.z - Math.cos(playerYaw) * dist;
      drawOne('campfire', toX(fx), toY(fz), true, 7);
    }

    ctx.restore();
  }

  private drawLandmarks(
    ctx: CanvasRenderingContext2D,
    landmarks: GameSnapshot['landmarks'],
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    w: number,
    h: number,
    margin: number,
    isCompact: boolean,
    playerMapX: number,
    playerMapY: number
  ): void {
    ctx.save();
    const minDim = Math.min(w, h);
    const scale = Math.max(0.68, minDim / 360);
    const fontSize = isCompact
      ? Math.max(8, Math.round(minDim * 0.058))
      : Math.max(11.5, Math.round(minDim * 0.032));
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.0032);

    // Reserve bounding boxes to prevent any landmark label overlapping another or the player marker
    interface Rect { x1: number; y1: number; x2: number; y2: number }
    const padR = isCompact ? 6 : 11;
    const placedRects: Rect[] = [
      { x1: playerMapX - padR, y1: playerMapY - padR, x2: playerMapX + padR, y2: playerMapY + padR },
      // Reserve top-right compass badge area
      {
        x1: w - margin - (isCompact ? 28 : 42),
        y1: margin,
        x2: w - margin,
        y2: margin + (isCompact ? 28 : 44),
      },
    ];

    const overlaps = (a: Rect, b: Rect): boolean =>
      !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);

    const placeLabel = (
      text: string,
      mx: number,
      my: number,
      markerR: number,
      fillColor: string,
      isDiscovered: boolean
    ): void => {
      ctx.font = isDiscovered
        ? `600 ${fontSize}px "Noto Serif SC", "Songti SC", "PingFang SC", serif`
        : `500 ${Math.max(9, fontSize - 1.5)}px "PingFang SC", "Microsoft YaHei", sans-serif`;
      const tw = ctx.measureText(text).width + (isCompact ? 5 : 8);
      const th = fontSize * 1.32;
      const gap = markerR + (isCompact ? 3 : 5);
      const vShift = isCompact ? fontSize * 0.85 : fontSize * 1.05;

      const candidates: Array<{ x1: number; y1: number; align: 'left' | 'right' | 'center'; tx: number; ty: number }> = [
        { x1: mx + gap, y1: my - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 2 : 3), ty: my },
        { x1: mx - gap - tw, y1: my - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 2 : 3), ty: my },
        { x1: mx - tw * 0.5, y1: my - gap - th, align: 'center', tx: mx, ty: my - gap - th * 0.5 },
        { x1: mx - tw * 0.5, y1: my + gap, align: 'center', tx: mx, ty: my + gap + th * 0.5 },
        { x1: mx + gap, y1: my - vShift - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 2 : 3), ty: my - vShift },
        { x1: mx + gap, y1: my + vShift - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 2 : 3), ty: my + vShift },
        { x1: mx - gap - tw, y1: my - vShift - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 2 : 3), ty: my - vShift },
        { x1: mx - gap - tw, y1: my + vShift - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 2 : 3), ty: my + vShift },
      ];

      let chosen: { x1: number; y1: number; align: 'left' | 'right' | 'center'; tx: number; ty: number } | null = null;
      for (const c of candidates) {
        const rect: Rect = { x1: c.x1, y1: c.y1, x2: c.x1 + tw, y2: c.y1 + th };
        if (rect.x1 < margin + 2 || rect.x2 > w - margin - 2 || rect.y1 < margin + 2 || rect.y2 > h - margin - 2) {
          continue;
        }
        if (!placedRects.some((r) => overlaps(rect, r))) {
          chosen = c;
          placedRects.push(rect);
          break;
        }
      }

      // Fallback clamped to map bounds if tight compact canvas
      if (!chosen) {
        if (isCompact) return;
        const rx = Math.max(margin + 3, Math.min(w - margin - tw - 3, mx + gap));
        const ry = Math.max(margin + th * 0.5 + 2, Math.min(h - margin - th * 0.5 - 2, my));
        chosen = { x1: rx, y1: ry - th * 0.5, align: 'left', tx: rx + 3, ty: ry };
        placedRects.push({ x1: rx, y1: ry - th * 0.5, x2: rx + tw, y2: ry + th * 0.5 });
      }

      ctx.textAlign = chosen.align;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isDiscovered ? 'rgba(10, 16, 13, 0.76)' : 'rgba(10, 16, 13, 0.56)';
      ctx.fillRect(chosen.x1, chosen.y1, tw, th);
      if (isDiscovered) {
        ctx.strokeStyle = 'rgba(232, 168, 85, 0.34)';
        ctx.lineWidth = 1;
        ctx.strokeRect(chosen.x1 + 0.5, chosen.y1 + 0.5, tw - 1, th - 1);
      }
      ctx.lineWidth = Math.max(1.8, fontSize * 0.22);
      ctx.strokeStyle = 'rgba(8, 13, 11, 0.92)';
      ctx.strokeText(text, chosen.tx, chosen.ty);
      ctx.fillStyle = fillColor;
      ctx.fillText(text, chosen.tx, chosen.ty);
    };

    // Draw undiscovered markers first so discovered glowing diamonds always sit cleanly on top
    const sorted = [...landmarks].sort((a, b) => Number(a.discovered) - Number(b.discovered));

    // On large Field Map, draw a subtle water calligraphy label only if Mirrorwater Tarn landmark is NOT discovered
    const lakeDiscovered = landmarks.some((l) => l.id === 'mirrorwater_tarn' && l.discovered);
    if (!isCompact && !lakeDiscovered) {
      const lx = toX(WORLD_CONFIG.LAKE_CENTER.x + 4);
      const ly = toY(WORLD_CONFIG.LAKE_CENTER.z + 3);
      ctx.font = `600 ${Math.round(fontSize * 1.02)}px "Noto Serif SC", "Songti SC", serif`;
      ctx.fillStyle = 'rgba(186, 224, 238, 0.62)';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('镜水冰湖', lx, ly);
    }

    for (const lm of sorted) {
      const x = toX(lm.position.x);
      const y = toY(lm.position.z);
      if (x < margin || x > w - margin || y < margin || y > h - margin) continue;

      if (lm.discovered) {
        // Glowing amber diamond halo
        const haloR = (isCompact ? 8.5 : 13) * scale + pulse * (isCompact ? 1.8 : 3.2);
        const glow = ctx.createRadialGradient(x, y, 1, x, y, haloR);
        glow.addColorStop(0, `rgba(242, 184, 102, ${0.56 + pulse * 0.16})`);
        glow.addColorStop(0.55, 'rgba(232, 168, 85, 0.24)');
        glow.addColorStop(1, 'rgba(232, 168, 85, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, haloR, 0, Math.PI * 2);
        ctx.fill();

        // Crisp amber diamond marker
        const d = (isCompact ? 3.8 : 6.2) * scale;
        ctx.beginPath();
        ctx.moveTo(x, y - d);
        ctx.lineTo(x + d, y);
        ctx.lineTo(x, y + d);
        ctx.lineTo(x - d, y);
        ctx.closePath();
        ctx.fillStyle = '#e8a855';
        ctx.fill();
        ctx.strokeStyle = '#fff5e3';
        ctx.lineWidth = Math.max(1, 1.2 * scale);
        ctx.stroke();

        // Inner warm core
        ctx.fillStyle = '#fff9ee';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.1, d * 0.28), 0, Math.PI * 2);
        ctx.fill();

        placeLabel(lm.name, x, y, d, '#f7eedc', true);
      } else {
        // Undiscovered landmark: subtle compass survey mark
        const r = (isCompact ? 3.2 : 5.2) * scale;
        ctx.strokeStyle = 'rgba(212, 198, 174, 0.62)';
        ctx.fillStyle = 'rgba(16, 24, 20, 0.65)';
        ctx.lineWidth = Math.max(1, 1.1 * scale);

        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        const cr = r * 0.95;
        ctx.strokeStyle = 'rgba(218, 198, 162, 0.72)';
        ctx.lineWidth = Math.max(0.8, 1.0 * scale);
        ctx.beginPath();
        ctx.moveTo(x, y - cr);
        ctx.lineTo(x, y + cr);
        ctx.moveTo(x - cr, y);
        ctx.lineTo(x + cr, y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(232, 168, 85, 0.55)';
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1, 1.25 * scale), 0, Math.PI * 2);
        ctx.fill();

        // Subtle unnamed survey hint on full Field Map (skip on compact HUD minimap to keep it crisp)
        if (!isCompact && w >= 260) {
          placeLabel('未知印记', x, y, r, 'rgba(198, 187, 168, 0.7)', false);
        }
      }
    }

    ctx.restore();
  }

  private drawPlayerMarker(
    ctx: CanvasRenderingContext2D,
    playerPos: Vec3,
    yaw: number,
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    minDim: number
  ): void {
    const px = toX(playerPos.x);
    const py = toY(playerPos.z);
    const scale = Math.max(0.72, minDim / 320);
    const now = performance.now();

    ctx.save();
    ctx.translate(px, py);

    // Soft player pulse halo
    const ringR = (9.5 + Math.sin(now * 0.005) * 1.4) * scale;
    ctx.strokeStyle = 'rgba(245, 198, 122, 0.42)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating FOV cone & directional arrow (-yaw aligns Three.js camera -Z=North to canvas up=North)
    ctx.rotate(-yaw);

    const coneLen = 22 * scale;
    const coneAngle = 0.46; // ~26 deg half-FOV
    const coneGrad = ctx.createRadialGradient(0, 0, 2 * scale, 0, 0, coneLen);
    coneGrad.addColorStop(0, 'rgba(246, 214, 156, 0.42)');
    coneGrad.addColorStop(1, 'rgba(246, 214, 156, 0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, coneLen, -Math.PI / 2 - coneAngle, -Math.PI / 2 + coneAngle);
    ctx.closePath();
    ctx.fill();

    // Player expedition arrowhead pointing UP (North when yaw = 0)
    const len = 7.2 * scale;
    const halfW = 4.8 * scale;
    const notch = 3.6 * scale;
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.lineTo(halfW, len * 0.82);
    ctx.lineTo(0, notch);
    ctx.lineTo(-halfW, len * 0.82);
    ctx.closePath();

    ctx.fillStyle = '#fbf3e4';
    ctx.fill();
    ctx.lineWidth = Math.max(1.4, 1.8 * scale);
    ctx.strokeStyle = '#e8a855';
    ctx.stroke();

    // Crisp dark outer ink outline for contrast against pale lake/snow
    ctx.strokeStyle = 'rgba(10, 16, 13, 0.9)';
    ctx.lineWidth = Math.max(0.8, 1.0 * scale);
    ctx.stroke();

    ctx.restore();
  }
}
