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
  computeCalibratedMoonDirection,
  computeCalibratedSolarState,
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

interface HeroAlpineSpire {
  x: number;
  z: number;
  height: number;
  radiusX: number;
  radiusZ: number;
  rot: number;
  sharpness: number;
}

const CREEK_SAMPLE_COUNT = 97;
const CREEK_TROUGH_CENTER = { x: 27.5, z: -11.5 };
const SUMMIT_POS = { x: -64, z: -78 };
const STONES_POS = { x: -58, z: -20 };
const CAMP_POS = { x: 34, z: -38 };
const SPAWN_BLUFF = { x: -14, z: 37.5 };

/**
 * Sculpted Matterhorn / Dolomites-style hero granite spires in Tier 2 (r ~ 355..485m)
 * and soaring horizon peaks in Tier 3 (r ~ 580..765m) so the skyline from Spawn Overlook,
 * Mirrorwater Tarn, and Frostspire Summit has unforgettable alpine drama!
 */
const TIER2_HERO_SPIRES: ReadonlyArray<HeroAlpineSpire> = [
  // North / NNE / NNW massif right behind Mirrorwater Tarn & Frostspire Summit!
  { x: -42, z: -410, height: 196, radiusX: 145, radiusZ: 132, rot: 0.28, sharpness: 1.55 },
  { x: 138, z: -425, height: 182, radiusX: 140, radiusZ: 128, rot: -0.35, sharpness: 1.50 },
  { x: -225, z: -360, height: 168, radiusX: 130, radiusZ: 118, rot: 0.72, sharpness: 1.48 },
  { x: 295, z: -345, height: 162, radiusX: 136, radiusZ: 122, rot: -0.62, sharpness: 1.46 },
  { x: -385, z: -205, height: 156, radiusX: 128, radiusZ: 138, rot: 0.15, sharpness: 1.45 },
  { x: 425, z: -135, height: 172, radiusX: 138, radiusZ: 132, rot: -0.22, sharpness: 1.50 },
  { x: -415, z: 62, height: 148, radiusX: 135, radiusZ: 125, rot: 0.48, sharpness: 1.44 },
  { x: 418, z: 145, height: 154, radiusX: 132, radiusZ: 126, rot: -0.44, sharpness: 1.46 },
  { x: 235, z: 365, height: 165, radiusX: 142, radiusZ: 125, rot: 0.32, sharpness: 1.48 },
  { x: -45, z: 405, height: 178, radiusX: 145, radiusZ: 132, rot: -0.18, sharpness: 1.52 },
  { x: -265, z: 340, height: 158, radiusX: 134, radiusZ: 122, rot: 0.55, sharpness: 1.46 },
];

const TIER3_HORIZON_PEAKS: ReadonlyArray<HeroAlpineSpire> = [
  // Towering snow-capped Swiss / Himalayan horizon massifs behind Tier 2
  { x: 22, z: -660, height: 262, radiusX: 205, radiusZ: 175, rot: 0.18, sharpness: 1.48 },
  { x: -310, z: -595, height: 234, radiusX: 188, radiusZ: 165, rot: 0.58, sharpness: 1.44 },
  { x: 355, z: -575, height: 228, radiusX: 190, radiusZ: 165, rot: -0.42, sharpness: 1.45 },
  { x: -580, z: -295, height: 218, radiusX: 175, radiusZ: 185, rot: 0.22, sharpness: 1.42 },
  { x: 615, z: -240, height: 226, radiusX: 182, radiusZ: 190, rot: -0.25, sharpness: 1.45 },
  { x: -605, z: 180, height: 204, radiusX: 178, radiusZ: 182, rot: 0.40, sharpness: 1.42 },
  { x: 590, z: 250, height: 212, radiusX: 182, radiusZ: 176, rot: -0.36, sharpness: 1.44 },
  { x: 295, z: 585, height: 222, radiusX: 190, radiusZ: 175, rot: 0.28, sharpness: 1.45 },
  { x: -115, z: 640, height: 238, radiusX: 200, radiusZ: 178, rot: -0.15, sharpness: 1.46 },
  { x: -395, z: 535, height: 214, radiusX: 185, radiusZ: 170, rot: 0.46, sharpness: 1.42 },
];

export class TerrainSystem implements ITerrainSystem {
  public readonly size: number = WORLD_CONFIG.SIZE;
  public readonly halfSize: number = WORLD_CONFIG.HALF_SIZE;
  public readonly heightSegments: number = 200;
  public readonly gridSize: number = 201;
  public readonly heightfield: Float32Array;
  public readonly group: THREE.Group;
  public readonly sharedFogUniforms: HeightFogSharedUniforms;

  private readonly creekSamples: CreekSample[] = [];
  private mainMesh: THREE.Mesh | null = null;
  private distantMeshes: THREE.Mesh[] = [];
  private distantMaterial: THREE.MeshStandardMaterial | null = null;
  private mainMaterial: THREE.MeshStandardMaterial | null = null;
  private mainUniforms: TerrainShaderUniforms | null = null;
  private distantUniforms: TerrainShaderUniforms | null = null;
  private heightmapTexture: THREE.DataTexture | null = null;
  private assets: LoadedAssets | null = null;
  private initialized = false;

  // Reusable math & color objects (zero per-frame GC allocations)
  private readonly _tmpNormal = new THREE.Vector3();
  private readonly _tmpSunDir = new THREE.Vector3();
  private readonly _tmpFogColor = new THREE.Color();
  private readonly _tmpSunFogColor = new THREE.Color();
  private readonly _tmpAerialColor = new THREE.Color();
  private readonly _tmpLakeColor = new THREE.Color();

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
    this.clearMeshes();

    // 1. AAA PBR terrain shader material for playable alpine valley
    const mainMatBundle = createTerrainMaterial(assets, {
      isDistant: false,
      lakeLevel: WORLD_CONFIG.LAKE_LEVEL,
      sharedFog: this.sharedFogUniforms,
    });
    this.mainMaterial = mainMatBundle.material;
    this.mainUniforms = mainMatBundle.uniforms;

    // Build sculpted 440x440 alpine glacial valley (200x200 grid)
    this.mainMesh = this.buildMainValleyMesh(this.mainMaterial);
    this.mainMesh.name = 'AlpineValleyTerrain';
    // CRITICAL FPS FIX: Terrain receives shadows, does NOT cast its own 200m mesh into shadow map!
    this.mainMesh.receiveShadow = true;
    this.mainMesh.castShadow = false;
    this.group.add(this.mainMesh);

    // 2. Dramatic 3-Layer Jagged Alpine Granite & Snow Mountain Ranges (Tier 1: 180-320m,
    //    Tier 2: 320-540m Dolomites/Matterhorn spires, Tier 3: 540-860m towering snow-capped peaks)
    const distMatBundle = createTerrainMaterial(assets, {
      isDistant: true,
      lakeLevel: WORLD_CONFIG.LAKE_LEVEL,
      sharedFog: this.sharedFogUniforms,
    });
    this.distantMaterial = distMatBundle.material;
    this.distantUniforms = distMatBundle.uniforms;

    const mountainTiers = this.buildDistantMountainRingMesh(this.distantMaterial);
    for (let i = 0; i < mountainTiers.length; i++) {
      const tierMesh = mountainTiers[i];
      tierMesh.name = `DistantAlpinePeaks_Tier${i + 1}`;
      tierMesh.receiveShadow = false;
      tierMesh.castShadow = false;
      this.distantMeshes.push(tierMesh);
      this.group.add(tierMesh);
    }

    // Bake high-resolution heightmap DataTexture for WaterSystem & shaders
    this.bakeHeightmapTexture();
    this.initialized = true;
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState, _playerPos?: Vec3): void {
    const wetness = clamp(atmo.wetness, 0, 1);
    const rain = clamp(atmo.rainIntensity, 0, 1);
    const solar = computeCalibratedSolarState(atmo.timeOfDay);
    const isNight = atmo.isNight || solar.elevation < -0.06;
    const isWetStorm = atmo.weather === 'rain' || atmo.weather === 'storm' || rain > 0.32;
    const nightFactor = isNight
      ? clamp(0.74 + (1.0 - smoothstep(-0.20, 0.04, Math.sin(solar.elevation))) * 0.26, 0, 1)
      : clamp(1.0 - smoothstep(-0.08, 0.08, Math.sin(solar.elevation)), 0, 0.7);

    // Keep height-fog, Rayleigh aerial perspective & night uniforms cleanly synced even before SkyWeather binding
    const fogU = this.sharedFogUniforms;
    if (isNight) {
      const moon = computeCalibratedMoonDirection(atmo.timeOfDay);
      this._tmpSunDir.set(moon.x, moon.y, moon.z).normalize();
      fogU.uSunColor.value.setRGB(0.52, 0.68, 1.0);
    } else {
      this._tmpSunDir.set(solar.dirX, Math.max(0.06, solar.dirY), solar.dirZ).normalize();
      fogU.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    }
    fogU.uSunDir.value.copy(this._tmpSunDir);

    const lerpRate = isWetStorm ? clamp(dt * 8.5, 0, 1) : clamp(dt * 4.0, 0, 1);
    fogU.uIsNight.value = isNight ? 1.0 : 0.0;
    fogU.uNightFactor.value = lerp(fogU.uNightFactor.value, nightFactor, lerpRate);
    fogU.uSunIntensity.value = clamp(atmo.sunIntensity, 0.05, 4.0);

    if (atmo.isUnderwater) {
      fogU.uUnderwater.value = 1.0;
      fogU.uAlpenglowFactor.value = 0.0;
      fogU.uFogColor.value.setRGB(0.024, 0.145, 0.185);
      fogU.uAerialColor.value.setRGB(0.02, 0.12, 0.16);
      fogU.uLakeColor.value.setRGB(0.028, 0.17, 0.21);
      fogU.uFogDensity.value = 0.068;
    } else {
      fogU.uUnderwater.value = 0.0;
      if (isNight) {
        // Deep midnight alpine indigo-blue at night (NEVER bright beige!)
        this._tmpFogColor.setRGB(0.014, 0.026, 0.062);
        this._tmpAerialColor.setRGB(0.018, 0.032, 0.074);
        this._tmpSunFogColor.setRGB(0.05, 0.08, 0.16);
        this._tmpLakeColor.setRGB(0.014, 0.036, 0.068);
        fogU.uAlpenglowFactor.value = 0.0;
      } else if (isWetStorm) {
        // Cold brooding steel-slate rain/storm dusk fog — ZERO pink/lavender wash on distant mountains!
        const dark = clamp(rain * 0.55 + (atmo.weather === 'storm' ? 0.35 : 0), 0, 1);
        this._tmpFogColor.setRGB(lerp(0.105, 0.062, dark), lerp(0.142, 0.088, dark), lerp(0.185, 0.125, dark));
        this._tmpAerialColor.setRGB(lerp(0.095, 0.058, dark), lerp(0.130, 0.084, dark), lerp(0.175, 0.122, dark));
        this._tmpSunFogColor.setRGB(0.12, 0.16, 0.21);
        this._tmpLakeColor.setRGB(0.025, 0.11, 0.15);
        fogU.uAlpenglowFactor.value = 0.0;
      } else {
        // Crisp cool alpine Rayleigh blue aerial perspective by day (never muddy warm beige!)
        const fc = atmo.fogColor;
        this._tmpFogColor.setRGB(
          clamp(fc[0] * 0.80, 0, 1),
          clamp(fc[1] * 0.91, 0, 1),
          clamp(fc[2] * 1.04, 0, 1)
        );
        this._tmpAerialColor.setRGB(
          clamp(fc[0] * 0.68, 0, 1),
          clamp(fc[1] * 0.85, 0, 1),
          clamp(fc[2] * 1.06, 0, 1)
        );
        this._tmpSunFogColor.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
        this._tmpLakeColor.setRGB(0.032, 0.18, 0.22);

        // Golden Alpenglow curve on jagged alpine peaks at 16:20-18:25
        const clearEnough = clamp(1.0 - atmo.cloudCover * 0.9 - rain * 1.2, 0, 1);
        const lowSunBell = smoothstep(-0.02, 0.08, solar.elevation) * (1.0 - smoothstep(0.18, 0.34, solar.elevation));
        const afternoonGate = smoothstep(15.8, 16.8, atmo.timeOfDay) * (1.0 - smoothstep(18.2, 19.0, atmo.timeOfDay));
        const targetAlpen = lowSunBell * afternoonGate * clearEnough;
        fogU.uAlpenglowFactor.value = lerp(fogU.uAlpenglowFactor.value, targetAlpen, lerpRate);
      }
      fogU.uFogColor.value.lerp(this._tmpFogColor, lerpRate);
      fogU.uAerialColor.value.lerp(this._tmpAerialColor, lerpRate);
      fogU.uSkyHorizonColor.value.lerp(this._tmpFogColor, lerpRate);
      fogU.uSunFogColor.value.lerp(this._tmpSunFogColor, lerpRate * 0.7);
      fogU.uLakeColor.value.lerp(this._tmpLakeColor, lerpRate);

      const targetDensity = isNight
        ? clamp(atmo.fogDensity * 0.32, 0.0020, 0.011)
        : isWetStorm
          ? clamp(atmo.fogDensity * 0.42, 0.0042, 0.016)
          : clamp(atmo.fogDensity * 0.34, 0.0020, 0.012);
      fogU.uFogDensity.value = lerp(fogU.uFogDensity.value, targetDensity, lerpRate);

      const mistDensity =
        atmo.weather === 'misty'
          ? 0.0108
          : atmo.weather === 'storm'
            ? 0.0125
            : atmo.weather === 'rain'
              ? 0.0095
              : atmo.weather === 'overcast'
                ? 0.0065
                : isNight
                  ? 0.0028
                  : solar.elevation < 0.24
                    ? 0.0052
                    : 0.0026;
      fogU.uValleyMistDensity.value = lerp(fogU.uValleyMistDensity.value, mistDensity, lerpRate);
    }

    const ambientTemp = (atmo as AtmosphereState & { ambientTempC?: number }).ambientTempC;
    const estimatedSummerTemp =
      ambientTemp !== undefined
        ? ambientTemp
        : atmo.weather === 'snow'
          ? 0.0
          : 14.5 - Math.max(0, rain) * 6.0 - (isNight ? 5.5 : 0.0);
    const isSnowWeather = atmo.weather === 'snow' ? 1.0 : 0.0;

    if (this.mainUniforms) {
      this.mainUniforms.uWetness.value = wetness;
      this.mainUniforms.uRainIntensity.value = rain;
      this.mainUniforms.uAmbientTempC.value = estimatedSummerTemp;
      this.mainUniforms.uSnowWeather.value = isSnowWeather;
      this.mainUniforms.uTime.value = elapsed;
    }
    if (this.distantUniforms) {
      this.distantUniforms.uWetness.value = wetness * 0.65;
      this.distantUniforms.uRainIntensity.value = rain * 0.45;
      this.distantUniforms.uAmbientTempC.value = estimatedSummerTemp;
      this.distantUniforms.uSnowWeather.value = isSnowWeather;
      this.distantUniforms.uTime.value = elapsed;
    }
  }

  /**
   * Exact triangle-consistent height sampling across the 440m x 440m terrain grid.
   * Falls back smoothly to the surrounding 3-layer alpine mountain ranges outside playable bounds.
   */
  public getHeight(x: number, z: number): number {
    if (!this.isInsideBounds(x, z)) {
      const dist = Math.hypot(x, z + 12);
      if (dist <= 880) {
        return this.evaluateCombinedDistantHeight(x, z);
      }
      const clampedX = clamp(x, -this.halfSize, this.halfSize);
      const clampedZ = clamp(z, -this.halfSize, this.halfSize);
      return this.sampleGridHeight(clampedX, clampedZ);
    }
    return this.sampleGridHeight(x, z);
  }

  /**
   * Terrain surface normal via central differences on the heightfield.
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
   * Slope angle in radians (0 = flat, ~0.785 = 45 deg, PI/2 = vertical).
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
      const snow = this.computeSnowWeight(y, slope, x, z, 1.25);
      const rock = clamp(smoothstep(0.28, 0.72, slope) + smoothstep(24, 56, y) * 0.75, 0, 1) * (1 - snow);
      const forest = clamp((1 - rock - snow) * (1 - smoothstep(32, 58, y)) * 0.82, 0, 1);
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
    if (bw.rock >= 0.42) return 'rock';
    if (bw.gravel >= 0.36) return 'gravel';
    if (bw.forest >= bw.grass) return 'forest';
    return 'grass';
  }

  public getWaterLevelAt(x: number, z: number): number {
    const lakeSdf = this.getLakeSignedDistance(x, z);
    if (lakeSdf < 1.2) {
      const h = this.getHeight(x, z);
      if (h <= WORLD_CONFIG.LAKE_LEVEL + 0.08) {
        return WORLD_CONFIG.LAKE_LEVEL;
      }
    }

    const creekInfo = this.sampleCreekNearest(x, z);
    if (creekInfo.dist < creekInfo.halfWidth + 0.85) {
      return creekInfo.waterY;
    }

    const dEnd = Math.hypot(x - WORLD_CONFIG.CREEK_END.x, z - WORLD_CONFIG.CREEK_END.z);
    if (dEnd < 4.5 && this.getHeight(x, z) < 0.25) {
      return WORLD_CONFIG.LAKE_LEVEL;
    }

    return -100;
  }

  public getWaterDepth(x: number, z: number): number {
    const waterY = this.getWaterLevelAt(x, z);
    if (waterY < -50) return 0;
    const groundY = this.getHeight(x, z);
    const depth = waterY - groundY;
    return depth > 0.01 ? depth : 0;
  }

  public getLakeDistance(x: number, z: number): number {
    const sdf = this.getLakeSignedDistance(x, z);
    return sdf <= 0 ? 0 : sdf;
  }

  public getLakeSignedDistance(x: number, z: number): number {
    return this.computeLakeSignedDistance(x, z);
  }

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
    for (let i = 0; i < this.distantMeshes.length; i++) {
      const dm = this.distantMeshes[i];
      dm.geometry.dispose();
      this.group.remove(dm);
    }
    this.distantMeshes.length = 0;
    if (this.mainUniforms) {
      this.mainUniforms.uDetailNoise.value.dispose();
      this.mainUniforms.uTerrainAoRough.value.dispose();
      this.mainUniforms = null;
    }
    if (this.distantUniforms) {
      this.distantUniforms.uDetailNoise.value.dispose();
      this.distantUniforms.uTerrainAoRough.value.dispose();
      this.distantUniforms = null;
    }
    if (this.mainMaterial) {
      if (this.mainMaterial.aoMap && this.mainMaterial.aoMap !== this.assets?.terrain?.rock?.ao) {
        this.mainMaterial.aoMap.dispose();
      }
      this.mainMaterial.dispose();
      this.mainMaterial = null;
    }
    if (this.distantMaterial) {
      if (this.distantMaterial.aoMap && this.distantMaterial.aoMap !== this.assets?.terrain?.rock?.ao) {
        this.distantMaterial.aoMap.dispose();
      }
      this.distantMaterial.dispose();
      this.distantMaterial = null;
    }
  }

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

      const waterY = computeCreekWaterY(t);
      const rapid = computeCreekRapidFactor(t);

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
   */
  private computeLakeSignedDistance(x: number, z: number): number {
    const cx = 25.5;
    const cz = -8.5;
    const dx = x - cx;
    const dz = z - cz;

    const cosR = 0.980067;
    const sinR = 0.198669;
    const lx = dx * cosR + dz * sinR;
    const lz = -dx * sinR + dz * cosR;

    const rx = 35.5;
    const rz = 25.2;
    const angle = Math.atan2(lz / rz, lx / rx);
    const normR = Math.hypot(lx / rx, lz / rz);

    const organicWave =
      1.0 +
      0.105 * Math.sin(angle * 3.0 + 0.55) +
      0.068 * Math.cos(angle * 5.0 - 1.15) +
      0.038 * Math.sin(angle * 7.0 + 0.35);
    const noiseEdge = warpedFbm2D(x * 0.052, z * 0.052, 3, 0.45, 911) * 0.095;
    let sdf = (normR - organicWave) * 29.5 + noiseEdge * 22.0;

    // Scenic shallow SW bay curving gently up to Mirrorwater Tarn landmark (8, 14)
    const dSwBay = Math.hypot((x - 14.2) / 11.2, (z - 6.5) / 6.6) - 0.96;
    sdf = smin(sdf, dSwBay * 10.6, 4.0);

    // East glacial lobe curving gracefully toward (46, -4.5)
    const dEastBay = Math.hypot((x - 42.5) / 15.8, (z - -4.5) / 14.2) - 0.93;
    sdf = smin(sdf, dEastBay * 14.8, 5.0);

    // NW creek-inlet cove receiving the mountain creek at CREEK_END (2, -38)
    const dCreekCove1 = pointToSegment2D(x, z, 2, -36, 6, -23).dist - 4.8;
    const dCreekCove2 = Math.hypot(x - 2.5, z - -33.5) - 4.5;
    sdf = smin(sdf, Math.min(dCreekCove1, dCreekCove2), 3.8);

    // Dry elevated eastern headland / terrace around Abandoned Surveyor Camp (34, -38)
    const dHeadland = Math.hypot((x - 35.0) / 13.5, (z - -40.5) / 10.5) - 1.0;
    sdf = smax(sdf, -(dHeadland * 11.5), 4.5);

    // Subtle mossy granite point between creek cove and surveyor camp
    const dRockPoint = Math.hypot((x - 18.5) / 5.8, (z - -29.0) / 4.2) - 1.0;
    sdf = smax(sdf, -(dRockPoint * 4.8), 2.5);

    return sdf;
  }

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
   * Features a dramatically sculpted wind-carved granite ridge & snow-cornice peak at Frostspire Summit (-64, -78)!
   */
  private evaluateValleyHeight(x: number, z: number): number {
    // 1. Broad glacial valley floor & surrounding forested cirque foothills
    const valleyCx = 2;
    const valleyCz = -16;
    const vr = Math.hypot((x - valleyCx) / 134, (z - valleyCz) / 132);

    const broadHills = warpedFbm2D(x * 0.0095, z * 0.0095, 4, 0.5, 3141);
    const rollingMeadow = fbm2D(x * 0.026, z * 0.026, 4, 2.02, 0.48, 2718);
    const microDetail = fbm2D(x * 0.095, z * 0.095, 3, 2.1, 0.45, 1618);

    let h = 4.15 + broadHills * 1.85 + rollingMeadow * 0.78 + microDetail * 0.16;

    // Natural valley cirque rim rising smoothly toward outer +/-220m perimeter
    const rimMask = smootherstep(0.66, 1.44, vr);
    const rimRidges = ridgedFbm2D(x * 0.014, z * 0.014, 4, 2.1, 0.5, 4242);
    h += rimMask * (22.0 + rimRidges * 18.5);

    // Ensure outer skirt edge near +/-220m blends seamlessly into distant mountain Tier 1
    const boxDist = Math.max(Math.abs(x), Math.abs(z));
    const skirtBlend = smoothstep(178, 218, boxDist);
    const skirtHeight =
      21.0 + ridgedFbm2D(x * 0.012 + 5.3, z * 0.012 - 3.1, 4, 2.1, 0.5, 8181) * 14.0;
    h = lerp(h, Math.max(h, skirtHeight), skirtBlend * 0.85);

    // 2. Spawn Bluff at (-14, 38) elevated to ~6.5m with clean panoramic view NE over Mirrorwater Tarn & NW to Frostspire
    const dSpawn = Math.hypot(x - SPAWN_BLUFF.x, z - SPAWN_BLUFF.z);
    const spawnBluffMask = Math.exp(-Math.pow(dSpawn / 13.5, 2));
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
    const hollowRim =
      Math.exp(-Math.pow((dStones - 21.0) / 9.5, 2)) * (3.8 + rollingMeadow * 1.4);
    h += hollowRim;
    const stonesPlateau = Math.exp(-Math.pow(dStones / 10.5, 2));
    const targetStonesY = 9.5 + rollingMeadow * 0.14 + microDetail * 0.05;
    h = lerp(h, targetStonesY, stonesPlateau * 0.95);

    // 4. Eastern Terrace for Abandoned Surveyor Camp (34, -38, y ~ 3.55m)
    const dCamp = Math.hypot(x - CAMP_POS.x, z - CAMP_POS.z);
    const campTerrace = Math.exp(-Math.pow(dCamp / 11.5, 2));
    const targetCampY = 3.55 + rollingMeadow * 0.14 + microDetail * 0.05;
    h = lerp(h, targetCampY, campTerrace * 0.96);
    const campApproach = Math.exp(-Math.pow(Math.hypot(x - 39, z - -44) / 14.0, 2));
    h = lerp(h, Math.max(h, 4.2 + rollingMeadow * 0.45), campApproach * 0.75);

    // 5. SCULPTED FROSTSPIRE SUMMIT (-64, -78, y ~ 34.0m):
    //    Flat, stable wind-carved granite/snow viewing plateau (ZERO cliff sliding!)
    //    flanked on NW/NE/SW edges by jagged dark alpine granite rock spires!
    const dxSum = x - SUMMIT_POS.x;
    const dzSum = z - SUMMIT_POS.z;
    const dSummit = Math.hypot(dxSum, dzSum);

    if (dSummit < 86) {
      // Diagonal granite arête spine passing through (-64, -78) from WSW to ENE
      const ridgeAlong = dxSum * 0.74 - dzSum * 0.67;   // along ridge crest
      const ridgeAcross = dxSum * 0.67 + dzSum * 0.74;  // perpendicular to ridge (negative = NW precipice!)

      // Elongated knife-edge granite ridge profile (NOT a circular dome!)
      const radialPeak = Math.pow(clamp(1.0 - dSummit / 74.0, 0, 1), 1.52);
      const spineFalloff = Math.pow(clamp(1.0 - Math.hypot(ridgeAlong / 46.0, ridgeAcross / 24.0), 0, 1), 1.38);
      const ridgeCore = lerp(radialPeak, spineFalloff, 0.54);

      // Sharp jagged alpine crag spurs & stepped granite outcrops
      const cragSharp = Math.pow(ridgedFbm2D(x * 0.062, z * 0.062, 5, 2.18, 0.54, 6060), 1.72);
      const cragSecondary = Math.pow(ridgedFbm2D(x * 0.135 + 4.2, z * 0.135 - 2.8, 3, 2.2, 0.5, 6262), 1.85);
      const cragMask = smoothstep(5.5, 15.0, dSummit) * (1.0 - smoothstep(46.0, 78.0, dSummit));

      // Steep dramatic NW alpine cliff drop-off (creates sheer dark granite cliff face overlooking cirque!)
      const nwCliffMask = smootherstep(-5.5, -22.0, ridgeAcross) * (1.0 - smoothstep(38.0, 72.0, dSummit));
      const nwCliffDrop = nwCliffMask * 8.5;

      // Jagged dark alpine granite spires flanking NW, NNE & SW sides of the summit plateau (keeping SE panorama wide open!)
      const horn1 = Math.exp(-Math.pow(Math.hypot(x - -75.5, z - -85.5) / 7.8, 2)) * 6.4;   // NW spire
      const horn2 = Math.exp(-Math.pow(Math.hypot(x - -52.5, z - -84.5) / 7.2, 2)) * 5.8;   // NNE spire
      const horn3 = Math.exp(-Math.pow(Math.hypot(x - -75.0, z - -69.0) / 7.0, 2)) * 4.8;   // SW granite buttress
      const horn4 = Math.exp(-Math.pow(Math.hypot(x - -54.5, z - -75.8) / 5.2, 2)) * 2.2;   // NE jagged crag (tucked clear of SE lake sightline!)

      // Wind-sculpted alpine snow cornice lip along the upper ridge crest (leeward snow drift overhang!)
      const corniceBand =
        Math.exp(-Math.pow((ridgeAcross + 4.8) / 5.0, 2)) *
        smoothstep(5.5, 8.5, dSummit) *
        (1.0 - smoothstep(18.0, 34.0, dSummit));
      const corniceWave = 0.55 + 0.45 * fbm2D(x * 0.14, z * 0.14, 3, 2.1, 0.5, 6363);
      const snowCornice = corniceBand * (1.65 + corniceWave * 1.25);

      // Geological granite stepped ledges on mid-altitude shoulders
      const rawPeakH =
        4.2 +
        ridgeCore * 29.8 -
        nwCliffDrop +
        cragMask * (cragSharp * 6.8 + cragSecondary * 2.4) +
        horn1 +
        horn2 +
        horn3 +
        horn4 +
        snowCornice;

      // Subtle horizontal granite strata steps on crags
      const terraceAmt = smoothstep(11.0, 28.0, rawPeakH) * cragMask * 0.55;
      const strataStepped = lerp(rawPeakH, Math.round(rawPeakH * 0.55) / 0.55, terraceAmt);

      const peakInfluence = 1.0 - smoothstep(48.0, 82.0, dSummit);
      h = lerp(h, Math.max(h, strataStepped), peakInfluence);
    }

    // Sculpt a smooth, seamless wind-carved granite/snow viewing plateau across Frostspire Summit (-64, -78)
    // flowing organically out to the left-foreground beacon/banner lip (-58.0, -74.0) with ZERO cliff notches,
    // while the center-right SE overlook face drops cleanly away to reveal the ENTIRE sparkling Mirrorwater Tarn!
    const dxPlat = x - -63.0;
    const dzPlat = z - -76.2;
    const platAlongSe = dxPlat * 0.66 + dzPlat * 0.75;
    const platAcrossNe = dxPlat * 0.75 - dzPlat * 0.66;
    const platDist = Math.hypot(platAlongSe / 5.2, platAcrossNe / 4.4);
    const mainPlateauCore = 1.0 - smootherstep(0.95, 1.80, platDist);

    // Smooth left-foreground stone lip supporting the brazier (-58.0, -74.0) & banner mast (-58.4, -72.4)
    // joined seamlessly via smooth-maximum (ZERO sharp triangular seam or floating pole!)
    const dBeaconPad = Math.hypot((x - -58.2) / 2.35, (z - -73.2) / 2.35);
    const beaconPadCore = 1.0 - smootherstep(0.92, 1.55, dBeaconPad);
    const plateauCore = clamp(mainPlateauCore + beaconPadCore * (1.0 - mainPlateauCore * 0.85), 0, 1);
    h = lerp(h, 33.95 + microDetail * 0.018, plateauCore * 0.998);

    // Gently lower the SE shoulder directly ahead of (-62, -74) toward Mirrorwater Tarn so the lake opens up wide below!
    const seDir = (x - -60.0) * 0.76 + (z - -72.0) * 0.65;
    const sePerp = (x - -60.0) * 0.65 - (z - -72.0) * 0.76;
    if (seDir > 2.2 && seDir < 24.0 && Math.abs(sePerp) < 11.0) {
      const cutAlong = smootherstep(2.2, 6.5, seDir) * (1.0 - smootherstep(16.0, 24.0, seDir));
      const cutAcross = 1.0 - smootherstep(3.5, 10.5, Math.abs(sePerp));
      const cutMask = cutAlong * cutAcross * (1.0 - plateauCore);
      h -= cutMask * 6.8;
    }

    // Sculpt a smooth, genuinely walkable granite ridge ascent from valley floor up to Frostspire Summit!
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

    // Apply smooth walkable granite trail strictly OUTSIDE the flat summit viewing plateau (zero dip carved into plateau lip!)
    if (minTrailDist < 14.5 && plateauCore < 0.25) {
      const clampedT = clamp(bestTrailT, 0, 1);
      const easedT = clampedT > 0.82 ? lerp(clampedT, 1.0, smootherstep(0.82, 1.0, clampedT) * 0.55) : clampedT;
      const trailY = lerp(4.2, 33.95, easedT) + microDetail * 0.04;
      const plateauGuard = smootherstep(5.8, 11.5, dSummit) * (1.0 - plateauCore);
      const trailCarve = (1.0 - smootherstep(4.0, 13.0, minTrailDist)) * smootherstep(0.0, 0.12, clampedT) * plateauGuard;
      h = lerp(h, trailY, clamp(trailCarve * 1.12, 0, 1));
    }

    // 6. Flowing Mountain Creek from CREEK_START (-28, -118) down into Mirrorwater Tarn at CREEK_END (2, -38)
    const creek = this.sampleCreekNearest(x, z);
    if (creek.dist < 18.0) {
      const bankY = creek.waterY + 0.92 + Math.max(0, creek.dist - creek.halfWidth) * 0.17 + microDetail * 0.1;
      const ravineGuide = 1.0 - smootherstep(creek.halfWidth + 1.4, 17.5, creek.dist);
      h = lerp(h, bankY, ravineGuide);
    }

    // 7. Mirrorwater Tarn organic lake basin
    const lakeSdf = this.computeLakeSignedDistance(x, z);
    if (lakeSdf < 14.0) {
      if (lakeSdf <= 0.0) {
        const insideDist = -lakeSdf;
        const dTrough = Math.hypot(
          (x - CREEK_TROUGH_CENTER.x) / 22.0,
          (z - CREEK_TROUGH_CENTER.z) / 15.5
        );
        const deepFactor = clamp(1.0 - dTrough * 0.72, 0.25, 1.0);
        const basinShape = smoothstep(0.0, 17.5, insideDist);
        let lakeBed = -0.12 - basinShape * (2.85 + deepFactor * 1.98);

        lakeBed += fbm2D(x * 0.11, z * 0.11, 3, 2.0, 0.5, 7777) * 0.16 * smoothstep(0.2, 2.5, insideDist);

        const troughCore = Math.exp(-Math.pow(Math.hypot(x - 27.5, z - -11.5) / 8.5, 2));
        lakeBed = Math.min(lakeBed, lerp(lakeBed, -4.8, troughCore * 0.95));

        // Crystal-clear shallow pebble shelf near SW shoreline for visible drowned pines & fish
        const swShallow = Math.exp(-Math.pow(Math.hypot(x - 13.5, z - 8.5) / 11.5, 2));
        const gentleShelf = -0.12 - insideDist * 0.24;
        lakeBed = lerp(lakeBed, Math.max(lakeBed, gentleShelf), swShallow * 0.62);

        const shoreZero = smoothstep(0.0, 1.35, insideDist);
        const finalLakeY = lerp(0.0, lakeBed, shoreZero);
        h = Math.min(h, finalLakeY);
      } else {
        // Organic rugged rocky lakeshore bank (breaks up smooth uniform beige dam slope!)
        const bankRise = smoothstep(0.0, 11.5, lakeSdf);
        const shoreRuggedness =
          fbm2D(x * 0.21, z * 0.21, 3, 2.1, 0.5, 8822) * 0.38 * (1.0 - smoothstep(2.5, 8.5, lakeSdf)) * smoothstep(0.1, 1.4, lakeSdf);
        const shoreY = WORLD_CONFIG.LAKE_LEVEL + lakeSdf * 0.20 + bankRise * (1.45 + rollingMeadow * 0.34) + shoreRuggedness;
        const creekKeepClear = smootherstep(creek.halfWidth + 0.5, creek.halfWidth + 4.5, creek.dist);
        const blendOut = (1.0 - smootherstep(6.5, 14.0, lakeSdf)) * creekKeepClear;
        h = lerp(h, Math.max(shoreY, h * bankRise + shoreY * (1.0 - bankRise)), blendOut);
      }

      const dTarnMark = Math.hypot(x - 8.0, z - 14.0);
      if (dTarnMark < 4.5) {
        const markBlend = Math.exp(-Math.pow(dTarnMark / 2.2, 2));
        h = lerp(h, 0.18 + microDetail * 0.04, markBlend * 0.92);
      }
    }

    // Final creek stream-bed carve AFTER lake banks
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

    // Keep Abandoned Surveyor Camp (34, -38) dry & gently flat (~3.55m)
    const dCampFinal = Math.hypot(x - CAMP_POS.x, z - CAMP_POS.z);
    if (dCampFinal < 15.5) {
      const cBlend = 1.0 - smootherstep(6.0, 15.5, dCampFinal);
      if (h > 0.7) {
        h = lerp(h, 3.55 + microDetail * 0.04, cBlend * 0.96);
      }
    }

    // Keep Spawn (-14, 38) & Overlook Cairn (-18.5, 35.5) smoothly around y ~ 6.5m
    const dSpawnFinal = Math.hypot(x - WORLD_CONFIG.SPAWN_POS.x, z - WORLD_CONFIG.SPAWN_POS.z);
    if (dSpawnFinal < 6.5) {
      const sBlend = 1.0 - smootherstep(2.8, 6.5, dSpawnFinal);
      h = lerp(h, 6.5 + microDetail * 0.04, sBlend * 0.96);
    }
    const dCairn = Math.hypot(x - -18.5, z - 35.5);
    if (dCairn < 4.5) {
      h = lerp(h, 6.48 + microDetail * 0.03, (1.0 - smootherstep(1.8, 4.5, dCairn)) * 0.92);
    }

    return h;
  }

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

    if (fx + fz <= 1.0) {
      return h00 + fx * (h10 - h00) + fz * (h01 - h00);
    }
    return h11 + (1.0 - fx) * (h01 - h11) + (1.0 - fz) * (h10 - h11);
  }

  /**
   * Evaluates Tier 1 (Near Forested Granite Cliffs & Cirque Walls, 180..335m).
   * Smoothly welds to the square 440x440 valley perimeter with ZERO seam!
   * Carves scenic glacial valley openings to the NNE (behind Mirrorwater Tarn) and SE so
   * the towering Tier 2 Dolomites spires & Tier 3 snow peaks rise dramatically in view!
   */
  private evaluateTier1Height(x: number, z: number): number {
    const cx = 0;
    const cz = -12;
    const dx = x - cx;
    const dz = z - cz;
    const r = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx);

    const clampedX = clamp(x, -this.halfSize + 2, this.halfSize - 2);
    const clampedZ = clamp(z, -this.halfSize + 2, this.halfSize - 2);
    const edgeDistBox = Math.max(Math.abs(x), Math.abs(z));
    const edgeH = this.sampleGridHeight(clampedX, clampedZ);

    const distOutside = Math.max(0, edgeDistBox - 214);
    if (distOutside <= 0.4) {
      return edgeH - 0.35;
    }

    // Dramatic forested granite cliff escarpments rising sharply behind the valley rim (r ~ 225..325m)
    // Lower saddle window to the NNE (theta ~ -1.22 rad) & SE (theta ~ 0.92 rad) reveals Tier 2 & Tier 3 peaks!
    const nneWindow = Math.exp(-Math.pow(angleDiff(theta, -1.18) / 0.34, 2)) * 0.54;
    const seWindow = Math.exp(-Math.pow(angleDiff(theta, 0.92) / 0.32, 2)) * 0.44;
    const massifProfile =
      0.72 +
      0.22 * Math.sin(theta * 3.0 + 0.8) +
      0.16 * Math.cos(theta * 5.0 - 0.6) -
      nneWindow -
      seWindow;

    const riseCliff = smootherstep(6.0, 72.0, distOutside);
    const crestFall = 1.0 - smootherstep(82.0, 155.0, distOutside);

    const warpX = fbm2D(x * 0.008 + 4.1, z * 0.008 - 2.2, 3, 2.0, 0.5, 8101);
    const warpZ = fbm2D(x * 0.008 - 3.7, z * 0.008 + 5.4, 3, 2.0, 0.5, 8102);
    const crags = Math.pow(ridgedFbm2D(x * 0.012 + warpX * 0.4, z * 0.012 + warpZ * 0.4, 4, 2.12, 0.52, 8103), 1.72);
    const cliffSteps = smoothstep(0.35, 0.78, crags);

    const peakH =
      12.0 +
      riseCliff *
        crestFall *
        clamp(massifProfile, 0.28, 1.15) *
        (42.0 + crags * 62.0 + cliffSteps * 14.0);

    const weld = smootherstep(0.0, 26.0, distOutside);
    return lerp(edgeH - 0.35, Math.max(peakH, 6.0), weld);
  }

  /**
   * Evaluates Tier 2 (Midground Sharp Craggy Dolomites / Matterhorn Jagged Granite Spires, 305..560m).
   * Uses ridged multifractal `pow(ridged, 1.85)` + sculpted Dolomites granite spires + glacial U-valleys!
   */
  private evaluateTier2Height(x: number, z: number): number {
    const cx = 0;
    const cz = -12;
    const dx = x - cx;
    const dz = z - cz;
    const r = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx);

    // Undulating non-circular ridge crest radius (365..475m) for dramatic alpine layering!
    const rCrest = 415.0 + 42.0 * Math.sin(theta * 3.0 + 0.55) + 26.0 * Math.cos(theta * 5.0 - 0.9);
    const radialProfile = Math.pow(clamp(1.0 - Math.abs(r - rCrest) / 118.0, 0, 1), 1.38);

    // Carve deep glacial U-valleys between major alpine massifs (exposing Tier 3 peaks beyond!)
    const uValleyNorthEast = Math.exp(-Math.pow(angleDiff(theta, -0.78) / 0.16, 4)) * 0.62;
    const uValleyNorthWest = Math.exp(-Math.pow(angleDiff(theta, -2.18) / 0.15, 4)) * 0.56;
    const uValleyEast = Math.exp(-Math.pow(angleDiff(theta, 0.22) / 0.16, 4)) * 0.52;
    const uValleySouth = Math.exp(-Math.pow(angleDiff(theta, 1.48) / 0.18, 4)) * 0.46;
    const uValleyMask = clamp(
      1.0 - (uValleyNorthEast + uValleyNorthWest + uValleyEast + uValleySouth),
      0.26,
      1.0
    );

    // Ridged multifractal sharpened to pow(ridged, 1.85) for razor-sharp Dolomites/Matterhorn ridges!
    const rx = x * 0.0068;
    const rz = z * 0.0068;
    const wx = fbm2D(rx + 3.7, rz - 4.1, 3, 2.0, 0.5, 7201);
    const wz = fbm2D(rx - 5.2, rz + 2.9, 3, 2.0, 0.5, 7202);
    const ridged = ridgedFbm2D(rx + wx * 0.45, rz + wz * 0.45, 5, 2.14, 0.54, 7203);
    const ridgedSharp = Math.pow(ridged, 1.85);
    const subCrags = Math.pow(ridgedFbm2D(x * 0.017 + 8.3, z * 0.017 - 6.1, 4, 2.18, 0.52, 7204), 1.92);

    let spireMax = 0;
    for (let i = 0; i < TIER2_HERO_SPIRES.length; i++) {
      const sp = TIER2_HERO_SPIRES[i];
      const sdx = x - sp.x;
      const sdz = z - sp.z;
      const cR = Math.cos(sp.rot);
      const sR = Math.sin(sp.rot);
      const lx = (sdx * cR + sdz * sR) / sp.radiusX;
      const lz = (-sdx * sR + sdz * cR) / sp.radiusZ;
      const d = Math.hypot(lx, lz);
      if (d < 1.25) {
        // Jagged faceted Matterhorn pyramid spire + granite flutes!
        const ang = Math.atan2(lz, lx);
        const flute = 1.0 + 0.14 * Math.sin(ang * 5.0 + sp.rot * 4.0) + 0.08 * Math.cos(ang * 8.0 - sp.rot * 3.0);
        const baseCone = Math.pow(clamp(1.0 - d * 0.78 / flute, 0, 1), sp.sharpness);
        const spireCrag = 0.82 + 0.28 * subCrags + 0.14 * ridgedSharp;
        const hSp = sp.height * baseCone * spireCrag;
        if (hSp > spireMax) spireMax = hSp;
      }
    }

    const ridgeMassif =
      radialProfile *
      uValleyMask *
      (22.0 + ridgedSharp * 135.0 + subCrags * 34.0);

    const totalH = Math.max(ridgeMassif, spireMax * uValleyMask) + 4.0;

    // Tuck inner and outer skirts cleanly down below Tier 1 / Tier 3 so ZERO floating edges ever appear!
    const innerTuck = smootherstep(296.0, 342.0, r);
    const outerTuck = 1.0 - smootherstep(515.0, 562.0, r);
    return lerp(2.0, totalH, innerTuck * outerTuck);
  }

  /**
   * Evaluates Tier 3 (Towering Snow-Capped Horizon Alpine Peaks, 515..855m).
   * Stays strictly within camera.far (900m) with graceful atmospheric horizon skirt!
   */
  private evaluateTier3Height(x: number, z: number): number {
    const cx = 0;
    const cz = -12;
    const dx = x - cx;
    const dz = z - cz;
    const r = Math.hypot(dx, dz);
    const theta = Math.atan2(dz, dx);

    const rCrest = 655.0 + 58.0 * Math.sin(theta * 2.0 - 0.4) + 32.0 * Math.cos(theta * 4.0 + 1.1);
    const radialProfile = Math.pow(clamp(1.0 - Math.abs(r - rCrest) / 165.0, 0, 1), 1.32);

    // Broad sweeping glacial troughs in distant horizon range
    const farTrough1 = Math.exp(-Math.pow(angleDiff(theta, -1.62) / 0.20, 4)) * 0.42;
    const farTrough2 = Math.exp(-Math.pow(angleDiff(theta, -0.25) / 0.18, 4)) * 0.38;
    const farMassifEnv = clamp(0.76 + 0.24 * Math.sin(theta * 3.0 - 0.5) + 0.16 * Math.cos(theta * 5.0 + 0.8) - farTrough1 - farTrough2, 0.40, 1.15);

    const rx = x * 0.0042;
    const rz = z * 0.0042;
    const wx = fbm2D(rx + 7.1, rz - 3.4, 3, 2.0, 0.5, 9301);
    const wz = fbm2D(rx - 4.9, rz + 6.2, 3, 2.0, 0.5, 9302);
    const ridged = ridgedFbm2D(rx + wx * 0.5, rz + wz * 0.5, 5, 2.12, 0.53, 9303);
    const sharpPeaks = Math.pow(ridged, 1.90);

    let peakMax = 0;
    for (let i = 0; i < TIER3_HORIZON_PEAKS.length; i++) {
      const sp = TIER3_HORIZON_PEAKS[i];
      const sdx = x - sp.x;
      const sdz = z - sp.z;
      const cR = Math.cos(sp.rot);
      const sR = Math.sin(sp.rot);
      const lx = (sdx * cR + sdz * sR) / sp.radiusX;
      const lz = (-sdx * sR + sdz * cR) / sp.radiusZ;
      const d = Math.hypot(lx, lz);
      if (d < 1.3) {
        const ang = Math.atan2(lz, lx);
        const ridgeFlute = 1.0 + 0.12 * Math.sin(ang * 6.0 + sp.rot * 3.0);
        const cone = Math.pow(clamp(1.0 - d * 0.78 / ridgeFlute, 0, 1), sp.sharpness);
        const hP = sp.height * cone * (0.84 + 0.22 * sharpPeaks);
        if (hP > peakMax) peakMax = hP;
      }
    }

    const rangeH =
      26.0 +
      radialProfile * farMassifEnv * (48.0 + sharpPeaks * 182.0);

    const totalH = Math.max(rangeH, peakMax) + 6.0;

    const innerTuck = smootherstep(508.0, 565.0, r);
    const horizonFade = 1.0 - smootherstep(785.0, 856.0, r);
    return lerp(0.0, totalH, innerTuck * horizonFade);
  }

  /**
   * Combined distant height query for out-of-bounds height lookups (e.g. physics/arrow/sky probes).
   */
  private evaluateCombinedDistantHeight(x: number, z: number): number {
    const r = Math.hypot(x, z + 12);
    if (r < 335) return this.evaluateTier1Height(x, z);
    if (r < 545) return Math.max(this.evaluateTier1Height(x, z), this.evaluateTier2Height(x, z));
    return Math.max(this.evaluateTier2Height(x, z), this.evaluateTier3Height(x, z));
  }

  /**
   * Compute wilderness footpath proximity (0..1).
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
    const minGate = distantBoost > 0.5 ? 38.0 : 19.5;
    if (y < minGate) return 0;
    // Keep the immediate SE overlook flank below the summit crest wind-scoured clear so Mirrorwater Tarn is never veiled by snow!
    let seClearLift = 0;
    if (distantBoost < 0.5) {
      const seD = (x - -60.0) * 0.76 + (z - -72.0) * 0.65;
      const seP = (x - -60.0) * 0.65 - (z - -72.0) * 0.76;
      if (seD > 3.5 && seD < 22.0 && Math.abs(seP) < 9.5) {
        seClearLift = (1.0 - smoothstep(6.0, 9.5, Math.abs(seP))) * smoothstep(3.5, 6.5, seD) * 6.5;
      }
    }
    const driftNoise = warpedFbm2D(x * 0.045, z * 0.045, 3, 0.45, 5151);
    const snowLine = distantBoost > 1.5 ? 72.0 : 22.5 - distantBoost * 10.0 + seClearLift;
    const dynamicSnowLine = snowLine + driftNoise * (distantBoost > 1.5 ? 18.0 : 3.8);
    // Steep granite spires shed snow off sheer faces, holding crisp snow in couloirs & alpine cornices!
    const slopeHold = 1.0 - smoothstep(0.74, 1.32, slope);
    const altFactor = smoothstep(dynamicSnowLine, dynamicSnowLine + (distantBoost > 1.5 ? 28.0 : 5.2), y);
    const highSummitCap =
      smoothstep(27.5 - distantBoost * 10.0, 32.5 - distantBoost * 10.0, y) *
      (1.0 - smoothstep(1.12, 1.45, slope));
    // Wind-carved cornice drift bonus on Frostspire Summit ridge!
    const corniceBonus =
      distantBoost < 0.5 && y > 25.0
        ? smoothstep(25.0, 31.5, y) * (0.28 + 0.32 * smoothstep(-0.2, 0.5, driftNoise))
        : 0;
    return clamp(Math.max(altFactor * (0.32 + 0.68 * slopeHold), highSummitCap, corniceBonus), 0, 1);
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

    // 1. Alpine snowline above y ~ 20m (Frostspire Summit snow cornices & high ridges)
    const snow = this.computeSnowWeight(y, slope, x, z, 0.0);

    // 2. Lakeshore pebbles/mud, creek pebble banks, worn gravel footpaths & alpine scree
    const shoreGravel =
      (1.0 - smoothstep(1.0, 5.0, Math.abs(lakeSdf - 1.0))) * (1.0 - smoothstep(1.8, 3.4, y));
    const creekGravel = 1.0 - smoothstep(1.0, 3.4, creek.dist);
    const alpineScree = smoothstep(19.5, 27.0, y) * (1.0 - smoothstep(0.55, 0.95, slope)) * 0.55;
    const gravel = clamp(
      Math.max(shoreGravel, creekGravel * 0.95, trail * 0.82, alpineScree) * (1.0 - snow),
      0,
      1
    );

    // 3. Fractured alpine granite rock on steep cliffs, bluffs & Frostspire dark granite outcrops!
    const slopeRock = smoothstep(0.46, 0.84, slope + fine * 0.08);
    const summitOutcropNoise = ridgedFbm2D(x * 0.11, z * 0.11, 3, 2.1, 0.5, 6555);
    const summitRock =
      smoothstep(23.2, 30.0, y) *
      (smoothstep(0.26, 0.58, slope) * 0.76 + smoothstep(0.52, 0.82, summitOutcropNoise) * 0.62);
    const spawnGraniteEdge =
      Math.exp(-Math.pow(Math.hypot(x - -22, z - 31) / 4.8, 2)) * smoothstep(0.32, 0.62, slope) * 0.68;
    const rock = clamp(Math.max(slopeRock, summitRock, spawnGraniteEdge) * (1.0 - snow * 0.72), 0, 1);

    const nonRockSnow = clamp(1.0 - snow - rock, 0, 1);

    // 4. Dark mossy pine-needle forest floor vs lush sunlit alpine meadow grass
    const dSpawn = Math.hypot(x - -14, z - 38);
    const dStones = Math.hypot(x - -58, z - -20);
    const dLake = Math.max(0, lakeSdf);

    const spawnMeadowClear = Math.exp(-Math.pow(dSpawn / 22.0, 2)) * 0.86;
    const lakeMeadowClear = (1.0 - smoothstep(4.0, 26.0, dLake)) * (1.0 - smoothstep(6.0, 15.0, y)) * 0.74;
    const easternMeadow = Math.exp(-Math.pow(Math.hypot(x - 48, z - 8) / 26.0, 2)) * 0.68;
    const standingStonesDeepForest = Math.exp(-Math.pow(dStones / 28.0, 2)) * (1.0 - smoothstep(5.5, 12.0, dStones) * 0.6) * 0.72;
    const highForestSlope = smoothstep(6.5, 16.5, y) * (1.0 - smoothstep(19.5, 25.0, y)) * 0.65;

    let forestRaw =
      0.30 +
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
      occlusion += clamp(maxSlope, 0, 1.4) * weights[radii.length - 1] * 1.25;
    }

    const lakeSdf = this.computeLakeSignedDistance(x, z);
    const lakeAO = lakeSdf < -3 ? smoothstep(-3, -18, lakeSdf) * 0.16 : 0;
    return clamp(1.0 - occlusion * 0.55 - lakeAO, 0.24, 1.0);
  }

  /**
   * Builds the 440m x 440m sculpted valley BufferGeometry with baked AO, moisture, shoreline, uv & uv1!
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
    geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geometry.setAttribute('aBiomeWeights', new THREE.BufferAttribute(biomeWeights, 4));
    geometry.setAttribute('aTerrainMeta', new THREE.BufferAttribute(terrainMeta, 4));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();

    return new THREE.Mesh(geometry, material);
  }

  /**
   * Builds 3 distinct overlapping depth tiers of dramatic jagged alpine granite & snow mountains,
   * EACH split into 8 angular sector chunks (45° each, seamless shared seams, tight bounding spheres,
   * `frustumCulled = true`) so ~65% of behind-camera distant mountain triangles are culled automatically!
   */
  private buildDistantMountainRingMesh(material: THREE.MeshStandardMaterial): THREE.Mesh[] {
    const cx = 0;
    const cz = -12;
    const SECTORS = 8;
    const meshes: THREE.Mesh[] = [];

    // Tier 1: Near forested granite cliffs & cirque walls (r = 178..335m) — 8 frustum-culled sectors
    const tier1Radii: number[] = [];
    const t1Rad = 24;
    for (let ir = 0; ir <= t1Rad; ir++) {
      const f = ir / t1Rad;
      tier1Radii.push(178 + Math.pow(f, 1.08) * 157);
    }
    const t1Biome = (y: number, slope: number, x: number, z: number) => {
      const snow = this.computeSnowWeight(y, slope, x, z, 0.72);
      const rock = clamp(smoothstep(0.26, 0.66, slope) + smoothstep(34, 76, y) * 0.8, 0, 1) * (1 - snow);
      const forest = clamp((1 - rock - snow) * (1 - smoothstep(36, 74, y)) * 0.92, 0, 1);
      const grass = Math.max(0, 1 - snow - rock - forest);
      const sum = Math.max(forest + grass + rock + snow, 1e-4);
      return {
        bw: [forest / sum, grass / sum, rock / sum, 0.02] as [number, number, number, number],
        snow: snow / sum,
        ao: clamp(1.0 - slope * 0.26, 0.42, 1.0),
      };
    };
    for (let s = 0; s < SECTORS; s++) {
      const m = this.buildMountainSectorMesh(
        material,
        cx,
        cz,
        s,
        SECTORS,
        30,
        tier1Radii,
        (x, z) => this.evaluateTier1Height(x, z),
        t1Biome
      );
      m.name = `DistantAlpinePeaks_Tier1_Sec${s}`;
      m.frustumCulled = true;
      meshes.push(m);
    }

    // Tier 2: Midground sharp Dolomites / Matterhorn jagged granite spires (r = 298..562m) — 8 frustum-culled sectors
    const tier2Radii: number[] = [];
    const t2Rad = 32;
    for (let ir = 0; ir <= t2Rad; ir++) {
      const f = ir / t2Rad;
      tier2Radii.push(298 + Math.pow(f, 1.02) * 264);
    }
    const t2Biome = (y: number, slope: number, x: number, z: number) => {
      const snow = this.computeSnowWeight(y, slope, x, z, 1.45);
      const rock = clamp(smoothstep(0.16, 0.62, slope) + smoothstep(38, 82, y) * 0.88, 0, 1) * (1 - snow * 0.72);
      const forest = clamp((1 - rock - snow) * (1 - smoothstep(42, 78, y)) * 0.72, 0, 1);
      const grass = Math.max(0, 1 - snow - rock - forest);
      const sum = Math.max(forest + grass + rock + snow, 1e-4);
      return {
        bw: [forest / sum, grass / sum, rock / sum, 0.01] as [number, number, number, number],
        snow: snow / sum,
        ao: clamp(1.0 - slope * 0.30, 0.38, 1.0),
      };
    };
    for (let s = 0; s < SECTORS; s++) {
      const m = this.buildMountainSectorMesh(
        material,
        cx,
        cz,
        s,
        SECTORS,
        38,
        tier2Radii,
        (x, z) => this.evaluateTier2Height(x, z),
        t2Biome
      );
      m.name = `DistantAlpinePeaks_Tier2_Sec${s}`;
      m.frustumCulled = true;
      meshes.push(m);
    }

    // Tier 3: Towering snow-capped alpine horizon peaks (r = 508..858m, strictly < camera.far = 900) — 8 frustum-culled sectors
    const tier3Radii: number[] = [];
    const t3Rad = 24;
    for (let ir = 0; ir <= t3Rad; ir++) {
      const f = ir / t3Rad;
      tier3Radii.push(508 + Math.pow(f, 1.02) * 350);
    }
    const t3Biome = (y: number, slope: number, x: number, z: number) => {
      const snow = this.computeSnowWeight(y, slope, x, z, 2.0);
      const rock = clamp(smoothstep(0.22, 0.68, slope) + smoothstep(55, 115, y) * 0.75, 0, 1) * (1 - snow * 0.78);
      const forest = clamp((1 - rock - snow) * (1 - smoothstep(46, 88, y)) * 0.62, 0, 1);
      const grass = Math.max(0, 1 - snow - rock - forest);
      const sum = Math.max(forest + grass + rock + snow, 1e-4);
      return {
        bw: [forest / sum, grass / sum, rock / sum, 0.0] as [number, number, number, number],
        snow: snow / sum,
        ao: clamp(1.0 - slope * 0.25, 0.45, 1.0),
      };
    };
    for (let s = 0; s < SECTORS; s++) {
      const m = this.buildMountainSectorMesh(
        material,
        cx,
        cz,
        s,
        SECTORS,
        28,
        tier3Radii,
        (x, z) => this.evaluateTier3Height(x, z),
        t3Biome
      );
      m.name = `DistantAlpinePeaks_Tier3_Sec${s}`;
      m.frustumCulled = true;
      meshes.push(m);
    }

    return meshes;
  }

  /**
   * Builds one seamless angular sector chunk of a polar mountain tier ring with exact analytic
   * central-difference normals (guaranteed crack-free across sector seams!) and tight boundingSphere!
   */
  private buildMountainSectorMesh(
    material: THREE.MeshStandardMaterial,
    cx: number,
    cz: number,
    sectorIndex: number,
    sectorCount: number,
    localAngSegs: number,
    radii: number[],
    heightFn: (x: number, z: number) => number,
    biomeFn: (y: number, slope: number, x: number, z: number) => {
      bw: [number, number, number, number];
      snow: number;
      ao: number;
    }
  ): THREE.Mesh {
    const radSegs = radii.length - 1;
    const vertCount = (localAngSegs + 1) * (radSegs + 1);
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const biomeWeights = new Float32Array(vertCount * 4);
    const terrainMeta = new Float32Array(vertCount * 4);
    const uvs = new Float32Array(vertCount * 2);

    const stride = localAngSegs + 1;
    const sectorSpan = (Math.PI * 2) / sectorCount;
    const startTheta = sectorIndex * sectorSpan;
    const dTheta = sectorSpan / localAngSegs;

    // 1. Evaluate elevations & exact analytic central-difference normals in world space (100% seamless seams!)
    for (let ir = 0; ir <= radSegs; ir++) {
      const r = radii[ir];
      const rm = Math.max(0, ir - 1);
      const rp = Math.min(radSegs, ir + 1);
      const dr = radii[rp] - radii[rm];
      for (let ia = 0; ia <= localAngSegs; ia++) {
        const theta = startTheta + ia * dTheta;
        const x = cx + r * Math.cos(theta);
        const z = cz + r * Math.sin(theta);
        const y = heightFn(x, z);

        const idx = ir * stride + ia;
        positions[idx * 3] = x;
        positions[idx * 3 + 1] = y;
        positions[idx * 3 + 2] = z;
        uvs[idx * 2] = x * 0.01;
        uvs[idx * 2 + 1] = z * 0.01;

        // Evaluate neighbor heights in polar space (shared exact border values across adjacent sectors!)
        const hRm = heightFn(cx + radii[rm] * Math.cos(theta), cz + radii[rm] * Math.sin(theta));
        const hRp = heightFn(cx + radii[rp] * Math.cos(theta), cz + radii[rp] * Math.sin(theta));
        const hAm = heightFn(cx + r * Math.cos(theta - dTheta), cz + r * Math.sin(theta - dTheta));
        const hAp = heightFn(cx + r * Math.cos(theta + dTheta), cz + r * Math.sin(theta + dTheta));

        const dhdr = (hRp - hRm) / Math.max(dr, 1e-4);
        const dhda = (hAp - hAm) / Math.max(r * dTheta * 2.0, 1e-4);
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        const nx = -dhdr * cosT + (dhda / Math.max(r, 1)) * sinT;
        const nz = -dhdr * sinT - (dhda / Math.max(r, 1)) * cosT;
        const ny = 1.0;
        const inv = 1 / Math.hypot(nx, ny, nz);

        normals[idx * 3] = nx * inv;
        normals[idx * 3 + 1] = ny * inv;
        normals[idx * 3 + 2] = nz * inv;

        const slope = Math.atan(Math.hypot(dhdr, dhda / Math.max(r, 1)));
        const b = biomeFn(y, slope, x, z);
        biomeWeights[idx * 4] = b.bw[0];
        biomeWeights[idx * 4 + 1] = b.bw[1];
        biomeWeights[idx * 4 + 2] = b.bw[2];
        biomeWeights[idx * 4 + 3] = b.bw[3];

        terrainMeta[idx * 4] = b.snow;
        terrainMeta[idx * 4 + 1] = b.ao;
        terrainMeta[idx * 4 + 2] = 0.22;
        terrainMeta[idx * 4 + 3] = 999;
      }
    }

    const indices = new Uint32Array(radSegs * localAngSegs * 6);
    let ptr = 0;
    for (let ir = 0; ir < radSegs; ir++) {
      const row0 = ir * stride;
      const row1 = (ir + 1) * stride;
      for (let ia = 0; ia < localAngSegs; ia++) {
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
    geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(uvs), 2));
    geometry.setAttribute('aBiomeWeights', new THREE.BufferAttribute(biomeWeights, 4));
    geometry.setAttribute('aTerrainMeta', new THREE.BufferAttribute(terrainMeta, 4));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = true;
    return mesh;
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

function smin(a: number, b: number, k: number): number {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}

function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k);
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function computeCreekWaterY(t: number): number {
  const tc = clamp(t, 0, 1);
  let y = 12.6 * (1.0 - Math.pow(tc, 0.94));
  y -= smoothstep(0.16, 0.28, tc) * 0.72;
  y -= smoothstep(0.58, 0.70, tc) * 0.85;
  const tarnBlend = smoothstep(0.91, 1.0, tc);
  return Math.max(WORLD_CONFIG.LAKE_LEVEL, lerp(y, WORLD_CONFIG.LAKE_LEVEL, tarnBlend));
}

function computeCreekRapidFactor(t: number): number {
  const r1 = Math.exp(-Math.pow((t - 0.25) / 0.085, 2));
  const r2 = Math.exp(-Math.pow((t - 0.66) / 0.085, 2));
  const r3 = Math.exp(-Math.pow((t - 0.90) / 0.05, 2)) * 0.55;
  return clamp(Math.max(r1, r2, r3), 0, 1);
}
