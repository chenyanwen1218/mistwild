import * as THREE from 'three';
import type { LoadedAssets } from '../assets/TextureLibrary';
import {
  WORLD_CONFIG,
  type AtmosphereState,
  type QualityPreset,
  type TimeOfDayPreset,
  type Vec3,
} from '../types/game';
import { clamp, lerp, smoothstep } from './noise';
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

  private skyMesh: THREE.Mesh;
  private skyMaterial: THREE.ShaderMaterial;
  private fog: THREE.FogExp2;
  private registeredFogTargets: FogUniformTarget[] = [];
  private sceneRef: THREE.Scene | null = null;

  // HDRI PMREM IBL resources
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private dayEnvTarget: THREE.WebGLRenderTarget | null = null;
  private nightEnvTarget: THREE.WebGLRenderTarget | null = null;
  private overcastEnvTarget: THREE.WebGLRenderTarget | null = null;
  private ownedEnvTextures: THREE.Texture[] = [];
  private dayEnvMap: THREE.Texture | null = null;
  private nightEnvMap: THREE.Texture | null = null;
  private overcastEnvMap: THREE.Texture | null = null;
  private smoothEnvIntensity = 0.80;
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

    // 1. High-res shadow-casting DirectionalLight (Sun / Moon)
    this.sunLight = new THREE.DirectionalLight(0xfff0d2, 2.8);
    this.sunLight.name = 'SunMoonLight';
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.048;
    this.sunLight.shadow.radius = 2.0;
    this.sunLight.shadow.camera.near = 12;
    this.sunLight.shadow.camera.far = 245;
    this.sunLight.shadow.camera.left = -64;
    this.sunLight.shadow.camera.right = 64;
    this.sunLight.shadow.camera.top = 64;
    this.sunLight.shadow.camera.bottom = -64;
    this.sunLight.target.position.set(-14, 6, 38);

    // 2. Physically-calibrated sky/ground HemisphereLight
    this.hemiLight = new THREE.HemisphereLight(0x6eaae0, 0x2e3824, 0.66);
    this.hemiLight.name = 'SkyGroundHemiLight';

    // 3. Opposite-horizon bounce DirectionalLight for cool alpine shadow fill
    this.bounceLight = new THREE.DirectionalLight(0x7aa8dc, 0.30);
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
      const isNight = atmo.isNight || Math.sin(atmo.sunElevation) < -0.05;
      if (isNight) {
        this.fog.color.setRGB(0.014, 0.026, 0.064);
        this.smoothSceneBg.setRGB(0.009, 0.017, 0.044);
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
        : clamp(atmo.fogDensity * 0.44 * weatherBoost, 0.0024, 0.017);
      scene.background = this.smoothSceneBg.clone();
    }
  }

  /**
   * Updates sky dome shaders, Rayleigh+Mie scattering, volumetric clouds, HDRI IBL,
   * sun/moon lights, texel-snapped 2048x2048 PCFSoftShadowMap, GI hemisphere/bounce lighting,
   * and unified height fog uniforms across all registered targets.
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

    // 1. Compute physically-inspired atmospheric lighting & scattering palette from time of day & weather
    const palette = this.computeAtmosphericPalette(atmo);
    this.currentPalette = palette;

    // Smooth color transitions for natural dawn/dusk/weather/night transitions
    this.smoothZenith.lerp(palette.zenithColor, smoothRate);
    this.smoothHorizon.lerp(palette.horizonColor, smoothRate);
    this.smoothTwilight.lerp(palette.twilightColor, smoothRate);
    this.smoothHemiSky.lerp(palette.hemiSkyColor, smoothRate);
    this.smoothHemiGround.lerp(palette.hemiGroundColor, smoothRate);
    this.smoothSunFog.lerp(palette.sunFogColor, smoothRate);
    this.smoothAerial.lerp(palette.aerialColor, smoothRate);
    this.smoothMist += (palette.mistFactor - this.smoothMist) * smoothRate;
    this.smoothNightFactor += (palette.nightFactor - this.smoothNightFactor) * fastRate;
    this.smoothEnvIntensity += (palette.envIntensity - this.smoothEnvIntensity) * smoothRate;

    // 2. Update GLSL Rayleigh + Mie + Starry Night + Volumetric Cloud Sky Dome uniforms
    const u = this.skyMaterial.uniforms;
    u.uTime.value = elapsed;
    u.uSunDir.value.set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z).normalize();
    u.uMoonDir.value.copy(palette.moonDir);
    u.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    u.uSunElevation.value = atmo.sunElevation;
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
    u.uIsUnderwater.value = atmo.isUnderwater ? 1.0 : 0.0;
    u.uDayCount.value = atmo.dayCount;

    // 3. Update Shadow-Casting Sun / Moon DirectionalLight with tight texel-snapped frustum!
    this.updateDirectionalShadowLight(atmo, playerPos, palette, smoothRate, quality);

    // 4. Update physically-calibrated HemisphereLight & opposite-horizon bounce DirectionalLight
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

    // 5. Update smooth exponential fog, scene.background, HDRI PMREM IBL & registered fog targets!
    this.applyAtmosphereToInternalFog(atmo, palette, smoothRate);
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
            // Silver moon highlight lobe for crisp night specular reflections
            const moonD = Math.max(0, dx * -0.35 + dy * 0.68 + dz * 0.64);
            const moonGlint = Math.pow(moonD, 28.0) * 1.4;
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
            r = lerp(0.22, 0.40, horiz);
            g = lerp(0.28, 0.47, horiz);
            b = lerp(0.36, 0.55, horiz);
          } else {
            r = 0.08;
            g = 0.10;
            b = 0.11;
          }
        } else {
          // Crisp Alpine Clear Day fallback (used only if HDRI missing)
          const up = clamp(dy, 0, 1);
          const horiz = Math.pow(1.0 - up, 2.8);
          if (dy >= 0) {
            r = lerp(0.10, 0.56, horiz);
            g = lerp(0.28, 0.74, horiz);
            b = lerp(0.68, 0.94, horiz);
            const sunD = Math.max(0, dx * 0.55 + dy * 0.65 + dz * -0.52);
            const sunGlow = Math.pow(sunD, 18.0) * 3.0 + Math.pow(sunD, 4.0) * 0.45;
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

    const weatherMult =
      atmo.weather === 'misty'
        ? 1.48
        : atmo.weather === 'storm'
          ? 1.55
          : atmo.weather === 'rain'
            ? 1.28
            : atmo.weather === 'overcast'
              ? 1.12
              : 1.0;
    const isNight = palette.nightFactor > 0.5;
    const targetDensity = isNight
      ? clamp(atmo.fogDensity * 0.36 * weatherMult, 0.0022, 0.014)
      : clamp(atmo.fogDensity * 0.44 * weatherMult, 0.0024, 0.017);

    this._tmpColorA.copy(palette.fogColor);
    this.fog.color.lerp(this._tmpColorA, smoothRate);
    this.smoothFogDensity = lerp(this.smoothFogDensity, targetDensity, smoothRate);
    this.fog.density = this.smoothFogDensity;
    this.smoothSceneBg.lerp(this._tmpColorA, smoothRate);
  }

  private syncHeightFogUniforms(atmo: AtmosphereState, palette: SkyLightingPalette): void {
    const mistStrength =
      atmo.weather === 'misty'
        ? 0.0175
        : atmo.weather === 'storm'
          ? 0.0135
          : atmo.weather === 'rain'
            ? 0.0102
            : atmo.weather === 'overcast'
              ? 0.0068
              : palette.nightFactor > 0.6
                ? 0.0032
                : atmo.sunElevation < 0.24
                  ? 0.0072
                  : 0.0032;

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
    }
  }

  /**
   * Computes physically-inspired sky Rayleigh/Mie palette & calibrated 3-point GI lighting
   * across Dawn, Morning, Noon, Golden Hour, Dusk, Starry Night, and Clear/Misty/Overcast/Rain/Storm.
   */
  private computeAtmosphericPalette(atmo: AtmosphereState): SkyLightingPalette {
    const t = ((atmo.timeOfDay % 24) + 24) % 24;
    const sunElev = atmo.sunElevation;
    const sunY = Math.sin(sunElev);
    const sunDir = new THREE.Vector3(
      atmo.sunDirection.x,
      atmo.sunDirection.y,
      atmo.sunDirection.z
    ).normalize();

    // Moon arcs gracefully across the northern/alpine night sky
    const moonAngle = ((t - 18.0) / 12.0) * Math.PI;
    const moonElev = clamp(Math.sin(moonAngle) * 0.72 + 0.34, 0.28, 0.96);
    const moonAz = atmo.sunAzimuth + Math.PI + 0.42;
    const moonDir = new THREE.Vector3(
      Math.cos(moonAz) * Math.cos(moonElev),
      Math.sin(moonElev),
      Math.sin(moonAz) * Math.cos(moonElev)
    ).normalize();

    const isMorningRise = t < 12.2;
    const isDawn = t >= 5.0 && t < 7.4;
    const isDusk = t >= 18.1 && t < 20.2;
    const isGoldenHour = t >= 16.1 && t <= 18.4;
    const isNight = atmo.isNight || sunY < -0.055;
    const nightFactor = isNight
      ? clamp(0.76 + (1.0 - smoothstep(-0.20, 0.03, sunY)) * 0.24, 0, 1)
      : clamp(1.0 - smoothstep(-0.06, 0.09, sunY), 0, 0.65);

    const clearFactor = clamp(1.0 - atmo.cloudCover * 0.72 - atmo.rainIntensity * 0.32, 0.14, 1.0);
    const mistFactor =
      atmo.weather === 'misty'
        ? 0.88
        : atmo.weather === 'storm'
          ? 0.84
          : atmo.weather === 'rain'
            ? 0.74
            : atmo.weather === 'overcast'
              ? 0.64
              : isDawn || isDusk
                ? 0.34
                : 0.10;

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
      // STARRY NIGHT FIX (exact spec targets!):
      // Deep velvet midnight indigo (#040814 zenith -> #0a162c horizon),
      // slashed moonlight 0.16 (cool silver-blue [0.52, 0.68, 1.0]), hemi 0.10, bounce 0.04, envIntensity 0.08!
      zenithColor.setRGB(0.005, 0.011, 0.032);
      horizonColor.setRGB(0.014, 0.027, 0.072);
      twilightColor.setRGB(0.08, 0.11, 0.22);
      sunFogColor.setRGB(0.06, 0.10, 0.19);
      aerialColor.setRGB(0.018, 0.032, 0.075);
      fogColor.setRGB(0.014, 0.026, 0.064);
      hemiSkyColor.setRGB(0.07, 0.12, 0.24);
      hemiGroundColor.setRGB(0.018, 0.028, 0.055);
      bounceColor.setRGB(0.09, 0.15, 0.28);

      effectiveLightDir = moonDir.clone();
      effectiveLightColor = new THREE.Color(0.52, 0.68, 1.0);
      // Slash moonlight strictly to ~0.16 on clear starry night (even softer in heavy storm!)
      effectiveLightIntensity = clamp(0.16 * (1.0 - atmo.cloudCover * 0.58 - atmo.rainIntensity * 0.25), 0.05, 0.19);
      hemiIntensity = clamp(0.10 * (0.85 + 0.15 * clearFactor), 0.06, 0.12);
      bounceIntensity = clamp(0.04 * (0.85 + 0.15 * clearFactor), 0.02, 0.05);
      envIntensity = 0.08;
    } else if (isDawn) {
      // Crisp Alpine Dawn: delicate rose-gold sunrise rim melting into clean clear azure zenith
      const p = smoothstep(-0.03, 0.28, sunY);
      zenithColor.setRGB(0.05, 0.17, 0.44).lerp(this._tmpColorA.setRGB(0.06, 0.24, 0.60), p);
      horizonColor.setRGB(1.02, 0.54, 0.36).lerp(this._tmpColorA.setRGB(0.64, 0.78, 0.92), p);
      twilightColor.setRGB(1.02, 0.46, 0.30);
      sunFogColor.setRGB(1.0, 0.72, 0.48);
      aerialColor.setRGB(0.44, 0.54, 0.72).lerp(this._tmpColorA.setRGB(0.42, 0.58, 0.78), p);
      fogColor.setRGB(0.46, 0.50, 0.64).lerp(this._tmpColorA.setRGB(0.48, 0.64, 0.80), p);
      hemiSkyColor.setRGB(0.36, 0.50, 0.76).lerp(this._tmpColorA.setRGB(0.46, 0.66, 0.94), p);
      hemiGroundColor.setRGB(0.16, 0.16, 0.14);
      bounceColor.setRGB(0.88, 0.60, 0.46);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      effectiveLightIntensity = clamp(atmo.sunIntensity * 2.15 * (0.38 + 0.62 * clearFactor), 0.45, 3.0);
      hemiIntensity = clamp(0.48 + p * 0.22, 0.42, 0.74);
      bounceIntensity = 0.28;
      envIntensity = clamp(0.58 + p * 0.22, 0.45, 0.84);
    } else if (isDusk) {
      // Dusk: rich crimson-apricot twilight horizon melting into deep cobalt-indigo sky
      const p = smoothstep(-0.12, 0.14, sunY);
      zenithColor.setRGB(0.015, 0.032, 0.095).lerp(this._tmpColorA.setRGB(0.08, 0.16, 0.38), p);
      horizonColor.setRGB(0.18, 0.16, 0.28).lerp(this._tmpColorA.setRGB(0.95, 0.44, 0.28), p);
      twilightColor.setRGB(1.0, 0.34, 0.24);
      sunFogColor.setRGB(0.96, 0.52, 0.40);
      aerialColor.setRGB(0.12, 0.18, 0.34).lerp(this._tmpColorA.setRGB(0.48, 0.36, 0.46), p);
      fogColor.setRGB(0.08, 0.12, 0.24).lerp(this._tmpColorA.setRGB(0.44, 0.30, 0.36), p);
      hemiSkyColor.setRGB(0.14, 0.20, 0.38).lerp(this._tmpColorA.setRGB(0.42, 0.44, 0.66), p);
      hemiGroundColor.setRGB(0.06, 0.07, 0.11).lerp(this._tmpColorA.setRGB(0.16, 0.12, 0.14), p);
      bounceColor.setRGB(0.54, 0.34, 0.44).lerp(this._tmpColorA.setRGB(0.82, 0.40, 0.42), p);

      const moonBlend = smoothstep(0.05, -0.055, sunY);
      effectiveLightDir = sunDir.clone().lerp(moonDir, moonBlend).normalize();
      effectiveLightColor = new THREE.Color(
        lerp(atmo.sunColor[0], 0.52, moonBlend),
        lerp(atmo.sunColor[1], 0.68, moonBlend),
        lerp(atmo.sunColor[2], 1.0, moonBlend)
      );
      effectiveLightIntensity = clamp(lerp(atmo.sunIntensity * 1.95, 0.16, moonBlend) * (0.38 + 0.62 * clearFactor), 0.14, 2.4);
      hemiIntensity = clamp(lerp(0.54, 0.11, moonBlend), 0.10, 0.62);
      bounceIntensity = clamp(lerp(0.26, 0.04, moonBlend), 0.04, 0.30);
      envIntensity = lerp(0.50, 0.08, moonBlend);
    } else if (isGoldenHour) {
      // Golden Hour: molten amber-gold & apricot horizon, deep alpine cobalt overhead, dramatic warm/cool contrast!
      const p = smoothstep(0.03, 0.28, sunY);
      zenithColor.setRGB(0.08, 0.19, 0.48).lerp(this._tmpColorA.setRGB(0.06, 0.22, 0.56), p);
      horizonColor.setRGB(1.04, 0.54, 0.22).lerp(this._tmpColorA.setRGB(0.98, 0.72, 0.44), p);
      twilightColor.setRGB(1.02, 0.48, 0.20);
      sunFogColor.setRGB(1.0, 0.72, 0.40);
      aerialColor.setRGB(0.46, 0.44, 0.62).lerp(this._tmpColorA.setRGB(0.48, 0.52, 0.72), p);
      fogColor.setRGB(0.56, 0.42, 0.44).lerp(this._tmpColorA.setRGB(0.54, 0.56, 0.68), p);
      hemiSkyColor.setRGB(0.42, 0.50, 0.74);
      hemiGroundColor.setRGB(0.24, 0.17, 0.12);
      bounceColor.setRGB(0.98, 0.58, 0.32);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      effectiveLightIntensity = clamp(atmo.sunIntensity * 2.45 * (0.36 + 0.64 * clearFactor), 0.65, 3.3);
      hemiIntensity = clamp(0.54 + 0.14 * clearFactor, 0.42, 0.72);
      bounceIntensity = clamp(0.42 * clearFactor + 0.10, 0.16, 0.54);
      envIntensity = clamp(0.62 * (0.45 + 0.55 * clearFactor), 0.32, 0.78);
    } else {
      // MORNING & ALPINE NOON: Crisp vivid alpine cobalt-cerulean sky, luminous sunlit horizon,
      // dramatic warm golden sunlight + cool blue sky fill (NEVER flat muddy gray!)
      const highSun = smoothstep(0.22, 0.88, sunY);
      zenithColor.setRGB(0.06, 0.24, 0.62).lerp(this._tmpColorA.setRGB(0.04, 0.20, 0.58), highSun);
      horizonColor.setRGB(0.54, 0.75, 0.95).lerp(this._tmpColorA.setRGB(0.60, 0.80, 0.98), highSun);
      twilightColor.setRGB(0.96, 0.72, 0.52);
      sunFogColor.setRGB(1.0, 0.90, 0.74);
      aerialColor.setRGB(0.36, 0.54, 0.78).lerp(this._tmpColorA.setRGB(0.32, 0.50, 0.76), highSun);
      fogColor.setRGB(0.46, 0.64, 0.82).lerp(this._tmpColorA.setRGB(0.42, 0.60, 0.82), highSun);
      hemiSkyColor.setRGB(0.42, 0.64, 0.94);
      hemiGroundColor.setRGB(0.18, 0.23, 0.14);
      bounceColor.setRGB(0.46, 0.68, 0.96);

      // Rain / Storm / Overcast cools & darkens sky dramatically into brooding slate-blue!
      const overcastAmt = smoothstep(0.40, 0.88, atmo.cloudCover + atmo.rainIntensity * 0.38);
      const stormDark = clamp(atmo.rainIntensity * 0.85 + (atmo.weather === 'storm' ? 0.35 : 0), 0, 1);
      zenithColor.lerp(this._tmpColorA.setRGB(0.12, 0.16, 0.23), overcastAmt * 0.86);
      horizonColor.lerp(this._tmpColorA.setRGB(0.32, 0.39, 0.48), overcastAmt * 0.82);
      aerialColor.lerp(this._tmpColorA.setRGB(0.30, 0.38, 0.48), overcastAmt * 0.85);
      fogColor.lerp(this._tmpColorA.setRGB(0.30, 0.37, 0.45), overcastAmt * 0.85);
      hemiSkyColor.lerp(this._tmpColorA.setRGB(0.34, 0.42, 0.54), overcastAmt * 0.78);
      hemiGroundColor.lerp(this._tmpColorA.setRGB(0.13, 0.16, 0.14), overcastAmt * 0.65);
      bounceColor.lerp(this._tmpColorA.setRGB(0.42, 0.52, 0.64), overcastAmt * 0.72);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      const baseSunMult = isMorningRise ? 2.85 : 3.05;
      effectiveLightIntensity = clamp(
        atmo.sunIntensity * baseSunMult * (0.24 + 0.76 * clearFactor) * (1.0 - stormDark * 0.35),
        0.45,
        3.45
      );
      // Strong warm key + restrained cool blue sky fill = rich photographic contrast!
      hemiIntensity = clamp((0.54 + 0.16 * clearFactor) * (1.0 - stormDark * 0.18), 0.36, 0.76);
      bounceIntensity = clamp((0.26 + 0.12 * clearFactor) * (1.0 - stormDark * 0.25), 0.12, 0.42);
      envIntensity = clamp(0.84 * (1.0 - overcastAmt * 0.64 - stormDark * 0.22), 0.22, 0.90);
    }

    // Misty alpine valley haze cools horizon gracefully without muddy beige tint
    if (atmo.weather === 'misty' && !isNight) {
      horizonColor.lerp(this._tmpColorA.setRGB(0.68, 0.77, 0.85), 0.56);
      zenithColor.lerp(this._tmpColorA.setRGB(0.32, 0.46, 0.62), 0.42);
      aerialColor.lerp(this._tmpColorA.setRGB(0.54, 0.65, 0.76), 0.60);
      fogColor.lerp(this._tmpColorA.setRGB(0.58, 0.68, 0.76), 0.60);
      envIntensity *= 0.80;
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
   * Tightly fitted, texel-snapped PCFSoftShadowMap DirectionalLight around playerPos.
   */
  private updateDirectionalShadowLight(
    atmo: AtmosphereState,
    playerPos: Vec3,
    palette: SkyLightingPalette,
    smoothRate: number,
    quality: QualityPreset
  ): void {
    const dir = palette.effectiveLightDir;
    const safeY = Math.max(dir.y, 0.16);
    this._lightDir.set(dir.x, safeY, dir.z).normalize();

    const desiredMapSize = quality === 'balanced' ? 1024 : 2048;
    if (this.sunLight.shadow.mapSize.x !== desiredMapSize) {
      this.sunLight.shadow.mapSize.set(desiredMapSize, desiredMapSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }

    const frustumRadius = quality === 'ultra' ? 74 : quality === 'high' ? 60 : 46;
    const sc = this.sunLight.shadow.camera;
    if (Math.abs(sc.right - frustumRadius) > 0.5) {
      sc.left = -frustumRadius;
      sc.right = frustumRadius;
      sc.top = frustumRadius;
      sc.bottom = -frustumRadius;
      sc.near = 12;
      sc.far = 245;
      sc.updateProjectionMatrix();
    }

    const texelSize = (frustumRadius * 2) / desiredMapSize;
    this._lightRight.set(this._lightDir.z, 0, -this._lightDir.x).normalize();
    this._lightUp.crossVectors(this._lightDir, this._lightRight).normalize();

    this._snappedFocus.set(playerPos.x, Math.max(2.0, playerPos.y - 1.2), playerPos.z);
    const dotR = this._snappedFocus.dot(this._lightRight);
    const dotU = this._snappedFocus.dot(this._lightUp);
    const snapR = Math.round(dotR / texelSize) * texelSize - dotR;
    const snapU = Math.round(dotU / texelSize) * texelSize - dotU;
    this._snappedFocus.addScaledVector(this._lightRight, snapR).addScaledVector(this._lightUp, snapU);

    this.sunLight.target.position.copy(this._snappedFocus);
    this.sunLight.position.copy(this._snappedFocus).addScaledVector(this._lightDir, 115);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.updateMatrixWorld();

    this.sunLight.color.lerp(palette.effectiveLightColor, smoothRate);
    this.sunLight.intensity = lerp(this.sunLight.intensity, palette.effectiveLightIntensity, clamp(smoothRate * 1.4, 0, 1));
    this.sunLight.shadow.radius = lerp(2.8, 1.6, clamp(1.0 - atmo.cloudCover * 0.7, 0, 1));
  }

  private createDefaultPalette(): SkyLightingPalette {
    return {
      zenithColor: new THREE.Color(0.06, 0.24, 0.62),
      horizonColor: new THREE.Color(0.56, 0.76, 0.94),
      twilightColor: new THREE.Color(0.96, 0.54, 0.34),
      sunFogColor: new THREE.Color(0.96, 0.86, 0.72),
      aerialColor: new THREE.Color(0.38, 0.56, 0.76),
      fogColor: new THREE.Color(0.46, 0.64, 0.82),
      hemiSkyColor: new THREE.Color(0.42, 0.64, 0.92),
      hemiGroundColor: new THREE.Color(0.18, 0.22, 0.14),
      bounceColor: new THREE.Color(0.46, 0.68, 0.96),
      moonDir: new THREE.Vector3(-0.35, 0.68, 0.64).normalize(),
      effectiveLightDir: new THREE.Vector3(0.45, 0.65, -0.6).normalize(),
      effectiveLightColor: new THREE.Color(1.0, 0.94, 0.84),
      effectiveLightIntensity: 2.8,
      hemiIntensity: 0.66,
      bounceIntensity: 0.30,
      envIntensity: 0.82,
      mistFactor: 0.12,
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
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.6).normalize() },
        uMoonDir: { value: new THREE.Vector3(-0.35, 0.68, 0.64).normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.94, 0.82) },
        uSunElevation: { value: 0.6 },
        uIsNight: { value: 0.0 },
        uNightFactor: { value: 0.0 },
        uZenithColor: { value: new THREE.Color(0.06, 0.24, 0.62) },
        uHorizonColor: { value: new THREE.Color(0.56, 0.76, 0.94) },
        uTwilightColor: { value: new THREE.Color(0.96, 0.54, 0.34) },
        uSunFogColor: { value: new THREE.Color(0.96, 0.86, 0.72) },
        uFogColor: { value: new THREE.Color(0.46, 0.64, 0.82) },
        uFogDensity: { value: 0.0032 },
        uCloudCover: { value: 0.24 },
        uRainIntensity: { value: 0.0 },
        uMistFactor: { value: 0.12 },
        uWindDir: { value: new THREE.Vector2(0.7, -0.7) },
        uWindSpeed: { value: 0.35 },
        uIsStorm: { value: 0.0 },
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

        // Dense multi-magnitude twinkling alpine starfield + luminous Milky Way galactic band!
        vec3 renderStarryNight(vec3 dir, float nightAmt) {
          if (nightAmt <= 0.02 || dir.y <= 0.005) return vec3(0.0);

          float az = atan(dir.z, dir.x);
          float el = asin(clamp(dir.y, -1.0, 1.0));
          vec2 sph = vec2(az * 0.15915494, el * 0.31830989);

          vec3 starAccum = vec3(0.0);

          // 3 layered starfield tiers: dense faint alpine starlight dust + crisp bright stars + hero constellations!
          for (int layer = 0; layer < 3; layer++) {
            float grid = layer == 0 ? 420.0 : (layer == 1 ? 230.0 : 115.0);
            float thresh = layer == 0 ? 0.895 : (layer == 1 ? 0.935 : 0.972);
            float sizeLim = layer == 0 ? 0.145 : (layer == 1 ? 0.165 : 0.195);
            float intensity = layer == 0 ? 2.2 : (layer == 1 ? 4.4 : 7.5);

            vec2 p = sph * grid + float(layer) * vec2(31.7, 19.3);
            vec2 id = floor(p);
            vec2 gv = fract(p) - 0.5;

            float rnd = skyHash(id + float(layer) * 71.3);
            if (rnd > thresh) {
              vec2 offset = (vec2(skyHash(id + 11.1), skyHash(id + 29.7)) - 0.5) * 0.54;
              float d = length(gv - offset);
              float core = 1.0 - smoothstep(0.0, sizeLim, d);
              float halo = exp(-d * d * 55.0) * 0.45;
              float mag = smoothstep(thresh, 1.0, rnd);
              float twinkle = 0.72 + 0.28 * sin(uTime * (2.2 + rnd * 4.8) + rnd * 62.8);

              float temp = skyHash(id + 53.9);
              vec3 starTint = temp < 0.32
                ? vec3(0.74, 0.88, 1.0)
                : (temp > 0.78 ? vec3(1.0, 0.88, 0.70) : vec3(0.95, 0.97, 1.0));
              starAccum += starTint * (core + halo) * mag * twinkle * intensity;
            }
          }

          // Visible Milky Way galactic band arching diagonally across the deep velvet alpine night sky!
          vec3 mwNormal = normalize(vec3(0.42, 0.62, -0.66));
          float mwLat = dot(dir, mwNormal);
          float band = exp(-mwLat * mwLat * 9.5);
          float mwCloud = cloudFbm(dir.xz * 4.2 + dir.y * 3.4 + vec2(1.7, -2.3));
          float mwFine = cloudFbm(vec2(az * 5.5, el * 7.5) + vec2(4.2, 1.1));
          float dustRift = smoothstep(0.28, 0.62, mwCloud);
          float starCore = smoothstep(0.42, 0.85, mwFine);
          float mwStructure = band * (0.28 + 0.72 * mwFine) * (0.35 + 0.65 * dustRift) + band * starCore * 0.55;
          vec3 mwCol = mix(vec3(0.14, 0.22, 0.48), vec3(0.42, 0.36, 0.68), mwCloud) * mwStructure * 1.45;

          // Subtle extra pinpoint stars concentrated right inside the Milky Way plane!
          vec2 mwStarUv = sph * 340.0 + vec2(13.7, 7.3);
          float mwStarRnd = skyHash(floor(mwStarUv) + 41.2);
          float mwStarDot = (1.0 - smoothstep(0.0, 0.18, length(fract(mwStarUv) - 0.5))) * step(0.90, mwStarRnd);
          mwCol += vec3(0.76, 0.84, 1.0) * mwStarDot * band * 1.4;

          float horizonFade = smoothstep(0.015, 0.22, dir.y);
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
          float nightFactor = clamp(max(uIsNight, max(uNightFactor, 1.0 - smoothstep(-0.09, 0.04, sunHeight))), 0.0, 1.0);
          float twilightBand = exp(-abs(sunHeight - 0.01) * 8.2) * (1.0 - nightFactor * 0.85);
          float sunVis = clamp(1.0 - uCloudCover * 0.78 - uRainIntensity * 0.72, 0.05, 1.0);

          vec3 skyCol;

          // =====================================================================
          // 1. DEEP VELVET MIDNIGHT INDIGO STARRY NIGHT SKY (#040814 -> #0a162c)
          // =====================================================================
          if (nightFactor > 0.01) {
            // Linear HDR values calibrated so after exposure ~0.84 + AgX/ACES + sRGB they read as
            // authentic deep velvet midnight indigo (#040814 zenith -> #0a162c horizon)!
            float nightElevCurve = pow(clamp(1.0 - dirY, 0.0, 1.0), 2.85);
            vec3 midnightZenith  = vec3(0.005, 0.011, 0.032);
            vec3 midnightHorizon = vec3(0.015, 0.029, 0.074);
            vec3 nightSky = mix(midnightZenith, midnightHorizon, nightElevCurve);

            // Subtle cool silver-blue moonlight atmospheric scatter around moon azimuth
            float moonMie = phaseMie(moonCos, 0.78);
            nightSky += vec3(0.055, 0.088, 0.165) * moonMie * (1.0 - uCloudCover * 0.55) * smoothstep(-0.02, 0.14, dirY);

            // Bright glowing silver moon disc + subtle lunar maria + cool silver corona!
            float moonDisc = smoothstep(0.99885, 0.99945, moonCos);
            float moonCorona = pow(max(moonCos, 0.0), 56.0) * 0.65 + pow(max(moonCos, 0.0), 9.0) * 0.16;
            vec3 moonRight = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir));
            vec3 moonUp = cross(uMoonDir, moonRight);
            vec2 moonUv = vec2(dot(dir - uMoonDir, moonRight), dot(dir - uMoonDir, moonUp)) * 48.0;
            float moonMaria = 0.82 + 0.18 * skyNoise(moonUv * 2.4 + vec2(4.1, 1.7));
            vec3 moonLightCol = vec3(0.88, 0.94, 1.0) * (moonDisc * 6.2 * moonMaria + moonCorona * 1.05);
            float moonCloudVis = clamp(1.0 - uCloudCover * 0.72 - uRainIntensity * 0.78, 0.04, 1.0);
            nightSky += moonLightCol * moonCloudVis * smoothstep(-0.02, 0.06, dir.y);

            // Dense twinkling stars & luminous Milky Way band!
            float starVis = nightFactor * clamp(1.0 - uCloudCover * 0.88 - uRainIntensity * 0.90, 0.0, 1.0);
            nightSky += renderStarryNight(dir, starVis);

            if (dir.y < 0.0) {
              float downFade = 1.0 - smoothstep(-0.16, 0.0, dir.y);
              nightSky = mix(nightSky, vec3(0.006, 0.012, 0.028), downFade);
            }

            skyCol = nightSky;
          } else {
            skyCol = vec3(0.0);
          }

          // =====================================================================
          // 2. CINEMATIC ALPINE DAY / DAWN / GOLDEN HOUR / DUSK SKY
          // =====================================================================
          float dayFactor = 1.0 - nightFactor;
          if (dayFactor > 0.01) {
            // Crisp alpine cobalt-blue zenith -> clean luminous azure-gold horizon (ZERO muddy gray!)
            float elevCurve = pow(clamp(1.0 - dirY, 0.0, 1.0), mix(2.6, 3.8, uMistFactor));
            vec3 daySky = mix(uZenithColor, uHorizonColor, elevCurve);

            // Clean physical Rayleigh directional cobalt scattering
            float rPhase = phaseRayleigh(sunCos);
            vec3 rayleighScatter = vec3(0.28, 0.52, 0.95) * (rPhase - 0.75) * 0.22 * (1.0 - uCloudCover * 0.55);
            daySky += max(rayleighScatter, vec3(0.0)) * smoothstep(0.0, 0.18, dirY);

            // Luminous Mie forward scattering around sun (localized warm golden-amber halo, NEVER muddy 360 wash!)
            float mieBroad = phaseMie(sunCos, 0.76);
            float mieTight = phaseMie(sunCos, 0.94);
            vec3 mieGlow = uSunColor * (mieBroad * 0.32 + mieTight * 0.65) * sunVis;
            daySky += mieGlow;

            // Twilight coral/gold horizon band concentrated near sun azimuth at Dawn & Dusk
            float sunAzAlign = pow(clamp(sunCos * 0.5 + 0.5, 0.0, 1.0), 2.8);
            float twilightHoriz = exp(-dirY * 7.0) * twilightBand;
            daySky = mix(daySky, uTwilightColor, clamp(twilightHoriz * (0.40 + 0.60 * sunAzAlign) * 0.78, 0.0, 0.85));

            // Clean crisp horizon transition band (ONLY right near horizon line, keeping upper sky vivid cobalt!)
            float horizonMist = exp(-dirY * mix(13.5, 5.0, clamp(uMistFactor + uRainIntensity * 0.35, 0.0, 1.0)));
            float sunHorizAlign = pow(max(sunCos, 0.0), 3.5);
            vec3 mistTint = mix(uFogColor, uSunFogColor, sunHorizAlign * 0.55);
            daySky = mix(daySky, mistTint, clamp(horizonMist * (0.28 + uMistFactor * 0.52), 0.0, 0.88));

            if (dir.y < 0.0) {
              float downFade = 1.0 - smoothstep(-0.18, 0.0, dir.y);
              daySky = mix(daySky, uFogColor * 0.62, downFade);
            }

            // Crisp HDR Sun Disc & Warm Corona
            float sunDisc = smoothstep(0.99915, 0.99972, sunCos);
            float sunCorona = pow(max(sunCos, 0.0), 120.0) * 1.1 + pow(max(sunCos, 0.0), 18.0) * 0.25;
            float aboveHorizonSun = smoothstep(-0.05, 0.02, dir.y);
            vec3 sunDiscCol = mix(uSunColor, vec3(1.0, 0.99, 0.94), 0.42) * (sunDisc * 12.0 + sunCorona * 1.5);
            daySky += sunDiscCol * sunVis * aboveHorizonSun;

            skyCol = mix(skyCol, daySky, dayFactor);
          }

          // =====================================================================
          // 3. SCULPTED VOLUMETRIC CLOUDS WITH CINEMATIC SILVER LINING
          // =====================================================================
          if (dir.y > 0.015) {
            vec2 windOffset = uWindDir * (uTime * (0.012 + uWindSpeed * 0.032));
            float invY = 1.0 / (dir.y + 0.18);

            // Layer A: High wispy alpine cirrus veil
            vec2 cirrusUv = dir.xz * invY * 0.68 + windOffset * 1.3 + vec2(3.1, -1.7);
            float cirrus = cloudFbm(cirrusUv * vec2(0.72, 1.85));
            float cirrusMask = smoothstep(0.55, 0.84, cirrus) * smoothstep(0.04, 0.26, dir.y) * (0.32 + 0.38 * uCloudCover);
            vec3 cirrusDay = mix(vec3(1.12, 1.15, 1.22), uSunColor * 1.25, pow(max(sunCos, 0.0), 3.0) * sunVis);
            vec3 cirrusNight = vec3(0.032, 0.048, 0.088);
            vec3 cirrusCol = mix(cirrusDay, cirrusNight, nightFactor);
            skyCol = mix(skyCol, cirrusCol, cirrusMask * (1.0 - uRainIntensity * 0.55) * 0.52);

            // Layer B: Dramatic billowing alpine cumulus clouds with crisp sunlit crowns & cool slate bases!
            vec2 cloudUv = dir.xz * invY * 0.95 + windOffset;
            float warp = cloudFbm(cloudUv * 0.55 + vec2(5.2, -3.4));
            vec2 warpedUv = cloudUv + (warp - 0.5) * 0.58;
            float rawDensity = cloudFbm(warpedUv * 1.15);
            float detailD = cloudFbm(warpedUv * 2.65 - windOffset * 0.6);
            float cloudShape = rawDensity * 0.74 + detailD * 0.26;

            float threshold = mix(0.76, 0.22, pow(clamp(uCloudCover, 0.0, 1.0), 0.88));
            float cloudMask = smoothstep(threshold, threshold + 0.24, cloudShape) * smoothstep(0.02, 0.18, dir.y);

            if (cloudMask > 0.004) {
              vec2 sunShift = normalize(uSunDir.xz + vec2(0.001, 0.001)) * 0.16;
              float densTowardSun = cloudFbm((warpedUv + sunShift) * 1.15) * 0.74 + detailD * 0.26;
              float selfShadow = smoothstep(-0.10, 0.22, cloudShape - densTowardSun + 0.05);
              float edgeThin = smoothstep(0.0, 0.36, cloudShape - threshold);

              float goldenTint = clamp(twilightBand * 1.15 + (1.0 - smoothstep(0.12, 0.42, sunHeight)) * dayFactor, 0.0, 1.0);
              vec3 cloudShadowDay = mix(vec3(0.28, 0.39, 0.56), vec3(0.44, 0.26, 0.24), goldenTint);
              vec3 cloudLitDay    = mix(vec3(1.28, 1.24, 1.18), vec3(1.42, 0.80, 0.46), goldenTint);

              float stormDark = clamp(uRainIntensity * 0.78 + uIsStorm * 0.28, 0.0, 1.0);
              cloudShadowDay = mix(cloudShadowDay, vec3(0.11, 0.15, 0.21), stormDark * 0.86);
              cloudLitDay    = mix(cloudLitDay, vec3(0.48, 0.56, 0.66), stormDark * 0.78);

              // Night clouds: dark indigo silhouettes with delicate silver moonlit rim!
              vec3 cloudShadowNight = vec3(0.007, 0.013, 0.032);
              vec3 cloudLitNight    = vec3(0.045, 0.068, 0.125);
              vec3 cloudShadow = mix(cloudShadowDay, cloudShadowNight, nightFactor);
              vec3 cloudLit    = mix(cloudLitDay, cloudLitNight, nightFactor);

              float forwardScatter = pow(max(mix(sunCos, moonCos, nightFactor), 0.0), 5.0);
              float silverLining = forwardScatter * (1.0 - edgeThin * 0.52) * (1.0 - stormDark * 0.55);
              vec3 silverTint = mix(uSunColor * 2.35, vec3(0.55, 0.72, 1.05), nightFactor);

              vec3 cloudCol = mix(cloudLit, cloudShadow, clamp(selfShadow * 0.76 + edgeThin * 0.22, 0.0, 1.0));
              cloudCol += silverTint * silverLining * (0.45 + 0.55 * (1.0 - selfShadow));

              if (uIsStorm > 0.5) {
                float cycle = floor(uTime * 0.28);
                float flashT = fract(uTime * 0.28);
                float hasFlash = step(0.74, skyHash(vec2(cycle, uDayCount * 3.1)));
                float p1 = exp(-pow((flashT - 0.18) * 42.0, 2.0));
                float p2 = exp(-pow((flashT - 0.28) * 34.0, 2.0)) * 0.7;
                float flash = hasFlash * (p1 + p2);
                cloudCol += vec3(0.75, 0.86, 1.15) * flash * 1.55;
              }

              vec3 baseHoriz = mix(uHorizonColor, vec3(0.015, 0.029, 0.074), nightFactor);
              cloudCol = mix(baseHoriz, cloudCol, smoothstep(0.02, 0.24, dir.y));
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
