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

interface MapBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  span: number;
}

interface Rect {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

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
  private cachedMasterCanvas: HTMLCanvasElement | null = null;
  private cachedBaseKey = '';
  private cachedGrid: Float32Array | null = null;
  private cachedWaterMask: Float32Array | null = null;
  private cachedMaxLandElev = 48;
  private cachedSummitElev = 34;
  private readonly sampleGridRes = 176;
  private readonly masterRes = 640;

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
    this.cachedMasterCanvas = null;
    this.cachedBaseKey = '';
    this.cachedGrid = null;
    this.cachedWaterMask = null;
  }

  sampleHeightAt(x: number, z: number): number {
    return this.heightSampler(x, z);
  }

  /**
   * Renders the alpine parchment topographic expedition map with Swiss-survey elevation bands,
   * crisp lake bathymetry, dotted wilderness footpaths, non-overlapping cartographic labels,
   * glowing discovered landmark diamonds, subtle undiscovered compass rings, and player arrow.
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
    const margin = Math.max(6, Math.round(minDim * (isCompact ? 0.062 : 0.042)));
    const mapW = w - margin * 2;
    const mapH = h - margin * 2;

    const playerPos = options?.playerPos ?? snapshot.player.position;
    const playerYaw = options?.playerYaw ?? snapshot.player.yaw;
    const structures =
      options?.structures ??
      (snapshot as GameSnapshot & { structures?: PlacedStructure[] }).structures ??
      [];
    const landmarks =
      snapshot.landmarks && snapshot.landmarks.length > 0 ? snapshot.landmarks : DEFAULT_LANDMARKS;

    // Choose cartographic world window:
    // - Compact HUD minimap: full 440m x 440m valley overview
    // - Full Field Map: curated alpine valley sheet (~216m x 216m around landmarks & lake)
    //   that smoothly expands to encompass the player or built structures if far out!
    const bounds = this.computeMapBounds(isCompact, playerPos, structures);

    const toX = (wx: number) => margin + ((wx - bounds.minX) / bounds.span) * mapW;
    const toY = (wz: number) => margin + ((wz - bounds.minZ) / bounds.span) * mapH;

    // 1. Warm alpine parchment survey matting (Ghost of Tsushima / Swiss Alpine Survey style)
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    if (isCompact) {
      const bgGrad = ctx.createLinearGradient(0, 0, w, h);
      bgGrad.addColorStop(0, '#161f1a');
      bgGrad.addColorStop(1, '#0f1612');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);
    } else {
      // Luminous vintage alpine linen parchment sheet border
      const pGrad = ctx.createLinearGradient(0, 0, w, h);
      pGrad.addColorStop(0, '#dfd3bc');
      pGrad.addColorStop(0.5, '#d3c4a8');
      pGrad.addColorStop(1, '#c6b596');
      ctx.fillStyle = pGrad;
      ctx.fillRect(0, 0, w, h);

      // Subtle tactile paper speckling along margin
      ctx.fillStyle = 'rgba(116, 94, 66, 0.08)';
      for (let i = 0; i < 90; i++) {
        const gx = hash2(i * 1.7, 3.1) * w;
        const gy = hash2(i * 2.3, 7.7) * h;
        ctx.fillRect(gx, gy, 1.5, 1.5);
      }
    }

    // 2. Cached high-resolution alpine cartography base cropped cleanly to world bounds
    const master = this.getOrBuildMasterMap();
    const fullHalf = WORLD_CONFIG.HALF_SIZE;
    const fullSize = WORLD_CONFIG.SIZE;
    const srcX = ((bounds.minX + fullHalf) / fullSize) * this.masterRes;
    const srcY = ((bounds.minZ + fullHalf) / fullSize) * this.masterRes;
    const srcSize = (bounds.span / fullSize) * this.masterRes;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(master, srcX, srcY, srcSize, srcSize, margin, margin, mapW, mapH);
    ctx.restore();

    // 3. Clip interior map layer for trails, stippling-in-view, structures, landmarks & player
    ctx.save();
    ctx.beginPath();
    ctx.rect(margin, margin, mapW, mapH);
    ctx.clip();

    // Subtle cartographic coordinate grid across visible map window
    this.drawVisibleGrid(ctx, margin, margin, mapW, mapH, bounds, toX, toY, isCompact);

    // Subtle dotted wilderness footpaths connecting the 5 alpine landmarks
    this.drawWildernessFootpaths(ctx, landmarks, toX, toY, isCompact);

    // 4. Map neatline border & coordinate ticks
    this.drawMapFrameAndGrid(ctx, w, h, margin, mapW, mapH, isCompact);

    // 5. Built structures (campfires, shelters, cairns)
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
      options?.nearestFireDistance ?? snapshot.nearestFireDistance,
      isCompact
    );

    // 6. Build collision registry (placedRects) BEFORE drawing ANY labels!
    //    Fixes the v1 bug where 未知印记 overlapped 镜水冰湖!
    const playerMapX = toX(playerPos.x);
    const playerMapY = toY(playerPos.z);
    const padR = isCompact ? 7 : 13;
    const placedRects: Rect[] = [
      { x1: playerMapX - padR, y1: playerMapY - padR, x2: playerMapX + padR, y2: playerMapY + padR },
      // Reserve top-right compass rose zone
      {
        x1: w - margin - (isCompact ? 26 : 52),
        y1: margin,
        x2: w - margin,
        y2: margin + (isCompact ? 26 : 54),
      },
      // Reserve bottom-left scale bar on full Field Map
      ...(!isCompact
        ? [
            {
              x1: margin,
              y1: margin + mapH - 34,
              x2: margin + 128,
              y2: margin + mapH,
            },
          ]
        : []),
    ];

    // 7. Geographic cartographic calligraphy (镜水冰湖, 山溪) — drawn & registered FIRST!
    this.drawGeographicLabels(ctx, landmarks, toX, toY, w, h, margin, isCompact, placedRects);

    // 8. Five landmarks (discovered = glowing warm amber diamond + crisp Chinese name;
    //    undiscovered = clean dotted compass-rose ring + minimal whisper '？')
    this.drawLandmarks(
      ctx,
      landmarks,
      toX,
      toY,
      w,
      h,
      margin,
      isCompact,
      playerMapX,
      playerMapY,
      placedRects
    );

    // 9. Rotating player expedition heading arrow + subtle FOV view cone
    this.drawPlayerMarker(ctx, playerPos, playerYaw, toX, toY, minDim, isCompact);

    // 10. Gentle warm parchment vignette inside neatline
    const vig = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      minDim * 0.32,
      w * 0.5,
      h * 0.5,
      minDim * 0.76
    );
    if (isCompact) {
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(10, 16, 13, 0.28)');
    } else {
      vig.addColorStop(0, 'rgba(255, 248, 234, 0)');
      vig.addColorStop(1, 'rgba(118, 92, 58, 0.22)');
    }
    ctx.fillStyle = vig;
    ctx.fillRect(margin, margin, mapW, mapH);

    ctx.restore(); // end interior clip

    // 11. Compass North Rose & Scale Bar (drawn crisply on top of neatline)
    this.drawCompassAndScale(ctx, w, h, margin, mapW, mapH, bounds, isCompact);

    // Outer crisp hairline frame
    ctx.strokeStyle = isCompact ? 'rgba(232, 208, 170, 0.34)' : 'rgba(92, 74, 50, 0.52)';
    ctx.lineWidth = Math.max(1, minDim / 280);
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

    ctx.restore();
  }

  private computeMapBounds(
    isCompact: boolean,
    playerPos: Vec3,
    structures: PlacedStructure[]
  ): MapBounds {
    const half = WORLD_CONFIG.HALF_SIZE;
    const fullSize = WORLD_CONFIG.SIZE;

    if (isCompact) {
      return { minX: -half, maxX: half, minZ: -half, maxZ: half, span: fullSize };
    }

    // Curated alpine valley window: frames all 5 landmarks + Mirrorwater Tarn + creek + ridges
    // without showing the artificial outer crater boundary of the 440x440 terrain box!
    let minX = -106;
    let maxX = 100;
    let minZ = -120;
    let maxZ = 86;

    const includePt = (x: number, z: number, pad = 18) => {
      if (x - pad < minX) minX = x - pad;
      if (x + pad > maxX) maxX = x + pad;
      if (z - pad < minZ) minZ = z - pad;
      if (z + pad > maxZ) maxZ = z + pad;
    };

    includePt(playerPos.x, playerPos.z, 20);
    for (const s of structures) {
      includePt(s.x, s.z, 16);
    }
    for (const lm of DEFAULT_LANDMARKS) {
      includePt(lm.position.x, lm.position.z, 20);
    }

    // Enforce square aspect ratio and clamp inside [-half, +half]
    let span = Math.max(maxX - minX, maxZ - minZ, 206);
    span = Math.min(fullSize, Math.ceil(span));

    let cx = (minX + maxX) * 0.5;
    let cz = (minZ + maxZ) * 0.5;
    cx = Math.max(-half + span * 0.5, Math.min(half - span * 0.5, cx));
    cz = Math.max(-half + span * 0.5, Math.min(half - span * 0.5, cz));

    return {
      minX: cx - span * 0.5,
      maxX: cx + span * 0.5,
      minZ: cz - span * 0.5,
      maxZ: cz + span * 0.5,
      span,
    };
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
    let maxLand = 22;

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
            isWater = Math.max(0.18, Math.min(1, (wl - ht) / 3.6 + 0.25));
          }
        } else {
          const ld = lakeNormalizedDist(wx, wz);
          const cd = distToCreek(wx, wz);
          const hasCustomHeight = this.heightSampler !== estimateValleyHeight;
          if (ht < WORLD_CONFIG.LAKE_LEVEL && (hasCustomHeight ? ld < 1.55 : ld < 1.18)) {
            isWater = Math.max(0.2, Math.min(1, (WORLD_CONFIG.LAKE_LEVEL - ht) / 4.2 + 0.26));
          } else if (cd < 2.2 && wz > -124 && wz < -35) {
            isWater = Math.max(0.28, 1 - cd / 2.5);
          }
        }
        water[idx] = isWater;
        if (isWater < 0.05 && ht > maxLand) maxLand = ht;
      }
    }

    this.cachedSummitElev = Math.max(24, this.heightSampler(-64, -78));
    this.cachedMaxLandElev = maxLand;
    this.cachedGrid = heights;
    this.cachedWaterMask = water;
    return { heights, water, res };
  }

  /**
   * Builds the luminous Swiss Alpine Survey / Ghost of Tsushima parchment cartographic master layer.
   */
  private getOrBuildMasterMap(): HTMLCanvasElement {
    const baseRes = this.masterRes;
    const key = `alpine_v2_${baseRes}`;
    if (this.cachedMasterCanvas && this.cachedBaseKey === key) {
      return this.cachedMasterCanvas;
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

    // Adaptive alpine elevation thresholds calibrated from real terrain + summit elevation
    const summitRef = Math.max(28, this.cachedSummitElev);
    const bandValley = Math.max(6.5, summitRef * 0.22);
    const bandPine = Math.max(16.0, summitRef * 0.52);
    const bandRock = Math.max(25.5, summitRef * 0.78);
    const bandSnow = Math.max(30.5, summitRef * 0.94);
    const minorContour = 3.5;
    const majorContour = 14.0;

    // Light from NW for classic cartographic relief hillshading
    const sunDx = -0.72;
    const sunDy = -0.69;

    for (let py = 0; py < baseRes; py++) {
      const pyUp = Math.max(0, py - 1);
      const pyDn = Math.min(baseRes - 1, py + 1);
      for (let px = 0; px < baseRes; px++) {
        const pxL = Math.max(0, px - 1);
        const pxR = Math.min(baseRes - 1, px + 1);
        const idx = py * baseRes + px;
        const elev = fullH[idx];
        const wMask = fullW[idx];

        const dHx = (fullH[py * baseRes + pxR] - fullH[py * baseRes + pxL]) * 0.5;
        const dHy = (fullH[pyDn * baseRes + px] - fullH[pyUp * baseRes + px]) * 0.5;
        const slopeMag = Math.hypot(dHx, dHy);

        let r: number;
        let g: number;
        let b: number;

        if (wMask > 0.08) {
          // Luminous Mirrorwater Tarn glacial turquoise-teal bathymetry
          const depth = Math.max(0, Math.min(1, wMask));
          r = 114 * (1 - depth) + 36 * depth;
          g = 178 * (1 - depth) + 104 * depth;
          b = 190 * (1 - depth) + 126 * depth;

          // Crisp concentric bathymetric depth contour rings
          const bPhase = (depth * 5.2) % 1;
          const bLine = Math.pow(Math.abs(bPhase - 0.5) * 2, 5.2);
          r += bLine * 28;
          g += bLine * 30;
          b += bLine * 28;

          // Bright glacial shoreline gleam
          if (wMask < 0.28) {
            const shore = 1 - (wMask - 0.08) / 0.2;
            r += shore * 68;
            g += shore * 50;
            b += shore * 44;
          }
        } else {
          // Art-directed Swiss Alpine Survey hypsometric bands:
          // Emerald valley floor -> Mossy pine slopes -> Warm highland -> Cool slate granite -> Bright alpine snow peak!
          const wx = (px / (baseRes - 1) - 0.5) * WORLD_CONFIG.SIZE;
          const wz = (py / (baseRes - 1) - 0.5) * WORLD_CONFIG.SIZE;
          const summitDist = Math.hypot(wx + 64, wz + 78);

          // Boost visual snowcap clarity around Frostspire Summit & true high ridges
          const snowBoost = summitDist < 42 ? (1 - summitDist / 42) * 10.5 : 0;
          const effElev = elev + snowBoost;

          if (effElev < bandValley) {
            // Emerald alpine valley floor (sunlit meadow parchment green)
            const t = Math.max(0, Math.min(1, effElev / bandValley));
            r = 158 - t * 26;
            g = 182 - t * 22;
            b = 128 - t * 22;
          } else if (effElev < bandPine) {
            // Mossy conifer woodland slopes
            const t = (effElev - bandValley) / Math.max(1, bandPine - bandValley);
            r = 132 - t * 28;
            g = 160 - t * 28;
            b = 106 - t * 22;
          } else if (effElev < bandRock) {
            // Alpine upland heath & weathered transition
            const t = (effElev - bandPine) / Math.max(1, bandRock - bandPine);
            r = 104 + t * 36;
            g = 132 + t * 18;
            b = 84 + t * 26;
          } else if (effElev < bandSnow) {
            // Cool alpine slate granite ridges
            const t = (effElev - bandRock) / Math.max(1, bandSnow - bandRock);
            r = 140 - t * 26;
            g = 150 - t * 18;
            b = 136 + t * 8;
          } else {
            // Bright alpine snow peak & glacier crest!
            const t = Math.min(1, (effElev - bandSnow) / Math.max(10, summitRef * 0.45));
            r = 186 + t * 58;
            g = 198 + t * 50;
            b = 212 + t * 40;
          }

          // Directional NW hillshading (crisp alpine engraving: warm sunlit NW faces, cool alpine slate shadows)
          const nx = -dHx * 2.35;
          const ny = -dHy * 2.35;
          const nz = 1.0;
          const invLen = 1 / Math.hypot(nx, ny, nz);
          const shade = (nx * sunDx + ny * sunDy + nz * 0.82) * invLen;
          const delta = shade - 0.74;
          if (delta >= 0) {
            // Sunlit parchment warmth
            r += delta * 46;
            g += delta * 40;
            b += delta * 28;
          } else {
            // Cool alpine shadow (preserves brightness & crispness instead of turning muddy black)
            r += delta * 52;
            g += delta * 45;
            b += delta * 34;
          }

          // Crisp sepia-survey elevation contours (minor 3.5m & major 14m)
          const cliffDamp = 1 / (1 + slopeMag * 0.95);
          const mDist = Math.abs(((elev % minorContour) + minorContour) % minorContour - minorContour * 0.5);
          const mThick = 0.2 + Math.min(0.34, slopeMag * 0.13);
          if (mDist < minorContour * 0.5 - mThick) {
            const intensity = Math.max(0, 1 - (minorContour * 0.5 - mThick - mDist) / 0.42) * cliffDamp;
            const darken = effElev >= bandSnow ? 44 : 36;
            r -= intensity * darken;
            g -= intensity * darken * 0.96;
            b -= intensity * darken * 0.88;
          }

          const majDist = Math.abs(((elev % majorContour) + majorContour) % majorContour - majorContour * 0.5);
          const majThick = 0.34 + Math.min(0.4, slopeMag * 0.15);
          if (majDist < majorContour * 0.5 - majThick) {
            const intensity = Math.max(0, 1 - (majorContour * 0.5 - majThick - majDist) / 0.52) * cliffDamp;
            const darken = effElev >= bandSnow ? 76 : 62;
            r -= intensity * darken;
            g -= intensity * darken * 0.95;
            b -= intensity * darken * 0.84;
          }

          // Subtle glacial shoreline highlight along dry land bordering lake/creek
          const nearWater =
            fullW[py * baseRes + pxL] > 0.12 ||
            fullW[py * baseRes + pxR] > 0.12 ||
            fullW[pyUp * baseRes + px] > 0.12 ||
            fullW[pyDn * baseRes + px] > 0.12;
          if (nearWater) {
            r += 42;
            g += 34;
            b += 22;
          }
        }

        // Tactile vintage parchment paper grain
        const grain = (hash2(px * 0.71, py * 0.71) - 0.5) * 11;
        const o = idx * 4;
        data[o] = Math.max(0, Math.min(255, Math.round(r + grain)));
        data[o + 1] = Math.max(0, Math.min(255, Math.round(g + grain)));
        data[o + 2] = Math.max(0, Math.min(255, Math.round(b + grain * 0.92)));
        data[o + 3] = 255;
      }
    }

    ctx.putImageData(img, 0, 0);

    const half = WORLD_CONFIG.HALF_SIZE;
    const size = WORLD_CONFIG.SIZE;
    const bx = (wx: number) => ((wx + half) / size) * baseRes;
    const bz = (wz: number) => ((wz + half) / size) * baseRes;

    // Fine survey sheet grid baked subtly
    ctx.save();
    ctx.strokeStyle = 'rgba(92, 74, 50, 0.14)';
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

    // Delicate alpine conifer woodland clusters on mossy slopes
    this.drawForestStippling(ctx, baseRes, baseRes, half, size, fullH, fullW, bandPine);

    // Crisp winding glacial creek ribbon
    this.drawCreekRibbon(ctx, bx, bz, baseRes);

    this.cachedMasterCanvas = base;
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
    fullW: Float32Array,
    pineMaxElev: number
  ): void {
    let seed = 421937;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    ctx.save();
    const count = 780;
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

      if (wMask > 0.05 || elev < 2.2 || elev > Math.min(27, pineMaxElev + 6)) continue;

      const spawnD = Math.hypot(wx - WORLD_CONFIG.SPAWN_POS.x, wz - WORLD_CONFIG.SPAWN_POS.z);
      if (spawnD < 12) continue;
      const campD = Math.hypot(wx - 34, wz + 38);
      if (campD < 10) continue;
      const summitD = Math.hypot(wx + 64, wz + 78);
      if (summitD < 18) continue;

      const cluster = fbm(wx * 0.034 + 5.2, wz * 0.034 - 3.7, 2);
      if (cluster < -0.05 && rand() < 0.74) continue;

      const sx = u * w;
      const sy = v * h;
      const s = 2.4 + rand() * 2.4;

      // Crisp hand-inked Swiss survey conifer tree stamp
      ctx.fillStyle = 'rgba(36, 62, 44, 0.52)';
      ctx.beginPath();
      ctx.moveTo(sx, sy - s * 1.25);
      ctx.lineTo(sx + s * 0.78, sy + s * 0.6);
      ctx.lineTo(sx - s * 0.78, sy + s * 0.6);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(196, 212, 174, 0.36)';
      ctx.beginPath();
      ctx.moveTo(sx - 0.35, sy - s * 1.05);
      ctx.lineTo(sx - s * 0.6, sy + s * 0.42);
      ctx.lineTo(sx + 0.12, sy + s * 0.42);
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

    // Wet mossy bank shadow
    tracePath();
    ctx.strokeStyle = 'rgba(32, 74, 88, 0.45)';
    ctx.lineWidth = Math.max(4, baseRes * 0.013);
    ctx.stroke();

    // Glacial alpine stream blue
    tracePath();
    ctx.strokeStyle = 'rgba(66, 138, 160, 0.92)';
    ctx.lineWidth = Math.max(2.5, baseRes * 0.0076);
    ctx.stroke();

    // Bright snowmelt thread highlight
    tracePath();
    ctx.strokeStyle = 'rgba(220, 244, 248, 0.84)';
    ctx.lineWidth = Math.max(1.1, baseRes * 0.0028);
    ctx.stroke();

    ctx.restore();
  }

  private drawVisibleGrid(
    ctx: CanvasRenderingContext2D,
    marginX: number,
    marginY: number,
    mapW: number,
    mapH: number,
    bounds: MapBounds,
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    isCompact: boolean
  ): void {
    ctx.save();
    ctx.strokeStyle = isCompact ? 'rgba(232, 214, 182, 0.08)' : 'rgba(92, 74, 52, 0.13)';
    ctx.lineWidth = 0.8;
    ctx.setLineDash([3, 5]);
    const step = bounds.span > 300 ? 80 : 40;
    const startX = Math.ceil(bounds.minX / step) * step;
    const startZ = Math.ceil(bounds.minZ / step) * step;

    for (let wx = startX; wx <= bounds.maxX; wx += step) {
      const px = toX(wx);
      if (px > marginX + 4 && px < marginX + mapW - 4) {
        ctx.beginPath();
        ctx.moveTo(px, marginY);
        ctx.lineTo(px, marginY + mapH);
        ctx.stroke();
      }
    }
    for (let wz = startZ; wz <= bounds.maxZ; wz += step) {
      const py = toY(wz);
      if (py > marginY + 4 && py < marginY + mapH - 4) {
        ctx.beginPath();
        ctx.moveTo(marginX, py);
        ctx.lineTo(marginX + mapW, py);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
    ctx.restore();
  }

  /**
   * Draws subtle dotted alpine wilderness footpaths connecting the 5 landmarks around the lake & up Frostspire.
   */
  private drawWildernessFootpaths(
    ctx: CanvasRenderingContext2D,
    landmarks: GameSnapshot['landmarks'],
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    isCompact: boolean
  ): void {
    const lmPos = (id: string, fallback: { x: number; z: number }) => {
      const found = landmarks.find((l) => l.id === id);
      return found ? { x: found.position.x, z: found.position.z } : fallback;
    };

    const cairn = lmPos('overlook_cairn', { x: -14, z: 36 });
    const tarn = lmPos('mirrorwater_tarn', { x: 8, z: 14 });
    const camp = lmPos('surveyor_ruin', { x: 34, z: -38 });
    const stones = lmPos('standing_stones', { x: -58, z: -20 });
    const summit = lmPos('frostspire_summit', { x: -64, z: -78 });

    // Curved alpine footpath polylines that gracefully hug Mirrorwater Tarn shoreline without cutting deep lake
    const trails: Array<Array<{ x: number; z: number }>> = [
      // South Overlook -> East Lake Trail -> Surveyor Camp
      [
        cairn,
        { x: -1, z: 26 },
        { x: 14, z: 22 },
        { x: 28, z: 9 },
        { x: 36, z: -12 },
        camp,
      ],
      // South Overlook -> West Forest Trail -> Standing Stones
      [
        cairn,
        { x: -26, z: 14 },
        { x: -42, z: -3 },
        stones,
      ],
      // Standing Stones -> Frostspire Summit Alpine Ascent
      [
        stones,
        { x: -60, z: -40 },
        { x: -55, z: -61 },
        summit,
      ],
      // North Ridge Creek Trail -> Surveyor Camp
      [
        summit,
        { x: -36, z: -69 },
        { x: -8, z: -56 },
        { x: 16, z: -48 },
        camp,
      ],
      // Tarn Shore Spur to South Trail
      [
        tarn,
        { x: 3, z: 21 },
        { x: -1, z: 26 },
      ],
    ];

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const strokeAll = () => {
      ctx.beginPath();
      for (const pts of trails) {
        if (pts.length < 2) continue;
        ctx.moveTo(toX(pts[0].x), toY(pts[0].z));
        for (let i = 1; i < pts.length - 1; i++) {
          const c = pts[i];
          const n = pts[i + 1];
          ctx.quadraticCurveTo(toX(c.x), toY(c.z), toX((c.x + n.x) * 0.5), toY((c.z + n.z) * 0.5));
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(toX(last.x), toY(last.z));
      }
    };

    // Subtle parchment trail casing underneath for crisp legibility
    strokeAll();
    ctx.strokeStyle = isCompact ? 'rgba(24, 18, 12, 0.42)' : 'rgba(246, 238, 222, 0.78)';
    ctx.lineWidth = isCompact ? 2.0 : 3.1;
    ctx.stroke();

    // Crisp dotted terracotta-sepia wilderness trail
    strokeAll();
    ctx.strokeStyle = isCompact ? 'rgba(232, 178, 108, 0.65)' : 'rgba(148, 82, 42, 0.84)';
    ctx.lineWidth = isCompact ? 1.15 : 1.65;
    ctx.setLineDash(isCompact ? [2.2, 2.4] : [3.6, 3.2]);
    ctx.stroke();
    ctx.setLineDash([]);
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
    ctx.strokeStyle = isCompact ? 'rgba(232, 206, 168, 0.36)' : 'rgba(74, 58, 40, 0.58)';
    ctx.lineWidth = Math.max(1, Math.min(w, h) / 280);
    ctx.strokeRect(margin + 0.5, margin + 0.5, mapW - 1, mapH - 1);

    // Brass border tick marks at 25%, 50%, 75%
    ctx.strokeStyle = isCompact ? 'rgba(232, 168, 85, 0.5)' : 'rgba(146, 98, 44, 0.72)';
    ctx.lineWidth = 1.1;
    const tick = isCompact ? 3.5 : 6.5;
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

    // Classic survey corner brackets on full Field Map
    if (!isCompact) {
      const bLen = 10;
      ctx.strokeStyle = 'rgba(146, 98, 44, 0.82)';
      ctx.lineWidth = 1.6;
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
    bounds: MapBounds,
    isCompact: boolean
  ): void {
    ctx.save();
    const cx = margin + mapW - (isCompact ? 13 : 24);
    const cy = margin + (isCompact ? 15 : 27);
    const r = isCompact ? 6.2 : 10.8;

    // Vintage compass rose backing disc
    ctx.fillStyle = isCompact ? 'rgba(14, 21, 17, 0.78)' : 'rgba(244, 236, 220, 0.9)';
    ctx.beginPath();
    ctx.arc(cx, cy + (isCompact ? 2 : 3), r + (isCompact ? 4.8 : 7.5), 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = isCompact ? 'rgba(232, 206, 168, 0.42)' : 'rgba(112, 86, 54, 0.58)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 4-point vintage compass rose on full map
    if (!isCompact) {
      ctx.strokeStyle = 'rgba(116, 92, 62, 0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.85, cy + 3);
      ctx.lineTo(cx + r * 0.85, cy + 3);
      ctx.stroke();
    }

    // North needle
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.92);
    ctx.lineTo(cx + r * 0.46, cy + r * 0.66);
    ctx.lineTo(cx, cy + r * 0.26);
    ctx.lineTo(cx - r * 0.46, cy + r * 0.66);
    ctx.closePath();
    ctx.fillStyle = isCompact ? '#e8a855' : '#b55a2c';
    ctx.fill();
    ctx.strokeStyle = isCompact ? 'rgba(12, 18, 15, 0.85)' : 'rgba(42, 32, 22, 0.82)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    // Chinese North "北"
    ctx.font = `700 ${isCompact ? Math.max(8, Math.round(w * 0.054)) : 12}px "Noto Serif SC", "Songti SC", serif`;
    ctx.fillStyle = isCompact ? '#f2e8d8' : '#2a2016';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('北', cx, cy - r * 0.78);

    // Dynamic survey scale bar on full Field Map
    if (!isCompact) {
      const barMeters = bounds.span <= 250 ? 50 : 100;
      const barPx = (barMeters / bounds.span) * mapW;
      const sx = margin + 12;
      const sy = margin + mapH - 12;

      ctx.fillStyle = 'rgba(244, 236, 220, 0.9)';
      ctx.fillRect(sx - 6, sy - 16, barPx + 12, 22);
      ctx.strokeStyle = 'rgba(112, 86, 54, 0.52)';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx - 6, sy - 16, barPx + 12, 22);

      ctx.strokeStyle = '#3a2c1e';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(sx, sy - 5);
      ctx.lineTo(sx, sy);
      ctx.lineTo(sx + barPx, sy);
      ctx.lineTo(sx + barPx, sy - 5);
      ctx.moveTo(sx + barPx * 0.5, sy - 2.5);
      ctx.lineTo(sx + barPx * 0.5, sy);
      ctx.stroke();

      ctx.font = '600 10px "JetBrains Mono", Consolas, monospace';
      ctx.fillStyle = '#2d2217';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      ctx.fillText(`${barMeters} m`, sx + barPx * 0.5, sy - 5);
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
    nearestFireDist: number,
    isCompact: boolean
  ): void {
    ctx.save();
    const scale = Math.max(0.68, minDim / 340);
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.005);

    const drawOne = (type: PlacedStructure['type'], sx: number, sy: number, lit: boolean, warmthRadius: number) => {
      if (type === 'campfire') {
        if (lit) {
          const mapRadius = Math.max(8 * scale, (warmthRadius / WORLD_CONFIG.SIZE) * minDim * (isCompact ? 1 : 1.8));
          const grad = ctx.createRadialGradient(sx, sy, 1, sx, sy, mapRadius);
          grad.addColorStop(0, `rgba(242, 148, 56, ${0.42 + pulse * 0.12})`);
          grad.addColorStop(0.55, 'rgba(232, 146, 62, 0.16)');
          grad.addColorStop(1, 'rgba(232, 146, 62, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(sx, sy, mapRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        const r = 4.0 * scale;
        ctx.fillStyle = lit ? '#eb7a2e' : '#6e6358';
        ctx.strokeStyle = isCompact ? '#111714' : '#241a12';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (lit) {
          ctx.fillStyle = '#fff5d8';
          ctx.beginPath();
          ctx.arc(sx, sy, r * 0.46, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (type === 'shelter') {
        const s = 5.2 * scale;
        ctx.fillStyle = isCompact ? '#e0d3bc' : '#8c5a36';
        ctx.strokeStyle = isCompact ? '#111714' : '#241a12';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(sx, sy - s);
        ctx.lineTo(sx + s * 0.95, sy + s * 0.7);
        ctx.lineTo(sx - s * 0.95, sy + s * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        const s = 4.2 * scale;
        ctx.fillStyle = isCompact ? '#c2bdb0' : '#6f7982';
        ctx.strokeStyle = isCompact ? '#111714' : '#241a12';
        ctx.lineWidth = 1.25;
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
      const dist = Math.min(nearestFireDist, 5);
      const fx = playerPos.x - Math.sin(playerYaw) * dist;
      const fz = playerPos.z - Math.cos(playerYaw) * dist;
      drawOne('campfire', toX(fx), toY(fz), true, 7);
    }

    ctx.restore();
  }

  /**
   * Draws poetic cartographic geographic calligraphy (镜水冰湖, 山溪) on the parchment map
   * AND registers their exact bounding rectangles in `placedRects` BEFORE any landmark markers
   * so labels NEVER overlap!
   */
  private drawGeographicLabels(
    ctx: CanvasRenderingContext2D,
    landmarks: GameSnapshot['landmarks'],
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    w: number,
    h: number,
    margin: number,
    isCompact: boolean,
    placedRects: Rect[]
  ): void {
    if (isCompact) return;

    ctx.save();
    const fontSize = Math.max(13, Math.round(Math.min(w, h) * 0.032));

    const registerGeoLabel = (
      text: string,
      wx: number,
      wz: number,
      color: string,
      fontScale: number,
      fontStyle: string,
      haloColor: string
    ): void => {
      const lx = toX(wx);
      const ly = toY(wz);
      if (lx < margin + 20 || lx > w - margin - 20 || ly < margin + 16 || ly > h - margin - 16) {
        return;
      }

      const size = Math.round(fontSize * fontScale);
      ctx.font = `${fontStyle} ${size}px "Noto Serif SC", "Songti SC", "PingFang SC", serif`;
      const tw = ctx.measureText(text).width + 14;
      const th = size * 1.44;
      const rect: Rect = {
        x1: lx - tw * 0.5 - 4,
        y1: ly - th * 0.5 - 4,
        x2: lx + tw * 0.5 + 4,
        y2: ly + th * 0.5 + 4,
      };

      // If shifted slightly it's still on-map and clear of player/compass, draw & reserve it!
      const overlapsAny = placedRects.some(
        (r) => !(rect.x2 < r.x1 || rect.x1 > r.x2 || rect.y2 < r.y1 || rect.y1 > r.y2)
      );
      if (overlapsAny) return;

      placedRects.push(rect);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 3.2;
      ctx.strokeStyle = haloColor;
      ctx.strokeText(text, lx, ly);
      ctx.fillStyle = color;
      ctx.fillText(text, lx, ly);
    };

    // 1. Mirrorwater Tarn calligraphic water label ("镜水冰湖")
    // Placed in the crystal center of Mirrorwater Tarn so it ALWAYS has its own reserved bounding rect!
    const lakeLm = landmarks.find((l) => l.id === 'mirrorwater_tarn');
    const lakeCenterX = WORLD_CONFIG.LAKE_CENTER.x + 6;
    const lakeCenterZ = WORLD_CONFIG.LAKE_CENTER.z - 5;
    // If landmark diamond sits very close to lakeCenter, shift calligraphy slightly deeper NE into open water
    const distToLm = lakeLm
      ? Math.hypot(lakeLm.position.x - lakeCenterX, lakeLm.position.z - lakeCenterZ)
      : 999;
    const lakeLabelX = distToLm < 14 ? WORLD_CONFIG.LAKE_CENTER.x + 14 : lakeCenterX;
    const lakeLabelZ = distToLm < 14 ? WORLD_CONFIG.LAKE_CENTER.z - 9 : lakeCenterZ;

    registerGeoLabel(
      '镜水冰湖',
      lakeLabelX,
      lakeLabelZ,
      '#164c61',
      1.12,
      '700',
      'rgba(236, 247, 250, 0.92)'
    );

    // 2. Winding mountain creek label ("山溪") placed cleanly beside the mid creek bend
    registerGeoLabel(
      '山 溪',
      CREEK_POINTS[3].x - 12,
      CREEK_POINTS[3].z - 6,
      '#1f5c70',
      0.84,
      '600',
      'rgba(244, 238, 224, 0.92)'
    );

    // 3. Subtle alpine snow ridge calligraphy ("雾岭雪脊") in northwest high ridges
    const summitDiscovered = landmarks.some((l) => l.id === 'frostspire_summit' && l.discovered);
    registerGeoLabel(
      '雾 岭 雪 脊',
      -84,
      -58,
      summitDiscovered ? 'rgba(74, 92, 108, 0.72)' : 'rgba(74, 92, 108, 0.82)',
      0.82,
      '600',
      'rgba(246, 244, 238, 0.86)'
    );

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
    playerMapY: number,
    placedRects: Rect[]
  ): void {
    ctx.save();
    const minDim = Math.min(w, h);
    const scale = Math.max(0.68, minDim / 360);
    const fontSize = isCompact
      ? Math.max(8, Math.round(minDim * 0.056))
      : Math.max(12, Math.round(minDim * 0.031));
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.0034);

    const overlaps = (a: Rect, b: Rect): boolean =>
      !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);

    const reserveMarkerCircle = (mx: number, my: number, r: number) => {
      placedRects.push({ x1: mx - r, y1: my - r, x2: mx + r, y2: my + r });
    };

    const placeDiscoveredLabel = (text: string, mx: number, my: number, markerR: number): void => {
      ctx.font = `700 ${fontSize}px "Noto Serif SC", "Songti SC", "PingFang SC", serif`;
      const tw = ctx.measureText(text).width + (isCompact ? 6 : 12);
      const th = fontSize * 1.48;
      const gap = markerR + (isCompact ? 4 : 7);
      const vShift = isCompact ? fontSize * 0.95 : fontSize * 1.25;

      const candidates: Array<{ x1: number; y1: number; align: 'left' | 'right' | 'center'; tx: number; ty: number }> = [
        { x1: mx + gap, y1: my - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 3 : 5), ty: my },
        { x1: mx - gap - tw, y1: my - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 3 : 5), ty: my },
        { x1: mx - tw * 0.5, y1: my - gap - th, align: 'center', tx: mx, ty: my - gap - th * 0.5 },
        { x1: mx - tw * 0.5, y1: my + gap, align: 'center', tx: mx, ty: my + gap + th * 0.5 },
        { x1: mx + gap, y1: my - vShift - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 3 : 5), ty: my - vShift },
        { x1: mx + gap, y1: my + vShift - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 3 : 5), ty: my + vShift },
        { x1: mx - gap - tw, y1: my - vShift - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 3 : 5), ty: my - vShift },
        { x1: mx - gap - tw, y1: my + vShift - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 3 : 5), ty: my + vShift },
      ];

      let chosen: { x1: number; y1: number; align: 'left' | 'right' | 'center'; tx: number; ty: number } | null = null;
      for (const c of candidates) {
        const rect: Rect = { x1: c.x1, y1: c.y1, x2: c.x1 + tw, y2: c.y1 + th };
        if (rect.x1 < margin + 3 || rect.x2 > w - margin - 3 || rect.y1 < margin + 3 || rect.y2 > h - margin - 3) {
          continue;
        }
        if (!placedRects.some((r) => overlaps(rect, r))) {
          chosen = c;
          placedRects.push({ x1: rect.x1 - 3, y1: rect.y1 - 2, x2: rect.x2 + 3, y2: rect.y2 + 2 });
          break;
        }
      }

      if (!chosen) {
        if (isCompact) return;
        const rx = Math.max(margin + 4, Math.min(w - margin - tw - 4, mx + gap));
        const ry = Math.max(margin + th * 0.5 + 3, Math.min(h - margin - th * 0.5 - 3, my + vShift));
        chosen = { x1: rx, y1: ry - th * 0.5, align: 'left', tx: rx + 5, ty: ry };
        placedRects.push({ x1: rx - 3, y1: ry - th * 0.5 - 2, x2: rx + tw + 3, y2: ry + th * 0.5 + 2 });
      }

      // Delicate leader hairline when offset vertically
      if (Math.abs(chosen.y1 + th * 0.5 - my) > th * 0.9 && !isCompact) {
        ctx.strokeStyle = 'rgba(176, 108, 42, 0.7)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(chosen.align === 'right' ? chosen.x1 + tw : chosen.align === 'left' ? chosen.x1 : mx, chosen.y1 + th * 0.5);
        ctx.stroke();
      }

      ctx.textAlign = chosen.align;
      ctx.textBaseline = 'middle';

      if (isCompact) {
        ctx.fillStyle = 'rgba(13, 20, 16, 0.82)';
        ctx.fillRect(chosen.x1, chosen.y1, tw, th);
        ctx.strokeStyle = 'rgba(232, 168, 85, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(chosen.x1 + 0.5, chosen.y1 + 0.5, tw - 1, th - 1);
        ctx.lineWidth = 2;
        ctx.strokeStyle = 'rgba(8, 13, 11, 0.9)';
        ctx.strokeText(text, chosen.tx, chosen.ty);
        ctx.fillStyle = '#f9eed8';
        ctx.fillText(text, chosen.tx, chosen.ty);
      } else {
        // Luminous warm parchment pill with brass amber hairline and crisp dark calligraphic serif
        ctx.fillStyle = 'rgba(249, 241, 224, 0.93)';
        ctx.fillRect(chosen.x1, chosen.y1, tw, th);
        ctx.strokeStyle = 'rgba(182, 114, 42, 0.8)';
        ctx.lineWidth = 1.1;
        ctx.strokeRect(chosen.x1 + 0.5, chosen.y1 + 0.5, tw - 1, th - 1);
        ctx.fillStyle = '#1e1710';
        ctx.fillText(text, chosen.tx, chosen.ty);
      }
    };

    // Minimal whisper '？' label for undiscovered landmarks — zero bulky dark boxes!
    const placeWhisperQuestion = (mx: number, my: number, markerR: number): void => {
      if (isCompact) return;
      const qSize = Math.max(12, Math.round(fontSize * 0.98));
      ctx.font = `700 ${qSize}px "Noto Serif SC", "Songti SC", serif`;
      const tw = ctx.measureText('？').width + 6;
      const th = qSize * 1.28;
      const gap = markerR + 4.5;

      const candidates: Array<{ x1: number; y1: number; tx: number; ty: number }> = [
        { x1: mx + gap, y1: my - th * 0.5, tx: mx + gap + tw * 0.5, ty: my },
        { x1: mx - gap - tw, y1: my - th * 0.5, tx: mx - gap - tw * 0.5, ty: my },
        { x1: mx - tw * 0.5, y1: my - gap - th, tx: mx, ty: my - gap - th * 0.5 },
        { x1: mx - tw * 0.5, y1: my + gap, tx: mx, ty: my + gap + th * 0.5 },
      ];

      for (const c of candidates) {
        const rect: Rect = { x1: c.x1 - 2, y1: c.y1 - 1, x2: c.x1 + tw + 2, y2: c.y1 + th + 1 };
        if (rect.x1 < margin + 2 || rect.x2 > w - margin - 2 || rect.y1 < margin + 2 || rect.y2 > h - margin - 2) {
          continue;
        }
        if (!placedRects.some((r) => overlaps(rect, r))) {
          placedRects.push(rect);
          // Delicate translucent parchment whisper dot so '？' stays legible even over lake/ridges
          ctx.fillStyle = 'rgba(246, 238, 222, 0.78)';
          ctx.beginPath();
          ctx.arc(c.tx, c.ty, qSize * 0.56, 0, Math.PI * 2);
          ctx.fill();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = 'rgba(248, 241, 228, 0.94)';
          ctx.strokeText('？', c.tx, c.ty);
          ctx.fillStyle = 'rgba(54, 46, 38, 0.88)';
          ctx.fillText('？', c.tx, c.ty);
          return;
        }
      }
    };

    // Draw discovered landmarks FIRST (top visual priority) and undiscovered compass rings cleanly underneath
    const discoveredList = landmarks.filter((l) => l.discovered);
    const undiscoveredList = landmarks.filter((l) => !l.discovered);

    for (const lm of discoveredList) {
      const x = toX(lm.position.x);
      const y = toY(lm.position.z);
      if (x < margin || x > w - margin || y < margin || y > h - margin) continue;

      // Vivid glowing amber diamond halo
      const haloR = (isCompact ? 8.5 : 15) * scale + pulse * (isCompact ? 1.8 : 3.4);
      const glow = ctx.createRadialGradient(x, y, 1, x, y, haloR);
      glow.addColorStop(0, `rgba(242, 168, 66, ${0.62 + pulse * 0.16})`);
      glow.addColorStop(0.55, 'rgba(228, 138, 46, 0.25)');
      glow.addColorStop(1, 'rgba(228, 138, 46, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Crisp warm amber expedition diamond
      const d = (isCompact ? 3.8 : 6.8) * scale;
      ctx.beginPath();
      ctx.moveTo(x, y - d);
      ctx.lineTo(x + d, y);
      ctx.lineTo(x, y + d);
      ctx.lineTo(x - d, y);
      ctx.closePath();
      ctx.fillStyle = '#e88c36';
      ctx.fill();
      ctx.strokeStyle = '#fff8ea';
      ctx.lineWidth = Math.max(1.2, 1.5 * scale);
      ctx.stroke();

      // Deep ink outer outline for contrast over snow & parchment
      ctx.strokeStyle = isCompact ? 'rgba(12, 18, 15, 0.78)' : 'rgba(54, 34, 16, 0.72)';
      ctx.lineWidth = Math.max(0.7, 0.9 * scale);
      ctx.stroke();

      // Warm bright core
      ctx.fillStyle = '#fff8e8';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.3, d * 0.3), 0, Math.PI * 2);
      ctx.fill();

      reserveMarkerCircle(x, y, d + 4);
      placeDiscoveredLabel(lm.name, x, y, d);
    }

    for (const lm of undiscoveredList) {
      const x = toX(lm.position.x);
      const y = toY(lm.position.z);
      if (x < margin || x > w - margin || y < margin || y > h - margin) continue;

      // Clean, subtle dotted compass-rose ring (NO bulky dark box!)
      const r = (isCompact ? 3.2 : 5.8) * scale;

      if (!isCompact) {
        // Delicate dashed survey ring + cream parchment backing dot
        ctx.fillStyle = 'rgba(244, 236, 220, 0.52)';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.setLineDash([2.4, 2.2]);
        ctx.strokeStyle = 'rgba(68, 58, 46, 0.82)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Subtle compass ticks
        const cr = r * 1.15;
        ctx.strokeStyle = 'rgba(68, 58, 46, 0.72)';
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(x, y - cr);
        ctx.lineTo(x, y + cr);
        ctx.moveTo(x - cr, y);
        ctx.lineTo(x + cr, y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(148, 96, 48, 0.72)';
        ctx.beginPath();
        ctx.arc(x, y, 1.4 * scale, 0, Math.PI * 2);
        ctx.fill();

        reserveMarkerCircle(x, y, r + 4);
        placeWhisperQuestion(x, y, r);
      } else {
        // Compact minimap: tiny delicate survey ring
        ctx.strokeStyle = 'rgba(250, 240, 222, 0.82)';
        ctx.fillStyle = 'rgba(18, 25, 20, 0.55)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = 'rgba(242, 184, 102, 0.72)';
        ctx.beginPath();
        ctx.arc(x, y, 1.1 * scale, 0, Math.PI * 2);
        ctx.fill();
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
    minDim: number,
    isCompact: boolean
  ): void {
    const px = toX(playerPos.x);
    const py = toY(playerPos.z);
    const scale = Math.max(0.76, minDim / 320);
    const now = performance.now();

    ctx.save();
    ctx.translate(px, py);

    // Soft amber player pulse ring
    const ringR = (10 + Math.sin(now * 0.005) * 1.5) * scale;
    ctx.strokeStyle = isCompact ? 'rgba(245, 198, 122, 0.52)' : 'rgba(196, 104, 34, 0.72)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating FOV cone & directional arrow (-yaw aligns Three.js camera -Z=North to canvas up=North)
    ctx.rotate(-yaw);

    const coneLen = 24 * scale;
    const coneAngle = 0.48;
    const coneGrad = ctx.createRadialGradient(0, 0, 2 * scale, 0, 0, coneLen);
    coneGrad.addColorStop(0, isCompact ? 'rgba(246, 210, 146, 0.46)' : 'rgba(214, 118, 42, 0.45)');
    coneGrad.addColorStop(1, 'rgba(232, 168, 85, 0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, coneLen, -Math.PI / 2 - coneAngle, -Math.PI / 2 + coneAngle);
    ctx.closePath();
    ctx.fill();

    // High-contrast expedition arrowhead
    const len = 7.8 * scale;
    const halfW = 5.2 * scale;
    const notch = 3.8 * scale;
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.lineTo(halfW, len * 0.82);
    ctx.lineTo(0, notch);
    ctx.lineTo(-halfW, len * 0.82);
    ctx.closePath();

    ctx.fillStyle = '#fffaf0';
    ctx.fill();
    ctx.lineWidth = Math.max(1.6, 2.0 * scale);
    ctx.strokeStyle = '#e68c36';
    ctx.stroke();

    ctx.strokeStyle = '#16120d';
    ctx.lineWidth = Math.max(0.9, 1.1 * scale);
    ctx.stroke();

    ctx.restore();
  }
}
