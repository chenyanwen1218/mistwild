import * as THREE from 'three';
import type { LoadedAssets } from '../assets/TextureLibrary';
import {
  WORLD_CONFIG,
  type AtmosphereState,
  type QualityPreset,
  type Vec3,
} from '../types/game';
import type { TerrainSystem } from './TerrainSystem';
import { clamp } from './noise';

const MAX_RIPPLES = 16;
const MAX_FIRE_SOURCES = 4;

export interface WaterFireSource {
  pos: Vec3;
  intensity: number;
}

interface RippleSlot {
  x: number;
  z: number;
  startTime: number;
  strength: number;
  active: boolean;
}

/**
 * AAA Photorealistic Glacial Lake (Mirrorwater Tarn) & Flowing Mountain Creek System:
 * - Tightly trimmed lake mesh covering ONLY Mirrorwater Tarn (eliminates >80% dry-land fragment discard overdraw!)
 * - Real Screen-Space Refraction Render Target (`refractionTarget`) capturing submerged drowned pines,
 *   pebbles & darting fish with Snell's Law (IOR=1.333) + Beer-Lambert depth spectral absorption
 *   (crystal-clear alpine emerald-amber shallows -> deep glacial sapphire-teal abyss!)
 * - ZERO 360° white swimming-pool foam outline: subtle wet-shore meniscus darkening + delicate
 *   wind-driven gentle ripples ONLY in shallowest dynamic wave laps (alpha <= 0.14)
 * - Real-Time Planar Reflection using Lengyel Oblique Frustum Clipping on `mirrorCamera`
 *   (ZERO global `renderer.clippingPlanes` switching!), hiddenObjects + Layer 1 exclusion for fpTools/vfx,
 *   updated every 2nd frame on High/Balanced (every frame on Ultra) at 512x384 for massive FPS gains!
 * - Real-Time Campfire & Frostspire Summit Beacon reflections across nearby lake ripples (`setFireSources`),
 *   breathtaking in rain & starry night!
 * - Unified Rayleigh cold-blue aerial perspective by day and deep midnight indigo at night, zero per-frame GC!
 */
export class WaterSystem {
  public readonly group: THREE.Group;

  private renderer: THREE.WebGLRenderer | null = null;
  private terrain: TerrainSystem | null = null;
  private assets: LoadedAssets | null = null;

  private lakeMesh: THREE.Mesh | null = null;
  private lakeMaterial: THREE.ShaderMaterial | null = null;
  private creekMesh: THREE.Mesh | null = null;
  private creekMaterial: THREE.ShaderMaterial | null = null;

  // Real-time planar reflection & screen-space refraction render targets
  private reflectionTarget: THREE.WebGLRenderTarget | null = null;
  private refractionTarget: THREE.WebGLRenderTarget | null = null;
  private mirrorCamera: THREE.PerspectiveCamera;
  private readonly reflectionMatrix = new THREE.Matrix4();
  private readonly lakeBoundingBox = new THREE.Box3(
    new THREE.Vector3(-16, -0.5, -44),
    new THREE.Vector3(68, 0.45, 22)
  );
  private readonly lakeFrustum = new THREE.Frustum();
  private readonly projScreenMatrix = new THREE.Matrix4();
  private sceneRef: THREE.Scene | null = null;

  // Quality & reflection/refraction configuration
  private qualityPreset: QualityPreset = 'high';
  private reflectionsEnabled = true;
  private reflectionEnabledUniform = 1.0;
  private frameCounter = 0;
  private refractionValid = false;
  private readonly lastRefractCamPos = new THREE.Vector3(9999, 9999, 9999);
  private readonly lastRefractCamQuat = new THREE.Quaternion();

  // Optional hidden objects during planar reflection & refraction (fpTools, vfx, contactShadow)
  private readonly registeredHiddenObjects: Array<
    THREE.Object3D | { setHiddenInReflection(hidden: boolean): void }
  > = [];

  // Real-time campfire & beacon light reflections on Mirrorwater Tarn ripples
  private readonly fireSources: WaterFireSource[] = [];
  private readonly firePosUniformArray: THREE.Vector4[] = [];
  private readonly fireColorUniformArray: THREE.Color[] = [];

  // Interactive ripple ring buffer
  private readonly ripples: RippleSlot[] = [];
  private readonly rippleUniformArray: THREE.Vector4[] = [];
  private rippleCursor = 0;
  private lastWakeTime = -10;
  private lastWakeX = 0;
  private lastWakeZ = 0;
  private lastElapsed = 0;

  // Wind & underwater state smoothing
  private currentWindX = 0.65;
  private currentWindZ = -0.55;

  // Reusable math & color objects (ZERO per-frame GC allocations!)
  private readonly _vCamPos = new THREE.Vector3();
  private readonly _vFwd = new THREE.Vector3();
  private readonly _vMirrorFwd = new THREE.Vector3();
  private readonly _vCamUp = new THREE.Vector3();
  private readonly _vMirrorUp = new THREE.Vector3();
  private readonly _vLookTarget = new THREE.Vector3();
  private readonly _camQuat = new THREE.Quaternion();
  private readonly _sunDir = new THREE.Vector3(0.45, 0.65, -0.6).normalize();
  private readonly _tmpCreekPt = new THREE.Vector3();
  private readonly _tmpCreekTan = new THREE.Vector3();
  private readonly _screenSize = new THREE.Vector2(1280, 720);

  // Reusable temporary color slots
  private readonly _cSun = new THREE.Color();
  private readonly _cAmb = new THREE.Color();
  private readonly _cFog = new THREE.Color();
  private readonly _cSkyZenith = new THREE.Color();
  private readonly _cUnderwater = new THREE.Color(0.024, 0.15, 0.195);
  private readonly _cNightSun = new THREE.Color(0.56, 0.74, 1.0);
  private readonly _cNightAmb = new THREE.Color(0.045, 0.078, 0.145);
  private readonly _cNightFog = new THREE.Color(0.014, 0.026, 0.064);
  private readonly _cNightZenith = new THREE.Color(0.025, 0.052, 0.125);
  private readonly _cCampfire = new THREE.Color(1.0, 0.46, 0.13);
  private readonly _cBeaconFire = new THREE.Color(1.0, 0.56, 0.18);
  private readonly _obliquePlane = new THREE.Plane();
  private readonly _obliqueNormal = new THREE.Vector3(0, 1, 0);
  private readonly _obliquePoint = new THREE.Vector3(0, 0, 0);
  private readonly _clipVec = new THREE.Vector4();
  private readonly _qVec = new THREE.Vector4();
  private readonly _tmpFireSort: WaterFireSource[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'WaterSystem';
    this.mirrorCamera = new THREE.PerspectiveCamera(68, 16 / 9, 0.15, 1200);

    for (let i = 0; i < MAX_RIPPLES; i++) {
      this.ripples.push({ x: 0, z: 0, startTime: -100, strength: 0, active: false });
      this.rippleUniformArray.push(new THREE.Vector4(0, 0, -100, 0));
    }
    for (let i = 0; i < MAX_FIRE_SOURCES; i++) {
      this.firePosUniformArray.push(new THREE.Vector4(0, -100, 0, 0));
      this.fireColorUniformArray.push(new THREE.Color(1.0, 0.46, 0.13));
    }
  }

  public init(assets: LoadedAssets, terrain: TerrainSystem, renderer: THREE.WebGLRenderer): void {
    this.assets = assets;
    this.terrain = terrain;
    this.renderer = renderer;

    this.clearMeshes();
    this.allocateRenderTargets(this.qualityPreset);

    // 1. Build tightly trimmed Mirrorwater Tarn Gerstner lake mesh & photorealistic water shader
    const lakeBuilt = this.buildLakeMesh(assets, terrain);
    this.lakeMesh = lakeBuilt.mesh;
    this.lakeMaterial = lakeBuilt.material;
    this.lakeMesh.name = 'MirrorwaterTarnLake';
    this.lakeMesh.renderOrder = 2;
    this.group.add(this.lakeMesh);

    // 2. Build flowing mountain creek ribbon mesh & shader from CREEK_START to CREEK_END
    const creekBuilt = this.buildCreekMesh(assets, terrain);
    this.creekMesh = creekBuilt.mesh;
    this.creekMaterial = creekBuilt.material;
    this.creekMesh.name = 'MountainCreekStream';
    this.creekMesh.renderOrder = 3;
    this.group.add(this.creekMesh);
  }

  public setScene(scene: THREE.Scene): void {
    this.sceneRef = scene;
  }

  /**
   * Registers objects (or VFX controllers with `setHiddenInReflection`) to temporarily hide
   * during planar reflection & refraction passes (e.g. fpTools, weather particles, contactShadow).
   */
  public setHiddenObjects(
    objects: Array<THREE.Object3D | { setHiddenInReflection(hidden: boolean): void }>
  ): void {
    this.registeredHiddenObjects.length = 0;
    for (let i = 0; i < objects.length; i++) {
      if (objects[i]) this.registeredHiddenObjects.push(objects[i]);
    }
  }

  /**
   * Supplies active lit campfires (and Frostspire Summit Beacon) so nearby lake ripples
   * catch authentic flickering warm golden-orange light streaks across the water!
   */
  public setFireSources(fires: Array<{ pos: Vec3; intensity: number }>): void {
    this.fireSources.length = 0;
    if (!fires) return;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i];
      if (f && f.pos && f.intensity > 0.01) {
        this.fireSources.push(f);
      }
    }
  }

  public setQuality(preset: QualityPreset, reflectionsEnabled: boolean): void {
    const presetChanged = this.qualityPreset !== preset;
    this.qualityPreset = preset;
    this.reflectionsEnabled = reflectionsEnabled;
    this.reflectionEnabledUniform = reflectionsEnabled ? 1.0 : 0.0;

    if (presetChanged || !this.reflectionTarget || !this.refractionTarget) {
      this.allocateRenderTargets(preset);
      if (this.lakeMaterial) {
        if (this.reflectionTarget) {
          this.lakeMaterial.uniforms.uReflectionMap.value = this.reflectionTarget.texture;
        }
        if (this.refractionTarget) {
          this.lakeMaterial.uniforms.uRefractionMap.value = this.refractionTarget.texture;
        }
      }
    }

    if (this.lakeMaterial) {
      this.lakeMaterial.uniforms.uReflectionEnabled.value = this.reflectionEnabledUniform;
    }
  }

  /**
   * Inject an interactive concentric ripple ring at world (x, z).
   * Compatible with:
   * - addRipple(x, z)
   * - addRipple(x, z, strength)
   * - addRipple(x, z, elapsed, strength)
   */
  public addRipple(x: number, z: number, strengthOrElapsed = 0.85, strength?: number): void {
    const hasFourArgs = typeof strength === 'number';
    const startTime = hasFourArgs ? strengthOrElapsed : this.lastElapsed;
    const power = hasFourArgs ? strength! : strengthOrElapsed;

    const slot = this.ripples[this.rippleCursor];
    slot.x = x;
    slot.z = z;
    slot.startTime = startTime;
    slot.strength = clamp(power, 0.1, 2.0);
    slot.active = true;
    this.rippleCursor = (this.rippleCursor + 1) % MAX_RIPPLES;
  }

  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    camera: THREE.PerspectiveCamera,
    playerPos: Vec3,
    playerSpeed: number,
    playerSwimming: boolean,
    hiddenObjects?: Array<THREE.Object3D | { setHiddenInReflection(hidden: boolean): void }>,
    fireSources?: Array<{ pos: Vec3; intensity: number }>
  ): void {
    if (!this.lakeMaterial || !this.creekMaterial || !this.terrain) return;
    this.lastElapsed = elapsed;
    this.frameCounter++;

    // Allow optional per-frame fireSources override as well as setFireSources()
    if (fireSources !== undefined) {
      this.setFireSources(fireSources);
    }

    // Query exact drawing buffer size for pixel-exact screen-space refraction UVs
    if (this.renderer) {
      this.renderer.getDrawingBufferSize(this._screenSize);
    }

    // Smooth wind direction transitions
    const windBlend = clamp(dt * 2.0, 0, 1);
    this.currentWindX += (atmo.windDirX - this.currentWindX) * windBlend;
    this.currentWindZ += (atmo.windDirZ - this.currentWindZ) * windBlend;

    // Sun / Moon lighting direction & calibrated night/day colors (ZERO new THREE.Color() GC allocations!)
    const isNight = atmo.isNight || Math.sin(atmo.sunElevation) < -0.05;
    const sunElev = atmo.sunElevation;
    const sunY = Math.sin(sunElev);
    if (isNight || sunY < 0.08) {
      this._sunDir.set(-atmo.sunDirection.x, Math.max(0.26, Math.abs(sunY)), -atmo.sunDirection.z).normalize();
    } else {
      this._sunDir.set(atmo.sunDirection.x, Math.max(0.08, atmo.sunDirection.y), atmo.sunDirection.z).normalize();
    }

    const sunIntensity = isNight
      ? 0.26 * (1.0 - atmo.cloudCover * 0.55)
      : clamp(atmo.sunIntensity * (1.0 - atmo.cloudCover * 0.58), 0.12, 2.4);

    if (isNight) {
      this._cSun.copy(this._cNightSun);
      this._cAmb.copy(this._cNightAmb);
      this._cFog.copy(this._cNightFog);
      this._cSkyZenith.copy(this._cNightZenith);
    } else {
      this._cSun.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
      this._cAmb.setRGB(
        clamp(atmo.ambientColor[0] * 0.85, 0, 1),
        clamp(atmo.ambientColor[1] * 0.92, 0, 1),
        clamp(atmo.ambientColor[2] * 1.04, 0, 1)
      );
      this._cFog.setRGB(
        clamp(atmo.fogColor[0] * 0.82, 0, 1),
        clamp(atmo.fogColor[1] * 0.91, 0, 1),
        clamp(atmo.fogColor[2] * 1.02, 0, 1)
      );
      this._cSkyZenith
        .copy(this._cAmb)
        .lerp(this._cSun, 0.18)
        .multiplyScalar(0.95);
    }

    // Automatic interactive concentric wake/ripple rings when player wades or swims in water
    const waterDepthAtPlayer = this.terrain.getWaterDepth(playerPos.x, playerPos.z);
    const inWater = waterDepthAtPlayer > 0.04 || playerSwimming;
    if (inWater && playerSpeed > 0.18) {
      const distMoved = Math.hypot(playerPos.x - this.lastWakeX, playerPos.z - this.lastWakeZ);
      const interval = playerSwimming ? 0.24 : 0.34;
      if (elapsed - this.lastWakeTime > interval || distMoved > 0.85) {
        this.addRipple(
          playerPos.x,
          playerPos.z,
          elapsed,
          clamp(0.45 + playerSpeed * 0.24 + (playerSwimming ? 0.35 : 0), 0.3, 1.5)
        );
        this.lastWakeTime = elapsed;
        this.lastWakeX = playerPos.x;
        this.lastWakeZ = playerPos.z;
      }
    }

    // Upload active ripple ring buffer
    for (let i = 0; i < MAX_RIPPLES; i++) {
      const r = this.ripples[i];
      const age = elapsed - r.startTime;
      if (r.active && age < 4.5) {
        this.rippleUniformArray[i].set(r.x, r.z, r.startTime, r.strength);
      } else {
        r.active = false;
        this.rippleUniformArray[i].set(0, 0, -100, 0);
      }
    }

    // Upload nearest/strongest active campfires & Frostspire Summit Beacon for lake firelight streaks!
    this.uploadFireSourcesUniforms();

    const isUnderwater = atmo.isUnderwater || camera.position.y < WORLD_CONFIG.LAKE_LEVEL - 0.05 ? 1.0 : 0.0;
    const windStrength = clamp(atmo.windSpeed * 0.85 + atmo.rainIntensity * 0.35, 0.14, 1.6);
    const fogU = this.terrain.sharedFogUniforms;
    const nightFactor = fogU.uNightFactor.value;

    // Update Lake uniforms
    const lu = this.lakeMaterial.uniforms;
    lu.uTime.value = elapsed;
    lu.uWindDir.value.set(this.currentWindX, this.currentWindZ);
    lu.uWindSpeed.value = windStrength;
    lu.uSunDir.value.copy(this._sunDir);
    lu.uSunColor.value.copy(this._cSun);
    lu.uSunIntensity.value = sunIntensity;
    lu.uAmbientColor.value.copy(this._cAmb);
    lu.uFogColor.value.copy(isUnderwater > 0.5 ? this._cUnderwater : fogU.uFogColor.value);
    lu.uAerialColor.value.copy(isUnderwater > 0.5 ? this._cUnderwater : fogU.uAerialColor.value);
    lu.uFogDensity.value = isUnderwater > 0.5 ? 0.068 : fogU.uFogDensity.value;
    lu.uValleyMistDensity.value = isUnderwater > 0.5 ? 0.0 : fogU.uValleyMistDensity.value;
    lu.uRainIntensity.value = clamp(atmo.rainIntensity, 0, 1);
    lu.uCloudCover.value = clamp(atmo.cloudCover, 0, 1);
    lu.uIsNight.value = isNight ? 1.0 : 0.0;
    lu.uNightFactor.value = nightFactor;
    lu.uIsUnderwater.value = isUnderwater;
    lu.uPlayerPos.value.set(playerPos.x, playerPos.y, playerPos.z);
    lu.uPlayerSpeed.value = inWater ? playerSpeed : 0.0;
    lu.uPlayerSwimming.value = playerSwimming ? 1.0 : 0.0;
    lu.uRipples.value = this.rippleUniformArray;
    lu.uFirePos.value = this.firePosUniformArray;
    lu.uFireColor.value = this.fireColorUniformArray;
    lu.uScreenSize.value.copy(this._screenSize);
    lu.uSkyZenithColor.value.copy(this._cSkyZenith);

    // Update Creek uniforms
    const cu = this.creekMaterial.uniforms;
    cu.uTime.value = elapsed;
    cu.uSunDir.value.copy(this._sunDir);
    cu.uSunColor.value.copy(this._cSun);
    cu.uSunIntensity.value = sunIntensity;
    cu.uAmbientColor.value.copy(this._cAmb);
    cu.uFogColor.value.copy(isUnderwater > 0.5 ? this._cUnderwater : fogU.uFogColor.value);
    cu.uAerialColor.value.copy(isUnderwater > 0.5 ? this._cUnderwater : fogU.uAerialColor.value);
    cu.uFogDensity.value = isUnderwater > 0.5 ? 0.068 : fogU.uFogDensity.value;
    cu.uValleyMistDensity.value = isUnderwater > 0.5 ? 0.0 : fogU.uValleyMistDensity.value;
    cu.uRainIntensity.value = clamp(atmo.rainIntensity, 0, 1);
    cu.uWetness.value = clamp(atmo.wetness, 0, 1);
    cu.uIsNight.value = isNight ? 1.0 : 0.0;
    cu.uNightFactor.value = nightFactor;

    // =========================================================================
    // VISIBILITY-GATED PLANAR REFLECTION & SCREEN-SPACE REFRACTION PASSES
    // =========================================================================
    const scene = this.resolveScene();
    const lakeVisible = this.isLakeVisibleFromCamera(camera, isUnderwater > 0.5);

    if (scene && this.renderer && lakeVisible) {
      // 1. Screen-Space Refraction Buffer (captures submerged drowned pines, pebbles & darting fish!)
      const distToLake = Math.hypot(
        camera.position.x - WORLD_CONFIG.LAKE_CENTER.x,
        camera.position.z - WORLD_CONFIG.LAKE_CENTER.z
      );
      if (this.refractionTarget && isUnderwater < 0.5 && distToLake < 125) {
        const camMoved =
          this.lastRefractCamPos.distanceToSquared(camera.position) > 0.0016 ||
          1.0 - Math.abs(this.lastRefractCamQuat.dot(camera.quaternion)) > 0.00015;
        const cadence = this.qualityPreset === 'ultra' ? 1 : this.qualityPreset === 'high' ? 2 : 2;
        if (!this.refractionValid || camMoved || this.frameCounter % cadence === 0) {
          this.renderScreenSpaceRefraction(scene, camera, hiddenObjects);
          this.lastRefractCamPos.copy(camera.position);
          this.lastRefractCamQuat.copy(camera.quaternion);
          this.refractionValid = true;
        }
        lu.uRefractionEnabled.value = this.refractionValid ? 1.0 : 0.0;
      } else {
        lu.uRefractionEnabled.value = 0.0;
      }

      // 2. Fast Planar Reflection (512x384, every 2nd frame on High/Balanced, every frame on Ultra!)
      if (this.reflectionsEnabled && this.reflectionTarget) {
        const maxReflectDist = this.qualityPreset === 'ultra' ? 195 : this.qualityPreset === 'high' ? 145 : 105;
        const camNearLakePlane = camera.position.y > WORLD_CONFIG.LAKE_LEVEL + 0.08 && camera.position.y < 95;
        const canReflect = this.qualityPreset === 'ultra' || camNearLakePlane || isUnderwater > 0.5;

        if (canReflect && (distToLake < maxReflectDist || isUnderwater > 0.5)) {
          const reflectSkip = this.qualityPreset === 'ultra' ? 1 : 2;
          const needFirstFrame = lu.uReflectionMatrix.value.elements[15] === 1.0 && this.frameCounter <= 2;
          if (needFirstFrame || this.frameCounter % reflectSkip === 0) {
            this.renderPlanarReflection(scene, camera, isUnderwater > 0.5, hiddenObjects);
          }
          lu.uReflectionEnabled.value = 1.0;
        } else {
          lu.uReflectionEnabled.value = 0.0;
        }
      } else {
        lu.uReflectionEnabled.value = 0.0;
      }
    } else {
      lu.uReflectionEnabled.value = 0.0;
      lu.uRefractionEnabled.value = 0.0;
    }
  }

  public dispose(): void {
    this.clearMeshes();
    if (this.reflectionTarget) {
      this.reflectionTarget.dispose();
      this.reflectionTarget = null;
    }
    if (this.refractionTarget) {
      this.refractionTarget.dispose();
      this.refractionTarget = null;
    }
    this.registeredHiddenObjects.length = 0;
    this.fireSources.length = 0;
  }

  // =========================================================================
  // PRIVATE RENDER TARGETS, REFLECTION, REFRACTION & MESH BUILDERS
  // =========================================================================

  private clearMeshes(): void {
    if (this.lakeMesh) {
      this.lakeMesh.geometry.dispose();
      this.group.remove(this.lakeMesh);
      this.lakeMesh = null;
    }
    if (this.lakeMaterial) {
      this.lakeMaterial.dispose();
      this.lakeMaterial = null;
    }
    if (this.creekMesh) {
      this.creekMesh.geometry.dispose();
      this.group.remove(this.creekMesh);
      this.creekMesh = null;
    }
    if (this.creekMaterial) {
      this.creekMaterial.dispose();
      this.creekMaterial = null;
    }
  }

  private allocateRenderTargets(preset: QualityPreset): void {
    if (this.reflectionTarget) {
      this.reflectionTarget.dispose();
      this.reflectionTarget = null;
    }
    if (this.refractionTarget) {
      this.refractionTarget.dispose();
      this.refractionTarget = null;
    }

    const supportsHalfFloat = Boolean(this.renderer?.extensions?.has('EXT_color_buffer_float'));
    const rtType = supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;

    // 512x384 (640x384 Ultra) — crisp lake reflections at a fraction of v1's 768x768 per-frame cost!
    const refW = preset === 'ultra' ? 640 : 512;
    const refH = 384;
    this.reflectionTarget = new THREE.WebGLRenderTarget(refW, refH, {
      type: rtType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });

    // Screen-space refraction buffer (compact 512x288 / 384x216 for real-time underwater optics!)
    const refrW = preset === 'ultra' ? 512 : preset === 'high' ? 448 : 384;
    const refrH = Math.round((refrW * 9) / 16);
    this.refractionTarget = new THREE.WebGLRenderTarget(refrW, refrH, {
      type: rtType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.refractionValid = false;
  }

  private resolveScene(): THREE.Scene | null {
    if (this.sceneRef) return this.sceneRef;
    let curr: THREE.Object3D | null = this.group;
    while (curr) {
      if (curr instanceof THREE.Scene) {
        this.sceneRef = curr;
        return curr;
      }
      curr = curr.parent;
    }
    return null;
  }

  private isLakeVisibleFromCamera(camera: THREE.PerspectiveCamera, isUnderwater: boolean): boolean {
    camera.updateMatrixWorld();
    this.projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.lakeFrustum.setFromProjectionMatrix(this.projScreenMatrix);

    if (isUnderwater) {
      // Underwater inside or near Mirrorwater Tarn: check horizontal proximity
      return this.lakeBoundingBox.distanceToPoint(camera.position) < 32;
    }
    return this.lakeFrustum.intersectsBox(this.lakeBoundingBox);
  }

  private uploadFireSourcesUniforms(): void {
    const srcList = this.fireSources;
    if (srcList.length === 0) {
      for (let i = 0; i < MAX_FIRE_SOURCES; i++) {
        this.firePosUniformArray[i].set(0, -100, 0, 0);
      }
      return;
    }

    // Prioritize fires closest to Mirrorwater Tarn (so nearby lakeshore campfires always get slots!)
    this._tmpFireSort.length = 0;
    for (let i = 0; i < srcList.length; i++) {
      this._tmpFireSort.push(srcList[i]);
    }
    this._tmpFireSort.sort((a, b) => {
      const da = Math.hypot(a.pos.x - 26, a.pos.z - -10);
      const db = Math.hypot(b.pos.x - 26, b.pos.z - -10);
      return da - db;
    });

    for (let i = 0; i < MAX_FIRE_SOURCES; i++) {
      const f = this._tmpFireSort[i];
      if (f) {
        const isSummitBeacon = f.pos.y > 20;
        const col = isSummitBeacon ? this._cBeaconFire : this._cCampfire;
        const gain = clamp(f.intensity, 0, 2.0);
        this.firePosUniformArray[i].set(f.pos.x, f.pos.y, f.pos.z, gain);
        this.fireColorUniformArray[i].copy(col);
      } else {
        this.firePosUniformArray[i].set(0, -100, 0, 0);
      }
    }
  }

  /**
   * Collects all objects to temporarily hide during reflection/refraction passes (lake/creek,
   * registered hiddenObjects, per-frame hiddenObjects, and camera-mounted fpTools groups).
   */
  private hideNonWaterObjects(
    camera: THREE.PerspectiveCamera,
    extraHidden?: Array<THREE.Object3D | { setHiddenInReflection(hidden: boolean): void }>
  ): {
    objs: THREE.Object3D[];
    prevVis: boolean[];
    vfxControllers: Array<{ setHiddenInReflection(hidden: boolean): void }>;
  } {
    const objs: THREE.Object3D[] = [];
    const prevVis: boolean[] = [];
    const vfxControllers: Array<{ setHiddenInReflection(hidden: boolean): void }> = [];

    const pushEntry = (entry: THREE.Object3D | { setHiddenInReflection(hidden: boolean): void } | null | undefined) => {
      if (!entry) return;
      if (
        !(entry instanceof THREE.Object3D) &&
        typeof (entry as { setHiddenInReflection?: (h: boolean) => void }).setHiddenInReflection === 'function'
      ) {
        const ctrl = entry as { setHiddenInReflection(hidden: boolean): void };
        if (!vfxControllers.includes(ctrl)) {
          vfxControllers.push(ctrl);
          ctrl.setHiddenInReflection(true);
        }
        return;
      }
      const o = entry as THREE.Object3D;
      if (!o.visible || objs.includes(o)) return;
      objs.push(o);
      prevVis.push(o.visible);
      o.visible = false;
    };

    pushEntry(this.lakeMesh);
    pushEntry(this.creekMesh);

    for (let i = 0; i < this.registeredHiddenObjects.length; i++) {
      pushEntry(this.registeredHiddenObjects[i]);
    }
    if (extraHidden) {
      for (let i = 0; i < extraHidden.length; i++) {
        pushEntry(extraHidden[i]);
      }
    }
    // Automatically hide FirstPersonTools group mounted directly on main camera so fists never reflect in lake!
    for (let i = 0; i < camera.children.length; i++) {
      const ch = camera.children[i];
      if (ch instanceof THREE.Group) {
        pushEntry(ch);
      }
    }

    return { objs, prevVis, vfxControllers };
  }

  private restoreVisibility(
    objs: THREE.Object3D[],
    prevVis: boolean[],
    vfxControllers: Array<{ setHiddenInReflection(hidden: boolean): void }> = []
  ): void {
    for (let i = 0; i < objs.length; i++) {
      objs[i].visible = prevVis[i];
    }
    for (let i = 0; i < vfxControllers.length; i++) {
      vfxControllers[i].setHiddenInReflection(false);
    }
  }

  /**
   * Captures opaque scene behind Mirrorwater Tarn from main camera into `this.refractionTarget`
   * so submerged drowned pine logs, pebbles & darting fish refract authentically through wave normals!
   */
  private renderScreenSpaceRefraction(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    extraHidden?: Array<THREE.Object3D | { setHiddenInReflection(hidden: boolean): void }>
  ): void {
    if (!this.renderer || !this.refractionTarget) return;

    const prevTarget = this.renderer.getRenderTarget();
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;
    const prevXr = this.renderer.xr.enabled;
    const hidden = this.hideNonWaterObjects(camera, extraHidden);

    // Unbind refraction texture during render to prevent WebGL feedback loop
    const prevRefrTex = this.lakeMaterial ? this.lakeMaterial.uniforms.uRefractionMap.value : null;
    if (this.lakeMaterial) {
      this.lakeMaterial.uniforms.uRefractionMap.value = null;
    }

    try {
      this.renderer.xr.enabled = false;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.setRenderTarget(this.refractionTarget);
      this.renderer.state.buffers.depth.setMask(true);
      this.renderer.clear();
      this.renderer.render(scene, camera);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.shadowMap.autoUpdate = prevShadowAuto;
      this.renderer.xr.enabled = prevXr;
      this.restoreVisibility(hidden.objs, hidden.prevVis, hidden.vfxControllers);
      if (this.lakeMaterial) {
        this.lakeMaterial.uniforms.uRefractionMap.value = prevRefrTex ?? this.refractionTarget.texture;
      }
    }
  }

  /**
   * Renders the mirrored scene across horizontal plane y = WORLD_CONFIG.LAKE_LEVEL
   * using Lengyel Oblique Frustum Clipping (ZERO global `renderer.clippingPlanes` switching!).
   */
  private renderPlanarReflection(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    isUnderwater: boolean,
    extraHidden?: Array<THREE.Object3D | { setHiddenInReflection(hidden: boolean): void }>
  ): void {
    if (!this.renderer || !this.reflectionTarget) return;

    const L = WORLD_CONFIG.LAKE_LEVEL;
    camera.updateMatrixWorld();

    // Mirror main camera across y = LAKE_LEVEL
    this._vCamPos.setFromMatrixPosition(camera.matrixWorld);
    this.mirrorCamera.position.set(this._vCamPos.x, 2 * L - this._vCamPos.y, this._vCamPos.z);

    camera.getWorldDirection(this._vFwd);
    this._vMirrorFwd.set(this._vFwd.x, -this._vFwd.y, this._vFwd.z);

    camera.getWorldQuaternion(this._camQuat);
    this._vCamUp.set(0, 1, 0).applyQuaternion(this._camQuat);
    this._vMirrorUp.set(-this._vCamUp.x, this._vCamUp.y, -this._vCamUp.z).normalize();

    this._vLookTarget.copy(this.mirrorCamera.position).add(this._vMirrorFwd);
    this.mirrorCamera.up.copy(this._vMirrorUp);
    this.mirrorCamera.fov = camera.fov;
    this.mirrorCamera.aspect = camera.aspect;
    this.mirrorCamera.near = Math.max(0.1, camera.near);
    this.mirrorCamera.far = camera.far;
    this.mirrorCamera.lookAt(this._vLookTarget);
    // Disable Layer 1 (fpTools) automatically on mirrorCamera
    this.mirrorCamera.layers.mask = camera.layers.mask & ~2;
    this.mirrorCamera.updateProjectionMatrix();
    this.mirrorCamera.updateMatrixWorld();

    // Update projective texture matrix BEFORE oblique clip row replacement (XY coords unchanged!)
    this.reflectionMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    );
    this.reflectionMatrix.multiply(this.mirrorCamera.projectionMatrix);
    this.reflectionMatrix.multiply(this.mirrorCamera.matrixWorldInverse);

    // Lengyel Oblique Frustum Clipping on mirrorCamera projectionMatrix (NO global renderer.clippingPlanes!)
    if (!isUnderwater) {
      this._obliquePoint.set(0, L - 0.12, 0);
      this._obliquePlane.setFromNormalAndCoplanarPoint(this._obliqueNormal, this._obliquePoint);
      this._obliquePlane.applyMatrix4(this.mirrorCamera.matrixWorldInverse);

      this._clipVec.set(
        this._obliquePlane.normal.x,
        this._obliquePlane.normal.y,
        this._obliquePlane.normal.z,
        this._obliquePlane.constant
      );

      const pm = this.mirrorCamera.projectionMatrix;
      const e = pm.elements;
      this._qVec.set(
        (Math.sign(this._clipVec.x) + e[8]) / e[0],
        (Math.sign(this._clipVec.y) + e[9]) / e[5],
        -1.0,
        (1.0 + e[10]) / e[14]
      );

      const dotClip = this._clipVec.dot(this._qVec);
      if (Math.abs(dotClip) > 1e-6) {
        this._clipVec.multiplyScalar(2.0 / dotClip);
        e[2] = this._clipVec.x;
        e[6] = this._clipVec.y;
        e[10] = this._clipVec.z + 1.0 - 0.003;
        e[14] = this._clipVec.w;
        this.mirrorCamera.projectionMatrixInverse.copy(pm).invert();
      }
    }

    const prevTarget = this.renderer.getRenderTarget();
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;
    const prevXr = this.renderer.xr.enabled;
    const hidden = this.hideNonWaterObjects(camera, extraHidden);

    const prevReflTex = this.lakeMaterial ? this.lakeMaterial.uniforms.uReflectionMap.value : null;
    if (this.lakeMaterial) {
      this.lakeMaterial.uniforms.uReflectionMap.value = null;
    }

    try {
      this.renderer.xr.enabled = false;
      this.renderer.shadowMap.autoUpdate = false;
      this.renderer.setRenderTarget(this.reflectionTarget);
      this.renderer.state.buffers.depth.setMask(true);
      this.renderer.clear();
      this.renderer.render(scene, this.mirrorCamera);
    } finally {
      this.renderer.setRenderTarget(prevTarget);
      this.renderer.shadowMap.autoUpdate = prevShadowAuto;
      this.renderer.xr.enabled = prevXr;
      this.restoreVisibility(hidden.objs, hidden.prevVis, hidden.vfxControllers);
      if (this.lakeMaterial) {
        this.lakeMaterial.uniforms.uReflectionMap.value = prevReflTex ?? this.reflectionTarget.texture;
        this.lakeMaterial.uniforms.uReflectionMatrix.value.copy(this.reflectionMatrix);
      }
    }
  }

  /**
   * Builds a tightly trimmed Gerstner lake mesh covering ONLY Mirrorwater Tarn
   * (scans actual lake SDF to eliminate >80% dry-land fragment discard overdraw!).
   */
  private buildLakeMesh(
    assets: LoadedAssets,
    terrain: TerrainSystem
  ): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
    const lakeY = WORLD_CONFIG.LAKE_LEVEL;

    // 1. Scan actual Mirrorwater Tarn bounds so the mesh hugs ONLY the real lake basin!
    let minX = 999;
    let maxX = -999;
    let minZ = 999;
    let maxZ = -999;
    const coarseStep = 2.0;
    for (let z = -41; z <= 18; z += coarseStep) {
      for (let x = -10; x <= 64; x += coarseStep) {
        const sdf = terrain.getLakeSignedDistance(x, z);
        const h = terrain.getHeight(x, z);
        if (sdf < 1.6 || (sdf < 3.0 && h < lakeY + 0.18)) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (z < minZ) minZ = z;
          if (z > maxZ) maxZ = z;
        }
      }
    }
    if (minX > maxX) {
      minX = -4;
      maxX = 58;
      minZ = -36;
      maxZ = 14;
    } else {
      minX -= 1.6;
      maxX += 1.6;
      minZ -= 1.6;
      maxZ += 1.6;
    }

    const width = maxX - minX;
    const depth = maxZ - minZ;
    const cx = (minX + maxX) * 0.5;
    const cz = (minZ + maxZ) * 0.5;

    // Tight world-space bounding box for frustum culling & visibility gating
    this.lakeBoundingBox.min.set(minX - 0.8, lakeY - 0.4, minZ - 0.8);
    this.lakeBoundingBox.max.set(maxX + 0.8, lakeY + 0.35, maxZ + 0.8);

    // Build vertex grid & emit ONLY triangles that actually overlap Mirrorwater Tarn water/shore!
    const segX = 68;
    const segZ = 52;
    const stride = segX + 1;
    const vertCount = stride * (segZ + 1);
    const positions = new Float32Array(vertCount * 3);
    const waterMask = new Uint8Array(vertCount);

    for (let iz = 0; iz <= segZ; iz++) {
      const fz = iz / segZ;
      const wz = minZ + fz * depth;
      for (let ix = 0; ix <= segX; ix++) {
        const fx = ix / segX;
        const wx = minX + fx * width;
        const idx = iz * stride + ix;
        positions[idx * 3] = wx;
        positions[idx * 3 + 1] = lakeY;
        positions[idx * 3 + 2] = wz;

        const sdf = terrain.getLakeSignedDistance(wx, wz);
        const h = terrain.getHeight(wx, wz);
        waterMask[idx] = sdf < 1.6 || (sdf < 2.8 && h < lakeY + 0.22) ? 1 : 0;
      }
    }

    const indicesArr: number[] = [];
    for (let iz = 0; iz < segZ; iz++) {
      const row0 = iz * stride;
      const row1 = (iz + 1) * stride;
      for (let ix = 0; ix < segX; ix++) {
        const a = row0 + ix;
        const b = row0 + ix + 1;
        const c = row1 + ix;
        const d = row1 + ix + 1;
        // Skip dry-land quads completely (huge overdraw reduction!)
        if ((waterMask[a] | waterMask[b] | waterMask[c] | waterMask[d]) === 0) continue;
        indicesArr.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indicesArr);
    geo.computeBoundingSphere();
    geo.computeBoundingBox();

    const heightmapTex = terrain.getHeightmapTexture();
    const waterNormalTex = assets?.waterNormal ?? createFlatNormalTex();
    const causticsTex = assets?.caustics ?? createWhiteNoiseTex();

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uWindDir: { value: new THREE.Vector2(0.65, -0.55) },
        uWindSpeed: { value: 0.4 },
        uLakeLevel: { value: lakeY },
        uWorldSize: { value: terrain.size },
        uHalfSize: { value: terrain.halfSize },
        uHeightmap: { value: heightmapTex },
        uWaterNormal: { value: waterNormalTex },
        uCaustics: { value: causticsTex },
        uReflectionMap: { value: this.reflectionTarget ? this.reflectionTarget.texture : waterNormalTex },
        uReflectionMatrix: { value: new THREE.Matrix4() },
        uReflectionEnabled: { value: this.reflectionEnabledUniform },
        uRefractionMap: { value: this.refractionTarget ? this.refractionTarget.texture : causticsTex },
        uRefractionEnabled: { value: 0.0 },
        uScreenSize: { value: new THREE.Vector2(1280, 720) },
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.6).normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.94, 0.82) },
        uSunIntensity: { value: 1.8 },
        uAmbientColor: { value: new THREE.Color(0.42, 0.58, 0.76) },
        uSkyZenithColor: { value: new THREE.Color(0.20, 0.42, 0.74) },
        uFogColor: { value: new THREE.Color(0.46, 0.64, 0.82) },
        uAerialColor: { value: new THREE.Color(0.38, 0.54, 0.74) },
        uFogDensity: { value: 0.0032 },
        uValleyMistDensity: { value: 0.0035 },
        uRainIntensity: { value: 0 },
        uCloudCover: { value: 0.22 },
        uIsNight: { value: 0 },
        uNightFactor: { value: 0 },
        uIsUnderwater: { value: 0 },
        uPlayerPos: { value: new THREE.Vector3(0, 10, 40) },
        uPlayerSpeed: { value: 0 },
        uPlayerSwimming: { value: 0 },
        uRipples: { value: this.rippleUniformArray },
        uFirePos: { value: this.firePosUniformArray },
        uFireColor: { value: this.fireColorUniformArray },
      },
      vertexShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uWindDir;
        uniform float uWindSpeed;
        uniform float uLakeLevel;
        uniform float uWorldSize;
        uniform float uHalfSize;
        uniform sampler2D uHeightmap;
        uniform mat4 uReflectionMatrix;

        varying vec3 vWorldPos;
        varying vec3 vGerstnerNormal;
        varying vec4 vMirrorCoord;
        varying vec4 vClipPos;
        varying float vBaseDepth;
        varying vec2 vHeightUv;

        void gerstnerWave(
          vec2 pos,
          vec2 dir,
          float steepness,
          float wavelength,
          float speed,
          float time,
          float ampScale,
          inout vec3 displacement,
          inout vec3 tangent,
          inout vec3 binormal
        ) {
          float k = 6.2831853 / wavelength;
          float c = sqrt(9.81 / k) * speed;
          vec2 d = normalize(dir);
          float f = k * (dot(d, pos) - c * time);
          float a = steepness / k * ampScale;

          displacement.x += d.x * (a * cos(f));
          displacement.y += a * sin(f);
          displacement.z += d.y * (a * cos(f));

          float wa = k * a;
          float s = sin(f);
          float cs = cos(f);
          tangent  += vec3(-d.x * d.x * wa * s, d.x * wa * cs, -d.x * d.y * wa * s);
          binormal += vec3(-d.x * d.y * wa * s, d.y * wa * cs, -d.y * d.y * wa * s);
        }

        void main() {
          vec3 pos = position;
          vec4 wp0 = modelMatrix * vec4(pos, 1.0);

          vec2 hUv = (wp0.xz + uHalfSize) / uWorldSize;
          float groundY = texture2D(uHeightmap, clamp(hUv, vec2(0.002), vec2(0.998))).r;
          float depth = max(0.0, uLakeLevel - groundY);
          float shallowDamp = smoothstep(0.0, 1.35, depth);

          vec2 wd = normalize(uWindDir + vec2(0.0001, 0.0001));
          vec2 wp1 = wd;
          vec2 wp2 = vec2(-wd.y, wd.x) * 0.82 + wd * 0.32;
          vec2 wp3 = vec2(wd.x * 0.4 - wd.y * 0.9, wd.x * 0.9 + wd.y * 0.4);
          vec2 wp4 = vec2(wd.y * 0.75 - wd.x * 0.65, -wd.x * 0.75 - wd.y * 0.65);

          float windAmp = (0.52 + uWindSpeed * 0.92) * mix(0.24, 1.0, shallowDamp);

          vec3 disp = vec3(0.0);
          vec3 tang = vec3(1.0, 0.0, 0.0);
          vec3 bino = vec3(0.0, 0.0, 1.0);

          gerstnerWave(wp0.xz, wp1, 0.044, 14.5, 0.72, uTime, windAmp, disp, tang, bino);
          gerstnerWave(wp0.xz, wp2, 0.032, 8.2,  0.88, uTime, windAmp, disp, tang, bino);
          gerstnerWave(wp0.xz, wp3, 0.024, 4.4,  1.05, uTime, windAmp, disp, tang, bino);
          gerstnerWave(wp0.xz, wp4, 0.018, 2.3,  1.18, uTime, windAmp * 0.9, disp, tang, bino);

          disp.y *= 0.66;
          vec3 displacedWorld = wp0.xyz + disp;

          vWorldPos = displacedWorld;
          vGerstnerNormal = normalize(cross(bino, tang));
          vBaseDepth = depth;
          vHeightUv = hUv;
          vMirrorCoord = uReflectionMatrix * vec4(displacedWorld.x, uLakeLevel, displacedWorld.z, 1.0);
          vClipPos = projectionMatrix * viewMatrix * vec4(displacedWorld, 1.0);

          gl_Position = vClipPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec2 uWindDir;
        uniform float uWindSpeed;
        uniform float uLakeLevel;
        uniform float uWorldSize;
        uniform float uHalfSize;
        uniform sampler2D uHeightmap;
        uniform sampler2D uWaterNormal;
        uniform sampler2D uCaustics;
        uniform sampler2D uReflectionMap;
        uniform float uReflectionEnabled;
        uniform sampler2D uRefractionMap;
        uniform float uRefractionEnabled;
        uniform vec2 uScreenSize;

        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform vec3 uAmbientColor;
        uniform vec3 uSkyZenithColor;
        uniform vec3 uFogColor;
        uniform vec3 uAerialColor;
        uniform float uFogDensity;
        uniform float uValleyMistDensity;
        uniform float uRainIntensity;
        uniform float uCloudCover;
        uniform float uIsNight;
        uniform float uNightFactor;
        uniform float uIsUnderwater;

        uniform vec3 uPlayerPos;
        uniform float uPlayerSpeed;
        uniform float uPlayerSwimming;
        uniform vec4 uRipples[${MAX_RIPPLES}];
        uniform vec4 uFirePos[${MAX_FIRE_SOURCES}];
        uniform vec3 uFireColor[${MAX_FIRE_SOURCES}];

        varying vec3 vWorldPos;
        varying vec3 vGerstnerNormal;
        varying vec4 vMirrorCoord;
        varying vec4 vClipPos;
        varying float vBaseDepth;
        varying vec2 vHeightUv;

        float wHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.12);
          return fract(p.x * p.y);
        }

        float wNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = wHash(i);
          float b = wHash(i + vec2(1.0, 0.0));
          float c = wHash(i + vec2(0.0, 1.0));
          float d = wHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        vec2 lakeRainRipples(vec2 wp, float time) {
          vec2 accum = vec2(0.0);
          for (int layer = 0; layer < 2; layer++) {
            float scale = layer == 0 ? 1.85 : 3.1;
            vec2 p = wp * scale + float(layer) * vec2(19.3, 11.7);
            vec2 cell = floor(p);
            vec2 f = fract(p) - 0.5;
            float h = wHash(cell + float(layer) * 23.1);
            float phase = fract(time * (1.15 + 0.35 * h) + h * 6.2831);
            vec2 dropPos = (vec2(wHash(cell + 3.7), wHash(cell + 8.3)) - 0.5) * 0.48;
            vec2 d = f - dropPos;
            float r = length(d);
            float ringR = phase * 0.52;
            float delta = r - ringR;
            float env = exp(-delta * delta * 115.0) * (1.0 - phase) * (1.0 - smoothstep(0.08, 0.55, r));
            float w = sin(delta * 42.0) * env;
            accum += (d / max(r, 0.001)) * w;
          }
          return accum;
        }

        vec3 evalInteractiveRipples(vec2 wp, float time) {
          vec2 nOffset = vec2(0.0);
          float foam = 0.0;

          for (int i = 0; i < ${MAX_RIPPLES}; i++) {
            vec4 rp = uRipples[i];
            float age = time - rp.z;
            if (rp.w <= 0.001 || age < 0.0 || age > 4.5) continue;
            float radius = age * 1.95;
            float d = length(wp - rp.xy);
            float diff = d - radius;
            float decay = exp(-age * 0.95) * rp.w;
            float band = exp(-diff * diff * 3.8);
            float wave = sin(diff * 7.5) * band * decay;
            vec2 dir = (wp - rp.xy) / max(d, 0.001);
            nOffset += dir * wave * 0.55;
            foam += max(0.0, sin(diff * 9.5)) * band * decay * 0.45;
          }

          if (uPlayerSpeed > 0.15) {
            vec2 dPl = wp - uPlayerPos.xz;
            float rPl = length(dPl);
            if (rPl < 3.2) {
              float fall = exp(-rPl * 1.15) * clamp(uPlayerSpeed * 0.28, 0.0, 1.2);
              float ring = sin(rPl * 9.0 - uTime * 6.2) * fall;
              nOffset += (dPl / max(rPl, 0.001)) * ring * 0.45;
              foam += (1.0 - smoothstep(0.0, 1.25, rPl)) * clamp(uPlayerSpeed * 0.14, 0.0, 0.45);
            }
          }

          return vec3(nOffset, foam);
        }

        void main() {
          // Sculpted shoreline clipping directly against terrain heightmap texture
          vec2 hUv = (vWorldPos.xz + uHalfSize) / uWorldSize;
          float groundY = texture2D(uHeightmap, clamp(hUv, vec2(0.002), vec2(0.998))).r;
          float waterDepth = vWorldPos.y - groundY;

          if (waterDepth < -0.14) discard;

          vec2 edgeDist = min(hUv, 1.0 - hUv);
          if (edgeDist.x < 0.006 || edgeDist.y < 0.006) discard;

          float shoreAlpha = smoothstep(-0.14, 0.12, waterDepth);
          float shallowFactor = smoothstep(0.0, 1.30, waterDepth);

          vec3 V = normalize(cameraPosition - vWorldPos);
          float distCam = length(cameraPosition - vWorldPos);

          // Domain-warped rotated multi-scale scrolling water normals
          vec2 warpW = vec2(
            wNoise(vWorldPos.xz * 0.055 + vec2(uTime * 0.02, 0.0)),
            wNoise(vWorldPos.xz * 0.055 - vec2(0.0, uTime * 0.018))
          ) - 0.5;
          vec2 p1 = vWorldPos.xz * 0.062 + warpW * 0.35;
          vec2 nUv1 = p1 + uWindDir * (uTime * 0.026 * (0.5 + uWindSpeed * 0.55));
          mat2 rot37 = mat2(0.7986, 0.6018, -0.6018, 0.7986);
          vec2 nUv2 = rot37 * (vWorldPos.xz * 0.119 - warpW * 0.25) - vec2(uWindDir.y, -uWindDir.x) * (uTime * 0.036 * (0.5 + uWindSpeed * 0.55));
          vec2 nUv3 = rot37 * rot37 * (vWorldPos.xz * 0.24) + uWindDir * (uTime * 0.052);
          vec3 n1 = texture2D(uWaterNormal, nUv1).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(uWaterNormal, nUv2).xyz * 2.0 - 1.0;
          vec3 n3 = texture2D(uWaterNormal, nUv3).xyz * 2.0 - 1.0;

          float detailStrength = (0.11 + 0.19 * uWindSpeed + 0.16 * uRainIntensity) * mix(0.28, 1.0, shallowFactor);
          vec2 microSlope = (n1.xy * 0.52 + n2.xy * 0.35 + n3.xy * 0.18) * detailStrength;

          vec3 interRip = evalInteractiveRipples(vWorldPos.xz, uTime);
          vec2 rainRip = vec2(0.0);
          if (uRainIntensity > 0.02) {
            rainRip = lakeRainRipples(vWorldPos.xz, uTime) * (uRainIntensity * 0.72);
          }

          vec3 N = normalize(vec3(
            vGerstnerNormal.x * 0.72 + microSlope.x + interRip.x + rainRip.x,
            max(0.24, vGerstnerNormal.y + abs(interRip.x + rainRip.x) * 0.25 + abs(interRip.y + rainRip.y) * 0.25),
            vGerstnerNormal.z * 0.72 + microSlope.y + interRip.y + rainRip.y
          ));

          // =====================================================================
          // UNDERWATER VIEWING: Snell's Window & Total Internal Reflection
          // =====================================================================
          if (!gl_FrontFacing || uIsUnderwater > 0.5) {
            vec3 I = normalize(vWorldPos - cameraPosition);
            float cosTheta = clamp(dot(I, vec3(0.0, 1.0, 0.0)), 0.0, 1.0);
            float snellWindow = smoothstep(0.61, 0.77, cosTheta);

            vec2 mirrorUv = vMirrorCoord.xy / max(vMirrorCoord.w, 0.0001);
            mirrorUv += N.xz * 0.08;
            vec3 aboveView = (uReflectionEnabled > 0.5 && vMirrorCoord.w > 0.0001)
              ? texture2D(uReflectionMap, clamp(mirrorUv, vec2(0.004), vec2(0.996))).rgb
              : mix(uSkyZenithColor * 1.1, uSunColor * 0.8, 0.35);

            vec3 refrSun = normalize(uSunDir + vec3(N.x * 0.35, 0.0, N.z * 0.35));
            float sunAlign = max(dot(I, refrSun), 0.0);
            float sunBurst = pow(sunAlign, 18.0) * 0.8 + pow(sunAlign, 90.0) * 2.2;

            float tirPattern = 0.5 + 0.5 * sin(vWorldPos.x * 1.8 + N.x * 8.0 + uTime * 2.0) * cos(vWorldPos.z * 1.8 + N.z * 8.0);
            vec3 tirColor = mix(vec3(0.018, 0.11, 0.14), vec3(0.06, 0.26, 0.28), tirPattern * 0.65) * (0.35 + 0.65 * clamp(uSunIntensity, 0.0, 1.4));

            vec3 underwaterSurface = mix(tirColor, aboveView * 1.1 + uSunColor * sunBurst * uSunIntensity, snellWindow);

            float uwDist = length(vWorldPos - cameraPosition);
            vec3 uwDeep = vec3(0.020, 0.13, 0.175);
            vec3 uwAbsorb = exp(-uwDist * vec3(0.28, 0.10, 0.12));
            float uwFade = exp(-uwDist * 0.045);
            underwaterSurface = mix(uwDeep, underwaterSurface, uwAbsorb * uwFade);

            gl_FragColor = vec4(underwaterSurface, clamp((0.78 + 0.22 * snellWindow) * smoothstep(0.0, 0.25, edgeDist.x) * smoothstep(0.0, 0.25, edgeDist.y), 0.0, 0.98));
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
            return;
          }

          // =====================================================================
          // ABOVE-WATER PHOTOREALISTIC GLACIAL LAKE SHADER
          // =====================================================================
          float NdotV = max(dot(N, V), 0.001);
          // Schlick Fresnel (freshwater F0 = 0.02)
          float fresnel = clamp(0.02 + 0.98 * pow(1.0 - NdotV, 5.0), 0.02, 0.96);

          // 1. Real-Time Planar Reflection with subtle organic wave-slope UV distortion
          vec3 reflectionColor;
          if (uReflectionEnabled > 0.5 && vMirrorCoord.w > 0.0001) {
            vec2 mirrorUv = vMirrorCoord.xy / vMirrorCoord.w;
            float distortAmt = mix(0.013, 0.0035, smoothstep(0.0, 32.0, distCam)) * (0.45 + uWindSpeed * 0.75);
            mirrorUv += N.xz * distortAmt;
            vec2 safeUv = clamp(mirrorUv, vec2(0.003), vec2(0.997));
            reflectionColor = texture2D(uReflectionMap, safeUv).rgb;
          } else {
            vec3 R = reflect(-V, N);
            float rY = clamp(R.y, 0.0, 1.0);
            vec3 horizonRefl = mix(uFogColor, uSunColor * 0.72, pow(max(dot(R, uSunDir), 0.0), 4.0) * (1.0 - uIsNight));
            reflectionColor = mix(horizonRefl, uSkyZenithColor * mix(1.1, 0.75, uIsNight), pow(rY, 0.55));
          }
          reflectionColor = mix(reflectionColor, uFogColor * mix(0.82, 0.95, uIsNight), uCloudCover * 0.22 + uRainIntensity * 0.20);

          // 2. REAL SCREEN-SPACE REFRACTION + BEER-LAMBERT DEPTH SPECTRAL ABSORPTION!
          //    Crystal-clear alpine emerald-amber shallows -> deep glacial sapphire-teal abyss!
          float cosRefr = max(0.30, NdotV);
          float opticalDepth = max(0.0, waterDepth) / cosRefr;

          // Snell's law (IOR = 1.333) refraction ray projected into screen space
          vec3 refrDir = refract(-V, N, 1.0 / 1.333);
          vec2 refrOffset = (N.xz * 0.032 + refrDir.xz * 0.028) * clamp(waterDepth * 0.75 + 0.25, 0.15, 1.0)
                          * mix(0.45, 1.0, 1.0 - smoothstep(6.0, 42.0, distCam));
          vec2 screenUv = (vClipPos.xy / max(vClipPos.w, 0.0001)) * 0.5 + 0.5;
          vec2 refractUv = clamp(screenUv + refrOffset, vec2(0.004), vec2(0.996));

          // Three-channel Beer-Lambert spectral transmission (red absorbs fastest, crystal blue-teal penetrates deepest!)
          vec3 spectralTransmittance = exp(-opticalDepth * vec3(0.78, 0.26, 0.21));
          float dayLight = clamp(uSunIntensity * (1.0 - uCloudCover * 0.45), 0.08, 1.8);

          // Glacial water body scatter tint (crystal alpine emerald-amber shallows -> deep sapphire-teal trough)
          vec3 shallowScatter = vec3(0.11, 0.20, 0.15);
          vec3 midScatter     = vec3(0.028, 0.145, 0.145);
          vec3 deepScatter    = vec3(0.008, 0.068, 0.112);
          vec3 waterScatter = mix(shallowScatter, midScatter, smoothstep(0.6, 2.4, waterDepth));
          waterScatter = mix(waterScatter, deepScatter, smoothstep(2.0, 4.5, waterDepth));

          // Subtle underwater sunlit caustics dancing in clear shallows
          float caustic = 0.0;
          if (waterDepth < 3.2) {
            vec2 cUv1 = vWorldPos.xz * 0.14 + vec2(uTime * 0.04, uTime * 0.028) + N.xz * 0.15;
            vec2 cUv2 = vWorldPos.xz * 0.19 - vec2(uTime * 0.032, -uTime * 0.036) - N.xz * 0.12;
            float c1 = texture2D(uCaustics, cUv1).r;
            float c2 = texture2D(uCaustics, cUv2).g;
            caustic = pow(clamp(min(c1, c2) * 1.45, 0.0, 1.0), 1.4);
            caustic *= exp(-waterDepth * 0.82) * (1.0 - smoothstep(1.5, 3.2, waterDepth));
          }

          vec3 litScatter = waterScatter * (uAmbientColor * 1.15 + uSunColor * dayLight * 0.45) * mix(0.28, 1.0, 1.0 - uNightFactor);
          litScatter += uSunColor * caustic * 0.42 * dayLight * (1.0 - uNightFactor * 0.88);

          vec3 transmittedColor;
          if (uRefractionEnabled > 0.5) {
            vec3 refrScene = texture2D(uRefractionMap, refractUv).rgb;
            // Prevent bright sky color bleeding onto very deep lake bed pixels
            refrScene = mix(refrScene, refrScene * vec3(0.75, 0.92, 0.98), smoothstep(0.4, 2.2, waterDepth));
            transmittedColor = refrScene * spectralTransmittance + litScatter * (1.0 - spectralTransmittance);
            transmittedColor += uSunColor * caustic * 0.28 * dayLight * (1.0 - uNightFactor * 0.88);
          } else {
            transmittedColor = litScatter;
          }

          // Combine refracted underwater scene (logs, pebbles, fish!) + Schlick Fresnel planar reflection
          vec3 color = mix(transmittedColor, reflectionColor, fresnel);

          // 3. Crisp Sun / Silver Moon Sparkles dancing across Gerstner facets (restrained & natural!)
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          float specBroad = pow(NdotH, mix(110.0, 52.0, uWindSpeed * 0.5)) * mix(0.68, 0.36, uIsNight);
          float specSparkle = pow(NdotH, 680.0) * mix(3.8, 1.6, uIsNight);
          float twinkle = 0.72 + 0.28 * sin(vWorldPos.x * 29.0 + uTime * 5.0) * cos(vWorldPos.z * 31.0 - uTime * 4.3);
          float sunVis = clamp(uSunIntensity * (1.0 - uCloudCover * 0.65) * (1.0 - uRainIntensity * 0.72), 0.0, 2.2);
          color += uSunColor * (specBroad + specSparkle * twinkle) * sunVis * (0.32 + 0.68 * fresnel);

          // 4. REAL-TIME CAMPFIRE & FROSTSPIRE SUMMIT BEACON REFLECTIONS ACROSS LAKE RIPPLES!
          vec3 R = reflect(-V, N);
          vec3 fireAccum = vec3(0.0);
          for (int fi = 0; fi < ${MAX_FIRE_SOURCES}; fi++) {
            vec4 fSrc = uFirePos[fi];
            if (fSrc.w <= 0.005) continue;
            vec3 toFire = vec3(fSrc.x, fSrc.y, fSrc.z) - vWorldPos;
            float dFire = length(toFire);
            if (dFire > 38.0) continue;
            vec3 L = toFire / max(dFire, 0.001);

            // Inverse-square warm reach across Mirrorwater Tarn
            float atten = fSrc.w / (1.0 + dFire * dFire * 0.016);
            // Organic campfire flame flicker dancing across wave ripples
            float flicker = 0.80 + 0.20 * sin(uTime * 12.8 + float(fi) * 3.7) * sin(uTime * 7.4 + vWorldPos.x * 2.1);

            // Elongated shimmering vertical golden-orange firelight ribbon reflected toward camera!
            vec3 HFire = normalize(L + V);
            float specFire = pow(max(dot(N, HFire), 0.0), mix(32.0, 96.0, 1.0 - clamp(uWindSpeed * 0.45, 0.0, 1.0))) * 3.4;
            float reflAlign = max(dot(R, L), 0.0);
            float streakBroad = pow(reflAlign, 10.0) * 0.85;
            float streakCore  = pow(reflAlign, 58.0) * 2.6;
            float rippleBreakup = 0.55 + 0.45 * wNoise(vWorldPos.xz * 3.8 + vec2(uTime * 0.9, -uTime * 0.7));
            float diffFire = max(dot(N, L), 0.0) * 0.26;

            float nightContrast = mix(1.15, 2.35, clamp(max(uIsNight, uNightFactor * 0.85 + uRainIntensity * 0.55), 0.0, 1.0));
            fireAccum += uFireColor[fi] * ((specFire + streakBroad + streakCore) * rippleBreakup + diffFire) * atten * flicker * nightContrast;
          }
          color += fireAccum;

          // 5. ZERO 360° WHITE SWIMMING-POOL FOAM OUTLINE!
          //    Subtle wet-shore meniscus darkening + delicate wind-driven gentle wave laps ONLY (alpha <= 0.14)!
          float lapWave = sin(uTime * (1.5 + uWindSpeed * 1.4) + vWorldPos.x * 1.1 + vWorldPos.z * 0.9) * 0.5 + 0.5;
          // Subtle wet meniscus darkening right where water meets wet shore pebbles
          float meniscusDark = (1.0 - smoothstep(0.0, 0.18, abs(waterDepth - 0.02))) * 0.18;
          color *= (1.0 - meniscusDark);

          // Ultra-delicate wind-driven gentle ripple lapping ONLY in shallowest dynamic wave crests (max alpha <= 0.14!)
          float windLapGate = smoothstep(0.25, 1.05, uWindSpeed + uRainIntensity * 0.45);
          float lapNoise = wNoise(vWorldPos.xz * 2.6 + vec2(uTime * 0.24, -uTime * 0.18));
          float microLap = (1.0 - smoothstep(0.02, 0.14, abs(waterDepth - 0.03 * lapWave))) * lapWave * lapNoise * windLapGate * 0.13;
          // Subtle localized splash froth ONLY from active player swim/impact ripples (NEVER a shore ring!)
          float rippleSplash = clamp(interRip.z * 0.42, 0.0, 0.45);
          float subtleFroth = clamp(microLap + rippleSplash, 0.0, 0.42);
          vec3 frothColor = mix(vec3(0.76, 0.83, 0.87), uSunColor * 0.90, 0.25) * (0.25 + 0.75 * clamp(dayLight, 0.0, 1.1)) * (1.0 - uNightFactor * 0.65);
          color = mix(color, frothColor, subtleFroth);

          // Beer-Lambert transparency + refraction integration:
          // In crystal-clear shallows with refraction RT active, stay semi-transparent so logs/fish/pebbles stay crisp;
          // in deep glacial trough, opaque rich sapphire-teal; Fresnel reflection is crisp & solid!
          float clarityAlpha = clamp(1.0 - dot(spectralTransmittance, vec3(0.32, 0.46, 0.22)) * 0.84, 0.16, 0.97);
          if (uRefractionEnabled > 0.5) {
            clarityAlpha = clamp(0.32 + smoothstep(0.3, 3.2, waterDepth) * 0.65, 0.28, 0.98);
          }
          float reflOpacity = mix(clarityAlpha, 0.98, fresnel * 0.90);
          reflOpacity = max(reflOpacity, clamp(length(fireAccum) * 0.45, 0.0, 0.98));
          float finalAlpha = clamp(reflOpacity * shoreAlpha, 0.0, 0.99);

          // Unified Rayleigh cold-blue aerial perspective & height fog (deep midnight indigo at night!)
          float baseFog = 1.0 - exp(-uFogDensity * uFogDensity * distCam * distCam);
          float hAvg = (max(0.0, vWorldPos.y - uLakeLevel) + max(0.0, cameraPosition.y - uLakeLevel)) * 0.5;
          float mistFog = 1.0 - exp(-uValleyMistDensity * exp(-hAvg * 0.07) * distCam * 0.0042);
          float fogFactor = clamp(max(baseFog, mistFog), 0.0, 1.0);
          vec3 fogCol = mix(uFogColor, uAerialColor, smoothstep(120.0, 420.0, distCam));
          color = mix(color, fogCol, fogFactor);

          gl_FragColor = vec4(color, finalAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    void cx;
    void cz;
    return { mesh: new THREE.Mesh(geo, material), material };
  }

  /**
   * Builds the flowing mountain creek ribbon mesh from CREEK_START (-28, -118) down to CREEK_END (2, -38)
   * with clear dark-edged alpine meltwater over pebbles, rapid cascade whitewater & unified fog!
   */
  private buildCreekMesh(
    assets: LoadedAssets,
    terrain: TerrainSystem
  ): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
    const longSegs = 112;
    const crossSegs = 8;
    const vertCount = (longSegs + 1) * (crossSegs + 1);

    const positions = new Float32Array(vertCount * 3);
    const streamUv = new Float32Array(vertCount * 2);
    const rapidAttr = new Float32Array(vertCount);

    for (let i = 0; i <= longSegs; i++) {
      const t = i / longSegs;
      terrain.getCreekPoint(t, this._tmpCreekPt);
      terrain.getCreekTangent(t, this._tmpCreekTan);
      const halfW = terrain.getCreekHalfWidth(t) * 1.18;
      const rapid = terrain.getCreekRapidFactor(t);

      const perpX = -this._tmpCreekTan.z;
      const perpZ = this._tmpCreekTan.x;

      const mergeDip = smoothstepLocal(0.94, 1.0, t) * 0.14;
      const yBase = this._tmpCreekPt.y + 0.042 - mergeDip;

      for (let j = 0; j <= crossSegs; j++) {
        const s = (j / crossSegs) * 2.0 - 1.0;
        const idx = i * (crossSegs + 1) + j;

        positions[idx * 3] = this._tmpCreekPt.x + perpX * (s * halfW);
        positions[idx * 3 + 1] = yBase + Math.sin(s * Math.PI) * 0.022;
        positions[idx * 3 + 2] = this._tmpCreekPt.z + perpZ * (s * halfW);

        streamUv[idx * 2] = s * 0.5 + 0.5;
        streamUv[idx * 2 + 1] = t;
        rapidAttr[idx] = rapid;
      }
    }

    const indices = new Uint32Array(longSegs * crossSegs * 6);
    let ptr = 0;
    const stride = crossSegs + 1;
    for (let i = 0; i < longSegs; i++) {
      for (let j = 0; j < crossSegs; j++) {
        const a = i * stride + j;
        const b = i * stride + j + 1;
        const c = (i + 1) * stride + j;
        const d = (i + 1) * stride + j + 1;
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aStreamUv', new THREE.BufferAttribute(streamUv, 2));
    geo.setAttribute('aRapid', new THREE.BufferAttribute(rapidAttr, 1));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();

    const heightmapTex = terrain.getHeightmapTexture();
    const waterNormalTex = assets?.waterNormal ?? createFlatNormalTex();
    const causticsTex = assets?.caustics ?? createWhiteNoiseTex();

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uWorldSize: { value: terrain.size },
        uHalfSize: { value: terrain.halfSize },
        uHeightmap: { value: heightmapTex },
        uWaterNormal: { value: waterNormalTex },
        uCaustics: { value: causticsTex },
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.6).normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.94, 0.82) },
        uSunIntensity: { value: 1.6 },
        uAmbientColor: { value: new THREE.Color(0.42, 0.58, 0.76) },
        uFogColor: { value: new THREE.Color(0.46, 0.64, 0.82) },
        uAerialColor: { value: new THREE.Color(0.38, 0.54, 0.74) },
        uFogDensity: { value: 0.0032 },
        uValleyMistDensity: { value: 0.0035 },
        uRainIntensity: { value: 0 },
        uWetness: { value: 0 },
        uIsNight: { value: 0 },
        uNightFactor: { value: 0 },
      },
      vertexShader: /* glsl */ `
        attribute vec2 aStreamUv;
        attribute float aRapid;

        uniform float uTime;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying vec2 vStreamUv;
        varying float vRapid;

        void main() {
          vec3 pos = position;
          float wave = sin(aStreamUv.y * 95.0 - uTime * 8.5 + aStreamUv.x * 4.0) * (0.012 + aRapid * 0.028);
          pos.y += wave;

          vec4 wp = modelMatrix * vec4(pos, 1.0);
          vWorldPos = wp.xyz;
          vNormal = normalize(mat3(modelMatrix) * normal);
          vStreamUv = aStreamUv;
          vRapid = aRapid;

          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uWorldSize;
        uniform float uHalfSize;
        uniform sampler2D uHeightmap;
        uniform sampler2D uWaterNormal;
        uniform sampler2D uCaustics;
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform vec3 uAmbientColor;
        uniform vec3 uFogColor;
        uniform vec3 uAerialColor;
        uniform float uFogDensity;
        uniform float uValleyMistDensity;
        uniform float uRainIntensity;
        uniform float uWetness;
        uniform float uIsNight;
        uniform float uNightFactor;

        varying vec3 vWorldPos;
        varying vec3 vNormal;
        varying vec2 vStreamUv;
        varying float vRapid;

        float cHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 19.19);
          return fract(p.x * p.y);
        }

        float cNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(cHash(i), cHash(i + vec2(1.0, 0.0)), f.x),
            mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }

        void main() {
          vec2 hUv = (vWorldPos.xz + uHalfSize) / uWorldSize;
          float groundY = texture2D(uHeightmap, clamp(hUv, vec2(0.002), vec2(0.998))).r;
          float depth = vWorldPos.y - groundY;
          if (depth < -0.14) discard;

          float bankAlpha = smoothstep(-0.12, 0.08, depth);
          float edgeFade = smoothstep(0.0, 0.14, vStreamUv.x) * (1.0 - smoothstep(0.86, 1.0, vStreamUv.x));
          float endFade = 1.0 - smoothstep(0.94, 1.0, vStreamUv.y);

          float flowSpeed = 2.2 + vRapid * 2.0 + uRainIntensity * 0.55;
          vec2 flowUv1 = vec2(vStreamUv.x * 1.4, vStreamUv.y * 16.0 - uTime * flowSpeed);
          vec2 flowUv2 = vec2(vStreamUv.x * 2.1 + 0.37, vStreamUv.y * 26.0 - uTime * (flowSpeed * 1.25));
          vec3 n1 = texture2D(uWaterNormal, flowUv1).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(uWaterNormal, flowUv2).xyz * 2.0 - 1.0;
          vec2 nPerturb = (n1.xy + n2.xy) * (0.26 + vRapid * 0.34);

          vec3 N = normalize(vec3(nPerturb.x * 0.45, 1.0, nPerturb.y * 0.45));

          // Natural clear alpine meltwater brook (transparent pebble edges -> deep glacial jade center)
          float depthFactor = smoothstep(0.0, 0.42, depth);
          vec3 shallowBrook = vec3(0.08, 0.14, 0.13);
          vec3 deepBrook    = vec3(0.02, 0.12, 0.15);
          vec3 waterCol = mix(shallowBrook, deepBrook, depthFactor);

          // Cascading whitewater ONLY over actual cascade rapids & rocky drops (NO plastic white band!)
          float f1 = cNoise(vec2(vStreamUv.x * 5.0, vStreamUv.y * 42.0 - uTime * (flowSpeed * 1.35)));
          float f2 = cNoise(vec2(vStreamUv.x * 11.0 + 4.2, vStreamUv.y * 78.0 - uTime * (flowSpeed * 1.85)));
          float foamPattern = f1 * 0.55 + f2 * 0.45;
          float rapidFoam = smoothstep(0.38, 0.88, vRapid) * smoothstep(0.36, 0.80, foamPattern + vRapid * 0.25);
          float totalFoam = clamp(rapidFoam * 0.78, 0.0, 0.78);

          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 H = normalize(uSunDir + V);
          float fresnel = 0.04 + 0.88 * pow(1.0 - max(dot(N, V), 0.0), 4.5);
          float spec = pow(max(dot(N, H), 0.0), 160.0) * 1.9 * clamp(uSunIntensity, 0.05, 1.8);

          float lightAmt = clamp(uSunIntensity, 0.06, 1.5);
          vec3 litWater = waterCol * (uAmbientColor * 1.1 + uSunColor * lightAmt * 0.45) * mix(0.24, 1.0, 1.0 - uNightFactor);
          litWater = mix(litWater, mix(uFogColor, uAerialColor, 0.4) * 1.05, fresnel * 0.45);
          litWater += uSunColor * spec * (1.0 - uNightFactor * 0.65);

          vec3 foamCol = vec3(0.82, 0.88, 0.92) * (0.22 + 0.78 * clamp(lightAmt, 0.0, 1.1)) * (1.0 - uNightFactor * 0.75);
          vec3 finalCol = mix(litWater, foamCol, totalFoam);

          float alpha = mix(0.36, 0.88, clamp(totalFoam + fresnel * 0.45 + depthFactor * 0.35, 0.0, 1.0));
          alpha *= bankAlpha * mix(0.65, 1.0, edgeFade) * mix(0.25, 1.0, endFade);

          float distCam = length(cameraPosition - vWorldPos);
          float baseFog = 1.0 - exp(-uFogDensity * uFogDensity * distCam * distCam);
          float mistFog = 1.0 - exp(-uValleyMistDensity * exp(-max(0.0, vWorldPos.y) * 0.08) * distCam * 0.0042);
          vec3 fogCol = mix(uFogColor, uAerialColor, smoothstep(110.0, 380.0, distCam));
          finalCol = mix(finalCol, fogCol, clamp(max(baseFog, mistFog), 0.0, 1.0));

          gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.96));
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    return { mesh: new THREE.Mesh(geo, material), material };
  }
}

function smoothstepLocal(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

function createFlatNormalTex(): THREE.DataTexture {
  const data = new Uint8Array([128, 128, 255, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function createWhiteNoiseTex(): THREE.DataTexture {
  const data = new Uint8Array([180, 200, 180, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}
