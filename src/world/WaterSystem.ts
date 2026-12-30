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

interface RippleSlot {
  x: number;
  z: number;
  startTime: number;
  strength: number;
  active: boolean;
}

/**
 * AAA Photorealistic Glacial Lake (Mirrorwater Tarn) & Flowing Mountain Creek System:
 * - 4-wave Gerstner multi-wave lake surface with analytical normals & shoreline damping
 * - Sculpted shoreline clipping directly against terrain heightmap DataTexture
 * - Real-Time Planar Reflection Render Target (mirrored camera across y = LAKE_LEVEL
 *   with world clipping & wave-slope UV distortion)
 * - Schlick Fresnel, Beer-Lambert depth-based color absorption (emerald-amber shallows
 *   revealing submerged timber -> deep glacial turquoise-teal) + underwater caustics
 * - Animated shoreline foam, dual-lobe sun/moon sparkles, interactive concentric wake/ripple
 *   rings around player & impacts, raindrop ripples, and underwater Snell's window!
 * - Flowing mountain creek ribbon mesh from CREEK_START (-28, -118) to CREEK_END (2, -38)
 *   with animated rapid whitewater foam.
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

  // Real-time planar reflection render target & mirrored camera
  private reflectionTarget: THREE.WebGLRenderTarget | null = null;
  private mirrorCamera: THREE.PerspectiveCamera;
  private readonly reflectionMatrix = new THREE.Matrix4();
  private readonly clipPlaneAboveWater: THREE.Plane;
  private sceneRef: THREE.Scene | null = null;

  // Quality & reflection configuration
  private qualityPreset: QualityPreset = 'high';
  private reflectionsEnabled = true;
  private reflectionEnabledUniform = 1.0;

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

  // Reusable math objects (zero per-frame GC)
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

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'WaterSystem';
    this.mirrorCamera = new THREE.PerspectiveCamera(68, 16 / 9, 0.15, 1200);
    this.clipPlaneAboveWater = new THREE.Plane(
      new THREE.Vector3(0, 1, 0),
      -(WORLD_CONFIG.LAKE_LEVEL - 0.1)
    );

    for (let i = 0; i < MAX_RIPPLES; i++) {
      this.ripples.push({ x: 0, z: 0, startTime: -100, strength: 0, active: false });
      this.rippleUniformArray.push(new THREE.Vector4(0, 0, -100, 0));
    }
  }

  public init(assets: LoadedAssets, terrain: TerrainSystem, renderer: THREE.WebGLRenderer): void {
    this.assets = assets;
    this.terrain = terrain;
    this.renderer = renderer;

    this.clearMeshes();
    this.createReflectionTarget(this.getReflectionResolution(this.qualityPreset));

    // 1. Build Mirrorwater Tarn Gerstner lake mesh & shader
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

  public setQuality(preset: QualityPreset, reflectionsEnabled: boolean): void {
    this.qualityPreset = preset;
    this.reflectionsEnabled = reflectionsEnabled;
    this.reflectionEnabledUniform = reflectionsEnabled ? 1.0 : 0.0;

    const targetSize = this.getReflectionResolution(preset);
    if (this.reflectionTarget && (this.reflectionTarget.width !== targetSize || this.reflectionTarget.height !== targetSize)) {
      this.createReflectionTarget(targetSize);
      if (this.lakeMaterial && this.reflectionTarget) {
        this.lakeMaterial.uniforms.uReflectionMap.value = this.reflectionTarget.texture;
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
    playerSwimming: boolean
  ): void {
    if (!this.lakeMaterial || !this.creekMaterial || !this.terrain) return;
    this.lastElapsed = elapsed;

    // Smooth wind direction transitions
    const windBlend = clamp(dt * 2.0, 0, 1);
    this.currentWindX += (atmo.windDirX - this.currentWindX) * windBlend;
    this.currentWindZ += (atmo.windDirZ - this.currentWindZ) * windBlend;

    // Update sun/moon effective lighting direction & intensity
    const isNight = atmo.isNight;
    const sunElev = atmo.sunElevation;
    let lightY = Math.sin(sunElev);
    if (lightY < 0.08) {
      // Moonlight opposite sun at night
      this._sunDir.set(-atmo.sunDirection.x, Math.max(0.25, Math.abs(lightY)), -atmo.sunDirection.z).normalize();
    } else {
      this._sunDir.set(atmo.sunDirection.x, Math.max(0.08, atmo.sunDirection.y), atmo.sunDirection.z).normalize();
    }

    const sunIntensity = isNight
      ? 0.68 * (1.0 - atmo.cloudCover * 0.55)
      : clamp(atmo.sunIntensity * (1.0 - atmo.cloudCover * 0.58), 0.08, 2.4);
    const sunCol = isNight
      ? new THREE.Color(0.64, 0.78, 1.0)
      : new THREE.Color(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    const ambCol = isNight
      ? new THREE.Color(
          Math.max(0.14, atmo.ambientColor[0]),
          Math.max(0.22, atmo.ambientColor[1]),
          Math.max(0.36, atmo.ambientColor[2])
        )
      : new THREE.Color(atmo.ambientColor[0], atmo.ambientColor[1], atmo.ambientColor[2]);
    const fogCol = new THREE.Color(
      atmo.fogColor[0] * (isNight ? 0.95 : 1.0),
      atmo.fogColor[1] * (isNight ? 0.95 : 1.0),
      atmo.fogColor[2] * (isNight ? 1.05 : 1.0)
    );

    // Automatic interactive concentric wake/ripple rings when player wades or swims in water!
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

    const isUnderwater = atmo.isUnderwater || camera.position.y < WORLD_CONFIG.LAKE_LEVEL - 0.05 ? 1.0 : 0.0;
    const windStrength = clamp(atmo.windSpeed * 0.85 + atmo.rainIntensity * 0.35, 0.15, 1.6);

    // Update Lake uniforms
    const lu = this.lakeMaterial.uniforms;
    lu.uTime.value = elapsed;
    lu.uWindDir.value.set(this.currentWindX, this.currentWindZ);
    lu.uWindSpeed.value = windStrength;
    lu.uSunDir.value.copy(this._sunDir);
    lu.uSunColor.value.copy(sunCol);
    lu.uSunIntensity.value = sunIntensity;
    lu.uAmbientColor.value.copy(ambCol);
    lu.uFogColor.value.copy(
      isUnderwater > 0.5 ? new THREE.Color(0.03, 0.17, 0.21) : fogCol
    );
    lu.uFogDensity.value = isUnderwater > 0.5 ? 0.068 : atmo.fogDensity;
    lu.uRainIntensity.value = clamp(atmo.rainIntensity, 0, 1);
    lu.uCloudCover.value = clamp(atmo.cloudCover, 0, 1);
    lu.uIsNight.value = isNight ? 1.0 : 0.0;
    lu.uIsUnderwater.value = isUnderwater;
    lu.uPlayerPos.value.set(playerPos.x, playerPos.y, playerPos.z);
    lu.uPlayerSpeed.value = inWater ? playerSpeed : 0.0;
    lu.uPlayerSwimming.value = playerSwimming ? 1.0 : 0.0;
    lu.uRipples.value = this.rippleUniformArray;
    lu.uSkyZenithColor.value.copy(ambCol).lerp(sunCol, 0.22);

    // Update Creek uniforms
    const cu = this.creekMaterial.uniforms;
    cu.uTime.value = elapsed;
    cu.uSunDir.value.copy(this._sunDir);
    cu.uSunColor.value.copy(sunCol);
    cu.uSunIntensity.value = sunIntensity;
    cu.uAmbientColor.value.copy(ambCol);
    cu.uFogColor.value.copy(
      isUnderwater > 0.5 ? new THREE.Color(0.03, 0.17, 0.21) : fogCol
    );
    cu.uFogDensity.value = isUnderwater > 0.5 ? 0.068 : atmo.fogDensity;
    cu.uRainIntensity.value = clamp(atmo.rainIntensity, 0, 1);
    cu.uWetness.value = clamp(atmo.wetness, 0, 1);
    cu.uIsNight.value = isNight ? 1.0 : 0.0;

    // Render real-time planar reflection of sky, mountains, trees, and campfire across y = LAKE_LEVEL!
    if (this.reflectionsEnabled && this.reflectionTarget && this.renderer) {
      const distToLake = Math.hypot(
        camera.position.x - WORLD_CONFIG.LAKE_CENTER.x,
        camera.position.z - WORLD_CONFIG.LAKE_CENTER.z
      );
      const maxReflectDist = this.qualityPreset === 'ultra' ? 210 : this.qualityPreset === 'high' ? 165 : 115;
      const camNearLakePlane = camera.position.y > WORLD_CONFIG.LAKE_LEVEL + 0.08 && camera.position.y < 110;
      const canReflect =
        this.qualityPreset === 'ultra' ||
        camNearLakePlane ||
        isUnderwater > 0.5;

      if (canReflect && (distToLake < maxReflectDist || isUnderwater > 0.5)) {
        const scene = this.resolveScene();
        if (scene) {
          this.renderPlanarReflection(scene, camera, isUnderwater > 0.5);
          lu.uReflectionEnabled.value = 1.0;
        } else {
          lu.uReflectionEnabled.value = 0.0;
        }
      } else {
        lu.uReflectionEnabled.value = 0.0;
      }
    } else {
      lu.uReflectionEnabled.value = 0.0;
    }
  }

  public dispose(): void {
    this.clearMeshes();
    if (this.reflectionTarget) {
      this.reflectionTarget.dispose();
      this.reflectionTarget = null;
    }
  }

  // =========================================================================
  // PRIVATE REAL-TIME PLANAR REFLECTION & MESH BUILDERS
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

  private getReflectionResolution(preset: QualityPreset): number {
    if (preset === 'ultra') return 1024;
    if (preset === 'high') return 768;
    return 512;
  }

  private createReflectionTarget(size: number): void {
    if (this.reflectionTarget) {
      this.reflectionTarget.dispose();
    }
    const supportsHalfFloat = Boolean(this.renderer?.extensions?.has('EXT_color_buffer_float'));
    this.reflectionTarget = new THREE.WebGLRenderTarget(size, size, {
      type: supportsHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
    });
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

  /**
   * Renders the mirrored scene across horizontal plane y = WORLD_CONFIG.LAKE_LEVEL
   * into this.reflectionTarget, updating this.reflectionMatrix for projective sampling.
   */
  private renderPlanarReflection(scene: THREE.Scene, camera: THREE.PerspectiveCamera, isUnderwater: boolean): void {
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
    this.mirrorCamera.updateProjectionMatrix();
    this.mirrorCamera.updateMatrixWorld();

    // Update projective texture matrix: bias * P * V
    this.reflectionMatrix.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    );
    this.reflectionMatrix.multiply(this.mirrorCamera.projectionMatrix);
    this.reflectionMatrix.multiply(this.mirrorCamera.matrixWorldInverse);

    // Render scene into planar reflection target while hiding water surfaces
    const prevTarget = this.renderer.getRenderTarget();
    const prevClipping = this.renderer.clippingPlanes;
    const prevShadowAuto = this.renderer.shadowMap.autoUpdate;
    const prevXr = this.renderer.xr.enabled;

    if (this.lakeMesh) this.lakeMesh.visible = false;
    if (this.creekMesh) this.creekMesh.visible = false;
    // Unbind reflection texture from uniform while rendering into reflectionTarget to prevent WebGL feedback loops
    const prevReflTex = this.lakeMaterial ? this.lakeMaterial.uniforms.uReflectionMap.value : null;
    if (this.lakeMaterial) {
      this.lakeMaterial.uniforms.uReflectionMap.value = null;
    }

    this.renderer.xr.enabled = false;
    this.renderer.shadowMap.autoUpdate = false;
    // Clip submerged terrain below LAKE_LEVEL when reflecting from above so lakebed never blocks sky/mountains
    this.renderer.clippingPlanes = isUnderwater ? [] : [this.clipPlaneAboveWater];

    this.renderer.setRenderTarget(this.reflectionTarget);
    this.renderer.clear();
    this.renderer.render(scene, this.mirrorCamera);

    // Restore exact renderer state
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.clippingPlanes = prevClipping;
    this.renderer.shadowMap.autoUpdate = prevShadowAuto;
    this.renderer.xr.enabled = prevXr;

    if (this.lakeMesh) this.lakeMesh.visible = true;
    if (this.creekMesh) this.creekMesh.visible = true;

    if (this.lakeMaterial) {
      this.lakeMaterial.uniforms.uReflectionMap.value = prevReflTex ?? this.reflectionTarget.texture;
      this.lakeMaterial.uniforms.uReflectionMatrix.value.copy(this.reflectionMatrix);
    }
  }

  /**
   * Builds the high-density Gerstner Mirrorwater Tarn lake mesh & AAA water shader.
   */
  private buildLakeMesh(
    assets: LoadedAssets,
    terrain: TerrainSystem
  ): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
    // Covers Mirrorwater Tarn including SW shallows, East bay, and Creek inlet cove
    const width = 120;
    const depth = 96;
    const cx = 25;
    const cz = -11;

    const geo = new THREE.PlaneGeometry(width, depth, 118, 96);
    geo.rotateX(-Math.PI / 2);
    geo.translate(cx, WORLD_CONFIG.LAKE_LEVEL, cz);

    const heightmapTex = terrain.getHeightmapTexture();
    const waterNormalTex = assets?.waterNormal ?? createFlatNormalTex();
    const causticsTex = assets?.caustics ?? createWhiteNoiseTex();

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uWindDir: { value: new THREE.Vector2(0.65, -0.55) },
        uWindSpeed: { value: 0.4 },
        uLakeLevel: { value: WORLD_CONFIG.LAKE_LEVEL },
        uWorldSize: { value: terrain.size },
        uHalfSize: { value: terrain.halfSize },
        uHeightmap: { value: heightmapTex },
        uWaterNormal: { value: waterNormalTex },
        uCaustics: { value: causticsTex },
        uReflectionMap: { value: this.reflectionTarget ? this.reflectionTarget.texture : waterNormalTex },
        uReflectionMatrix: { value: new THREE.Matrix4() },
        uReflectionEnabled: { value: this.reflectionEnabledUniform },
        uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.6).normalize() },
        uSunColor: { value: new THREE.Color(1.0, 0.92, 0.78) },
        uSunIntensity: { value: 1.6 },
        uAmbientColor: { value: new THREE.Color(0.45, 0.58, 0.72) },
        uSkyZenithColor: { value: new THREE.Color(0.26, 0.48, 0.78) },
        uFogColor: { value: new THREE.Color(0.68, 0.78, 0.86) },
        uFogDensity: { value: 0.0032 },
        uRainIntensity: { value: 0 },
        uCloudCover: { value: 0.25 },
        uIsNight: { value: 0 },
        uIsUnderwater: { value: 0 },
        uPlayerPos: { value: new THREE.Vector3(0, 10, 40) },
        uPlayerSpeed: { value: 0 },
        uPlayerSwimming: { value: 0 },
        uRipples: { value: this.rippleUniformArray },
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
        varying float vBaseDepth;
        varying vec2 vHeightUv;

        // Single Gerstner wave contribution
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

          // Sample terrain depth underneath vertex to damp waves smoothly in shallows
          vec2 hUv = (wp0.xz + uHalfSize) / uWorldSize;
          float groundY = texture2D(uHeightmap, clamp(hUv, vec2(0.002), vec2(0.998))).r;
          float depth = max(0.0, uLakeLevel - groundY);
          float shallowDamp = smoothstep(0.0, 1.35, depth);

          vec2 wd = normalize(uWindDir + vec2(0.0001, 0.0001));
          vec2 wp1 = wd;
          vec2 wp2 = vec2(-wd.y, wd.x) * 0.82 + wd * 0.32;
          vec2 wp3 = vec2(wd.x * 0.4 - wd.y * 0.9, wd.x * 0.9 + wd.y * 0.4);
          vec2 wp4 = vec2(wd.y * 0.75 - wd.x * 0.65, -wd.x * 0.75 - wd.y * 0.65);

          float windAmp = (0.55 + uWindSpeed * 0.95) * mix(0.28, 1.0, shallowDamp);

          vec3 disp = vec3(0.0);
          vec3 tang = vec3(1.0, 0.0, 0.0);
          vec3 bino = vec3(0.0, 0.0, 1.0);

          gerstnerWave(wp0.xz, wp1, 0.045, 14.5, 0.72, uTime, windAmp, disp, tang, bino);
          gerstnerWave(wp0.xz, wp2, 0.032, 8.2,  0.88, uTime, windAmp, disp, tang, bino);
          gerstnerWave(wp0.xz, wp3, 0.024, 4.4,  1.05, uTime, windAmp, disp, tang, bino);
          gerstnerWave(wp0.xz, wp4, 0.018, 2.3,  1.18, uTime, windAmp * 0.9, disp, tang, bino);

          // Keep displacement clean and authentic for a serene alpine glacial lake
          disp.y *= 0.68;
          vec3 displacedWorld = wp0.xyz + disp;

          vWorldPos = displacedWorld;
          vGerstnerNormal = normalize(cross(bino, tang));
          vBaseDepth = depth;
          vHeightUv = hUv;
          vMirrorCoord = uReflectionMatrix * vec4(displacedWorld.x, uLakeLevel, displacedWorld.z, 1.0);

          gl_Position = projectionMatrix * viewMatrix * vec4(displacedWorld, 1.0);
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

        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform vec3 uAmbientColor;
        uniform vec3 uSkyZenithColor;
        uniform vec3 uFogColor;
        uniform float uFogDensity;
        uniform float uRainIntensity;
        uniform float uCloudCover;
        uniform float uIsNight;
        uniform float uIsUnderwater;

        uniform vec3 uPlayerPos;
        uniform float uPlayerSpeed;
        uniform float uPlayerSwimming;
        uniform vec4 uRipples[${MAX_RIPPLES}];

        varying vec3 vWorldPos;
        varying vec3 vGerstnerNormal;
        varying vec4 vMirrorCoord;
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

        // Expanding concentric raindrop impact ripples across Mirrorwater Tarn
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

        // Interactive concentric ripples (player wake + dynamic splashes/impacts)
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
            foam += max(0.0, sin(diff * 9.5)) * band * decay * 0.55;
          }

          // Continuous subtle concentric wake ring around player while swimming/wading
          if (uPlayerSpeed > 0.15) {
            vec2 dPl = wp - uPlayerPos.xz;
            float rPl = length(dPl);
            if (rPl < 3.2) {
              float fall = exp(-rPl * 1.15) * clamp(uPlayerSpeed * 0.28, 0.0, 1.2);
              float ring = sin(rPl * 9.0 - uTime * 6.2) * fall;
              nOffset += (dPl / max(rPl, 0.001)) * ring * 0.45;
              foam += (1.0 - smoothstep(0.0, 1.25, rPl)) * clamp(uPlayerSpeed * 0.16, 0.0, 0.55);
            }
          }

          return vec3(nOffset, foam);
        }

        void main() {
          // Sculpted shoreline clipping directly against terrain heightmap texture!
          vec2 hUv = (vWorldPos.xz + uHalfSize) / uWorldSize;
          float groundY = texture2D(uHeightmap, clamp(hUv, vec2(0.002), vec2(0.998))).r;
          float waterDepth = vWorldPos.y - groundY;

          if (waterDepth < -0.16) discard;

          // Soft clip against bounding box perimeter of lake mesh (in case lake ever touches outer margin)
          vec2 edgeDist = min(hUv, 1.0 - hUv);
          if (edgeDist.x < 0.006 || edgeDist.y < 0.006) discard;

          float shoreAlpha = smoothstep(-0.18, 0.14, waterDepth);
          float shallowFactor = smoothstep(0.0, 1.25, waterDepth);

          vec3 V = normalize(cameraPosition - vWorldPos);
          float distCam = length(cameraPosition - vWorldPos);

          // Domain-warped rotated multi-scale scrolling water normals (ZERO repeating grid artifacts!)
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

          // Add interactive concentric ripples & raindrop ripples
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
          // UNDERWATER VIEWING: Snell's Window & Total Internal Reflection!
          // =====================================================================
          if (!gl_FrontFacing || uIsUnderwater > 0.5) {
            vec3 I = normalize(vWorldPos - cameraPosition);
            float cosTheta = clamp(dot(I, vec3(0.0, 1.0, 0.0)), 0.0, 1.0);
            // Refractive index of water = 1.333 => critical cos(theta_c) ~ 0.6614
            float snellWindow = smoothstep(0.61, 0.77, cosTheta);

            // Project distorted planar reflection (sky/mountains above!) through Snell's Window
            vec2 mirrorUv = vMirrorCoord.xy / max(vMirrorCoord.w, 0.0001);
            mirrorUv += N.xz * 0.08;
            vec3 aboveView = (uReflectionEnabled > 0.5 && vMirrorCoord.w > 0.0001)
              ? texture2D(uReflectionMap, clamp(mirrorUv, vec2(0.004), vec2(0.996))).rgb
              : mix(uSkyZenithColor * 1.4, uSunColor * 1.3, 0.35);

            // Refracted sunburst inside Snell's window
            vec3 refrSun = normalize(uSunDir + vec3(N.x * 0.35, 0.0, N.z * 0.35));
            float sunAlign = max(dot(I, refrSun), 0.0);
            float sunBurst = pow(sunAlign, 18.0) * 0.8 + pow(sunAlign, 90.0) * 2.2;

            // Total internal reflection outside critical cone: shimmering turquoise emerald ripples
            float tirPattern = 0.5 + 0.5 * sin(vWorldPos.x * 1.8 + N.x * 8.0 + uTime * 2.0) * cos(vWorldPos.z * 1.8 + N.z * 8.0);
            vec3 tirColor = mix(vec3(0.025, 0.15, 0.18), vec3(0.08, 0.34, 0.36), tirPattern * 0.65) * (0.45 + 0.55 * uSunIntensity);

            vec3 underwaterSurface = mix(tirColor, aboveView * 1.15 + uSunColor * sunBurst * uSunIntensity, snellWindow);

            // Smooth underwater depth fog absorption from camera to water surface (zero harsh edge!)
            float uwDist = length(vWorldPos - cameraPosition);
            vec3 uwDeep = vec3(0.025, 0.16, 0.21);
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
          float fresnel = 0.02 + 0.98 * pow(1.0 - NdotV, 5.0);
          fresnel = clamp(fresnel, 0.02, 0.95);

          // Real-Time Planar Reflection with subtle organic wave-slope UV distortion!
          vec3 reflectionColor;
          if (uReflectionEnabled > 0.5 && vMirrorCoord.w > 0.0001) {
            vec2 mirrorUv = vMirrorCoord.xy / vMirrorCoord.w;
            float distortAmt = mix(0.014, 0.0038, smoothstep(0.0, 32.0, distCam)) * (0.45 + uWindSpeed * 0.75);
            mirrorUv += N.xz * distortAmt;
            vec2 safeUv = clamp(mirrorUv, vec2(0.003), vec2(0.997));
            reflectionColor = texture2D(uReflectionMap, safeUv).rgb;
          } else {
            // Analytical alpine sky reflection fallback when planar reflections disabled
            vec3 R = reflect(-V, N);
            float rY = clamp(R.y, 0.0, 1.0);
            vec3 horizonRefl = mix(uFogColor, uSunColor * 0.85, pow(max(dot(R, uSunDir), 0.0), 4.0));
            reflectionColor = mix(horizonRefl, uSkyZenithColor * 1.1, pow(rY, 0.55));
          }

          // Subtle reflection cloud/sun overcast softening
          reflectionColor = mix(reflectionColor, uFogColor * 0.85, uCloudCover * 0.25 + uRainIntensity * 0.22);

          // Beer-Lambert depth-based color absorption:
          // Crystal-clear emerald-amber shallows -> luminous glacial emerald -> deep turquoise-teal trough!
          float cosRefr = max(0.32, NdotV);
          float opticalDepth = max(0.0, waterDepth) / cosRefr;

          // Natural glacial scatter color ramp (warm emerald-amber shallows -> deep glacial turquoise-teal)
          vec3 shallowWaterCol = vec3(0.19, 0.34, 0.26); // crystal-clear amber-emerald shallows revealing drowned timber!
          vec3 midWaterCol     = vec3(0.04, 0.22, 0.21); // luminous glacial jade-emerald
          vec3 deepWaterCol    = vec3(0.012, 0.105, 0.148); // deep glacial turquoise-teal

          vec3 waterBodyColor = mix(shallowWaterCol, midWaterCol, smoothstep(0.5, 2.5, waterDepth));
          waterBodyColor = mix(waterBodyColor, deepWaterCol, smoothstep(1.9, 4.6, waterDepth));

          // Underwater sunlit caustics dancing in shallows!
          float caustic = 0.0;
          if (waterDepth < 3.5) {
            vec2 cUv1 = vWorldPos.xz * 0.14 + vec2(uTime * 0.04, uTime * 0.028) + N.xz * 0.15;
            vec2 cUv2 = vWorldPos.xz * 0.19 - vec2(uTime * 0.032, -uTime * 0.036) - N.xz * 0.12;
            float c1 = texture2D(uCaustics, cUv1).r;
            float c2 = texture2D(uCaustics, cUv2).g;
            caustic = pow(clamp(min(c1, c2) * 1.45, 0.0, 1.0), 1.4);
            caustic *= exp(-waterDepth * 0.78) * (1.0 - smoothstep(1.6, 3.4, waterDepth));
          }

          // Light the water body with sun + sky ambient (rich emerald glow in sunlight, deep moody alpine blue at night)
          float dayLight = clamp(uSunIntensity * (1.0 - uCloudCover * 0.45), 0.14, 1.8);
          vec3 litWaterBody = waterBodyColor * (uAmbientColor * 1.32 + uSunColor * dayLight * 0.56);
          litWaterBody += uSunColor * caustic * 0.48 * dayLight;

          // Beer-Lambert transmission alpha: crystal clear in shallows revealing real 3D submerged timber & pebbles,
          // deeply opaque & turquoise in the glacial trough!
          vec3 transmittance = exp(-opticalDepth * vec3(0.78, 0.25, 0.32));
          float clarityAlpha = clamp(1.0 - dot(transmittance, vec3(0.32, 0.46, 0.22)) * 0.74, 0.22, 0.97);

          // Combine transmitted water body + Schlick Fresnel planar reflection
          vec3 color = mix(litWaterBody, reflectionColor, fresnel);

          // Crisp Sun / Moon Sparkles dancing across Gerstner facets!
          vec3 H = normalize(uSunDir + V);
          float NdotH = max(dot(N, H), 0.0);
          // Two-lobe sun specular: crisp glossy glint + razor-sharp sparkling alpine diamonds
          float specBroad = pow(NdotH, mix(90.0, 48.0, uWindSpeed * 0.5)) * 0.75;
          float specSparkle = pow(NdotH, 650.0) * 4.2;
          // Micro-sparkle twinkle
          float twinkle = 0.75 + 0.25 * sin(vWorldPos.x * 29.0 + uTime * 5.0) * cos(vWorldPos.z * 31.0 - uTime * 4.3);
          float sunVis = clamp(uSunIntensity * (1.0 - uCloudCover * 0.65) * (1.0 - uRainIntensity * 0.72), 0.0, 2.2);
          color += uSunColor * (specBroad + specSparkle * twinkle) * sunVis * (0.35 + 0.65 * fresnel);

          // Animated Shoreline Foam lapping onto pebbles & wake/impact ripples!
          float lapWave = sin(uTime * 2.2 + vWorldPos.x * 1.4 + vWorldPos.z * 1.1) * 0.5 + 0.5;
          float foamNoise = wNoise(vWorldPos.xz * 1.85 + vec2(uTime * 0.18, -uTime * 0.14)) * 0.6
                          + wNoise(vWorldPos.xz * 4.2 - vec2(uTime * 0.22, uTime * 0.19)) * 0.4;
          float shoreBand = 1.0 - smoothstep(0.04, 0.34 + uRainIntensity * 0.14, abs(waterDepth - 0.04 * lapWave));
          float shoreFoam = shoreBand * smoothstep(0.32, 0.74, foamNoise + lapWave * 0.22) * (0.52 + uRainIntensity * 0.35);
          float rippleFoam = clamp(interRip.z * 0.75, 0.0, 0.85);
          float totalFoam = clamp(shoreFoam + rippleFoam, 0.0, 0.92);
          vec3 foamColor = mix(vec3(0.86, 0.91, 0.94), uSunColor * 0.96, 0.25) * (0.28 + 0.72 * clamp(dayLight, 0.0, 1.2));
          color = mix(color, foamColor, totalFoam);

          // Blend alpha: reflection is opaque in appearance, shallows stay transparent revealing drowned pines,
          // deep water is rich & solid, shoreline edge fades softly onto wet pebbles
          float reflOpacity = mix(clarityAlpha, 0.96, fresnel * 0.88);
          reflOpacity = max(reflOpacity, totalFoam * 0.92);
          float finalAlpha = clamp(reflOpacity * shoreAlpha, 0.0, 0.99);

          // Exponential distance fog so lake edges melt seamlessly into alpine valley mist
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * distCam * distCam);
          color = mix(color, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(color, finalAlpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });

    return { mesh: new THREE.Mesh(geo, material), material };
  }

  /**
   * Builds the flowing mountain creek ribbon mesh from CREEK_START (-28, -118) down to CREEK_END (2, -38)
   * with animated rapid whitewater foam and heightmap shoreline clipping!
   */
  private buildCreekMesh(
    assets: LoadedAssets,
    terrain: TerrainSystem
  ): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
    const longSegs = 120;
    const crossSegs = 8;
    const vertCount = (longSegs + 1) * (crossSegs + 1);

    const positions = new Float32Array(vertCount * 3);
    const streamUv = new Float32Array(vertCount * 2);
    const rapidAttr = new Float32Array(vertCount);

    for (let i = 0; i <= longSegs; i++) {
      const t = i / longSegs;
      terrain.getCreekPoint(t, this._tmpCreekPt);
      terrain.getCreekTangent(t, this._tmpCreekTan);
      const halfW = terrain.getCreekHalfWidth(t) * 1.24; // slightly wider so heightmap clips cleanly to banks
      const rapid = terrain.getCreekRapidFactor(t);

      // Perpendicular horizontal vector across the stream width
      const perpX = -this._tmpCreekTan.z;
      const perpZ = this._tmpCreekTan.x;

      // Slight vertical offset above creek bed, dipping smoothly into Mirrorwater Tarn at t -> 1
      const mergeDip = smoothstepLocal(0.94, 1.0, t) * 0.14;
      const yBase = this._tmpCreekPt.y + 0.045 - mergeDip;

      for (let j = 0; j <= crossSegs; j++) {
        const s = (j / crossSegs) * 2.0 - 1.0; // -1..1 across creek width
        const idx = i * (crossSegs + 1) + j;

        positions[idx * 3] = this._tmpCreekPt.x + perpX * (s * halfW);
        positions[idx * 3 + 1] = yBase + Math.sin(s * Math.PI) * 0.025;
        positions[idx * 3 + 2] = this._tmpCreekPt.z + perpZ * (s * halfW);

        streamUv[idx * 2] = s * 0.5 + 0.5;
        streamUv[idx * 2 + 1] = t;
        rapidAttr[idx] = rapid;
      }
    }

    // Build upward-facing ribbon triangles
    const indices = new Uint32Array(longSegs * crossSegs * 6);
    let ptr = 0;
    const stride = crossSegs + 1;
    for (let i = 0; i < longSegs; i++) {
      for (let j = 0; j < crossSegs; j++) {
        const a = i * stride + j;
        const b = i * stride + j + 1;
        const c = (i + 1) * stride + j;
        const d = (i + 1) * stride + j + 1;
        // Check winding: let's orient cleanly DoubleSide in shader anyway, and keep CCW upward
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
      depthWrite: false,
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
        uSunColor: { value: new THREE.Color(1.0, 0.92, 0.78) },
        uSunIntensity: { value: 1.5 },
        uAmbientColor: { value: new THREE.Color(0.45, 0.58, 0.72) },
        uFogColor: { value: new THREE.Color(0.68, 0.78, 0.86) },
        uFogDensity: { value: 0.0032 },
        uRainIntensity: { value: 0 },
        uWetness: { value: 0 },
        uIsNight: { value: 0 },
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
          // Subtle flowing surface turbulence wave along cascade rapids
          float wave = sin(aStreamUv.y * 95.0 - uTime * 8.5 + aStreamUv.x * 4.0) * (0.014 + aRapid * 0.032);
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
        uniform float uFogDensity;
        uniform float uRainIntensity;
        uniform float uWetness;
        uniform float uIsNight;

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
          // Clip creek cleanly against sculpted terrain heightmap
          vec2 hUv = (vWorldPos.xz + uHalfSize) / uWorldSize;
          float groundY = texture2D(uHeightmap, clamp(hUv, vec2(0.002), vec2(0.998))).r;
          float depth = vWorldPos.y - groundY;
          if (depth < -0.18) discard;

          float bankAlpha = smoothstep(-0.16, 0.08, depth);
          float edgeFade = smoothstep(0.0, 0.14, vStreamUv.x) * (1.0 - smoothstep(0.86, 1.0, vStreamUv.x));
          float endFade = 1.0 - smoothstep(0.94, 1.0, vStreamUv.y);

          // Rapidly scrolling dual flow normals downstream
          float flowSpeed = 2.4 + vRapid * 2.2 + uRainIntensity * 0.6;
          vec2 flowUv1 = vec2(vStreamUv.x * 1.4, vStreamUv.y * 16.0 - uTime * flowSpeed);
          vec2 flowUv2 = vec2(vStreamUv.x * 2.1 + 0.37, vStreamUv.y * 26.0 - uTime * (flowSpeed * 1.25));
          vec3 n1 = texture2D(uWaterNormal, flowUv1).xyz * 2.0 - 1.0;
          vec3 n2 = texture2D(uWaterNormal, flowUv2).xyz * 2.0 - 1.0;
          vec2 nPerturb = (n1.xy + n2.xy) * (0.28 + vRapid * 0.35);

          vec3 N = normalize(vec3(nPerturb.x * 0.45, 1.0, nPerturb.y * 0.45));

          // Fast-flowing alpine meltwater color: amber-pebble edges -> clear glacial brook jade
          float depthFactor = smoothstep(0.0, 0.48, depth);
          vec3 shallowBrook = vec3(0.14, 0.22, 0.19);
          vec3 deepBrook    = vec3(0.04, 0.19, 0.22);
          vec3 waterCol = mix(shallowBrook, deepBrook, depthFactor);

          // Flowing foam noise for rapid whitewater & rocky banks!
          float f1 = cNoise(vec2(vStreamUv.x * 5.0, vStreamUv.y * 42.0 - uTime * (flowSpeed * 1.35)));
          float f2 = cNoise(vec2(vStreamUv.x * 11.0 + 4.2, vStreamUv.y * 78.0 - uTime * (flowSpeed * 1.85)));
          float foamPattern = f1 * 0.55 + f2 * 0.45;

          // Animated rapid whitewater foam erupting on cascade ledges & shallow stones
          float rapidFoam = smoothstep(0.24, 0.85, vRapid) * smoothstep(0.28, 0.76, foamPattern + vRapid * 0.38);
          float bankFoam = (1.0 - smoothstep(0.02, 0.22, depth)) * smoothstep(0.45, 0.82, foamPattern) * 0.62;
          float totalFoam = clamp(rapidFoam + bankFoam, 0.0, 0.95);

          // Lighting & crisp stream sun sparkles
          vec3 V = normalize(cameraPosition - vWorldPos);
          vec3 H = normalize(uSunDir + V);
          float fresnel = 0.04 + 0.92 * pow(1.0 - max(dot(N, V), 0.0), 4.5);
          float spec = pow(max(dot(N, H), 0.0), 140.0) * 2.6 * clamp(uSunIntensity, 0.1, 2.0);

          float lightAmt = clamp(uSunIntensity, 0.14, 1.6);
          vec3 litWater = waterCol * (uAmbientColor * 1.25 + uSunColor * lightAmt * 0.55);
          litWater = mix(litWater, uFogColor * 1.15, fresnel * 0.55);
          litWater += uSunColor * spec;

          // Bright alpine whitewater foam tint
          vec3 foamCol = vec3(0.90, 0.94, 0.97) * (0.26 + 0.74 * clamp(lightAmt, 0.0, 1.25));
          vec3 finalCol = mix(litWater, foamCol, totalFoam);

          float alpha = mix(0.56, 0.95, clamp(totalFoam + fresnel * 0.5 + depthFactor * 0.35, 0.0, 1.0));
          alpha *= bankAlpha * mix(0.7, 1.0, edgeFade) * mix(0.3, 1.0, endFade);

          float distCam = length(cameraPosition - vWorldPos);
          float fogFactor = 1.0 - exp(-uFogDensity * uFogDensity * distCam * distCam);
          finalCol = mix(finalCol, uFogColor, clamp(fogFactor, 0.0, 1.0));

          gl_FragColor = vec4(finalCol, clamp(alpha, 0.0, 0.98));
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
