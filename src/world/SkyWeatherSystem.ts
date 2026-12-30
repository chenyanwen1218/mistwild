import * as THREE from 'three';
import type { LoadedAssets } from '../assets/TextureLibrary';
import {
  WORLD_CONFIG,
  type AtmosphereState,
  type QualityPreset,
  type TimeOfDayPreset,
  type Vec3,
} from '../types/game';
import { clamp, computeCalibratedMoonDirection, computeCalibratedSolarState, lerp, smoothstep } from './noise';
import { createSharedHeightFogUniforms, type HeightFogSharedUniforms } from './terrainShader';

export interface SkyLightingPalette {
  zenithColor: THREE.Color;
  horizonColor: THREE.Color;
  twilightColor: THREE.Color;
  sunFogColor: THREE.Color;
  aerialColor: THREE.Color;
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  bounceColor: THREE.Color;
  fogColor: THREE.Color;
  moonDir: THREE.Vector3;
  effectiveLightDir: THREE.Vector3;
  effectiveLightColor: THREE.Color;
  effectiveLightIntensity: number;
  hemiIntensity: number;
  bounceIntensity: number;
  envIntensity: number;
  mistFactor: number;
  nightFactor: number;
}

export interface LightningStrikeEvent {
  dirX: number;
  dirZ: number;
  distance: number;
  timestamp: number;
}

export type FogUniformTarget = Record<string, THREE.IUniform> | HeightFogSharedUniforms;

const DEG2RAD = Math.PI / 180;
void DEG2RAD;

/**
 * AAA Atmospheric Sky, HDRI PMREM IBL, Cinematic Day / Deep Starry Night Lighting & Unified Fog System:
 * - `initEnvironment(renderer, scene, assets)` bakes Poly Haven Alpine Sky HDRI + procedural midnight
 *   indigo & overcast PMREM environment maps into `scene.environment` for real PBR IBL reflections!
 * - `registerFogTarget(target)` unifies atmospheric height fog & Rayleigh aerial perspective across
 *   terrain, water, forest, and custom shaders.
 * - Daytime: crisp alpine cobalt-blue zenith, luminous sunlit horizon, sculpted clouds with silver lining,
 *   strong warm golden sunlight + cool blue sky fill.
 * - Starry Night: deep velvet midnight indigo (`#040814` zenith -> `#0a162c` horizon), bright glowing
 *   silver moon, dense twinkling stars & Milky Way band, slashed moonlight (`0.16`), hemi (`0.10`),
 *   bounce (`0.04`), and `scene.environmentIntensity = 0.08`.
 */
export class SkyWeatherSystem {
  public readonly group: THREE.Group;
  public readonly sunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly bounceLight: THREE.DirectionalLight;
  public readonly heightFogUniforms: HeightFogSharedUniforms;
  /** Exposed spatial lightning strike hook so AudioEngine triggers delayed directional thunder in exact sync. */
  public lastLightningEvent: LightningStrikeEvent | null = null;

  private skyMesh: THREE.Mesh;
  private skyMaterial: THREE.ShaderMaterial;
  private fog: THREE.FogExp2;
  private registeredFogTargets: FogUniformTarget[] = [];
  private sceneRef: THREE.Scene | null = null;

  // Synchronized storm lightning state (zero per-frame GC)
  private nextLightningTime = 3.8;
  private lightningFlashTimer = 0;
  private lightningFlashStrength = 0;
  private readonly lightningDir = new THREE.Vector3(0.28, 0.36, -0.89).normalize();
  private lightningDistance = 210;

  // HDRI PMREM IBL resources
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private dayEnvTarget: THREE.WebGLRenderTarget | null = null;
  private nightEnvTarget: THREE.WebGLRenderTarget | null = null;
  private overcastEnvTarget: THREE.WebGLRenderTarget | null = null;
  private ownedEnvTextures: THREE.Texture[] = [];
  private dayEnvMap: THREE.Texture | null = null;
  private nightEnvMap: THREE.Texture | null = null;
  private overcastEnvMap: THREE.Texture | null = null;
  private smoothEnvIntensity = 0.62;
  private smoothNightFactor = 0.0;

  private currentQuality: QualityPreset = 'high';
  private currentPalette: SkyLightingPalette;

  // Smoothly interpolated lighting state to prevent abrupt visual pops
  private readonly smoothZenith = new THREE.Color(0.06, 0.24, 0.62);
  private readonly smoothHorizon = new THREE.Color(0.56, 0.76, 0.94);
  private readonly smoothTwilight = new THREE.Color(0.96, 0.54, 0.34);
  private readonly smoothHemiSky = new THREE.Color(0.42, 0.64, 0.92);
  private readonly smoothHemiGround = new THREE.Color(0.18, 0.22, 0.14);
  private readonly smoothSunFog = new THREE.Color(0.96, 0.86, 0.72);
  private readonly smoothAerial = new THREE.Color(0.38, 0.56, 0.76);
  private readonly smoothMistColor = new THREE.Color(0.56, 0.74, 0.90);
  private readonly smoothSceneBg = new THREE.Color(0.48, 0.66, 0.82);
  private readonly _tmpColorA = new THREE.Color();
  private readonly _tmpColorB = new THREE.Color();
  private smoothMist = 0.14;
  private smoothFogDensity = 0.0032;

  // Reusable math objects (zero per-frame GC)
  private readonly _lightRight = new THREE.Vector3();
  private readonly _lightUp = new THREE.Vector3();
  private readonly _snappedFocus = new THREE.Vector3();
  private readonly _lightDir = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SkyWeatherSystem';
    this.heightFogUniforms = createSharedHeightFogUniforms(WORLD_CONFIG.LAKE_LEVEL);
    this.fog = new THREE.FogExp2(0x6b98c2, 0.0032);

    // 1. Tightly fitted 1024x1024 shadow-casting DirectionalLight (Sun / Moon) with crisp grounded frustum (±34m)
    this.sunLight = new THREE.DirectionalLight(0xfff0d2, 2.8);
    this.sunLight.name = 'SunMoonLight';
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.bias = -0.0032;
    this.sunLight.shadow.normalBias = 0.085;
    this.sunLight.shadow.radius = 1.4;
    this.sunLight.shadow.camera.near = 55;
    this.sunLight.shadow.camera.far = 165;
    this.sunLight.shadow.camera.left = -34;
    this.sunLight.shadow.camera.right = 34;
    this.sunLight.shadow.camera.top = 34;
    this.sunLight.shadow.camera.bottom = -34;
    this.sunLight.target.position.set(-14, 6, 38);

    // 2. Physically-calibrated sky/ground HemisphereLight (sculptural contrast, never washed-out flat!)
    this.hemiLight = new THREE.HemisphereLight(0x5b9ad6, 0x222b1a, 0.46);
    this.hemiLight.name = 'SkyGroundHemiLight';

    // 3. Opposite-horizon bounce DirectionalLight for restrained cool alpine shadow fill
    this.bounceLight = new THREE.DirectionalLight(0x6c9cd4, 0.20);
    this.bounceLight.name = 'HorizonBounceLight';
    this.bounceLight.castShadow = false;
    this.bounceLight.position.set(-40, 28, 45);

    // 4. Custom GLSL Rayleigh + Mie + Starry Night + Volumetric Cloud Sky Dome
    const skyBuilt = this.createSkyDome();
    this.skyMesh = skyBuilt.mesh;
    this.skyMaterial = skyBuilt.material;

    this.group.add(this.skyMesh);
    this.group.add(this.sunLight);
    this.group.add(this.sunLight.target);
    this.group.add(this.hemiLight);
    this.group.add(this.bounceLight);
    this.group.add(this.bounceLight.target);

    this.currentPalette = this.createDefaultPalette();
  }

  /**
   * Bakes real HDRI PMREM IBL environment maps (`assets.hdri` + procedural midnight indigo & overcast)
   * and activates `scene.environment` so every PBR surface (wet rocks, wood, flint, leather, lake pebbles)
   * receives authentic alpine sky reflections and ambient diffuse GI!
   */
  public initEnvironment(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    assets: LoadedAssets
  ): void {
    this.sceneRef = scene;
    this.disposeEnvironment();

    try {
      this.pmremGenerator = new THREE.PMREMGenerator(renderer);
      this.pmremGenerator.compileEquirectangularShader();

      // 1. Primary Daytime Alpine HDRI PMREM (from Poly Haven alpine_sky_1k.hdr or crisp procedural fallback)
      const hdrSource = assets?.hdri ?? this.createProceduralSkyEnvTexture('day');
      if (!assets?.hdri) this.ownedEnvTextures.push(hdrSource);
      hdrSource.mapping = THREE.EquirectangularReflectionMapping;
      this.dayEnvTarget = this.pmremGenerator.fromEquirectangular(hdrSource);
      this.dayEnvMap = this.dayEnvTarget.texture;

      // 2. Deep Midnight Indigo + Silver Moon PMREM (so night PBR reflections NEVER reflect bright daytime clouds!)
      const nightTex = this.createProceduralSkyEnvTexture('night');
      this.ownedEnvTextures.push(nightTex);
      this.nightEnvTarget = this.pmremGenerator.fromEquirectangular(nightTex);
      this.nightEnvMap = this.nightEnvTarget.texture;

      // 3. Cool Overcast / Storm Slate Sky PMREM (so rain & storm wet rocks reflect brooding steel-blue sky!)
      const overcastTex = this.createProceduralSkyEnvTexture('overcast');
      this.ownedEnvTextures.push(overcastTex);
      this.overcastEnvTarget = this.pmremGenerator.fromEquirectangular(overcastTex);
      this.overcastEnvMap = this.overcastEnvTarget.texture;

      scene.environment = this.dayEnvMap;
      scene.environmentIntensity = this.smoothEnvIntensity;
    } catch {
      // Non-fatal on restricted headless software contexts
      scene.environment = null;
    }
  }

  /**
   * Registers any custom shader uniform map (or TerrainSystem's HeightFogSharedUniforms)
   * so every height-fog & Rayleigh aerial perspective uniform updates in exact lockstep!
   */
  public registerFogTarget(target: FogUniformTarget): void {
    if (!target) return;
    if (!this.registeredFogTargets.includes(target)) {
      this.registeredFogTargets.push(target);
    }
  }

  public getPalette(): SkyLightingPalette {
    return this.currentPalette;
  }

  public getFog(): THREE.FogExp2 {
    return this.fog;
  }

  public getEffectiveSunDirection(out?: THREE.Vector3): THREE.Vector3 {
    const v = out ?? new THREE.Vector3();
    return v.copy(this.currentPalette.effectiveLightDir);
  }

  public getMoonDirection(out?: THREE.Vector3): THREE.Vector3 {
    const v = out ?? new THREE.Vector3();
    return v.copy(this.currentPalette.moonDir);
  }

  /**
   * Binds scene reference and applies initial exponential height fog & background.
   */
  public applyAtmosphere(scene: THREE.Scene, atmo: AtmosphereState): void {
    this.sceneRef = scene;
    scene.fog = this.fog;

    if (atmo.isUnderwater) {
      this.fog.color.setRGB(0.024, 0.145, 0.185);
      this.fog.density = 0.068;
      this.smoothSceneBg.setRGB(0.020, 0.115, 0.155);
      scene.background = this.smoothSceneBg.clone();
    } else {
      const isWetStorm =
        atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.32;
      const isNight = atmo.isNight || Math.sin(atmo.sunElevation) < -0.05;
      if (isNight) {
        this.fog.color.setRGB(0.014, 0.026, 0.064);
        this.smoothSceneBg.setRGB(0.009, 0.017, 0.044);
      } else if (isWetStorm) {
        // Cold steel-slate rain/storm mist — NEVER pastel pink/lavender!
        const dark = clamp(atmo.rainIntensity * 0.55 + (atmo.weather === 'storm' ? 0.35 : 0), 0, 1);
        this.fog.color.setRGB(lerp(0.11, 0.06, dark), lerp(0.145, 0.085, dark), lerp(0.19, 0.12, dark));
        this.smoothSceneBg.copy(this.fog.color);
      } else {
        const fc = atmo.fogColor;
        this.fog.color.setRGB(
          clamp(fc[0] * 0.82, 0, 1),
          clamp(fc[1] * 0.91, 0, 1),
          clamp(fc[2] * 1.02, 0, 1)
        );
        this.smoothSceneBg.copy(this.fog.color);
      }
      const weatherBoost =
        atmo.weather === 'misty'
          ? 1.45
          : atmo.weather === 'storm'
            ? 1.55
            : atmo.weather === 'rain'
              ? 1.25
              : atmo.weather === 'overcast'
                ? 1.1
                : 1.0;
      this.fog.density = isNight
        ? clamp(atmo.fogDensity * 0.36 * weatherBoost, 0.0022, 0.014)
        : clamp(atmo.fogDensity * 0.40 * weatherBoost, 0.0022, 0.015);
      scene.background = this.smoothSceneBg.clone();
    }
  }

  /**
   * Updates sky dome shaders, Rayleigh+Mie scattering, volumetric clouds, HDRI IBL,
   * sun/moon lights, texel-snapped 2048x2048 PCFSoftShadowMap, GI hemisphere/bounce lighting,
   * synchronized storm lightning, and unified height fog uniforms across all registered targets.
   */
  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    playerPos: Vec3 = { x: -14, y: 6.5, z: 38 },
    quality: QualityPreset = 'high'
  ): void {
    const smoothRate = clamp(dt * 4.0, 0, 1);
    const fastRate = clamp(dt * 6.5, 0, 1);
    this.currentQuality = quality;

    // 0. Calibrate astronomical sun trajectory & storm color fields directly onto `atmo` so
    //    TerrainSystem, ForestSystem, VegetationSystem, WaterSystem & PostProcessPipeline all agree 100%!
    const solar = computeCalibratedSolarState(atmo.timeOfDay);
    atmo.sunElevation = solar.elevation;
    atmo.sunAzimuth = solar.azimuth;
    atmo.sunDirection.x = solar.dirX;
    atmo.sunDirection.y = solar.dirY;
    atmo.sunDirection.z = solar.dirZ;

    const isWetStorm =
      atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.32;
    if (!atmo.isNight && isWetStorm) {
      // Eliminate pink/lavender wash in rainy/stormy dusk across downstream terrain & post-process!
      const dark = clamp(atmo.rainIntensity * 0.55 + (atmo.weather === 'storm' ? 0.35 : 0), 0, 1);
      atmo.fogColor[0] = lerp(0.115, 0.065, dark);
      atmo.fogColor[1] = lerp(0.150, 0.092, dark);
      atmo.fogColor[2] = lerp(0.195, 0.130, dark);
      atmo.ambientColor[0] = lerp(0.14, 0.10, dark);
      atmo.ambientColor[1] = lerp(0.19, 0.14, dark);
      atmo.ambientColor[2] = lerp(0.26, 0.20, dark);
      atmo.sunColor[0] = 0.54;
      atmo.sunColor[1] = 0.64;
      atmo.sunColor[2] = 0.78;
    } else if (!atmo.isNight && atmo.timeOfDay >= 16.15 && atmo.timeOfDay <= 18.55) {
      // Molten amber-gold golden hour sunlight for Alpenglow & liquid-gold lake reflections!
      const gT = smoothstep(16.15, 17.35, atmo.timeOfDay);
      atmo.sunColor[0] = 1.0;
      atmo.sunColor[1] = lerp(0.84, 0.64, gT);
      atmo.sunColor[2] = lerp(0.54, 0.28, gT);
    } else if (!atmo.isNight && atmo.timeOfDay >= 6.4 && atmo.timeOfDay <= 8.8) {
      // Warm golden ENE morning side-frontal cross-light (warm sunlit peaks & deer, NEVER nuclear whiteout!)
      const mT = smoothstep(6.4, 8.8, atmo.timeOfDay);
      atmo.sunColor[0] = 1.0;
      atmo.sunColor[1] = lerp(0.81, 0.89, mT);
      atmo.sunColor[2] = lerp(0.56, 0.72, mT);
    }

    // 1. Synchronized Storm Lightning Strike Event Hook (visual flash + spatial AudioEngine thunder sync!)
    const atmoExt = atmo as AtmosphereState & {
      lightningFlash?: boolean;
      lightningDirX?: number;
      lightningDirZ?: number;
      lightningDistance?: number;
    };
    const lightningActiveWeather =
      atmo.weather === 'storm' || (atmo.weather === 'rain' && atmo.rainIntensity > 0.72);
    let justFlashed = false;
    if (lightningActiveWeather && !atmo.isUnderwater) {
      if (this.lightningFlashTimer > 0) {
        this.lightningFlashTimer = Math.max(0, this.lightningFlashTimer - dt);
      }
      if (elapsed >= this.nextLightningTime) {
        // Deterministic alpine mountain storm bolt azimuth & physical distance
        const seedPhase = elapsed * 1.73 + atmo.dayCount * 4.31;
        const az = seedPhase * 1.37;
        const dist = 145 + ((Math.sin(seedPhase * 2.19) * 0.5 + 0.5) * 235);
        const dirX = Math.cos(az);
        const dirZ = Math.sin(az);
        this.lightningDir.set(dirX, 0.28 + (Math.sin(seedPhase * 3.1) * 0.5 + 0.5) * 0.24, dirZ).normalize();
        this.lightningDistance = dist;
        this.lightningFlashTimer = 0.36;
        justFlashed = true;
        this.lastLightningEvent = {
          dirX,
          dirZ,
          distance: dist,
          timestamp: elapsed,
        };
        this.nextLightningTime = elapsed + (atmo.weather === 'storm' ? 5.8 : 15.0) + ((Math.sin(seedPhase * 5.7) * 0.5 + 0.5) * (atmo.weather === 'storm' ? 8.5 : 14.0));
      }
    } else {
      this.lightningFlashTimer = 0;
      this.nextLightningTime = elapsed + 3.2;
    }

    if (this.lightningFlashTimer > 0) {
      const ft = 1.0 - this.lightningFlashTimer / 0.36;
      // Classic realistic double-stroke alpine lightning flash envelope!
      const stroke1 = Math.exp(-Math.pow((ft - 0.12) * 26.0, 2.0));
      const stroke2 = Math.exp(-Math.pow((ft - 0.42) * 22.0, 2.0)) * 0.72;
      this.lightningFlashStrength = clamp(stroke1 + stroke2, 0, 1.35);
    } else {
      this.lightningFlashStrength = 0;
    }

    atmoExt.lightningFlash = justFlashed || this.lightningFlashTimer > 0.16;
    if (justFlashed && this.lastLightningEvent) {
      atmoExt.lightningDirX = this.lastLightningEvent.dirX;
      atmoExt.lightningDirZ = this.lastLightningEvent.dirZ;
      atmoExt.lightningDistance = this.lastLightningEvent.distance;
    }

    // 2. Compute physically-inspired atmospheric lighting & scattering palette from calibrated time of day & weather
    const palette = this.computeAtmosphericPalette(atmo);
    this.currentPalette = palette;

    // Smooth color transitions for natural dawn/dusk/weather/night transitions
    const colorRate = isWetStorm ? clamp(dt * 8.5, 0, 1) : smoothRate;
    this.smoothZenith.lerp(palette.zenithColor, colorRate);
    this.smoothHorizon.lerp(palette.horizonColor, colorRate);
    this.smoothTwilight.lerp(palette.twilightColor, colorRate);
    this.smoothHemiSky.lerp(palette.hemiSkyColor, colorRate);
    this.smoothHemiGround.lerp(palette.hemiGroundColor, colorRate);
    this.smoothSunFog.lerp(palette.sunFogColor, colorRate);
    this.smoothAerial.lerp(palette.aerialColor, colorRate);
    this.smoothMist += (palette.mistFactor - this.smoothMist) * smoothRate;
    this.smoothNightFactor += (palette.nightFactor - this.smoothNightFactor) * fastRate;
    this.smoothEnvIntensity += (palette.envIntensity - this.smoothEnvIntensity) * colorRate;

    // 3. Update GLSL Rayleigh + Mie + Starry Night + Volumetric Cloud Sky Dome uniforms
    const u = this.skyMaterial.uniforms;
    u.uTime.value = elapsed;
    u.uSunDir.value.set(solar.dirX, solar.dirY, solar.dirZ).normalize();
    u.uMoonDir.value.copy(palette.moonDir);
    u.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    u.uSunElevation.value = solar.elevation;
    u.uIsNight.value = atmo.isNight ? 1.0 : 0.0;
    u.uNightFactor.value = clamp(this.smoothNightFactor, 0, 1);
    u.uZenithColor.value.copy(this.smoothZenith);
    u.uHorizonColor.value.copy(this.smoothHorizon);
    u.uTwilightColor.value.copy(this.smoothTwilight);
    u.uSunFogColor.value.copy(this.smoothSunFog);
    u.uFogColor.value.setRGB(
      palette.fogColor.r,
      palette.fogColor.g,
      palette.fogColor.b
    );
    u.uFogDensity.value = atmo.fogDensity;
    u.uCloudCover.value = clamp(atmo.cloudCover, 0, 1);
    u.uRainIntensity.value = clamp(atmo.rainIntensity, 0, 1);
    u.uMistFactor.value = clamp(this.smoothMist, 0, 1);
    u.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
    u.uWindSpeed.value = clamp(atmo.windSpeed, 0, 1.5);
    u.uIsStorm.value = atmo.weather === 'storm' ? 1.0 : 0.0;
    u.uIsWetStorm.value = isWetStorm ? 1.0 : 0.0;
    u.uLightningFlash.value = this.lightningFlashStrength;
    u.uLightningDir.value.copy(this.lightningDir);
    u.uIsUnderwater.value = atmo.isUnderwater ? 1.0 : 0.0;
    u.uDayCount.value = atmo.dayCount;

    // 4. Update Shadow-Casting Sun / Moon DirectionalLight with tight texel-snapped frustum!
    this.updateDirectionalShadowLight(atmo, playerPos, palette, smoothRate, quality);

    // 5. Update physically-calibrated HemisphereLight & opposite-horizon bounce DirectionalLight
    this.hemiLight.color.copy(this.smoothHemiSky);
    this.hemiLight.groundColor.copy(this.smoothHemiGround);
    this.hemiLight.intensity = lerp(this.hemiLight.intensity, palette.hemiIntensity, fastRate);

    this.bounceLight.color.copy(palette.bounceColor);
    this.bounceLight.intensity = lerp(this.bounceLight.intensity, palette.bounceIntensity, fastRate);

    const bDirX = -palette.effectiveLightDir.x;
    const bDirZ = -palette.effectiveLightDir.z;
    const bLen = Math.hypot(bDirX, bDirZ) || 1;
    this.bounceLight.position.set(
      playerPos.x + (bDirX / bLen) * 70,
      playerPos.y + 26,
      playerPos.z + (bDirZ / bLen) * 70
    );
    this.bounceLight.target.position.set(playerPos.x, playerPos.y, playerPos.z);
    this.bounceLight.target.updateMatrixWorld();

    // 6. Update smooth exponential fog, scene.background, HDRI PMREM IBL & registered fog targets!
    this.applyAtmosphereToInternalFog(atmo, palette, colorRate);
    this.syncSceneEnvironment(atmo, palette);
    this.syncHeightFogUniforms(atmo, palette);
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    this.disposeEnvironment();
    this.registeredFogTargets.length = 0;
    this.sceneRef = null;
  }

  // =========================================================================
  // PRIVATE HDRI IBL, FOG, LIGHTING & SKY SHADER IMPLEMENTATION
  // =========================================================================

  private disposeEnvironment(): void {
    this.dayEnvTarget?.dispose();
    this.nightEnvTarget?.dispose();
    this.overcastEnvTarget?.dispose();
    this.dayEnvTarget = null;
    this.nightEnvTarget = null;
    this.overcastEnvTarget = null;
    this.dayEnvMap = null;
    this.nightEnvMap = null;
    this.overcastEnvMap = null;
    for (let i = 0; i < this.ownedEnvTextures.length; i++) {
      this.ownedEnvTextures[i].dispose();
    }
    this.ownedEnvTextures.length = 0;
    this.pmremGenerator?.dispose();
    this.pmremGenerator = null;
  }

  /**
   * Updates `scene.environment`, `scene.environmentIntensity`, and `scene.environmentRotation`
   * across Clear Day, Golden Hour, Rain/Overcast, and Starry Night!
   */
  private syncSceneEnvironment(atmo: AtmosphereState, palette: SkyLightingPalette): void {
    const scene = this.sceneRef;
    if (!scene) return;

    const isNight = atmo.isNight || palette.nightFactor > 0.52;
    const isStormy =
      atmo.weather === 'storm' || atmo.weather === 'rain' || atmo.weather === 'overcast';

    if (this.dayEnvMap) {
      if (isNight && this.nightEnvMap) {
        scene.environment = this.nightEnvMap;
      } else if (isStormy && !isNight && this.overcastEnvMap) {
        scene.environment = this.overcastEnvMap;
      } else {
        scene.environment = this.dayEnvMap;
      }
    }

    scene.environmentIntensity = clamp(this.smoothEnvIntensity, 0.04, 1.25);
    if (scene.environmentRotation) {
      scene.environmentRotation.y = atmo.sunAzimuth * 0.35;
    }
  }

  /**
   * Generates compact equirectangular DataTextures for fallback daytime alpine sky,
   * deep midnight indigo starry night IBL, and moody alpine overcast sky IBL.
   */
  private createProceduralSkyEnvTexture(mode: 'day' | 'night' | 'overcast'): THREE.DataTexture {
    const w = 128;
    const h = 64;
    const data = new Uint16Array(w * h * 4);
    const toHalf = THREE.DataUtils.toHalfFloat;

    for (let y = 0; y < h; y++) {
      const v = y / (h - 1); // 0 = nadir, 1 = zenith
      const elev = (v - 0.5) * Math.PI; // -PI/2..+PI/2
      const dy = Math.sin(elev);
      const cosEl = Math.cos(elev);

      for (let x = 0; x < w; x++) {
        const u = x / w;
        const az = u * Math.PI * 2;
        const dx = Math.cos(az) * cosEl;
        const dz = Math.sin(az) * cosEl;

        let r = 0;
        let g = 0;
        let b = 0;

        if (mode === 'night') {
          // Deep velvet midnight indigo dome + soft silver-blue moon highlight + dark alpine ground
          const up = clamp(dy, 0, 1);
          const horiz = Math.pow(1.0 - up, 2.5);
          if (dy >= 0) {
            r = lerp(0.008, 0.022, horiz);
            g = lerp(0.016, 0.038, horiz);
            b = lerp(0.045, 0.092, horiz);
            // Silver moon highlight lobe aligned with visible night moon (+0.80, +0.27, -0.53)
            const moonD = Math.max(0, dx * 0.80 + dy * 0.27 + dz * -0.53);
            const moonGlint = Math.pow(moonD, 28.0) * 1.25;
            r += moonGlint * 0.68;
            g += moonGlint * 0.82;
            b += moonGlint * 1.05;
          } else {
            r = 0.004;
            g = 0.007;
            b = 0.015;
          }
        } else if (mode === 'overcast') {
          const up = clamp(dy, 0, 1);
          const horiz = Math.pow(1.0 - up, 2.0);
          if (dy >= 0) {
            r = lerp(0.14, 0.28, horiz);
            g = lerp(0.19, 0.35, horiz);
            b = lerp(0.26, 0.44, horiz);
          } else {
            r = 0.06;
            g = 0.08;
            b = 0.10;
          }
        } else {
          // Crisp Alpine Clear Day fallback (used only if HDRI missing)
          const up = clamp(dy, 0, 1);
          const horiz = Math.pow(1.0 - up, 2.8);
          if (dy >= 0) {
            r = lerp(0.06, 0.48, horiz);
            g = lerp(0.24, 0.72, horiz);
            b = lerp(0.66, 0.95, horiz);
            const sunD = Math.max(0, dx * 0.82 + dy * 0.35 + dz * 0.38);
            const sunGlow = Math.pow(sunD, 18.0) * 2.6 + Math.pow(sunD, 4.0) * 0.38;
            r += sunGlow * 1.05;
            g += sunGlow * 0.92;
            b += sunGlow * 0.74;
          } else {
            r = 0.14;
            g = 0.17;
            b = 0.12;
          }
        }

        const idx = (y * w + x) * 4;
        data[idx] = toHalf(r);
        data[idx + 1] = toHalf(g);
        data[idx + 2] = toHalf(b);
        data[idx + 3] = toHalf(1.0);
      }
    }

    const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.LinearSRGBColorSpace;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  private applyAtmosphereToInternalFog(
    atmo: AtmosphereState,
    palette: SkyLightingPalette,
    smoothRate: number
  ): void {
    if (atmo.isUnderwater) {
      this._tmpColorA.setRGB(0.024, 0.145, 0.185);
      this.fog.color.lerp(this._tmpColorA, clamp(smoothRate * 2.5, 0, 1));
      this.fog.density = lerp(this.fog.density, 0.068, clamp(smoothRate * 2.5, 0, 1));
      this.smoothSceneBg.copy(this.fog.color);
      return;
    }

    const isWetStorm =
      atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.32;
    const weatherMult =
      atmo.weather === 'misty'
        ? 1.25
        : atmo.weather === 'storm'
          ? 1.48
          : atmo.weather === 'rain'
            ? 1.24
            : atmo.weather === 'overcast'
              ? 1.12
              : 1.0;
    const isNight = palette.nightFactor > 0.5;
    const targetDensity = isNight
      ? clamp(atmo.fogDensity * 0.34 * weatherMult, 0.0020, 0.013)
      : isWetStorm
        ? clamp(atmo.fogDensity * 0.42 * weatherMult, 0.0040, 0.016)
        : clamp(atmo.fogDensity * 0.34 * weatherMult, 0.0020, 0.012);

    this._tmpColorA.copy(palette.fogColor);
    this.fog.color.lerp(this._tmpColorA, smoothRate);
    this.smoothFogDensity = lerp(this.smoothFogDensity, targetDensity, smoothRate);
    this.fog.density = this.smoothFogDensity;
    this.smoothSceneBg.lerp(this._tmpColorA, smoothRate);
  }

  private syncHeightFogUniforms(atmo: AtmosphereState, palette: SkyLightingPalette): void {
    const isWetStorm =
      atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.32;
    const mistStrength =
      atmo.weather === 'misty'
        ? 0.0115
        : atmo.weather === 'storm'
          ? 0.0125
          : atmo.weather === 'rain'
            ? 0.0098
            : atmo.weather === 'overcast'
              ? 0.0068
              : palette.nightFactor > 0.6
                ? 0.0028
                : atmo.sunElevation < 0.24
                  ? 0.0056
                  : 0.0026;

    this._tmpColorB.setRGB(0.028, 0.17, 0.21);
    const allTargets: FogUniformTarget[] = [this.heightFogUniforms, ...this.registeredFogTargets];

    for (let i = 0; i < allTargets.length; i++) {
      const u = allTargets[i] as Record<string, THREE.IUniform | undefined>;
      if (!u) continue;
      if (u.uSunDir?.value?.isVector3) u.uSunDir.value.copy(palette.effectiveLightDir);
      if (u.uSunColor?.value?.isColor) u.uSunColor.value.copy(palette.effectiveLightColor);
      if (u.uFogColor?.value?.isColor) u.uFogColor.value.copy(this.fog.color);
      if (u.uSunFogColor?.value?.isColor) u.uSunFogColor.value.copy(this.smoothSunFog);
      if (u.uAerialColor?.value?.isColor) u.uAerialColor.value.copy(this.smoothAerial);
      if (u.uSkyHorizonColor?.value?.isColor) u.uSkyHorizonColor.value.copy(this.smoothHorizon);
      if (typeof u.uFogDensity?.value === 'number') u.uFogDensity.value = this.fog.density;
      if (typeof u.uValleyMistDensity?.value === 'number') u.uValleyMistDensity.value = mistStrength;
      if (typeof u.uLakeLevel?.value === 'number') u.uLakeLevel.value = WORLD_CONFIG.LAKE_LEVEL;
      if (typeof u.uUnderwater?.value === 'number') u.uUnderwater.value = atmo.isUnderwater ? 1.0 : 0.0;
      if (u.uLakeColor?.value?.isColor) u.uLakeColor.value.copy(this._tmpColorB);
      if (typeof u.uIsNight?.value === 'number') u.uIsNight.value = atmo.isNight ? 1.0 : 0.0;
      if (typeof u.uNightFactor?.value === 'number') u.uNightFactor.value = this.smoothNightFactor;
      if (typeof u.uSunIntensity?.value === 'number') u.uSunIntensity.value = this.sunLight.intensity;
      if (typeof u.uAlpenglowFactor?.value === 'number') {
        // Dramatic warm Alpenglow on snow peaks during clear low golden sun (16:25-18:25)
        const clearEnough = clamp(1.0 - atmo.cloudCover * 0.9 - atmo.rainIntensity * 1.2, 0, 1);
        const lowSunBell = smoothstep(-0.02, 0.08, atmo.sunElevation) * (1.0 - smoothstep(0.18, 0.34, atmo.sunElevation));
        const afternoonGate = smoothstep(15.8, 16.8, atmo.timeOfDay) * (1.0 - smoothstep(18.2, 19.0, atmo.timeOfDay));
        u.uAlpenglowFactor.value = !atmo.isNight && !isWetStorm ? lowSunBell * afternoonGate * clearEnough : 0.0;
      }
    }
  }

  /**
   * Computes physically-inspired sky Rayleigh/Mie palette & calibrated 3-point GI lighting
   * across Dawn, Morning, Noon, Golden Hour, Storm Dusk, Starry Night, and Clear/Misty/Overcast/Rain/Storm.
   */
  private computeAtmosphericPalette(atmo: AtmosphereState): SkyLightingPalette {
    const t = ((atmo.timeOfDay % 24) + 24) % 24;
    const solar = computeCalibratedSolarState(t);
    const sunElev = solar.elevation;
    const sunY = Math.sin(sunElev);
    const sunDir = new THREE.Vector3(solar.dirX, solar.dirY, solar.dirZ).normalize();

    // Luminous silver-blue Alpine moon anchored in the North-Northeast sky right above the snow peaks!
    const m = computeCalibratedMoonDirection(t);
    const moonDir = new THREE.Vector3(m.x, m.y, m.z).normalize();

    const isMorningRise = t < 11.2;
    const isDawn = t >= 5.0 && t < 7.4;
    const isDusk = t >= 18.1 && t < 20.2;
    const isGoldenHour = t >= 16.05 && t <= 18.45;
    const isWetStorm =
      atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.30;
    const isNight = atmo.isNight || sunY < -0.06;
    const nightFactor = isNight
      ? clamp(0.78 + (1.0 - smoothstep(-0.20, 0.03, sunY)) * 0.22, 0, 1)
      : clamp(1.0 - smoothstep(-0.07, 0.08, sunY), 0, 0.65);

    const clearFactor = clamp(1.0 - atmo.cloudCover * 0.72 - atmo.rainIntensity * 0.34, 0.12, 1.0);
    const mistFactor =
      atmo.weather === 'misty'
        ? 0.78
        : atmo.weather === 'storm'
          ? 0.86
          : atmo.weather === 'rain'
            ? 0.78
            : atmo.weather === 'overcast'
              ? 0.66
              : isDawn || isDusk
                ? 0.32
                : 0.08;

    const zenithColor = new THREE.Color();
    const horizonColor = new THREE.Color();
    const twilightColor = new THREE.Color();
    const sunFogColor = new THREE.Color();
    const aerialColor = new THREE.Color();
    const fogColor = new THREE.Color();
    const hemiSkyColor = new THREE.Color();
    const hemiGroundColor = new THREE.Color();
    const bounceColor = new THREE.Color();

    let effectiveLightDir: THREE.Vector3;
    let effectiveLightColor: THREE.Color;
    let effectiveLightIntensity: number;
    let hemiIntensity: number;
    let bounceIntensity: number;
    let envIntensity: number;

    if (isNight) {
      // DEEP STARRY NIGHT: Velvet midnight indigo, silver-blue moonlight aligned with visible NNE moon,
      // crisp restrained moonlight 0.16, hemi 0.115, bounce 0.042, envIntensity 0.06!
      zenithColor.setRGB(0.004, 0.009, 0.028);
      horizonColor.setRGB(0.012, 0.025, 0.068);
      twilightColor.setRGB(0.06, 0.10, 0.20);
      sunFogColor.setRGB(0.05, 0.09, 0.18);
      aerialColor.setRGB(0.015, 0.028, 0.068);
      fogColor.setRGB(0.013, 0.024, 0.060);
      hemiSkyColor.setRGB(0.075, 0.125, 0.245);
      hemiGroundColor.setRGB(0.018, 0.028, 0.055);
      bounceColor.setRGB(0.085, 0.145, 0.275);

      effectiveLightDir = moonDir.clone();
      effectiveLightColor = new THREE.Color(0.54, 0.70, 1.0);
      effectiveLightIntensity = clamp(0.165 * (1.0 - atmo.cloudCover * 0.55 - atmo.rainIntensity * 0.25), 0.05, 0.18);
      hemiIntensity = clamp(0.115 * (0.88 + 0.12 * clearFactor), 0.07, 0.135);
      bounceIntensity = clamp(0.042 * (0.88 + 0.12 * clearFactor), 0.025, 0.052);
      envIntensity = 0.06;
    } else if (isDusk) {
      // DUSK: Storm/Rain Dusk MUST be brooding steel-slate & charcoal-indigo (ZERO pink/coral/lavender!)
      if (isWetStorm || atmo.weather === 'overcast') {
        const stormAmt = clamp(atmo.rainIntensity * 0.65 + (atmo.weather === 'storm' ? 0.35 : 0.15), 0.35, 1.0);
        zenithColor.setRGB(0.022, 0.032, 0.050).lerp(this._tmpColorA.setRGB(0.042, 0.058, 0.080), 1.0 - stormAmt);
        horizonColor.setRGB(0.062, 0.086, 0.118).lerp(this._tmpColorA.setRGB(0.105, 0.136, 0.175), 1.0 - stormAmt);
        twilightColor.setRGB(0.09, 0.12, 0.16);
        sunFogColor.setRGB(0.12, 0.16, 0.21);
        aerialColor.setRGB(0.062, 0.088, 0.124);
        fogColor.setRGB(0.068, 0.094, 0.128);
        hemiSkyColor.setRGB(0.14, 0.195, 0.275);
        hemiGroundColor.setRGB(0.032, 0.042, 0.052);
        bounceColor.setRGB(0.12, 0.175, 0.255);

        const moonBlend = smoothstep(0.04, -0.055, sunY);
        effectiveLightDir = sunDir.clone().lerp(moonDir, moonBlend).normalize();
        effectiveLightColor = new THREE.Color(
          lerp(0.48, 0.50, moonBlend),
          lerp(0.58, 0.65, moonBlend),
          lerp(0.72, 0.88, moonBlend)
        );
        effectiveLightIntensity = clamp(lerp(0.48, 0.11, moonBlend) * (1.0 - stormAmt * 0.38), 0.10, 0.55);
        hemiIntensity = clamp(lerp(0.28, 0.11, moonBlend), 0.10, 0.32);
        bounceIntensity = clamp(lerp(0.12, 0.04, moonBlend), 0.04, 0.15);
        envIntensity = lerp(0.28, 0.06, moonBlend);
      } else {
        // Clear Alpine Dusk: subtle warm amber-crimson horizon transitioning to deep cobalt-indigo
        const p = smoothstep(-0.10, 0.10, sunY);
        zenithColor.setRGB(0.012, 0.028, 0.088).lerp(this._tmpColorA.setRGB(0.05, 0.13, 0.34), p);
        horizonColor.setRGB(0.14, 0.14, 0.24).lerp(this._tmpColorA.setRGB(0.88, 0.44, 0.22), p);
        twilightColor.setRGB(0.95, 0.38, 0.20);
        sunFogColor.setRGB(0.88, 0.48, 0.30);
        aerialColor.setRGB(0.08, 0.14, 0.28).lerp(this._tmpColorA.setRGB(0.36, 0.32, 0.42), p);
        fogColor.setRGB(0.06, 0.10, 0.21).lerp(this._tmpColorA.setRGB(0.32, 0.26, 0.32), p);
        hemiSkyColor.setRGB(0.14, 0.20, 0.38).lerp(this._tmpColorA.setRGB(0.36, 0.42, 0.64), p);
        hemiGroundColor.setRGB(0.05, 0.06, 0.10).lerp(this._tmpColorA.setRGB(0.13, 0.10, 0.10), p);
        bounceColor.setRGB(0.42, 0.28, 0.36).lerp(this._tmpColorA.setRGB(0.68, 0.38, 0.30), p);

        const moonBlend = smoothstep(0.04, -0.06, sunY);
        effectiveLightDir = sunDir.clone().lerp(moonDir, moonBlend).normalize();
        effectiveLightColor = new THREE.Color(
          lerp(atmo.sunColor[0], 0.54, moonBlend),
          lerp(atmo.sunColor[1], 0.70, moonBlend),
          lerp(atmo.sunColor[2], 1.0, moonBlend)
        );
        effectiveLightIntensity = clamp(lerp(atmo.sunIntensity * 2.2, 0.16, moonBlend) * (0.38 + 0.62 * clearFactor), 0.14, 2.4);
        hemiIntensity = clamp(lerp(0.42, 0.11, moonBlend), 0.10, 0.46);
        bounceIntensity = clamp(lerp(0.20, 0.04, moonBlend), 0.04, 0.22);
        envIntensity = lerp(0.52, 0.06, moonBlend);
      }
    } else if (isDawn) {
      // CRISP ALPINE DAWN: Golden-rose side-sweeping sunrise melting into clear alpine azure zenith!
      const p = smoothstep(-0.02, 0.28, sunY);
      zenithColor.setRGB(0.04, 0.16, 0.44).lerp(this._tmpColorA.setRGB(0.04, 0.20, 0.56), p);
      horizonColor.setRGB(1.02, 0.56, 0.30).lerp(this._tmpColorA.setRGB(0.60, 0.78, 0.94), p);
      twilightColor.setRGB(1.02, 0.48, 0.26);
      sunFogColor.setRGB(1.0, 0.74, 0.46);
      aerialColor.setRGB(0.40, 0.54, 0.74).lerp(this._tmpColorA.setRGB(0.36, 0.54, 0.76), p);
      fogColor.setRGB(0.40, 0.48, 0.62).lerp(this._tmpColorA.setRGB(0.42, 0.60, 0.78), p);
      hemiSkyColor.setRGB(0.36, 0.52, 0.78).lerp(this._tmpColorA.setRGB(0.40, 0.60, 0.90), p);
      hemiGroundColor.setRGB(0.14, 0.15, 0.11);
      bounceColor.setRGB(0.76, 0.56, 0.38).lerp(this._tmpColorA.setRGB(0.46, 0.66, 0.92), p);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      // Disciplined golden ENE morning cross-light (warm sculpted peaks & crisp shadows, NEVER nuclear whiteout!)
      effectiveLightIntensity = clamp(atmo.sunIntensity * 2.35 * (0.45 + 0.55 * clearFactor), 0.55, 2.85);
      hemiIntensity = clamp(0.34 + p * 0.08, 0.30, 0.43);
      bounceIntensity = clamp(0.16 + 0.04 * p, 0.13, 0.20);
      envIntensity = clamp(0.46 + p * 0.12, 0.38, 0.60);
    } else if (isGoldenHour) {
      // GOLDEN HOUR (16:05-18:45): Breathtaking molten amber-gold sun & Alpenglow, deep cobalt zenith, rich shadows!
      const p = smoothstep(0.03, 0.25, sunY);
      zenithColor.setRGB(0.04, 0.14, 0.42).lerp(this._tmpColorA.setRGB(0.04, 0.18, 0.50), p);
      horizonColor.setRGB(1.16, 0.54, 0.18).lerp(this._tmpColorA.setRGB(1.04, 0.68, 0.34), p);
      twilightColor.setRGB(1.12, 0.50, 0.18);
      sunFogColor.setRGB(1.05, 0.68, 0.32);
      aerialColor.setRGB(0.38, 0.38, 0.56).lerp(this._tmpColorA.setRGB(0.38, 0.48, 0.70), p);
      fogColor.setRGB(0.42, 0.36, 0.42).lerp(this._tmpColorA.setRGB(0.46, 0.50, 0.64), p);
      hemiSkyColor.setRGB(0.34, 0.46, 0.74);
      hemiGroundColor.setRGB(0.18, 0.13, 0.09);
      bounceColor.setRGB(0.98, 0.58, 0.28);

      if (isWetStorm) {
        zenithColor.setRGB(0.06, 0.085, 0.12);
        horizonColor.setRGB(0.14, 0.18, 0.23);
        twilightColor.setRGB(0.14, 0.18, 0.23);
        sunFogColor.setRGB(0.18, 0.22, 0.28);
        aerialColor.setRGB(0.13, 0.17, 0.22);
        fogColor.setRGB(0.13, 0.17, 0.22);
        hemiSkyColor.setRGB(0.24, 0.31, 0.42);
        hemiGroundColor.setRGB(0.07, 0.08, 0.09);
        bounceColor.setRGB(0.22, 0.28, 0.36);
        effectiveLightDir = sunDir.clone();
        effectiveLightColor = new THREE.Color(0.54, 0.64, 0.78);
        effectiveLightIntensity = 0.65;
        hemiIntensity = 0.32;
        bounceIntensity = 0.12;
        envIntensity = 0.32;
      } else {
        effectiveLightDir = sunDir.clone();
        effectiveLightColor = new THREE.Color(
          clamp(atmo.sunColor[0], 0, 1),
          clamp(atmo.sunColor[1], 0, 1),
          clamp(atmo.sunColor[2], 0, 1)
        );
        // Blazing low golden hour key light + deep sculpted cool shadows!
        effectiveLightIntensity = clamp(atmo.sunIntensity * 3.25 * (0.45 + 0.55 * clearFactor), 0.65, 3.65);
        hemiIntensity = clamp(0.42 + 0.07 * clearFactor, 0.36, 0.49);
        bounceIntensity = clamp(0.16 + 0.05 * clearFactor, 0.12, 0.21);
        envIntensity = clamp(0.60 * (0.52 + 0.48 * clearFactor), 0.36, 0.66);
      }
    } else {
      // MORNING & ALPINE NOON: Crisp vivid cobalt-cerulean sky, warm cross-light, REAL 3D sculptural contrast!
      const highSun = smoothstep(0.22, 0.88, sunY);
      zenithColor.setRGB(0.04, 0.21, 0.58).lerp(this._tmpColorA.setRGB(0.03, 0.17, 0.52), highSun);
      horizonColor.setRGB(0.54, 0.76, 0.96).lerp(this._tmpColorA.setRGB(0.56, 0.78, 0.96), highSun);
      twilightColor.setRGB(0.98, 0.74, 0.48);
      sunFogColor.setRGB(1.0, 0.90, 0.72);
      aerialColor.setRGB(0.30, 0.50, 0.76).lerp(this._tmpColorA.setRGB(0.28, 0.46, 0.74), highSun);
      fogColor.setRGB(0.38, 0.58, 0.78).lerp(this._tmpColorA.setRGB(0.35, 0.55, 0.78), highSun);
      hemiSkyColor.setRGB(0.36, 0.56, 0.86);
      hemiGroundColor.setRGB(0.14, 0.18, 0.11);
      bounceColor.setRGB(0.40, 0.62, 0.90);

      // Rain / Storm / Overcast cools & darkens sky dramatically into brooding steel-slate!
      const overcastAmt = smoothstep(0.40, 0.88, atmo.cloudCover + atmo.rainIntensity * 0.38);
      const stormDark = clamp(atmo.rainIntensity * 0.85 + (atmo.weather === 'storm' ? 0.35 : 0), 0, 1);
      zenithColor.lerp(this._tmpColorA.setRGB(0.10, 0.14, 0.21), overcastAmt * 0.88);
      horizonColor.lerp(this._tmpColorA.setRGB(0.26, 0.33, 0.42), overcastAmt * 0.84);
      aerialColor.lerp(this._tmpColorA.setRGB(0.22, 0.30, 0.40), overcastAmt * 0.86);
      fogColor.lerp(this._tmpColorA.setRGB(0.24, 0.31, 0.39), overcastAmt * 0.86);
      hemiSkyColor.lerp(this._tmpColorA.setRGB(0.28, 0.36, 0.48), overcastAmt * 0.78);
      hemiGroundColor.lerp(this._tmpColorA.setRGB(0.10, 0.12, 0.11), overcastAmt * 0.65);
      bounceColor.lerp(this._tmpColorA.setRGB(0.34, 0.44, 0.56), overcastAmt * 0.72);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      const baseSunMult = isMorningRise ? 2.50 : 3.05;
      effectiveLightIntensity = clamp(
        atmo.sunIntensity * baseSunMult * (0.28 + 0.72 * clearFactor) * (1.0 - stormDark * 0.45),
        0.38,
        isMorningRise ? 2.90 : 3.45
      );
      // Calibrated AAA contrast: lower hemi (0.38-0.44), bounce (0.15-0.20), envIntensity (0.54-0.64) for crisp grounded shadows!
      hemiIntensity = clamp((0.39 + 0.05 * clearFactor) * (1.0 - stormDark * 0.24), 0.26, 0.45);
      bounceIntensity = clamp((0.16 + 0.04 * clearFactor) * (1.0 - stormDark * 0.28), 0.08, 0.20);
      envIntensity = clamp(0.58 * (1.0 - overcastAmt * 0.58 - stormDark * 0.24), 0.22, 0.64);
    }

    // Misty alpine valley haze cools horizon gracefully without muddy beige tint or milky whiteout
    if (atmo.weather === 'misty' && !isNight) {
      horizonColor.lerp(this._tmpColorA.setRGB(0.62, 0.74, 0.84), 0.48);
      zenithColor.lerp(this._tmpColorA.setRGB(0.24, 0.42, 0.60), 0.44);
      aerialColor.lerp(this._tmpColorA.setRGB(0.46, 0.60, 0.74), 0.52);
      fogColor.lerp(this._tmpColorA.setRGB(0.48, 0.62, 0.74), 0.52);
      envIntensity *= 0.84;
    }

    return {
      zenithColor,
      horizonColor,
      twilightColor,
      sunFogColor,
      aerialColor,
      fogColor,
      hemiSkyColor,
      hemiGroundColor,
      bounceColor,
      moonDir,
      effectiveLightDir,
      effectiveLightColor,
      effectiveLightIntensity,
      hemiIntensity,
      bounceIntensity,
      envIntensity,
      mistFactor,
      nightFactor,
    };
  }

  /**
   * Tightly fitted, texel-snapped 1024x1024 PCFSoftShadowMap DirectionalLight around playerPos (±34m frustum,
   * near = 55 / far = 165 for 2x depth precision, and elevation-adaptive bias & normalBias) for crisp
   * grounded tree & rock shadows with ZERO diagonal shadow acne on AlpineValleyTerrain!
   */
  private updateDirectionalShadowLight(
    atmo: AtmosphereState,
    playerPos: Vec3,
    palette: SkyLightingPalette,
    smoothRate: number,
    quality: QualityPreset
  ): void {
    const dir = palette.effectiveLightDir;
    // Clamp minimum shadow-casting sun elevation so grazing angles never produce striped shadow acne
    const safeY = Math.max(dir.y, 0.24);
    this._lightDir.set(dir.x, safeY, dir.z).normalize();

    // Crisp 1024x1024 shadow map saves GPU bandwidth while keeping sharp grounded tree & rock shadows!
    const desiredMapSize = 1024;
    if (this.sunLight.shadow.mapSize.x !== desiredMapSize) {
      this.sunLight.shadow.mapSize.set(desiredMapSize, desiredMapSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }

    const frustumRadius = quality === 'ultra' ? 38 : 34;
    const sc = this.sunLight.shadow.camera;
    if (Math.abs(sc.right - frustumRadius) > 0.5 || sc.near !== 55 || sc.far !== 165) {
      sc.left = -frustumRadius;
      sc.right = frustumRadius;
      sc.top = frustumRadius;
      sc.bottom = -frustumRadius;
      sc.near = 55;
      sc.far = 165;
      sc.updateProjectionMatrix();
    }

    // Skip directional shadow pass at night, heavy rain/storm, or overcast dusk (eliminates grazing shadow acne!)
    const isHeavyRainOrStorm =
      atmo.weather === 'storm' || atmo.rainIntensity > 0.22 || (atmo.cloudCover > 0.68 && atmo.timeOfDay > 17.8);
    this.sunLight.castShadow =
      !atmo.isNight &&
      !isHeavyRainOrStorm &&
      palette.nightFactor < 0.55 &&
      palette.effectiveLightIntensity >= 0.44;

    // Elevation-adaptive bias & normalBias derived from texelWorld / sin(elev) -> ZERO diagonal shadow acne!
    const texelWorld = (frustumRadius * 2) / desiredMapSize;
    const invSin = 1.0 / Math.max(safeY, 0.24);
    this.sunLight.shadow.normalBias = clamp(0.032 + (texelWorld * invSin) * 0.58, 0.055, 0.13);
    this.sunLight.shadow.bias = clamp(-0.0014 * invSin, -0.0068, -0.0020);

    const texelSize = texelWorld;
    this._lightRight.set(this._lightDir.z, 0, -this._lightDir.x).normalize();
    this._lightUp.crossVectors(this._lightDir, this._lightRight).normalize();

    this._snappedFocus.set(playerPos.x, Math.max(2.0, playerPos.y - 1.2), playerPos.z);
    const dotR = this._snappedFocus.dot(this._lightRight);
    const dotU = this._snappedFocus.dot(this._lightUp);
    const snapR = Math.round(dotR / texelSize) * texelSize - dotR;
    const snapU = Math.round(dotU / texelSize) * texelSize - dotU;
    this._snappedFocus.addScaledVector(this._lightRight, snapR).addScaledVector(this._lightUp, snapU);

    this.sunLight.target.position.copy(this._snappedFocus);
    this.sunLight.position.copy(this._snappedFocus).addScaledVector(this._lightDir, 105);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.updateMatrixWorld();

    this.sunLight.color.lerp(palette.effectiveLightColor, smoothRate);
    this.sunLight.intensity = lerp(this.sunLight.intensity, palette.effectiveLightIntensity, clamp(smoothRate * 1.4, 0, 1));
    this.sunLight.shadow.radius = lerp(1.65, 1.25, clamp(1.0 - atmo.cloudCover * 0.72, 0, 1));
  }

  private createDefaultPalette(): SkyLightingPalette {
    const m = computeCalibratedMoonDirection(22.0);
    return {
      zenithColor: new THREE.Color(0.04, 0.21, 0.58),
      horizonColor: new THREE.Color(0.54, 0.76, 0.96),
      twilightColor: new THREE.Color(0.96, 0.56, 0.30),
      sunFogColor: new THREE.Color(1.0, 0.90, 0.72),
      aerialColor: new THREE.Color(0.30, 0.50, 0.76),
      fogColor: new THREE.Color(0.38, 0.58, 0.78),
      hemiSkyColor: new THREE.Color(0.36, 0.56, 0.86),
      hemiGroundColor: new THREE.Color(0.14, 0.18, 0.11),
      bounceColor: new THREE.Color(0.40, 0.62, 0.90),
      moonDir: new THREE.Vector3(m.x, m.y, m.z).normalize(),
      effectiveLightDir: new THREE.Vector3(0.82, 0.35, 0.36).normalize(),
      effectiveLightColor: new THREE.Color(1.0, 0.94, 0.84),
      effectiveLightIntensity: 3.0,
      hemiIntensity: 0.46,
      bounceIntensity: 0.20,
      envIntensity: 0.62,
      mistFactor: 0.10,
      nightFactor: 0.0,
    };
  }

  /**
   * Builds the custom GLSL Rayleigh + Mie atmospheric scattering sky dome with:
   * - Crisp Alpine Cobalt-Blue Day & Golden Hour (NO muddy gray sky!)
   * - Deep Velvet Midnight Indigo Starry Night (`#040814` -> `#0a162c`) with bright glowing
   *   silver moon disc, dense twinkling 3-tier starfield & luminous Milky Way band!
   * - Dramatic sculpted cumulus clouds with silver-lining forward scattering
   */
  private createSkyDome(): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
    const geo = new THREE.SphereGeometry(1000, 48, 32);

    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.88, 0.36, -0.22).normalize() },
        uMoonDir: { value: new THREE.Vector3(0.805, 0.270, -0.525).normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.94, 0.82) },
        uSunElevation: { value: 0.35 },
        uIsNight: { value: 0.0 },
        uNightFactor: { value: 0.0 },
        uZenithColor: { value: new THREE.Color(0.04, 0.21, 0.58) },
        uHorizonColor: { value: new THREE.Color(0.54, 0.76, 0.96) },
        uTwilightColor: { value: new THREE.Color(0.96, 0.56, 0.30) },
        uSunFogColor: { value: new THREE.Color(1.0, 0.90, 0.72) },
        uFogColor: { value: new THREE.Color(0.38, 0.58, 0.78) },
        uFogDensity: { value: 0.0024 },
        uCloudCover: { value: 0.22 },
        uRainIntensity: { value: 0.0 },
        uMistFactor: { value: 0.10 },
        uWindDir: { value: new THREE.Vector2(0.7, -0.7) },
        uWindSpeed: { value: 0.35 },
        uIsStorm: { value: 0.0 },
        uIsWetStorm: { value: 0.0 },
        uLightningFlash: { value: 0.0 },
        uLightningDir: { value: new THREE.Vector3(0.28, 0.36, -0.89).normalize() },
        uIsUnderwater: { value: 0.0 },
        uDayCount: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vSkyDir;

        void main() {
          vSkyDir = normalize(position);
          mat4 rotView = mat4(mat3(viewMatrix));
          vec4 clipPos = projectionMatrix * rotView * vec4(position, 1.0);
          gl_Position = clipPos.xyww;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uMoonDir;
        uniform vec3 uSunColor;
        uniform float uSunElevation;
        uniform float uIsNight;
        uniform float uNightFactor;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uTwilightColor;
        uniform vec3 uSunFogColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uCloudCover;
        uniform float uRainIntensity;
        uniform float uMistFactor;
        uniform vec2 uWindDir;
        uniform float uWindSpeed;
        uniform float uIsStorm;
        uniform float uIsWetStorm;
        uniform float uLightningFlash;
        uniform vec3 uLightningDir;
        uniform float uIsUnderwater;
        uniform float uDayCount;

        varying vec3 vSkyDir;

        const float PI = 3.14159265359;

        float skyHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.345);
          return fract(p.x * p.y);
        }

        float skyNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = skyHash(i);
          float b = skyHash(i + vec2(1.0, 0.0));
          float c = skyHash(i + vec2(0.0, 1.0));
          float d = skyHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float cloudFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
          for (int i = 0; i < 5; i++) {
            v += a * skyNoise(p);
            p = rot * p * 2.03 + vec2(7.3, 11.7);
            a *= 0.5;
          }
          return v;
        }

        float phaseRayleigh(float cosTheta) {
          return 0.75 * (1.0 + cosTheta * cosTheta);
        }

        float phaseMie(float cosTheta, float g) {
          float g2 = g * g;
          float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.001);
          return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
        }

        // Anti-aliased optical-PSF circular pinpoint star layer (ZERO blocky 2x2/4x4 square pixels!)
        vec3 evalStarLayer(vec2 sph, float grid, float thresh, float baseRadius, float intensity, float layerSeed) {
          vec2 p = sph * grid + vec2(layerSeed * 31.7, layerSeed * 19.3);
          vec2 id = floor(p);
          vec2 gv = fract(p) - 0.5;

          // Exact screen-space pixel footprint via fwidth() for razor-sharp circular anti-aliasing!
          vec2 fw = max(fwidth(p), vec2(0.0005));
          float pxFootprint = max(fw.x, fw.y);

          vec3 accum = vec3(0.0);
          // Check center cell + immediate 1-cell neighborhood only when star radius approaches cell edge
          float rnd = skyHash(id + layerSeed * 71.3);
          if (rnd > thresh) {
            vec2 offset = (vec2(skyHash(id + 11.1), skyHash(id + 29.7)) - 0.5) * 0.42;
            vec2 delta = gv - offset;
            float d2 = dot(delta, delta);
            float mag = smoothstep(thresh, 1.0, rnd);
            // Realistic magnitude distribution: most stars delicate, few luminous hero stars
            float starR = baseRadius * (0.65 + 0.55 * mag);
            float sigma = max(starR, pxFootprint * 0.62);
            float aaNorm = clamp((starR * starR) / max(sigma * sigma, 1e-8), 0.05, 1.0);

            // Smooth circular Gaussian optical PSF (exp(-d^2 / 2*sigma^2)) — ALWAYS round, NEVER square!
            float psfCore = exp(-d2 / (2.0 * sigma * sigma)) * aaNorm;
            float haloSigma2 = sigma * sigma * 11.0;
            float psfHalo = exp(-d2 / haloSigma2) * 0.16 * aaNorm;
            float twinkle = 0.78 + 0.22 * sin(uTime * (1.9 + rnd * 3.8) + rnd * 62.8);

            float temp = skyHash(id + 53.9);
            vec3 starTint = temp < 0.30
              ? vec3(0.72, 0.86, 1.0)
              : (temp > 0.76 ? vec3(1.0, 0.87, 0.68) : vec3(0.94, 0.96, 1.0));
            accum += starTint * (psfCore + psfHalo) * (0.28 + 0.72 * mag) * twinkle * intensity;
          }
          return accum;
        }

        // Crisp round optical-PSF alpine starfield + subtle Milky Way galactic dust lane!
        vec3 renderStarryNight(vec3 dir, float nightAmt) {
          if (nightAmt <= 0.02 || dir.y <= 0.005) return vec3(0.0);

          float az = atan(dir.z, dir.x);
          float el = asin(clamp(dir.y, -1.0, 1.0));
          // Aspect-corrected spherical coords prevent horizontal stretching near zenith!
          float cosEl = max(cos(el), 0.22);
          vec2 sph = vec2(az * cosEl * 0.15915494, el * 0.31830989);

          vec3 starAccum = vec3(0.0);
          starAccum += evalStarLayer(sph, 520.0, 0.875, 0.042, 1.35, 1.0); // delicate faint starlight dust
          starAccum += evalStarLayer(sph, 275.0, 0.918, 0.048, 2.65, 2.0); // crisp medium alpine stars
          starAccum += evalStarLayer(sph, 135.0, 0.956, 0.056, 4.80, 3.0); // luminous hero constellations

          // Subtle Milky Way galactic band & dark interstellar dust lane arching across northern alpine sky!
          vec3 mwNormal = normalize(vec3(0.32, 0.54, -0.78));
          float mwLat = dot(dir, mwNormal);
          float band = exp(-mwLat * mwLat * 10.5);
          float mwCloud = cloudFbm(dir.xz * 4.4 + dir.y * 3.6 + vec2(1.7, -2.3));
          float mwFine = cloudFbm(vec2(az * 5.2 * cosEl, el * 7.2) + vec2(4.2, 1.1));
          float darkDustLane = smoothstep(0.22, 0.66, abs(mwLat + (mwCloud - 0.5) * 0.14) * 4.5);
          float starCore = smoothstep(0.42, 0.86, mwFine);
          float mwStructure = band * (0.32 + 0.68 * mwFine) * (0.38 + 0.62 * darkDustLane) + band * starCore * 0.42;
          vec3 mwCol = mix(vec3(0.10, 0.18, 0.42), vec3(0.34, 0.30, 0.58), mwCloud) * mwStructure * 1.15;

          // Ultra-fine pinpoint star dust concentrated along the Milky Way plane (fwidth anti-aliased!)
          vec2 mwP = sph * 380.0 + vec2(13.7, 7.3);
          vec2 mwId = floor(mwP);
          vec2 mwDelta = fract(mwP) - 0.5;
          float mwFw = max(fwidth(mwP.x), fwidth(mwP.y));
          float mwRnd = skyHash(mwId + 41.2);
          if (mwRnd > 0.885) {
            vec2 mwOff = (vec2(skyHash(mwId + 3.1), skyHash(mwId + 7.7)) - 0.5) * 0.36;
            float mwSig = max(0.045, mwFw * 0.58);
            float mwDot = exp(-dot(mwDelta - mwOff, mwDelta - mwOff) / (2.0 * mwSig * mwSig)) * clamp((0.002) / (mwSig * mwSig), 0.05, 1.0);
            mwCol += vec3(0.74, 0.84, 1.0) * mwDot * band * 1.25;
          }

          float horizonFade = smoothstep(0.02, 0.20, dir.y);
          return (starAccum + mwCol) * nightAmt * horizonFade;
        }

        void main() {
          vec3 dir = normalize(vSkyDir);

          if (uIsUnderwater > 0.5) {
            gl_FragColor = vec4(0.022, 0.13, 0.17, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            return;
          }

          float dirY = max(dir.y, 0.0);
          float sunCos = dot(dir, normalize(uSunDir));
          float moonCos = dot(dir, normalize(uMoonDir));

          float sunHeight = sin(uSunElevation);
          float nightFactor = clamp(max(uIsNight, max(uNightFactor, 1.0 - smoothstep(-0.08, 0.04, sunHeight))), 0.0, 1.0);

          // CRITICAL STORM FIX: Suppress pink/coral twilight horizon whenever raining, storming, or heavily overcast!
          float stormTwilightSuppress = clamp(uRainIntensity * 1.55 + uIsStorm * 0.65 + uIsWetStorm * 0.85 + smoothstep(0.52, 0.88, uCloudCover) * 0.85, 0.0, 1.0);
          float twilightBand = exp(-abs(sunHeight - 0.01) * 8.2) * (1.0 - nightFactor * 0.88) * (1.0 - stormTwilightSuppress);
          float sunVis = clamp(1.0 - uCloudCover * 0.78 - uRainIntensity * 0.85, 0.03, 1.0);

          vec3 skyCol;

          // =====================================================================
          // 1. DEEP VELVET MIDNIGHT INDIGO STARRY NIGHT SKY + VISIBLE CRATERED MOON!
          // =====================================================================
          if (nightFactor > 0.01) {
            float nightElevCurve = pow(clamp(1.0 - dirY, 0.0, 1.0), 2.85);
            vec3 midnightZenith  = vec3(0.004, 0.009, 0.028);
            vec3 midnightHorizon = vec3(0.012, 0.025, 0.068);
            vec3 nightSky = mix(midnightZenith, midnightHorizon, nightElevCurve);

            // Ethereal silver-blue lunar halo & atmospheric scatter around visible NNE moon
            float moonMie = phaseMie(moonCos, 0.76);
            float moonGlowTight = pow(max(moonCos, 0.0), 28.0) * 0.42;
            float moonGlowWide  = pow(max(moonCos, 0.0), 6.0) * 0.14;
            nightSky += vec3(0.062, 0.102, 0.195) * (moonMie * 0.95 + moonGlowTight) * (1.0 - uCloudCover * 0.55) * smoothstep(-0.02, 0.10, dirY);
            nightSky += vec3(0.028, 0.052, 0.115) * moonGlowWide * (1.0 - uCloudCover * 0.50) * smoothstep(-0.01, 0.08, dirY);

            // Luminous cratered silver-blue full/gibbous moon disc cleanly visible above the snowy alpine ridge!
            float moonDisc = smoothstep(0.99930, 0.99972, moonCos);
            float moonHalo = pow(max(moonCos, 0.0), 108.0) * 0.90 + pow(max(moonCos, 0.0), 24.0) * 0.32;
            vec3 moonRight = normalize(cross(vec3(0.0, 1.0, 0.0), normalize(uMoonDir)));
            vec3 moonUp = cross(normalize(uMoonDir), moonRight);
            vec2 moonLocal = vec2(dot(dir - normalize(uMoonDir), moonRight), dot(dir - normalize(uMoonDir), moonUp));
            vec2 moonUv = moonLocal * 68.0;
            // Realistic multi-scale lunar maria (dark basalt plains) & bright cratered highlands + subtle gibbous limb shading!
            float maria1 = cloudFbm(moonUv * 1.45 + vec2(2.3, -1.4));
            float maria2 = skyNoise(moonUv * 3.8 + vec2(-3.1, 2.7));
            float craterTex = 0.72 + 0.28 * smoothstep(0.28, 0.74, maria1) + 0.10 * (maria2 - 0.5);
            float discR = clamp(length(moonLocal) / 0.032, 0.0, 1.0);
            float limbShade = sqrt(max(0.0, 1.0 - discR * discR));
            float gibbousTerm = clamp(0.62 + 0.44 * dot(moonLocal, normalize(vec2(-0.55, 0.83))) * 26.0 + 0.35 * limbShade, 0.42, 1.0);
            vec3 moonSurfaceCol = mix(vec3(0.74, 0.84, 0.99), vec3(0.97, 0.99, 1.0), craterTex) * (0.86 + 0.24 * limbShade);
            vec3 moonLightCol = moonSurfaceCol * (moonDisc * 5.8 * craterTex * gibbousTerm) + vec3(0.76, 0.87, 1.0) * moonHalo * 0.92;
            float moonCloudVis = clamp(1.0 - uCloudCover * 0.72 - uRainIntensity * 0.78, 0.05, 1.0);
            nightSky += moonLightCol * moonCloudVis * smoothstep(-0.02, 0.06, dir.y);

            // Crisp round anti-aliased twinkling stars & luminous Milky Way dust lane!
            float starVis = nightFactor * clamp(1.0 - uCloudCover * 0.88 - uRainIntensity * 0.90, 0.0, 1.0);
            nightSky += renderStarryNight(dir, starVis);

            if (dir.y < 0.0) {
              float downFade = 1.0 - smoothstep(-0.16, 0.0, dir.y);
              nightSky = mix(nightSky, vec3(0.005, 0.010, 0.024), downFade);
            }

            skyCol = nightSky;
          } else {
            skyCol = vec3(0.0);
          }

          // =====================================================================
          // 2. CINEMATIC ALPINE DAY / DAWN / GOLDEN HOUR / BROODING STORM SKY
          // =====================================================================
          float dayFactor = 1.0 - nightFactor;
          if (dayFactor > 0.01) {
            float elevCurve = pow(clamp(1.0 - dirY, 0.0, 1.0), mix(2.5, 3.6, uMistFactor));
            vec3 daySky = mix(uZenithColor, uHorizonColor, elevCurve);

            // Clean physical Rayleigh directional cobalt scattering
            float rPhase = phaseRayleigh(sunCos);
            vec3 rayleighScatter = vec3(0.24, 0.48, 0.95) * (rPhase - 0.75) * 0.24 * (1.0 - stormTwilightSuppress * 0.85);
            daySky += max(rayleighScatter, vec3(0.0)) * smoothstep(0.0, 0.18, dirY);

            // Luminous Mie forward scattering around sun (warm golden-amber in golden hour!)
            float mieBroad = phaseMie(sunCos, 0.76);
            float mieTight = phaseMie(sunCos, 0.93);
            vec3 mieGlow = uSunColor * (mieBroad * 0.42 + mieTight * 0.85) * sunVis * (1.0 - uIsWetStorm * 0.85);
            daySky += mieGlow;

            // Golden-hour blazing horizon glow concentrated in WNW sun direction (ONLY when NOT raining/storming!)
            float sunAzAlign = pow(clamp(sunCos * 0.5 + 0.5, 0.0, 1.0), 2.4);
            float twilightHoriz = exp(-dirY * 6.2) * twilightBand;
            daySky = mix(daySky, uTwilightColor, clamp(twilightHoriz * (0.45 + 0.55 * sunAzAlign) * 0.86, 0.0, 0.88));

            // Clean crisp horizon transition band (cold slate-gray in storm/rain — ZERO pink/lavender!)
            float horizonMist = exp(-dirY * mix(13.5, 4.6, clamp(uMistFactor + uRainIntensity * 0.45, 0.0, 1.0)));
            float sunHorizAlign = pow(max(sunCos, 0.0), 3.2) * (1.0 - uIsWetStorm);
            vec3 mistTint = mix(uFogColor, uSunFogColor, sunHorizAlign * 0.52);
            daySky = mix(daySky, mistTint, clamp(horizonMist * (0.24 + uMistFactor * 0.54 + uIsWetStorm * 0.24), 0.0, 0.92));

            if (dir.y < 0.0) {
              float downFade = 1.0 - smoothstep(-0.18, 0.0, dir.y);
              daySky = mix(daySky, uFogColor * 0.58, downFade);
            }

            // Crisp HDR Sun Disc & Warm Corona (glows dramatically low ahead-left in 03_lake_shore golden hour!)
            float sunDisc = smoothstep(0.99865, 0.99965, sunCos);
            float sunCorona = pow(max(sunCos, 0.0), 110.0) * 1.45 + pow(max(sunCos, 0.0), 16.0) * 0.34;
            float aboveHorizonSun = smoothstep(-0.04, 0.02, dir.y);
            vec3 sunDiscCol = mix(uSunColor, vec3(1.0, 0.98, 0.90), 0.35) * (sunDisc * 13.5 + sunCorona * 1.85);
            daySky += sunDiscCol * sunVis * aboveHorizonSun;

            skyCol = mix(skyCol, daySky, dayFactor);
          }

          // =====================================================================
          // 3. SCULPTED VOLUMETRIC CLOUDS WITH SILVER LINING / BROODING STORM CLOUDS
          // =====================================================================
          if (dir.y > 0.015) {
            vec2 windOffset = uWindDir * (uTime * (0.012 + uWindSpeed * 0.032));
            float invY = 1.0 / (dir.y + 0.18);

            // Layer A: High wispy alpine cirrus veil
            vec2 cirrusUv = dir.xz * invY * 0.68 + windOffset * 1.3 + vec2(3.1, -1.7);
            float cirrus = cloudFbm(cirrusUv * vec2(0.72, 1.85));
            float cirrusMask = smoothstep(0.52, 0.80, cirrus) * smoothstep(0.04, 0.24, dir.y) * (0.34 + 0.38 * uCloudCover);
            vec3 cirrusDay = mix(vec3(1.14, 1.16, 1.22), uSunColor * 1.32, pow(max(sunCos, 0.0), 2.6) * sunVis * (1.0 - uIsWetStorm));
            vec3 cirrusNight = vec3(0.026, 0.042, 0.082);
            vec3 cirrusCol = mix(cirrusDay, cirrusNight, nightFactor);
            skyCol = mix(skyCol, cirrusCol, cirrusMask * (1.0 - uRainIntensity * 0.72) * 0.54);

            // Layer B: Sculpted billowing alpine cumulus (or brooding charcoal-slate storm front!)
            vec2 cloudUv = dir.xz * invY * 0.95 + windOffset;
            float warp = cloudFbm(cloudUv * 0.55 + vec2(5.2, -3.4));
            vec2 warpedUv = cloudUv + (warp - 0.5) * 0.58;
            float rawDensity = cloudFbm(warpedUv * 1.15);
            float detailD = cloudFbm(warpedUv * 2.65 - windOffset * 0.6);
            float cloudShape = rawDensity * 0.74 + detailD * 0.26;

            // Slightly lower threshold on clear days so picturesque alpine cumulus clouds crown the peaks!
            float threshold = mix(0.66, 0.18, pow(clamp(uCloudCover, 0.0, 1.0), 0.82));
            float cloudMask = smoothstep(threshold, threshold + 0.22, cloudShape) * smoothstep(0.02, 0.16, dir.y);

            if (cloudMask > 0.004) {
              vec2 sunShift = normalize(uSunDir.xz + vec2(0.001, 0.001)) * 0.16;
              float densTowardSun = cloudFbm((warpedUv + sunShift) * 1.15) * 0.74 + detailD * 0.26;
              float selfShadow = smoothstep(-0.10, 0.22, cloudShape - densTowardSun + 0.05);
              float edgeThin = smoothstep(0.0, 0.36, cloudShape - threshold);

              float goldenTint = clamp((twilightBand * 1.25 + (1.0 - smoothstep(0.10, 0.36, sunHeight)) * dayFactor) * (1.0 - stormTwilightSuppress), 0.0, 1.0);
              vec3 cloudShadowDay = mix(vec3(0.24, 0.35, 0.54), vec3(0.42, 0.24, 0.20), goldenTint);
              vec3 cloudLitDay    = mix(vec3(1.30, 1.26, 1.18), vec3(1.55, 0.78, 0.38), goldenTint);

              // Brooding charcoal-indigo & deep steel-slate storm clouds (ZERO pink/lavender!)
              float stormDark = clamp(uRainIntensity * 0.82 + uIsStorm * 0.30 + uIsWetStorm * 0.35, 0.0, 1.0);
              vec3 stormCloudShadow = mix(vec3(0.038, 0.054, 0.078), vec3(0.075, 0.098, 0.132), 1.0 - stormDark);
              vec3 stormCloudLit    = mix(vec3(0.145, 0.190, 0.255), vec3(0.240, 0.295, 0.370), 1.0 - stormDark);
              cloudShadowDay = mix(cloudShadowDay, stormCloudShadow, stormDark * 0.94);
              cloudLitDay    = mix(cloudLitDay, stormCloudLit, stormDark * 0.92);

              // Night clouds: dark indigo silhouettes with delicate silver moonlit rim!
              vec3 cloudShadowNight = vec3(0.006, 0.011, 0.028);
              vec3 cloudLitNight    = vec3(0.042, 0.068, 0.128);
              vec3 cloudShadow = mix(cloudShadowDay, cloudShadowNight, nightFactor);
              vec3 cloudLit    = mix(cloudLitDay, cloudLitNight, nightFactor);

              float forwardScatter = pow(max(mix(sunCos, moonCos, nightFactor), 0.0), 4.5);
              float silverLining = forwardScatter * (1.0 - edgeThin * 0.45) * (1.0 - stormDark * 0.72);
              vec3 silverTint = mix(uSunColor * 2.6, vec3(0.58, 0.74, 1.08), nightFactor);

              vec3 cloudCol = mix(cloudLit, cloudShadow, clamp(selfShadow * 0.76 + edgeThin * 0.20, 0.0, 1.0));
              cloudCol += silverTint * silverLining * (0.45 + 0.55 * (1.0 - selfShadow));

              // Synchronized directional alpine lightning illuminating the exact storm azimuth!
              if (uLightningFlash > 0.005) {
                float boltAlign = pow(max(dot(dir, normalize(uLightningDir)), 0.0), 4.0);
                float boltTight = pow(max(dot(dir, normalize(uLightningDir)), 0.0), 22.0);
                cloudCol += vec3(0.72, 0.84, 1.15) * uLightningFlash * (0.35 + 0.85 * boltAlign + 0.65 * boltTight);
              }

              vec3 baseHoriz = mix(uHorizonColor, vec3(0.012, 0.025, 0.068), nightFactor);
              cloudCol = mix(baseHoriz, cloudCol, smoothstep(0.02, 0.22, dir.y));
              skyCol = mix(skyCol, cloudCol, cloudMask);
            }
          }

          gl_FragColor = vec4(max(skyCol, vec3(0.0)), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    const mesh = new THREE.Mesh(geo, material);
    mesh.name = 'AtmosphericSkyDome';
    mesh.renderOrder = -1000;
    mesh.frustumCulled = false;
    return { mesh, material };
  }
}

export function timeOfDayFromHours(hours: number): TimeOfDayPreset {
  const h = ((hours % 24) + 24) % 24;
  if (h >= 4.8 && h < 7.4) return 'dawn';
  if (h >= 7.4 && h < 11.3) return 'morning';
  if (h >= 11.3 && h < 15.8) return 'noon';
  if (h >= 15.8 && h < 18.2) return 'golden_hour';
  if (h >= 18.2 && h < 20.4) return 'dusk';
  return 'night';
}
