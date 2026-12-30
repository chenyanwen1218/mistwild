import * as THREE from 'three';
import type { LoadedAssets, PbrTextureSet } from '../assets/TextureLibrary';
import {
  WORLD_CONFIG,
  type AtmosphereState,
  type Vec3,
} from '../types/game';
import type { TerrainSystem } from './TerrainSystem';
import { clamp, createSeededRng } from './noise';

export interface LandmarkCollider {
  x: number;
  z: number;
  radius: number;
}

interface StaticBatchEntry {
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
}

/**
 * AAA Batched Environmental Storytelling Landmark Props System (<25 Draw Calls total!):
 * - Static sub-meshes across all 5 landmarks are merged by PBR material (`mergeStaticGeometries`)
 *   with guaranteed `uv1` vertex attributes so `aoMap` works cleanly in Three.js r172!
 * - Trailhead Overlook Cairn positioned off-center-left (-18.5, 35.5) so it frames the opening
 *   vista without blocking the Spawn camera at (-14, 38); carved Chinese directional signpost at
 *   (-7.8, 32.8) cleanly faces the trail with crisp legible calligraphy.
 * - Submerged drowned pines & driftwood along Mirrorwater Tarn shallows.
 * - Abandoned Surveyor Camp (34, -38): half-collapsed timber frame, wind-fluttering canvas tarp,
 *   stone hearth (`surveyorFirePos`), hanging iron kettle, rusted supply crate (`rustCachePos`) & bench.
 * - Ancient Standing Stones mossy monolith circle (-58, -20).
 * - Upgraded Frostspire Summit Beacon (-64, -78): dramatic stone beacon ring, fluttering weathered
 *   alpine banner, glowing ember bed & valley-visible night signal glow when `setSummitBeaconLit(true)`.
 */
export class LandmarkProps {
  public readonly group: THREE.Group;

  public rustCachePos: Vec3 = { x: 36.6, y: 3.55, z: -36.0 };
  public surveyorFirePos: Vec3 = { x: 31.4, y: 3.55, z: -36.4 };
  public standingStonesPos: Vec3 = { x: -58, y: 9.5, z: -20 };
  public summitBeaconPos: Vec3 = { x: -64, y: 34.0, z: -78 };
  public overlookCairnPos: Vec3 = { x: -18.5, y: 6.5, z: 35.5 };
  public surveyorShelterPos: Vec3 = { x: 34.4, y: 3.55, z: -39.6 };
  public readonly colliders: LandmarkCollider[] = [];

  // Animated & dynamic props (kept separate from static merged batches)
  private readonly submergedMeshes: THREE.Mesh[] = [];
  private tarpMesh: THREE.Mesh | null = null;
  private tarpBasePositions: Float32Array | null = null;
  private tarpMaterial: THREE.MeshStandardMaterial | null = null;
  private kettlePivot: THREE.Group | null = null;
  private pennantMesh: THREE.Mesh | null = null;
  private pennantBasePositions: Float32Array | null = null;
  private rustCacheLid: THREE.Group | null = null;
  private rustCacheOpened = false;
  private rustCacheLidAngle = 0;
  private summitEmberMesh: THREE.Mesh | null = null;
  private summitEmberMat: THREE.MeshStandardMaterial | null = null;
  private summitFlameGroup: THREE.Group | null = null;
  private summitFlameCoreMat: THREE.ShaderMaterial | null = null;
  private summitHaloMat: THREE.SpriteMaterial | null = null;
  private summitGlowPoolMesh: THREE.Mesh | null = null;
  private summitGlowPoolMat: THREE.MeshBasicMaterial | null = null;
  private summitBeaconLit = false;

  private weatherableMaterials: Array<{ mat: THREE.MeshStandardMaterial; baseRoughness: number; baseColor: THREE.Color }> = [];
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.Material[] = [];
  private disposedTextures: THREE.Texture[] = [];
  private animFrameCount = 0;
  private initialized = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'LandmarkProps';
  }

  public init(terrain: TerrainSystem, assets: LoadedAssets): void {
    this.clearGroup();
    this.colliders.length = 0;
    this.weatherableMaterials.length = 0;

    const mats = this.createSharedMaterials(assets);

    // Central static batch accumulators keyed by material (and shadow flag)
    const staticBatches = new Map<THREE.MeshStandardMaterial, StaticBatchEntry[]>();
    const submergedBatches = new Map<THREE.MeshStandardMaterial, StaticBatchEntry[]>();
    const gltfPlacements = new Map<string, Array<{ pos: THREE.Vector3; rotY: number; scale: number }>>();

    const addStaticMesh = (mesh: THREE.Mesh, submerged = false) => {
      mesh.updateMatrixWorld(true);
      const targetMap = submerged ? submergedBatches : staticBatches;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const list = targetMap.get(mat);
      const entry: StaticBatchEntry = {
        geometry: mesh.geometry,
        matrix: mesh.matrixWorld.clone(),
      };
      if (list) list.push(entry);
      else targetMap.set(mat, [entry]);
    };

    const queueGltf = (modelKey: string, x: number, y: number, z: number, rotY: number, scale: number) => {
      if (!assets?.models?.[modelKey]) return;
      const list = gltfPlacements.get(modelKey);
      const item = { pos: new THREE.Vector3(x, y, z), rotY, scale };
      if (list) list.push(item);
      else gltfPlacements.set(modelKey, [item]);
    };

    // Build all 5 landmark zones into static batches + minimal dynamic props
    this.buildTrailheadOverlook(terrain, mats, addStaticMesh, queueGltf);
    this.buildMirrorwaterShoreAndDrownedPines(terrain, mats, addStaticMesh, queueGltf);
    this.buildAbandonedSurveyorCamp(terrain, mats, addStaticMesh, queueGltf);
    this.buildStandingStonesCircle(terrain, mats, addStaticMesh, queueGltf);
    this.buildFrostspireSummitBeacon(terrain, mats, addStaticMesh, queueGltf);

    // Flush merged static batches -> 1 Draw Call per material across the ENTIRE world!
    let batchIdx = 0;
    staticBatches.forEach((entries, mat) => {
      const mergedGeo = mergeStaticGeometries(entries);
      if (!mergedGeo) return;
      this.ownedGeometries.push(mergedGeo);
      const mesh = new THREE.Mesh(mergedGeo, mat);
      mesh.name = `LandmarkBatch_${mat.name || batchIdx++}`;
      // Avoid unnecessary shadow casting on tiny shoreline pebbles / far props while keeping structures shadowed
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    });

    // Flush submerged drowned pine batches (stored separately so WaterSystem can hide during refraction if needed)
    submergedBatches.forEach((entries, mat) => {
      const mergedGeo = mergeStaticGeometries(entries);
      if (!mergedGeo) return;
      this.ownedGeometries.push(mergedGeo);
      const mesh = new THREE.Mesh(mergedGeo, mat);
      mesh.name = `LandmarkSubmerged_${mat.name || 'wood'}`;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      this.submergedMeshes.push(mesh);
      this.group.add(mesh);
    });

    // Build InstancedMesh pools for all decimated GLTF props (~5 Draw Calls total!)
    this.buildInstancedGltfProps(assets, gltfPlacements);

    // Attach animated/dynamic landmark props (tarp, kettle, crate lid, summit banner & beacon flame)
    this.attachDynamicPropsToGroup();

    this.initialized = true;
  }

  public setRustCacheOpened(opened: boolean): void {
    this.rustCacheOpened = opened;
  }

  public setSummitBeaconLit(lit: boolean): void {
    this.summitBeaconLit = lit;
    if (this.summitEmberMesh) {
      this.summitEmberMesh.visible = lit;
    }
    if (this.summitFlameGroup) {
      this.summitFlameGroup.visible = lit;
    }
    if (this.summitGlowPoolMesh) {
      this.summitGlowPoolMesh.visible = lit;
    }
  }

  /**
   * Returns active landmark fire sources (e.g. Frostspire Summit Beacon when lit) so WaterSystem
   * can project shimmering firelight reflections across Mirrorwater Tarn!
   */
  public getActiveFireSources(): Array<{ pos: Vec3; intensity: number }> {
    if (!this.summitBeaconLit) return [];
    return [
      {
        pos: {
          x: this.summitBeaconPos.x,
          y: this.summitBeaconPos.y + 1.4,
          z: this.summitBeaconPos.z,
        },
        intensity: 1.35,
      },
    ];
  }

  public getSubmergedObjects(): THREE.Object3D[] {
    return this.submergedMeshes;
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState, playerPos?: Vec3): void {
    if (!this.initialized) return;
    this.animFrameCount++;

    const windSpeed = clamp(atmo.windSpeed, 0, 1.5);
    const windX = atmo.windDirX;
    const windZ = atmo.windDirZ;
    const wetness = clamp(atmo.wetness, 0, 1);
    const flutterAmt = 0.28 + windSpeed * 1.25 + atmo.rainIntensity * 0.35;

    // Distance-gate cloth & banner vertex updates (massive CPU savings when far away!)
    const campNear = !playerPos || Math.hypot(playerPos.x - 34, playerPos.z - -38) < 82;
    const summitNear = !playerPos || Math.hypot(playerPos.x - -64, playerPos.z - -78) < 135;
    const recalcNormals = this.animFrameCount % 2 === 0;

    // 1. Wind-fluttering canvas tarp on Abandoned Surveyor Camp
    if (campNear && this.tarpMesh && this.tarpBasePositions) {
      const posAttr = this.tarpMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.tarpBasePositions;
      for (let i = 0; i < arr.length; i += 3) {
        const bx = base[i];
        const by = base[i + 1];
        const bz = base[i + 2];
        const hangFactor = clamp(1.0 - (by + 0.15) * 1.1, 0.05, 1.0) * clamp((bz + 0.55) * 1.35, 0.1, 1.0);
        const wave1 = Math.sin(elapsed * (3.2 + windSpeed * 3.5) + bx * 3.4 + bz * 2.2);
        const wave2 = Math.cos(elapsed * (5.1 + windSpeed * 4.0) - bx * 5.1 + bz * 4.3);
        const flap = (wave1 * 0.026 + wave2 * 0.012) * flutterAmt * hangFactor;
        arr[i] = bx + wave2 * 0.009 * flutterAmt * hangFactor * windX;
        arr[i + 1] = by + flap * 0.55;
        arr[i + 2] = bz + flap + wave1 * 0.011 * flutterAmt * hangFactor * windZ;
      }
      posAttr.needsUpdate = true;
      if (recalcNormals) this.tarpMesh.geometry.computeVertexNormals();
    }

    // 2. Wind-swaying hanging iron kettle above Surveyor Camp hearth
    if (campNear && this.kettlePivot) {
      const swayX = Math.sin(elapsed * (2.1 + windSpeed * 1.8)) * (0.03 + windSpeed * 0.065);
      const swayZ = Math.cos(elapsed * (1.7 + windSpeed * 1.5)) * (0.02 + windSpeed * 0.05);
      this.kettlePivot.rotation.x = swayX;
      this.kettlePivot.rotation.z = swayZ;
    }

    // 3. Wind-fluttering weathered alpine signal banner on Frostspire Summit
    if (summitNear && this.pennantMesh && this.pennantBasePositions) {
      const posAttr = this.pennantMesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const arr = posAttr.array as Float32Array;
      const base = this.pennantBasePositions;
      for (let i = 0; i < arr.length; i += 3) {
        const bx = base[i];
        const by = base[i + 1];
        const freeEnd = clamp(bx / 1.85, 0, 1);
        const wave =
          Math.sin(elapsed * (5.8 + windSpeed * 4.8) - bx * 5.2) * 0.12 * flutterAmt * freeEnd +
          Math.cos(elapsed * (9.5 + windSpeed * 5.0) - bx * 9.4) * 0.03 * flutterAmt * freeEnd;
        arr[i + 1] = by + wave * 0.42 - freeEnd * freeEnd * 0.08;
        arr[i + 2] = base[i + 2] + wave;
      }
      posAttr.needsUpdate = true;
      if (recalcNormals) this.pennantMesh.geometry.computeVertexNormals();
    }

    // 4. Smooth rust supply crate lid animation when looted
    if (this.rustCacheLid) {
      const target = this.rustCacheOpened ? -1.18 : 0.0;
      this.rustCacheLidAngle += (target - this.rustCacheLidAngle) * clamp(dt * 5.0, 0, 1);
      this.rustCacheLid.rotation.x = this.rustCacheLidAngle;
    }

    // 5. Frostspire Summit Beacon dramatic night signal flame & glowing ember bed when lit!
    if (this.summitBeaconLit) {
      const flicker = 0.86 + 0.14 * Math.sin(elapsed * 6.4) * Math.cos(elapsed * 4.3);
      if (this.summitEmberMat) {
        this.summitEmberMat.emissiveIntensity = 3.2 * flicker;
      }
      if (this.summitFlameCoreMat) {
        this.summitFlameCoreMat.uniforms.uTime.value = elapsed;
        this.summitFlameCoreMat.uniforms.uIntensity.value = (atmo.isNight ? 2.1 : 1.45) * flicker;
      }
      if (this.summitHaloMat) {
        const nightBoost = atmo.isNight ? 1.0 : 0.55;
        this.summitHaloMat.opacity = clamp((0.55 + 0.18 * Math.sin(elapsed * 4.8)) * nightBoost, 0.25, 0.92);
      }
      if (this.summitGlowPoolMesh && this.summitGlowPoolMat) {
        this.summitGlowPoolMat.opacity = (atmo.isNight ? 0.58 : 0.32) * flicker;
        const s = 1.0 + 0.05 * Math.sin(elapsed * 5.2);
        this.summitGlowPoolMesh.scale.set(s, s, 1);
      }
    }

    // 6. Rain wetness darkening & wet specular sheen on timber, stone, and camp canvas
    const nightDim = atmo.isNight ? 0.72 : 1.0;
    for (let i = 0; i < this.weatherableMaterials.length; i++) {
      const entry = this.weatherableMaterials[i];
      entry.mat.roughness = entry.baseRoughness * (1.0 - wetness * 0.45);
      const dark = nightDim * (1.0 - wetness * 0.30);
      entry.mat.color.setRGB(
        entry.baseColor.r * dark,
        entry.baseColor.g * dark,
        entry.baseColor.b * dark
      );
    }
  }

  public dispose(): void {
    this.clearGroup();
    for (let i = 0; i < this.disposedTextures.length; i++) {
      this.disposedTextures[i].dispose();
    }
    this.disposedTextures.length = 0;
    this.initialized = false;
  }

  // =========================================================================
  // 1. TRAILHEAD STONE CAIRN & CARVED SIGNPOST AT SPAWN OVERLOOK
  // =========================================================================

  private buildTrailheadOverlook(
    terrain: TerrainSystem,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>,
    addStaticMesh: (m: THREE.Mesh, submerged?: boolean) => void,
    queueGltf: (key: string, x: number, y: number, z: number, rotY: number, scale: number) => void
  ): void {
    const rng = createSeededRng(1001);

    // Move Trailhead Overlook Cairn cleanly off-center-left (-18.5, 35.5) so it frames the opening vista
    // beautifully WITHOUT sitting right in front of the camera lens at Spawn (-14, 38)!
    const cairnX = -18.5;
    const cairnZ = 35.5;
    const cairnY = terrain.getHeight(cairnX, cairnZ);
    this.overlookCairnPos = { x: cairnX, y: cairnY, z: cairnZ };

    const cairnGroup = new THREE.Group();
    cairnGroup.position.set(cairnX, cairnY, cairnZ);

    let yStack = 0;
    const stoneRadii = [0.46, 0.39, 0.33, 0.28, 0.23, 0.18, 0.14];
    const stoneHeights = [0.23, 0.20, 0.17, 0.16, 0.14, 0.13, 0.15];
    for (let i = 0; i < stoneRadii.length; i++) {
      const r = stoneRadii[i];
      const h = stoneHeights[i];
      const stone = this.createIrregularRock(r, h, rng, i === 0 ? mats.mossyStone : mats.graniteStone);
      stone.position.set((rng() - 0.5) * 0.07, yStack + h * 0.42, (rng() - 0.5) * 0.07);
      stone.rotation.set((rng() - 0.5) * 0.14, rng() * Math.PI * 2, (rng() - 0.5) * 0.14);
      cairnGroup.add(stone);
      yStack += h * 0.82;
    }

    // Tucked weathered birch trail-plaque facing cleanly toward Spawn/trail (+0.92 rad)!
    const plaqueTex = this.createTrailPlaqueTexture('听松风辨方向', '循溪水可求生');
    this.disposedTextures.push(plaqueTex);
    const plaqueMat = new THREE.MeshStandardMaterial({
      map: plaqueTex,
      roughness: 0.84,
      metalness: 0.02,
      color: 0xf4ede0,
    });
    this.ownedMaterials.push(plaqueMat);
    const plaqueGeo = ensureUv1(new THREE.BoxGeometry(0.46, 0.25, 0.03));
    const plaque = new THREE.Mesh(plaqueGeo, plaqueMat);
    plaque.position.set(0.08, 0.44, 0.34);
    plaque.rotation.set(-0.18, 0.26, 0.08);
    cairnGroup.add(plaque);

    cairnGroup.updateMatrixWorld(true);
    cairnGroup.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });
    this.colliders.push({ x: cairnX, z: cairnZ, radius: 0.62 });

    // Carved wooden directional signpost framing the right trail edge at (-7.8, 32.8),
    // positioned ~6.2m ahead-right of Spawn (-14, 38) with crisp Chinese text facing directly toward the trail!
    const signX = -7.8;
    const signZ = 32.8;
    const signY = terrain.getHeight(signX, signZ);
    const signGroup = new THREE.Group();
    signGroup.position.set(signX, signY, signZ);
    // Face +Z directly from (-7.8, 32.8) toward trail/spawn (-14, 38): atan2(-6.2, 5.2) = -0.87 rad!
    signGroup.rotation.y = -0.87;

    const postGeo = ensureUv1(new THREE.CylinderGeometry(0.072, 0.095, 2.15, 7));
    const post = new THREE.Mesh(postGeo, mats.weatheredWood);
    post.position.y = 1.0;
    post.rotation.z = 0.03;
    signGroup.add(post);

    // All 4 carved directional planks packed into ONE single 1024x512 atlas texture -> 1 Draw Call!
    const directions: Array<{ label: string; sub: string; y: number; rotY: number; tiltZ: number; width: number }> = [
      { label: '镜水冰湖  ↗', sub: 'Mirrorwater Tarn', y: 1.84, rotY: -0.10, tiltZ: -0.03, width: 1.02 },
      { label: '测绘营地  ↑', sub: 'Surveyor Camp', y: 1.54, rotY: 0.05, tiltZ: 0.025, width: 0.96 },
      { label: '霜顶主峰  ↖', sub: 'Frostspire Summit', y: 1.24, rotY: 0.14, tiltZ: -0.02, width: 1.04 },
      { label: '苔痕石环  ←', sub: 'Standing Stones', y: 0.94, rotY: -0.16, tiltZ: 0.035, width: 0.94 },
    ];
    const signAtlasTex = this.createSignboardAtlasTexture(directions);
    this.disposedTextures.push(signAtlasTex);
    const signAtlasMat = new THREE.MeshStandardMaterial({
      map: signAtlasTex,
      roughness: 0.82,
      metalness: 0.02,
      color: 0xffffff,
    });
    this.ownedMaterials.push(signAtlasMat);

    const plankEntries: StaticBatchEntry[] = [];
    for (let i = 0; i < directions.length; i++) {
      const d = directions[i];
      const plankGeo = createAtlasPlankGeometry(d.width, 0.24, 0.048, i, directions.length);
      const plank = new THREE.Mesh(plankGeo, signAtlasMat);
      plank.position.set(0, d.y, 0);
      plank.rotation.set(0.02, d.rotY, d.tiltZ);
      plank.updateMatrix();
      plankEntries.push({ geometry: plankGeo, matrix: plank.matrix.clone() });
    }
    const mergedPlanksGeo = mergeStaticGeometries(plankEntries);
    if (mergedPlanksGeo) {
      this.ownedGeometries.push(mergedPlanksGeo);
      const mergedPlanks = new THREE.Mesh(mergedPlanksGeo, signAtlasMat);
      mergedPlanks.castShadow = true;
      mergedPlanks.receiveShadow = true;
      signGroup.add(mergedPlanks);
    }

    signGroup.updateMatrixWorld(true);
    signGroup.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });
    this.colliders.push({ x: signX, z: signZ, radius: 0.35 });

    // Natural mossy granite outcrop stones framing the bluff sides (keeping center sightline to Mirrorwater Tarn 100% clear!)
    const rimStones: Array<[number, number, number, number]> = [
      [-7.2, 32.0, 0.68, 0.34],
      [-5.8, 31.0, 0.52, 0.26],
      [-19.8, 32.4, 0.62, 0.30],
      [-18.4, 31.2, 0.46, 0.24],
    ];
    for (let i = 0; i < rimStones.length; i++) {
      const [rx, rz, rad, h] = rimStones[i];
      const ry = terrain.getHeight(rx, rz);
      const rock = this.createIrregularRock(rad, h, rng, mats.mossyStone);
      rock.position.set(rx, ry + h * 0.24, rz);
      rock.rotation.set((rng() - 0.5) * 0.2, rng() * 6.28, (rng() - 0.5) * 0.2);
      rock.updateMatrixWorld(true);
      addStaticMesh(rock);
    }
    queueGltf('rock_moss', -20.1, terrain.getHeight(-20.1, 36.2), 36.2, 1.1, 1.02);
    queueGltf('rock_moss', -5.6, terrain.getHeight(-5.6, 32.1), 32.1, -0.8, 0.88);
  }

  // =========================================================================
  // 2. SUBMERGED DROWNED PINES & LAKESIDE DRIFTWOOD AT MIRRORWATER TARN
  // =========================================================================

  private buildMirrorwaterShoreAndDrownedPines(
    terrain: TerrainSystem,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>,
    addStaticMesh: (m: THREE.Mesh, submerged?: boolean) => void,
    queueGltf: (key: string, x: number, y: number, z: number, rotY: number, scale: number) => void
  ): void {
    const rng = createSeededRng(2002);

    // A. Submerged drowned ancient pines resting on the crystal-clear shallow glacial lakebed
    const drownedSpecs: Array<{ x: number; z: number; len: number; rad: number; yaw: number; tilt: number }> = [
      { x: 13.5, z: 8.2, len: 5.4, rad: 0.27, yaw: 0.55, tilt: 0.06 },
      { x: 17.8, z: 5.6, len: 6.2, rad: 0.30, yaw: 1.95, tilt: -0.05 },
      { x: 7.4, z: 4.2, len: 4.8, rad: 0.24, yaw: -0.45, tilt: 0.04 },
      { x: 23.5, z: 6.8, len: 5.8, rad: 0.28, yaw: 2.68, tilt: 0.07 },
      { x: 41.2, z: 2.4, len: 5.1, rad: 0.26, yaw: 1.25, tilt: -0.04 },
      { x: 15.2, z: -28.4, len: 4.4, rad: 0.22, yaw: -0.9, tilt: 0.05 },
    ];

    for (let i = 0; i < drownedSpecs.length; i++) {
      const s = drownedSpecs[i];
      const bedY = terrain.getHeight(s.x, s.z);
      const logGroup = this.createGnarledPineLog(
        s.len,
        s.rad,
        rng,
        mats.waterloggedPine,
        mats.waterloggedPine,
        true
      );
      logGroup.position.set(s.x, bedY + s.rad * 0.52, s.z);
      logGroup.rotation.set(s.tilt, s.yaw, (rng() - 0.5) * 0.08);
      logGroup.updateMatrixWorld(true);
      logGroup.traverse((o) => {
        if (o instanceof THREE.Mesh) addStaticMesh(o, true);
      });
    }

    // B. Lakeside weathered driftwood logs & gnarled stumps resting flush on shorelines
    const driftSpecs: Array<{ x: number; z: number; len: number; rad: number; yaw: number; tilt: number; stump?: boolean }> = [
      { x: 6.4, z: 13.6, len: 3.4, rad: 0.22, yaw: 0.82, tilt: 0.05 },
      { x: 13.4, z: 13.1, len: 4.1, rad: 0.25, yaw: -0.35, tilt: -0.04 },
      { x: 21.2, z: 12.2, len: 3.2, rad: 0.21, yaw: 1.42, tilt: 0.03 },
      { x: 51.8, z: -3.2, len: 4.6, rad: 0.26, yaw: 2.25, tilt: 0.04 },
      { x: 54.4, z: -12.5, len: 3.6, rad: 0.22, yaw: -1.15, tilt: -0.05 },
      { x: 15.8, z: -29.2, len: 3.8, rad: 0.23, yaw: 0.32, tilt: 0.02 },
      { x: 26.2, z: -29.4, len: 1.35, rad: 0.34, yaw: 0.4, tilt: 0.08, stump: true },
    ];

    for (let i = 0; i < driftSpecs.length; i++) {
      const s = driftSpecs[i];
      const gy = terrain.getHeight(s.x, s.z);
      if (s.stump) {
        const stump = this.createWeatheredStump(s.rad, 0.85, rng, mats.waterloggedPine);
        stump.position.set(s.x, gy - 0.06, s.z);
        stump.rotation.y = s.yaw;
        stump.updateMatrixWorld(true);
        stump.traverse((o) => {
          if (o instanceof THREE.Mesh) addStaticMesh(o);
        });
        this.colliders.push({ x: s.x, z: s.z, radius: 0.46 });
      } else {
        const log = this.createGnarledPineLog(s.len, s.rad, rng, mats.bleachedWood, mats.waterloggedPine, true);
        log.position.set(s.x, gy + s.rad * 0.45, s.z);
        log.rotation.set(s.tilt, s.yaw, (rng() - 0.5) * 0.07);
        log.updateMatrixWorld(true);
        log.traverse((o) => {
          if (o instanceof THREE.Mesh) addStaticMesh(o);
        });
      }
    }

    // C. Scattered wet granite shoreline boulders along Mirrorwater Tarn coves
    const shoreBoulders: Array<[number, number, number, number]> = [
      [4.8, 12.2, 0.78, 0.44],
      [10.8, 13.6, 0.62, 0.34],
      [28.5, 12.4, 0.92, 0.52],
      [47.8, 4.6, 0.84, 0.46],
      [56.4, -8.8, 0.95, 0.55],
      [20.4, -28.8, 0.74, 0.40],
    ];
    for (let i = 0; i < shoreBoulders.length; i++) {
      const [bx, bz, br, bh] = shoreBoulders[i];
      const by = terrain.getHeight(bx, bz);
      const boulder = this.createIrregularRock(br, bh, rng, mats.wetShoreStone);
      boulder.position.set(bx, by + bh * 0.25, bz);
      boulder.rotation.set((rng() - 0.5) * 0.2, rng() * 6.28, (rng() - 0.5) * 0.2);
      boulder.updateMatrixWorld(true);
      addStaticMesh(boulder);
    }
    queueGltf('dead_log', 9.8, terrain.getHeight(9.8, 13.8), 13.8, 0.35, 1.0);
    queueGltf('dead_log', 52.6, terrain.getHeight(52.6, -6.4), -6.4, 1.75, 1.15);
    queueGltf('rock_moss', 5.4, terrain.getHeight(5.4, 11.4), 11.4, 0.9, 1.15);
    queueGltf('rock_moss', 50.2, terrain.getHeight(50.2, -4.5), -4.5, -0.4, 1.25);
  }

  // =========================================================================
  // 3. ABANDONED SURVEYOR CAMP AT (34, -38)
  // =========================================================================

  private buildAbandonedSurveyorCamp(
    terrain: TerrainSystem,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>,
    addStaticMesh: (m: THREE.Mesh, submerged?: boolean) => void,
    queueGltf: (key: string, x: number, y: number, z: number, rotY: number, scale: number) => void
  ): void {
    const rng = createSeededRng(3003);

    const campX = 34.0;
    const campZ = -38.0;
    const campY = terrain.getHeight(campX, campZ);
    this.surveyorShelterPos = { x: campX + 0.4, y: campY, z: campZ - 1.8 };

    // 1. Half-collapsed timber frame lean-to shelter facing south-west toward Mirrorwater Tarn
    const shelterX = 34.4;
    const shelterZ = -39.6;
    const shelterY = terrain.getHeight(shelterX, shelterZ);
    const shelter = new THREE.Group();
    shelter.position.set(shelterX, shelterY, shelterZ);
    shelter.rotation.y = 0.34;

    const postBackL = this.createTimberPost(0.11, 2.25, mats.weatheredWood);
    postBackL.position.set(-1.55, 1.05, -1.15);
    postBackL.rotation.z = 0.06;
    shelter.add(postBackL);

    const postBackR = this.createTimberPost(0.11, 1.48, mats.weatheredWood);
    postBackR.position.set(1.48, 0.72, -1.12);
    postBackR.rotation.z = -0.28;
    postBackR.rotation.x = 0.14;
    shelter.add(postBackR);

    const postFrontL = this.createTimberPost(0.10, 1.82, mats.weatheredWood);
    postFrontL.position.set(-1.55, 0.88, 1.15);
    postFrontL.rotation.z = -0.05;
    shelter.add(postFrontL);

    const postFrontR = this.createTimberPost(0.10, 1.85, mats.weatheredWood);
    postFrontR.position.set(1.18, 0.45, 1.12);
    postFrontR.rotation.z = -1.18;
    postFrontR.rotation.y = 0.25;
    shelter.add(postFrontR);

    const backBeam = this.createLogBeam(3.25, 0.095, mats.weatheredWood);
    backBeam.position.set(-0.1, 2.02, -1.15);
    backBeam.rotation.z = -0.16;
    shelter.add(backBeam);

    const frontBeam = this.createLogBeam(2.1, 0.088, mats.weatheredWood);
    frontBeam.position.set(-0.62, 1.66, 1.15);
    frontBeam.rotation.z = 0.08;
    shelter.add(frontBeam);

    const rafterXs = [-1.48, -0.78, -0.05, 0.72, 1.38];
    for (let i = 0; i < rafterXs.length; i++) {
      const rx = rafterXs[i];
      const isBroken = i >= 3;
      const len = isBroken ? 1.9 : 2.58;
      const rafter = this.createLogBeam(len, 0.062, mats.darkTimber);
      if (!isBroken) {
        rafter.position.set(rx, 1.92, 0.0);
        rafter.rotation.y = Math.PI / 2;
        rafter.rotateX(0.24);
      } else {
        rafter.position.set(rx + 0.12, 1.05, -0.15);
        rafter.rotation.set(0.22, Math.PI / 2 - 0.25, 0.52);
      }
      shelter.add(rafter);
    }

    for (let i = 0; i < 5; i++) {
      const plank = new THREE.Mesh(
        ensureUv1(new THREE.BoxGeometry(0.42 + rng() * 0.14, 0.05, 1.85 + rng() * 0.45)),
        i % 2 === 0 ? mats.darkTimber : mats.weatheredWood
      );
      plank.position.set(-1.42 + i * 0.48, 2.01 - i * 0.07 + (rng() - 0.5) * 0.06, -0.18);
      plank.rotation.set(0.22 + (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.12, -0.08 + (rng() - 0.5) * 0.06);
      shelter.add(plank);
    }

    for (let i = 0; i < 4; i++) {
      const slat = new THREE.Mesh(
        ensureUv1(new THREE.BoxGeometry(0.34, 1.45 + rng() * 0.35, 0.045)),
        mats.weatheredWood
      );
      slat.position.set(-1.32 + i * 0.44, 1.05, -1.18);
      slat.rotation.z = (rng() - 0.5) * 0.1;
      shelter.add(slat);
    }

    const lash1 = new THREE.Mesh(ensureUv1(new THREE.TorusGeometry(0.13, 0.028, 6, 12)), mats.darkTimber);
    lash1.position.set(-1.52, 1.82, 1.12);
    lash1.rotation.x = Math.PI / 2;
    shelter.add(lash1);
    const lash2 = new THREE.Mesh(ensureUv1(new THREE.TorusGeometry(0.13, 0.028, 6, 12)), mats.darkTimber);
    lash2.position.set(-1.52, 2.02, -1.12);
    lash2.rotation.x = Math.PI / 2;
    shelter.add(lash2);

    shelter.updateMatrixWorld(true);
    shelter.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });

    // Dynamic wind-fluttering weathered canvas tarp draped over front-left frame
    const tarpTex = this.createCanvasTarpTexture();
    this.disposedTextures.push(tarpTex);
    this.tarpMaterial = new THREE.MeshStandardMaterial({
      map: tarpTex,
      color: 0xd4c9ad,
      roughness: 0.90,
      metalness: 0.01,
      side: THREE.DoubleSide,
    });
    this.ownedMaterials.push(this.tarpMaterial);
    this.weatherableMaterials.push({
      mat: this.tarpMaterial,
      baseRoughness: 0.90,
      baseColor: new THREE.Color(0xd4c9ad),
    });

    const tarpGeo = ensureUv1(new THREE.PlaneGeometry(2.15, 1.95, 12, 10));
    const tPos = tarpGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < tPos.count; i++) {
      const lx = tPos.getX(i);
      const ly = tPos.getY(i);
      const u = lx / 2.15 + 0.5;
      const v = ly / 1.95 + 0.5;
      const worldX = -1.65 + u * 2.15;
      const worldY = 1.85 - (1.0 - v) * 1.25 - u * 0.28 - Math.sin(u * Math.PI) * 0.16;
      const worldZ = -0.45 + (1.0 - v) * 1.72 + Math.sin(u * 7.0) * 0.04;
      tPos.setXYZ(i, worldX, worldY, worldZ);
    }
    tarpGeo.computeVertexNormals();
    this.tarpBasePositions = new Float32Array(tPos.array);
    this.ownedGeometries.push(tarpGeo);
    this.tarpMesh = new THREE.Mesh(tarpGeo, this.tarpMaterial);
    this.tarpMesh.position.set(shelterX, shelterY, shelterZ);
    this.tarpMesh.rotation.y = 0.34;
    this.tarpMesh.castShadow = true;
    this.tarpMesh.receiveShadow = true;

    this.colliders.push({ x: shelterX - 1.55, z: shelterZ - 1.15, radius: 0.28 });
    this.colliders.push({ x: shelterX - 1.55, z: shelterZ + 1.15, radius: 0.28 });
    this.colliders.push({ x: shelterX + 1.48, z: shelterZ - 1.12, radius: 0.28 });

    // 2. Stone Hearth / Cold Campfire Ring (`this.surveyorFirePos`)
    const fireX = 31.4;
    const fireZ = -36.4;
    const fireY = terrain.getHeight(fireX, fireZ);
    this.surveyorFirePos = { x: fireX, y: fireY, z: fireZ };

    const hearth = new THREE.Group();
    hearth.position.set(fireX, fireY, fireZ);

    const ashBed = new THREE.Mesh(ensureUv1(new THREE.CylinderGeometry(0.62, 0.68, 0.08, 12)), mats.darkTimber);
    ashBed.position.y = 0.03;
    hearth.add(ashBed);

    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2;
      const rad = 0.78 + (rng() - 0.5) * 0.08;
      const sRad = 0.18 + rng() * 0.08;
      const stone = this.createIrregularRock(sRad, 0.16 + rng() * 0.08, rng, i % 3 === 0 ? mats.darkTimber : mats.graniteStone);
      stone.position.set(Math.cos(a) * rad, 0.11, Math.sin(a) * rad);
      stone.rotation.set((rng() - 0.5) * 0.25, rng() * 6.28, (rng() - 0.5) * 0.25);
      hearth.add(stone);
    }

    const burntLog1 = this.createLogBeam(0.95, 0.085, mats.darkTimber);
    burntLog1.position.set(0.05, 0.16, -0.05);
    burntLog1.rotation.set(0.18, 0.6, 0.14);
    hearth.add(burntLog1);

    const burntLog2 = this.createLogBeam(0.88, 0.08, mats.darkTimber);
    burntLog2.position.set(-0.06, 0.18, 0.08);
    burntLog2.rotation.set(-0.22, -0.95, -0.1);
    hearth.add(burntLog2);

    hearth.updateMatrixWorld(true);
    hearth.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });
    queueGltf('fire_pit', fireX, fireY, fireZ, 0.3, 1.15);

    // 3. Hanging Iron Kettle suspended from crooked wooden/iron crane
    const craneX = fireX - 0.35;
    const craneZ = fireZ - 0.95;
    const craneY = terrain.getHeight(craneX, craneZ);
    const crane = new THREE.Group();
    crane.position.set(craneX, craneY, craneZ);

    const uprightPole = this.createTimberPost(0.055, 1.62, mats.weatheredWood);
    uprightPole.position.set(-0.32, 0.78, -0.12);
    uprightPole.rotation.z = 0.14;
    crane.add(uprightPole);

    const crossArm = this.createLogBeam(1.15, 0.042, mats.weatheredWood);
    crossArm.position.set(0.18, 1.54, 0.26);
    crossArm.rotation.set(0.35, 0.58, 0.06);
    crane.add(crossArm);

    const chainMesh = new THREE.Mesh(ensureUv1(new THREE.CylinderGeometry(0.012, 0.012, 0.42, 6)), mats.rustedIron);
    chainMesh.position.set(0.44, 1.32, 0.56);
    crane.add(chainMesh);

    crane.updateMatrixWorld(true);
    crane.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });

    // Swinging iron kettle merged into 1 single Mesh (1 Draw Call!)
    this.kettlePivot = new THREE.Group();
    this.kettlePivot.position.set(craneX + 0.44, craneY + 1.12, craneZ + 0.56);
    const kettleParts: THREE.BufferGeometry[] = [];
    const addKPart = (g: THREE.BufferGeometry, px: number, py: number, pz: number, rx = 0, rz = 0) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(px, py, pz),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)),
        new THREE.Vector3(1, 1, 1)
      );
      kettleParts.push(ensureUv1(g).applyMatrix4(m));
    };
    addKPart(new THREE.CylinderGeometry(0.16, 0.21, 0.26, 10), 0, -0.26, 0);
    addKPart(new THREE.CylinderGeometry(0.13, 0.17, 0.05, 10), 0, -0.12, 0);
    addKPart(new THREE.TorusGeometry(0.17, 0.014, 6, 14, Math.PI), 0, -0.14, 0);
    addKPart(new THREE.CylinderGeometry(0.035, 0.05, 0.16, 8), 0.21, -0.22, 0.02, 0, -1.05);
    const mergedKettleGeo = mergeRawGeometries(kettleParts);
    if (mergedKettleGeo) {
      this.ownedGeometries.push(mergedKettleGeo);
      const kettleMesh = new THREE.Mesh(mergedKettleGeo, mats.rustedIron);
      kettleMesh.castShadow = true;
      kettleMesh.receiveShadow = true;
      this.kettlePivot.add(kettleMesh);
    }

    // 4. Rusted Supply Crate (`this.rustCachePos`) right beside camp shelter!
    const cacheX = 36.6;
    const cacheZ = -36.0;
    const cacheY = terrain.getHeight(cacheX, cacheZ);
    this.rustCachePos = { x: cacheX, y: cacheY, z: cacheZ };

    const crate = new THREE.Group();
    crate.position.set(cacheX, cacheY, cacheZ);
    crate.rotation.y = -0.42;

    const boxW = 0.86;
    const boxH = 0.54;
    const boxD = 0.58;
    const crateBody = new THREE.Mesh(ensureUv1(new THREE.BoxGeometry(boxW, boxH, boxD)), mats.darkTimber);
    crateBody.position.y = boxH * 0.5;
    crate.add(crateBody);

    for (const bx of [-0.26, 0.26]) {
      const band = new THREE.Mesh(ensureUv1(new THREE.BoxGeometry(0.075, boxH + 0.02, boxD + 0.025)), mats.rustedIron);
      band.position.set(bx, boxH * 0.5, 0);
      crate.add(band);
    }
    const hasp = new THREE.Mesh(ensureUv1(new THREE.BoxGeometry(0.14, 0.18, 0.05)), mats.rustedIron);
    hasp.position.set(0, boxH - 0.04, boxD * 0.5 + 0.02);
    crate.add(hasp);
    const padlock = new THREE.Mesh(ensureUv1(new THREE.BoxGeometry(0.09, 0.11, 0.07)), mats.rustedIron);
    padlock.position.set(0, boxH - 0.11, boxD * 0.5 + 0.055);
    crate.add(padlock);

    crate.updateMatrixWorld(true);
    crate.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });

    // Hinged crate lid merged into ONE single darkTimber mesh (1 Draw Call!)
    this.rustCacheLid = new THREE.Group();
    this.rustCacheLid.position.set(cacheX, cacheY + boxH, cacheZ);
    const lidRotWrapper = new THREE.Group();
    lidRotWrapper.rotation.y = -0.42;
    lidRotWrapper.position.set(
      -Math.sin(-0.42) * (-boxD * 0.5),
      0,
      -Math.cos(-0.42) * (boxD * 0.5)
    );
    this.rustCacheLid.add(lidRotWrapper);

    const lidParts: THREE.BufferGeometry[] = [
      ensureUv1(new THREE.BoxGeometry(boxW + 0.04, 0.10, boxD + 0.04)).translate(0, 0.05, boxD * 0.5),
      ensureUv1(new THREE.BoxGeometry(0.08, 0.115, boxD + 0.055)).translate(-0.26, 0.05, boxD * 0.5),
      ensureUv1(new THREE.BoxGeometry(0.08, 0.115, boxD + 0.055)).translate(0.26, 0.05, boxD * 0.5),
    ];
    const mergedLidGeo = mergeRawGeometries(lidParts);
    if (mergedLidGeo) {
      this.ownedGeometries.push(mergedLidGeo);
      const lidMesh = new THREE.Mesh(mergedLidGeo, mats.darkTimber);
      lidMesh.castShadow = true;
      lidMesh.receiveShadow = true;
      lidRotWrapper.add(lidMesh);
    }
    this.colliders.push({ x: cacheX, z: cacheZ, radius: 0.58 });

    // 5. Weathered Log Bench beside hearth
    const benchX = 33.4;
    const benchZ = -35.1;
    const benchY = terrain.getHeight(benchX, benchZ);
    const bench = new THREE.Group();
    bench.position.set(benchX, benchY, benchZ);
    bench.rotation.y = 0.22;

    const benchStump1 = this.createTimberPost(0.17, 0.42, mats.waterloggedPine);
    benchStump1.position.set(-0.68, 0.19, 0);
    bench.add(benchStump1);
    const benchStump2 = this.createTimberPost(0.17, 0.42, mats.waterloggedPine);
    benchStump2.position.set(0.68, 0.19, 0);
    bench.add(benchStump2);

    const benchLog = this.createLogBeam(1.85, 0.21, mats.bleachedWood);
    benchLog.position.set(0, 0.44, 0);
    bench.add(benchLog);
    bench.updateMatrixWorld(true);
    bench.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });
    this.colliders.push({ x: benchX, z: benchZ, radius: 0.65 });

    // 6. Abandoned surveyor's transit tripod & scattered firewood stack
    const stakeX = 29.2;
    const stakeZ = -38.2;
    const stakeY = terrain.getHeight(stakeX, stakeZ);
    const tripod = new THREE.Group();
    tripod.position.set(stakeX, stakeY, stakeZ);
    tripod.rotation.z = 0.18;
    tripod.rotation.y = 0.6;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const leg = this.createTimberPost(0.035, 1.38, mats.darkTimber);
      leg.position.set(Math.cos(a) * 0.26, 0.62, Math.sin(a) * 0.26);
      leg.rotation.z = Math.cos(a) * 0.22;
      leg.rotation.x = -Math.sin(a) * 0.22;
      tripod.add(leg);
    }
    const scope = new THREE.Mesh(ensureUv1(new THREE.CylinderGeometry(0.045, 0.055, 0.36, 8)), mats.rustedIron);
    scope.position.set(0, 1.28, 0);
    scope.rotation.z = 0.35;
    tripod.add(scope);
    tripod.updateMatrixWorld(true);
    tripod.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });

    for (let i = 0; i < 4; i++) {
      const fx = 36.2 + (i % 2) * 0.22;
      const fz = -39.2 - Math.floor(i / 2) * 0.18;
      const fy = terrain.getHeight(fx, fz);
      const log = this.createLogBeam(0.72 + rng() * 0.15, 0.08, mats.darkTimber);
      log.position.set(fx, fy + 0.09 + (i >= 2 ? 0.14 : 0), fz);
      log.rotation.y = 0.45 + (rng() - 0.5) * 0.18;
      log.updateMatrixWorld(true);
      addStaticMesh(log);
    }
    queueGltf('stump', 32.4, terrain.getHeight(32.4, -40.2), -40.2, 0.8, 1.0);
    queueGltf('rock_moss', 38.2, terrain.getHeight(38.2, -38.4), -38.4, 1.3, 0.95);
  }

  // =========================================================================
  // 4. ANCIENT STANDING STONES MOSSY MONOLITH CIRCLE (-58, -20)
  // =========================================================================

  private buildStandingStonesCircle(
    terrain: TerrainSystem,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>,
    addStaticMesh: (m: THREE.Mesh, submerged?: boolean) => void,
    queueGltf: (key: string, x: number, y: number, z: number, rotY: number, scale: number) => void
  ): void {
    const rng = createSeededRng(4004);

    const cx = -58.0;
    const cz = -20.0;
    const cy = terrain.getHeight(cx, cz);
    this.standingStonesPos = { x: cx, y: cy, z: cz };

    // Central low weathered mossy altar stone
    const altar = this.createIrregularRock(1.18, 0.46, rng, mats.carvedMossMonolith);
    altar.position.set(cx, cy + 0.16, cz);
    altar.scale.set(1.22, 0.85, 0.96);
    altar.rotation.y = 0.4;
    altar.updateMatrixWorld(true);
    addStaticMesh(altar);
    this.colliders.push({ x: cx, z: cz, radius: 1.15 });

    // 7 towering mossy granite monoliths forming an ancient slightly irregular megalith circle
    const count = 7;
    const circleRadius = 4.15;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + 0.25 + (rng() - 0.5) * 0.14;
      const r = circleRadius + (rng() - 0.5) * 0.55;
      const mx = cx + Math.cos(angle) * r;
      const mz = cz + Math.sin(angle) * r;
      const my = terrain.getHeight(mx, mz);

      const height = 2.55 + (i % 3) * 0.55 + rng() * 0.42;
      const width = 0.92 + rng() * 0.34;
      const depth = 0.56 + rng() * 0.22;

      const monolith = this.createMonolithGeometry(width, height, depth, rng, mats.carvedMossMonolith);
      monolith.position.set(mx, my - 0.22, mz);
      monolith.rotation.set(
        (rng() - 0.5) * 0.16,
        -angle + Math.PI * 0.5 + (rng() - 0.5) * 0.22,
        (rng() - 0.5) * 0.16
      );
      monolith.updateMatrixWorld(true);
      addStaticMesh(monolith);

      const mossFoot = this.createIrregularRock(0.58, 0.28, rng, mats.mossyStone);
      mossFoot.position.set(mx + (rng() - 0.5) * 0.8, my + 0.08, mz + (rng() - 0.5) * 0.8);
      mossFoot.updateMatrixWorld(true);
      addStaticMesh(mossFoot);

      this.colliders.push({ x: mx, z: mz, radius: 0.78 });
    }

    // Fallen mossy monolith half-sunken into the misty alpine meadow
    const fallX = cx + 3.6;
    const fallZ = cz + 3.2;
    const fallY = terrain.getHeight(fallX, fallZ);
    const fallenStone = this.createMonolithGeometry(1.05, 3.1, 0.62, rng, mats.carvedMossMonolith);
    fallenStone.position.set(fallX, fallY + 0.14, fallZ);
    fallenStone.rotation.set(1.46, 0.72, 0.18);
    fallenStone.updateMatrixWorld(true);
    addStaticMesh(fallenStone);

    queueGltf('rock_moss', cx - 3.4, terrain.getHeight(cx - 3.4, cz - 3.1), cz - 3.1, 2.1, 1.15);
    queueGltf('rock_moss', cx + 4.1, terrain.getHeight(cx + 4.1, cz - 2.2), cz - 2.2, 0.4, 1.05);
  }

  // =========================================================================
  // 5. UPGRADED FROSTSPIRE SUMMIT BEACON (-64, -78)
  // =========================================================================

  private buildFrostspireSummitBeacon(
    terrain: TerrainSystem,
    mats: ReturnType<LandmarkProps['createSharedMaterials']>,
    addStaticMesh: (m: THREE.Mesh, submerged?: boolean) => void,
    queueGltf: (key: string, x: number, y: number, z: number, rotY: number, scale: number) => void
  ): void {
    const rng = createSeededRng(5005);

    const bx = -64.0;
    const bz = -78.0;
    const by = terrain.getHeight(bx, bz);
    this.summitBeaconPos = { x: bx, y: by, z: bz };

    const beacon = new THREE.Group();
    beacon.position.set(bx, by, bz);

    // 1. Dramatic Ancient Dry-Laid Granite Stone Beacon Ring & Stepped Alpine Dais
    const platform = new THREE.Mesh(ensureUv1(new THREE.CylinderGeometry(2.35, 2.75, 0.42, 16)), mats.alpineSnowStone);
    platform.position.y = 0.14;
    beacon.add(platform);

    // 16 radial stone perimeter flagstones + 5 rugged standing granite ring markers framing the summit peak!
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      const isStandingMarker = i % 3 === 0;
      const flag = this.createIrregularRock(
        isStandingMarker ? 0.50 : 0.42 + rng() * 0.10,
        isStandingMarker ? 0.58 + rng() * 0.22 : 0.20,
        rng,
        isStandingMarker ? mats.graniteStone : mats.alpineSnowStone
      );
      flag.position.set(Math.cos(a) * 2.08, isStandingMarker ? 0.48 : 0.28, Math.sin(a) * 2.08);
      flag.rotation.set((rng() - 0.5) * 0.14, a + rng() * 0.4, (rng() - 0.5) * 0.14);
      beacon.add(flag);
    }

    // Raised stepped stone signal-fire brazier (3 rugged stacked tiers + iron fire basket + charred timber pyre!)
    const brazierStones = 14;
    for (let tier = 0; tier < 3; tier++) {
      const yTier = 0.36 + tier * 0.30;
      const rad = 1.24 - tier * 0.09;
      for (let i = 0; i < brazierStones; i++) {
        const a = ((i + tier * 0.5) / brazierStones) * Math.PI * 2;
        const stone = this.createIrregularRock(
          0.30 + rng() * 0.06,
          0.25 + rng() * 0.06,
          rng,
          tier === 2 && i % 2 === 0 ? mats.darkTimber : mats.alpineSnowStone
        );
        stone.position.set(Math.cos(a) * rad, yTier, Math.sin(a) * rad);
        stone.rotation.set((rng() - 0.5) * 0.14, -a, (rng() - 0.5) * 0.14);
        beacon.add(stone);
      }
    }

    const ironRingBottom = new THREE.Mesh(ensureUv1(new THREE.TorusGeometry(1.04, 0.055, 8, 22)), mats.rustedIron);
    ironRingBottom.position.y = 1.12;
    ironRingBottom.rotation.x = Math.PI / 2;
    beacon.add(ironRingBottom);

    // Iron grate spokes spanning the brazier crown
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI;
      const bar = new THREE.Mesh(ensureUv1(new THREE.CylinderGeometry(0.032, 0.032, 2.05, 6)), mats.rustedIron);
      bar.rotation.z = Math.PI / 2;
      bar.rotation.y = a;
      bar.position.y = 1.10;
      beacon.add(bar);
    }

    // Charred timber pyre stacked inside Frostspire signal brazier
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const pyreLog = this.createLogBeam(1.22, 0.10, mats.darkTimber);
      pyreLog.position.set(Math.cos(a) * 0.26, 0.66 + (i % 2) * 0.16, Math.sin(a) * 0.26);
      pyreLog.rotation.set(0.18, a + Math.PI / 2, 0.12);
      beacon.add(pyreLog);
    }

    beacon.updateMatrixWorld(true);
    beacon.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });

    // Glowing Ember Bed inside brazier (visible ONLY when setSummitBeaconLit(true)!)
    this.summitEmberMat = new THREE.MeshStandardMaterial({
      color: 0x381205,
      emissive: new THREE.Color(1.0, 0.42, 0.06),
      emissiveIntensity: 3.2,
      roughness: 0.95,
    });
    this.ownedMaterials.push(this.summitEmberMat);
    const emberGeo = ensureUv1(new THREE.CylinderGeometry(0.94, 0.82, 0.22, 14));
    this.ownedGeometries.push(emberGeo);
    this.summitEmberMesh = new THREE.Mesh(emberGeo, this.summitEmberMat);
    this.summitEmberMesh.position.set(bx, by + 0.62, bz);
    this.summitEmberMesh.visible = this.summitBeaconLit;

    // Dramatic Valley-Visible Glowing Summit Flame Core & Night Beacon Halo (visible across the whole valley!)
    this.summitFlameGroup = new THREE.Group();
    this.summitFlameGroup.position.set(bx, by + 1.15, bz);
    this.summitFlameGroup.visible = this.summitBeaconLit;

    this.summitFlameCoreMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uIntensity: { value: 1.6 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uIntensity;
        varying vec2 vUv;
        void main() {
          vec2 p = vec2(vUv.x - 0.5, vUv.y);
          float sway = sin(uTime * 7.5 + p.y * 6.0) * 0.06 * p.y + sin(uTime * 12.3 - p.y * 11.0) * 0.03 * p.y;
          float width = mix(0.40, 0.04, pow(p.y, 0.78));
          float xDist = abs(p.x + sway);
          float flame = smoothstep(width, width * 0.12, xDist) * smoothstep(1.0, 0.25, p.y) * smoothstep(0.0, 0.10, p.y);
          float core = smoothstep(width * 0.45, 0.0, xDist) * smoothstep(0.78, 0.12, p.y);
          vec3 col = mix(vec3(1.0, 0.36, 0.06), vec3(1.0, 0.88, 0.52), core) * uIntensity;
          gl_FragColor = vec4(col, clamp(flame * 0.92, 0.0, 1.0));
        }
      `,
    });
    this.ownedMaterials.push(this.summitFlameCoreMat);

    // 3 crossed vertical flame cards merged into ONE single 360-degree flame mesh (1 Draw Call!)
    const flameParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI;
      const g = ensureUv1(new THREE.PlaneGeometry(2.4, 3.2));
      g.rotateY(a);
      g.translate(0, 1.6, 0);
      flameParts.push(g);
    }
    const mergedFlameGeo = mergeRawGeometries(flameParts);
    if (mergedFlameGeo) {
      this.ownedGeometries.push(mergedFlameGeo);
      const flameMesh = new THREE.Mesh(mergedFlameGeo, this.summitFlameCoreMat);
      this.summitFlameGroup.add(flameMesh);
    }

    // Soft warm golden-amber summit beacon glow halo visible from across the entire alpine valley at night
    const haloCanvas = document.createElement('canvas');
    haloCanvas.width = 128;
    haloCanvas.height = 128;
    const hctx = haloCanvas.getContext('2d')!;
    const hgrad = hctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    hgrad.addColorStop(0, 'rgba(255, 224, 145, 0.95)');
    hgrad.addColorStop(0.32, 'rgba(255, 130, 38, 0.58)');
    hgrad.addColorStop(0.68, 'rgba(220, 74, 16, 0.18)');
    hgrad.addColorStop(1, 'rgba(220, 74, 16, 0.0)');
    hctx.fillStyle = hgrad;
    hctx.fillRect(0, 0, 128, 128);
    const haloTex = new THREE.CanvasTexture(haloCanvas);
    haloTex.colorSpace = THREE.SRGBColorSpace;
    this.disposedTextures.push(haloTex);

    this.summitHaloMat = new THREE.SpriteMaterial({
      map: haloTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.78,
    });
    this.ownedMaterials.push(this.summitHaloMat);
    const haloSprite = new THREE.Sprite(this.summitHaloMat);
    haloSprite.position.y = 1.85;
    haloSprite.scale.set(6.2, 6.2, 1);
    this.summitFlameGroup.add(haloSprite);

    // Warm radiant firelight pool illuminating the snowy granite beacon ring when lit
    this.summitGlowPoolMat = new THREE.MeshBasicMaterial({
      map: haloTex,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      opacity: 0.52,
    });
    this.ownedMaterials.push(this.summitGlowPoolMat);
    const poolGeo = ensureUv1(new THREE.PlaneGeometry(7.6, 7.6));
    this.ownedGeometries.push(poolGeo);
    this.summitGlowPoolMesh = new THREE.Mesh(poolGeo, this.summitGlowPoolMat);
    this.summitGlowPoolMesh.position.set(bx, by + 0.38, bz);
    this.summitGlowPoolMesh.rotation.x = -Math.PI / 2;
    this.summitGlowPoolMesh.visible = this.summitBeaconLit;

    this.colliders.push({ x: bx, z: bz, radius: 1.65 });

    // 2. Tall Weathered Alpine Signal Mast & Fluttering Crimson-Ochre Weathered Banner!
    const mastX = bx - 2.95;
    const mastZ = bz + 1.95;
    const mastY = terrain.getHeight(mastX, mastZ);
    const mast = new THREE.Group();
    mast.position.set(mastX, mastY, mastZ);
    mast.rotation.z = 0.06;
    mast.rotation.x = -0.04;

    const pole = this.createTimberPost(0.085, 3.85, mats.bleachedWood);
    pole.position.y = 1.82;
    mast.add(pole);

    const crossbar = this.createLogBeam(0.75, 0.042, mats.weatheredWood);
    crossbar.position.set(0.32, 3.45, 0);
    mast.add(crossbar);

    const finial = new THREE.Mesh(ensureUv1(new THREE.DodecahedronGeometry(0.10, 0)), mats.rustedIron);
    finial.position.y = 3.92;
    mast.add(finial);

    mast.updateMatrixWorld(true);
    mast.traverse((o) => {
      if (o instanceof THREE.Mesh) addStaticMesh(o);
    });

    // Large weathered crimson-ochre & gold-trimmed signal banner with alpine peak emblem!
    const bannerTex = this.createSummitBannerTexture();
    this.disposedTextures.push(bannerTex);
    const bannerMat = new THREE.MeshStandardMaterial({
      map: bannerTex,
      roughness: 0.88,
      side: THREE.DoubleSide,
    });
    this.ownedMaterials.push(bannerMat);
    const pennantGeo = ensureUv1(new THREE.PlaneGeometry(1.85, 0.72, 12, 4));
    pennantGeo.translate(0.925, 0, 0);
    this.pennantBasePositions = new Float32Array(pennantGeo.getAttribute('position').array);
    this.ownedGeometries.push(pennantGeo);
    this.pennantMesh = new THREE.Mesh(pennantGeo, bannerMat);
    this.pennantMesh.position.set(mastX, mastY + 3.05, mastZ);
    this.pennantMesh.castShadow = true;
    this.colliders.push({ x: mastX, z: mastZ, radius: 0.36 });

    // 3. Wind-swept snowy granite cairn & craggy summit outcrops beside beacon ring
    const cairn2X = bx + 2.95;
    const cairn2Z = bz - 1.6;
    const cairn2Y = terrain.getHeight(cairn2X, cairn2Z);
    let yOff = 0;
    for (let i = 0; i < 6; i++) {
      const s = this.createIrregularRock(0.38 - i * 0.05, 0.20, rng, i % 2 === 0 ? mats.alpineSnowStone : mats.graniteStone);
      s.position.set(cairn2X + (rng() - 0.5) * 0.06, cairn2Y + yOff + 0.08, cairn2Z + (rng() - 0.5) * 0.06);
      s.updateMatrixWorld(true);
      addStaticMesh(s);
      yOff += 0.16;
    }

    // Dramatic dark granite outcrop spurs framing Frostspire Summit ridge edge!
    const summitCrags: Array<[number, number, number, number]> = [
      [bx - 4.8, bz - 3.2, 1.45, 1.25],
      [bx + 4.2, bz - 3.8, 1.35, 1.15],
      [bx - 3.6, bz - 4.6, 1.15, 0.95],
      [bx + 1.8, bz - 4.8, 1.10, 0.85],
    ];
    for (let i = 0; i < summitCrags.length; i++) {
      const [cx, cz, cr, ch] = summitCrags[i];
      const cy = terrain.getHeight(cx, cz);
      const rock = this.createIrregularRock(cr, ch, rng, i % 2 === 0 ? mats.graniteStone : mats.alpineSnowStone);
      rock.position.set(cx, cy + ch * 0.15, cz);
      rock.rotation.set((rng() - 0.5) * 0.2, rng() * 6.28, (rng() - 0.5) * 0.2);
      rock.updateMatrixWorld(true);
      addStaticMesh(rock);
    }

    queueGltf('rock_moss', bx - 3.8, terrain.getHeight(bx - 3.8, bz - 2.4), bz - 2.4, 0.6, 0.9);
  }

  private attachDynamicPropsToGroup(): void {
    if (this.tarpMesh) this.group.add(this.tarpMesh);
    if (this.kettlePivot) this.group.add(this.kettlePivot);
    if (this.rustCacheLid) this.group.add(this.rustCacheLid);
    if (this.summitEmberMesh) this.group.add(this.summitEmberMesh);
    if (this.summitFlameGroup) this.group.add(this.summitFlameGroup);
    if (this.summitGlowPoolMesh) this.group.add(this.summitGlowPoolMesh);
    if (this.pennantMesh) this.group.add(this.pennantMesh);
  }

  /**
   * Pools all photoscanned CC0 Poly Haven GLTF placements into clean `THREE.InstancedMesh`es
   * (with `uv1` ensured and `castShadow = false` on decorative rocks/logs to keep FPS blazing!).
   */
  private buildInstancedGltfProps(
    assets: LoadedAssets,
    placements: Map<string, Array<{ pos: THREE.Vector3; rotY: number; scale: number }>>
  ): void {
    const dummy = new THREE.Object3D();
    const mat4 = new THREE.Matrix4();

    placements.forEach((list, modelKey) => {
      const src = assets?.models?.[modelKey];
      if (!src || list.length === 0) return;

      // Extract leaf meshes of normalized asset model and instance each primitive!
      const leafMeshes: THREE.Mesh[] = [];
      src.updateMatrixWorld(true);
      src.traverse((o) => {
        if (o instanceof THREE.Mesh) leafMeshes.push(o);
      });

      for (let mIdx = 0; mIdx < leafMeshes.length; mIdx++) {
        const leaf = leafMeshes[mIdx];
        // Pre-bake leaf's local transform inside normalized wrapper once
        const bakedGeo = ensureUv1(leaf.geometry.clone());
        bakedGeo.applyMatrix4(leaf.matrixWorld);
        this.ownedGeometries.push(bakedGeo);

        const mat = leaf.material;
        const inst = new THREE.InstancedMesh(bakedGeo, mat, list.length);
        inst.name = `LandmarkGltfInst_${modelKey}_${mIdx}`;
        inst.castShadow = modelKey === 'fire_pit' || modelKey === 'stump';
        inst.receiveShadow = true;

        for (let i = 0; i < list.length; i++) {
          const item = list[i];
          dummy.position.copy(item.pos);
          dummy.rotation.set(0, item.rotY, 0);
          dummy.scale.setScalar(item.scale);
          dummy.updateMatrix();
          mat4.copy(dummy.matrix);
          inst.setMatrixAt(i, mat4);
        }
        inst.instanceMatrix.needsUpdate = true;
        inst.computeBoundingSphere();
        this.group.add(inst);
      }
    });
  }

  // =========================================================================
  // GEOMETRIC & TACTILE MATERIAL BUILDERS (ALL WITH uv1 FOR aoMap!)
  // =========================================================================

  private createSharedMaterials(assets: LoadedAssets) {
    const makePbrMat = (
      name: string,
      set: PbrTextureSet | undefined,
      tintHex: number,
      roughness: number,
      metalness: number,
      normalScale = 1.0
    ): THREE.MeshStandardMaterial => {
      const mat = new THREE.MeshStandardMaterial({
        name,
        color: tintHex,
        roughness,
        metalness,
        normalScale: new THREE.Vector2(normalScale, normalScale),
      });
      if (set) {
        mat.map = set.albedo;
        mat.normalMap = set.normal;
        mat.roughnessMap = set.roughness;
        if (set.ao) {
          set.ao.channel = 0;
          mat.aoMap = set.ao;
          mat.aoMapIntensity = 0.88;
        }
      }
      // Keep sooty dark stone mattes blended into darkTimber to keep total landmark Draw Calls strictly < 22!
      if (name === 'darkTimber' && set?.ao) {
        mat.aoMap = set.ao;
        mat.aoMapIntensity = 0.92;
      }
      this.ownedMaterials.push(mat);
      this.weatherableMaterials.push({
        mat,
        baseRoughness: roughness,
        baseColor: new THREE.Color(tintHex),
      });
      return mat;
    };

    const rockSet = assets?.terrain?.rock;
    const woodSet = assets?.wood;
    const barkSet = assets?.bark;
    const ironSet = assets?.tools?.iron;
    const snowSet = assets?.terrain?.snow;

    const graniteStone = makePbrMat('graniteStone', rockSet, 0xd8e0ea, 0.84, 0.04, 1.15);
    const mossyStone = makePbrMat('mossyStone', rockSet, 0x9eb08a, 0.92, 0.01, 1.25);
    const wetShoreStone = makePbrMat('wetShoreStone', rockSet, 0x8d9aa3, 0.56, 0.05, 1.15);

    // Frost-dusted alpine snow-granite for Frostspire Summit Beacon (with real snow normal + rock AO!)
    const alpineSnowStone = new THREE.MeshStandardMaterial({
      name: 'alpineSnowStone',
      map: snowSet?.albedo ?? rockSet?.albedo ?? null,
      normalMap: snowSet?.normal ?? rockSet?.normal ?? null,
      roughnessMap: snowSet?.roughness ?? rockSet?.roughness ?? null,
      aoMap: rockSet?.ao ?? null,
      aoMapIntensity: 0.85,
      normalScale: new THREE.Vector2(0.95, 0.95),
      color: 0xf2f7fc,
      roughness: 0.80,
      metalness: 0.02,
    });
    if (rockSet?.ao) rockSet.ao.channel = 0;
    this.ownedMaterials.push(alpineSnowStone);
    this.weatherableMaterials.push({
      mat: alpineSnowStone,
      baseRoughness: 0.80,
      baseColor: new THREE.Color(0xf2f7fc),
    });

    const weatheredWood = makePbrMat('weatheredWood', woodSet, 0xdfd1bc, 0.86, 0.02, 1.05);
    const darkTimber = makePbrMat('darkTimber', barkSet ?? woodSet, 0x6f5b49, 0.93, 0.02, 1.25);
    const bleachedWood = makePbrMat('bleachedWood', woodSet, 0xe4ddd1, 0.84, 0.02, 1.0);
    const waterloggedPine = makePbrMat('waterloggedPine', barkSet ?? woodSet, 0x7c7262, 0.74, 0.02, 1.2);

    const rustedIron = makePbrMat('rustedIron', ironSet, 0xb86e4c, 0.72, 0.52, 1.15);

    // Ancient Standing Stones carved mossy monolith material
    const monolithTex = this.createCarvedMonolithTexture();
    this.disposedTextures.push(monolithTex);
    const carvedMossMonolith = new THREE.MeshStandardMaterial({
      name: 'carvedMossMonolith',
      map: monolithTex,
      normalMap: rockSet?.normal ?? null,
      roughnessMap: rockSet?.roughness ?? null,
      aoMap: rockSet?.ao ?? null,
      aoMapIntensity: 0.90,
      normalScale: new THREE.Vector2(1.25, 1.25),
      color: 0xe6ebe4,
      roughness: 0.90,
      metalness: 0.02,
    });
    this.ownedMaterials.push(carvedMossMonolith);
    this.weatherableMaterials.push({
      mat: carvedMossMonolith,
      baseRoughness: 0.90,
      baseColor: new THREE.Color(0xe6ebe4),
    });

    return {
      graniteStone,
      mossyStone,
      wetShoreStone,
      alpineSnowStone,
      weatheredWood,
      darkTimber,
      bleachedWood,
      waterloggedPine,
      rustedIron,
      carvedMossMonolith,
    };
  }

  private createIrregularRock(
    radius: number,
    height: number,
    rng: () => number,
    material: THREE.Material
  ): THREE.Mesh {
    const geo = new THREE.DodecahedronGeometry(radius, 1);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const sy = height / Math.max(radius * 1.4, 0.05);
    const sx = 0.85 + rng() * 0.35;
    const sz = 0.85 + rng() * 0.35;
    const phase = rng() * 10;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const jitter = 0.84 + 0.32 * Math.sin(x * 4.3 + phase) * Math.cos(z * 3.9 - phase) + (rng() - 0.5) * 0.14;
      x *= sx * jitter;
      z *= sz * jitter;
      y = y * sy * jitter;
      if (y < -height * 0.35) y = -height * 0.35;
      pos.setXYZ(i, x, y, z);
    }
    geo.computeVertexNormals();
    ensureUv1(geo);
    return new THREE.Mesh(geo, material);
  }

  private createMonolithGeometry(
    width: number,
    height: number,
    depth: number,
    rng: () => number,
    material: THREE.Material
  ): THREE.Mesh {
    const geo = new THREE.BoxGeometry(width, height, depth, 3, 4, 2);
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const phase = rng() * Math.PI * 2;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const v = y / height + 0.5;
      const taper = 1.0 - v * 0.28;
      const chisel = 0.88 + 0.24 * Math.sin(x * 5.0 + y * 2.1 + phase) * Math.cos(z * 6.0 - y * 1.7);
      x *= taper * chisel;
      z *= taper * chisel;
      if (v > 0.78) {
        y += Math.sin(x * 3.2 + phase) * height * 0.08;
      }
      pos.setXYZ(i, x, y + height * 0.5, z);
    }
    geo.computeVertexNormals();
    ensureUv1(geo);
    return new THREE.Mesh(geo, material);
  }

  private createGnarledPineLog(
    length: number,
    radius: number,
    rng: () => number,
    trunkMat: THREE.Material,
    limbMat: THREE.Material,
    includeRootBall: boolean
  ): THREE.Group {
    const grp = new THREE.Group();

    const trunkGeo = new THREE.CylinderGeometry(radius * 0.56, radius * 1.05, length, 8, 3);
    trunkGeo.rotateZ(Math.PI / 2);
    const pos = trunkGeo.getAttribute('position') as THREE.BufferAttribute;
    const bendPhase = rng() * 6.28;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      let y = pos.getY(i);
      let z = pos.getZ(i);
      const bow = Math.sin((x / length + 0.5) * Math.PI) * radius * 0.35;
      const gnarl = 1.0 + 0.14 * Math.sin(x * 2.5 + bendPhase);
      y = y * gnarl + bow;
      z = z * gnarl + Math.cos(x * 1.9 + bendPhase) * radius * 0.18;
      pos.setXYZ(i, x, y, z);
    }
    trunkGeo.computeVertexNormals();
    ensureUv1(trunkGeo);
    grp.add(new THREE.Mesh(trunkGeo, trunkMat));

    const branchCount = 3 + Math.floor(rng() * 2);
    for (let i = 0; i < branchCount; i++) {
      const bx = (rng() - 0.5) * length * 0.78;
      const bLen = 0.45 + rng() * 0.95;
      const bRad = radius * (0.22 + rng() * 0.16);
      const bGeo = ensureUv1(new THREE.CylinderGeometry(bRad * 0.45, bRad, bLen, 5));
      const br = new THREE.Mesh(bGeo, limbMat);
      br.position.set(bx, radius * 0.35, (rng() - 0.5) * radius * 0.5);
      br.rotation.set((rng() - 0.5) * 1.1, rng() * Math.PI * 2, (rng() - 0.5) * 1.1);
      grp.add(br);
    }

    if (includeRootBall) {
      const rx = -length * 0.5;
      const rootCount = 4 + Math.floor(rng() * 2);
      for (let i = 0; i < rootCount; i++) {
        const a = (i / rootCount) * Math.PI * 2 + rng() * 0.4;
        const rLen = 0.42 + rng() * 0.52;
        const rGeo = ensureUv1(new THREE.CylinderGeometry(radius * 0.12, radius * 0.34, rLen, 5));
        const root = new THREE.Mesh(rGeo, limbMat);
        root.position.set(rx - Math.cos(a) * rLen * 0.28, Math.sin(a) * rLen * 0.32, Math.sin(a * 1.3) * rLen * 0.35);
        root.rotation.z = Math.PI * 0.5 + (rng() - 0.5) * 0.6;
        root.rotation.x = Math.cos(a) * 0.75;
        grp.add(root);
      }
    }

    return grp;
  }

  private createWeatheredStump(
    radius: number,
    height: number,
    rng: () => number,
    material: THREE.Material
  ): THREE.Group {
    const g = new THREE.Group();
    const trunk = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(radius * 0.88, radius * 1.35, height, 8)),
      material
    );
    trunk.position.y = height * 0.45;
    g.add(trunk);
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + rng() * 0.3;
      const root = new THREE.Mesh(
        ensureUv1(new THREE.ConeGeometry(radius * 0.42, radius * 1.6, 5)),
        material
      );
      root.position.set(Math.cos(a) * radius * 1.1, 0.12, Math.sin(a) * radius * 1.1);
      root.rotation.z = Math.cos(a) * 1.15;
      root.rotation.x = -Math.sin(a) * 1.15;
      g.add(root);
    }
    return g;
  }

  private createTimberPost(radius: number, height: number, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(radius * 0.85, radius * 1.1, height, 7)),
      material
    );
    return mesh;
  }

  private createLogBeam(length: number, radius: number, material: THREE.Material): THREE.Mesh {
    const geo = ensureUv1(new THREE.CylinderGeometry(radius * 0.92, radius, length, 7));
    geo.rotateZ(Math.PI / 2);
    return new THREE.Mesh(geo, material);
  }

  // =========================================================================
  // TACTILE PROCEDURAL ENVIRONMENTAL STORYTELLING TEXTURES
  // =========================================================================

  private createTrailPlaqueTexture(line1: string, line2: string): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;

    ctx.fillStyle = '#e2d7c3';
    ctx.fillRect(0, 0, 512, 256);
    for (let y = 0; y < 256; y += 4) {
      const shade = 185 + Math.floor(Math.sin(y * 0.12) * 14 + Math.cos(y * 0.37) * 8);
      ctx.fillStyle = `rgba(${shade}, ${shade - 10}, ${shade - 24}, 0.25)`;
      ctx.fillRect(0, y, 512, 2);
    }
    ctx.strokeStyle = 'rgba(68, 50, 34, 0.50)';
    ctx.lineWidth = 10;
    ctx.strokeRect(6, 6, 500, 244);

    ctx.fillStyle = '#241a12';
    ctx.font = 'bold 46px "Noto Serif SC", "Songti SC", "SimSun", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(line1, 256, 92);
    ctx.font = 'bold 42px "Noto Serif SC", "Songti SC", "SimSun", serif';
    ctx.fillText(line2, 256, 174);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Packs all 4 carved Chinese signpost boards onto ONE single 1024x512 cedar atlas texture -> 1 Draw Call!
   */
  private createSignboardAtlasTexture(
    entries: Array<{ label: string; sub: string }>
  ): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 512;
    const ctx = canvas.getContext('2d')!;
    const slotH = canvas.height / entries.length;

    for (let i = 0; i < entries.length; i++) {
      const y0 = Math.floor(i * slotH);
      const h = Math.ceil(slotH);
      const e = entries[i];

      // Warm aged sunlit cedar woodgrain (high legibility for carved Chinese lettering!)
      ctx.fillStyle = '#8c6e52';
      ctx.fillRect(0, y0, 1024, h);
      for (let y = y0; y < y0 + h; y += 3) {
        const c = 116 + Math.floor(Math.sin(y * 0.16) * 18 + Math.cos(y * 0.07) * 12);
        ctx.fillStyle = `rgba(${c}, ${c - 20}, ${c - 38}, 0.35)`;
        ctx.fillRect(0, y, 1024, 2);
      }
      // Carved inset border & wood knot wear
      ctx.strokeStyle = 'rgba(38, 26, 16, 0.65)';
      ctx.lineWidth = 8;
      ctx.strokeRect(10, y0 + 8, 1004, h - 16);

      // High-contrast carved cream-gold calligraphy with subtle chiseled dark bevel shadow!
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold 54px "Noto Serif SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = 'rgba(26, 18, 12, 0.72)';
      ctx.fillText(e.label, 513, y0 + 56);
      ctx.fillStyle = '#f7eedc';
      ctx.fillText(e.label, 512, y0 + 53);

      ctx.font = '26px Georgia, serif';
      ctx.fillStyle = 'rgba(245, 234, 212, 0.86)';
      ctx.fillText(e.sub, 512, y0 + 100);
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createSummitBannerTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 256;
    const ctx = canvas.getContext('2d')!;
    const rng = createSeededRng(5111);

    // Deep weathered crimson-ochre alpine expedition banner
    ctx.fillStyle = '#9e3722';
    ctx.fillRect(0, 0, 512, 256);

    // Subtle woven weathered fabric streaks & frost wear
    for (let i = 0; i < 240; i++) {
      const x = rng() * 512;
      const y = rng() * 256;
      const w = 4 + rng() * 28;
      const h = 2 + rng() * 8;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(225, 185, 130, 0.14)' : 'rgba(42, 18, 14, 0.22)';
      ctx.fillRect(x, y, w, h);
    }

    // Gold-ochre woven trim borders
    ctx.strokeStyle = '#e2b462';
    ctx.lineWidth = 10;
    ctx.strokeRect(12, 12, 488, 232);

    // Crisp Alpine Frostspire peak emblem in weathered gold-cream
    ctx.fillStyle = '#f2dfba';
    ctx.beginPath();
    ctx.moveTo(145, 195);
    ctx.lineTo(245, 62);
    ctx.lineTo(315, 168);
    ctx.lineTo(362, 108);
    ctx.lineTo(420, 195);
    ctx.closePath();
    ctx.fill();

    // Snowcap highlight on peak
    ctx.fillStyle = '#fff8ee';
    ctx.beginPath();
    ctx.moveTo(212, 108);
    ctx.lineTo(245, 62);
    ctx.lineTo(282, 118);
    ctx.lineTo(258, 110);
    ctx.lineTo(238, 122);
    ctx.closePath();
    ctx.fill();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private createCanvasTarpTexture(): THREE.CanvasTexture {
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const rng = createSeededRng(9090);

    ctx.fillStyle = '#b8ab8e';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < size; i += 3) {
      const alpha = 0.06 + rng() * 0.06;
      ctx.fillStyle = i % 6 === 0 ? `rgba(70, 62, 48, ${alpha})` : `rgba(224, 214, 194, ${alpha})`;
      ctx.fillRect(i, 0, 2, size);
      ctx.fillRect(0, i, size, 2);
    }

    for (let i = 0; i < 45; i++) {
      const x = rng() * size;
      const y = rng() * size;
      const r = 14 + rng() * 56;
      const grad = ctx.createRadialGradient(x, y, 2, x, y, r);
      grad.addColorStop(0, y > 340 ? 'rgba(52, 68, 44, 0.24)' : 'rgba(68, 58, 42, 0.18)');
      grad.addColorStop(1, 'rgba(68, 58, 42, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(64, 54, 40, 0.45)';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 6]);
    ctx.beginPath();
    ctx.moveTo(size * 0.33, 0);
    ctx.lineTo(size * 0.33, size);
    ctx.moveTo(size * 0.67, 0);
    ctx.lineTo(size * 0.67, size);
    ctx.stroke();

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  private createCarvedMonolithTexture(): THREE.CanvasTexture {
    const w = 512;
    const h = 512;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    const rng = createSeededRng(4040);

    ctx.fillStyle = '#9da3a2';
    ctx.fillRect(0, 0, w, h);

    for (let i = 0; i < 400; i++) {
      const x = rng() * w;
      const y = rng() * h;
      const rad = 4 + rng() * 26;
      const v = 118 + Math.floor(rng() * 68);
      ctx.fillStyle = `rgba(${v}, ${v + 4}, ${v + 4}, 0.28)`;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(34, 40, 32, 0.65)';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    const runes = [
      [[256, 140], [256, 340]],
      [[205, 185], [256, 145], [307, 185]],
      [[205, 265], [256, 225], [307, 265]],
      [[218, 325], [294, 325]],
    ];
    for (const pts of runes) {
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        if (i === 0) ctx.moveTo(pts[i][0], pts[i][1]);
        else ctx.lineTo(pts[i][0], pts[i][1]);
      }
      ctx.stroke();
    }

    const mossGrad = ctx.createLinearGradient(0, 0, 0, h * 0.48);
    mossGrad.addColorStop(0, 'rgba(52, 84, 38, 0.92)');
    mossGrad.addColorStop(0.65, 'rgba(68, 98, 46, 0.52)');
    mossGrad.addColorStop(1, 'rgba(68, 98, 46, 0.0)');
    ctx.fillStyle = mossGrad;
    ctx.fillRect(0, 0, w, h * 0.5);

    const baseMoss = ctx.createLinearGradient(0, h, 0, h * 0.72);
    baseMoss.addColorStop(0, 'rgba(48, 78, 36, 0.88)');
    baseMoss.addColorStop(1, 'rgba(48, 78, 36, 0.0)');
    ctx.fillStyle = baseMoss;
    ctx.fillRect(0, h * 0.7, w, h * 0.3);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  }

  private clearGroup(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.InstancedMesh) {
          obj.dispose();
        } else if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
    }
    for (let i = 0; i < this.ownedGeometries.length; i++) {
      this.ownedGeometries[i].dispose();
    }
    this.ownedGeometries.length = 0;
    for (let i = 0; i < this.ownedMaterials.length; i++) {
      this.ownedMaterials[i].dispose();
    }
    this.ownedMaterials.length = 0;

    this.submergedMeshes.length = 0;
    this.tarpMesh = null;
    this.tarpBasePositions = null;
    this.tarpMaterial = null;
    this.kettlePivot = null;
    this.pennantMesh = null;
    this.pennantBasePositions = null;
    this.rustCacheLid = null;
    this.summitEmberMesh = null;
    this.summitEmberMat = null;
    this.summitFlameGroup = null;
    this.summitFlameCoreMat = null;
    this.summitHaloMat = null;
    this.summitGlowPoolMesh = null;
    this.summitGlowPoolMat = null;
  }
}

// =========================================================================
// GEOMETRY NORMALIZATION, uv1 GUARANTEE & ZERO-DEPENDENCY MESH MERGING
// =========================================================================

/** Guarantees both `uv` and `uv1` exist on geometry so `aoMap` works cleanly in Three.js r172! */
function ensureUv1(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geo.getAttribute('uv')) {
    const count = geo.getAttribute('position')?.count ?? 0;
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  if (!geo.getAttribute('uv1')) {
    const uvAttr = geo.getAttribute('uv');
    const srcArr = uvAttr.array as Float32Array;
    geo.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(srcArr), 2));
  }
  return geo;
}

/**
 * Creates a plank BoxGeometry whose UVs are cleanly mapped to row `slotIndex` of a vertical `slotCount` atlas.
 */
function createAtlasPlankGeometry(
  width: number,
  height: number,
  depth: number,
  slotIndex: number,
  slotCount: number
): THREE.BufferGeometry {
  const geo = new THREE.BoxGeometry(width, height, depth);
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  const vMin = 1.0 - (slotIndex + 1) / slotCount;
  const vMax = 1.0 - slotIndex / slotCount;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i);
    const v = uv.getY(i);
    uv.setXY(i, u, vMin + v * (vMax - vMin));
  }
  ensureUv1(geo);
  return geo;
}

/**
 * Merges a list of transformed static BufferGeometries into ONE clean indexed BufferGeometry
 * containing position, normal, uv, and uv1!
 */
function mergeStaticGeometries(entries: StaticBatchEntry[]): THREE.BufferGeometry | null {
  if (entries.length === 0) return null;
  const baked: THREE.BufferGeometry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const clone = ensureUv1(entries[i].geometry.clone());
    clone.applyMatrix4(entries[i].matrix);
    baked.push(clone);
  }
  return mergeRawGeometries(baked);
}

/**
 * Pure indexed BufferGeometry merger (zero external dependencies, preserves position, normal, uv, uv1).
 */
function mergeRawGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;

  let totalVerts = 0;
  let totalIndices = 0;
  for (let i = 0; i < geos.length; i++) {
    const g = geos[i];
    const pos = g.getAttribute('position');
    if (!pos) continue;
    totalVerts += pos.count;
    totalIndices += g.index ? g.index.count : pos.count;
  }
  if (totalVerts === 0) return null;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const uv1s = new Float32Array(totalVerts * 2);
  const indices = new Uint32Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;

  for (let i = 0; i < geos.length; i++) {
    const g = geos[i];
    ensureUv1(g);
    const pos = g.getAttribute('position');
    if (!pos) continue;
    const norm = g.getAttribute('normal');
    const uv = g.getAttribute('uv');
    const uv1 = g.getAttribute('uv1');
    const count = pos.count;

    positions.set(pos.array as Float32Array, vOffset * 3);
    if (norm) normals.set(norm.array as Float32Array, vOffset * 3);
    else {
      for (let k = 0; k < count; k++) normals[(vOffset + k) * 3 + 1] = 1;
    }
    uvs.set(uv.array as Float32Array, vOffset * 2);
    uv1s.set(uv1.array as Float32Array, vOffset * 2);

    if (g.index) {
      const idxArr = g.index.array;
      for (let k = 0; k < idxArr.length; k++) {
        indices[iOffset++] = idxArr[k] + vOffset;
      }
    } else {
      for (let k = 0; k < count; k++) {
        indices[iOffset++] = vOffset + k;
      }
    }

    vOffset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('uv1', new THREE.BufferAttribute(uv1s, 2));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  return merged;
}
