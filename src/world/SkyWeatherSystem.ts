import * as THREE from 'three';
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
  hemiSkyColor: THREE.Color;
  hemiGroundColor: THREE.Color;
  bounceColor: THREE.Color;
  moonDir: THREE.Vector3;
  effectiveLightDir: THREE.Vector3;
  effectiveLightColor: THREE.Color;
  effectiveLightIntensity: number;
  hemiIntensity: number;
  bounceIntensity: number;
  mistFactor: number;
}

const DEG2RAD = Math.PI / 180;

/**
 * AAA Atmospheric Sky, Volumetric Clouds, Shadow-Casting Sun/Moon & Weather Lighting System:
 * - Custom GLSL Rayleigh + Mie atmospheric scattering sky dome supporting Dawn, Morning, Noon,
 *   Golden Hour, Dusk, and Starry Moonlit Night (sun disc, twilight band, radiant moon,
 *   twinkling stars + Milky Way galactic band).
 * - Animated drifting sunlit FBM volumetric clouds with silver-lining forward scattering.
 * - High-res shadow-casting DirectionalLight (2048x2048 PCFSoftShadowMap tightly fitted
 *   & texel-snapped around player), physically-calibrated sky/ground HemisphereLight,
 *   opposite-horizon bounce DirectionalLight, and smooth exponential height fog & aerial perspective.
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
  private registeredFogTargets: HeightFogSharedUniforms[] = [];

  private currentQuality: QualityPreset = 'high';
  private currentPalette: SkyLightingPalette;

  // Smoothly interpolated lighting state to prevent abrupt visual pops
  private smoothZenith = new THREE.Color(0.11, 0.31, 0.62);
  private smoothHorizon = new THREE.Color(0.66, 0.78, 0.89);
  private smoothTwilight = new THREE.Color(0.92, 0.52, 0.32);
  private smoothHemiSky = new THREE.Color(0.55, 0.72, 0.88);
  private smoothHemiGround = new THREE.Color(0.24, 0.27, 0.18);
  private smoothSunFog = new THREE.Color(0.92, 0.82, 0.68);
  private smoothMist = 0.2;

  // Reusable math objects
  private readonly _lightRight = new THREE.Vector3();
  private readonly _lightUp = new THREE.Vector3();
  private readonly _snappedFocus = new THREE.Vector3();
  private readonly _tmpTargetPos = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'SkyWeatherSystem';
    this.heightFogUniforms = createSharedHeightFogUniforms(WORLD_CONFIG.LAKE_LEVEL);
    this.fog = new THREE.FogExp2(0x9cb4c8, 0.0034);

    // 1. High-res shadow-casting DirectionalLight (Sun / Moon)
    this.sunLight = new THREE.DirectionalLight(0xfff1d6, 2.4);
    this.sunLight.name = 'SunMoonLight';
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.048;
    this.sunLight.shadow.radius = 2.2;
    this.sunLight.shadow.camera.near = 12;
    this.sunLight.shadow.camera.far = 245;
    this.sunLight.shadow.camera.left = -64;
    this.sunLight.shadow.camera.right = 64;
    this.sunLight.shadow.camera.top = 64;
    this.sunLight.shadow.camera.bottom = -64;
    this.sunLight.target.position.set(-14, 6, 38);

    // 2. Physically-calibrated sky/ground HemisphereLight
    this.hemiLight = new THREE.HemisphereLight(0x9ec4e4, 0x3a402b, 0.85);
    this.hemiLight.name = 'SkyGroundHemiLight';

    // 3. Opposite-horizon bounce DirectionalLight for rich GI approximation
    this.bounceLight = new THREE.DirectionalLight(0x8aa4be, 0.45);
    this.bounceLight.name = 'HorizonBounceLight';
    this.bounceLight.castShadow = false;
    this.bounceLight.position.set(-40, 28, 45);

    // 4. Custom GLSL Rayleigh + Mie atmospheric scattering sky dome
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
   * Optional binding so TerrainSystem's height-fog uniforms stay bit-for-bit synced with SkyWeatherSystem.
   */
  public registerFogTarget(target: HeightFogSharedUniforms): void {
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
   * Smooth exponential height fog & aerial perspective applied cleanly to the Three.js Scene.
   */
  public applyAtmosphere(scene: THREE.Scene, atmo: AtmosphereState): void {
    scene.fog = this.fog;

    const underwater = atmo.isUnderwater;
    const fogCol = this._tmpTargetPos; // unused helper avoidance
    void fogCol;

    if (underwater) {
      // Deep glacial turquoise-emerald underwater visibility absorption
      this.fog.color.setRGB(0.032, 0.165, 0.205);
      this.fog.density = 0.068;
      scene.background = new THREE.Color(0.025, 0.135, 0.175);
    } else {
      const fc = atmo.fogColor;
      const nightDim = atmo.isNight ? 0.72 : 1.0;
      this.fog.color.setRGB(
        clamp(fc[0] * nightDim, 0, 1),
        clamp(fc[1] * nightDim, 0, 1),
        clamp(fc[2] * nightDim, 0, 1)
      );
      // Calibrate exponential fog density cleanly across all 5 weather types & alpine distances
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
      const baseDensity = clamp(atmo.fogDensity * 0.45 * weatherBoost, 0.0022, 0.018);
      this.fog.density = baseDensity;
      scene.background = this.fog.color.clone();
    }
  }

  /**
   * Updates sky dome shaders, Rayleigh+Mie scattering, volumetric clouds, sun/moon lights,
   * texel-snapped 2048x2048 PCFSoftShadowMap, GI hemisphere/bounce lighting, and height fog uniforms.
   */
  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    playerPos: Vec3 = { x: -14, y: 6.5, z: 38 },
    quality: QualityPreset = 'high'
  ): void {
    const smoothRate = clamp(dt * 3.5, 0, 1);
    this.currentQuality = quality;

    // 1. Compute physically-inspired atmospheric lighting & scattering palette from time of day & weather
    const palette = this.computeAtmosphericPalette(atmo);
    this.currentPalette = palette;

    // Smooth color transitions for natural dawn/dusk/weather transitions
    this.smoothZenith.lerp(palette.zenithColor, smoothRate);
    this.smoothHorizon.lerp(palette.horizonColor, smoothRate);
    this.smoothTwilight.lerp(palette.twilightColor, smoothRate);
    this.smoothHemiSky.lerp(palette.hemiSkyColor, smoothRate);
    this.smoothHemiGround.lerp(palette.hemiGroundColor, smoothRate);
    this.smoothSunFog.lerp(palette.sunFogColor, smoothRate);
    this.smoothMist += (palette.mistFactor - this.smoothMist) * smoothRate;

    // 2. Update GLSL Rayleigh + Mie + Volumetric Cloud Sky Dome uniforms
    const u = this.skyMaterial.uniforms;
    u.uTime.value = elapsed;
    u.uSunDir.value.set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z).normalize();
    u.uMoonDir.value.copy(palette.moonDir);
    u.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    u.uSunElevation.value = atmo.sunElevation;
    u.uIsNight.value = atmo.isNight ? 1.0 : 0.0;
    u.uZenithColor.value.copy(this.smoothZenith);
    u.uHorizonColor.value.copy(this.smoothHorizon);
    u.uTwilightColor.value.copy(this.smoothTwilight);
    u.uSunFogColor.value.copy(this.smoothSunFog);
    u.uFogColor.value.setRGB(atmo.fogColor[0], atmo.fogColor[1], atmo.fogColor[2]);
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
    this.hemiLight.intensity += (palette.hemiIntensity - this.hemiLight.intensity) * smoothRate;

    this.bounceLight.color.copy(palette.bounceColor);
    this.bounceLight.intensity += (palette.bounceIntensity - this.bounceLight.intensity) * smoothRate;

    // Position opposite-horizon bounce light smoothly around player so direction stays consistent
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

    // 5. Update smooth exponential fog & height-stratified valley mist uniforms
    this.applyAtmosphereToInternalFog(atmo, smoothRate);
    this.syncHeightFogUniforms(atmo, palette);
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    this.registeredFogTargets.length = 0;
  }

  // =========================================================================
  // PRIVATE ATMOSPHERE, LIGHTING & SKY SHADER IMPLEMENTATION
  // =========================================================================

  private applyAtmosphereToInternalFog(atmo: AtmosphereState, smoothRate: number): void {
    if (atmo.isUnderwater) {
      this.fog.color.lerp(new THREE.Color(0.03, 0.16, 0.20), clamp(smoothRate * 2.5, 0, 1));
      this.fog.density = lerp(this.fog.density, 0.068, clamp(smoothRate * 2.5, 0, 1));
      return;
    }

    const nightDim = atmo.isNight ? 0.70 : 1.0;
    const targetR = clamp(atmo.fogColor[0] * nightDim, 0, 1);
    const targetG = clamp(atmo.fogColor[1] * nightDim, 0, 1);
    const targetB = clamp(atmo.fogColor[2] * nightDim, 0, 1);

    const weatherMult =
      atmo.weather === 'misty'
        ? 1.5
        : atmo.weather === 'storm'
          ? 1.55
          : atmo.weather === 'rain'
            ? 1.25
            : atmo.weather === 'overcast'
              ? 1.1
              : 1.0;
    const targetDensity = clamp(atmo.fogDensity * 0.45 * weatherMult, 0.0022, 0.019);

    this.fog.color.r = lerp(this.fog.color.r, targetR, smoothRate);
    this.fog.color.g = lerp(this.fog.color.g, targetG, smoothRate);
    this.fog.color.b = lerp(this.fog.color.b, targetB, smoothRate);
    this.fog.density = lerp(this.fog.density, targetDensity, smoothRate);
  }

  private syncHeightFogUniforms(atmo: AtmosphereState, palette: SkyLightingPalette): void {
    const mistStrength =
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

    const targets = [this.heightFogUniforms, ...this.registeredFogTargets];
    for (let i = 0; i < targets.length; i++) {
      const u = targets[i];
      u.uSunDir.value.copy(palette.effectiveLightDir);
      u.uSunColor.value.copy(palette.effectiveLightColor);
      u.uFogColor.value.copy(this.fog.color);
      u.uSunFogColor.value.copy(this.smoothSunFog);
      u.uFogDensity.value = this.fog.density;
      u.uValleyMistDensity.value = mistStrength;
      u.uLakeLevel.value = WORLD_CONFIG.LAKE_LEVEL;
      u.uUnderwater.value = atmo.isUnderwater ? 1.0 : 0.0;
      u.uLakeColor.value.setRGB(0.032, 0.18, 0.22);
    }
  }

  /**
   * Computes physically-inspired sky Rayleigh/Mie palette & calibrated 3-point GI lighting
   * across Dawn, Morning, Noon, Golden Hour, Dusk, Night, and Clear/Misty/Overcast/Rain/Storm.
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

    // Moon orbits opposite the sun across the northern/alpine night sky with serene elevation
    const moonAngle = ((t - 18.0) / 12.0) * Math.PI;
    const moonElev = clamp(Math.sin(moonAngle) * 0.78 + 0.26, 0.22, 0.92);
    const moonAz = atmo.sunAzimuth + Math.PI + 0.45;
    const moonDir = new THREE.Vector3(
      Math.cos(moonAz) * Math.cos(moonElev),
      Math.sin(moonElev),
      Math.sin(moonAz) * Math.cos(moonElev)
    ).normalize();

    // Determine time-of-day regime smoothly from solar elevation & clock hour
    const isMorningRise = t < 12.5;
    const isDawn = t >= 5.0 && t < 7.4;
    const isDusk = t >= 17.8 && t < 20.3;
    const isGoldenHour = t >= 16.1 && t <= 18.6;
    const isNight = atmo.isNight || sunY < -0.06;

    const clearFactor = clamp(1.0 - atmo.cloudCover * 0.72 - atmo.rainIntensity * 0.35, 0.14, 1.0);
    const mistFactor =
      atmo.weather === 'misty'
        ? 0.92
        : atmo.weather === 'storm'
          ? 0.82
          : atmo.weather === 'rain'
            ? 0.72
            : atmo.weather === 'overcast'
              ? 0.58
              : isDawn || isDusk
                ? 0.45
                : 0.18;

    const zenithColor = new THREE.Color();
    const horizonColor = new THREE.Color();
    const twilightColor = new THREE.Color();
    const sunFogColor = new THREE.Color();
    const hemiSkyColor = new THREE.Color();
    const hemiGroundColor = new THREE.Color();
    const bounceColor = new THREE.Color();

    let effectiveLightDir: THREE.Vector3;
    let effectiveLightColor: THREE.Color;
    let effectiveLightIntensity: number;
    let hemiIntensity: number;
    let bounceIntensity: number;

    if (isNight) {
      // Starry Moonlit Night: deep velvety alpine indigo, crisp silver-blue moon & twilight rim
      // Calibrated for Stephen Hill ACES Filmic exposure (~1.5x) so midnight stays rich & atmospheric!
      const nightDepth = 1.0 - smoothstep(-0.22, 0.06, sunY);
      zenithColor.setRGB(0.024, 0.044, 0.115).lerp(new THREE.Color(0.014, 0.026, 0.078), nightDepth);
      horizonColor.setRGB(0.095, 0.150, 0.260).lerp(new THREE.Color(0.052, 0.088, 0.172), nightDepth);
      twilightColor.setRGB(0.24, 0.19, 0.34).lerp(new THREE.Color(0.11, 0.16, 0.28), nightDepth);
      sunFogColor.setRGB(0.22, 0.30, 0.46);
      hemiSkyColor.setRGB(0.16, 0.25, 0.42);
      hemiGroundColor.setRGB(0.052, 0.072, 0.102);
      bounceColor.setRGB(0.18, 0.27, 0.44);

      effectiveLightDir = moonDir.clone();
      effectiveLightColor = new THREE.Color(0.64, 0.78, 1.0);
      effectiveLightIntensity = clamp((0.56 + 0.16 * clearFactor) * (1.0 - atmo.cloudCover * 0.52), 0.24, 0.78);
      hemiIntensity = clamp(0.54 + 0.16 * clearFactor, 0.38, 0.76);
      bounceIntensity = clamp(0.26 + 0.12 * clearFactor, 0.16, 0.42);
    } else if (isDawn) {
      // Dawn: delicate alpine rose-gold horizon, soft lavender-violet mid-sky, crisp early azure zenith
      const p = smoothstep(-0.04, 0.28, sunY);
      zenithColor.setRGB(0.09, 0.18, 0.38).lerp(new THREE.Color(0.14, 0.34, 0.64), p);
      horizonColor.setRGB(0.94, 0.56, 0.42).lerp(new THREE.Color(0.86, 0.72, 0.64), p);
      twilightColor.setRGB(0.98, 0.48, 0.36);
      sunFogColor.setRGB(1.0, 0.72, 0.50);
      hemiSkyColor.setRGB(0.46, 0.54, 0.74).lerp(new THREE.Color(0.58, 0.72, 0.86), p);
      hemiGroundColor.setRGB(0.20, 0.19, 0.17);
      bounceColor.setRGB(0.88, 0.62, 0.48);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      effectiveLightIntensity = clamp(atmo.sunIntensity * 2.1 * (0.4 + 0.6 * clearFactor), 0.4, 2.9);
      hemiIntensity = clamp(0.62 + p * 0.35, 0.5, 1.05);
      bounceIntensity = 0.46;
    } else if (isDusk) {
      // Dusk: rich crimson-magenta twilight band melting into deep alpine indigo zenith
      const p = smoothstep(-0.14, 0.14, sunY);
      zenithColor.setRGB(0.05, 0.09, 0.22).lerp(new THREE.Color(0.12, 0.22, 0.44), p);
      horizonColor.setRGB(0.56, 0.24, 0.28).lerp(new THREE.Color(0.92, 0.46, 0.34), p);
      twilightColor.setRGB(0.96, 0.36, 0.28);
      sunFogColor.setRGB(0.95, 0.54, 0.42);
      hemiSkyColor.setRGB(0.32, 0.34, 0.54).lerp(new THREE.Color(0.54, 0.54, 0.72), p);
      hemiGroundColor.setRGB(0.14, 0.12, 0.15);
      bounceColor.setRGB(0.78, 0.42, 0.46);

      // Smoothly transition directional light from low sun to emerging moon as dusk deepens
      const moonBlend = smoothstep(0.05, -0.06, sunY);
      effectiveLightDir = sunDir.clone().lerp(moonDir, moonBlend).normalize();
      effectiveLightColor = new THREE.Color(
        lerp(atmo.sunColor[0], 0.62, moonBlend),
        lerp(atmo.sunColor[1], 0.76, moonBlend),
        lerp(atmo.sunColor[2], 0.98, moonBlend)
      );
      effectiveLightIntensity = clamp(lerp(atmo.sunIntensity * 1.85, 0.38, moonBlend) * (0.4 + 0.6 * clearFactor), 0.28, 2.4);
      hemiIntensity = clamp(lerp(0.66, 0.48, moonBlend), 0.4, 0.85);
      bounceIntensity = lerp(0.42, 0.22, moonBlend);
    } else if (isGoldenHour) {
      // Golden Hour: breathtaking molten amber-gold & apricot horizon, deep alpine cobalt overhead
      const p = smoothstep(0.03, 0.28, sunY);
      zenithColor.setRGB(0.13, 0.24, 0.48).lerp(new THREE.Color(0.16, 0.34, 0.62), p);
      horizonColor.setRGB(0.98, 0.58, 0.26).lerp(new THREE.Color(0.95, 0.74, 0.48), p);
      twilightColor.setRGB(1.0, 0.52, 0.22);
      sunFogColor.setRGB(1.0, 0.74, 0.42);
      hemiSkyColor.setRGB(0.52, 0.56, 0.74);
      hemiGroundColor.setRGB(0.30, 0.22, 0.14);
      bounceColor.setRGB(1.0, 0.64, 0.36);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      effectiveLightIntensity = clamp(atmo.sunIntensity * 2.35 * (0.36 + 0.64 * clearFactor), 0.55, 3.2);
      hemiIntensity = clamp(0.72 + 0.28 * clearFactor, 0.5, 1.1);
      bounceIntensity = clamp(0.68 * clearFactor + 0.16, 0.25, 0.85);
    } else {
      // Morning & Alpine Noon: vivid cerulean zenith fading to luminous pale sky horizon
      const highSun = smoothstep(0.22, 0.88, sunY);
      zenithColor.setRGB(0.11, 0.31, 0.64).lerp(new THREE.Color(0.08, 0.27, 0.64), highSun);
      horizonColor.setRGB(0.68, 0.80, 0.90).lerp(new THREE.Color(0.76, 0.87, 0.95), highSun);
      twilightColor.setRGB(0.92, 0.72, 0.58);
      sunFogColor.setRGB(1.0, 0.91, 0.78);
      hemiSkyColor.setRGB(0.58, 0.75, 0.94);
      hemiGroundColor.setRGB(0.24, 0.29, 0.19);
      bounceColor.setRGB(0.74, 0.84, 0.96);

      // Overcast / Rain / Storm desaturates and cools the sky palette naturally!
      const overcastAmt = smoothstep(0.45, 0.92, atmo.cloudCover + atmo.rainIntensity * 0.35);
      const overcastZenith = new THREE.Color(0.24, 0.29, 0.36);
      const overcastHorizon = new THREE.Color(0.46, 0.51, 0.57);
      zenithColor.lerp(overcastZenith, overcastAmt * 0.78);
      horizonColor.lerp(overcastHorizon, overcastAmt * 0.74);
      hemiSkyColor.lerp(new THREE.Color(0.48, 0.54, 0.62), overcastAmt * 0.7);
      hemiGroundColor.lerp(new THREE.Color(0.18, 0.21, 0.18), overcastAmt * 0.6);
      bounceColor.lerp(new THREE.Color(0.56, 0.63, 0.72), overcastAmt * 0.65);

      effectiveLightDir = sunDir.clone();
      effectiveLightColor = new THREE.Color(
        clamp(atmo.sunColor[0], 0, 1),
        clamp(atmo.sunColor[1], 0, 1),
        clamp(atmo.sunColor[2], 0, 1)
      );
      // Keep a crisp directional key even under heavy rain/cloud so alpine terrain retains rich form & shadows
      const baseSunMult = isMorningRise ? 2.45 : 2.65;
      effectiveLightIntensity = clamp(
        atmo.sunIntensity * baseSunMult * (0.28 + 0.72 * clearFactor),
        0.35,
        3.4
      );
      hemiIntensity = clamp(0.76 + 0.28 * clearFactor, 0.55, 1.22);
      bounceIntensity = clamp(0.38 + 0.28 * clearFactor, 0.22, 0.68);
    }

    // Gentle misty whitening of horizon band during Misty weather
    if (atmo.weather === 'misty' && !isNight) {
      horizonColor.lerp(new THREE.Color(0.82, 0.87, 0.90), 0.52);
      zenithColor.lerp(new THREE.Color(0.46, 0.56, 0.66), 0.35);
      hemiSkyColor.lerp(new THREE.Color(0.74, 0.80, 0.86), 0.45);
      hemiIntensity *= 1.08;
    }

    return {
      zenithColor,
      horizonColor,
      twilightColor,
      sunFogColor,
      hemiSkyColor,
      hemiGroundColor,
      bounceColor,
      moonDir,
      effectiveLightDir,
      effectiveLightColor,
      effectiveLightIntensity,
      hemiIntensity,
      bounceIntensity,
      mistFactor,
    };
  }

  /**
   * Tightly fitted, texel-snapped PCFSoftShadowMap DirectionalLight around playerPos.
   * Eliminates shadow shimmering/crawling during movement while keeping crisp tree/stone shadows!
   */
  private updateDirectionalShadowLight(
    atmo: AtmosphereState,
    playerPos: Vec3,
    palette: SkyLightingPalette,
    smoothRate: number,
    quality: QualityPreset
  ): void {
    const dir = palette.effectiveLightDir;
    // Prevent light from ever dropping below horizon line so shadow camera stays upright & stable
    const safeY = Math.max(dir.y, 0.14);
    this._lightDir.set(dir.x, safeY, dir.z).normalize();

    // Resize shadow map cleanly when quality preset changes
    const desiredMapSize = quality === 'balanced' ? 1024 : 2048;
    if (this.sunLight.shadow.mapSize.x !== desiredMapSize) {
      this.sunLight.shadow.mapSize.set(desiredMapSize, desiredMapSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }

    // Tightly fit ortho shadow frustum around player
    const frustumRadius = quality === 'ultra' ? 78 : quality === 'high' ? 64 : 48;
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

    // Texel-snapped focus center around player (slightly ahead along horizontal plane)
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
    this.sunLight.position
      .copy(this._snappedFocus)
      .addScaledVector(this._lightDir, 115);
    this.sunLight.target.updateMatrixWorld();
    this.sunLight.updateMatrixWorld();

    // Smooth light color & intensity
    this.sunLight.color.lerp(palette.effectiveLightColor, smoothRate);
    this.sunLight.intensity = lerp(
      this.sunLight.intensity,
      palette.effectiveLightIntensity,
      smoothRate
    );

    // Soften shadows subtly on overcast/misty/storm days
    this.sunLight.shadow.radius = lerp(3.2, 1.8, clamp(1.0 - atmo.cloudCover * 0.7, 0, 1));
  }

  private readonly _lightDir = new THREE.Vector3();

  private createDefaultPalette(): SkyLightingPalette {
    return {
      zenithColor: new THREE.Color(0.11, 0.31, 0.62),
      horizonColor: new THREE.Color(0.66, 0.78, 0.89),
      twilightColor: new THREE.Color(0.92, 0.52, 0.32),
      sunFogColor: new THREE.Color(0.95, 0.86, 0.72),
      hemiSkyColor: new THREE.Color(0.55, 0.72, 0.88),
      hemiGroundColor: new THREE.Color(0.24, 0.27, 0.18),
      bounceColor: new THREE.Color(0.74, 0.84, 0.96),
      moonDir: new THREE.Vector3(-0.4, 0.65, 0.6).normalize(),
      effectiveLightDir: new THREE.Vector3(0.45, 0.65, -0.6).normalize(),
      effectiveLightColor: new THREE.Color(1.0, 0.93, 0.82),
      effectiveLightIntensity: 2.4,
      hemiIntensity: 0.92,
      bounceIntensity: 0.45,
      mistFactor: 0.2,
    };
  }

  /**
   * Builds the custom GLSL Rayleigh + Mie atmospheric scattering sky dome with:
   * - Dawn, Morning, Noon, Golden Hour, Dusk & Starry Moonlit Night
   * - Crisp Sun disc + solar corona + twilight band
   * - Radiant Moon disc + lunar halo + twinkling stars + Milky Way galactic band
   * - Animated drifting sunlit FBM volumetric clouds with silver-lining forward scattering
   */
  private createSkyDome(): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
    const geo = new THREE.SphereGeometry(1000, 56, 36);

    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: false,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.6).normalize() },
        uMoonDir: { value: new THREE.Vector3(-0.4, 0.65, 0.6).normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.92, 0.78) },
        uSunElevation: { value: 0.6 },
        uIsNight: { value: 0.0 },
        uZenithColor: { value: new THREE.Color(0.11, 0.31, 0.62) },
        uHorizonColor: { value: new THREE.Color(0.66, 0.78, 0.89) },
        uTwilightColor: { value: new THREE.Color(0.92, 0.52, 0.32) },
        uSunFogColor: { value: new THREE.Color(0.95, 0.86, 0.72) },
        uFogColor: { value: new THREE.Color(0.68, 0.78, 0.86) },
        uFogDensity: { value: 0.0034 },
        uCloudCover: { value: 0.24 },
        uRainIntensity: { value: 0.0 },
        uMistFactor: { value: 0.2 },
        uWindDir: { value: new THREE.Vector2(0.7, -0.7) },
        uWindSpeed: { value: 0.35 },
        uIsStorm: { value: 0.0 },
        uIsUnderwater: { value: 0.0 },
        uDayCount: { value: 1 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vSkyDir;

        void main() {
          // Infinite parallax-free sky dome that stays centered on BOTH main camera & planar reflection camera!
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

        float skyHash3(vec3 p) {
          p = fract(p * vec3(443.897, 441.423, 437.195));
          p += dot(p, p.yzx + 19.19);
          return fract((p.x + p.y) * p.z);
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

        // Rayleigh scattering phase function
        float phaseRayleigh(float cosTheta) {
          return 0.75 * (1.0 + cosTheta * cosTheta);
        }

        // Henyey-Greenstein Mie forward-scattering phase function
        float phaseMie(float cosTheta, float g) {
          float g2 = g * g;
          float denom = max(1.0 + g2 - 2.0 * g * cosTheta, 0.001);
          return (1.0 - g2) / (4.0 * PI * pow(denom, 1.5));
        }

        // Crisp procedural alpine starfield with multi-magnitude tints & subtle twinkle
        vec3 renderStars(vec3 dir, float nightAmt) {
          if (nightAmt <= 0.01 || dir.y <= 0.01) return vec3(0.0);

          // Spherical mapping for seamless sky projection
          float az = atan(dir.z, dir.x);
          float el = asin(clamp(dir.y, -1.0, 1.0));
          vec2 sph = vec2(az * 0.15915494, el * 0.31830989);

          vec3 starAccum = vec3(0.0);

          // Two layered starfields (fine dense pinpoint alpine stars + brighter hero constellation stars)
          for (int layer = 0; layer < 2; layer++) {
            float grid = layer == 0 ? 320.0 : 175.0;
            vec2 p = sph * grid + float(layer) * vec2(37.3, 19.1);
            vec2 id = floor(p);
            vec2 gv = fract(p) - 0.5;

            float rnd = skyHash(id + float(layer) * 71.3);
            if (rnd > (layer == 0 ? 0.915 : 0.962)) {
              vec2 offset = (vec2(skyHash(id + 11.1), skyHash(id + 29.7)) - 0.5) * 0.52;
              float d = length(gv - offset);
              float bright = 1.0 - smoothstep(0.0, layer == 0 ? 0.135 : 0.175, d);
              float mag = smoothstep(layer == 0 ? 0.915 : 0.962, 1.0, rnd);
              float twinkle = 0.74 + 0.26 * sin(uTime * (2.4 + rnd * 4.5) + rnd * 62.8);

              // Subtle realistic stellar color temperature (blue-white, crisp white, warm amber)
              float temp = skyHash(id + 53.9);
              vec3 starTint = temp < 0.35
                ? vec3(0.76, 0.88, 1.0)
                : (temp > 0.78 ? vec3(1.0, 0.88, 0.72) : vec3(0.96, 0.97, 1.0));
              starAccum += starTint * bright * mag * twinkle * (layer == 0 ? 2.8 : 4.8);
            }
          }

          // Milky Way galactic band stretching diagonally across the alpine night sky!
          vec3 mwNormal = normalize(vec3(0.45, 0.58, -0.68));
          float mwLat = dot(dir, mwNormal);
          float band = exp(-mwLat * mwLat * 11.0);
          float mwDust = cloudFbm(dir.xz * 4.5 + dir.y * 3.2);
          float mwFine = cloudFbm(vec2(az * 4.0, el * 6.5));
          float dustLane = smoothstep(0.30, 0.56, mwDust);
          float milkyGlow = band * (0.45 + 0.55 * mwFine) * (0.35 + 0.65 * dustLane);
          vec3 milkyColor = mix(vec3(0.24, 0.34, 0.62), vec3(0.56, 0.48, 0.82), mwDust) * milkyGlow * 1.65;

          float horizonFade = smoothstep(0.03, 0.26, dir.y);
          return (starAccum + milkyColor) * nightAmt * horizonFade;
        }

        void main() {
          vec3 dir = normalize(vSkyDir);

          // Underwater fallback color (should rarely be visible through lake Snell's window, clean fallback if looking up outside lake)
          if (uIsUnderwater > 0.5) {
            gl_FragColor = vec4(0.025, 0.14, 0.18, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            return;
          }

          float dirY = max(dir.y, 0.0);
          float sunCos = dot(dir, normalize(uSunDir));
          float moonCos = dot(dir, normalize(uMoonDir));

          // Night factor & twilight band envelope
          float sunHeight = sin(uSunElevation);
          float nightFactor = clamp(uIsNight + (1.0 - smoothstep(-0.14, 0.04, sunHeight)), 0.0, 1.0);
          float twilightBand = exp(-abs(sunHeight - 0.01) * 8.5) * (1.0 - nightFactor * 0.55);

          // 1. Rayleigh + Mie Atmospheric Scattering Base Sky Gradient
          float elevCurve = pow(clamp(1.0 - dirY, 0.0, 1.0), mix(2.6, 4.2, uMistFactor));
          vec3 skyCol = mix(uZenithColor, uHorizonColor, elevCurve);

          // Physical Rayleigh scattering directional brightening
          float rPhase = phaseRayleigh(sunCos);
          vec3 rayleighScatter = uSunColor * (rPhase - 0.75) * (1.0 - nightFactor) * 0.12 * (1.0 - uCloudCover * 0.55);
          skyCol += max(rayleighScatter, vec3(0.0)) * smoothstep(0.0, 0.15, dirY);

          // Atmospheric Mie forward-scattering glow around sun (warm apricot-gold at Dawn/Golden Hour!)
          float mieBroad = phaseMie(sunCos, 0.72);
          float mieTight = phaseMie(sunCos, 0.94);
          float sunVis = clamp(1.0 - uCloudCover * 0.78 - uRainIntensity * 0.72, 0.05, 1.0);
          vec3 mieGlow = uSunColor * (mieBroad * 0.28 + mieTight * 0.55) * (1.0 - nightFactor) * sunVis;
          skyCol += mieGlow;

          // Twilight coral/violet horizon band concentrated near sun azimuth at Dawn & Dusk!
          float sunAzAlign = pow(clamp(sunCos * 0.5 + 0.5, 0.0, 1.0), 2.4);
          float twilightHoriz = exp(-dirY * 6.5) * twilightBand;
          skyCol = mix(skyCol, uTwilightColor, clamp(twilightHoriz * (0.45 + 0.55 * sunAzAlign) * 0.78, 0.0, 0.85));

          // Horizon mist / alpine valley haze band (smoothly blends mountains into atmosphere!)
          float horizonMist = exp(-dirY * mix(9.5, 4.2, clamp(uMistFactor + uRainIntensity * 0.35, 0.0, 1.0)));
          vec3 mistTint = mix(uFogColor, uSunFogColor, pow(max(sunCos, 0.0), 3.0) * (1.0 - nightFactor));
          skyCol = mix(skyCol, mistTint, clamp(horizonMist * (0.42 + uMistFactor * 0.45), 0.0, 0.92));

          // Below-horizon dark alpine ground haze fallback (zero bright seams below distant mountains!)
          if (dir.y < 0.0) {
            float downFade = 1.0 - smoothstep(-0.18, 0.0, dir.y);
            skyCol = mix(skyCol, mix(uFogColor * 0.55, uZenithColor * 0.35, nightFactor), downFade);
          }

          // 2. Crisp Sun Disc & Warm Corona (HDR bright for volumetric god rays!)
          float sunDisc = smoothstep(0.99915, 0.99972, sunCos);
          float sunCorona = pow(max(sunCos, 0.0), 110.0) * 0.95 + pow(max(sunCos, 0.0), 16.0) * 0.22;
          float aboveHorizonSun = smoothstep(-0.06, 0.02, dir.y);
          vec3 sunDiscCol = mix(uSunColor, vec3(1.0, 0.98, 0.94), 0.35) * (sunDisc * 11.0 + sunCorona * 1.4);
          skyCol += sunDiscCol * (1.0 - nightFactor) * sunVis * aboveHorizonSun;

          // 3. Starry Moonlit Night: Radiant Moon Disc + Lunar Halo + Twinkling Stars + Milky Way!
          if (nightFactor > 0.02) {
            float moonDisc = smoothstep(0.99915, 0.99962, moonCos);
            float moonHalo = pow(max(moonCos, 0.0), 42.0) * 0.52 + pow(max(moonCos, 0.0), 7.0) * 0.14;
            // Subtle lunar maria surface texture inside moon disc
            vec3 moonRight = normalize(cross(vec3(0.0, 1.0, 0.0), uMoonDir));
            vec3 moonUp = cross(uMoonDir, moonRight);
            vec2 moonUv = vec2(dot(dir - uMoonDir, moonRight), dot(dir - uMoonDir, moonUp)) * 55.0;
            float moonMaria = 0.84 + 0.16 * skyNoise(moonUv * 2.4 + vec2(4.1, 1.7));
            vec3 moonCol = vec3(0.86, 0.92, 1.0) * (moonDisc * 5.2 * moonMaria + moonHalo * 0.9);
            float moonCloudVis = clamp(1.0 - uCloudCover * 0.72 - uRainIntensity * 0.78, 0.05, 1.0);
            skyCol += moonCol * nightFactor * moonCloudVis * smoothstep(-0.02, 0.08, dir.y);

            // Stars & Milky Way (hidden gracefully behind dense storm clouds)
            float starVis = nightFactor * clamp(1.0 - uCloudCover * 0.88 - uRainIntensity * 0.9, 0.0, 1.0);
            skyCol += renderStars(dir, starVis);
          }

          // 4. Animated Drifting Sunlit FBM Volumetric Clouds with Silver-Lining Forward Scattering!
          if (dir.y > 0.012) {
            vec2 windOffset = uWindDir * (uTime * (0.012 + uWindSpeed * 0.032));
            float invY = 1.0 / (dir.y + 0.19);

            // Layer A: High wispy alpine cirrus veil
            vec2 cirrusUv = dir.xz * invY * 0.72 + windOffset * 1.35 + vec2(3.1, -1.7);
            float cirrus = cloudFbm(cirrusUv * vec2(0.75, 1.85));
            float cirrusMask = smoothstep(0.54, 0.84, cirrus) * smoothstep(0.03, 0.24, dir.y) * (0.42 + 0.35 * uCloudCover);
            vec3 cirrusCol = mix(uHorizonColor * 1.15, uSunColor * 1.1, pow(max(sunCos, 0.0), 3.0) * (1.0 - nightFactor) * sunVis);
            cirrusCol = mix(cirrusCol, vec3(0.14, 0.18, 0.28), nightFactor);
            skyCol = mix(skyCol, cirrusCol, cirrusMask * (1.0 - uRainIntensity * 0.55) * 0.55);

            // Layer B: Volumetric cumulus / stratocumulus alpine cloud dome with self-shadowing & silver lining!
            vec2 cloudUv = dir.xz * invY * 0.92 + windOffset;
            // Subtle domain warp for organic billowing cloud forms
            float warp = cloudFbm(cloudUv * 0.55 + vec2(5.2, -3.4));
            vec2 warpedUv = cloudUv + (warp - 0.5) * 0.55;
            float rawDensity = cloudFbm(warpedUv * 1.12);
            float detailD = cloudFbm(warpedUv * 2.55 - windOffset * 0.6);
            float cloudShape = rawDensity * 0.76 + detailD * 0.24;

            // Map uCloudCover (0..1) smoothly to cloud density threshold
            float threshold = mix(0.74, 0.22, pow(clamp(uCloudCover, 0.0, 1.0), 0.85));
            float cloudMask = smoothstep(threshold, threshold + 0.26, cloudShape);
            float horizonCloudFade = smoothstep(0.015, 0.16, dir.y);
            cloudMask *= horizonCloudFade;

            if (cloudMask > 0.004) {
              // Sample shifted toward sun direction to compute volumetric optical self-shadowing!
              vec2 sunShift = normalize(uSunDir.xz + vec2(0.001, 0.001)) * 0.14;
              float densTowardSun = cloudFbm((warpedUv + sunShift) * 1.12) * 0.76 + detailD * 0.24;
              float selfShadow = smoothstep(-0.08, 0.18, cloudShape - densTowardSun + 0.04);
              float edgeThin = smoothstep(0.0, 0.35, cloudShape - threshold);

              // Cloud base & sunlit coloration
              float goldenTint = clamp(twilightBand * 1.15 + (1.0 - smoothstep(0.15, 0.45, sunHeight)) * (1.0 - nightFactor), 0.0, 1.0);
              vec3 cloudShadowDay = mix(vec3(0.36, 0.44, 0.56), vec3(0.46, 0.30, 0.26), goldenTint);
              vec3 cloudLitDay    = mix(vec3(1.05, 1.02, 0.98), vec3(1.28, 0.76, 0.44), goldenTint);

              // Rain & Storm dramatically darken cloud undersides into heavy wet alpine slate-indigo
              float stormDark = clamp(uRainIntensity * 0.75 + uIsStorm * 0.25, 0.0, 1.0);
              cloudShadowDay = mix(cloudShadowDay, vec3(0.16, 0.19, 0.24), stormDark * 0.82);
              cloudLitDay    = mix(cloudLitDay, vec3(0.58, 0.63, 0.69), stormDark * 0.72);

              // Moonlit night clouds: deep slate-indigo with silver lunar rim lighting
              vec3 cloudShadowNight = vec3(0.035, 0.048, 0.085);
              vec3 cloudLitNight    = vec3(0.24, 0.31, 0.46);
              vec3 cloudShadow = mix(cloudShadowDay, cloudShadowNight, nightFactor);
              vec3 cloudLit    = mix(cloudLitDay, cloudLitNight, nightFactor);

              // Silver-lining forward scattering when looking toward sun (or moon at night) near thin cloud edges!
              float forwardScatter = pow(max(mix(sunCos, moonCos, nightFactor), 0.0), 6.0);
              float silverLining = forwardScatter * (1.0 - edgeThin * 0.55) * (1.0 - stormDark * 0.65);
              vec3 silverTint = mix(uSunColor * 1.95, vec3(0.75, 0.86, 1.15), nightFactor);

              vec3 cloudCol = mix(cloudLit, cloudShadow, clamp(selfShadow * 0.75 + edgeThin * 0.25, 0.0, 1.0));
              cloudCol += silverTint * silverLining * (0.45 + 0.55 * (1.0 - selfShadow));

              // Dramatic subtle in-cloud sheet lightning flash during alpine thunderstorms!
              if (uIsStorm > 0.5) {
                float cycle = floor(uTime * 0.28);
                float flashT = fract(uTime * 0.28);
                float hasFlash = step(0.74, skyHash(vec2(cycle, uDayCount * 3.1)));
                float p1 = exp(-pow((flashT - 0.18) * 42.0, 2.0));
                float p2 = exp(-pow((flashT - 0.28) * 34.0, 2.0)) * 0.7;
                float flash = hasFlash * (p1 + p2);
                cloudCol += vec3(0.75, 0.85, 1.15) * flash * 1.45;
              }

              // Soften cloud bottom into horizon mist
              cloudCol = mix(uHorizonColor, cloudCol, smoothstep(0.02, 0.24, dir.y));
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

/** Helper for preset label reference if needed externally */
export function timeOfDayFromHours(hours: number): TimeOfDayPreset {
  const h = ((hours % 24) + 24) % 24;
  if (h >= 4.8 && h < 7.4) return 'dawn';
  if (h >= 7.4 && h < 11.3) return 'morning';
  if (h >= 11.3 && h < 15.8) return 'noon';
  if (h >= 15.8 && h < 18.2) return 'golden_hour';
  if (h >= 18.2 && h < 20.4) return 'dusk';
  return 'night';
}
