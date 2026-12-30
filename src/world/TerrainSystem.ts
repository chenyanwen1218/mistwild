import * as THREE from 'three';
import type { LoadedAssets } from '../assets/TextureLibrary';
import {
  WORLD_CONFIG,
  type AtmosphereState,
  type BiomeWeights,
  type SurfaceType,
  type Vec3,
} from '../types/game';
import {
  clamp,
  fbm2D,
  gradientNoise2D,
  lerp,
  pointToSegment2D,
  ridgedFbm2D,
  smootherstep,
  smoothstep,
  warpedFbm2D,
} from './noise';
import {
  createSharedHeightFogUniforms,
  createTerrainMaterial,
  type HeightFogSharedUniforms,
  type TerrainShaderUniforms,
} from './terrainShader';

export interface CreekControlPoint {
  x: number;
  z: number;
  y: number;
}

/**
 * Mountain creek spline from CREEK_START (-28, -118) down into Mirrorwater Tarn at CREEK_END (2, -38).
 * Gently meanders down the alpine valley with two scenic cascade rapids.
 */
export const CREEK_CONTROL_POINTS: ReadonlyArray<CreekControlPoint> = [
  { x: -28, z: -118, y: 13.4 },
  { x: -17, z: -104, y: 10.6 },
  { x: -23, z: -89, y: 8.1 },
  { x: -12, z: -73, y: 5.5 },
  { x: -15, z: -57, y: 3.2 },
  { x: -5, z: -45, y: 1.35 },
  { x: WORLD_CONFIG.CREEK_END.x, z: WORLD_CONFIG.CREEK_END.z, y: WORLD_CONFIG.LAKE_LEVEL },
];

/**
 * Walkable alpine granite ridge spine ascending smoothly from the valley up to Frostspire Summit (-64, -78).
 */
const SUMMIT_TRAIL_POINTS: ReadonlyArray<{ x: number; z: number }> = [
  { x: -22, z: -4 },
  { x: -34, z: -26 },
  { x: -42, z: -48 },
  { x: -56, z: -64 },
  { x: -65, z: -73 },
  { x: -64, z: -78 },
];

/**
 * Subtle wilderness footpaths connecting landmarks for natural exploration flow.
 */
const FOOTPATH_SEGMENTS: ReadonlyArray<[number, number, number, number]> = [
  // Trail A: Spawn Overlook -> Mirrorwater SW shore -> Standing Stones
  [-14, 36, 6, 17],
  [6, 17, -18, 18],
  [-18, 18, -42, 4],
  [-42, 4, -58, -20],
  // Trail B: Spawn Overlook -> East Meadow -> Abandoned Surveyor Camp (34, -38)
  [-14, 36, 18, 24],
  [18, 24, 50, 10],
  [50, 10, 57, -14],
  [57, -14, 47, -30],
  [47, -30, 34, -38],
  // Trail C: Standing Stones -> Frostspire Summit Ascent
  [-58, -20, -46, -44],
  [-46, -44, -58, -66],
  // Trail D: West Lake -> Creek Valley -> Frostspire
  [-14, 36, -16, -8],
  [-16, -8, -28, -42],
  [-28, -42, -36, -68],
];

export interface ITerrainSystem {
  size: number;
  halfSize: number;
  heightSegments: number;
  heightfield: Float32Array;
  group: THREE.Group;
  init(assets: LoadedAssets): void;
  update(dt: number, elapsed: number, atmo: AtmosphereState, playerPos?: Vec3): void;
  getHeight(x: number, z: number): number;
  getNormal(x: number, z: number, out?: Vec3): Vec3;
  getSlope(x: number, z: number): number;
  getBiomeWeights(x: number, z: number): BiomeWeights;
  getSurfaceType(x: number, z: number): SurfaceType;
  getWaterLevelAt(x: number, z: number): number;
  getWaterDepth(x: number, z: number): number;
  getLakeDistance(x: number, z: number): number;
  isInsideBounds(x: number, z: number, margin?: number): boolean;
  getHeightmapTexture(): THREE.DataTexture;
  // Extended world helpers
  getLakeSignedDistance(x: number, z: number): number;
  getCreekDistance(x: number, z: number): number;
  getCreekPoint(t: number, out?: THREE.Vector3): THREE.Vector3;
  getCreekTangent(t: number, out?: THREE.Vector3): THREE.Vector3;
  getCreekWaterHeight(t: number): number;
  getCreekHalfWidth(t: number): number;
  getCreekRapidFactor(t: number): number;
  sharedFogUniforms: HeightFogSharedUniforms;
  dispose(): void;
}

interface CreekSample {
  x: number;
  z: number;
  waterY: number;
  halfWidth: number;
  rapid: number;
  t: number;
}

const CREEK_SAMPLE_COUNT = 97;
const CREEK_TROUGH_CENTER = { x: 27.5, z: -11.5 };
const SUMMIT_POS = { x: -64, z: -78 };
const STONES_POS = { x: -58, z: -20 };
const CAMP_POS = { x: 34, z: -38 };
const SPAWN_BLUFF = { x: -14, z: 37.5 };

export class TerrainSystem implements ITerrainSystem {
  public readonly size: number = WORLD_CONFIG.SIZE;
  public readonly halfSize: number = WORLD_CONFIG.HALF_SIZE;
  public readonly heightSegments: number = 220;
  public readonly gridSize: number = 221;
  public readonly heightfield: Float32Array;
  public readonly group: THREE.Group;
  public readonly sharedFogUniforms: HeightFogSharedUniforms;

  private readonly creekSamples: CreekSample[] = [];
  private mainMesh: THREE.Mesh | null = null;
  private distantMesh: THREE.Mesh | null = null;
  private mainMaterial: THREE.MeshStandardMaterial | null = null;
  private distantMaterial: THREE.MeshStandardMaterial | null = null;
  private mainUniforms: TerrainShaderUniforms | null = null;
  private distantUniforms: TerrainShaderUniforms | null = null;
  private heightmapTexture: THREE.DataTexture | null = null;
  private assets: LoadedAssets | null = null;
  private initialized = false;

  // Reusable vectors to avoid per-frame allocations
  private readonly _tmpNormal = new THREE.Vector3();
  private readonly _tmpSunDir = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'TerrainSystem';
    this.sharedFogUniforms = createSharedHeightFogUniforms(WORLD_CONFIG.LAKE_LEVEL);
    this.buildCreekSamples();
    this.heightfield = new Float32Array(this.gridSize * this.gridSize);
    this.bakeHeightfield();
  }

  public init(assets: LoadedAssets): void {
    this.assets = assets;

    // Clean any existing meshes if re-initialized
    this.clearMeshes();

    // Create AAA PBR terrain shader material for playable valley
    const mainMatBundle = createTerrainMaterial(assets, {
      isDistant: false,
      lakeLevel: WORLD_CONFIG.LAKE_LEVEL,
      sharedFog: this.sharedFogUniforms,
    });
    this.mainMaterial = mainMatBundle.material;
    this.mainUniforms = mainMatBundle.uniforms;

    // Build sculpted 440x440 alpine glacial valley (220x220 grid)
    this.mainMesh = this.buildMainValleyMesh(this.mainMaterial);
    this.mainMesh.name = 'AlpineValleyTerrain';
    this.mainMesh.receiveShadow = true;
    this.mainMesh.castShadow = true;
    this.group.add(this.mainMesh);

    // Create distant alpine mountain peaks PBR material (triplanar granite + alpine snowline)
    const distMatBundle = createTerrainMaterial(assets, {
      isDistant: true,
      lakeLevel: WORLD_CONFIG.LAKE_LEVEL,
      sharedFog: this.sharedFogUniforms,
    });
    this.distantMaterial = distMatBundle.material;
    this.distantUniforms = distMatBundle.uniforms;

    // Build distant ring of towering jagged alpine granite & snow peaks (radius 195m..660m, up to 135m)
    this.distantMesh = this.buildDistantMountainRingMesh(this.distantMaterial);
    this.distantMesh.name = 'DistantAlpinePeaksRing';
    this.distantMesh.receiveShadow = false;
    this.distantMesh.castShadow = false;
    this.group.add(this.distantMesh);

    // Bake high-resolution heightmap DataTexture for WaterSystem & shaders
    this.bakeHeightmapTexture();
    this.initialized = true;
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState, _playerPos?: Vec3): void {
    const wetness = clamp(atmo.wetness, 0, 1);
    const rain = clamp(atmo.rainIntensity, 0, 1);

    // Keep height-fog & aerial perspective uniforms smoothly synced even without explicit SkyWeather binding
    const fogU = this.sharedFogUniforms;
    this._tmpSunDir.set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z);
    if (atmo.isNight || atmo.sunElevation < 0.04) {
      this._tmpSunDir.set(-atmo.sunDirection.x, Math.max(0.25, Math.abs(this._tmpSunDir.y)), -atmo.sunDirection.z);
      fogU.uSunColor.value.setRGB(0.58, 0.72, 0.96);
    } else {
      this._tmpSunDir.y = Math.max(0.08, this._tmpSunDir.y);
      fogU.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    }
    fogU.uSunDir.value.copy(this._tmpSunDir.normalize());
    const nightDim = atmo.isNight ? 0.72 : 1.0;
    if (atmo.isUnderwater) {
      fogU.uUnderwater.value = 1.0;
      fogU.uFogColor.value.setRGB(0.032, 0.17, 0.21);
      fogU.uFogDensity.value = 0.068;
      fogU.uLakeColor.value.setRGB(0.032, 0.18, 0.22);
    } else {
      fogU.uUnderwater.value = 0.0;
      const lerpRate = clamp(dt * 4.0, 0, 1);
      fogU.uFogColor.value.lerp(
        new THREE.Color(
          clamp(atmo.fogColor[0] * nightDim, 0, 1),
          clamp(atmo.fogColor[1] * nightDim, 0, 1),
          clamp(atmo.fogColor[2] * nightDim, 0, 1)
        ),
        lerpRate
      );
      fogU.uSunFogColor.value.lerp(fogU.uSunColor.value, lerpRate * 0.6);
      fogU.uFogDensity.value = clamp(atmo.fogDensity * 0.45, 0.0022, 0.018);
      fogU.uValleyMistDensity.value =
        atmo.weather === 'misty'
          ? 0.0185
          : atmo.weather === 'storm'
            ? 0.014
            : atmo.weather === 'rain'
              ? 0.011
              : atmo.weather === 'overcast'
                ? 0.0075
                : atmo.sunElevation < 0.24
                  ? 0.0085
                  : 0.0038;
    }

    if (this.mainUniforms) {
      this.mainUniforms.uWetness.value = wetness;
      this.mainUniforms.uRainIntensity.value = rain;
      this.mainUniforms.uTime.value = elapsed;
    }
    if (this.distantUniforms) {
      this.distantUniforms.uWetness.value = wetness * 0.7;
      this.distantUniforms.uRainIntensity.value = rain * 0.5;
      this.distantUniforms.uTime.value = elapsed;
    }
  }

  /**
   * Exact triangle-consistent height sampling across the 440m x 440m terrain grid.
   * Falls back smoothly to the surrounding alpine mountain ring outside playable bounds.
   */
  public getHeight(x: number, z: number): number {
    if (!this.isInsideBounds(x, z)) {
      // Inside annular mountain ring outside +/-220m: sample distant ridge height
      const dist = Math.hypot(x, z + 12);
      if (dist <= 700) {
        return this.evaluateDistantHeight(x, z);
      }
      // Beyond horizon skirt, return smooth boundary height
      const clampedX = clamp(x, -this.halfSize, this.halfSize);
      const clampedZ = clamp(z, -this.halfSize, this.halfSize);
      return this.sampleGridHeight(clampedX, clampedZ);
    }
    return this.sampleGridHeight(x, z);
  }

  /**
   * Terrain surface normal via central differences on the heightfield.
   * Returns THREE.Vector3 (structurally compatible with Vec3).
   */
  public getNormal(x: number, z: number, out?: Vec3): Vec3 {
    const eps = 0.55;
    const hl = this.getHeight(x - eps, z);
    const hr = this.getHeight(x + eps, z);
    const hd = this.getHeight(x, z - eps);
    const hu = this.getHeight(x, z + eps);

    const nx = hl - hr;
    const ny = 2 * eps;
    const nz = hd - hu;
    const invLen = 1 / Math.hypot(nx, ny, nz);

    if (out) {
      out.x = nx * invLen;
      out.y = ny * invLen;
      out.z = nz * invLen;
      return out as THREE.Vector3;
    }
    return new THREE.Vector3(nx * invLen, ny * invLen, nz * invLen);
  }

  /**
   * Slope angle in radians (0 = perfectly flat, ~0.785 = 45 deg steep cliff, PI/2 = vertical).
   */
  public getSlope(x: number, z: number): number {
    const n = this.getNormal(x, z, this._tmpNormal);
    return Math.acos(clamp(n.y, -1, 1));
  }

  /**
   * Returns normalized biome weights { forest, grass, rock, gravel, snow } summing to 1.
   */
  public getBiomeWeights(x: number, z: number): BiomeWeights {
    if (!this.isInsideBounds(x, z)) {
      const y = this.getHeight(x, z);
      const n = this.getNormal(x, z, this._tmpNormal);
      const slope = Math.acos(clamp(n.y, -1, 1));
      const snow = this.computeSnowWeight(y, slope, x, z, 1.0);
      const rock = clamp(smoothstep(0.32, 0.78, slope) + smoothstep(26, 52, y) * 0.65, 0, 1) * (1 - snow);
      const forest = clamp((1 - rock - snow) * (1 - smoothstep(24, 42, y)) * 0.75, 0, 1);
      const grass = Math.max(0, 1 - snow - rock - forest);
      const sum = Math.max(snow + rock + forest + grass, 1e-4);
      return {
        forest: forest / sum,
        grass: grass / sum,
        rock: rock / sum,
        gravel: 0,
        snow: snow / sum,
      };
    }

    return this.evaluateBiomeWeightsDetailed(x, z);
  }

  /**
   * Returns dominant walkable/footstep surface type at (x, z).
   */
  public getSurfaceType(x: number, z: number): SurfaceType {
    const waterDepth = this.getWaterDepth(x, z);
    if (waterDepth > 0.08) {
      return 'water';
    }
    const bw = this.getBiomeWeights(x, z);
    if (bw.snow >= 0.42) return 'snow';
    if (bw.rock >= 0.44) return 'rock';
    if (bw.gravel >= 0.36) return 'gravel';
    if (bw.forest >= bw.grass) return 'forest';
    return 'grass';
  }

  /**
   * Water surface elevation in meters at (x, z):
   * - Mirrorwater Tarn basin: WORLD_CONFIG.LAKE_LEVEL (0.0)
   * - Mountain creek channel: exact sloped creek water surface elevation
   * - Dry land outside any water body: -100 (strictly below any terrain height)
   */
  public getWaterLevelAt(x: number, z: number): number {
    const lakeSdf = this.getLakeSignedDistance(x, z);
    if (lakeSdf < 1.2) {
      // Check if lake basin is actually below or near lake level here
      const h = this.getHeight(x, z);
      if (h <= WORLD_CONFIG.LAKE_LEVEL + 0.08) {
        return WORLD_CONFIG.LAKE_LEVEL;
      }
    }

    const creekInfo = this.sampleCreekNearest(x, z);
    if (creekInfo.dist < creekInfo.halfWidth + 0.85) {
      return creekInfo.waterY;
    }

    // Also check inlet cove right near CREEK_END where creek meets Mirrorwater Tarn
    const dEnd = Math.hypot(x - WORLD_CONFIG.CREEK_END.x, z - WORLD_CONFIG.CREEK_END.z);
    if (dEnd < 4.5 && this.getHeight(x, z) < 0.25) {
      return WORLD_CONFIG.LAKE_LEVEL;
    }

    return -100;
  }

  /**
   * Water depth in meters at (x, z): > 0 when submerged (wading/swimming), 0 on dry land.
   */
  public getWaterDepth(x: number, z: number): number {
    const waterY = this.getWaterLevelAt(x, z);
    if (waterY < -50) return 0;
    const groundY = this.getHeight(x, z);
    const depth = waterY - groundY;
    return depth > 0.01 ? depth : 0;
  }

  /**
   * Unsigned distance in meters to Mirrorwater Tarn shoreline (0 when inside/at the lake, >0 outside).
   */
  public getLakeDistance(x: number, z: number): number {
    const sdf = this.getLakeSignedDistance(x, z);
    return sdf <= 0 ? 0 : sdf;
  }

  /**
   * Signed distance in meters to Mirrorwater Tarn shoreline (< 0 inside lake, > 0 outside lake).
   */
  public getLakeSignedDistance(x: number, z: number): number {
    return this.computeLakeSignedDistance(x, z);
  }

  /**
   * Unsigned distance in meters to the flowing mountain creek centerline.
   */
  public getCreekDistance(x: number, z: number): number {
    return this.sampleCreekNearest(x, z).dist;
  }

  public isInsideBounds(x: number, z: number, margin = 0): boolean {
    const limit = this.halfSize - margin;
    return Math.abs(x) <= limit && Math.abs(z) <= limit;
  }

  public getHeightmapTexture(): THREE.DataTexture {
    if (!this.heightmapTexture) {
      this.bakeHeightmapTexture();
    }
    return this.heightmapTexture!;
  }

  /**
   * Evaluates world position along the mountain creek ribbon spline for t in [0, 1].
   */
  public getCreekPoint(t: number, out?: THREE.Vector3): THREE.Vector3 {
    const clampedT = clamp(t, 0, 1);
    const sample = this.interpolateCreekSample(clampedT);
    const v = out ?? new THREE.Vector3();
    v.set(sample.x, sample.waterY, sample.z);
    return v;
  }

  public getCreekTangent(t: number, out?: THREE.Vector3): THREE.Vector3 {
    const dt = 0.008;
    const p0 = this.getCreekPoint(clamp(t - dt, 0, 1));
    const p1 = this.getCreekPoint(clamp(t + dt, 0, 1));
    const v = out ?? new THREE.Vector3();
    v.subVectors(p1, p0);
    v.y = 0;
    if (v.lengthSq() < 1e-8) {
      v.set(0, 0, 1);
    } else {
      v.normalize();
    }
    return v;
  }

  public getCreekWaterHeight(t: number): number {
    return this.interpolateCreekSample(clamp(t, 0, 1)).waterY;
  }

  public getCreekHalfWidth(t: number): number {
    return this.interpolateCreekSample(clamp(t, 0, 1)).halfWidth;
  }

  public getCreekRapidFactor(t: number): number {
    return this.interpolateCreekSample(clamp(t, 0, 1)).rapid;
  }

  public dispose(): void {
    this.clearMeshes();
    if (this.heightmapTexture) {
      this.heightmapTexture.dispose();
      this.heightmapTexture = null;
    }
  }

  // =========================================================================
  // PRIVATE TOPOGRAPHIC & PROCEDURAL SCULPTING ENGINE
  // =========================================================================

  private clearMeshes(): void {
    if (this.mainMesh) {
      this.mainMesh.geometry.dispose();
      this.group.remove(this.mainMesh);
      this.mainMesh = null;
    }
    if (this.distantMesh) {
      this.distantMesh.geometry.dispose();
      this.group.remove(this.distantMesh);
      this.distantMesh = null;
    }
    if (this.mainUniforms) {
      this.mainUniforms.uDetailCaustics.value.dispose();
      this.mainUniforms = null;
    }
    if (this.distantUniforms) {
      this.distantUniforms.uDetailCaustics.value.dispose();
      this.distantUniforms = null;
    }
    if (this.mainMaterial) {
      this.mainMaterial.dispose();
      this.mainMaterial = null;
    }
    if (this.distantMaterial) {
      this.distantMaterial.dispose();
      this.distantMaterial = null;
    }
  }

  /**
   * Pre-compute 97 densely sampled points along the meandering mountain creek spline.
   */
  private buildCreekSamples(): void {
    this.creekSamples.length = 0;
    const pts = CREEK_CONTROL_POINTS;
    const segs = pts.length - 1;

    for (let i = 0; i < CREEK_SAMPLE_COUNT; i++) {
      const t = i / (CREEK_SAMPLE_COUNT - 1);
      const u = t * segs;
      const idx = Math.min(Math.floor(u), segs - 1);
      const lt = u - idx;

      const p0 = pts[Math.max(0, idx - 1)];
      const p1 = pts[idx];
      const p2 = pts[Math.min(pts.length - 1, idx + 1)];
      const p3 = pts[Math.min(pts.length - 1, idx + 2)];

      const rx = catmullRomScalar(p0.x, p1.x, p2.x, p3.x, lt);
      const rz = catmullRomScalar(p0.z, p1.z, p2.z, p3.z, lt);

      // Monotonically descending water level with two gentle cascade rapids
      const waterY = computeCreekWaterY(t);
      const rapid = computeCreekRapidFactor(t);

      // Creek widens slightly at bend pools and into a gentle rocky delta entering Mirrorwater Tarn
      const inletWiden = smoothstep(0.84, 1.0, t) * 1.15;
      const poolWiden =
        Math.exp(-Math.pow((t - 0.46) / 0.08, 2)) * 0.45 +
        Math.exp(-Math.pow((t - 0.84) / 0.06, 2)) * 0.35;
      const halfWidth = 1.25 + inletWiden + poolWiden;

      this.creekSamples.push({ x: rx, z: rz, waterY, halfWidth, rapid, t });
    }
  }

  private interpolateCreekSample(t: number): CreekSample {
    const f = clamp(t, 0, 1) * (this.creekSamples.length - 1);
    const i0 = Math.floor(f);
    const i1 = Math.min(i0 + 1, this.creekSamples.length - 1);
    const frac = f - i0;
    const a = this.creekSamples[i0];
    const b = this.creekSamples[i1];
    return {
      x: lerp(a.x, b.x, frac),
      z: lerp(a.z, b.z, frac),
      waterY: lerp(a.waterY, b.waterY, frac),
      halfWidth: lerp(a.halfWidth, b.halfWidth, frac),
      rapid: lerp(a.rapid, b.rapid, frac),
      t: lerp(a.t, b.t, frac),
    };
  }

  private sampleCreekNearest(x: number, z: number): {
    dist: number;
    t: number;
    waterY: number;
    halfWidth: number;
    rapid: number;
  } {
    let bestDistSq = Infinity;
    let bestIdx = 0;
    let bestT = 0;

    // Quick bounding reject far away from creek corridor
    if (x < -42 || x > 16 || z < -132 || z > -24) {
      return { dist: 999, t: 0, waterY: 0, halfWidth: 1.3, rapid: 0 };
    }

    for (let i = 0; i < this.creekSamples.length - 1; i++) {
      const a = this.creekSamples[i];
      const b = this.creekSamples[i + 1];
      const abx = b.x - a.x;
      const abz = b.z - a.z;
      const lenSq = abx * abx + abz * abz;
      let segT = 0;
      if (lenSq > 1e-8) {
        segT = clamp(((x - a.x) * abx + (z - a.z) * abz) / lenSq, 0, 1);
      }
      const cx = a.x + abx * segT;
      const cz = a.z + abz * segT;
      const dx = x - cx;
      const dz = z - cz;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
        bestT = segT;
      }
    }

    const s0 = this.creekSamples[bestIdx];
    const s1 = this.creekSamples[Math.min(bestIdx + 1, this.creekSamples.length - 1)];
    return {
      dist: Math.sqrt(bestDistSq),
      t: lerp(s0.t, s1.t, bestT),
      waterY: lerp(s0.waterY, s1.waterY, bestT),
      halfWidth: lerp(s0.halfWidth, s1.halfWidth, bestT),
      rapid: lerp(s0.rapid, s1.rapid, bestT),
    };
  }

  /**
   * Organic irregular shoreline signed distance for Mirrorwater Tarn.
   * < 0 inside lake basin, > 0 outside lake.
   * Carefully sculpted around WORLD_CONFIG and ALL 5 DEFAULT_LANDMARKS:
   * - Deep glacial trough around (27, -11) down to y = -4.8m
   * - Shallow pebble bay right at Mirrorwater Tarn marker (8, 14)
   * - Dry elevated eastern headland terrace at Abandoned Surveyor Camp (34, -38)
   * - NW cove receiving the mountain creek at CREEK_END (2, -38)
   */
  private computeLakeSignedDistance(x: number, z: number): number {
    // Primary organic alpine glacial tarn basin centered around (25.5, -8.5)
    const cx = 25.5;
    const cz = -8.5;
    const dx = x - cx;
    const dz = z - cz;

    // Slight diagonal glacial valley axis orientation (rot ~0.20 rad)
    const cosR = 0.980067;
    const sinR = 0.198669;
    const lx = dx * cosR + dz * sinR;
    const lz = -dx * sinR + dz * cosR;

    const rx = 35.5;
    const rz = 25.2;
    const angle = Math.atan2(lz / rz, lx / rx);
    const normR = Math.hypot(lx / rx, lz / rz);

    // Multi-harmonic organic shoreline bays & headlands + subtle noise
    const organicWave =
      1.0 +
      0.105 * Math.sin(angle * 3.0 + 0.55) +
      0.068 * Math.cos(angle * 5.0 - 1.15) +
      0.038 * Math.sin(angle * 7.0 + 0.35);
    const noiseEdge = warpedFbm2D(x * 0.052, z * 0.052, 3, 0.45, 911) * 0.095;
    let sdf = (normR - organicWave) * 29.5 + noiseEdge * 22.0;

    // Extend a scenic shallow SW bay right up to Mirrorwater Tarn landmark (8, 14)
    // so (8, 14) sits naturally right on the water's edge (y ~ 0.15m) with broad pebble shallows!
    const dSwBay = Math.hypot((x - 14.5) / 11.8, (z - 7.2) / 7.4) - 0.98;
    const swBaySdf = dSwBay * 11.0;
    sdf = smin(sdf, swBaySdf, 4.0);

    // East-south glacial lobe curving gracefully toward (48, -3) for wide shimmering lake mirror
    const dEastBay = Math.hypot((x - 43.0) / 16.5, (z - -4.5) / 14.5) - 0.94;
    sdf = smin(sdf, dEastBay * 15.0, 5.0);

    // NW creek-inlet cove receiving the mountain creek at CREEK_END (2, -38)
    const dCreekCove1 = pointToSegment2D(x, z, 2, -36, 6, -23).dist - 4.8;
    const dCreekCove2 = Math.hypot(x - 2.5, z - -33.5) - 4.5;
    const creekCoveSdf = Math.min(dCreekCove1, dCreekCove2);
    sdf = smin(sdf, creekCoveSdf, 3.8);

    // Carve out a generous DRY elevated eastern headland / terrace around Abandoned Surveyor Camp (34, -38)
    // so (34, -38) and surrounding ground (x: 26..44, z: -46..-31) are 100% dry land!
    const dHeadland = Math.hypot((x - 35.0) / 13.5, (z - -40.5) / 10.5) - 1.0;
    const headlandSdf = dHeadland * 11.5; // negative inside headland -> push sdf positive (dry!)
    sdf = smax(sdf, -headlandSdf, 4.5);

    // Subtle small mossy granite point between creek cove and surveyor camp for visual rhythm
    const dRockPoint = Math.hypot((x - 18.5) / 5.8, (z - -29.0) / 4.2) - 1.0;
    sdf = smax(sdf, -(dRockPoint * 4.8), 2.5);

    return sdf;
  }

  /**
   * Bake the deterministic 221x221 heightfield for the 440m x 440m sculpted alpine glacial valley.
   */
  private bakeHeightfield(): void {
    const n = this.gridSize;
    const step = this.size / this.heightSegments;

    for (let iz = 0; iz < n; iz++) {
      const z = -this.halfSize + iz * step;
      for (let ix = 0; ix < n; ix++) {
        const x = -this.halfSize + ix * step;
        this.heightfield[iz * n + ix] = this.evaluateValleyHeight(x, z);
      }
    }
  }

  /**
   * Core deterministic elevation function for the playable 440m x 440m alpine glacial valley.
   */
  private evaluateValleyHeight(x: number, z: number): number {
    // 1. Broad glacial valley floor & surrounding forested cirque foothills
    const valleyCx = 2;
    const valleyCz = -16;
    const vr = Math.hypot((x - valleyCx) / 134, (z - valleyCz) / 132);

    const broadHills = warpedFbm2D(x * 0.0095, z * 0.0095, 4, 0.5, 3141);
    const rollingMeadow = fbm2D(x * 0.026, z * 0.026, 4, 2.02, 0.48, 2718);
    const microDetail = fbm2D(x * 0.095, z * 0.095, 3, 2.1, 0.45, 1618);

    // Base southern & western pine-meadow basin sits smoothly around y = 3.1..6.4m
    let h = 4.15 + broadHills * 1.85 + rollingMeadow * 0.78 + microDetail * 0.16;

    // Natural valley cirque rim rising smoothly toward outer +/-220m perimeter (24..42m)
    const rimMask = smootherstep(0.66, 1.44, vr);
    const rimRidges = ridgedFbm2D(x * 0.014, z * 0.014, 4, 2.1, 0.5, 4242);
    h += rimMask * (22.0 + rimRidges * 18.5);

    // Ensure outer skirt edge near +/-220m stays solidly elevated (~20..34m) to blend seamlessly into distant peaks
    const boxDist = Math.max(Math.abs(x), Math.abs(z));
    const skirtBlend = smoothstep(178, 218, boxDist);
    const skirtHeight =
      21.0 + ridgedFbm2D(x * 0.012 + 5.3, z * 0.012 - 3.1, 4, 2.1, 0.5, 8181) * 14.0;
    h = lerp(h, Math.max(h, skirtHeight), skirtBlend * 0.85);

    // 2. Spawn Bluff at (-14, 38) elevated to ~6.5m with clean panoramic view NE over Mirrorwater Tarn & NW to Frostspire
    const dSpawn = Math.hypot(x - SPAWN_BLUFF.x, z - SPAWN_BLUFF.z);
    const spawnBluffMask = Math.exp(-Math.pow(dSpawn / 13.5, 2));
    // Shape bluff so it stays elevated at (-14, 38) and slopes gently downward toward lake (no sightline obstruction!)
    const targetBluffY = 6.5 + rollingMeadow * 0.16 + microDetail * 0.06;
    h = lerp(h, targetBluffY, spawnBluffMask * 0.94);

    // Gentle unobstructed vista saddle between Spawn (-14, 38) and Mirrorwater Tarn (26, -14)
    const vistaSeg = pointToSegment2D(x, z, -11, 32, 18, 4);
    if (vistaSeg.dist < 16 && z > -2 && x > -22 && x < 26) {
      const vistaClear = Math.exp(-Math.pow(vistaSeg.dist / 9.5, 2)) * 0.55;
      const vistaSlopeY = lerp(5.8, 2.4, vistaSeg.t) + rollingMeadow * 0.25;
      h = lerp(h, Math.min(h, vistaSlopeY), vistaClear);
    }

    // 3. Misty Western Hollow & Ancient Standing Stones clearing (-58, -20, y ~ 9.5m)
    const dStones = Math.hypot(x - STONES_POS.x, z - STONES_POS.z);
    // Surrounding wooded hollow embankment (r ~ 14..32m)
    const hollowRim =
      Math.exp(-Math.pow((dStones - 21.0) / 9.5, 2)) * (3.8 + rollingMeadow * 1.4);
    h += hollowRim;
    // Gentle elevated glade plateau at exact y = 9.5m for Standing Stones monolith circle
    const stonesPlateau = Math.exp(-Math.pow(dStones / 10.5, 2));
    const targetStonesY = 9.5 + rollingMeadow * 0.14 + microDetail * 0.05;
    h = lerp(h, targetStonesY, stonesPlateau * 0.95);

    // 4. Eastern Terrace for Abandoned Surveyor Camp (34, -38, y ~ 3.5m)
    const dCamp = Math.hypot(x - CAMP_POS.x, z - CAMP_POS.z);
    const campTerrace = Math.exp(-Math.pow(dCamp / 11.5, 2));
    const targetCampY = 3.55 + rollingMeadow * 0.14 + microDetail * 0.05;
    h = lerp(h, targetCampY, campTerrace * 0.96);
    // Keep northern/eastern approach behind Surveyor Camp dry & comfortably walkable (y ~ 3.8..5.5m)
    const campApproach = Math.exp(-Math.pow(Math.hypot(x - 39, z - -44) / 14.0, 2));
    h = lerp(h, Math.max(h, 4.2 + rollingMeadow * 0.45), campApproach * 0.75);

    // 5. Frostspire Summit (-64, -78, y ~ 34.0m) with walkable granite ridge ascent!
    const dxSum = x - SUMMIT_POS.x;
    const dzSum = z - SUMMIT_POS.z;
    const dSummit = Math.hypot(dxSum, dzSum);

    // Sculpted main granite peak + dramatic jagged alpine crags & north/west cliff faces
    if (dSummit < 78) {
      const peakFalloff = Math.pow(clamp(1.0 - dSummit / 72.0, 0, 1), 1.65);
      const cragMask = smoothstep(5.0, 26.0, dSummit) * (1.0 - smoothstep(48.0, 74.0, dSummit));
      const cragDetail = ridgedFbm2D(x * 0.052, z * 0.052, 4, 2.15, 0.52, 6060) * 5.4;
      const flankCliffs =
        smoothstep(0.32, 0.82, Math.abs(gradientNoise2D(x * 0.028, z * 0.028, 5353))) * 4.2;
      const peakH = 4.5 + peakFalloff * 31.2 + cragMask * (cragDetail + flankCliffs);

      // Blend peak smoothly into surrounding valley base
      const peakInfluence = 1.0 - smoothstep(46.0, 76.0, dSummit);
      h = lerp(h, Math.max(h, peakH), peakInfluence);
    }

    // Sculpt a broad, smooth, genuinely walkable granite ridge ascent from valley floor up to Frostspire Summit!
    // Compute cumulative arc-length along SUMMIT_TRAIL_POINTS so slope stays gentle & uniform (< 26 deg)
    let minTrailDist = 999;
    let bestTrailT = 0;
    let accumLen = 0;
    let totalLen = 0;
    for (let i = 0; i < SUMMIT_TRAIL_POINTS.length - 1; i++) {
      totalLen += Math.hypot(
        SUMMIT_TRAIL_POINTS[i + 1].x - SUMMIT_TRAIL_POINTS[i].x,
        SUMMIT_TRAIL_POINTS[i + 1].z - SUMMIT_TRAIL_POINTS[i].z
      );
    }
    for (let i = 0; i < SUMMIT_TRAIL_POINTS.length - 1; i++) {
      const a = SUMMIT_TRAIL_POINTS[i];
      const b = SUMMIT_TRAIL_POINTS[i + 1];
      const segLen = Math.hypot(b.x - a.x, b.z - a.z);
      const seg = pointToSegment2D(x, z, a.x, a.z, b.x, b.z);
      if (seg.dist < minTrailDist) {
        minTrailDist = seg.dist;
        bestTrailT = (accumLen + seg.t * segLen) / Math.max(totalLen, 1);
      }
      accumLen += segLen;
    }

    // Flatten broad granite summit crown right at exact y = 34.0m for Frostspire Summit Beacon & panoramic view
    const summitCrown = 1.0 - smootherstep(4.5, 15.5, dSummit);
    h = lerp(h, 34.0 + rollingMeadow * 0.12 + microDetail * 0.05, summitCrown * 0.99);

    // Apply the smooth walkable granite ascent shoulder AFTER summitCrown so the trail meets the summit seamlessly!
    if (minTrailDist < 15.0) {
      const clampedT = clamp(bestTrailT, 0, 1);
      const trailY = lerp(4.2, 34.0, clampedT) + microDetail * 0.06;
      const trailCarve = (1.0 - smootherstep(4.0, 14.5, minTrailDist)) * smootherstep(0.0, 0.12, clampedT);
      h = lerp(h, trailY, clamp(trailCarve * 1.12, 0, 1));
    }

    // 6. Flowing Mountain Creek from CREEK_START (-28, -118) down into Mirrorwater Tarn at CREEK_END (2, -38)
    const creek = this.sampleCreekNearest(x, z);
    if (creek.dist < 18.0) {
      // Guide surrounding ravine & banks strictly down to match the downhill creek elevation naturally
      const bankY = creek.waterY + 0.92 + Math.max(0, creek.dist - creek.halfWidth) * 0.17 + microDetail * 0.1;
      const ravineGuide = 1.0 - smootherstep(creek.halfWidth + 1.4, 17.5, creek.dist);
      h = lerp(h, bankY, ravineGuide);
    }

    // 7. Mirrorwater Tarn organic lake basin (overrides inside & immediately around lake shoreline!)
    const lakeSdf = this.computeLakeSignedDistance(x, z);
    if (lakeSdf < 14.0) {
      // Lake basin depth profile:
      // - Deep glacial trough near (27.5, -11.5) down to exact y = -4.8m
      // - Wide crystal-clear pebble shallows along SW shore around (8, 14)
      if (lakeSdf <= 0.0) {
        const insideDist = -lakeSdf;
        const dTrough = Math.hypot(
          (x - CREEK_TROUGH_CENTER.x) / 22.0,
          (z - CREEK_TROUGH_CENTER.z) / 15.5
        );
        const deepFactor = clamp(1.0 - dTrough * 0.72, 0.25, 1.0);
        const basinShape = smoothstep(0.0, 17.5, insideDist);
        let lakeBed = -0.12 - basinShape * (2.85 + deepFactor * 1.98);

        // Fine pebble/silt bed micro-undulation (subtle, smooth under water)
        lakeBed += fbm2D(x * 0.11, z * 0.11, 3, 2.0, 0.5, 7777) * 0.16 * smoothstep(0.2, 2.5, insideDist);

        // Guarantee deepest glacial trough reaches exact y = -4.8m near (27.5, -11.5)
        const troughCore = Math.exp(-Math.pow(Math.hypot(x - 27.5, z - -11.5) / 8.5, 2));
        lakeBed = Math.min(lakeBed, lerp(lakeBed, -4.8, troughCore * 0.95));

        // Gentle shallow shelf near SW shoreline (8, 14) for visible submerged drowned pines
        const swShallow = Math.exp(-Math.pow(Math.hypot(x - 13.5, z - 8.5) / 11.5, 2));
        const gentleShelf = -0.12 - insideDist * 0.24;
        lakeBed = lerp(lakeBed, Math.max(lakeBed, gentleShelf), swShallow * 0.62);

        // Smoothly match y = 0.0 exactly at shoreline (lakeSdf = 0)
        const shoreZero = smoothstep(0.0, 1.35, insideDist);
        const finalLakeY = lerp(0.0, lakeBed, shoreZero);
        h = Math.min(h, finalLakeY);
      } else {
        // Outside lake (0 < lakeSdf < 14): smooth pebble beach & meadow bank transition from y=0.0 upward,
        // without blocking the incoming mountain creek valley OR creating a mound in front of Surveyor Camp!
        const bankRise = smoothstep(0.0, 11.5, lakeSdf);
        const shoreY = WORLD_CONFIG.LAKE_LEVEL + lakeSdf * 0.22 + bankRise * (1.45 + rollingMeadow * 0.28);
        const creekKeepClear = smootherstep(creek.halfWidth + 0.5, creek.halfWidth + 4.5, creek.dist);
        const blendOut = (1.0 - smootherstep(6.5, 14.0, lakeSdf)) * creekKeepClear;
        h = lerp(h, Math.max(shoreY, h * bankRise + shoreY * (1.0 - bankRise)), blendOut);
      }

      // Ensure Mirrorwater Tarn landmark point (8, 14) sits right on the pebble shoreline at y ~ 0.15..0.22m
      const dTarnMark = Math.hypot(x - 8.0, z - 14.0);
      if (dTarnMark < 4.5) {
        const markBlend = Math.exp(-Math.pow(dTarnMark / 2.2, 2));
        h = lerp(h, 0.18 + microDetail * 0.04, markBlend * 0.92);
      }
    }

    // Final creek stream-bed carve AFTER lake banks so the flowing creek enters Mirrorwater Tarn unobstructed!
    if (creek.dist < creek.halfWidth + 3.5) {
      const bedProfile = 1.0 - smootherstep(creek.halfWidth * 0.72, creek.halfWidth + 2.4, creek.dist);
      const bedDepth = 0.48 + (1.0 - creek.rapid) * 0.20;
      const bedY = creek.waterY - bedDepth + microDetail * 0.04;
      h = lerp(h, bedY, bedProfile);
      if (creek.dist < creek.halfWidth + 0.65) {
        const coreBed =
          creek.waterY -
          bedDepth * (1.0 - smoothstep(creek.halfWidth * 0.6, creek.halfWidth + 0.65, creek.dist) * 0.6);
        h = Math.min(h, coreBed);
      }
    }

    // Keep Abandoned Surveyor Camp (34, -38) & its open lakeside approach smooth, dry, and flat (~3.55m)
    // so the camp sits cleanly visible overlooking Mirrorwater Tarn with zero mound in front of it!
    const dCampFinal = Math.hypot(x - CAMP_POS.x, z - CAMP_POS.z);
    if (dCampFinal < 15.5) {
      const cBlend = 1.0 - smootherstep(6.0, 15.5, dCampFinal);
      // Keep any dry land on the camp headland (h > 0.7m) gently leveled around 3.55m
      if (h > 0.7) {
        h = lerp(h, 3.55 + microDetail * 0.04, cBlend * 0.96);
      }
    }

    // Keep Spawn (-14, 38) clear and smoothly at y ~ 6.5m
    const dSpawnFinal = Math.hypot(x - WORLD_CONFIG.SPAWN_POS.x, z - WORLD_CONFIG.SPAWN_POS.z);
    if (dSpawnFinal < 6.0) {
      const sBlend = 1.0 - smootherstep(2.2, 6.0, dSpawnFinal);
      h = lerp(h, 6.5 + microDetail * 0.04, sBlend * 0.96);
    }

    return h;
  }

  /**
   * Bilinear exact triangle-interpolated height lookup from this.heightfield.
   */
  private sampleGridHeight(x: number, z: number): number {
    const gx = clamp((x + this.halfSize) / this.size, 0, 1) * this.heightSegments;
    const gz = clamp((z + this.halfSize) / this.size, 0, 1) * this.heightSegments;

    const ix = Math.min(Math.floor(gx), this.heightSegments - 1);
    const iz = Math.min(Math.floor(gz), this.heightSegments - 1);
    const fx = gx - ix;
    const fz = gz - iz;

    const row0 = iz * this.gridSize;
    const row1 = (iz + 1) * this.gridSize;
    const h00 = this.heightfield[row0 + ix];
    const h10 = this.heightfield[row0 + ix + 1];
    const h01 = this.heightfield[row1 + ix];
    const h11 = this.heightfield[row1 + ix + 1];

    // Matches exact mesh triangle diagonal (v00, v01, v10) and (v10, v01, v11)
    if (fx + fz <= 1.0) {
      return h00 + fx * (h10 - h00) + fz * (h01 - h00);
    }
    return h11 + (1.0 - fx) * (h01 - h11) + (1.0 - fz) * (h10 - h11);
  }

  /**
   * Distant towering jagged alpine granite & snow peaks encircling the valley (radius 195m..670m).
   * Guarantees ZERO void on any horizon from any position including Frostspire Summit!
   */
  private evaluateDistantHeight(x: number, z: number): number {
    const cx = 0;
    const cz = -12;
    const dx = x - cx;
    const dz = z - cz;
    const r = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx);

    // Inner overlap skirt smoothly matching the outer edge of the 440x440 playable valley
    const clampedX = clamp(x, -this.halfSize + 2, this.halfSize - 2);
    const clampedZ = clamp(z, -this.halfSize + 2, this.halfSize - 2);
    const edgeDistBox = Math.max(Math.abs(x), Math.abs(z));
    const edgeH = this.sampleGridHeight(clampedX, clampedZ);

    // Distance from playable square edge
    const distOutside = Math.max(0, edgeDistBox - 206);
    if (distOutside <= 0.5) {
      return edgeH - 0.35;
    }

    // Sculpt layered dramatic alpine mountain ranges encircling 360 degrees!
    // Directional massif envelope: towering jagged peaks in N, NW, NE, E, W and dramatic southern range
    const massifWave =
      0.55 +
      0.28 * Math.sin(theta * 2.0 + 0.7) +
      0.17 * Math.cos(theta * 3.0 - 1.2);
    // Slightly higher towering alpine granite wall behind Frostspire & Mirrorwater Tarn (North / NW / NE)
    const northBoost = clamp((-Math.sin(theta) + 0.35) * 0.55, 0, 1);
    const massifStrength = clamp(0.62 + massifWave * 0.35 + northBoost * 0.22, 0.52, 1.15);

    // Radial alpine range envelope: foothills -> jagged main crest (r~340..510m) -> far peaks -> solid skirt
    const riseIn = smootherstep(8.0, 115.0, distOutside);
    const outerFade = 1.0 - smootherstep(410.0, 475.0, distOutside);
    const rangeEnv = riseIn * (0.72 + 0.28 * outerFade);

    // U-shaped distant glacial valley gap to the far north behind the creek so horizon has breathtaking depth!
    const northValleyGap = Math.exp(-Math.pow(angleDiff(theta, -Math.PI * 0.52) / 0.22, 2)) * 0.38;

    // Sharp alpine granite horns via rotated domain-warped ridged multifractal noise
    const rx = x * 0.0044;
    const rz = z * 0.0044;
    const warpX = fbm2D(rx + 4.7, rz - 2.3, 3, 2.0, 0.5, 9191);
    const warpZ = fbm2D(rx - 6.1, rz + 5.8, 3, 2.0, 0.5, 9292);
    const primaryPeaks = ridgedFbm2D(rx + warpX * 0.55, rz + warpZ * 0.55, 5, 2.08, 0.53, 9393);
    const secondaryCrags = ridgedFbm2D(x * 0.011 + 12.4, z * 0.011 - 8.2, 4, 2.15, 0.5, 9494);
    const broadMountains = warpedFbm2D(x * 0.0024, z * 0.0024, 4, 0.65, 9595);

    // Combine into towering alpine granite horns reaching up to ~132m!
    const peakHeight =
      24.0 +
      rangeEnv *
        (1.0 - northValleyGap) *
        massifStrength *
        (52.0 + primaryPeaks * 78.0 + secondaryCrags * 18.0 + broadMountains * 20.0);

    // Smoothly weld to playable valley skirt over first 35m outside +/-206m (zero seam!)
    const weld = smootherstep(0.0, 38.0, distOutside);
    return lerp(edgeH - 0.35, Math.max(peakHeight, 16.0), weld);
  }

  /**
   * Compute trail proximity (0..1) so wilderness footpaths appear subtly in gravel/grass biomes.
   */
  private evaluateTrailMask(x: number, z: number): number {
    if (Math.abs(x) > 80 || Math.abs(z) > 88) return 0;
    let best = 999;
    for (let i = 0; i < FOOTPATH_SEGMENTS.length; i++) {
      const s = FOOTPATH_SEGMENTS[i];
      const res = pointToSegment2D(x, z, s[0], s[1], s[2], s[3]);
      if (res.dist < best) best = res.dist;
    }
    const wobble = gradientNoise2D(x * 0.25, z * 0.25, 4141) * 0.55;
    return 1.0 - smootherstep(0.6, 2.2, best + wobble);
  }

  /**
   * Snowline elevation & wind-scoured slope accumulation weight (0..1).
   */
  private computeSnowWeight(y: number, slope: number, x: number, z: number, distantBoost: number): number {
    const minGate = distantBoost > 0.5 ? 12.0 : 20.0;
    if (y < minGate) return 0;
    const driftNoise = warpedFbm2D(x * 0.045, z * 0.045, 3, 0.45, 5151);
    const snowLine = 23.5 - distantBoost * 11.5 + driftNoise * 3.4;
    // Snow clings cleanly to alpine ridges & upper slopes, shedding only off sheer vertical cliffs
    const slopeHold = 1.0 - smoothstep(0.82, 1.38, slope);
    const altFactor = smoothstep(snowLine, snowLine + 4.2, y);
    const highSummitCap = smoothstep(26.0 - distantBoost * 8.0, 31.0 - distantBoost * 8.0, y) *
      (1.0 - smoothstep(1.18, 1.48, slope));
    return clamp(Math.max(altFactor * (0.36 + 0.64 * slopeHold), highSummitCap), 0, 1);
  }

  /**
   * Detailed continuous biome weight calculation matching terrainShader.ts.
   */
  private evaluateBiomeWeightsDetailed(x: number, z: number): BiomeWeights {
    const y = this.sampleGridHeight(x, z);
    const n = this.getNormal(x, z, this._tmpNormal);
    const slope = Math.acos(clamp(n.y, -1, 1));

    const lakeSdf = this.computeLakeSignedDistance(x, z);
    const creek = this.sampleCreekNearest(x, z);
    const trail = this.evaluateTrailMask(x, z);

    const broad = warpedFbm2D(x * 0.025, z * 0.025, 3, 0.45, 1234);
    const fine = fbm2D(x * 0.09, z * 0.09, 3, 2.0, 0.5, 5678);

    // 1. Alpine snowline above y ~ 24m (Frostspire Summit & high ridges)
    const snow = this.computeSnowWeight(y, slope, x, z, 0.0);

    // 2. Lakeshore pebbles/mud, creek pebble banks, and subtle worn gravel footpaths
    const shoreGravel =
      (1.0 - smoothstep(1.2, 5.4, Math.abs(lakeSdf - 1.1))) * (1.0 - smoothstep(1.9, 3.6, y));
    const creekGravel = 1.0 - smoothstep(1.0, 3.4, creek.dist);
    const alpineScree = smoothstep(20.0, 27.5, y) * (1.0 - smoothstep(0.55, 0.95, slope)) * 0.55;
    const gravel = clamp(
      Math.max(shoreGravel, creekGravel * 0.95, trail * 0.82, alpineScree) * (1.0 - snow),
      0,
      1
    );

    // 3. Fractured alpine granite rock on steep cliffs, bluffs & summit crags
    const slopeRock = smoothstep(0.42, 0.80, slope + fine * 0.08);
    const summitRock = smoothstep(22.0, 30.0, y) * smoothstep(0.18, 0.48, slope);
    const spawnGraniteEdge =
      Math.exp(-Math.pow(Math.hypot(x - -22, z - 31) / 5.5, 2)) * smoothstep(0.22, 0.55, slope) * 0.75;
    const rock = clamp(Math.max(slopeRock, summitRock * 0.85, spawnGraniteEdge) * (1.0 - snow), 0, 1);

    const nonRockSnow = clamp(1.0 - snow - rock, 0, 1);

    // 4. Dark mossy pine-needle forest floor vs lush sunlit alpine meadow grass
    const dSpawn = Math.hypot(x - -14, z - 38);
    const dStones = Math.hypot(x - -58, z - -20);
    const dLake = Math.max(0, lakeSdf);

    // Open sunlit meadow zones: Spawn Overlook bluff, Mirrorwater Tarn sunlit meadows, East terrace, creek meadow
    const spawnMeadowClear = Math.exp(-Math.pow(dSpawn / 21.0, 2)) * 0.85;
    const lakeMeadowClear = (1.0 - smoothstep(4.0, 26.0, dLake)) * (1.0 - smoothstep(6.0, 15.0, y)) * 0.72;
    const easternMeadow = Math.exp(-Math.pow(Math.hypot(x - 48, z - 8) / 26.0, 2)) * 0.68;
    const standingStonesDeepForest = Math.exp(-Math.pow(dStones / 28.0, 2)) * (1.0 - smoothstep(5.5, 12.0, dStones) * 0.6) * 0.72;
    const highForestSlope = smoothstep(6.5, 16.5, y) * (1.0 - smoothstep(20.0, 26.0, y)) * 0.65;

    let forestRaw =
      0.34 +
      broad * 0.42 +
      standingStonesDeepForest +
      highForestSlope -
      spawnMeadowClear -
      lakeMeadowClear -
      easternMeadow;
    forestRaw = clamp(forestRaw + fine * 0.16, 0.04, 0.96);

    const grassShare = 1.0 - gravel * 0.88;
    const forest = nonRockSnow * (1.0 - gravel) * forestRaw;
    const grass = Math.max(0, nonRockSnow * grassShare - forest * 0.92);

    const sum = Math.max(forest + grass + rock + gravel + snow, 1e-4);
    return {
      forest: forest / sum,
      grass: grass / sum,
      rock: rock / sum,
      gravel: gravel / sum,
      snow: snow / sum,
    };
  }

  /**
   * Horizon-based 8-direction vertex AO baked into terrain geometry for rich crevice grounding.
   */
  private computeVertexAO(x: number, z: number, y: number): number {
    let occlusion = 0;
    const dirs = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [0.707, 0.707],
      [-0.707, 0.707],
      [0.707, -0.707],
      [-0.707, -0.707],
    ];
    const radii = [1.4, 3.6, 7.8];
    const weights = [0.45, 0.35, 0.20];

    for (let d = 0; d < dirs.length; d++) {
      const dx = dirs[d][0];
      const dz = dirs[d][1];
      let maxSlope = 0;
      for (let r = 0; r < radii.length; r++) {
        const dist = radii[r];
        const sh = this.sampleGridHeight(x + dx * dist, z + dz * dist);
        const rise = (sh - y) / dist;
        if (rise > maxSlope) maxSlope = rise;
      }
      occlusion += clamp(maxSlope, 0, 1.4) * 0.25;
    }

    // Slightly darken deep lake trough for rich underwater bed contrast
    const lakeSdf = this.computeLakeSignedDistance(x, z);
    const lakeAO = lakeSdf < -3 ? smoothstep(-3, -18, lakeSdf) * 0.16 : 0;
    const ao = clamp(1.0 - occlusion * 0.55 - lakeAO, 0.24, 1.0);
    return ao;
  }

  /**
   * Builds the 440m x 440m sculpted valley BufferGeometry with baked AO, moisture, shoreline & biome attributes.
   */
  private buildMainValleyMesh(material: THREE.MeshStandardMaterial): THREE.Mesh {
    const n = this.gridSize;
    const vertCount = n * n;
    const step = this.size / this.heightSegments;

    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const biomeWeights = new Float32Array(vertCount * 4); // forest, grass, rock, gravel
    const terrainMeta = new Float32Array(vertCount * 4);  // snow, ao, moisture, shoreDist

    const tmpN = new THREE.Vector3();

    for (let iz = 0; iz < n; iz++) {
      const z = -this.halfSize + iz * step;
      const v = iz / this.heightSegments;
      for (let ix = 0; ix < n; ix++) {
        const x = -this.halfSize + ix * step;
        const u = ix / this.heightSegments;
        const idx = iz * n + ix;
        const y = this.heightfield[idx];

        positions[idx * 3] = x;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = z;

        uvs[idx * 2] = u;
        uvs[idx * 2 + 1] = v;

        const bw = this.evaluateBiomeWeightsDetailed(x, z);
        biomeWeights[idx * 4] = bw.forest;
        biomeWeights[idx * 4 + 1] = bw.grass;
        biomeWeights[idx * 4 + 2] = bw.rock;
        biomeWeights[idx * 4 + 3] = bw.gravel;

        const lakeSdf = this.computeLakeSignedDistance(x, z);
        const creekDist = this.sampleCreekNearest(x, z).dist;
        const dStones = Math.hypot(x - STONES_POS.x, z - STONES_POS.z);

        // Moisture: high around lake, creek, and misty western hollow
        const lakeMoist = 1.0 - smoothstep(1.0, 16.0, Math.max(0, lakeSdf));
        const creekMoist = 1.0 - smoothstep(1.5, 12.0, creekDist);
        const hollowMoist = Math.exp(-Math.pow(dStones / 26.0, 2)) * 0.72;
        const noiseMoist = fbm2D(x * 0.03, z * 0.03, 3, 2.0, 0.5, 3030) * 0.22;
        const moisture = clamp(0.18 + Math.max(lakeMoist, creekMoist, hollowMoist) * 0.75 + noiseMoist, 0, 1);

        const ao = this.computeVertexAO(x, z, y);

        terrainMeta[idx * 4] = bw.snow;
        terrainMeta[idx * 4 + 1] = ao;
        terrainMeta[idx * 4 + 2] = moisture;
        terrainMeta[idx * 4 + 3] = lakeSdf;
      }
    }

    // Compute exact smooth vertex normals directly from the grid heights (faster & cleaner!)
    for (let iz = 0; iz < n; iz++) {
      const zm = Math.max(0, iz - 1);
      const zp = Math.min(n - 1, iz + 1);
      for (let ix = 0; ix < n; ix++) {
        const xm = Math.max(0, ix - 1);
        const xp = Math.min(n - 1, ix + 1);
        const hl = this.heightfield[iz * n + xm];
        const hr = this.heightfield[iz * n + xp];
        const hd = this.heightfield[zm * n + ix];
        const hu = this.heightfield[zp * n + ix];
        const nx = hl - hr;
        const ny = (xp - xm) * step;
        const nz = hd - hu;
        const inv = 1 / Math.hypot(nx, ny, nz);
        const idx = iz * n + ix;
        normals[idx * 3] = nx * inv;
        normals[idx * 3 + 1] = ny * inv;
        normals[idx * 3 + 2] = nz * inv;
      }
    }

    // Index buffer matching exact upward-facing triangles (v00, v01, v10) and (v10, v01, v11)
    const indexCount = this.heightSegments * this.heightSegments * 6;
    const indices = new Uint32Array(indexCount);
    let ptr = 0;
    for (let iz = 0; iz < this.heightSegments; iz++) {
      const row0 = iz * n;
      const row1 = (iz + 1) * n;
      for (let ix = 0; ix < this.heightSegments; ix++) {
        const v00 = row0 + ix;
        const v10 = row0 + ix + 1;
        const v01 = row1 + ix;
        const v11 = row1 + ix + 1;
        indices[ptr++] = v00;
        indices[ptr++] = v01;
        indices[ptr++] = v10;
        indices[ptr++] = v10;
        indices[ptr++] = v01;
        indices[ptr++] = v11;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aBiomeWeights', new THREE.BufferAttribute(biomeWeights, 4));
    geometry.setAttribute('aTerrainMeta', new THREE.BufferAttribute(terrainMeta, 4));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();

    return new THREE.Mesh(geometry, material);
  }

  /**
   * Builds a continuous 360-degree distant ring of towering jagged alpine granite & snow peaks
   * spanning radius ~195m..665m (up to 135m tall) so there is ZERO void on any horizon!
   */
  private buildDistantMountainRingMesh(material: THREE.MeshStandardMaterial): THREE.Mesh {
    const angSegs = 240;
    const radSegs = 56;
    const cx = 0;
    const cz = -12;

    // Build smooth radial distances from inner overlap (r=192) out to horizon skirt (r=670)
    // Includes full disc underneath playable valley? No — annular ring from r=186..670 so ZERO void anywhere!
    const vertCount = (angSegs + 1) * (radSegs + 1);
    const positions = new Float32Array(vertCount * 3);
    const biomeWeights = new Float32Array(vertCount * 4);
    const terrainMeta = new Float32Array(vertCount * 4);
    const uvs = new Float32Array(vertCount * 2);

    const radii: number[] = [];
    for (let ir = 0; ir <= radSegs; ir++) {
      const f = ir / radSegs;
      // Denser near transition, sweeping cleanly out to 675m
      radii.push(184 + Math.pow(f, 1.15) * 492);
    }

    for (let ir = 0; ir <= radSegs; ir++) {
      const r = radii[ir];
      for (let ia = 0; ia <= angSegs; ia++) {
        const theta = (ia / angSegs) * Math.PI * 2;
        const x = cx + r * Math.cos(theta);
        const z = cz + r * Math.sin(theta);
        const y = this.evaluateDistantHeight(x, z);

        const idx = ir * (angSegs + 1) + ia;
        positions[idx * 3] = x;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = z;
        uvs[idx * 2] = x * 0.01;
        uvs[idx * 2 + 1] = z * 0.01;

        // Estimate local slope for distant alpine rock vs pine-slope vs alpine snow cap
        const eps = 4.5;
        const sx = (this.evaluateDistantHeight(x + eps, z) - this.evaluateDistantHeight(x - eps, z)) / (2 * eps);
        const sz = (this.evaluateDistantHeight(x, z + eps) - this.evaluateDistantHeight(x, z - eps)) / (2 * eps);
        const slope = Math.atan(Math.hypot(sx, sz));

        const snow = this.computeSnowWeight(y, slope, x, z, 1.35);
        const rock = clamp(smoothstep(0.28, 0.72, slope) + smoothstep(22, 46, y) * 0.75, 0, 1) * (1 - snow);
        const forest = clamp((1 - rock - snow) * (1 - smoothstep(22, 40, y)) * 0.78, 0, 1);
        const grass = Math.max(0, 1 - snow - rock - forest);

        const sum = Math.max(forest + grass + rock + snow, 1e-4);
        biomeWeights[idx * 4] = forest / sum;
        biomeWeights[idx * 4 + 1] = grass / sum;
        biomeWeights[idx * 4 + 2] = rock / sum;
        biomeWeights[idx * 4 + 3] = 0.02;

        // Soft baked AO approximation on steep gullies
        const ao = clamp(1.0 - slope * 0.22, 0.45, 1.0);
        terrainMeta[idx * 4] = snow / sum;
        terrainMeta[idx * 4 + 1] = ao;
        terrainMeta[idx * 4 + 2] = 0.25;
        terrainMeta[idx * 4 + 3] = 999;
      }
    }

    // Compute clean smooth normals across the annular polar mesh
    const normals = new Float32Array(vertCount * 3);
    const stride = angSegs + 1;
    for (let ir = 0; ir <= radSegs; ir++) {
      const rm = Math.max(0, ir - 1);
      const rp = Math.min(radSegs, ir + 1);
      const dr = radii[rp] - radii[rm];
      for (let ia = 0; ia <= angSegs; ia++) {
        const am = ia === 0 ? angSegs - 1 : ia - 1;
        const ap = ia === angSegs ? 1 : ia + 1;
        const r = radii[ir];
        const da = ((ap - am) / angSegs) * Math.PI * 2;

        const hRm = positions[(rm * stride + ia) * 3 + 1];
        const hRp = positions[(rp * stride + ia) * 3 + 1];
        const hAm = positions[(ir * stride + am) * 3 + 1];
        const hAp = positions[(ir * stride + ap) * 3 + 1];

        const dhdr = (hRp - hRm) / Math.max(dr, 1e-4);
        const dhda = (hAp - hAm) / Math.max(r * da, 1e-4);
        const theta = (ia / angSegs) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        // Outward radial unit vector = (cosT, 0, sinT); tangential = (-sinT, 0, cosT)
        const nx = -dhdr * cosT + (dhda / Math.max(r, 1)) * sinT;
        const nz = -dhdr * sinT - (dhda / Math.max(r, 1)) * cosT;
        const ny = 1.0;
        const inv = 1 / Math.hypot(nx, ny, nz);

        const idx = ir * stride + ia;
        normals[idx * 3] = nx * inv;
        normals[idx * 3 + 1] = ny * inv;
        normals[idx * 3 + 2] = nz * inv;
      }
    }

    // Upward-facing triangles: (a, b, c) and (c, b, d)
    const indices = new Uint32Array(radSegs * angSegs * 6);
    let ptr = 0;
    for (let ir = 0; ir < radSegs; ir++) {
      const row0 = ir * stride;
      const row1 = (ir + 1) * stride;
      for (let ia = 0; ia < angSegs; ia++) {
        const a = row0 + ia;
        const b = row0 + ia + 1;
        const c = row1 + ia;
        const d = row1 + ia + 1;
        indices[ptr++] = a;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aBiomeWeights', new THREE.BufferAttribute(biomeWeights, 4));
    geometry.setAttribute('aTerrainMeta', new THREE.BufferAttribute(terrainMeta, 4));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();

    return new THREE.Mesh(geometry, material);
  }

  /**
   * Bakes a 256x256 RGBA HalfFloatType DataTexture for GPU terrain height sampling (WaterSystem shoreline clipping).
   * Channels: R = world height (m), G = lake signed distance (m), B = moisture [0..1], A = AO [0..1].
   */
  private bakeHeightmapTexture(): void {
    if (this.heightmapTexture) {
      this.heightmapTexture.dispose();
    }

    const texSize = 256;
    const data = new Uint16Array(texSize * texSize * 4);
    const toHalf = THREE.DataUtils.toHalfFloat;
    const tmpN = new THREE.Vector3();

    for (let iz = 0; iz < texSize; iz++) {
      const v = iz / (texSize - 1);
      const z = -this.halfSize + v * this.size;
      for (let ix = 0; ix < texSize; ix++) {
        const u = ix / (texSize - 1);
        const x = -this.halfSize + u * this.size;

        const h = this.sampleGridHeight(x, z);
        const lakeSdf = this.computeLakeSignedDistance(x, z);
        const ao = this.computeVertexAO(x, z, h);

        const creekDist = this.sampleCreekNearest(x, z).dist;
        const lakeMoist = 1.0 - smoothstep(1.0, 16.0, Math.max(0, lakeSdf));
        const creekMoist = 1.0 - smoothstep(1.5, 12.0, creekDist);
        const moisture = clamp(Math.max(lakeMoist, creekMoist), 0, 1);

        const idx = (iz * texSize + ix) * 4;
        data[idx] = toHalf(h);
        data[idx + 1] = toHalf(lakeSdf);
        data[idx + 2] = toHalf(moisture);
        data[idx + 3] = toHalf(ao);
      }
    }

    const tex = new THREE.DataTexture(data, texSize, texSize, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
    this.heightmapTexture = tex;
  }
}

// =========================================================================
// PURE MATH HELPERS
// =========================================================================

function catmullRomScalar(p0: number, p1: number, p2: number, p3: number, t: number): number {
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

/** Smooth polynomial minimum (for blending lake coves organically) */
function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}

/** Smooth polynomial maximum (for carving dry headlands into organic lake) */
function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

/** Shortest signed angle difference in radians */
function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Smooth monotonically descending creek water elevation from mountain spring (t=0 -> 13.2m)
 * down to Mirrorwater Tarn inlet (t=1 -> 0.0m) with two scenic cascade rapids.
 */
function computeCreekWaterY(t: number): number {
  const tc = clamp(t, 0, 1);
  // Base smooth descent
  let y = 12.6 * (1.0 - Math.pow(tc, 0.94));
  // Gentle natural micro-pools (very slight dip between rapids, never uphill!)
  y -= smoothstep(0.16, 0.28, tc) * 0.72;
  y -= smoothstep(0.58, 0.70, tc) * 0.85;
  // Subtle leveling right as creek enters Mirrorwater Tarn at t -> 1.0
  const tarnBlend = smoothstep(0.91, 1.0, tc);
  return Math.max(WORLD_CONFIG.LAKE_LEVEL, lerp(y, WORLD_CONFIG.LAKE_LEVEL, tarnBlend));
}

/**
 * Returns rapid intensity [0..1] along the creek spline for whitewater cascade foam.
 */
function computeCreekRapidFactor(t: number): number {
  const r1 = Math.exp(-Math.pow((t - 0.25) / 0.085, 2));
  const r2 = Math.exp(-Math.pow((t - 0.66) / 0.085, 2));
  const r3 = Math.exp(-Math.pow((t - 0.90) / 0.05, 2)) * 0.55;
  return clamp(Math.max(r1, r2, r3), 0, 1);
}
