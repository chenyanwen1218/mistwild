import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  TreeInstance,
  Vec3,
  WORLD_CONFIG,
} from '../types/game';
import {
  LoadedAssets,
  cloneAoMapForUv1,
  ensureUv1,
  extractInstancedPartsFromGltf,
} from '../assets/TextureLibrary';
import type { ITerrainSystem } from '../world/TerrainSystem';
import {
  ForestShaderUniforms,
  createAlpineSnowflakeMaterial,
  createConiferDepthMaterial,
  createConiferNeedleTexture,
  createForestShaderUniforms,
  patchConiferBarkMaterial,
  patchConiferFoliageMaterial,
  patchConiferSnowPillowMaterial,
} from './forestShaders';

type TreeSpecies = 'spruce' | 'pine' | 'fir' | 'snag';
type LiveConiferSpecies = 'spruce' | 'pine' | 'fir';

interface HeroTreeState {
  id: string;
  instance: TreeInstance;
  species: LiveConiferSpecies;
  slot: number;
  stumpSlot: number;
  shadowSlot: number;
  shudderTimer: number;
  shudderDirX: number;
  shudderDirZ: number;
  lastHealthSeen: number;
  baseY: number;
  slopeLift: number;
  fallYaw: number;
  baseTrunkScale: THREE.Vector3;
  baseCanopyScale: THREE.Vector3;
  shadowScale: number;
  isDynamicPromotion: boolean;
}

interface HeroSpeciesBatch {
  species: LiveConiferSpecies;
  trunkMesh: THREE.InstancedMesh;
  foliageMesh: THREE.InstancedMesh;
  aShudderAttr: THREE.InstancedBufferAttribute;
  capacity: number;
  usedSlots: number;
  slotToTreeId: Array<string | null>;
  treeIdToSlot: Map<string, number>;
  standingTrunkMatrices: Array<THREE.Matrix4 | null>;
  standingCanopyMatrices: Array<THREE.Matrix4 | null>;
}

interface InstancedBatch {
  species: TreeSpecies;
  sectorKey: string;
  trunkMesh: THREE.InstancedMesh;
  foliageMesh: THREE.InstancedMesh | null;
  snowPillowMesh: THREE.InstancedMesh | null;
  snowPillowTreeIds: string[];
  snowPillowMatrices: THREE.Matrix4[];
  treeIds: string[];
  matrices: THREE.Matrix4[];
  canopyMatrices: (THREE.Matrix4 | null)[];
  canCastShadow: boolean;
  isSnowline: boolean;
  centerX: number;
  centerZ: number;
  boundRadius: number;
}

// Deterministic fast PRNG (Mulberry32)
function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

export class ForestSystem {
  public group: THREE.Group;
  public trees: TreeInstance[] = [];

  private terrain: ITerrainSystem | null = null;
  private assets: LoadedAssets | null = null;
  private uniforms: ForestShaderUniforms = createForestShaderUniforms();

  private scenicBatches: InstancedBatch[] = [];
  private heroBatches = new Map<LiveConiferSpecies, HeroSpeciesBatch>();
  private heroTreeStates = new Map<string, HeroTreeState>();
  private initialTreeSnapshots: TreeInstance[] = [];

  // Shared instanced stump & shadow pools for hero choppable trees
  private heroStumpMesh: THREE.InstancedMesh | null = null;
  private heroStumpCapacity = 40;
  private heroStumpUsed = 0;
  private heroShadowDiscMesh: THREE.InstancedMesh | null = null;
  private heroShadowCapacity = 40;
  private heroShadowUsed = 0;
  private sharedContactShadowTex: THREE.Texture | null = null;
  private heritageShadowCasters: THREE.InstancedMesh[] = [];
  private heritageShadowDiscMesh: THREE.InstancedMesh | null = null;
  private nearMeadowRockMesh: THREE.InstancedMesh[] = [];

  // Shared materials & geometries
  private trunkMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private scenicFoliageMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private heroFoliageMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private snowPillowMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private scenicDepthMaterials = new Map<string, THREE.MeshDepthMaterial>();
  private heroDepthMaterials = new Map<string, THREE.MeshDepthMaterial>();
  private snagMaterial: THREE.MeshStandardMaterial | null = null;
  private heroStumpMaterial: THREE.MeshStandardMaterial | null = null;
  private stumpHeartwoodMaterial: THREE.MeshStandardMaterial | null = null;
  private stumpMossMaterial: THREE.MeshStandardMaterial | null = null;

  // Frostspire Summit drifting alpine snowflake particles
  private summitSnowPoints: THREE.Points | null = null;
  private summitSnowMat: THREE.ShaderMaterial | null = null;
  private cachedCamera: THREE.PerspectiveCamera | null = null;
  private fallbackShadowTex: THREE.Texture | null = null;
  private ownedMaterials: THREE.Material[] = [];

  // Pre-allocated zero-GC scratch objects (ZERO per-frame allocations!)
  private _dummy = new THREE.Object3D();
  private _shadowDummy = new THREE.Object3D();
  private _shudderDirtyBatches = new Set<HeroSpeciesBatch>();
  private _matrixDirtyBatches = new Set<HeroSpeciesBatch>();
  private _fallTransform = new THREE.Matrix4();
  private _liftMat = new THREE.Matrix4();
  private _rotMat = new THREE.Matrix4();
  private _swayMat = new THREE.Matrix4();
  private _scaleMat = new THREE.Matrix4();
  private _lastShadowCullX = 1e9;
  private _lastShadowCullZ = 1e9;
  private _lastShadowCullY = 1e9;
  private _lastDaylightShadowState = false;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ForestSystem';
  }

  public init(terrain: ITerrainSystem, assets: LoadedAssets): void {
    this.terrain = terrain;
    this.assets = assets;
    this.clearSceneObjects();

    this.trees = [];
    this.scenicBatches = [];
    this.heroBatches.clear();
    this.heroTreeStates.clear();
    this.initialTreeSnapshots = [];
    this.heroStumpUsed = 0;
    this.heroShadowUsed = 0;
    this.heritageShadowCasters = [];
    this.heritageShadowDiscMesh = null;
    this.nearMeadowRockMesh = [];
    this.cachedCamera = null;
    this._lastShadowCullX = 1e9;
    this._lastShadowCullZ = 1e9;
    this._lastShadowCullY = 1e9;

    this.sharedContactShadowTex = assets.contactShadow || this.createFallbackContactShadow();

    // Build shared PBR materials using deep Alpine Spruce Forest Green needle cutouts & 3D snow pillow shaders
    this.buildSharedMaterials(assets);

    // Generate scenic forest (~216 trees) + ~28 choppable hero conifers
    const rng = createRng(20260412);
    const scenicTrees = this.populateScenicForest(terrain, rng);
    const heroTrees = this.populateHeroChoppableTrees(terrain, rng);

    // Public trees array: hero trees first so players/physics/survival find them immediately
    this.trees.push(...heroTrees, ...scenicTrees);
    this.initialTreeSnapshots = this.trees.map((t) => ({ ...t }));

    // 1. Build spatially partitioned, frustum-culled instanced scenic forest (+ 3D snow pillows on snowline conifers!)
    this.buildInstancedForest(scenicTrees);

    // 2. Build instanced photoscanned forest-floor heritage props (lean stump & dead log batches)
    this.scatterForestFloorHeritageProps(terrain, assets, rng);

    // 3. Build batched, shared-material instanced pools for all ~28 choppable hero conifers
    this.buildInstancedHeroForest(heroTrees);

    // 4. Build subtle Frostspire Summit alpine snowflake flurry particles (1 Draw Call, y > 21m)
    this.buildSummitSnowflakes();
  }

  private createFallbackContactShadow(): THREE.Texture {
    if (this.fallbackShadowTex) return this.fallbackShadowTex;
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 128;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.56)');
    grad.addColorStop(0.45, 'rgba(0, 0, 0, 0.28)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);
    this.fallbackShadowTex = new THREE.CanvasTexture(c);
    return this.fallbackShadowTex;
  }

  private buildSharedMaterials(assets: LoadedAssets): void {
    const bark = assets.bark;
    const wood = assets.wood;
    const snow = assets.terrain?.snow;
    const barkAoUv1 = cloneAoMapForUv1(bark?.ao);
    const woodAoUv1 = cloneAoMapForUv1(wood?.ao);

    // 1. Bark trunk PBR materials (rich weathered cedar-pine brown bark — ZERO pale green plastic!)
    const trunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x9a7458),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(2.15, 2.15),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.96,
      aoMap: barkAoUv1,
      aoMapIntensity: 0.96,
      envMapIntensity: 0.36,
      vertexColors: true,
    });
    patchConiferBarkMaterial(trunkMat, this.uniforms);
    this.trunkMaterials.set('living', trunkMat);
    this.ownedMaterials.push(trunkMat);

    // Authentic warm weathered cinnamon-umber upper bark of Alpine Scots Pine (Pinus sylvestris)
    const pineTrunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x9e6c52),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(2.05, 2.05),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.94,
      aoMap: barkAoUv1,
      aoMapIntensity: 0.94,
      envMapIntensity: 0.36,
      vertexColors: true,
    });
    patchConiferBarkMaterial(pineTrunkMat, this.uniforms);
    this.trunkMaterials.set('pine', pineTrunkMat);
    this.ownedMaterials.push(pineTrunkMat);

    // Weathered silvery-grey dead alpine snag trunk
    const snagMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xa69f96),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.96,
      aoMap: barkAoUv1,
      aoMapIntensity: 0.88,
      envMapIntensity: 0.40,
      vertexColors: true,
    });
    patchConiferBarkMaterial(snagMat, this.uniforms);
    this.snagMaterial = snagMat;
    this.ownedMaterials.push(snagMat);

    // Unified hero stump material (bark + splintered pale heartwood)
    const stumpMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xb8936e),
      map: wood?.albedo ?? null,
      normalMap: wood?.normal ?? null,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: wood?.roughness ?? null,
      roughness: 0.90,
      aoMap: woodAoUv1,
      aoMapIntensity: 0.85,
      envMapIntensity: 0.42,
      vertexColors: true,
    });
    this.heroStumpMaterial = stumpMat;
    this.stumpHeartwoodMaterial = stumpMat;
    this.stumpMossMaterial = new THREE.MeshStandardMaterial({ color: 0x2e4424, roughness: 0.96, envMapIntensity: 0.30 });
    this.ownedMaterials.push(stumpMat, this.stumpMossMaterial);

    // 2. Authentic Deep Alpine Spruce / Silver Fir / Scots Pine Needle Foliage Materials
    //    (Deep evergreen base tint + low envMapIntensity + matte roughness + crisp alphaTest = ZERO white paper glare, ZERO lime!)
    const fol = assets.foliage;
    const speciesConfig: Array<{
      key: LiveConiferSpecies;
      color: number;
      roughness: number;
      sway: number;
      tint: number;
      tex: { albedo: THREE.Texture; normal: THREE.Texture; roughness: THREE.Texture };
    }> = [
      {
        key: 'spruce',
        color: 0xe4eedc,
        roughness: 0.92,
        sway: 0.90,
        tint: 0.10,
        tex: fol?.spruceNeedleAlbedo
          ? { albedo: fol.spruceNeedleAlbedo, normal: fol.spruceNeedleNormal, roughness: fol.spruceNeedleRoughness }
          : fol?.needleAlbedo
          ? { albedo: fol.needleAlbedo, normal: fol.needleNormal, roughness: fol.needleRoughness }
          : createConiferNeedleTexture('spruce'),
      },
      {
        key: 'pine',
        color: 0xececd4,
        roughness: 0.90,
        sway: 1.06,
        tint: 0.12,
        tex: fol?.pineNeedleAlbedo
          ? { albedo: fol.pineNeedleAlbedo, normal: fol.pineNeedleNormal, roughness: fol.pineNeedleRoughness }
          : createConiferNeedleTexture('pine'),
      },
      {
        key: 'fir',
        color: 0xdcead8,
        roughness: 0.93,
        sway: 0.82,
        tint: 0.10,
        tex: fol?.firNeedleAlbedo
          ? { albedo: fol.firNeedleAlbedo, normal: fol.firNeedleNormal, roughness: fol.firNeedleRoughness }
          : createConiferNeedleTexture('fir'),
      },
    ];

    for (const cfg of speciesConfig) {
      const makeFoliageMat = (useInstancedShudder: boolean): THREE.MeshStandardMaterial => {
        const mat = new THREE.MeshStandardMaterial({
          color: new THREE.Color(cfg.color),
          map: cfg.tex.albedo,
          normalMap: cfg.tex.normal,
          normalScale: new THREE.Vector2(0.36, 0.36),
          roughnessMap: cfg.tex.roughness,
          roughness: cfg.roughness,
          metalness: 0.0,
          envMapIntensity: 0.38, // Natural alpine sky-dome fill so shaded needles stay lush forest green (ZERO black silhouettes!)
          emissive: new THREE.Color(0x000000),
          emissiveIntensity: 0.0,
          alphaTest: 0.22,
          alphaToCoverage: true,
          side: THREE.DoubleSide,
          vertexColors: true,
        });
        patchConiferFoliageMaterial(mat, this.uniforms, {
          swayMultiplier: cfg.sway,
          tintStrength: cfg.tint,
          useInstancedShudder,
        });
        this.ownedMaterials.push(mat);
        return mat;
      };

      this.scenicFoliageMaterials.set(cfg.key, makeFoliageMat(false));
      this.scenicDepthMaterials.set(cfg.key, createConiferDepthMaterial(cfg.tex.albedo, 0.26, this.uniforms, cfg.sway, false));
      this.heroFoliageMaterials.set(cfg.key, makeFoliageMat(true));
      this.heroDepthMaterials.set(cfg.key, createConiferDepthMaterial(cfg.tex.albedo, 0.26, this.uniforms, cfg.sway, true));
      this.ownedMaterials.push(this.scenicDepthMaterials.get(cfg.key)!, this.heroDepthMaterials.get(cfg.key)!);

      // 3. Dedicated 3D Fluffy Alpine Snow Pillow Material (uses real Poly Haven crystalline snow normal texture!)
      const snowPillowMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0xffffff),
        map: snow?.albedo ?? null,
        normalMap: snow?.normal ?? null,
        normalScale: new THREE.Vector2(1.25, 1.25),
        roughnessMap: snow?.roughness ?? null,
        roughness: 0.78,
        metalness: 0.0,
        envMapIntensity: 0.32,
        vertexColors: true,
      });
      patchConiferSnowPillowMaterial(snowPillowMat, this.uniforms, cfg.sway * 0.92);
      this.snowPillowMaterials.set(cfg.key, snowPillowMat);
      this.ownedMaterials.push(snowPillowMat);
    }
  }

  /**
   * Instances decimated photoscanned `stump`, `dead_log`, and curated meadow/shore `rock_moss` GLTF boulders
   * with grounded shadow casting on near-valley props and soft contact AO discs underneath!
   */
  private scatterForestFloorHeritageProps(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const stumpModel = assets.models?.stump;
    const deadLogModel = assets.models?.dead_log;
    const rockMossModel = assets.models?.rock_moss;

    const propGroup = new THREE.Group();
    propGroup.name = 'ForestFloorHeritageProps';
    const dummy = this._dummy;
    const contactDiscs: Array<{ x: number; y: number; z: number; r: number }> = [];
    const sx = WORLD_CONFIG.SPAWN_POS.x;
    const sz = WORLD_CONFIG.SPAWN_POS.z;
    const lakeCx = WORLD_CONFIG.LAKE_CENTER.x;
    const lakeCz = WORLD_CONFIG.LAKE_CENTER.z;

    if (stumpModel) {
      const nearStumps: THREE.Matrix4[] = [];
      const farStumps: THREE.Matrix4[] = [];
      for (let i = 0; i < 110 && nearStumps.length + farStumps.length < 14; i++) {
        const x = (rng() - 0.5) * 155;
        const z = (rng() - 0.5) * 135 - 6;
        if (this.blocksSpawnAndSummitVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.04);
        if (!site.valid) continue;
        const sc = 0.78 + rng() * 0.52;
        dummy.position.set(x, site.y - 0.04, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        const isNearMeadow =
          Math.hypot(x - sx, z - sz) < 46 || Math.hypot(x - lakeCx, z - lakeCz) < 42;
        if (isNearMeadow) {
          nearStumps.push(dummy.matrix.clone());
          contactDiscs.push({ x, y: site.y + 0.025, z, r: 0.72 * sc });
        } else {
          farStumps.push(dummy.matrix.clone());
        }
      }

      const parts = extractInstancedPartsFromGltf(stumpModel);
      for (const part of parts) {
        if (nearStumps.length > 0) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, nearStumps.length);
          for (let i = 0; i < nearStumps.length; i++) im.setMatrixAt(i, nearStumps[i]);
          im.count = nearStumps.length;
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = true;
          im.receiveShadow = true;
          im.frustumCulled = true;
          im.computeBoundingSphere();
          this.heritageShadowCasters.push(im);
          propGroup.add(im);
        }
        if (farStumps.length > 0) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, farStumps.length);
          for (let i = 0; i < farStumps.length; i++) im.setMatrixAt(i, farStumps[i]);
          im.count = farStumps.length;
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = false;
          im.receiveShadow = true;
          im.frustumCulled = true;
          im.computeBoundingSphere();
          propGroup.add(im);
        }
      }
    }

    if (deadLogModel) {
      const nearLogs: THREE.Matrix4[] = [];
      const farLogs: THREE.Matrix4[] = [];
      for (let i = 0; i < 95 && nearLogs.length + farLogs.length < 12; i++) {
        const x = (rng() - 0.5) * 150;
        const z = (rng() - 0.5) * 130 - 8;
        if (this.blocksSpawnAndSummitVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.02);
        if (!site.valid) continue;
        const sc = 0.84 + rng() * 0.46;
        dummy.position.set(x, site.y - 0.05, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        const isNearMeadow =
          Math.hypot(x - sx, z - sz) < 46 || Math.hypot(x - lakeCx, z - lakeCz) < 42;
        if (isNearMeadow) {
          nearLogs.push(dummy.matrix.clone());
          contactDiscs.push({ x, y: site.y + 0.025, z, r: 1.55 * sc });
        } else {
          farLogs.push(dummy.matrix.clone());
        }
      }

      const parts = extractInstancedPartsFromGltf(deadLogModel);
      for (const part of parts) {
        if (nearLogs.length > 0) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, nearLogs.length);
          for (let i = 0; i < nearLogs.length; i++) im.setMatrixAt(i, nearLogs[i]);
          im.count = nearLogs.length;
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = true;
          im.receiveShadow = true;
          im.frustumCulled = true;
          im.computeBoundingSphere();
          this.heritageShadowCasters.push(im);
          propGroup.add(im);
        }
        if (farLogs.length > 0) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, farLogs.length);
          for (let i = 0; i < farLogs.length; i++) im.setMatrixAt(i, farLogs[i]);
          im.count = farLogs.length;
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = false;
          im.receiveShadow = true;
          im.frustumCulled = true;
          im.computeBoundingSphere();
          propGroup.add(im);
        }
      }
    }

    // Curated grounded photoscanned `rock_moss` boulders anchoring Spawn Overlook meadow & Mirrorwater Tarn SW shore
    // (casts authentic sunlit rock shadows across the meadow in `01`/`02`/`03`/`09`/`10`!)
    if (rockMossModel) {
      const curatedRockSpecs: Array<{ x: number; z: number; rotY: number; sc: number }> = [
        { x: -9.8, z: 32.8, rotY: 0.45, sc: 0.88 },
        { x: -17.4, z: 29.2, rotY: 1.85, sc: 0.96 },
        { x: -5.5, z: 26.2, rotY: -0.65, sc: 1.05 },
        { x: 1.2, z: 20.6, rotY: 2.35, sc: 1.12 },
        { x: -12.2, z: 22.4, rotY: 0.95, sc: 0.92 },
        { x: -19.2, z: 21.8, rotY: -1.25, sc: 0.84 },
        { x: 8.8, z: 16.2, rotY: 1.15, sc: 1.08 },
        { x: -23.8, z: 31.4, rotY: -0.35, sc: 0.90 },
      ];
      const rockMatrices: THREE.Matrix4[] = [];
      for (const rk of curatedRockSpecs) {
        if (!terrain.isInsideBounds(rk.x, rk.z)) continue;
        const ry = terrain.getHeight(rk.x, rk.z);
        if (!Number.isFinite(ry) || ry < 0.15 || ry > 14.0) continue;
        dummy.position.set(rk.x, ry - 0.08, rk.z);
        dummy.rotation.set(0, rk.rotY, 0);
        dummy.scale.setScalar(rk.sc);
        dummy.updateMatrix();
        rockMatrices.push(dummy.matrix.clone());
        contactDiscs.push({ x: rk.x, y: ry + 0.025, z: rk.z, r: 1.18 * rk.sc });
      }

      if (rockMatrices.length > 0) {
        const parts = extractInstancedPartsFromGltf(rockMossModel);
        for (const part of parts) {
          const mat = Array.isArray(part.material)
            ? part.material.map((m) => m.clone())
            : (part.material as THREE.Material).clone();
          const matsArr = Array.isArray(mat) ? mat : [mat];
          for (const mm of matsArr) {
            if (mm instanceof THREE.MeshStandardMaterial) {
              mm.roughness = 0.92;
              mm.envMapIntensity = 0.34;
            }
            this.ownedMaterials.push(mm);
          }
          const im = new THREE.InstancedMesh(part.geometry, mat, rockMatrices.length);
          for (let i = 0; i < rockMatrices.length; i++) im.setMatrixAt(i, rockMatrices[i]);
          im.count = rockMatrices.length;
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = true;
          im.receiveShadow = true;
          im.frustumCulled = true;
          im.computeBoundingSphere();
          this.heritageShadowCasters.push(im);
          this.nearMeadowRockMesh.push(im);
          propGroup.add(im);
        }
      }
    }

    // Soft grounded contact AO discs beneath near boulders, stumps & fallen logs (grounds props in all weather!)
    if (contactDiscs.length > 0) {
      const discGeo = new THREE.PlaneGeometry(1, 1);
      discGeo.rotateX(-Math.PI / 2);
      const discMat = new THREE.MeshBasicMaterial({
        map: this.sharedContactShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.62,
        polygonOffset: true,
        polygonOffsetFactor: -1,
      });
      this.ownedMaterials.push(discMat);
      const discIm = new THREE.InstancedMesh(discGeo, discMat, contactDiscs.length);
      for (let i = 0; i < contactDiscs.length; i++) {
        const d = contactDiscs[i];
        dummy.position.set(d.x, d.y, d.z);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(d.r, 1, d.r);
        dummy.updateMatrix();
        discIm.setMatrixAt(i, dummy.matrix);
      }
      discIm.count = contactDiscs.length;
      discIm.instanceMatrix.needsUpdate = true;
      discIm.castShadow = false;
      discIm.receiveShadow = false;
      discIm.frustumCulled = true;
      discIm.computeBoundingSphere();
      this.heritageShadowDiscMesh = discIm;
      propGroup.add(discIm);
    }

    if (propGroup.children.length > 0) {
      this.group.add(propGroup);
    }
  }

  /**
   * Deterministic slender Swiss Alps conifer crown width scale:
   * - Spruce / Mountain Fir: t.height * 0.34..0.38 (slender feathery alpine silhouette!)
   * - Scots Pine: t.height * 0.41..0.46 (sculptural slender bare lower trunk + airy upper crown!)
   */
  private computeCrownScale(tree: TreeInstance): number {
    const h01 = (hashStr(tree.id) % 1000) / 1000;
    if (tree.species === 'pine') {
      return tree.height * (0.42 + h01 * 0.05);
    }
    if (tree.species === 'fir') {
      return tree.height * (0.36 + h01 * 0.04);
    }
    return tree.height * (0.37 + h01 * 0.04);
  }

  /**
   * Guards BOTH:
   * 1) Frostspire Summit (-64, -78) 30m panorama clearing + wide East-Southeast sightline cone to Mirrorwater Tarn (26, -18)!
   * 2) Spawn Overlook (-14, 38) & Title Screen camera (-12.5, 41.5) panoramic vista framing!
   * 3) Lake shoreline, creek, footpaths, and landmark clearings!
   */
  private blocksSpawnAndSummitVista(x: number, z: number): boolean {
    // --- 1. LIBERATE FROSTSPIRE SUMMIT (-64, -78) 30m PANORAMA CLEARING ---
    const summitX = -64;
    const summitZ = -78;
    if (Math.hypot(x - summitX, z - summitZ) < 30.0) {
      return true;
    }

    // Wide unobstructed East-Southeast panoramic sightline cone from Frostspire Summit (-64, -78) -> Mirrorwater Tarn (26, -18)
    // Vector SL = (90, 60), unit = (0.83205, 0.5547). Also checks from viewing edge (-61, -74) at yaw 129°!
    {
      const dx = x - summitX;
      const dz = z - summitZ;
      const proj = dx * 0.83205 + dz * 0.5547;
      const perp = Math.abs(-dx * 0.5547 + dz * 0.83205);
      if (proj > -8.0 && proj < 92.0 && perp < 16.0 + proj * 0.50) {
        return true;
      }
      // Secondary cone from summit overlook camera point (-61, -74) facing 129° ESE -> (26, -18)
      const vx = x - -61;
      const vz = z - -74;
      const vProj = vx * 0.7771 + vz * 0.6294;
      const vPerp = Math.abs(-vx * 0.6294 + vz * 0.7771);
      if (vProj > -4.0 && vProj < 88.0 && vPerp < 13.0 + vProj * 0.44) {
        return true;
      }
    }

    // --- 2. TITLE SCREEN VISTA (-12.5, 41.5) & SPAWN OVERLOOK (-14, 38) CLEAN FRAMING ---
    const sx = WORLD_CONFIG.SPAWN_POS.x; // -14
    const sz = WORLD_CONFIG.SPAWN_POS.z; // 38

    // Clear generous 23.8m foreground bowl around both Spawn (-14, 38) and Title orbit (-12.5, 41.5)
    // (guarantees ZERO close framing spruce juts giant flat leaves across left 15% of `02_gameplay_spawn.jpg`!)
    if (Math.hypot(x - -13.2, z - 39.8) < 23.8) return true;

    // Keep Trailhead Overlook Cairn clearing open
    const cairn = DEFAULT_LANDMARKS[0].position;
    if (Math.hypot(x - cairn.x, z - cairn.z) < 11.5) return true;

    // Wide unobstructed sightline bowl from Spawn & Title camera across Mirrorwater Tarn (26, -18) & Frostspire Summit (-64, -78)
    if (z < sz + 8 && z > -46) {
      const dz = sz - z;
      if (dz > -6 && dz < 88) {
        const leftEdgeX = sx - dz * 0.48 - 8.5;
        const rightEdgeX = sx + dz * 0.98 + 13.5;
        if (x > leftEdgeX && x < rightEdgeX) {
          return true;
        }
      }
    }

    // Prevent giant foliage encroaching from the immediate right of Title Screen vista (01_title.jpg) & behind signpost in 02_gameplay_spawn.jpg
    if (x > 0.5 && x < 27.5 && z > 18.8 && z < 47.0) {
      return true;
    }

    // Clear Mirrorwater Tarn shoreline vista edge
    const lakeDx = (x - WORLD_CONFIG.LAKE_CENTER.x) / (WORLD_CONFIG.LAKE_RADIUS_X + 4.5);
    const lakeDz = (z - WORLD_CONFIG.LAKE_CENTER.z) / (WORLD_CONFIG.LAKE_RADIUS_Z + 4.5);
    if (lakeDx * lakeDx + lakeDz * lakeDz < 1.06) return true;

    // Clear inviting alpine footpath from Spawn (-14, 38) down toward southern lakeside (14, 14)
    const abx = 14 - sx;
    const abz = 14 - sz;
    const abLenSq = abx * abx + abz * abz;
    const t = Math.max(0, Math.min(1, ((x - sx) * abx + (z - sz) * abz) / abLenSq));
    const px = sx + abx * t;
    const pz = sz + abz * t;
    if (Math.hypot(x - px, z - pz) < 6.2) return true;

    return false;
  }

  private isValidTreeSite(
    x: number,
    z: number,
    terrain: ITerrainSystem,
    minWaterDepth = 0.12,
    _allowHighSnowline = false
  ): { valid: boolean; y: number } {
    if (!terrain.isInsideBounds(x, z)) return { valid: false, y: 0 };
    if (this.blocksSpawnAndSummitVista(x, z)) return { valid: false, y: 0 };

    const y = terrain.getHeight(x, z);
    if (!Number.isFinite(y)) return { valid: false, y: 0 };

    // STRICT alpine treeline cap: y <= 22.4m EVERYWHERE (including allowHigh groves!)
    // Guarantees NO tree can EVER stand taller than the Frostspire Summit camera lens or block the valley view!
    const maxAlt = 22.4;
    if (y > maxAlt || y < 0.45) return { valid: false, y };

    const waterDepth = terrain.getWaterDepth(x, z);
    if (waterDepth > minWaterDepth) return { valid: false, y };

    const slope = terrain.getSlope(x, z);
    if (slope > 0.68) return { valid: false, y };

    for (const lm of DEFAULT_LANDMARKS) {
      const clearR =
        lm.id === 'standing_stones'
          ? 9.5
          : lm.id === 'surveyor_ruin'
          ? 10.5
          : lm.id === 'frostspire_summit'
          ? 30.0
          : 8.5;
      if (Math.hypot(x - lm.position.x, z - lm.position.z) < clearR) {
        return { valid: false, y };
      }
    }

    return { valid: true, y };
  }

  private populateScenicForest(terrain: ITerrainSystem, rng: () => number): TreeInstance[] {
    const list: TreeInstance[] = [];
    const targetCount = 216;
    const minDistSq = 5.0 * 5.0;
    const cellSize = 5.5;
    const grid = new Map<string, Array<{ x: number; z: number }>>();

    const canPlace = (x: number, z: number): boolean => {
      const gx = Math.floor(x / cellSize);
      const gz = Math.floor(z / cellSize);
      for (let ix = gx - 2; ix <= gx + 2; ix++) {
        for (let iz = gz - 2; iz <= gz + 2; iz++) {
          const cell = grid.get(`${ix},${iz}`);
          if (!cell) continue;
          for (const p of cell) {
            const dx = x - p.x;
            const dz = z - p.z;
            if (dx * dx + dz * dz < minDistSq) return false;
          }
        }
      }
      return true;
    };

    const record = (x: number, z: number) => {
      const key = `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`;
      let arr = grid.get(key);
      if (!arr) {
        arr = [];
        grid.set(key, arr);
      }
      arr.push({ x, z });
    };

    const groves: Array<{
      cx: number;
      cz: number;
      rx: number;
      rz: number;
      count: number;
      speciesBias: TreeSpecies;
      allowHigh?: boolean;
    }> = [
      // Western Mountain Fir & Spruce Woods around Standing Stones
      { cx: -82, cz: 18, rx: 54, rz: 60, count: 40, speciesBias: 'fir' },
      { cx: -92, cz: -32, rx: 50, rz: 56, count: 36, speciesBias: 'spruce' },
      // Eastern Scots Pine Ridge & terrace above Surveyor Camp
      { cx: 84, cz: -18, rx: 54, rz: 62, count: 40, speciesBias: 'pine' },
      { cx: 74, cz: 44, rx: 48, rz: 46, count: 28, speciesBias: 'pine' },
      // Northern Ridge & creek valley (cleanly outside Frostspire ESE sightline cone!)
      { cx: 12, cz: -88, rx: 62, rz: 44, count: 36, speciesBias: 'spruce' },
      // Frostspire snowline alpine flank (strictly capped y <= 22.4m AND outside 30m clearing + ESE sightline cone!)
      { cx: -46, cz: -94, rx: 32, rz: 22, count: 20, speciesBias: 'spruce', allowHigh: true },
      { cx: -92, cz: -62, rx: 26, rz: 30, count: 16, speciesBias: 'spruce', allowHigh: true },
      // Southern overlook flanking woods (graceful framing on left & far right, NEVER encroaching on 01_title.jpg!)
      { cx: -48, cz: 58, rx: 34, rz: 28, count: 16, speciesBias: 'spruce' },
      { cx: 32, cz: 66, rx: 34, rz: 28, count: 16, speciesBias: 'pine' },
      // Far outer valley wilderness rim (castShadow = false always!)
      { cx: -110, cz: 92, rx: 54, rz: 44, count: 10, speciesBias: 'fir' },
      { cx: 106, cz: -88, rx: 54, rz: 44, count: 10, speciesBias: 'spruce' },
    ];

    const pickSpecies = (bias: TreeSpecies, y: number): TreeSpecies => {
      const r = rng();
      if (y > 18.8 && r < 0.22) return 'snag';
      if (bias === 'spruce') return r < 0.84 ? 'spruce' : r < 0.96 ? 'fir' : 'snag';
      if (bias === 'pine') return r < 0.84 ? 'pine' : r < 0.96 ? 'spruce' : 'snag';
      return r < 0.80 ? 'fir' : r < 0.96 ? 'spruce' : 'snag';
    };

    for (const g of groves) {
      let placedInGrove = 0;
      const maxAttempts = g.count * 10;
      for (let attempt = 0; attempt < maxAttempts && placedInGrove < g.count && list.length < targetCount; attempt++) {
        const angle = rng() * Math.PI * 2;
        const dist = Math.sqrt(rng());
        const x = g.cx + Math.cos(angle) * g.rx * dist;
        const z = g.cz + Math.sin(angle) * g.rz * dist;

        const site = this.isValidTreeSite(x, z, terrain, 0.12, Boolean(g.allowHigh));
        if (!site.valid) continue;
        if (!canPlace(x, z)) continue;

        record(x, z);
        placedInGrove++;

        const species = pickSpecies(g.speciesBias, site.y);
        // Authentic alpine krummholz stunting near treeline (y > 16m) so high trees NEVER tower over Frostspire Summit!
        const altStunt = 1.0 - clamp((site.y - 16.0) / 10.5, 0, 0.28);
        const scale = (0.78 + rng() * 0.48) * altStunt;
        const baseHeight = species === 'pine' ? 14.4 : species === 'spruce' ? 13.8 : species === 'fir' ? 12.8 : 9.2;
        const baseRadius = species === 'pine' ? 0.28 : species === 'spruce' ? 0.25 : species === 'fir' ? 0.28 : 0.22;
        const height = baseHeight * scale * (0.90 + rng() * 0.20);
        const radius = baseRadius * scale;

        list.push({
          id: `tree_scenic_${list.length}`,
          x,
          y: site.y - 0.08,
          z,
          scale,
          rotationY: rng() * Math.PI * 2,
          species,
          radius,
          height,
          health: 3,
          maxHealth: 3,
          isChoppable: false,
          state: 'standing',
          fallAngle: 0,
          fallDirX: 0,
          fallDirZ: 0,
          fallProgress: 0,
        });
      }
    }

    return list;
  }

  /**
   * Places ~28 individually choppable hero pines, spruces & firs with slender Swiss Alps silhouettes
   * framing (never encroaching on!) the Title Screen vista, Gameplay Spawn, and Frostspire Summit!
   */
  private populateHeroChoppableTrees(terrain: ITerrainSystem, rng: () => number): TreeInstance[] {
    const list: TreeInstance[] = [];
    const curatedSites: Array<{ x: number; z: number; species: LiveConiferSpecies; scale: number }> = [
      // West flank graceful framing (outside 02_gameplay_spawn.jpg & 01_title.jpg left edges!)
      { x: -25.2, z: 20.8, species: 'spruce', scale: 0.90 },
      { x: -33.2, z: 22.5, species: 'spruce', scale: 0.94 },
      { x: -32.8, z: 19.6, species: 'pine', scale: 0.94 },
      { x: -30.4, z: 13.8, species: 'fir', scale: 0.92 },
      { x: -35.2, z: 9.8, species: 'spruce', scale: 0.95 },
      // East flank graceful framing (cleanly clear of signpost at (-3.8, 34.2)!)
      // Plus 2 graceful mid-east meadow edge conifers (dry land, inside ±34m shadow frustum -> crisp sunlit tree shadows!)
      { x: 14.5, z: 16.5, species: 'pine', scale: 0.84 },
      { x: 19.2, z: 13.8, species: 'spruce', scale: 0.86 },
      { x: 29.5, z: 33.5, species: 'pine', scale: 0.90 },
      { x: 34.5, z: 26.5, species: 'fir', scale: 0.90 },
      { x: 37.5, z: 36.2, species: 'fir', scale: 0.92 },

      // Southern meadow & lakeside flanks (strictly dry land & outside lake)
      { x: -29.2, z: 18.6, species: 'pine', scale: 0.96 },
      { x: -33.8, z: 5.8, species: 'spruce', scale: 0.94 },
      { x: -30.0, z: -4.5, species: 'fir', scale: 0.96 },
      { x: -26.5, z: -13.5, species: 'pine', scale: 0.98 },
      { x: 33.5, z: 23.5, species: 'pine', scale: 0.96 },
      { x: 39.0, z: 20.0, species: 'spruce', scale: 0.92 },
      { x: 43.5, z: 16.0, species: 'pine', scale: 1.00 },
      { x: 49.5, z: 11.5, species: 'pine', scale: 0.98 },

      // Western valley woods edge (cleanly outside Frostspire ESE sightline cone!)
      { x: -36.5, z: 1.5, species: 'fir', scale: 0.98 },
      { x: -40.5, z: -4.0, species: 'spruce', scale: 0.96 },
      { x: -35.5, z: -14.5, species: 'fir', scale: 1.00 },
      { x: -55.5, z: -12.0, species: 'spruce', scale: 0.96 },
      { x: -59.5, z: -22.5, species: 'pine', scale: 0.98 },

      // Eastern lakeside & Surveyor Camp perimeter (strictly dry shore & outside Frostspire ESE cone!)
      { x: 59.5, z: -11.0, species: 'pine', scale: 1.00 },
      { x: 61.0, z: -25.0, species: 'spruce', scale: 0.96 },
      { x: 55.5, z: -34.5, species: 'pine', scale: 1.00 },
      { x: 46.0, z: -42.5, species: 'spruce', scale: 0.94 },
      { x: 56.0, z: -46.0, species: 'fir', scale: 0.98 },

      // Southern & far-East woods (ZERO hero trees in the Frostspire ESE sightline cone or 30m summit clearing!)
      { x: -33.5, z: 47.5, species: 'spruce', scale: 0.94 },
      { x: 30.5, z: 46.0, species: 'fir', scale: 0.92 },
      { x: 40.0, z: 37.5, species: 'spruce', scale: 0.92 },
      { x: 51.0, z: 27.5, species: 'pine', scale: 0.96 },
      { x: -56.0, z: 11.5, species: 'pine', scale: 0.98 },
    ];

    for (let i = 0; i < curatedSites.length; i++) {
      const s = curatedSites[i];
      let px = s.x + (rng() - 0.5) * 1.0;
      let pz = s.z + (rng() - 0.5) * 1.0;
      let site = this.isValidTreeSite(px, pz, terrain, 0.05);
      if (!site.valid) {
        for (let tries = 0; tries < 16 && !site.valid; tries++) {
          px = s.x + (rng() - 0.5) * 6.5;
          pz = s.z + (rng() - 0.5) * 6.5;
          site = this.isValidTreeSite(px, pz, terrain, 0.02);
        }
      }
      if (!site.valid) {
        // Strictly relocate away from vista/lake/summit rather than ever violating summit sightline or lake bounds!
        const safeX = s.x < 0 ? -34 - (i % 4) * 3 : 28 + (i % 4) * 4;
        const safeZ = 18 + (i % 5) * 5;
        if (this.blocksSpawnAndSummitVista(safeX, safeZ)) continue;
        const fallbackY = terrain.getHeight(safeX, safeZ);
        if (!Number.isFinite(fallbackY) || fallbackY < 0.6 || fallbackY > 22.0) continue;
        px = safeX;
        pz = safeZ;
        site = { valid: true, y: fallbackY };
      }

      const altStunt = 1.0 - clamp((site.y - 16.0) / 10.5, 0, 0.25);
      const baseHeight = s.species === 'pine' ? 14.2 : s.species === 'spruce' ? 13.6 : 12.6;
      const baseRadius = s.species === 'pine' ? 0.28 : s.species === 'spruce' ? 0.25 : 0.28;
      const scale = s.scale * (0.94 + rng() * 0.12) * altStunt;
      const height = baseHeight * scale;
      const radius = baseRadius * scale;

      list.push({
        id: `tree_hero_${i}`,
        x: px,
        y: site.y - 0.08,
        z: pz,
        scale,
        rotationY: rng() * Math.PI * 2,
        species: s.species,
        radius,
        height,
        health: 3,
        maxHealth: 3,
        isChoppable: true,
        state: 'standing',
        fallAngle: 0,
        fallDirX: 0,
        fallDirZ: 0,
        fallProgress: 0,
      });
    }

    return list;
  }

  // ===========================================================================
  // BOTANICAL SLENDER ALPINE CONIFER GEOMETRY BUILDERS (Feathery Fronds + 3D Snow Pillows!)
  // ===========================================================================

  private buildTrunkGeometry(species: TreeSpecies, seed: number, detail: 'hero' | 'scenic'): THREE.BufferGeometry {
    const rng = createRng(seed);
    const height = 1.0;
    const radialSegs = detail === 'hero' ? 10 : 5;
    const heightSegs = detail === 'hero' ? 8 : 5;

    const isSnag = species === 'snag';
    const isPine = species === 'pine';
    const crookX = (rng() - 0.5) * (isSnag ? 0.14 : isPine ? 0.08 : 0.03);
    const crookZ = (rng() - 0.5) * (isSnag ? 0.14 : isPine ? 0.08 : 0.03);

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const vertCountPerRing = radialSegs + 1;

    for (let iy = 0; iy <= heightSegs; iy++) {
      const t = iy / heightSegs;
      const y = t * height;

      let rad: number;
      if (isSnag) {
        rad = t < 0.12 ? 1.0 + (0.12 - t) * 3.4 : Math.max(0.065, 1.0 - Math.pow(t, 0.85) * 0.82);
        if (t > 0.84) rad *= 0.65 + Math.sin(iy * 2.3) * 0.22;
      } else if (isPine) {
        rad = t < 0.1 ? 1.0 + (0.1 - t) * 2.8 : Math.max(0.14, 1.0 - Math.pow(t, 1.1) * 0.78);
      } else {
        rad = t < 0.1 ? 1.0 + (0.1 - t) * 3.0 : Math.max(0.055, 1.0 - Math.pow(t, 0.8) * 0.94);
      }

      const bendFactor = t * t;
      const cx = crookX * bendFactor;
      const cz = crookZ * bendFactor;

      const mossStrength = Math.max(0, 1 - t * 4.8);
      const shade = 0.64 + t * 0.30;
      const rCol = shade * (1 - mossStrength * 0.42) * (isPine && t > 0.42 ? 1.24 : 1.0);
      const gCol = shade * (1 - mossStrength * 0.16) * (isPine && t > 0.42 ? 1.02 : 1.0);
      const bCol = shade * (1 - mossStrength * 0.45) * (isPine && t > 0.42 ? 0.82 : 1.0);

      for (let ix = 0; ix <= radialSegs; ix++) {
        const u = ix / radialSegs;
        const angle = u * Math.PI * 2;
        const buttress = t < 0.14 ? (1 - t / 0.14) * 0.30 * (0.5 + 0.5 * Math.cos(angle * 4 + seed)) : 0;
        const barkRidge = 1.0 + Math.sin(angle * 5 + iy * 0.9 + seed) * 0.08;
        const finalRad = rad * barkRidge + buttress;

        const px = cx + Math.cos(angle) * finalRad;
        const pz = cz + Math.sin(angle) * finalRad;
        positions.push(px, y, pz);
        normals.push(Math.cos(angle), 0.1 * (1 - t), Math.sin(angle));
        uvs.push(u * 1.1, t * 6.0);
        colors.push(rCol, gCol, bCol);
      }
    }

    for (let iy = 0; iy < heightSegs; iy++) {
      for (let ix = 0; ix < radialSegs; ix++) {
        const a = iy * vertCountPerRing + ix;
        const b = a + 1;
        const c = (iy + 1) * vertCountPerRing + ix;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return ensureUv1(geo);
  }

  /**
   * Builds slender dark-bark structural woody limbs & weathered lower dead stubs (lean, zero poking sticks!).
   */
  private buildStructuralBranchesGeometry(species: TreeSpecies, seed: number): THREE.BufferGeometry {
    const rng = createRng(seed + 991);
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const isSnag = species === 'snag';
    const isPine = species === 'pine';

    const addWoodyLimb = (
      x0: number,
      y0: number,
      z0: number,
      x1: number,
      y1: number,
      z1: number,
      r0: number,
      r1: number,
      shade: number
    ) => {
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dz = z1 - z0;
      const len = Math.hypot(dx, dy, dz) || 1;
      const fx = dx / len;
      const fy = dy / len;
      const fz = dz / len;

      const upX = Math.abs(fy) > 0.9 ? 1 : 0;
      const upY = Math.abs(fy) > 0.9 ? 0 : 1;
      let rx = fy * 0 - fz * upY;
      let ry = fz * upX - fx * 0;
      let rz = fx * upY - fy * upX;
      const rLen = Math.hypot(rx, ry, rz) || 1;
      rx /= rLen;
      ry /= rLen;
      rz /= rLen;
      const ux = fy * rz - fz * ry;
      const uy = fz * rx - fx * rz;
      const uz = fx * ry - fy * rx;

      const b = positions.length / 3;
      const ring0 = [
        [x0 + rx * r0, y0 + ry * r0, z0 + rz * r0],
        [x0 - rx * r0, y0 - ry * r0, z0 - rz * r0],
        [x0 + ux * r0, y0 + uy * r0, z0 + uz * r0],
        [x0 - ux * r0, y0 - uy * r0, z0 - uz * r0],
      ];
      const ring1 = [
        [x1 + rx * r1, y1 + ry * r1, z1 + rz * r1],
        [x1 - rx * r1, y1 - ry * r1, z1 - rz * r1],
        [x1 + ux * r1, y1 + uy * r1, z1 + uz * r1],
        [x1 - ux * r1, y1 - uy * r1, z1 - uz * r1],
      ];
      for (let k = 0; k < 4; k++) {
        positions.push(ring0[k][0], ring0[k][1], ring0[k][2]);
        normals.push(k === 0 ? rx : k === 1 ? -rx : 0, k === 2 ? uy : 0.3, k === 0 ? rz : k === 1 ? -rz : uz);
        uvs.push(k * 0.25, 0.25);
        colors.push(shade, shade * 0.94, shade * 0.88);

        positions.push(ring1[k][0], ring1[k][1], ring1[k][2]);
        normals.push(k === 0 ? rx : k === 1 ? -rx : 0, k === 2 ? uy : 0.3, k === 0 ? rz : k === 1 ? -rz : uz);
        uvs.push(k * 0.25, 0.45);
        colors.push(shade * 1.05, shade * 0.98, shade * 0.92);
      }
      for (let k = 0; k < 4; k++) {
        const n = (k + 1) % 4;
        const i0 = b + k * 2;
        const i1 = b + k * 2 + 1;
        const i2 = b + n * 2;
        const i3 = b + n * 2 + 1;
        indices.push(i0, i1, i2, i2, i1, i3);
      }
    };

    if (isSnag) {
      const count = 8;
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const y = 0.28 + t * 0.60 + (rng() - 0.5) * 0.04;
        const az = i * 2.39996 + rng() * 0.5;
        const len = (0.16 + rng() * 0.15) * (1 - t * 0.45);
        const rTrunk = Math.max(0.22, 0.95 * (1 - y * 0.78));
        const ca = Math.cos(az);
        const sa = Math.sin(az);
        addWoodyLimb(ca * rTrunk, y, sa * rTrunk, ca * (rTrunk + len), y + (rng() - 0.4) * 0.08, sa * (rTrunk + len), 0.22 * (1 - t * 0.5), 0.07, 0.68);
      }
    } else if (isPine) {
      // Gnarled iconic Scots Pine upper cinnamon limbs visibly cradling sculptural airy needle clouds!
      const crookX = (rng() - 0.5) * 0.08;
      const crookZ = (rng() - 0.5) * 0.08;
      for (let i = 0; i < 8; i++) {
        const frac = i / 7;
        const y = 0.50 + frac * 0.40 + (rng() - 0.5) * 0.04;
        const az = i * 2.39996 + rng() * 0.45;
        const limbR = (2.8 + (1 - Math.abs(frac - 0.30) * 1.4) * 3.2) * (0.85 + rng() * 0.28);
        const cx = crookX * y * y * 4.0;
        const cz = crookZ * y * y * 4.0;
        addWoodyLimb(
          cx + Math.cos(az) * 0.35,
          y,
          cz + Math.sin(az) * 0.35,
          cx + Math.cos(az) * limbR,
          y + 0.04 + rng() * 0.05,
          cz + Math.sin(az) * limbR,
          0.26 * (1 - frac * 0.55),
          0.08,
          0.84 + frac * 0.18
        );
      }
      for (let i = 0; i < 3; i++) {
        const y = 0.24 + i * 0.09 + rng() * 0.03;
        const az = i * 2.1 + rng() * 0.6;
        addWoodyLimb(Math.cos(az) * 0.6, y, Math.sin(az) * 0.6, Math.cos(az) * 1.3, y - 0.01, Math.sin(az) * 1.3, 0.14, 0.05, 0.56);
      }
    } else {
      // Spruce & Fir: delicate dead lower stubs + compact structural inner woody bough arms
      const deadStubs = 4;
      for (let i = 0; i < deadStubs; i++) {
        const y = 0.12 + (i / deadStubs) * 0.10 + rng() * 0.02;
        const az = i * 2.39996 + rng() * 0.6;
        const len = 0.45 + rng() * 0.45;
        const rT = Math.max(0.35, 0.95 * (1 - y * 1.1));
        addWoodyLimb(Math.cos(az) * rT, y, Math.sin(az) * rT, Math.cos(az) * (rT + len), y - 0.02, Math.sin(az) * (rT + len), 0.10, 0.03, 0.52);
      }

      const isFir = species === 'fir';
      const limbTiers = 5;
      for (let t = 0; t < limbTiers; t++) {
        const frac = t / (limbTiers - 1);
        const y = (isFir ? 0.21 : 0.25) + frac * 0.64;
        const env = Math.pow(1.0 - frac * 0.90, 0.90);
        // Compact inner woody branches (t.radius ~0.25m -> limbR ~3.8..4.4 gives ~1.0m internal woody arm!)
        const maxR = (isFir ? 4.1 : 3.8) * env;
        const limbsInTier = 3;
        const azOff = t * 2.39996 + rng() * 0.35;
        for (let b = 0; b < limbsInTier; b++) {
          const az = azOff + (b / limbsInTier) * Math.PI * 2 + (rng() - 0.5) * 0.25;
          const len = maxR * (0.82 + rng() * 0.24);
          const rT = Math.max(0.12, 0.9 * (1 - y * 0.88));
          addWoodyLimb(
            Math.cos(az) * rT,
            y,
            Math.sin(az) * rT,
            Math.cos(az) * len,
            y - len * (isFir ? 0.012 : 0.022),
            Math.sin(az) * len,
            Math.max(0.04, 0.16 * (1 - frac * 0.6)),
            0.025,
            0.58
          );
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return ensureUv1(geo);
  }

  /**
   * Builds slender, feathery Alpine Conifer needle-sprig canopies (180-320 tris per tree, ~50% LESS overdraw!):
   * - Individual needle sprig card width shrunk ~3.5-4x (0.26-0.36m wide in world meters -> delicate feathery spruce tips!)
   * - Authentic deep Alpine Spruce Forest Green baked interior AO (ZERO fluorescent lime, ZERO giant flat green triangles!)
   * - Narrow natural Scots Pine upper needle-cloud tufts with blue sky filtering between windswept branches!
   */
  private buildCanopyGeometry(
    species: TreeSpecies,
    seed: number,
    detail: 'hero' | 'scenic'
  ): THREE.BufferGeometry | null {
    if (species === 'snag') return null;
    const rng = createRng(seed);

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const swayArr: number[] = [];
    const snowCatchArr: number[] = [];
    const indices: number[] = [];

    /**
     * Adds ONE slender, feathery botanical conifer needle-sprig card (2 triangles, 4 vertices).
     * Width is dramatically narrower than v2 so silhouettes are airy & lacy — NEVER giant flat banana leaves!
     */
    const addNeedleSprigCard = (
      ox: number,
      oy: number,
      oz: number,
      azimuth: number,
      length: number,
      halfWidth: number,
      droop: number,
      pitchUp: number,
      rollTilt: number,
      swayBase: number,
      phase: number,
      innerCol: [number, number, number],
      outerCol: [number, number, number],
      normalUpY: number,
      snowCatch: number
    ) => {
      const ca = Math.cos(azimuth);
      const sa = Math.sin(azimuth);
      const px = -sa;
      const pz = ca;

      const tiltSin = Math.sin(rollTilt);
      const tiltCos = Math.cos(rollTilt);

      const nyRaw = Math.max(-0.35, Math.min(0.90, normalUpY));
      const horizN = Math.sqrt(Math.max(0.05, 1.0 - nyRaw * nyRaw));
      const nx = ca * horizN * 0.80 - px * tiltSin * 0.35;
      const ny = nyRaw * tiltCos + 0.12;
      const nz = sa * horizN * 0.80 - pz * tiltSin * 0.35;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const nnx = nx / nLen;
      const nny = ny / nLen;
      const nnz = nz / nLen;

      const yBase = oy;
      const yTip = oy + pitchUp - droop;
      const rBase = 0.0;
      const rTip = length;

      // Tapered base (0.62 * halfW) -> slightly flared feathery mid-tip (0.94 * halfW) prevents boxy rectangular edges!
      const baseIdx = positions.length / 3;
      const sprigPts: Array<[number, number, number, number, number, number, [number, number, number], number]> = [
        [
          ox + ca * rBase - px * halfWidth * 0.62,
          yBase - halfWidth * 0.22 * tiltSin,
          oz + sa * rBase - pz * halfWidth * 0.62,
          0.0,
          0.0,
          swayBase * 0.70,
          [innerCol[0], innerCol[1], innerCol[2]],
          snowCatch * 0.35,
        ],
        [
          ox + ca * rBase + px * halfWidth * 0.62,
          yBase + halfWidth * 0.22 * tiltSin,
          oz + sa * rBase + pz * halfWidth * 0.62,
          1.0,
          0.0,
          swayBase * 0.70,
          [innerCol[0], innerCol[1], innerCol[2]],
          snowCatch * 0.35,
        ],
        [
          ox + ca * rTip - px * halfWidth * 0.96,
          yTip - halfWidth * 0.28 * tiltSin,
          oz + sa * rTip - pz * halfWidth * 0.96,
          0.0,
          1.0,
          swayBase * 1.12,
          [outerCol[0], outerCol[1], outerCol[2]],
          snowCatch,
        ],
        [
          ox + ca * rTip + px * halfWidth * 0.96,
          yTip + halfWidth * 0.28 * tiltSin,
          oz + sa * rTip + pz * halfWidth * 0.96,
          1.0,
          1.0,
          swayBase * 1.12,
          [outerCol[0], outerCol[1], outerCol[2]],
          snowCatch,
        ],
      ];

      for (let i = 0; i < 4; i++) {
        const p = sprigPts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(nnx, nny, nnz);
        uvs.push(p[3], p[4]);
        colors.push(p[6][0], p[6][1], p[6][2]);
        swayArr.push(p[5], phase);
        snowCatchArr.push(p[7]);
      }

      indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx + 1, baseIdx + 3, baseIdx + 2);
    };

    if (species === 'spruce' || species === 'fir') {
      const isFir = species === 'fir';
      // Slender Swiss Alps conifer proportions (~4.4m crown scale for 14m spruce -> graceful ~2.0m crown radius!)
      const maxCrownR = isFir ? 0.40 : 0.38;
      const crookX = (rng() - 0.5) * 0.022;
      const crookZ = (rng() - 0.5) * 0.022;

      // 100% pure layered, feathery, airy Alpine Norway Spruce & Silver Fir needle sprays from lower crown to spire tip!
      const tierCount = detail === 'hero' ? (isFir ? 15 : 16) : isFir ? 11 : 12;
      const yStart = isFir ? 0.28 : 0.31;
      const yEnd = 0.978;

      for (let t = 0; t < tierCount; t++) {
        const frac = t / (tierCount - 1);
        const y = yStart + frac * (yEnd - yStart);

        const tierWave = t % 2 === 0 ? 1.03 : 0.90;
        const envelope = isFir
          ? Math.pow(1.0 - frac * 0.93, 0.84) * (0.94 + Math.sin(frac * Math.PI) * 0.14) * tierWave
          : Math.pow(1.0 - frac * 0.95, 0.90) * (0.90 + Math.sin(frac * Math.PI) * 0.16) * tierWave;

        const whorlR = Math.max(0.040, maxCrownR * envelope * (0.84 + rng() * 0.22));
        const boughsInWhorl = detail === 'hero' ? (frac < 0.15 ? 4 : frac < 0.80 ? 5 : 4) : frac < 0.72 ? 4 : 3;
        const azOffset = t * 2.39996 + rng() * 0.50;

        const cx = crookX * y * y;
        const cz = crookZ * y * y;

        // Lush natural shaded pine-green interior gradient (NEVER dark brown-black undersides!)
        const coreB = 0.48 + frac * 0.16;
        const innerCol: [number, number, number] = [coreB * 0.86, coreB * 1.14, coreB * 0.76];
        const tipB = 0.80 + frac * 0.20;
        const outerCol: [number, number, number] = [
          tipB * (0.92 + (rng() - 0.5) * 0.08),
          tipB * (1.06 + (rng() - 0.5) * 0.06),
          tipB * (0.80 + (rng() - 0.5) * 0.06),
        ];
        const swayBase = 0.22 + frac * 0.70;

        for (let b = 0; b < boughsInWhorl; b++) {
          const az = azOffset + (b / boughsInWhorl) * Math.PI * 2 + (rng() - 0.5) * 0.32;
          const branchY = y + (rng() - 0.5) * 0.030;
          const bLen = whorlR * (0.84 + rng() * 0.24);
          const phase = az * 1.8 + y * 4.8 + seed * 0.1;

          // Balanced feathery botanical spruce branchlet proportions (aspect ~1:2.4 — neither ribbon nor paddle!)
          const sprigLen = Math.max(0.074, bLen * (0.78 + rng() * 0.18));
          const sprigHalfW = sprigLen * (detail === 'hero' ? (isFir ? 0.20 : 0.19) : isFir ? 0.22 : 0.21);
          // Natural graceful spruce arch (~22°–32° below horizontal — gentle airy lower tiers, NO dark heavy clump!)
          const lowTierSoft = frac < 0.18 ? 0.68 : 1.0;
          const droopAmt = bLen * (isFir ? 0.28 + rng() * 0.12 : 0.34 + rng() * 0.14) * lowTierSoft;
          const archUpAmt = bLen * (isFir ? 0.14 : 0.11);

          const ca = Math.cos(az);
          const sa = Math.sin(az);
          const innerMid: [number, number, number] = [
            (innerCol[0] + outerCol[0]) * 0.46,
            (innerCol[1] + outerCol[1]) * 0.48,
            (innerCol[2] + outerCol[2]) * 0.44,
          ];

          // Frond 1: Main outward-arching feathery spruce needle spray
          const outerStartR = bLen * 0.26;
          addNeedleSprigCard(
            cx + ca * outerStartR,
            branchY + archUpAmt * 0.28,
            cz + sa * outerStartR,
            az,
            sprigLen * 1.04,
            sprigHalfW * 1.0,
            droopAmt * 1.04,
            archUpAmt * 0.28,
            (rng() - 0.5) * 0.42,
            swayBase * 1.02,
            phase,
            innerMid,
            outerCol,
            0.42 + frac * 0.14,
            0.74 + frac * 0.22
          );

          // Frond 2: Gently crossed side spray (~48° roll -> lush feathery volume from EVERY angle!)
          const isUpper = (b + t) % 2 === 0;
          const midStartR = bLen * 0.18;
          addNeedleSprigCard(
            cx + ca * midStartR,
            branchY + (isUpper ? 0.006 : -0.010),
            cz + sa * midStartR,
            az + (isUpper ? 0.34 : -0.36) + (rng() - 0.5) * 0.22,
            sprigLen * 0.94,
            sprigHalfW * 0.92,
            droopAmt * 0.96,
            isUpper ? archUpAmt * 0.46 : archUpAmt * 0.08,
            isUpper ? 0.84 + rng() * 0.22 : -0.84 - rng() * 0.22,
            swayBase * 0.88,
            phase + 1.25,
            innerCol,
            isUpper ? outerCol : [outerCol[0] * 0.80, outerCol[1] * 0.88, outerCol[2] * 0.78],
            isUpper ? 0.36 : -0.14,
            isUpper ? 0.42 + frac * 0.24 : 0.04
          );

          if (detail === 'hero' && frac < 0.84) {
            addNeedleSprigCard(
              cx + ca * (bLen * 0.22),
              branchY + 0.005,
              cz + sa * (bLen * 0.22),
              az + (b % 2 === 0 ? 0.28 : -0.30) + (rng() - 0.5) * 0.20,
              sprigLen * 0.86,
              sprigHalfW * 0.88,
              droopAmt * 0.88,
              archUpAmt * 0.24,
              (rng() - 0.5) * 0.52,
              swayBase * 0.80,
              phase + 2.1,
              innerCol,
              [outerCol[0] * 0.90, outerCol[1] * 0.98, outerCol[2] * 0.88],
              0.36,
              0.26
            );
          }
        }
      }

      // Slender Swiss Alps leader crown spire at apex
      for (let s = 0; s < 4; s++) {
        const az = (s / 4) * Math.PI * 2 + rng() * 0.25;
        const apexCol: [number, number, number] = [0.94, 1.06, 0.80];
        addNeedleSprigCard(
          crookX * 0.96,
          0.948,
          crookZ * 0.96,
          az,
          0.064,
          0.019,
          0.022,
          0.016,
          0.35,
          1.04,
          s * 1.5,
          [0.50, 0.68, 0.46],
          apexCol,
          0.55,
          0.82
        );
      }
    } else if (species === 'pine') {
      // Iconic Alpine Scots Pine (Pinus sylvestris):
      // Slender weathered cinnamon lower trunk + delicate, wispy, feathery upper needle-cloud tufts!
      const crookX = (rng() - 0.5) * 0.068;
      const crookZ = (rng() - 0.5) * 0.068;

      const clusterCount = detail === 'hero' ? 9 : 8;
      const clusters: Array<{ ox: number; oy: number; oz: number; rad: number; azBase: number }> = [];
      for (let k = 0; k < clusterCount; k++) {
        const frac = k / (clusterCount - 1);
        const oy = 0.46 + frac * 0.49 + (rng() - 0.5) * 0.040;
        const radFromTrunk = k === clusterCount - 1 ? 0.020 : 0.068 + (1 - frac) * 0.138 + rng() * 0.045;
        const az = k * 2.39996 + rng() * 0.50;
        const cx = crookX * oy * oy + Math.cos(az) * radFromTrunk;
        const cz = crookZ * oy * oy + Math.sin(az) * radFromTrunk;
        const tuftRad = (k === clusterCount - 1 ? 0.150 : 0.165 + (1 - Math.abs(frac - 0.38)) * 0.088) * (0.88 + rng() * 0.20);
        clusters.push({ ox: cx, oy, oz: cz, rad: tuftRad, azBase: az });
      }

      for (let ci = 0; ci < clusters.length; ci++) {
        const cl = clusters[ci];
        const upperCrown = cl.oy > 0.72;
        const coreCol: [number, number, number] = [0.44 + cl.oy * 0.16, 0.66 + cl.oy * 0.18, 0.36 + cl.oy * 0.12];
        const sunCol: [number, number, number] = [
          0.86 + cl.oy * 0.16 + (rng() - 0.5) * 0.08,
          1.02 + cl.oy * 0.14 + (rng() - 0.5) * 0.06,
          0.68 + cl.oy * 0.10,
        ];

        // 7 lush, airy feathery Scots-pine fascicle sprays per cluster (holds rich evergreen canopy cleanly at 60 FPS!)
        const sprays = detail === 'hero' ? 7 : 6;
        for (let b = 0; b < sprays; b++) {
          const az = cl.azBase + (b / sprays) * Math.PI * 2 + (rng() - 0.5) * 0.28;
          const bLen = cl.rad * (1.02 + rng() * 0.28);
          const bHalfW = bLen * 0.40; // Full feathery alpine pine needle tuft!

          addNeedleSprigCard(
            cl.ox,
            cl.oy + (b % 2 === 0 ? 0.012 : -0.014),
            cl.oz,
            az,
            bLen,
            bHalfW,
            b === 0 || b === 3 ? -0.014 : bLen * (0.18 + rng() * 0.14),
            b === 0 || b === 3 ? bLen * 0.24 : bLen * 0.08,
            b === 0 || b === 3 ? 0.74 + rng() * 0.20 : b % 2 === 0 ? 0.32 : -0.62,
            0.58 + cl.oy * 0.38,
            az * 2.0 + cl.oy * 5.0 + ci,
            coreCol,
            b === 0 || b === 3 ? sunCol : [sunCol[0] * 0.88, sunCol[1] * 0.95, sunCol[2] * 0.86],
            b === 0 || b === 3 ? 0.52 : -0.12,
            b === 0 && upperCrown ? 0.56 : 0.10
          );
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(swayArr, 2));
    geo.setAttribute('aSnowCatch', new THREE.Float32BufferAttribute(snowCatchArr, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds sculpted, thick, organic 3D Alpine Snow Pillow geometry resting ON TOP of upper conifer boughs!
   * Cool ice-blue undersides + plump domed crystalline snow cushions (replaces painted white blur on flat green cards!).
   * Note: In local tree space, Y is scaled by tree.height (~13.5m) while XZ is scaled by crownScale (~4.8m),
   * so pillow vertical height is calibrated in local Y (~0.022..0.030 => ~0.30..0.40m plush alpine snow!).
   */
  private buildConiferSnowPillowGeometry(species: LiveConiferSpecies, seed: number): THREE.BufferGeometry {
    const rng = createRng(seed + 5501);
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const swayArr: number[] = [];
    const snowTopArr: number[] = [];
    const indices: number[] = [];

    /**
     * Adds one plump, organically sculpted 3D domed snow pillow perched on a conifer bough shelf.
     * ~16 triangles per pillow, smooth rounded normals, crisp fluffy silhouette!
     */
    const addSnowPillow = (
      ox: number,
      oy: number,
      oz: number,
      azimuth: number,
      lenRad: number,
      widthRad: number,
      heightY: number,
      droopY: number,
      swayBase: number,
      phase: number
    ) => {
      const ca = Math.cos(azimuth);
      const sa = Math.sin(azimuth);
      const px = -sa;
      const pz = ca;

      const baseIdx = positions.length / 3;

      // 6 irregular outer skirt vertices resting on needle bough + 1 sculpted dome apex + 1 tucked ice-blue underside center
      const rimCount = 6;
      const rimCoords: Array<[number, number, number, number, number, number]> = [];
      for (let k = 0; k < rimCount; k++) {
        const ang = (k / rimCount) * Math.PI * 2;
        const uAlong = Math.cos(ang) * lenRad * (0.86 + rng() * 0.24);
        const vAcross = Math.sin(ang) * widthRad * (0.84 + rng() * 0.24);
        // Organic sag toward outer bough tip (+uAlong)
        const sag = (uAlong / Math.max(lenRad, 1e-4)) * -droopY + (rng() - 0.5) * heightY * 0.18;
        const wx = ox + ca * uAlong + px * vAcross;
        const wy = oy + sag + (Math.sin(ang) >= 0 ? 0.002 : -heightY * 0.16);
        const wz = oz + sa * uAlong + pz * vAcross;
        // Smooth outward-upward rim normal
        const nx = (ca * Math.cos(ang) * 0.45 + px * Math.sin(ang) * 0.55);
        const ny = 0.62;
        const nz = (sa * Math.cos(ang) * 0.45 + pz * Math.sin(ang) * 0.55);
        const nLen = Math.hypot(nx, ny, nz) || 1;
        // Inner side (uAlong < 0) sits slightly more shaded than outer sunlit crest
        const topVal = clamp(0.54 + (uAlong / Math.max(lenRad, 1e-4)) * 0.18, 0.25, 0.82);
        rimCoords.push([wx, wy, wz, nx / nLen, ny / nLen, nz / nLen]);
        positions.push(wx, wy, wz);
        normals.push(nx / nLen, ny / nLen, nz / nLen);
        uvs.push((Math.cos(ang) + 1) * 0.5, (Math.sin(ang) + 1) * 0.5);
        colors.push(topVal, topVal, topVal);
        swayArr.push(swayBase, phase);
        snowTopArr.push(topVal);
      }

      // Sculpted offset fluffy dome peak (shifted slightly outward along bough)
      const peakIdx = positions.length / 3;
      positions.push(ox + ca * lenRad * 0.14, oy + heightY, oz + sa * lenRad * 0.14);
      normals.push(ca * 0.16, 0.98, sa * 0.16);
      uvs.push(0.5, 0.5);
      colors.push(1.0, 1.0, 1.0);
      swayArr.push(swayBase * 1.04, phase);
      snowTopArr.push(1.0);

      // Tucked shaded underside vertex (casts cool glacial ice-blue underside silhouette!)
      const botIdx = positions.length / 3;
      positions.push(ox - ca * lenRad * 0.06, oy - heightY * 0.36, oz - sa * lenRad * 0.06);
      normals.push(-ca * 0.12, -0.96, -sa * 0.12);
      uvs.push(0.5, 0.5);
      colors.push(0.08, 0.08, 0.08);
      swayArr.push(swayBase * 0.94, phase);
      snowTopArr.push(0.06);

      for (let k = 0; k < rimCount; k++) {
        const kn = (k + 1) % rimCount;
        // Upper fluffy dome fan (front-facing upward)
        indices.push(baseIdx + k, peakIdx, baseIdx + kn);
        // Cool shaded ice-blue underside fan
        indices.push(baseIdx + k, baseIdx + kn, botIdx);
      }
    };

    if (species === 'pine') {
      // Sculpted Scots Pine upper branch snow cushions (light, patchy, clinging to top of upper pine tufts)
      for (let k = 0; k < 4; k++) {
        const frac = k / 3;
        const oy = 0.66 + frac * 0.30;
        const az = k * 2.39996 + rng() * 0.6;
        const rad = (0.12 + (1 - frac) * 0.18) * (0.85 + rng() * 0.25);
        addSnowPillow(
          Math.cos(az) * rad,
          oy,
          Math.sin(az) * rad,
          az,
          0.13 + rng() * 0.05,
          0.08 + rng() * 0.03,
          0.024 + rng() * 0.008,
          0.008,
          0.65 + frac * 0.30,
          az * 2.0 + k
        );
      }
    } else {
      // Spruce & Fir: Lush, thick, organic alpine snow pillows perched cleanly on upper-to-mid bough tiers!
      const isFir = species === 'fir';
      const maxCrownR = isFir ? 0.43 : 0.41;
      const tiers = isFir ? 5 : 6;
      const yStart = isFir ? 0.34 : 0.36;
      const yEnd = 0.935;

      for (let t = 0; t < tiers; t++) {
        const frac = t / (tiers - 1);
        const y = yStart + frac * (yEnd - yStart);
        const env = Math.pow(1.0 - frac * 0.90, 0.84);
        const whorlR = Math.max(0.065, maxCrownR * env * (0.88 + rng() * 0.22));
        const boughs = frac < 0.72 ? 5 : 4;
        const azOff = t * 2.39996 + rng() * 0.42;

        for (let b = 0; b < boughs; b++) {
          const az = azOff + (b / boughs) * Math.PI * 2 + (rng() - 0.5) * 0.24;
          const bLen = whorlR * (0.88 + rng() * 0.22);
          const rPos = bLen * 0.62;
          const px = Math.cos(az) * rPos;
          const pz = Math.sin(az) * rPos;
          // Plush thick snow cushion hugging upper surface of drooping alpine spruce bough!
          const pillowLen = Math.max(0.09, bLen * (0.62 + rng() * 0.20));
          const pillowW = pillowLen * (0.48 + rng() * 0.14);
          const pillowH = (0.022 + rng() * 0.010) * (1.0 - frac * 0.22);
          const droopY = 0.014 + (1.0 - frac) * 0.008;
          addSnowPillow(px, y + 0.012, pz, az, pillowLen, pillowW, pillowH, droopY, 0.24 + frac * 0.68, az * 1.8 + y * 4.5);
        }
      }

      // Plump snow cap crowning the alpine spire tip!
      addSnowPillow(0, 0.955, 0, 0.4, 0.072, 0.056, 0.026, 0.004, 0.98, 1.1);
      addSnowPillow(0, 0.965, 0, 2.5, 0.064, 0.052, 0.024, 0.004, 1.0, 3.2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(swayArr, 2));
    geo.setAttribute('aSnowTop', new THREE.Float32BufferAttribute(snowTopArr, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildSplinteredStumpGeometry(radius: number): { barkGeo: THREE.BufferGeometry; heartGeo: THREE.BufferGeometry } {
    const stumpH = 0.44;
    const sides = 9;
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const heartPositions: number[] = [];
    const heartNormals: number[] = [];
    const heartUvs: number[] = [];
    const heartColors: number[] = [];
    const heartIndices: number[] = [];

    for (let i = 0; i <= sides; i++) {
      const a = (i / sides) * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const rBase = radius * 1.35;
      const rTop = radius * 1.04;
      const shardH = stumpH + (i % 2 === 0 ? 0.13 : -0.04) * (0.6 + Math.sin(i * 2.7) * 0.4);

      positions.push(ca * rBase, 0, sa * rBase);
      positions.push(ca * rTop, shardH, sa * rTop);
      normals.push(ca, 0.1, sa, ca, 0.2, sa);
      uvs.push(i / sides, 0, i / sides, 0.3);
      colors.push(0.58, 0.64, 0.52, 0.86, 0.84, 0.80);

      if (i < sides) {
        const k = i * 2;
        indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);

        const aNext = ((i + 1) / sides) * Math.PI * 2;
        const shardHNext = stumpH + ((i + 1) % 2 === 0 ? 0.13 : -0.04) * (0.6 + Math.sin((i + 1) * 2.7) * 0.4);
        const idx = heartPositions.length / 3;
        heartPositions.push(0, stumpH * 0.85, 0);
        heartPositions.push(ca * rTop * 0.98, shardH, sa * rTop * 0.98);
        heartPositions.push(Math.cos(aNext) * rTop * 0.98, shardHNext, Math.sin(aNext) * rTop * 0.98);
        heartNormals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        heartUvs.push(0.5, 0.5, 0.5 + ca * 0.45, 0.5 + sa * 0.45, 0.5 + Math.cos(aNext) * 0.45, 0.5 + Math.sin(aNext) * 0.45);
        heartColors.push(1.02, 0.92, 0.80, 0.96, 0.88, 0.74, 0.92, 0.84, 0.70);
        heartIndices.push(idx, idx + 1, idx + 2);
      }
    }

    const barkGeo = new THREE.BufferGeometry();
    barkGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    barkGeo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    barkGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    barkGeo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    barkGeo.setIndex(indices);
    barkGeo.computeVertexNormals();

    const heartGeo = new THREE.BufferGeometry();
    heartGeo.setAttribute('position', new THREE.Float32BufferAttribute(heartPositions, 3));
    heartGeo.setAttribute('normal', new THREE.Float32BufferAttribute(heartNormals, 3));
    heartGeo.setAttribute('uv', new THREE.Float32BufferAttribute(heartUvs, 2));
    heartGeo.setAttribute('color', new THREE.Float32BufferAttribute(heartColors, 3));
    heartGeo.setIndex(heartIndices);
    heartGeo.computeVertexNormals();

    return { barkGeo, heartGeo };
  }

  /**
   * Builds compact, spatially partitioned (4 valley quadrants + distant rim) instanced scenic forest
   * with slender alpine crowns, 3D alpine snow pillows on snowline conifers, frustumCulled = true,
   * and dynamic 55m shadow casting!
   */
  private buildInstancedForest(scenicTrees: TreeInstance[]): void {
    const buckets = new Map<
      string,
      { species: TreeSpecies; castShadow: boolean; snowline: boolean; trees: TreeInstance[] }
    >();

    for (const t of scenicTrees) {
      const distFromValley = Math.hypot(t.x - 2, t.z + 4);
      const isOuterRim = distFromValley >= 98;
      const isSnowline = t.y >= 15.0 && t.species !== 'snag';
      let sector: string;
      let castShadow: boolean;
      let bucketSpecies: TreeSpecies = t.species;
      if (t.species === 'snag') {
        sector = 'SNAG';
        castShadow = false;
        bucketSpecies = 'snag';
      } else if (isSnowline) {
        // Consolidate snowline alpine spruces & firs into 2 crisp snowline batches (both with 3D fluffy snow pillows!)
        sector = t.x < -24 ? 'SNOWW' : 'SNOWN';
        castShadow = false;
        bucketSpecies = 'spruce';
      } else if (isOuterRim) {
        // Consolidate outer wilderness rim into 2 lean non-shadow-casting rim batches!
        sector = t.x < 2 ? 'WRIM' : 'ERIM';
        castShadow = false;
        bucketSpecies = t.x < 2 ? 'spruce' : 'pine';
      } else if (t.species === 'pine') {
        sector = t.z < -10 ? 'PN' : 'PS';
        castShadow = true;
        bucketSpecies = 'pine';
      } else if (t.x < 2) {
        // West valley: split only Spruce vs Fir so we never create tiny 1-2 tree buckets!
        sector = t.z < -10 ? 'WN' : 'WS';
        castShadow = true;
        bucketSpecies = t.species === 'fir' && t.z > -10 ? 'fir' : 'spruce';
      } else {
        // East valley: 1 compact spruce/fir batch
        sector = 'ES';
        castShadow = true;
        bucketSpecies = 'spruce';
      }
      const key = `${sector}_${bucketSpecies}`;
      let entry = buckets.get(key);
      if (!entry) {
        entry = { species: bucketSpecies, castShadow, snowline: isSnowline, trees: [] };
        buckets.set(key, entry);
      }
      entry.trees.push(t);
    }

    const dummy = this._dummy;
    // Share ONE trunk+limb geometry & ONE scenic canopy geometry per species (cuts geometry memory & build time by 3x!)
    const sharedTrunkGeos = new Map<TreeSpecies, THREE.BufferGeometry>();
    const sharedCanopyGeos = new Map<LiveConiferSpecies, THREE.BufferGeometry>();
    const sharedSnowPillowGeos = new Map<LiveConiferSpecies, THREE.BufferGeometry>();

    const getSharedTrunkGeo = (species: TreeSpecies): THREE.BufferGeometry => {
      let g = sharedTrunkGeos.get(species);
      if (!g) {
        const seed = hashStr(`shared_trunk_${species}`) + 4041;
        const trunkBase = this.buildTrunkGeometry(species, seed, 'scenic');
        const branchBase = this.buildStructuralBranchesGeometry(species, seed);
        g = this.mergeGeometries([trunkBase, branchBase]);
        trunkBase.dispose();
        branchBase.dispose();
        ensureUv1(g);
        sharedTrunkGeos.set(species, g);
      }
      return g;
    };

    const getSharedCanopyGeo = (species: LiveConiferSpecies): THREE.BufferGeometry => {
      let g = sharedCanopyGeos.get(species);
      if (!g) {
        const seed = hashStr(`shared_canopy_${species}`) + 4118;
        g = this.buildCanopyGeometry(species, seed, 'scenic')!;
        sharedCanopyGeos.set(species, g);
      }
      return g;
    };

    const getSharedSnowGeo = (species: LiveConiferSpecies): THREE.BufferGeometry => {
      let g = sharedSnowPillowGeos.get(species);
      if (!g) {
        const seed = hashStr(`shared_snow_${species}`) + 4354;
        g = this.buildConiferSnowPillowGeometry(species, seed);
        sharedSnowPillowGeos.set(species, g);
      }
      return g;
    };

    for (const [key, entry] of buckets.entries()) {
      const groupTrees = entry.trees;
      if (groupTrees.length === 0) continue;
      const species = entry.species;

      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const t of groupTrees) {
        if (t.x < minX) minX = t.x;
        if (t.x > maxX) maxX = t.x;
        if (t.z < minZ) minZ = t.z;
        if (t.z > maxZ) maxZ = t.z;
      }
      const centerX = (minX + maxX) * 0.5;
      const centerZ = (minZ + maxZ) * 0.5;
      const boundRadius = Math.hypot(maxX - minX, maxZ - minZ) * 0.5;

      const trunkGeo = getSharedTrunkGeo(species);
      const trunkMat =
        species === 'snag'
          ? this.snagMaterial!
          : species === 'pine'
          ? this.trunkMaterials.get('pine')!
          : this.trunkMaterials.get('living')!;

      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, groupTrees.length);
      trunkMesh.castShadow = entry.castShadow;
      trunkMesh.receiveShadow = true;
      trunkMesh.frustumCulled = true;

      let foliageMesh: THREE.InstancedMesh | null = null;
      let snowPillowMesh: THREE.InstancedMesh | null = null;
      if (species !== 'snag') {
        const liveSpecies = species as LiveConiferSpecies;
        const canopyGeo = getSharedCanopyGeo(liveSpecies);
        const canopyMat = this.scenicFoliageMaterials.get(liveSpecies)!;
        foliageMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, groupTrees.length);
        foliageMesh.castShadow = entry.castShadow;
        foliageMesh.receiveShadow = true;
        foliageMesh.customDepthMaterial = this.scenicDepthMaterials.get(liveSpecies);
        foliageMesh.frustumCulled = true;

        if (entry.snowline) {
          const snowGeo = getSharedSnowGeo(liveSpecies);
          const snowMat = this.snowPillowMaterials.get(liveSpecies)!;
          snowPillowMesh = new THREE.InstancedMesh(snowGeo, snowMat, groupTrees.length);
          snowPillowMesh.castShadow = false;
          snowPillowMesh.receiveShadow = true;
          snowPillowMesh.frustumCulled = true;
        }
      }

      const matrices: THREE.Matrix4[] = [];
      const canopyMatrices: (THREE.Matrix4 | null)[] = [];
      const snowPillowTreeIds: string[] = [];
      const snowPillowMatrices: THREE.Matrix4[] = [];
      const treeIds: string[] = [];

      for (let i = 0; i < groupTrees.length; i++) {
        const t = groupTrees[i];
        dummy.position.set(t.x, t.y, t.z);
        dummy.rotation.set(0, t.rotationY, 0);
        dummy.scale.set(t.radius, t.height, t.radius);
        dummy.updateMatrix();
        const trunkMat4 = dummy.matrix.clone();
        matrices.push(trunkMat4);
        treeIds.push(t.id);
        trunkMesh.setMatrixAt(i, trunkMat4);

        if (foliageMesh) {
          // SLENDER Swiss Alps conifer proportions (0.34..0.44 * tree.height — KILLED 12m banana-leaf crowns!)
          const crownScale = this.computeCrownScale(t);
          dummy.position.set(t.x, t.y, t.z);
          dummy.rotation.set(0, t.rotationY, 0);
          dummy.scale.set(crownScale, t.height, crownScale);
          dummy.updateMatrix();
          const canMat4 = dummy.matrix.clone();
          canopyMatrices.push(canMat4);
          foliageMesh.setMatrixAt(i, canMat4);

          if (snowPillowMesh) {
            snowPillowMesh.setMatrixAt(i, canMat4);
            snowPillowTreeIds.push(t.id);
            snowPillowMatrices.push(canMat4);
          }
        } else {
          canopyMatrices.push(null);
        }
      }

      trunkMesh.count = groupTrees.length;
      trunkMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.computeBoundingSphere();
      if (foliageMesh) {
        foliageMesh.count = groupTrees.length;
        foliageMesh.instanceMatrix.needsUpdate = true;
        foliageMesh.computeBoundingSphere();
      }
      if (snowPillowMesh) {
        snowPillowMesh.count = groupTrees.length;
        snowPillowMesh.instanceMatrix.needsUpdate = true;
        snowPillowMesh.computeBoundingSphere();
      }

      this.group.add(trunkMesh);
      if (foliageMesh) this.group.add(foliageMesh);
      if (snowPillowMesh) this.group.add(snowPillowMesh);

      this.scenicBatches.push({
        species,
        sectorKey: key,
        trunkMesh,
        foliageMesh,
        snowPillowMesh,
        snowPillowTreeIds,
        snowPillowMatrices,
        treeIds,
        matrices,
        canopyMatrices,
        canCastShadow: entry.castShadow,
        isSnowline: entry.snowline,
        centerX,
        centerZ,
        boundRadius,
      });
    }
  }

  /**
   * Builds shared-material instanced hero conifer pools with a single `aShudder` InstancedBufferAttribute
   * per species, strict `im.count = usedSlots`, and ZERO wasted zero-scaled triangles!
   */
  private buildInstancedHeroForest(heroTrees: TreeInstance[]): void {
    const { barkGeo, heartGeo } = this.buildSplinteredStumpGeometry(0.28);
    const stumpMerged = this.mergeGeometries([barkGeo, heartGeo]);
    barkGeo.dispose();
    heartGeo.dispose();
    ensureUv1(stumpMerged);

    this.heroStumpMesh = new THREE.InstancedMesh(stumpMerged, this.heroStumpMaterial!, this.heroStumpCapacity);
    this.heroStumpMesh.castShadow = false;
    this.heroStumpMesh.receiveShadow = true;
    this.heroStumpMesh.frustumCulled = false;
    this.heroStumpMesh.count = 0; // ZERO wasted triangles until a tree is actually chopped!
    this.heroStumpMesh.visible = false;
    this.heroStumpMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.heroStumpMesh);

    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.sharedContactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.64,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.ownedMaterials.push(shadowMat);
    this.heroShadowDiscMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, this.heroShadowCapacity);
    this.heroShadowDiscMesh.castShadow = false;
    this.heroShadowDiscMesh.receiveShadow = false;
    this.heroShadowDiscMesh.frustumCulled = false;
    this.heroShadowDiscMesh.count = 0;
    this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.heroShadowDiscMesh);

    const bySpecies: Record<LiveConiferSpecies, TreeInstance[]> = { spruce: [], pine: [], fir: [] };
    for (const t of heroTrees) {
      if (t.species === 'spruce' || t.species === 'pine' || t.species === 'fir') {
        bySpecies[t.species].push(t);
      }
    }

    const dummy = this._dummy;
    const shadowDummy = this._shadowDummy;

    const speciesList: LiveConiferSpecies[] = ['spruce', 'pine', 'fir'];
    for (let si = 0; si < speciesList.length; si++) {
      const species = speciesList[si];
      const list = bySpecies[species];
      if (list.length === 0) continue;

      const capacity = list.length + 4;
      const seed = 8123 + si * 997 + hashStr(species);

      const trunkBase = this.buildTrunkGeometry(species, seed, 'hero');
      const branchBase = this.buildStructuralBranchesGeometry(species, seed + 500);
      const trunkGeo = this.mergeGeometries([trunkBase, branchBase]);
      trunkBase.dispose();
      branchBase.dispose();
      ensureUv1(trunkGeo);

      const canopyGeo = this.buildCanopyGeometry(species, seed + 77, 'hero')!;
      const aShudderArr = new Float32Array(capacity);
      const aShudderAttr = new THREE.InstancedBufferAttribute(aShudderArr, 1);
      aShudderAttr.setUsage(THREE.DynamicDrawUsage);
      canopyGeo.setAttribute('aShudder', aShudderAttr);

      const trunkMat = species === 'pine' ? this.trunkMaterials.get('pine')! : this.trunkMaterials.get('living')!;
      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, capacity);
      trunkMesh.castShadow = true;
      trunkMesh.receiveShadow = true;
      trunkMesh.frustumCulled = true;

      const foliageMesh = new THREE.InstancedMesh(canopyGeo, this.heroFoliageMaterials.get(species)!, capacity);
      foliageMesh.castShadow = true;
      foliageMesh.receiveShadow = true;
      foliageMesh.customDepthMaterial = this.heroDepthMaterials.get(species);
      foliageMesh.frustumCulled = true;

      const batch: HeroSpeciesBatch = {
        species,
        trunkMesh,
        foliageMesh,
        aShudderAttr,
        capacity,
        usedSlots: 0,
        slotToTreeId: new Array(capacity).fill(null),
        treeIdToSlot: new Map<string, number>(),
        standingTrunkMatrices: new Array(capacity).fill(null),
        standingCanopyMatrices: new Array(capacity).fill(null),
      };

      for (const tree of list) {
        this.registerHeroTreeInBatch(batch, tree, dummy, shadowDummy);
      }

      // CRITICAL PERFORMANCE FIX: exact instance count = usedSlots (ZERO degenerate unused slots!)
      trunkMesh.count = batch.usedSlots;
      foliageMesh.count = batch.usedSlots;
      trunkMesh.instanceMatrix.needsUpdate = true;
      foliageMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.computeBoundingSphere();
      foliageMesh.computeBoundingSphere();

      this.group.add(trunkMesh, foliageMesh);
      this.heroBatches.set(species, batch);
    }

    if (this.heroShadowDiscMesh) {
      this.heroShadowDiscMesh.count = Math.min(this.heroShadowUsed, this.heroShadowCapacity);
      this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private registerHeroTreeInBatch(
    batch: HeroSpeciesBatch,
    tree: TreeInstance,
    dummy: THREE.Object3D,
    shadowDummy: THREE.Object3D,
    isDynamicPromotion = false
  ): HeroTreeState {
    const slot = batch.usedSlots++;
    batch.slotToTreeId[slot] = tree.id;
    batch.treeIdToSlot.set(tree.id, slot);

    const baseTrunkScale = new THREE.Vector3(tree.radius, tree.height, tree.radius);
    // SLENDER authentic Swiss Alps conifer crown proportion (0.34..0.44 * height)!
    const crownScale = this.computeCrownScale(tree);
    const baseCanopyScale = new THREE.Vector3(crownScale, tree.height, crownScale);

    dummy.position.set(tree.x, tree.y, tree.z);
    dummy.rotation.set(0, tree.rotationY, 0);
    dummy.scale.copy(baseTrunkScale);
    dummy.updateMatrix();
    const trunkM = dummy.matrix.clone();
    batch.standingTrunkMatrices[slot] = trunkM;
    batch.trunkMesh.setMatrixAt(slot, trunkM);

    dummy.scale.copy(baseCanopyScale);
    dummy.updateMatrix();
    const canopyM = dummy.matrix.clone();
    batch.standingCanopyMatrices[slot] = canopyM;
    batch.foliageMesh.setMatrixAt(slot, canopyM);

    const stumpSlot = this.heroStumpUsed < this.heroStumpCapacity ? this.heroStumpUsed++ : -1;
    const shadowSlot = this.heroShadowUsed < this.heroShadowCapacity ? this.heroShadowUsed++ : -1;
    const shadowScale = Math.max(1.9, tree.radius * 7.4);
    if (this.heroShadowDiscMesh && shadowSlot >= 0) {
      shadowDummy.position.set(tree.x, tree.y + 0.06, tree.z);
      shadowDummy.rotation.set(0, 0, 0);
      shadowDummy.scale.set(shadowScale, 1, shadowScale);
      shadowDummy.updateMatrix();
      this.heroShadowDiscMesh.setMatrixAt(shadowSlot, shadowDummy.matrix);
    }

    const state: HeroTreeState = {
      id: tree.id,
      instance: tree,
      species: batch.species,
      slot,
      stumpSlot,
      shadowSlot,
      shudderTimer: 0,
      shudderDirX: 1,
      shudderDirZ: 0,
      lastHealthSeen: tree.health,
      baseY: tree.y,
      slopeLift: 0,
      fallYaw: tree.rotationY,
      baseTrunkScale,
      baseCanopyScale,
      shadowScale,
      isDynamicPromotion,
    };
    this.heroTreeStates.set(tree.id, state);
    return state;
  }

  /**
   * Subtle GPU drifting alpine snowflake flurries around Frostspire Summit (y > 21m, 1 Draw Call).
   */
  private buildSummitSnowflakes(): void {
    const count = 360;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    const rng = createRng(770419);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rng() - 0.5) * 26;
      positions[i * 3 + 1] = (rng() - 0.5) * 12;
      positions[i * 3 + 2] = (rng() - 0.5) * 26;
      seeds[i] = rng();
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e6);

    this.summitSnowMat = createAlpineSnowflakeMaterial(this.uniforms);
    this.ownedMaterials.push(this.summitSnowMat);

    this.summitSnowPoints = new THREE.Points(geo, this.summitSnowMat);
    this.summitSnowPoints.name = 'FrostspireSnowflakes';
    this.summitSnowPoints.frustumCulled = false;
    this.summitSnowPoints.castShadow = false;
    this.summitSnowPoints.visible = false;
    this.group.add(this.summitSnowPoints);
  }

  private mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
    let totalVerts = 0;
    let totalIdx = 0;
    for (const g of geos) {
      totalVerts += g.attributes.position.count;
      totalIdx += g.index ? g.index.count : g.attributes.position.count;
    }
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    const uv = new Float32Array(totalVerts * 2);
    const uv1 = new Float32Array(totalVerts * 2);
    const col = new Float32Array(totalVerts * 3);
    const idx = new Uint32Array(totalIdx);

    let vOff = 0;
    let iOff = 0;
    for (const g of geos) {
      const p = g.attributes.position;
      const n = g.attributes.normal;
      const u = g.attributes.uv;
      const u1 = g.attributes.uv1;
      const c = g.attributes.color;
      const count = p.count;
      pos.set(p.array as Float32Array, vOff * 3);
      if (n) norm.set(n.array as Float32Array, vOff * 3);
      if (u) uv.set(u.array as Float32Array, vOff * 2);
      if (u1) uv1.set(u1.array as Float32Array, vOff * 2);
      else if (u) uv1.set(u.array as Float32Array, vOff * 2);
      if (c) col.set(c.array as Float32Array, vOff * 3);
      else col.fill(1, vOff * 3, (vOff + count) * 3);

      if (g.index) {
        for (let k = 0; k < g.index.count; k++) {
          idx[iOff + k] = g.index.array[k] + vOff;
        }
        iOff += g.index.count;
      }
      vOff += count;
    }

    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    out.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  }

  /**
   * Handles axe hit on a tree.
   * ZERO GC: reuses pre-allocated scratch objects!
   */
  public chopTree(id: string, hitDirX: number, hitDirZ: number): { felled: boolean; fallPos?: Vec3 } {
    const tree = this.trees.find((t) => t.id === id);
    if (!tree || tree.state !== 'standing') {
      return { felled: false };
    }

    const len = Math.hypot(hitDirX, hitDirZ);
    const dirX = len > 1e-4 ? hitDirX / len : 1;
    const dirZ = len > 1e-4 ? hitDirZ / len : 0;

    let visual = this.heroTreeStates.get(id);

    if (!visual) {
      tree.health = Math.max(0, tree.health - 1);
      if (tree.species !== 'snag') {
        const heroSpecies: LiveConiferSpecies = tree.species;
        const batch = this.heroBatches.get(heroSpecies);
        if (batch && batch.usedSlots < batch.capacity) {
          tree.isChoppable = true;
          visual = this.registerHeroTreeInBatch(batch, tree, this._dummy, this._shadowDummy, true);
          batch.trunkMesh.count = batch.usedSlots;
          batch.foliageMesh.count = batch.usedSlots;
          batch.trunkMesh.instanceMatrix.needsUpdate = true;
          batch.foliageMesh.instanceMatrix.needsUpdate = true;
          batch.trunkMesh.computeBoundingSphere();
          batch.foliageMesh.computeBoundingSphere();
          if (this.heroShadowDiscMesh) {
            this.heroShadowDiscMesh.count = Math.min(this.heroShadowUsed, this.heroShadowCapacity);
            this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
          }
        }
      }
      this.hideInstancedTreeById(id);
    } else {
      if (tree.health >= visual.lastHealthSeen) {
        tree.health = Math.max(0, tree.health - 1);
      }
      visual.lastHealthSeen = tree.health;
      visual.shudderTimer = 0.55;
      visual.shudderDirX = dirX;
      visual.shudderDirZ = dirZ;
    }

    if (tree.health > 0) {
      return { felled: false };
    }

    // Begin felling!
    tree.state = 'falling';
    tree.fallProgress = 0;
    tree.fallDirX = dirX;
    tree.fallDirZ = dirZ;

    const fallDist = tree.height * 0.48;
    let fx = tree.x + dirX * fallDist;
    let fz = tree.z + dirZ * fallDist;
    if (this.terrain && !this.terrain.isInsideBounds(fx, fz)) {
      fx = tree.x + dirX * (fallDist * 0.45);
      fz = tree.z + dirZ * (fallDist * 0.45);
    }
    const fy = this.terrain ? this.terrain.getHeight(fx, fz) : tree.y;

    if (visual) {
      visual.fallYaw = Math.atan2(dirX, dirZ);

      // Reveal splintered stump at base
      if (this.heroStumpMesh && visual.stumpSlot >= 0 && visual.stumpSlot < this.heroStumpCapacity) {
        const stumpDummy = this._dummy;
        stumpDummy.position.set(tree.x, tree.y, tree.z);
        stumpDummy.rotation.set(0, tree.rotationY, 0);
        stumpDummy.scale.setScalar(Math.max(0.75, tree.scale));
        stumpDummy.updateMatrix();
        this.heroStumpMesh.setMatrixAt(visual.stumpSlot, stumpDummy.matrix);
        this.heroStumpMesh.count = Math.min(this.heroStumpUsed, this.heroStumpCapacity);
        this.heroStumpMesh.visible = true;
        this.heroStumpMesh.instanceMatrix.needsUpdate = true;
      }
      if (this.heroShadowDiscMesh && visual.shadowSlot >= 0 && visual.shadowSlot < this.heroShadowCapacity) {
        this.heroShadowDiscMesh.setMatrixAt(visual.shadowSlot, ZERO_MATRIX);
        this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
      }

      const aheadX = tree.x + dirX * Math.min(3.5, tree.height * 0.32);
      const aheadZ = tree.z + dirZ * Math.min(3.5, tree.height * 0.32);
      const aheadY = this.terrain ? this.terrain.getHeight(aheadX, aheadZ) : tree.y;
      visual.slopeLift = Math.max(0, aheadY - tree.y);
    }

    return {
      felled: true,
      fallPos: { x: fx, y: fy, z: fz },
    };
  }

  private hideInstancedTreeById(id: string): void {
    for (let b = 0; b < this.scenicBatches.length; b++) {
      const batch = this.scenicBatches[b];
      const idx = batch.treeIds.indexOf(id);
      if (idx !== -1) {
        batch.trunkMesh.setMatrixAt(idx, ZERO_MATRIX);
        batch.trunkMesh.instanceMatrix.needsUpdate = true;
        if (batch.foliageMesh) {
          batch.foliageMesh.setMatrixAt(idx, ZERO_MATRIX);
          batch.foliageMesh.instanceMatrix.needsUpdate = true;
        }
        if (batch.snowPillowMesh) {
          const sIdx = batch.snowPillowTreeIds.indexOf(id);
          if (sIdx !== -1) {
            batch.snowPillowMesh.setMatrixAt(sIdx, ZERO_MATRIX);
            batch.snowPillowMesh.instanceMatrix.needsUpdate = true;
          }
        }
      }
    }
  }

  private resolvePlayerPosition(explicit?: Vec3): THREE.Vector3 | null {
    if (explicit) {
      this.uniforms.uPlayerPos.value.set(explicit.x, explicit.y, explicit.z);
      return this.uniforms.uPlayerPos.value;
    }
    if (!this.cachedCamera && this.group.parent) {
      for (const child of this.group.parent.children) {
        if (child instanceof THREE.PerspectiveCamera) {
          this.cachedCamera = child;
          break;
        }
      }
    }
    if (this.cachedCamera) {
      this.cachedCamera.getWorldPosition(this.uniforms.uPlayerPos.value);
      return this.uniforms.uPlayerPos.value;
    }
    return this.uniforms.uPlayerPos.value;
  }

  /**
   * Tight distance-gated daylight shadow casting for hero conifers (<=45m), core scenic conifers (<=34m),
   * and near stumps/dead_logs/rock_moss boulders — grounded shadows across meadow while preserving 60 FPS!
   * Zero GC!
   */
  private updateShadowDistanceCulling(pPos: THREE.Vector3, allowDaylight: boolean): void {
    const dx = pPos.x - this._lastShadowCullX;
    const dy = pPos.y - this._lastShadowCullY;
    const dz = pPos.z - this._lastShadowCullZ;
    const moved = dx * dx + dy * dy + dz * dz >= 9.0; // Re-evaluate every ~3m of movement!
    if (!moved && allowDaylight === this._lastDaylightShadowState) return;
    this._lastShadowCullX = pPos.x;
    this._lastShadowCullY = pPos.y;
    this._lastShadowCullZ = pPos.z;
    this._lastDaylightShadowState = allowDaylight;

    const maxScenicShadowDist = 34.0;
    for (let i = 0; i < this.scenicBatches.length; i++) {
      const b = this.scenicBatches[i];
      const dist = Math.hypot(pPos.x - b.centerX, pPos.z - b.centerZ);
      const allow =
        allowDaylight &&
        b.canCastShadow &&
        pPos.y <= 23.0 &&
        dist <= maxScenicShadowDist + Math.min(b.boundRadius, 14.0);
      b.trunkMesh.castShadow = allow;
      if (b.foliageMesh) b.foliageMesh.castShadow = allow;
    }

    // Hero conifers (spruce/fir/pine within 45m of player) cast crisp grounded shadows during daylight!
    const heroShadowAllow = allowDaylight && pPos.y <= 23.5;
    for (const batch of this.heroBatches.values()) {
      batch.trunkMesh.castShadow = heroShadowAllow;
      batch.foliageMesh.castShadow = heroShadowAllow;
    }

    // Near stumps, fallen dead_logs, and meadow/shore rock_moss boulders cast grounded shadows within ~40m!
    const propShadowAllow = allowDaylight && pPos.y <= 24.5;
    for (let i = 0; i < this.heritageShadowCasters.length; i++) {
      this.heritageShadowCasters[i].castShadow = propShadowAllow;
    }
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState, playerPos?: Vec3): void {
    const atmoExt = atmo as AtmosphereState & { ambientTempC?: number };
    const ambientTempC = typeof atmoExt.ambientTempC === 'number' ? atmoExt.ambientTempC : 10.0;
    const isWetRain = atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.25;

    // Smooth physical night factor — NEVER spikes to 1.0 during rainy summer dusk (04_campfire_rain_dusk.jpg)!
    const nightFactor = atmo.isNight
      ? 1.0
      : isWetRain
      ? Math.min(0.30, Math.max(0, (0.05 - atmo.sunElevation) * 3.0))
      : atmo.sunElevation < 0.14
      ? Math.max(0, Math.min(1, 1.0 - Math.max(0, atmo.sunElevation) / 0.14))
      : 0.0;

    // Strict high-alpine snowline climate gating (y > 16.5m ONLY — NEVER winter frost on 6°C summer rain trees!)
    const trueSnowLineY = 17.5;
    const warmSummerRain = isWetRain && ambientTempC > 3.5;
    const canFrost =
      atmo.weather === 'snow'
        ? 1.0
        : ambientTempC < 2.0
        ? 0.85
        : warmSummerRain
        ? 0.0
        : 0.45;

    this.uniforms.uTime.value = elapsed;
    this.uniforms.uWindSpeed.value = atmo.windSpeed;
    this.uniforms.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
    this.uniforms.uSunDir.value
      .set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z)
      .normalize();
    this.uniforms.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    this.uniforms.uSunIntensity.value = atmo.sunIntensity;
    this.uniforms.uWetness.value = atmo.wetness;
    this.uniforms.uRainIntensity.value = atmo.rainIntensity;
    this.uniforms.uAmbientTempC.value = ambientTempC;
    this.uniforms.uSnowLineY.value = trueSnowLineY;
    this.uniforms.uCanFrost.value = canFrost;
    this.uniforms.uSnowAmount.value =
      atmo.weather === 'snow' ? 0.88 : ambientTempC < 1.8 ? 0.72 : warmSummerRain ? 0.15 : 0.45;
    this.uniforms.uNightFactor.value = nightFactor;

    // Strictly gate 3D snow pillows to true high alpine snowline (y >= 16.8m) — NEVER in warm summer rain!
    for (let i = 0; i < this.scenicBatches.length; i++) {
      const b = this.scenicBatches[i];
      if (b.snowPillowMesh) {
        b.snowPillowMesh.visible = b.isSnowline && !warmSummerRain;
      }
    }

    const pPos = this.resolvePlayerPosition(playerPos);
    const allowDaylightShadow = !atmo.isNight && atmo.sunElevation > 0.08;
    if (pPos) {
      if (this.summitSnowPoints) {
        this.summitSnowPoints.visible = pPos.y > this.uniforms.uSnowLineY.value - 1.8;
      }
      this.updateShadowDistanceCulling(pPos, allowDaylightShadow);
    } else {
      this.updateShadowDistanceCulling(this.uniforms.uPlayerPos.value, allowDaylightShadow);
    }

    // Update hero choppable trees (ZERO per-frame GC: reuses pre-allocated scratch objects!)
    const dummy = this._dummy;
    const shudderDirtyBatches = this._shudderDirtyBatches;
    const matrixDirtyBatches = this._matrixDirtyBatches;
    shudderDirtyBatches.clear();
    matrixDirtyBatches.clear();

    for (const visual of this.heroTreeStates.values()) {
      const tree = visual.instance;
      const batch = this.heroBatches.get(visual.species);
      if (!batch) continue;

      if (tree.state === 'standing' && tree.health < visual.lastHealthSeen) {
        visual.lastHealthSeen = tree.health;
        visual.shudderTimer = 0.55;
      }

      if (visual.shudderTimer > 0) {
        visual.shudderTimer = Math.max(0, visual.shudderTimer - dt * 1.85);
        const val = visual.shudderTimer * visual.shudderTimer;
        batch.aShudderAttr.setX(visual.slot, val);
        shudderDirtyBatches.add(batch);
      } else if (batch.aShudderAttr.getX(visual.slot) !== 0) {
        batch.aShudderAttr.setX(visual.slot, 0);
        shudderDirtyBatches.add(batch);
      }

      if (tree.state === 'falling') {
        tree.fallProgress = Math.min(1, tree.fallProgress + dt / 2.6);
        const t = tree.fallProgress;

        let angle: number;
        let lateralSway = 0;
        if (t < 0.16) {
          const p = t / 0.16;
          angle = p * p * 0.13 + Math.sin(p * Math.PI * 3) * 0.015 * (1 - p);
        } else if (t < 0.92) {
          const p = (t - 0.16) / 0.76;
          angle = 0.13 + Math.pow(p, 2.15) * 1.38;
          lateralSway = Math.sin(p * Math.PI) * 0.045;
        } else {
          const p = (t - 0.92) / 0.08;
          const bounce = Math.sin(p * Math.PI) * (1 - p) * 0.065;
          angle = 1.51 + Math.sin(p * Math.PI * 0.5) * 0.05 - bounce;
        }

        tree.fallAngle = angle;
        const liftY = visual.slopeLift > 0.01 ? Math.sin(angle) * visual.slopeLift * 0.45 : 0;

        dummy.position.set(tree.x, visual.baseY, tree.z);
        dummy.rotation.set(0, visual.fallYaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();

        this._liftMat.makeTranslation(0, liftY, 0);
        this._rotMat.makeRotationX(angle);
        this._swayMat.makeRotationZ(lateralSway);
        this._fallTransform.copy(dummy.matrix).multiply(this._liftMat).multiply(this._rotMat).multiply(this._swayMat);

        this._scaleMat.makeScale(
          visual.baseTrunkScale.x,
          visual.baseTrunkScale.y,
          visual.baseTrunkScale.z
        );
        this._fallTransform.multiply(this._scaleMat);
        batch.trunkMesh.setMatrixAt(visual.slot, this._fallTransform);

        this._scaleMat.makeScale(
          visual.baseCanopyScale.x,
          visual.baseCanopyScale.y,
          visual.baseCanopyScale.z
        );
        this._fallTransform.multiply(this._scaleMat);
        batch.foliageMesh.setMatrixAt(visual.slot, this._fallTransform);
        matrixDirtyBatches.add(batch);

        if (t >= 1.0) {
          tree.state = 'felled';
          tree.fallProgress = 1.0;
          tree.fallAngle = 1.56;
          batch.aShudderAttr.setX(visual.slot, 0);
          shudderDirtyBatches.add(batch);
        }
      }
    }

    for (const b of shudderDirtyBatches) b.aShudderAttr.needsUpdate = true;
    for (const b of matrixDirtyBatches) {
      b.trunkMesh.instanceMatrix.needsUpdate = true;
      b.foliageMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public reset(): void {
    for (let i = 0; i < this.trees.length; i++) {
      const snap = this.initialTreeSnapshots[i];
      if (snap) {
        this.trees[i] = { ...snap };
      } else {
        this.trees[i].health = this.trees[i].maxHealth;
        this.trees[i].state = 'standing';
        this.trees[i].fallProgress = 0;
        this.trees[i].fallAngle = 0;
      }
    }

    for (const batch of this.scenicBatches) {
      for (let i = 0; i < batch.matrices.length; i++) {
        batch.trunkMesh.setMatrixAt(i, batch.matrices[i]);
        if (batch.foliageMesh && batch.canopyMatrices[i]) {
          batch.foliageMesh.setMatrixAt(i, batch.canopyMatrices[i]!);
        }
        if (batch.snowPillowMesh && batch.snowPillowMatrices[i]) {
          batch.snowPillowMesh.setMatrixAt(i, batch.snowPillowMatrices[i]);
        }
      }
      batch.trunkMesh.instanceMatrix.needsUpdate = true;
      if (batch.foliageMesh) batch.foliageMesh.instanceMatrix.needsUpdate = true;
      if (batch.snowPillowMesh) batch.snowPillowMesh.instanceMatrix.needsUpdate = true;
    }

    const restoredHeroBatches = this._shudderDirtyBatches;
    restoredHeroBatches.clear();
    const shadowDummy = this._shadowDummy;
    const toDeleteDynamic: string[] = [];

    for (const visual of this.heroTreeStates.values()) {
      const batch = this.heroBatches.get(visual.species);
      if (visual.isDynamicPromotion) {
        if (batch) {
          batch.trunkMesh.setMatrixAt(visual.slot, ZERO_MATRIX);
          batch.foliageMesh.setMatrixAt(visual.slot, ZERO_MATRIX);
          batch.aShudderAttr.setX(visual.slot, 0);
          restoredHeroBatches.add(batch);
        }
        if (this.heroStumpMesh && visual.stumpSlot >= 0 && visual.stumpSlot < this.heroStumpCapacity) {
          this.heroStumpMesh.setMatrixAt(visual.stumpSlot, ZERO_MATRIX);
        }
        if (this.heroShadowDiscMesh && visual.shadowSlot >= 0 && visual.shadowSlot < this.heroShadowCapacity) {
          this.heroShadowDiscMesh.setMatrixAt(visual.shadowSlot, ZERO_MATRIX);
        }
        const snap = this.initialTreeSnapshots.find((s) => s.id === visual.id);
        if (snap) Object.assign(visual.instance, snap);
        toDeleteDynamic.push(visual.id);
        continue;
      }

      const snap = this.initialTreeSnapshots.find((s) => s.id === visual.id);
      if (snap) {
        Object.assign(visual.instance, snap);
      } else {
        visual.instance.health = visual.instance.maxHealth;
        visual.instance.state = 'standing';
        visual.instance.fallProgress = 0;
        visual.instance.fallAngle = 0;
      }
      visual.lastHealthSeen = visual.instance.health;
      visual.shudderTimer = 0;

      if (batch) {
        const slot = visual.slot;
        const standT = batch.standingTrunkMatrices[slot];
        const standC = batch.standingCanopyMatrices[slot];
        if (standT) batch.trunkMesh.setMatrixAt(slot, standT);
        if (standC) batch.foliageMesh.setMatrixAt(slot, standC);
        batch.aShudderAttr.setX(slot, 0);
        restoredHeroBatches.add(batch);
      }

      if (this.heroStumpMesh && visual.stumpSlot >= 0 && visual.stumpSlot < this.heroStumpCapacity) {
        this.heroStumpMesh.setMatrixAt(visual.stumpSlot, ZERO_MATRIX);
      }
      if (this.heroShadowDiscMesh && visual.shadowSlot >= 0 && visual.shadowSlot < this.heroShadowCapacity) {
        shadowDummy.position.set(visual.instance.x, visual.baseY + 0.06, visual.instance.z);
        shadowDummy.scale.set(visual.shadowScale, 1, visual.shadowScale);
        shadowDummy.updateMatrix();
        this.heroShadowDiscMesh.setMatrixAt(visual.shadowSlot, shadowDummy.matrix);
      }
    }

    for (const dynId of toDeleteDynamic) {
      this.heroTreeStates.delete(dynId);
    }

    for (const b of restoredHeroBatches) {
      b.trunkMesh.count = b.usedSlots;
      b.foliageMesh.count = b.usedSlots;
      b.trunkMesh.instanceMatrix.needsUpdate = true;
      b.foliageMesh.instanceMatrix.needsUpdate = true;
      b.aShudderAttr.needsUpdate = true;
    }
    restoredHeroBatches.clear();
    if (this.heroStumpMesh) {
      this.heroStumpMesh.count = 0;
      this.heroStumpMesh.visible = false;
      this.heroStumpMesh.instanceMatrix.needsUpdate = true;
    }
    if (this.heroShadowDiscMesh) {
      this.heroShadowDiscMesh.count = Math.min(this.heroShadowUsed, this.heroShadowCapacity);
      this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
    }
  }

  private clearSceneObjects(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
          obj.geometry.dispose();
        }
      });
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials = [];
    this.heroStumpMesh = null;
    this.heroShadowDiscMesh = null;
    this.heritageShadowDiscMesh = null;
    this.heritageShadowCasters = [];
    this.nearMeadowRockMesh = [];
    this.summitSnowPoints = null;
    this.summitSnowMat = null;
  }
}
