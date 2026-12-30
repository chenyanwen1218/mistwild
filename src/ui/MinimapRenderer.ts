import type { GameSnapshot, LandmarkInfo, PlacedStructure, Vec3 } from '../types/game';
import { DEFAULT_LANDMARKS, WORLD_CONFIG } from '../types/game';

export interface MinimapRenderOptions {
  structures?: PlacedStructure[];
  playerPos?: Vec3;
  playerYaw?: number;
  playerWarmingByFire?: boolean;
  nearestFireDistance?: number;
  summitBeaconLit?: boolean;
  /** When true on a compact canvas, force the full valley map instead of 110m local crop */
  forceFullMap?: boolean;
  /** When true on compact minimap, snap camera crop immediately instead of smooth follow */
  snapCenter?: boolean;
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

interface Point2D {
  x: number;
  y: number;
}

interface ResolvedStructure {
  rawX: number;
  rawY: number;
  drawX: number;
  drawY: number;
  structure: PlacedStructure;
}

interface ResolvedLandmark {
  rawX: number;
  rawY: number;
  drawX: number;
  drawY: number;
  lm: LandmarkInfo;
  discovered: boolean;
}

const LOCAL_MINIMAP_SPAN_M = 110;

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
  private readonly sampleGridRes = 192;
  private readonly masterRes = 768;

  // Smooth live follow state for the 110m player-centered HUD minimap
  private followInitialized = false;
  private smoothCenterX: number = WORLD_CONFIG.SPAWN_POS.x;
  private smoothCenterZ: number = WORLD_CONFIG.SPAWN_POS.z;
  private lastFollowTimeMs = 0;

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
    this.followInitialized = false;
  }

  sampleHeightAt(x: number, z: number): number {
    return this.heightSampler(x, z);
  }

  /**
   * Renders the compact HUD minimap as a live, smoothly following, player-centered
   * 110m x 110m local topographic crop with clear cardinal N indicator, nearby campfire glow,
   * landmarks within local range, and a crisp cyan-amber player arrow.
   */
  renderMinimap(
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
    const margin = Math.max(4, Math.round(minDim * 0.045));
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
    const isNight = Boolean(snapshot.atmosphere?.isNight);
    const summitLit = Boolean(
      options?.summitBeaconLit ??
        (snapshot as GameSnapshot & { summitBeaconLit?: boolean; summitFireLit?: boolean }).summitBeaconLit ??
        (snapshot as GameSnapshot & { summitFireLit?: boolean }).summitFireLit
    );

    // Smooth player-centered camera tracking (snaps immediately on spawn/teleport/snapCenter)
    const nowMs = performance.now();
    const jumpDist = Math.hypot(playerPos.x - this.smoothCenterX, playerPos.z - this.smoothCenterZ);
    if (!this.followInitialized || options?.snapCenter || jumpDist > 24) {
      this.smoothCenterX = playerPos.x;
      this.smoothCenterZ = playerPos.z;
      this.followInitialized = true;
      this.lastFollowTimeMs = nowMs;
    } else {
      const dt = Math.min(0.25, Math.max(0.004, (nowMs - this.lastFollowTimeMs) / 1000));
      const alpha = 1 - Math.exp(-dt * 14);
      this.smoothCenterX += (playerPos.x - this.smoothCenterX) * alpha;
      this.smoothCenterZ += (playerPos.z - this.smoothCenterZ) * alpha;
      this.lastFollowTimeMs = nowMs;
    }

    const span = LOCAL_MINIMAP_SPAN_M;
    const halfSpan = span * 0.5;
    const bounds: MapBounds = {
      minX: this.smoothCenterX - halfSpan,
      maxX: this.smoothCenterX + halfSpan,
      minZ: this.smoothCenterZ - halfSpan,
      maxZ: this.smoothCenterZ + halfSpan,
      span,
    };

    const toX = (wx: number) => margin + ((wx - bounds.minX) / bounds.span) * mapW;
    const toY = (wz: number) => margin + ((wz - bounds.minZ) / bounds.span) * mapH;

    ctx.save();
    ctx.clearRect(0, 0, w, h);

    // 1. Deep alpine obsidian-pine matte backing (never white snow corners!)
    const bgGrad = ctx.createLinearGradient(0, 0, w, h);
    bgGrad.addColorStop(0, '#14201a');
    bgGrad.addColorStop(1, '#0b120e');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. Blit the exact 110m x 110m local topographic crop from the high-res master sheet
    const master = this.getOrBuildMasterMap();
    const fullHalf = WORLD_CONFIG.HALF_SIZE;
    const fullSize = WORLD_CONFIG.SIZE;

    const rawSrcX = ((bounds.minX + fullHalf) / fullSize) * this.masterRes;
    const rawSrcY = ((bounds.minZ + fullHalf) / fullSize) * this.masterRes;
    const srcSize = (bounds.span / fullSize) * this.masterRes;

    // Clamp source rect inside master map and adjust destination rect cleanly if player is near world edge
    const clampedSrcX1 = Math.max(0, Math.min(this.masterRes - 1, rawSrcX));
    const clampedSrcY1 = Math.max(0, Math.min(this.masterRes - 1, rawSrcY));
    const clampedSrcX2 = Math.max(clampedSrcX1 + 1, Math.min(this.masterRes, rawSrcX + srcSize));
    const clampedSrcY2 = Math.max(clampedSrcY1 + 1, Math.min(this.masterRes, rawSrcY + srcSize));

    const dstX1 = margin + ((clampedSrcX1 - rawSrcX) / srcSize) * mapW;
    const dstY1 = margin + ((clampedSrcY1 - rawSrcY) / srcSize) * mapH;
    const dstW = ((clampedSrcX2 - clampedSrcX1) / srcSize) * mapW;
    const dstH = ((clampedSrcY2 - clampedSrcY1) / srcSize) * mapH;

    ctx.save();
    ctx.beginPath();
    ctx.rect(margin, margin, mapW, mapH);
    ctx.clip();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(master, clampedSrcX1, clampedSrcY1, clampedSrcX2 - clampedSrcX1, clampedSrcY2 - clampedSrcY1, dstX1, dstY1, dstW, dstH);
    ctx.restore();

    // 3. Clipped interior local cartography layer
    ctx.save();
    ctx.beginPath();
    ctx.rect(margin, margin, mapW, mapH);
    ctx.clip();

    // Crisp local 20m survey coordinate grid
    this.drawVisibleGrid(ctx, margin, margin, mapW, mapH, bounds, toX, toY, true);

    // Visible dotted wilderness footpaths within the 110m window
    this.drawWildernessFootpaths(ctx, landmarks, toX, toY, true);

    // Subtle night cool midnight glaze to harmonize with starry alpine night
    if (isNight) {
      ctx.fillStyle = 'rgba(8, 20, 38, 0.28)';
      ctx.fillRect(margin, margin, mapW, mapH);
    }

    // Soft dark-forest radar vignette at edges (eliminates any bright rim feel)
    const vig = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      minDim * 0.24,
      w * 0.5,
      h * 0.5,
      minDim * 0.68
    );
    vig.addColorStop(0, 'rgba(0, 0, 0, 0)');
    vig.addColorStop(0.76, 'rgba(10, 17, 13, 0.14)');
    vig.addColorStop(1, 'rgba(8, 14, 11, 0.54)');
    ctx.fillStyle = vig;
    ctx.fillRect(margin, margin, mapW, mapH);

    // Frame ticks inside neatline
    this.drawMapFrameAndGrid(ctx, w, h, margin, mapW, mapH, true);

    // Player arrow center in local crop
    const playerMapX = toX(playerPos.x);
    const playerMapY = toY(playerPos.z);
    const placedIcons: Array<{ x: number; y: number; r: number }> = [
      { x: playerMapX, y: playerMapY, r: Math.max(8.5, minDim * 0.058) },
    ];

    // Resolve & draw nearby built structures (accurate 110m campfire warmth glow + de-overlapped!)
    const resolvedStructures = this.resolveStructurePositions(
      structures,
      snapshot,
      toX,
      toY,
      margin,
      w,
      h,
      playerMapX,
      playerMapY,
      Math.max(12, minDim * 0.088),
      placedIcons
    );
    this.drawStructures(ctx, resolvedStructures, minDim, bounds.span, true, placedIcons);

    // Resolve & draw landmarks visible inside the 110m local crop (de-overlapped from player & campfire!)
    const localLandmarks = landmarks.filter((lm) => {
      const lx = toX(lm.position.x);
      const ly = toY(lm.position.z);
      return lx >= margin + 5 && lx <= w - margin - 5 && ly >= margin + 5 && ly <= h - margin - 5;
    });
    const resolvedLandmarks = this.resolveLandmarkPositions(
      localLandmarks,
      toX,
      toY,
      margin,
      w,
      h,
      playerMapX,
      playerMapY,
      Math.max(11, minDim * 0.082),
      true,
      placedIcons
    );
    this.drawLandmarks(
      ctx,
      resolvedLandmarks,
      w,
      h,
      margin,
      true,
      playerMapX,
      playerMapY,
      [],
      new Set<string>(),
      summitLit
    );

    // Draw crisp cyan-amber player arrow + subtle FOV cone dead-center!
    this.drawPlayerMarker(ctx, playerPos, playerYaw, toX, toY, minDim, true);

    ctx.restore(); // end interior clip

    // 4. Clear Cardinal N Compass Badge + Local 20m Scale Bar
    this.drawLocalMinimapChrome(ctx, w, h, margin, mapW, mapH, bounds);

    // Subtle brass hairline neatline
    ctx.strokeStyle = 'rgba(232, 200, 152, 0.42)';
    ctx.lineWidth = Math.max(1, minDim / 200);
    ctx.strokeRect(margin + 0.5, margin + 0.5, mapW - 1, mapH - 1);

    ctx.restore();
  }

  /**
   * Renders the full Swiss Alpine parchment topographic Field Map ([M]) OR automatically
   * delegates compact HUD canvases to the live 110m player-centered `renderMinimap`.
   */
  render(
    canvas: HTMLCanvasElement,
    snapshot: GameSnapshot,
    options?: MinimapRenderOptions
  ): void {
    if (!canvas) return;
    if (canvas.width < 16) canvas.width = 160;
    if (canvas.height < 16) canvas.height = 160;

    const w = canvas.width;
    const h = canvas.height;
    const minDim = Math.min(w, h);
    const isCompact = minDim < 220 && !options?.forceFullMap;

    if (isCompact) {
      this.renderMinimap(canvas, snapshot, options);
      return;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const margin = Math.max(6, Math.round(minDim * 0.04));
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
    const summitLit = Boolean(
      options?.summitBeaconLit ??
        (snapshot as GameSnapshot & { summitBeaconLit?: boolean; summitFireLit?: boolean }).summitBeaconLit ??
        (snapshot as GameSnapshot & { summitFireLit?: boolean }).summitFireLit
    );

    // Curated alpine valley sheet (~216m x 216m around landmarks & lake, expanding if needed)
    const bounds = this.computeFullMapBounds(playerPos, structures);
    const toX = (wx: number) => margin + ((wx - bounds.minX) / bounds.span) * mapW;
    const toY = (wz: number) => margin + ((wz - bounds.minZ) / bounds.span) * mapH;

    // 1. Warm alpine linen parchment survey matting (Ghost of Tsushima / Swiss Alpine Club style)
    ctx.save();
    ctx.clearRect(0, 0, w, h);

    const pGrad = ctx.createLinearGradient(0, 0, w, h);
    pGrad.addColorStop(0, '#e4d8c2');
    pGrad.addColorStop(0.5, '#d6c7ac');
    pGrad.addColorStop(1, '#c7b698');
    ctx.fillStyle = pGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle aged paper fibers along margin
    ctx.fillStyle = 'rgba(116, 94, 66, 0.09)';
    for (let i = 0; i < 110; i++) {
      const gx = hash2(i * 1.7, 3.1) * w;
      const gy = hash2(i * 2.3, 7.7) * h;
      ctx.fillRect(gx, gy, 1.5, 1.5);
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

    // 3. Clip interior map layer
    ctx.save();
    ctx.beginPath();
    ctx.rect(margin, margin, mapW, mapH);
    ctx.clip();

    // Subtle cartographic coordinate grid & dotted wilderness footpaths
    this.drawVisibleGrid(ctx, margin, margin, mapW, mapH, bounds, toX, toY, false);
    this.drawWildernessFootpaths(ctx, landmarks, toX, toY, false);
    this.drawMapFrameAndGrid(ctx, w, h, margin, mapW, mapH, false);

    // 4. Collision & Label Registry (placedRects) + Radial Icon De-Overlap Solver (>= 16px!)
    const playerMapX = toX(playerPos.x);
    const playerMapY = toY(playerPos.z);
    const playerPadR = Math.max(13, Math.round(minDim * 0.032));

    const placedRects: Rect[] = [
      { x1: playerMapX - playerPadR, y1: playerMapY - playerPadR, x2: playerMapX + playerPadR, y2: playerMapY + playerPadR },
      // Reserve top-right compass rose zone with extra breathing room
      { x1: w - margin - 56, y1: margin, x2: w - margin, y2: margin + 58 },
      // Reserve bottom-left scale bar zone
      { x1: margin, y1: margin + mapH - 34, x2: margin + 128, y2: margin + mapH },
    ];

    const placedIconCircles: Array<{ x: number; y: number; r: number }> = [
      { x: playerMapX, y: playerMapY, r: playerPadR + 1 },
    ];

    // Resolve ALL structures with >= 18px radial separation from player & each other, and register their rects!
    const minIconSepPx = Math.max(17, Math.round(minDim * 0.042));
    const resolvedStructures = this.resolveStructurePositions(
      structures,
      snapshot,
      toX,
      toY,
      margin,
      w,
      h,
      playerMapX,
      playerMapY,
      minIconSepPx,
      placedIconCircles
    );
    for (const rs of resolvedStructures) {
      const iconPad = 10;
      placedRects.push({ x1: rs.drawX - iconPad, y1: rs.drawY - iconPad, x2: rs.drawX + iconPad, y2: rs.drawY + iconPad });
    }

    // Resolve ALL landmarks with >= 18px radial separation from player, structures & each other, and register their rects!
    const resolvedLandmarks = this.resolveLandmarkPositions(
      landmarks,
      toX,
      toY,
      margin,
      w,
      h,
      playerMapX,
      playerMapY,
      minIconSepPx,
      false,
      placedIconCircles
    );

    // Register every landmark icon's collision box BEFORE drawing any text labels!
    for (const rl of resolvedLandmarks) {
      const r = rl.discovered ? 13 : 11;
      placedRects.push({ x1: rl.drawX - r, y1: rl.drawY - r, x2: rl.drawX + r, y2: rl.drawY + r });
    }

    // 5. Draw icons in crisp non-overlapping layout (structures -> landmarks -> player arrow)
    this.drawStructures(ctx, resolvedStructures, minDim, bounds.span, false, []);
    const drawnTexts = new Set<string>();

    // 6. Geographic cartographic labels — KILL DUPLICATE 镜水冰湖 when mirrorwater_tarn is discovered!
    this.drawGeographicLabels(ctx, landmarks, toX, toY, w, h, margin, placedRects, drawnTexts);

    // 7. Five landmarks (discovered = amber diamond + SINGLE crisp nameplate; undiscovered = dashed compass ring + '？')
    this.drawLandmarks(
      ctx,
      resolvedLandmarks,
      w,
      h,
      margin,
      false,
      playerMapX,
      playerMapY,
      placedRects,
      drawnTexts,
      summitLit
    );

    // 8. Crisp rotating player expedition arrow + FOV view cone
    this.drawPlayerMarker(ctx, playerPos, playerYaw, toX, toY, minDim, false);

    // 9. Gentle warm antique parchment vignette inside neatline
    const vig = ctx.createRadialGradient(
      w * 0.5,
      h * 0.5,
      minDim * 0.34,
      w * 0.5,
      h * 0.5,
      minDim * 0.78
    );
    vig.addColorStop(0, 'rgba(255, 248, 234, 0)');
    vig.addColorStop(1, 'rgba(112, 86, 52, 0.21)');
    ctx.fillStyle = vig;
    ctx.fillRect(margin, margin, mapW, mapH);

    ctx.restore(); // end interior clip

    // 10. Compass North Rose & Scale Bar
    this.drawCompassAndScale(ctx, w, h, margin, mapW, mapH, bounds, false);

    // Outer double hairline antique survey frame
    ctx.strokeStyle = 'rgba(92, 74, 50, 0.6)';
    ctx.lineWidth = Math.max(1, minDim / 280);
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);
    ctx.strokeStyle = 'rgba(146, 108, 62, 0.34)';
    ctx.lineWidth = 1;
    ctx.strokeRect(2.5, 2.5, w - 5, h - 5);

    ctx.restore();
  }

  /**
   * Resolves non-overlapping screen positions for built structures (campfires, shelters, cairns)
   * using iterative radial nudging so campfire dots NEVER stack onto the player arrow or landmarks.
   */
  private resolveStructurePositions(
    structures: PlacedStructure[],
    snapshot: GameSnapshot,
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    margin: number,
    w: number,
    h: number,
    playerMapX: number,
    playerMapY: number,
    minSepPx: number,
    placedCircles: Array<{ x: number; y: number; r: number }>
  ): ResolvedStructure[] {
    const list: PlacedStructure[] = [];
    if (structures.length > 0) {
      list.push(...structures);
    } else if (snapshot.craftedStructuresCount > 0 && snapshot.vitals.isWarmingByFire && snapshot.nearestFireDistance < 9) {
      const playerPos = snapshot.player.position;
      const playerYaw = snapshot.player.yaw;
      const dist = Math.min(snapshot.nearestFireDistance, 5);
      list.push({
        id: 'fallback_campfire',
        type: 'campfire',
        x: playerPos.x - Math.sin(playerYaw) * dist,
        y: playerPos.y,
        z: playerPos.z - Math.cos(playerYaw) * dist,
        rotationY: 0,
        fuel: 1,
        lit: true,
        warmthRadius: 7,
        heatOutput: 1,
      });
    }

    const resolved: ResolvedStructure[] = [];
    for (let i = 0; i < list.length; i++) {
      const s = list[i];
      const rawX = toX(s.x);
      const rawY = toY(s.z);
      if (rawX < margin - 4 || rawX > w - margin + 4 || rawY < margin - 4 || rawY > h - margin + 4) {
        continue;
      }

      const structR = s.type === 'campfire' ? 8.5 : 8;
      const nudged = this.radialDeOverlap(
        rawX,
        rawY,
        minSepPx,
        margin + structR + 2,
        w - margin - structR - 2,
        margin + structR + 2,
        h - margin - structR - 2,
        playerMapX,
        playerMapY,
        i * 1.4 - Math.PI * 0.5,
        placedCircles
      );
      placedCircles.push({ x: nudged.x, y: nudged.y, r: structR });
      resolved.push({ rawX, rawY, drawX: nudged.x, drawY: nudged.y, structure: s });
    }
    return resolved;
  }

  /**
   * Resolves non-overlapping screen positions for landmark diamonds / compass rings so landmark icons
   * NEVER overlap the player arrow, campfires, or each other (minimum >= 16px center separation).
   */
  private resolveLandmarkPositions(
    landmarks: LandmarkInfo[],
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    margin: number,
    w: number,
    h: number,
    playerMapX: number,
    playerMapY: number,
    minSepPx: number,
    isCompact: boolean,
    placedCircles: Array<{ x: number; y: number; r: number }>
  ): ResolvedLandmark[] {
    const resolved: ResolvedLandmark[] = [];
    // Process discovered landmarks first so they claim optimal placement before undiscovered pips
    const ordered = [
      ...landmarks.filter((l) => l.discovered),
      ...landmarks.filter((l) => !l.discovered),
    ];

    for (let i = 0; i < ordered.length; i++) {
      const lm = ordered[i];
      const rawX = toX(lm.position.x);
      const rawY = toY(lm.position.z);
      if (rawX < margin || rawX > w - margin || rawY < margin || rawY > h - margin) continue;

      const markerR = isCompact ? 6.5 : 10.5;
      // For Mirrorwater Tarn when player stands right beside it, prefer nudging gently NE into open lake water
      let fallbackAngle = -Math.PI * 0.35 + i * 1.1;
      if (lm.id === 'mirrorwater_tarn' && Math.hypot(rawX - playerMapX, rawY - playerMapY) < minSepPx * 1.35) {
        fallbackAngle = -Math.PI * 0.28;
      }

      const nudged = this.radialDeOverlap(
        rawX,
        rawY,
        minSepPx,
        margin + markerR + 3,
        w - margin - markerR - 3,
        margin + markerR + 3,
        h - margin - markerR - 3,
        playerMapX,
        playerMapY,
        fallbackAngle,
        placedCircles
      );
      placedCircles.push({ x: nudged.x, y: nudged.y, r: markerR });
      resolved.push({ rawX, rawY, drawX: nudged.x, drawY: nudged.y, lm, discovered: lm.discovered });
    }

    return resolved;
  }

  /**
   * Pushes an icon radially outward from any conflicting icon circle (player arrow, campfires, other diamonds)
   * until center-to-center separation >= minSepPx, staying strictly inside the map neatline.
   */
  private radialDeOverlap(
    rawX: number,
    rawY: number,
    minSepPx: number,
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    playerMapX: number,
    playerMapY: number,
    fallbackAngle: number,
    placedCircles: Array<{ x: number; y: number; r: number }>
  ): Point2D {
    let x = Math.max(minX, Math.min(maxX, rawX));
    let y = Math.max(minY, Math.min(maxY, rawY));

    for (let iter = 0; iter < 16; iter++) {
      let pushed = false;
      for (const c of placedCircles) {
        const dx = x - c.x;
        const dy = y - c.y;
        const dist = Math.hypot(dx, dy);
        const required = Math.max(minSepPx, c.r + minSepPx * 0.58);
        if (dist < required) {
          let ux: number;
          let uy: number;
          if (dist > 0.35) {
            ux = dx / dist;
            uy = dy / dist;
          } else {
            ux = Math.cos(fallbackAngle + iter * 0.7);
            uy = Math.sin(fallbackAngle + iter * 0.7);
          }
          const push = (required - dist) + 1.5;
          x = Math.max(minX, Math.min(maxX, x + ux * push));
          y = Math.max(minY, Math.min(maxY, y + uy * push));
          pushed = true;
        }
      }
      if (!pushed) break;
    }

    // Guarantee explicit clearance from player arrow even when near map edges
    const pdx = x - playerMapX;
    const pdy = y - playerMapY;
    const pDist = Math.hypot(pdx, pdy);
    if (pDist < minSepPx) {
      const ang = pDist > 0.35 ? Math.atan2(pdy, pdx) : fallbackAngle;
      x = Math.max(minX, Math.min(maxX, playerMapX + Math.cos(ang) * minSepPx));
      y = Math.max(minY, Math.min(maxY, playerMapY + Math.sin(ang) * minSepPx));
    }

    return { x, y };
  }

  private computeFullMapBounds(playerPos: Vec3, structures: PlacedStructure[]): MapBounds {
    const half = WORLD_CONFIG.HALF_SIZE;
    const fullSize = WORLD_CONFIG.SIZE;

    let minX = -104;
    let maxX = 98;
    let minZ = -118;
    let maxZ = 84;

    const includePt = (x: number, z: number, pad = 18) => {
      if (x - pad < minX) minX = x - pad;
      if (x + pad > maxX) maxX = x + pad;
      if (z - pad < minZ) minZ = z - pad;
      if (z + pad > maxZ) maxZ = z + pad;
    };

    includePt(playerPos.x, playerPos.z, 22);
    for (const s of structures) {
      includePt(s.x, s.z, 16);
    }
    for (const lm of DEFAULT_LANDMARKS) {
      includePt(lm.position.x, lm.position.z, 20);
    }

    let span = Math.max(maxX - minX, maxZ - minZ, 208);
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
   * Eliminates artificial white snow-ringed outer corners — bright snowcaps appear authentically
   * on Frostspire Summit and true alpine peaks inside the valley!
   */
  private getOrBuildMasterMap(): HTMLCanvasElement {
    const baseRes = this.masterRes;
    const key = `alpine_v3_${baseRes}`;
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

    // Adaptive alpine elevation thresholds calibrated from real terrain + Frostspire Summit
    const summitRef = Math.max(28, this.cachedSummitElev);
    const bandValley = Math.max(6.5, summitRef * 0.22);
    const bandPine = Math.max(16.0, summitRef * 0.52);
    const bandRock = Math.max(24.5, summitRef * 0.76);
    const bandSnow = Math.max(29.5, summitRef * 0.92);
    const minorContour = 3.0;
    const majorContour = 12.0;

    // Light from NW for classic Swiss Alpine Survey relief hillshading
    const sunDx = -0.72;
    const sunDy = -0.69;

    for (let py = 0; py < baseRes; py++) {
      const pyUp = Math.max(0, py - 1);
      const pyDn = Math.min(baseRes - 1, py + 1);
      const wz = (py / (baseRes - 1) - 0.5) * WORLD_CONFIG.SIZE;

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
          r = 110 * (1 - depth) + 34 * depth;
          g = 176 * (1 - depth) + 104 * depth;
          b = 190 * (1 - depth) + 128 * depth;

          // Crisp concentric bathymetric depth contour rings
          const bPhase = (depth * 5.2) % 1;
          const bLine = Math.pow(Math.abs(bPhase - 0.5) * 2, 5.0);
          r += bLine * 30;
          g += bLine * 32;
          b += bLine * 30;

          // Crisp glacial shoreline gleam
          if (wMask < 0.3) {
            const shore = 1 - (wMask - 0.08) / 0.22;
            r += shore * 74;
            g += shore * 56;
            b += shore * 46;
          }
        } else {
          const wx = (px / (baseRes - 1) - 0.5) * WORLD_CONFIG.SIZE;
          const summitDist = Math.hypot(wx + 64, wz + 78);
          const radialFromValley = Math.hypot(wx * 0.94, wz * 0.94);
          const outsideValleyRim = radialFromValley > 122 && summitDist > 62;

          // Boost crisp snowcap clarity ONLY around Frostspire Summit & true inner high ridges
          // NEVER turn the outer 440m crater boundary white!
          const snowBoost = summitDist < 44 ? (1 - summitDist / 44) * 11.5 : 0;
          const effElev = outsideValleyRim ? Math.min(bandRock - 2.5, elev) : elev + snowBoost;
          const isTrueSnow = !outsideValleyRim && effElev >= bandSnow;

          if (outsideValleyRim) {
            // Deep alpine conifer highland rim (rich dark spruce-slate, ZERO bright white snow corners!)
            const t = Math.min(1, (radialFromValley - 122) / 90);
            r = 84 - t * 22;
            g = 108 - t * 22;
            b = 84 - t * 16;
          } else if (effElev < bandValley) {
            // Sunlit emerald alpine meadow floor
            const t = Math.max(0, Math.min(1, effElev / bandValley));
            r = 150 - t * 26;
            g = 178 - t * 24;
            b = 120 - t * 22;
          } else if (effElev < bandPine) {
            // Lush mossy conifer woodland slopes
            const t = (effElev - bandValley) / Math.max(1, bandPine - bandValley);
            r = 122 - t * 26;
            g = 154 - t * 28;
            b = 98 - t * 22;
          } else if (effElev < bandRock) {
            // Alpine upland heath & weathered transition
            const t = (effElev - bandPine) / Math.max(1, bandRock - bandPine);
            r = 98 + t * 36;
            g = 126 + t * 20;
            b = 82 + t * 28;
          } else if (!isTrueSnow) {
            // Cool alpine slate granite ridges
            const t = Math.max(0, Math.min(1, (effElev - bandRock) / Math.max(1, bandSnow - bandRock)));
            r = 136 - t * 24;
            g = 148 - t * 18;
            b = 134 + t * 10;
          } else {
            // Authentic Frostspire Summit alpine snowcap & glacier crest!
            const t = Math.min(1, (effElev - bandSnow) / Math.max(8, summitRef * 0.42));
            r = 194 + t * 54;
            g = 206 + t * 46;
            b = 220 + t * 34;
          }

          // Directional NW hillshading (crisp engraved Swiss relief)
          const nx = -dHx * 2.5;
          const ny = -dHy * 2.5;
          const nz = 1.0;
          const invLen = 1 / Math.hypot(nx, ny, nz);
          const shade = (nx * sunDx + ny * sunDy + nz * 0.82) * invLen;
          const delta = shade - 0.74;
          if (delta >= 0) {
            r += delta * 46;
            g += delta * 42;
            b += delta * 28;
          } else {
            r += delta * 50;
            g += delta * 44;
            b += delta * 34;
          }

          // Crisp sepia-survey elevation contours (minor 3.0m & major 12.0m)
          const cliffDamp = 1 / (1 + slopeMag * 0.9);
          const mDist = Math.abs(((elev % minorContour) + minorContour) % minorContour - minorContour * 0.5);
          const mThick = 0.22 + Math.min(0.34, slopeMag * 0.13);
          if (mDist < minorContour * 0.5 - mThick) {
            const intensity = Math.max(0, 1 - (minorContour * 0.5 - mThick - mDist) / 0.42) * cliffDamp;
            const darken = isTrueSnow ? 46 : 38;
            r -= intensity * darken;
            g -= intensity * darken * 0.96;
            b -= intensity * darken * 0.88;
          }

          const majDist = Math.abs(((elev % majorContour) + majorContour) % majorContour - majorContour * 0.5);
          const majThick = 0.35 + Math.min(0.4, slopeMag * 0.15);
          if (majDist < majorContour * 0.5 - majThick) {
            const intensity = Math.max(0, 1 - (majorContour * 0.5 - majThick - majDist) / 0.52) * cliffDamp;
            const darken = isTrueSnow ? 78 : 66;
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
            r += 46;
            g += 38;
            b += 24;
          }
        }

        // Tactile vintage parchment paper grain
        const grain = (hash2(px * 0.71, py * 0.71) - 0.5) * 10.5;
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

    // Refined two-tier engraved alpine conifer woodland clusters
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
    const count = 960;
    for (let i = 0; i < count; i++) {
      const u = 0.04 + rand() * 0.92;
      const v = 0.04 + rand() * 0.92;
      const wx = -half + u * size;
      const wz = -half + v * size;

      const px = Math.min(w - 1, Math.floor(u * w));
      const py = Math.min(h - 1, Math.floor(v * h));
      const idx = py * w + px;
      const elev = fullH[idx];
      const wMask = fullW[idx];

      if (wMask > 0.05 || elev < 2.2 || elev > Math.min(26, pineMaxElev + 5)) continue;

      const spawnD = Math.hypot(wx - WORLD_CONFIG.SPAWN_POS.x, wz - WORLD_CONFIG.SPAWN_POS.z);
      if (spawnD < 11) continue;
      const campD = Math.hypot(wx - 34, wz + 38);
      if (campD < 10) continue;
      const summitD = Math.hypot(wx + 64, wz + 78);
      if (summitD < 18) continue;

      const cluster = fbm(wx * 0.034 + 5.2, wz * 0.034 - 3.7, 2);
      if (cluster < -0.05 && rand() < 0.74) continue;

      const sx = u * w;
      const sy = v * h;
      const s = 2.5 + rand() * 2.3;

      // Subtle trunk + two-tier hand-inked Swiss survey spruce silhouette
      ctx.strokeStyle = 'rgba(54, 42, 30, 0.48)';
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.moveTo(sx, sy - s * 0.4);
      ctx.lineTo(sx, sy + s * 0.85);
      ctx.stroke();

      ctx.fillStyle = 'rgba(32, 58, 40, 0.58)';
      ctx.beginPath();
      ctx.moveTo(sx, sy - s * 1.35);
      ctx.lineTo(sx + s * 0.72, sy + s * 0.25);
      ctx.lineTo(sx - s * 0.72, sy + s * 0.25);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = 'rgba(188, 208, 164, 0.36)';
      ctx.beginPath();
      ctx.moveTo(sx - 0.35, sy - s * 1.12);
      ctx.lineTo(sx - s * 0.56, sy + s * 0.1);
      ctx.lineTo(sx + 0.1, sy + s * 0.1);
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
    ctx.strokeStyle = 'rgba(28, 72, 86, 0.5)';
    ctx.lineWidth = Math.max(5, baseRes * 0.014);
    ctx.stroke();

    // Glacial alpine stream blue
    tracePath();
    ctx.strokeStyle = 'rgba(58, 138, 164, 0.94)';
    ctx.lineWidth = Math.max(3.2, baseRes * 0.0082);
    ctx.stroke();

    // Bright snowmelt thread highlight
    tracePath();
    ctx.strokeStyle = 'rgba(228, 248, 252, 0.88)';
    ctx.lineWidth = Math.max(1.3, baseRes * 0.003);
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
    ctx.strokeStyle = isCompact ? 'rgba(232, 214, 182, 0.12)' : 'rgba(92, 74, 52, 0.13)';
    ctx.lineWidth = isCompact ? 0.75 : 0.8;
    ctx.setLineDash(isCompact ? [2, 4] : [3, 5]);
    const step = bounds.span <= 130 ? 20 : bounds.span > 300 ? 80 : 40;
    const startX = Math.ceil(bounds.minX / step) * step;
    const startZ = Math.ceil(bounds.minZ / step) * step;

    for (let wx = startX; wx <= bounds.maxX; wx += step) {
      const px = toX(wx);
      if (px > marginX + 2 && px < marginX + mapW - 2) {
        ctx.beginPath();
        ctx.moveTo(px, marginY);
        ctx.lineTo(px, marginY + mapH);
        ctx.stroke();
      }
    }
    for (let wz = startZ; wz <= bounds.maxZ; wz += step) {
      const py = toY(wz);
      if (py > marginY + 2 && py < marginY + mapH - 2) {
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
    const tarn = lmPos('mirrorwater_tarn', { x: 4.5, z: 16.5 });
    const camp = lmPos('surveyor_ruin', { x: 34, z: -38 });
    const stones = lmPos('standing_stones', { x: -58, z: -20 });
    const summit = lmPos('frostspire_summit', { x: -64, z: -78 });

    const trails: Array<Array<{ x: number; z: number }>> = [
      [cairn, { x: -1, z: 26 }, { x: 14, z: 22 }, { x: 28, z: 9 }, { x: 36, z: -12 }, camp],
      [cairn, { x: -26, z: 14 }, { x: -42, z: -3 }, stones],
      [stones, { x: -60, z: -40 }, { x: -55, z: -61 }, summit],
      [summit, { x: -36, z: -69 }, { x: -8, z: -56 }, { x: 16, z: -48 }, camp],
      [tarn, { x: 3, z: 21 }, { x: -1, z: 26 }],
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

    strokeAll();
    ctx.strokeStyle = isCompact ? 'rgba(18, 14, 10, 0.56)' : 'rgba(246, 238, 222, 0.82)';
    ctx.lineWidth = isCompact ? 2.6 : 3.1;
    ctx.stroke();

    strokeAll();
    ctx.strokeStyle = isCompact ? 'rgba(244, 190, 114, 0.88)' : 'rgba(148, 82, 42, 0.86)';
    ctx.lineWidth = isCompact ? 1.5 : 1.65;
    ctx.setLineDash(isCompact ? [2.8, 2.4] : [3.6, 3.2]);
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
    ctx.strokeStyle = isCompact ? 'rgba(232, 206, 168, 0.34)' : 'rgba(74, 58, 40, 0.58)';
    ctx.lineWidth = Math.max(1, Math.min(w, h) / 280);
    ctx.strokeRect(margin + 0.5, margin + 0.5, mapW - 1, mapH - 1);

    ctx.strokeStyle = isCompact ? 'rgba(232, 168, 85, 0.52)' : 'rgba(146, 98, 44, 0.72)';
    ctx.lineWidth = 1.1;
    const tick = isCompact ? 3.5 : 6.5;
    for (const t of [0.25, 0.5, 0.75]) {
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

    if (!isCompact) {
      const bLen = 10;
      ctx.strokeStyle = 'rgba(146, 98, 44, 0.84)';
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

  /**
   * Draws crisp cardinal N badge and local 20m survey scale bar on the 110m HUD minimap.
   */
  private drawLocalMinimapChrome(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    margin: number,
    mapW: number,
    mapH: number,
    bounds: MapBounds
  ): void {
    ctx.save();

    // Clear Cardinal "N / 北" medallion in top-right corner of minimap
    const cx = w - margin - Math.max(11, Math.round(w * 0.085));
    const cy = margin + Math.max(11, Math.round(h * 0.085));
    const r = Math.max(8.5, Math.round(w * 0.064));

    ctx.fillStyle = 'rgba(11, 18, 14, 0.86)';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(232, 184, 112, 0.72)';
    ctx.lineWidth = 1.1;
    ctx.stroke();

    // Tiny North pointer triangle above N
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.78);
    ctx.lineTo(cx + r * 0.32, cy - r * 0.16);
    ctx.lineTo(cx, cy - r * 0.32);
    ctx.lineTo(cx - r * 0.32, cy - r * 0.16);
    ctx.closePath();
    ctx.fillStyle = '#f2a64c';
    ctx.fill();

    ctx.font = `700 ${Math.max(8, Math.round(w * 0.058))}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillStyle = '#f6efe2';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('N', cx, cy + r * 0.84);

    // Crisp local 20m scale bar in bottom-left corner of minimap
    const barMeters = 20;
    const barPx = Math.max(12, Math.min(mapW * 0.34, (barMeters / bounds.span) * mapW));
    const sx = margin + 5;
    const sy = margin + mapH - 5;

    ctx.fillStyle = 'rgba(11, 18, 14, 0.78)';
    ctx.fillRect(sx - 3, sy - 12, barPx + 16, 15);
    ctx.strokeStyle = 'rgba(238, 218, 184, 0.88)';
    ctx.lineWidth = 1.15;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 3.5);
    ctx.lineTo(sx, sy);
    ctx.lineTo(sx + barPx, sy);
    ctx.lineTo(sx + barPx, sy - 3.5);
    ctx.stroke();

    ctx.font = `600 ${Math.max(7, Math.round(w * 0.049))}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillStyle = '#f4e8d4';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText('20m', sx + barPx + 3, sy - 1.5);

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
    const cx = margin + mapW - 24;
    const cy = margin + 27;
    const r = 10.8;

    // Vintage compass rose backing disc
    ctx.fillStyle = 'rgba(244, 236, 220, 0.92)';
    ctx.beginPath();
    ctx.arc(cx, cy + 3, r + 7.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(112, 86, 54, 0.62)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.strokeStyle = 'rgba(116, 92, 62, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.85, cy + 3);
    ctx.lineTo(cx + r * 0.85, cy + 3);
    ctx.stroke();

    // North needle
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.92);
    ctx.lineTo(cx + r * 0.46, cy + r * 0.66);
    ctx.lineTo(cx, cy + r * 0.26);
    ctx.lineTo(cx - r * 0.46, cy + r * 0.66);
    ctx.closePath();
    ctx.fillStyle = '#b55a2c';
    ctx.fill();
    ctx.strokeStyle = 'rgba(42, 32, 22, 0.84)';
    ctx.lineWidth = 0.9;
    ctx.stroke();

    ctx.font = '700 12px "Noto Serif SC", "Songti SC", serif';
    ctx.fillStyle = '#2a2016';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText('北', cx, cy - r * 0.78);

    // Dynamic survey scale bar on full Field Map
    if (!isCompact) {
      const barMeters = bounds.span <= 250 ? 50 : 100;
      const barPx = (barMeters / bounds.span) * mapW;
      const sx = margin + 12;
      const sy = margin + mapH - 12;

      ctx.fillStyle = 'rgba(244, 236, 220, 0.92)';
      ctx.fillRect(sx - 6, sy - 16, barPx + 12, 22);
      ctx.strokeStyle = 'rgba(112, 86, 54, 0.54)';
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
    resolvedStructures: ResolvedStructure[],
    minDim: number,
    mapSpanM: number,
    isCompact: boolean,
    placedCircles: Array<{ x: number; y: number; r: number }>
  ): void {
    ctx.save();
    const scale = isCompact ? Math.max(0.82, minDim / 165) : Math.max(0.76, minDim / 420);
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.005);

    for (const rs of resolvedStructures) {
      const { rawX, rawY, drawX: sx, drawY: sy, structure: s } = rs;
      const type = s.type;
      const lit = s.lit;
      const warmthRadius = s.warmthRadius || 7;

      // Subtle anchor hairline if radially nudged away from player arrow / nearby structure
      const nudgeDist = Math.hypot(sx - rawX, sy - rawY);
      if (nudgeDist > 2.2) {
        ctx.strokeStyle = isCompact ? 'rgba(246, 198, 128, 0.42)' : 'rgba(132, 86, 48, 0.52)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rawX, rawY);
        ctx.lineTo(sx, sy);
        ctx.stroke();
      }

      if (type === 'campfire') {
        if (lit) {
          // Scale campfire warmth glow accurately to visible map span (110m on HUD minimap vs ~216m on Field Map!)
          const mapRadius = Math.max(
            isCompact ? 8 : 10,
            (warmthRadius / Math.max(40, mapSpanM)) * minDim * (isCompact ? 2.15 : 1.45)
          );
          const grad = ctx.createRadialGradient(sx, sy, 1, sx, sy, mapRadius);
          grad.addColorStop(0, `rgba(248, 152, 54, ${0.52 + pulse * 0.14})`);
          grad.addColorStop(0.5, 'rgba(236, 134, 48, 0.22)');
          grad.addColorStop(1, 'rgba(232, 146, 62, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(sx, sy, mapRadius, 0, Math.PI * 2);
          ctx.fill();
        }

        const r = (isCompact ? 4.2 : 4.6) * scale;
        ctx.fillStyle = lit ? '#f08230' : '#6e6358';
        ctx.strokeStyle = isCompact ? '#0c110e' : '#241a12';
        ctx.lineWidth = 1.45;
        ctx.beginPath();
        ctx.arc(sx, sy, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        if (lit) {
          ctx.fillStyle = '#fff7dc';
          ctx.beginPath();
          ctx.arc(sx, sy, r * 0.48, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (type === 'shelter') {
        const sz = (isCompact ? 4.8 : 5.4) * scale;
        ctx.fillStyle = isCompact ? '#efe1c6' : '#8c5a36';
        ctx.strokeStyle = isCompact ? '#0c110e' : '#241a12';
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        ctx.moveTo(sx, sy - sz);
        ctx.lineTo(sx + sz * 0.95, sy + sz * 0.7);
        ctx.lineTo(sx - sz * 0.95, sy + sz * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        const sz = (isCompact ? 4.0 : 4.4) * scale;
        ctx.fillStyle = isCompact ? '#c8c4b8' : '#6f7982';
        ctx.strokeStyle = isCompact ? '#0c110e' : '#241a12';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(sx, sy - sz * 0.85);
        ctx.lineTo(sx + sz * 0.8, sy + sz * 0.7);
        ctx.lineTo(sx - sz * 0.8, sy + sz * 0.7);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      if (placedCircles.length > 0) {
        placedCircles.push({ x: sx, y: sy, r: 8 });
      }
    }

    ctx.restore();
  }

  /**
   * Draws poetic cartographic geographic calligraphy (镜水冰湖 when undiscovered, 山溪, 雾岭雪脊)
   * AND registers generous collision halos in `placedRects` BEFORE landmark labels so:
   * 1. Duplicate 镜水冰湖 is NEVER drawn when mirrorwater_tarn landmark is already discovered!
   * 2. 霜顶主峰 NEVER collides with 山溪!
   * 3. 雾岭雪脊 is crisp, high-contrast, and never hugs the map edge!
   */
  private drawGeographicLabels(
    ctx: CanvasRenderingContext2D,
    landmarks: GameSnapshot['landmarks'],
    toX: (wx: number) => number,
    toY: (wz: number) => number,
    w: number,
    h: number,
    margin: number,
    placedRects: Rect[],
    drawnTexts: Set<string>
  ): void {
    ctx.save();
    const fontSize = Math.max(13, Math.round(Math.min(w, h) * 0.032));

    const overlaps = (a: Rect, b: Rect): boolean =>
      !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);

    const registerGeoLabel = (
      text: string,
      wx: number,
      wz: number,
      color: string,
      fontScale: number,
      fontStyle: string,
      haloColor: string,
      haloWidth: number,
      rectPad: number
    ): void => {
      if (drawnTexts.has(text)) return;
      const lx = toX(wx);
      const ly = toY(wz);
      const edgeMargin = margin + 24;
      if (lx < edgeMargin || lx > w - margin - 24 || ly < margin + 18 || ly > h - margin - 18) {
        return;
      }

      const size = Math.round(fontSize * fontScale);
      ctx.font = `${fontStyle} ${size}px "Noto Serif SC", "Songti SC", "PingFang SC", serif`;
      const tw = ctx.measureText(text).width + 14;
      const th = size * 1.48;
      const rect: Rect = {
        x1: lx - tw * 0.5 - rectPad,
        y1: ly - th * 0.5 - rectPad,
        x2: lx + tw * 0.5 + rectPad,
        y2: ly + th * 0.5 + rectPad,
      };

      if (rect.x1 < margin + 8 || rect.x2 > w - margin - 8) return;
      if (placedRects.some((r) => overlaps(rect, r))) return;

      placedRects.push(rect);
      drawnTexts.add(text);

      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = haloWidth;
      ctx.strokeStyle = haloColor;
      ctx.strokeText(text, lx, ly);
      ctx.fillStyle = color;
      ctx.fillText(text, lx, ly);
    };

    // 1. MIRRORWATER TARN DUPLICATE KILL:
    //    ONLY draw blue calligraphic "镜水冰湖" in lake center when mirrorwater_tarn is NOT yet discovered!
    //    When mirrorwater_tarn IS discovered, drawLandmarks renders ONE single distinguished "镜水冰湖" label.
    const lakeLm = landmarks.find((l) => l.id === 'mirrorwater_tarn');
    if (!lakeLm || !lakeLm.discovered) {
      registerGeoLabel(
        '镜水冰湖',
        WORLD_CONFIG.LAKE_CENTER.x + 6,
        WORLD_CONFIG.LAKE_CENTER.z - 4,
        '#124b61',
        1.12,
        '700',
        'rgba(240, 249, 252, 0.96)',
        4.4,
        8
      );
    }

    // 2. Winding mountain creek label ("山 溪") placed cleanly beside the LOWER creek bend into Mirrorwater Tarn
    //    Well clear of Frostspire Summit (-64, -78) so 霜顶主峰 NEVER overlaps 山溪!
    registerGeoLabel(
      '山 溪',
      CREEK_POINTS[4].x - 10,
      CREEK_POINTS[4].z + 4,
      '#164c60',
      0.86,
      '700',
      'rgba(249, 243, 230, 0.98)',
      4.8,
      10
    );

    // 3. Alpine snow ridge calligraphy ("雾 岭 雪 脊") cleanly inset from left border with luminous halo
    registerGeoLabel(
      '雾 岭 雪 脊',
      -76,
      -42,
      '#253847',
      0.85,
      '700',
      'rgba(249, 245, 236, 0.98)',
      5.0,
      10
    );

    ctx.restore();
  }

  private drawLandmarks(
    ctx: CanvasRenderingContext2D,
    resolvedLandmarks: ResolvedLandmark[],
    w: number,
    h: number,
    margin: number,
    isCompact: boolean,
    _playerMapX: number,
    _playerMapY: number,
    placedRects: Rect[],
    drawnTexts: Set<string>,
    summitBeaconLit: boolean
  ): void {
    ctx.save();
    const minDim = Math.min(w, h);
    const scale = isCompact ? Math.max(0.84, minDim / 165) : Math.max(0.74, minDim / 410);
    const fontSize = isCompact
      ? Math.max(8, Math.round(minDim * 0.056))
      : Math.max(12, Math.round(minDim * 0.031));
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.0034);

    const overlaps = (a: Rect, b: Rect): boolean =>
      !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);

    const reserveMarkerCircle = (mx: number, my: number, r: number) => {
      placedRects.push({ x1: mx - r, y1: my - r, x2: mx + r, y2: my + r });
    };

    const placeDiscoveredLabel = (lm: LandmarkInfo, mx: number, my: number, markerR: number): void => {
      if (drawnTexts.has(lm.name)) return;
      const isLakeLabel = lm.id === 'mirrorwater_tarn';

      ctx.font = `700 ${fontSize}px "Noto Serif SC", "Songti SC", "PingFang SC", serif`;
      const tw = ctx.measureText(lm.name).width + (isCompact ? 6 : 14);
      const th = fontSize * 1.52;
      const gap = markerR + (isCompact ? 4 : 7);
      const vShift = isCompact ? fontSize * 0.95 : fontSize * 1.3;

      // For Mirrorwater Tarn, try open-lake NE/N/NW offsets first so the SINGLE 镜水冰湖 label
      // floats gracefully over the turquoise water instead of colliding with the player shore!
      const candidates: Array<{ x1: number; y1: number; align: 'left' | 'right' | 'center'; tx: number; ty: number }> = isLakeLabel
        ? [
            { x1: mx - tw * 0.5 + 4, y1: my - gap - th - 4, align: 'center', tx: mx + 4, ty: my - gap - th * 0.5 - 4 },
            { x1: mx + gap + 2, y1: my - vShift - th * 0.5, align: 'left', tx: mx + gap + 8, ty: my - vShift },
            { x1: mx - gap - tw - 2, y1: my - vShift - th * 0.5, align: 'right', tx: mx - gap - 8, ty: my - vShift },
            { x1: mx + gap, y1: my - th * 0.5, align: 'left', tx: mx + gap + 6, ty: my },
            { x1: mx - gap - tw, y1: my - th * 0.5, align: 'right', tx: mx - gap - 6, ty: my },
            { x1: mx - tw * 0.5, y1: my + gap + 4, align: 'center', tx: mx, ty: my + gap + th * 0.5 + 4 },
            { x1: mx + gap, y1: my + vShift - th * 0.5, align: 'left', tx: mx + gap + 6, ty: my + vShift },
          ]
        : [
            { x1: mx + gap, y1: my - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 3 : 7), ty: my },
            { x1: mx - gap - tw, y1: my - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 3 : 7), ty: my },
            { x1: mx - tw * 0.5, y1: my - gap - th, align: 'center', tx: mx, ty: my - gap - th * 0.5 },
            { x1: mx - tw * 0.5, y1: my + gap, align: 'center', tx: mx, ty: my + gap + th * 0.5 },
            { x1: mx + gap, y1: my - vShift - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 3 : 7), ty: my - vShift },
            { x1: mx + gap, y1: my + vShift - th * 0.5, align: 'left', tx: mx + gap + (isCompact ? 3 : 7), ty: my + vShift },
            { x1: mx - gap - tw, y1: my - vShift - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 3 : 7), ty: my - vShift },
            { x1: mx - gap - tw, y1: my + vShift - th * 0.5, align: 'right', tx: mx - gap - (isCompact ? 3 : 7), ty: my + vShift },
            { x1: mx - tw * 0.5 + vShift, y1: my - gap - th, align: 'center', tx: mx + vShift, ty: my - gap - th * 0.5 },
            { x1: mx - tw * 0.5 - vShift, y1: my + gap, align: 'center', tx: mx - vShift, ty: my + gap + th * 0.5 },
          ];

      let chosen: { x1: number; y1: number; align: 'left' | 'right' | 'center'; tx: number; ty: number } | null = null;
      for (const c of candidates) {
        const rect: Rect = { x1: c.x1, y1: c.y1, x2: c.x1 + tw, y2: c.y1 + th };
        if (rect.x1 < margin + 4 || rect.x2 > w - margin - 4 || rect.y1 < margin + 4 || rect.y2 > h - margin - 4) {
          continue;
        }
        if (!placedRects.some((r) => overlaps(rect, r))) {
          chosen = c;
          placedRects.push({ x1: rect.x1 - 4, y1: rect.y1 - 3, x2: rect.x2 + 4, y2: rect.y2 + 3 });
          break;
        }
      }

      if (!chosen) {
        if (isCompact) return;
        const rx = Math.max(margin + 5, Math.min(w - margin - tw - 5, mx + gap));
        const ry = Math.max(margin + th * 0.5 + 4, Math.min(h - margin - th * 0.5 - 4, my + vShift));
        chosen = { x1: rx, y1: ry - th * 0.5, align: 'left', tx: rx + 7, ty: ry };
        placedRects.push({ x1: rx - 4, y1: ry - th * 0.5 - 3, x2: rx + tw + 4, y2: ry + th * 0.5 + 3 });
      }

      drawnTexts.add(lm.name);

      // Delicate leader hairline connecting diamond to label if offset
      const labelCy = chosen.y1 + th * 0.5;
      const labelCx = chosen.align === 'right' ? chosen.x1 + tw : chosen.align === 'left' ? chosen.x1 : mx;
      if (Math.hypot(labelCx - mx, labelCy - my) > markerR + 8 && !isCompact) {
        ctx.strokeStyle = isLakeLabel ? 'rgba(22, 92, 118, 0.8)' : 'rgba(176, 108, 42, 0.76)';
        ctx.lineWidth = 1.15;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(labelCx, labelCy);
        ctx.stroke();
      }

      ctx.textAlign = chosen.align;
      ctx.textBaseline = 'middle';

      if (!isCompact) {
        // Luminous warm parchment pill — special distinguished glacial-teal ink accent for Mirrorwater Tarn
        ctx.fillStyle = isLakeLabel ? 'rgba(242, 250, 252, 0.95)' : 'rgba(250, 242, 226, 0.95)';
        ctx.fillRect(chosen.x1, chosen.y1, tw, th);
        ctx.strokeStyle = isLakeLabel ? 'rgba(34, 114, 142, 0.9)' : 'rgba(182, 114, 42, 0.85)';
        ctx.lineWidth = 1.25;
        ctx.strokeRect(chosen.x1 + 0.5, chosen.y1 + 0.5, tw - 1, th - 1);
        ctx.fillStyle = isLakeLabel ? '#10465c' : '#1e1710';
        ctx.fillText(lm.name, chosen.tx, chosen.ty);
      }
    };

    // Minimal whisper '？' label for undiscovered landmarks on full Field Map
    const placeWhisperQuestion = (mx: number, my: number, markerR: number): void => {
      if (isCompact) return;
      const qSize = Math.max(13, Math.round(fontSize * 1.04));
      ctx.font = `700 ${qSize}px "Noto Serif SC", "Songti SC", serif`;
      const tw = ctx.measureText('？').width + 8;
      const th = qSize * 1.32;
      const gap = markerR + 4.5;
      const diag = gap * 0.76;

      const candidates: Array<{ x1: number; y1: number; tx: number; ty: number }> = [
        { x1: mx + gap, y1: my - th * 0.5, tx: mx + gap + tw * 0.5, ty: my },
        { x1: mx - gap - tw, y1: my - th * 0.5, tx: mx - gap - tw * 0.5, ty: my },
        { x1: mx - tw * 0.5, y1: my - gap - th, tx: mx, ty: my - gap - th * 0.5 },
        { x1: mx - tw * 0.5, y1: my + gap, tx: mx, ty: my + gap + th * 0.5 },
        { x1: mx + diag, y1: my - diag - th, tx: mx + diag + tw * 0.5, ty: my - diag - th * 0.5 },
        { x1: mx + diag, y1: my + diag, tx: mx + diag + tw * 0.5, ty: my + diag + th * 0.5 },
        { x1: mx - diag - tw, y1: my - diag - th, tx: mx - diag - tw * 0.5, ty: my - diag - th * 0.5 },
        { x1: mx - diag - tw, y1: my + diag, tx: mx - diag - tw * 0.5, ty: my + diag + th * 0.5 },
      ];

      for (const c of candidates) {
        const rect: Rect = { x1: c.x1 - 2, y1: c.y1 - 1, x2: c.x1 + tw + 2, y2: c.y1 + th + 1 };
        if (rect.x1 < margin + 2 || rect.x2 > w - margin - 2 || rect.y1 < margin + 2 || rect.y2 > h - margin - 2) {
          continue;
        }
        if (!placedRects.some((r) => overlaps(rect, r))) {
          placedRects.push(rect);
          ctx.fillStyle = 'rgba(246, 238, 222, 0.9)';
          ctx.beginPath();
          ctx.arc(c.tx, c.ty, qSize * 0.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(112, 86, 54, 0.42)';
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.lineWidth = 2.4;
          ctx.strokeStyle = 'rgba(248, 241, 228, 0.96)';
          ctx.strokeText('？', c.tx, c.ty);
          ctx.fillStyle = 'rgba(46, 38, 30, 0.94)';
          ctx.fillText('？', c.tx, c.ty);
          return;
        }
      }
    };

    // Draw discovered landmarks FIRST, then undiscovered survey rings
    const discoveredList = resolvedLandmarks.filter((r) => r.discovered);
    const undiscoveredList = resolvedLandmarks.filter((r) => !r.discovered);

    for (const rl of discoveredList) {
      const x = rl.drawX;
      const y = rl.drawY;
      const isSummitBeacon = rl.lm.id === 'frostspire_summit' && summitBeaconLit;

      // Subtle anchor tick if landmark diamond was radially de-overlapped from exact world coords
      if (Math.hypot(x - rl.rawX, y - rl.rawY) > 2.2) {
        ctx.strokeStyle = isCompact ? 'rgba(242, 178, 96, 0.46)' : 'rgba(162, 98, 40, 0.54)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(rl.rawX, rl.rawY);
        ctx.lineTo(x, y);
        ctx.stroke();
      }

      // Radiant amber diamond halo (extra fiery golden aura when Frostspire Beacon is lit!)
      const haloR = (isSummitBeacon ? (isCompact ? 15 : 23) : isCompact ? 9.5 : 15.5) * scale + pulse * (isCompact ? 2.2 : 3.8);
      const glow = ctx.createRadialGradient(x, y, 1, x, y, haloR);
      glow.addColorStop(0, isSummitBeacon ? `rgba(255, 198, 96, ${0.82 + pulse * 0.14})` : `rgba(244, 170, 68, ${0.64 + pulse * 0.16})`);
      glow.addColorStop(0.55, 'rgba(232, 138, 44, 0.26)');
      glow.addColorStop(1, 'rgba(228, 138, 46, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(x, y, haloR, 0, Math.PI * 2);
      ctx.fill();

      // Crisp warm amber expedition diamond
      const d = (isCompact ? 4.2 : 7.0) * scale;
      ctx.beginPath();
      ctx.moveTo(x, y - d);
      ctx.lineTo(x + d, y);
      ctx.lineTo(x, y + d);
      ctx.lineTo(x - d, y);
      ctx.closePath();
      ctx.fillStyle = isSummitBeacon ? '#ff9c3b' : '#e88c36';
      ctx.fill();
      ctx.strokeStyle = '#fff8ea';
      ctx.lineWidth = Math.max(1.25, 1.6 * scale);
      ctx.stroke();

      ctx.strokeStyle = isCompact ? 'rgba(10, 16, 13, 0.86)' : 'rgba(54, 34, 16, 0.76)';
      ctx.lineWidth = Math.max(0.8, 1.0 * scale);
      ctx.stroke();

      ctx.fillStyle = '#fff8e8';
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1.4, d * 0.32), 0, Math.PI * 2);
      ctx.fill();

      if (!isCompact) {
        reserveMarkerCircle(x, y, d + 4);
        placeDiscoveredLabel(rl.lm, x, y, d);
      }
    }

    for (const rl of undiscoveredList) {
      const x = rl.drawX;
      const y = rl.drawY;
      const r = (isCompact ? 3.6 : 5.8) * scale;

      if (!isCompact) {
        ctx.fillStyle = 'rgba(244, 236, 220, 0.56)';
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();

        ctx.save();
        ctx.setLineDash([2.4, 2.2]);
        ctx.strokeStyle = 'rgba(68, 58, 46, 0.84)';
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        const cr = r * 1.15;
        ctx.strokeStyle = 'rgba(68, 58, 46, 0.74)';
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(x, y - cr);
        ctx.lineTo(x, y + cr);
        ctx.moveTo(x - cr, y);
        ctx.lineTo(x + cr, y);
        ctx.stroke();

        ctx.fillStyle = 'rgba(148, 96, 48, 0.76)';
        ctx.beginPath();
        ctx.arc(x, y, 1.4 * scale, 0, Math.PI * 2);
        ctx.fill();

        reserveMarkerCircle(x, y, r + 4);
        placeWhisperQuestion(x, y, r);
      } else {
        ctx.strokeStyle = 'rgba(250, 240, 222, 0.88)';
        ctx.fillStyle = 'rgba(16, 24, 19, 0.62)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = 'rgba(242, 184, 102, 0.8)';
        ctx.beginPath();
        ctx.arc(x, y, 1.3 * scale, 0, Math.PI * 2);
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
    const scale = isCompact ? Math.max(0.95, minDim / 165) : Math.max(0.82, minDim / 380);
    const now = performance.now();

    ctx.save();
    ctx.translate(px, py);

    // Subtle cyan-amber player pulse ring
    const ringR = ((isCompact ? 11.5 : 11.5) + Math.sin(now * 0.005) * 1.5) * scale;
    ctx.strokeStyle = isCompact ? 'rgba(116, 212, 236, 0.78)' : 'rgba(196, 104, 34, 0.74)';
    ctx.lineWidth = isCompact ? 1.65 : 1.55;
    ctx.beginPath();
    ctx.arc(0, 0, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Rotating cyan-amber FOV cone & directional arrow (-yaw maps Three.js -Z=North to canvas up=North)
    ctx.rotate(-yaw);

    const coneLen = (isCompact ? 26 : 25) * scale;
    const coneAngle = 0.48;
    const coneGrad = ctx.createRadialGradient(0, 0, 2 * scale, 0, 0, coneLen);
    coneGrad.addColorStop(0, isCompact ? 'rgba(114, 214, 240, 0.56)' : 'rgba(214, 118, 42, 0.45)');
    coneGrad.addColorStop(0.65, isCompact ? 'rgba(242, 174, 92, 0.22)' : 'rgba(232, 168, 85, 0.14)');
    coneGrad.addColorStop(1, 'rgba(232, 168, 85, 0)');
    ctx.fillStyle = coneGrad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, coneLen, -Math.PI / 2 - coneAngle, -Math.PI / 2 + coneAngle);
    ctx.closePath();
    ctx.fill();

    // Crisp cyan-amber expedition arrowhead
    const len = (isCompact ? 8.4 : 8.2) * scale;
    const halfW = (isCompact ? 5.6 : 5.4) * scale;
    const notch = 3.8 * scale;
    ctx.beginPath();
    ctx.moveTo(0, -len);
    ctx.lineTo(halfW, len * 0.82);
    ctx.lineTo(0, notch);
    ctx.lineTo(-halfW, len * 0.82);
    ctx.closePath();

    // Dark ink outer casing for contrast over water, grass & snow
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0d1410';
    ctx.lineWidth = Math.max(2.4, (isCompact ? 3.2 : 2.6) * scale);
    ctx.stroke();

    // Vivid cyan-amber rim + bright ivory body
    ctx.fillStyle = '#fffdf6';
    ctx.fill();
    ctx.strokeStyle = isCompact ? '#6ed4ec' : '#e68c36';
    ctx.lineWidth = Math.max(1.5, 1.9 * scale);
    ctx.stroke();

    if (isCompact) {
      // Warm amber center chevron accent inside the crisp cyan-bordered player arrow
      ctx.beginPath();
      ctx.moveTo(0, -len * 0.62);
      ctx.lineTo(halfW * 0.45, len * 0.45);
      ctx.lineTo(0, notch * 0.85);
      ctx.lineTo(-halfW * 0.45, len * 0.45);
      ctx.closePath();
      ctx.fillStyle = '#f2a64c';
      ctx.fill();
    }

    void playerPos;
    ctx.restore();
  }
}
