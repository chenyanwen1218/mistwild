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
  treeIds: string[];
  matrices: THREE.Matrix4[];
  canopyMatrices: (THREE.Matrix4 | null)[];
  castShadow: boolean;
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
  private heroStumpCapacity = 44;
  private heroStumpUsed = 0;
  private heroShadowDiscMesh: THREE.InstancedMesh | null = null;
  private heroShadowCapacity = 44;
  private heroShadowUsed = 0;
  private sharedContactShadowTex: THREE.Texture | null = null;

  // Shared materials & geometries
  private trunkMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private scenicFoliageMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private heroFoliageMaterials = new Map<string, THREE.MeshStandardMaterial>();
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
    this.cachedCamera = null;

    this.sharedContactShadowTex = assets.contactShadow || this.createFallbackContactShadow();

    // Build shared PBR materials using 1024px botanical needle textures from TextureLibrary (or fallback)
    this.buildSharedMaterials(assets);

    // Generate scenic forest (~252 trees) + ~30 choppable hero conifers
    const rng = createRng(20260412);
    const scenicTrees = this.populateScenicForest(terrain, rng);
    const heroTrees = this.populateHeroChoppableTrees(terrain, rng);

    // Public trees array: hero trees first so players/physics/survival find them immediately
    this.trees.push(...heroTrees, ...scenicTrees);
    this.initialTreeSnapshots = this.trees.map((t) => ({ ...t }));

    // 1. Build spatially partitioned, frustum-culled instanced scenic forest
    this.buildInstancedForest(scenicTrees);

    // 2. Build instanced photoscanned forest-floor heritage props (stumps & dead logs: 2 Draw Calls!)
    this.scatterForestFloorHeritageProps(terrain, assets, rng);

    // 3. Build batched, shared-material instanced pools for all ~30 choppable hero conifers
    this.buildInstancedHeroForest(heroTrees);

    // 4. Build subtle Frostspire Summit alpine snowflake flurry particles (1 Draw Call, y > 22m)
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
    const barkAoUv1 = cloneAoMapForUv1(bark?.ao);
    const woodAoUv1 = cloneAoMapForUv1(wood?.ao);

    // 1. Bark trunk PBR materials (ensureUv1 used on all trunk/stump geometries so aoMap works!)
    const trunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xb89d84),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.75, 1.75),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.94,
      aoMap: barkAoUv1,
      aoMapIntensity: 0.92,
      vertexColors: true,
    });
    patchConiferBarkMaterial(trunkMat, this.uniforms);
    this.trunkMaterials.set('living', trunkMat);
    this.ownedMaterials.push(trunkMat);

    // Iconic warm reddish-cinnamon upper bark of Alpine Scots Pine (Pinus sylvestris)
    const pineTrunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd48e68),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.85, 1.85),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.90,
      aoMap: barkAoUv1,
      aoMapIntensity: 0.90,
      vertexColors: true,
    });
    patchConiferBarkMaterial(pineTrunkMat, this.uniforms);
    this.trunkMaterials.set('pine', pineTrunkMat);
    this.ownedMaterials.push(pineTrunkMat);

    // Weathered silvery-grey dead alpine snag trunk
    const snagMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xbcb5ab),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.35, 1.35),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.96,
      aoMap: barkAoUv1,
      aoMapIntensity: 0.88,
      vertexColors: true,
    });
    patchConiferBarkMaterial(snagMat, this.uniforms);
    this.snagMaterial = snagMat;
    this.ownedMaterials.push(snagMat);

    // Unified hero stump material (bark + splintered pale heartwood via vertex colors & wood PBR)
    const stumpMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc7a47e),
      map: wood?.albedo ?? null,
      normalMap: wood?.normal ?? null,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: wood?.roughness ?? null,
      roughness: 0.88,
      aoMap: woodAoUv1,
      aoMapIntensity: 0.85,
      vertexColors: true,
    });
    this.heroStumpMaterial = stumpMat;
    this.stumpHeartwoodMaterial = stumpMat;
    this.stumpMossMaterial = new THREE.MeshStandardMaterial({ color: 0x3f5832, roughness: 0.95 });
    this.ownedMaterials.push(stumpMat, this.stumpMossMaterial);

    // 2. Photorealistic Alpine Conifer Needle Foliage Materials (shared across all scenic & hero trees!)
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
        color: 0xf2f8ec,
        roughness: 0.76,
        sway: 0.92,
        tint: 0.12,
        tex: fol?.spruceNeedleAlbedo
          ? { albedo: fol.spruceNeedleAlbedo, normal: fol.spruceNeedleNormal, roughness: fol.spruceNeedleRoughness }
          : fol?.needleAlbedo
          ? { albedo: fol.needleAlbedo, normal: fol.needleNormal, roughness: fol.needleRoughness }
          : createConiferNeedleTexture('spruce'),
      },
      {
        key: 'pine',
        color: 0xf8fae4,
        roughness: 0.72,
        sway: 1.12,
        tint: 0.14,
        tex: fol?.pineNeedleAlbedo
          ? { albedo: fol.pineNeedleAlbedo, normal: fol.pineNeedleNormal, roughness: fol.pineNeedleRoughness }
          : createConiferNeedleTexture('pine'),
      },
      {
        key: 'fir',
        color: 0xe4f6ec,
        roughness: 0.78,
        sway: 0.84,
        tint: 0.11,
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
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughnessMap: cfg.tex.roughness,
          roughness: cfg.roughness,
          metalness: 0.0,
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
      this.scenicDepthMaterials.set(cfg.key, createConiferDepthMaterial(cfg.tex.albedo, 0.24, this.uniforms, cfg.sway, false));
      this.heroFoliageMaterials.set(cfg.key, makeFoliageMat(true));
      this.heroDepthMaterials.set(cfg.key, createConiferDepthMaterial(cfg.tex.albedo, 0.24, this.uniforms, cfg.sway, true));
      this.ownedMaterials.push(this.scenicDepthMaterials.get(cfg.key)!, this.heroDepthMaterials.get(cfg.key)!);
    }
  }

  /**
   * Instances decimated photoscanned `stump` and `dead_log` GLTF models using batched InstancedMeshes
   * (2 Draw Calls total, castShadow = false for distant forest decor, frustumCulled = true!).
   */
  private scatterForestFloorHeritageProps(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const stumpModel = assets.models?.stump;
    const deadLogModel = assets.models?.dead_log;
    if (!stumpModel && !deadLogModel) return;

    const propGroup = new THREE.Group();
    propGroup.name = 'ForestFloorHeritageProps';
    const dummy = new THREE.Object3D();

    if (stumpModel) {
      const stumpMatrices: THREE.Matrix4[] = [];
      for (let i = 0; i < 110 && stumpMatrices.length < 18; i++) {
        const x = (rng() - 0.5) * 175;
        const z = (rng() - 0.5) * 155 - 10;
        if (this.blocksSpawnVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.04);
        if (!site.valid) continue;
        const sc = 0.72 + rng() * 0.55;
        dummy.position.set(x, site.y - 0.04, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        stumpMatrices.push(dummy.matrix.clone());
      }

      if (stumpMatrices.length > 0) {
        const parts = extractInstancedPartsFromGltf(stumpModel);
        for (const part of parts) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, stumpMatrices.length);
          for (let i = 0; i < stumpMatrices.length; i++) {
            im.setMatrixAt(i, stumpMatrices[i]);
          }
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
      const logMatrices: THREE.Matrix4[] = [];
      for (let i = 0; i < 100 && logMatrices.length < 14; i++) {
        const x = (rng() - 0.5) * 165;
        const z = (rng() - 0.5) * 145 - 12;
        if (this.blocksSpawnVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.02);
        if (!site.valid) continue;
        const sc = 0.78 + rng() * 0.46;
        dummy.position.set(x, site.y - 0.05, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.setScalar(sc);
        dummy.updateMatrix();
        logMatrices.push(dummy.matrix.clone());
      }

      if (logMatrices.length > 0) {
        const parts = extractInstancedPartsFromGltf(deadLogModel);
        for (const part of parts) {
          const im = new THREE.InstancedMesh(part.geometry, part.material, logMatrices.length);
          for (let i = 0; i < logMatrices.length; i++) {
            im.setMatrixAt(i, logMatrices[i]);
          }
          im.instanceMatrix.needsUpdate = true;
          im.castShadow = false;
          im.receiveShadow = true;
          im.frustumCulled = true;
          im.computeBoundingSphere();
          propGroup.add(im);
        }
      }
    }

    if (propGroup.children.length > 0) {
      this.group.add(propGroup);
    }
  }

  /**
   * Guarantees the iconic Spawn Overlook Vista to Mirrorwater Tarn & Frostspire Summit
   * remains 100% unobstructed, and respects lake, creek, landmark clearings, and alpine treeline.
   */
  private blocksSpawnVista(x: number, z: number): boolean {
    const sx = WORLD_CONFIG.SPAWN_POS.x; // -14
    const sz = WORLD_CONFIG.SPAWN_POS.z; // 38

    const distSpawn = Math.hypot(x - sx, z - sz);
    if (distSpawn < 15.0) return true;

    // Keep Trailhead Overlook Cairn clearing open
    const cairn = DEFAULT_LANDMARKS[0].position;
    if (Math.hypot(x - cairn.x, z - cairn.z) < 10.5) return true;

    // Wide unobstructed sightline bowl from Spawn (-14, 38) across Mirrorwater Tarn (26, -18) & Frostspire Summit (-64, -78)
    if (z < sz + 4 && z > -46) {
      const dz = sz - z;
      if (dz > -4 && dz < 86) {
        const leftEdgeX = sx - dz * 0.42 - 4.0;
        const rightEdgeX = sx + dz * 0.88 + 8.0;
        if (x > leftEdgeX && x < rightEdgeX) {
          return true;
        }
      }
    }

    // Clear Mirrorwater Tarn shoreline vista edge
    const lakeDx = (x - WORLD_CONFIG.LAKE_CENTER.x) / (WORLD_CONFIG.LAKE_RADIUS_X + 5);
    const lakeDz = (z - WORLD_CONFIG.LAKE_CENTER.z) / (WORLD_CONFIG.LAKE_RADIUS_Z + 5);
    if (lakeDx * lakeDx + lakeDz * lakeDz < 1.08) return true;

    // Clear inviting alpine footpath from Spawn (-14, 38) down toward southern lakeside (14, 14)
    const ax = sx;
    const az = sz;
    const bx = 14;
    const bz = 14;
    const abx = bx - ax;
    const abz = bz - az;
    const abLenSq = abx * abx + abz * abz;
    const t = Math.max(0, Math.min(1, ((x - ax) * abx + (z - az) * abz) / abLenSq));
    const px = ax + abx * t;
    const pz = az + abz * t;
    if (Math.hypot(x - px, z - pz) < 6.5) return true;

    return false;
  }

  private isValidTreeSite(
    x: number,
    z: number,
    terrain: ITerrainSystem,
    minWaterDepth = 0.14,
    allowHighSnowline = false
  ): { valid: boolean; y: number } {
    if (!terrain.isInsideBounds(x, z)) return { valid: false, y: 0 };

    const y = terrain.getHeight(x, z);
    if (!Number.isFinite(y)) return { valid: false, y: 0 };

    // Allow snow-laden spruces & weathered snags climbing up the lower Frostspire slope below the rocky peak!
    const maxAlt = allowHighSnowline ? 28.8 : 26.2;
    if (y > maxAlt || y < 0.35) return { valid: false, y };

    const waterDepth = terrain.getWaterDepth(x, z);
    if (waterDepth > minWaterDepth) return { valid: false, y };

    const slope = terrain.getSlope(x, z);
    if (slope > 0.72) return { valid: false, y };

    for (const lm of DEFAULT_LANDMARKS) {
      const clearR =
        lm.id === 'standing_stones'
          ? 9.5
          : lm.id === 'surveyor_ruin'
          ? 10.5
          : lm.id === 'frostspire_summit'
          ? 11.5
          : 8.5;
      if (Math.hypot(x - lm.position.x, z - lm.position.z) < clearR) {
        return { valid: false, y };
      }
    }

    return { valid: true, y };
  }

  private populateScenicForest(terrain: ITerrainSystem, rng: () => number): TreeInstance[] {
    const list: TreeInstance[] = [];
    const targetCount = 248;
    const minDistSq = 4.5 * 4.5;
    const cellSize = 5.0;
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
      { cx: -82, cz: 18, rx: 54, rz: 62, count: 46, speciesBias: 'fir' },
      { cx: -92, cz: -32, rx: 52, rz: 58, count: 42, speciesBias: 'spruce' },
      // Eastern Scots Pine Ridge & terrace above Surveyor Camp
      { cx: 84, cz: -18, rx: 54, rz: 65, count: 46, speciesBias: 'pine' },
      { cx: 72, cz: 44, rx: 48, rz: 48, count: 34, speciesBias: 'pine' },
      // Northern Ridge & Frostspire snowline flank (snow-laden alpine spruces & snags!)
      { cx: 12, cz: -88, rx: 62, rz: 48, count: 40, speciesBias: 'spruce' },
      { cx: -34, cz: -68, rx: 40, rz: 40, count: 34, speciesBias: 'spruce', allowHigh: true },
      // Southern overlook flanking woods (left & right framing Spawn Vista cleanly!)
      { cx: -46, cz: 58, rx: 34, rz: 30, count: 18, speciesBias: 'spruce' },
      { cx: 26, cz: 66, rx: 32, rz: 28, count: 16, speciesBias: 'pine' },
      // Far outer valley wilderness rim
      { cx: -110, cz: 92, rx: 58, rz: 46, count: 12, speciesBias: 'fir' },
      { cx: 106, cz: -88, rx: 56, rz: 46, count: 12, speciesBias: 'spruce' },
    ];

    const pickSpecies = (bias: TreeSpecies, y: number): TreeSpecies => {
      const r = rng();
      if (y > 19.5 && r < 0.26) return 'snag';
      if (bias === 'spruce') return r < 0.66 ? 'spruce' : r < 0.84 ? 'fir' : r < 0.94 ? 'pine' : 'snag';
      if (bias === 'pine') return r < 0.64 ? 'pine' : r < 0.84 ? 'spruce' : r < 0.95 ? 'fir' : 'snag';
      return r < 0.64 ? 'fir' : r < 0.84 ? 'spruce' : r < 0.95 ? 'pine' : 'snag';
    };

    for (const g of groves) {
      let placedInGrove = 0;
      const maxAttempts = g.count * 10;
      for (let attempt = 0; attempt < maxAttempts && placedInGrove < g.count && list.length < targetCount; attempt++) {
        const angle = rng() * Math.PI * 2;
        const dist = Math.sqrt(rng());
        const x = g.cx + Math.cos(angle) * g.rx * dist;
        const z = g.cz + Math.sin(angle) * g.rz * dist;

        if (this.blocksSpawnVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.12, Boolean(g.allowHigh));
        if (!site.valid) continue;
        if (!canPlace(x, z)) continue;

        record(x, z);
        placedInGrove++;

        const species = pickSpecies(g.speciesBias, site.y);
        const scale = 0.80 + rng() * 0.56;
        const baseHeight = species === 'pine' ? 14.2 : species === 'spruce' ? 13.6 : species === 'fir' ? 12.4 : 9.4;
        const baseRadius = species === 'pine' ? 0.30 : species === 'spruce' ? 0.27 : species === 'fir' ? 0.31 : 0.24;
        const height = baseHeight * scale * (0.9 + rng() * 0.22);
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
   * Places ~30 individually choppable hero pines, spruces & firs along the playable valley floor
   * with slender, natural botanical silhouettes framing (never blocking!) Mirrorwater Tarn.
   */
  private populateHeroChoppableTrees(terrain: ITerrainSystem, rng: () => number): TreeInstance[] {
    const list: TreeInstance[] = [];
    const curatedSites: Array<{ x: number; z: number; species: LiveConiferSpecies; scale: number }> = [
      // Near-spawn flank spruces & pines (graceful dark-forest framing at edges of 01_title.jpg & 02_gameplay_spawn.jpg!)
      { x: -25.5, z: 32.5, species: 'spruce', scale: 1.04 },
      { x: -27.0, z: 24.5, species: 'pine', scale: 1.08 },
      { x: -24.0, z: 15.5, species: 'fir', scale: 0.98 },
      { x: -31.0, z: 11.5, species: 'spruce', scale: 1.02 },
      { x: 6.5, z: 35.5, species: 'pine', scale: 1.06 },
      { x: 12.5, z: 32.0, species: 'spruce', scale: 0.98 },
      { x: 16.5, z: 26.5, species: 'pine', scale: 1.04 },
      { x: 20.0, z: 32.5, species: 'fir', scale: 0.95 },

      // Southern meadow & far lakeside flanks
      { x: -23.5, z: 19.5, species: 'pine', scale: 1.04 },
      { x: -28.5, z: 8.5, species: 'spruce', scale: 0.96 },
      { x: -27.0, z: 0.0, species: 'fir', scale: 1.02 },
      { x: -22.0, z: -10.0, species: 'pine', scale: 1.05 },
      { x: 28.5, z: 22.5, species: 'pine', scale: 1.0 },
      { x: 35.5, z: 19.0, species: 'spruce', scale: 0.96 },
      { x: 43.5, z: 12.5, species: 'pine', scale: 1.1 },
      { x: 48.5, z: 3.5, species: 'pine', scale: 1.03 },

      // Western valley woods edge
      { x: -32.5, z: 3.5, species: 'fir', scale: 1.05 },
      { x: -35.5, z: -5.5, species: 'spruce', scale: 1.0 },
      { x: -31.0, z: -14.5, species: 'fir', scale: 1.07 },
      { x: -38.0, z: -22.5, species: 'spruce', scale: 1.04 },
      { x: -41.5, z: -9.5, species: 'pine', scale: 1.04 },

      // Eastern lakeside & Surveyor Camp perimeter
      { x: 54.0, z: -12.0, species: 'pine', scale: 1.1 },
      { x: 55.5, z: -26.0, species: 'spruce', scale: 1.02 },
      { x: 47.0, z: -34.0, species: 'pine', scale: 1.06 },
      { x: 22.0, z: -42.5, species: 'spruce', scale: 0.98 },
      { x: 10.0, z: -46.5, species: 'fir', scale: 1.04 },

      // Northern creek & Frostspire lower trail
      { x: -16.0, z: -38.0, species: 'spruce', scale: 1.0 },
      { x: -24.0, z: -46.0, species: 'fir', scale: 0.96 },
      { x: -34.0, z: -52.0, species: 'spruce', scale: 0.94 },
      { x: -45.0, z: -42.0, species: 'pine', scale: 0.98 },
      { x: 2.0, z: -52.0, species: 'pine', scale: 1.05 },
    ];

    for (let i = 0; i < curatedSites.length; i++) {
      const s = curatedSites[i];
      let px = s.x + (rng() - 0.5) * 1.4;
      let pz = s.z + (rng() - 0.5) * 1.4;
      let site = this.isValidTreeSite(px, pz, terrain, 0.05);
      if (!site.valid) {
        for (let tries = 0; tries < 8 && !site.valid; tries++) {
          px = s.x + (rng() - 0.5) * 5.0;
          pz = s.z + (rng() - 0.5) * 5.0;
          site = this.isValidTreeSite(px, pz, terrain, 0.02);
        }
      }
      if (!site.valid) {
        px = s.x;
        pz = s.z;
        site = { valid: true, y: Math.max(0.4, terrain.getHeight(px, pz)) };
      }

      const baseHeight = s.species === 'pine' ? 13.8 : s.species === 'spruce' ? 13.4 : 12.2;
      const baseRadius = s.species === 'pine' ? 0.30 : s.species === 'spruce' ? 0.27 : 0.31;
      const scale = s.scale * (0.94 + rng() * 0.14);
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
  // BOTANICAL CONIFER GEOMETRY BUILDERS (Slender Trunks + Feathery Multi-Sprig Crowns)
  // ===========================================================================

  private buildTrunkGeometry(species: TreeSpecies, seed: number, detail: 'hero' | 'scenic'): THREE.BufferGeometry {
    const rng = createRng(seed);
    const height = 1.0;
    const radialSegs = detail === 'hero' ? 8 : 6;
    const heightSegs = detail === 'hero' ? 8 : 6;

    const isSnag = species === 'snag';
    const isPine = species === 'pine';
    const crookX = (rng() - 0.5) * (isSnag ? 0.14 : isPine ? 0.075 : 0.032);
    const crookZ = (rng() - 0.5) * (isSnag ? 0.14 : isPine ? 0.075 : 0.032);

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const vertCountPerRing = radialSegs + 1;

    for (let iy = 0; iy <= heightSegs; iy++) {
      const t = iy / heightSegs;
      const y = t * height;

      // Slender authentic alpine conifer trunk taper with subtle root buttress
      let rad: number;
      if (isSnag) {
        rad = t < 0.12 ? 1.0 + (0.12 - t) * 3.6 : Math.max(0.065, 1.0 - Math.pow(t, 0.85) * 0.82);
        if (t > 0.84) rad *= 0.65 + Math.sin(iy * 2.3) * 0.24;
      } else if (isPine) {
        rad = t < 0.1 ? 1.0 + (0.1 - t) * 3.0 : Math.max(0.13, 1.0 - Math.pow(t, 1.1) * 0.80);
      } else {
        rad = t < 0.1 ? 1.0 + (0.1 - t) * 3.2 : Math.max(0.055, 1.0 - Math.pow(t, 0.8) * 0.94);
      }

      const bendFactor = t * t;
      const cx = crookX * bendFactor;
      const cz = crookZ * bendFactor;

      // Dark mossy root collar at base -> rich dark fissured bark -> warm sunlit upper bark
      const mossStrength = Math.max(0, 1 - t * 4.8);
      const shade = 0.68 + t * 0.32;
      const rCol = shade * (1 - mossStrength * 0.42) * (isPine && t > 0.42 ? 1.18 : 1.0);
      const gCol = shade * (1 - mossStrength * 0.16) * (isPine && t > 0.42 ? 1.04 : 1.0);
      const bCol = shade * (1 - mossStrength * 0.45) * (isPine && t > 0.42 ? 0.88 : 1.0);

      for (let ix = 0; ix <= radialSegs; ix++) {
        const u = ix / radialSegs;
        const angle = u * Math.PI * 2;
        const buttress = t < 0.15 ? (1 - t / 0.15) * 0.34 * (0.5 + 0.5 * Math.cos(angle * 4 + seed)) : 0;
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
   * Builds slender dark-bark ascending/drooping structural woody limbs & dead lower branch stubs
   * (merged directly into trunk geometry so boughs attach organically to real branches!).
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

      // Two orthogonal vectors perpendicular to limb direction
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
      // 11 gnarled bare broken dead limbs jutting organically out of the weathered trunk
      const count = 11;
      for (let i = 0; i < count; i++) {
        const t = i / (count - 1);
        const y = 0.26 + t * 0.62 + (rng() - 0.5) * 0.04;
        const az = i * 2.39996 + rng() * 0.5;
        const len = (0.18 + rng() * 0.16) * (1 - t * 0.45);
        const rTrunk = Math.max(0.22, 0.95 * (1 - y * 0.78));
        const ca = Math.cos(az);
        const sa = Math.sin(az);
        addWoodyLimb(
          ca * rTrunk,
          y,
          sa * rTrunk,
          ca * (rTrunk + len),
          y + (rng() - 0.4) * 0.08,
          sa * (rTrunk + len),
          0.24 * (1 - t * 0.5),
          0.08,
          0.72
        );
      }
    } else if (isPine) {
      // Gnarled iconic Scots Pine upper limbs supporting airy needle-cloud tufts + 4 lower dead stubs
      const crookX = (rng() - 0.5) * 0.065;
      const crookZ = (rng() - 0.5) * 0.065;
      for (let i = 0; i < 9; i++) {
        const frac = i / 8;
        const y = 0.48 + frac * 0.42 + (rng() - 0.5) * 0.04;
        const az = i * 2.39996 + rng() * 0.4;
        const limbR = (0.55 + (1 - Math.abs(frac - 0.32)) * 0.58) * (0.85 + rng() * 0.28);
        const cx = crookX * y * y;
        const cz = crookZ * y * y;
        addWoodyLimb(
          cx + Math.cos(az) * 0.35,
          y,
          cz + Math.sin(az) * 0.35,
          cx + Math.cos(az) * limbR,
          y + 0.04 + rng() * 0.05,
          cz + Math.sin(az) * limbR,
          0.22 * (1 - frac * 0.55),
          0.07,
          0.78 + frac * 0.22
        );
      }
      for (let i = 0; i < 4; i++) {
        const y = 0.2 + i * 0.08 + rng() * 0.03;
        const az = i * 2.1 + rng() * 0.6;
        addWoodyLimb(
          Math.cos(az) * 0.65,
          y,
          Math.sin(az) * 0.65,
          Math.cos(az) * 1.45,
          y - 0.01,
          Math.sin(az) * 1.45,
          0.16,
          0.06,
          0.62
        );
      }
    } else {
      // Spruce & Fir: delicate dead lower stubs + structural woody branch limbs radiating through the crown
      const deadStubs = 5;
      for (let i = 0; i < deadStubs; i++) {
        const y = 0.11 + (i / deadStubs) * 0.11 + rng() * 0.02;
        const az = i * 2.39996 + rng() * 0.6;
        const len = 0.55 + rng() * 0.55;
        const rT = Math.max(0.35, 0.95 * (1 - y * 1.1));
        addWoodyLimb(
          Math.cos(az) * rT,
          y,
          Math.sin(az) * rT,
          Math.cos(az) * (rT + len),
          y - 0.025,
          Math.sin(az) * (rT + len),
          0.11,
          0.035,
          0.56
        );
      }

      const isFir = species === 'fir';
      const limbTiers = 6;
      for (let t = 0; t < limbTiers; t++) {
        const frac = t / (limbTiers - 1);
        const y = (isFir ? 0.19 : 0.24) + frac * 0.66;
        const env = Math.pow(1.0 - frac * 0.92, 0.88);
        const maxR = (isFir ? 2.55 : 2.25) * env;
        const limbsInTier = 4;
        const azOff = t * 2.39996 + rng() * 0.3;
        for (let b = 0; b < limbsInTier; b++) {
          const az = azOff + (b / limbsInTier) * Math.PI * 2 + (rng() - 0.5) * 0.25;
          const len = maxR * (0.82 + rng() * 0.26);
          const rT = Math.max(0.12, 0.9 * (1 - y * 0.88));
          // Two-segment arched drooping woody branch (trunk -> arched mid -> slightly drooped tip)
          const midR = len * 0.56;
          const tipR = len;
          const archY = y + len * 0.018;
          const tipY = y - len * (isFir ? 0.028 : 0.045);
          addWoodyLimb(
            Math.cos(az) * rT,
            y,
            Math.sin(az) * rT,
            Math.cos(az) * midR,
            archY,
            Math.sin(az) * midR,
            Math.max(0.04, 0.16 * (1 - frac * 0.6)),
            Math.max(0.025, 0.09 * (1 - frac * 0.6)),
            0.64
          );
          addWoodyLimb(
            Math.cos(az) * midR,
            archY,
            Math.sin(az) * midR,
            Math.cos(az) * tipR,
            tipY,
            Math.sin(az) * tipR,
            Math.max(0.025, 0.09 * (1 - frac * 0.6)),
            0.02,
            0.68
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
   * Builds slender, natural, feathery alpine conifer needle-sprig canopies (350-600 tris per tree!).
   * - Compact drooping crossed needle sprigs (NEVER giant jagged flat green paper planes!)
   * - Deep shadowed canopy interior AO -> luminous warm-lit outer needle tips in vertex colors
   * - Dedicated `aSnowCatch` attribute so snow accumulates organically ONLY on upper outer bough ridges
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
     * Adds one slender feathery botanical needle-sprig card (2 triangles, 4 vertices)
     * with baked canopy AO vertex color gradient (dark core -> sunlit tip) & accurate snow-catch flag.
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

      // Accurate outward-and-upward branch normal (NEVER hardcoded straight up for underside sprigs!)
      const nyRaw = Math.max(-0.35, Math.min(0.92, normalUpY));
      const horizN = Math.sqrt(Math.max(0.05, 1.0 - nyRaw * nyRaw));
      const nx = ca * horizN * 0.82 - px * tiltSin * 0.35;
      const ny = nyRaw * tiltCos + 0.12;
      const nz = sa * horizN * 0.82 - pz * tiltSin * 0.35;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const nnx = nx / nLen;
      const nny = ny / nLen;
      const nnz = nz / nLen;

      // Origin at sprig base (v = 0), tip radiating outward along azimuth (v = 1)
      const yBase = oy;
      const yTip = oy + pitchUp - droop;
      const rBase = 0.0;
      const rTip = length;

      const baseIdx = positions.length / 3;
      const sprigPts: Array<[number, number, number, number, number, number, [number, number, number], number]> = [
        [
          ox + ca * rBase - px * halfWidth * 0.78,
          yBase - halfWidth * 0.22 * tiltSin,
          oz + sa * rBase - pz * halfWidth * 0.78,
          0.0,
          0.0,
          swayBase * 0.72,
          [innerCol[0], innerCol[1], innerCol[2]],
          snowCatch * 0.45,
        ],
        [
          ox + ca * rBase + px * halfWidth * 0.78,
          yBase + halfWidth * 0.22 * tiltSin,
          oz + sa * rBase + pz * halfWidth * 0.78,
          1.0,
          0.0,
          swayBase * 0.72,
          [innerCol[0], innerCol[1], innerCol[2]],
          snowCatch * 0.45,
        ],
        [
          ox + ca * rTip - px * halfWidth * 1.0,
          yTip - halfWidth * 0.26 * tiltSin,
          oz + sa * rTip - pz * halfWidth * 1.0,
          0.0,
          1.0,
          swayBase * 1.12,
          [outerCol[0], outerCol[1], outerCol[2]],
          snowCatch,
        ],
        [
          ox + ca * rTip + px * halfWidth * 1.0,
          yTip + halfWidth * 0.26 * tiltSin,
          oz + sa * rTip + pz * halfWidth * 1.0,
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
      // Lush, dramatic Alpine Norway Spruce & Mountain Silver Fir!
      // Built with:
      // 1) Deep dark-evergreen ragged inner conifer core mantle (ZERO bare trunk gaps from any angle!)
      // 2) Dense overlapping SWEEPING DOWNWARD-DRAPING feathery spruce boughs (tilted 40-65 deg down,
      //    NEVER flat horizontal saucers or origami paper planes!)
      const maxCrownR = isFir ? 0.235 : 0.212;
      const crookX = (rng() - 0.5) * 0.026;
      const crookZ = (rng() - 0.5) * 0.026;

      // Part A: Ragged organic inner dark-evergreen core mantle (y = 0.22..0.95, ~56 tris!)
      // Guarantees rich dark botanical interior volume from both ground level AND Frostspire Summit!
      const coreSides = 6;
      const coreRings = 5;
      for (let r = 0; r < coreRings; r++) {
        const f0 = r / coreRings;
        const f1 = (r + 1) / coreRings;
        const y0 = (isFir ? 0.18 : 0.23) + f0 * 0.74;
        const y1 = (isFir ? 0.18 : 0.23) + f1 * 0.74;
        const env0 = Math.pow(1.0 - f0 * 0.92, 0.88);
        const env1 = Math.pow(1.0 - f1 * 0.92, 0.88);
        const rad0 = Math.max(0.018, maxCrownR * 0.62 * env0);
        const rad1 = Math.max(0.010, maxCrownR * 0.62 * env1);
        const innerShade0 = 0.28 + f0 * 0.12;
        const innerShade1 = 0.28 + f1 * 0.12;
        const ca0 = crookX * y0 * y0;
        const cz0 = crookZ * y0 * y0;
        const ca1 = crookX * y1 * y1;
        const cz1 = crookZ * y1 * y1;

        for (let s = 0; s < coreSides; s++) {
          const a0 = (s / coreSides) * Math.PI * 2 + r * 0.25;
          const a1 = ((s + 1) / coreSides) * Math.PI * 2 + r * 0.25;
          const rag0 = 0.82 + Math.sin(s * 2.7 + r * 1.9 + seed) * 0.22;
          const rag1 = 0.82 + Math.sin(((s + 1) % coreSides) * 2.7 + r * 1.9 + seed) * 0.22;
          const azMid = (a0 + a1) * 0.5;
          const nx = Math.cos(azMid) * 0.85;
          const nz = Math.sin(azMid) * 0.85;
          const baseIdx = positions.length / 3;

          const vPts: Array<[number, number, number, number, number, number, number]> = [
            [ca0 + Math.cos(a0) * rad0 * rag0, y0 - 0.025, cz0 + Math.sin(a0) * rad0 * rag0, 0, 0, 0.22 + f0 * 0.3, innerShade0],
            [ca0 + Math.cos(a1) * rad0 * rag1, y0 - 0.025, cz0 + Math.sin(a1) * rad0 * rag1, 1, 0, 0.22 + f0 * 0.3, innerShade0],
            [ca1 + Math.cos(a0) * rad1 * rag0, y1 + 0.015, cz1 + Math.sin(a0) * rad1 * rag0, 0, 1, 0.22 + f1 * 0.3, innerShade1 * 1.15],
            [ca1 + Math.cos(a1) * rad1 * rag1, y1 + 0.015, cz1 + Math.sin(a1) * rad1 * rag1, 1, 1, 0.22 + f1 * 0.3, innerShade1 * 1.15],
          ];
          for (let k = 0; k < 4; k++) {
            const p = vPts[k];
            positions.push(p[0], p[1], p[2]);
            normals.push(nx, 0.25, nz);
            uvs.push(p[3] * 0.8, p[4] * 0.65);
            colors.push(p[6] * 0.92, p[6] * 1.04, p[6] * 0.88);
            swayArr.push(p[5], azMid * 1.4);
            snowCatchArr.push(0.04); // inner dark evergreen core stays rich deep pine green!
          }
          indices.push(baseIdx, baseIdx + 1, baseIdx + 2, baseIdx + 1, baseIdx + 3, baseIdx + 2);
        }
      }

      // Part B: Dense overlapping sweeping DOWNWARD-DRAPING feathery spruce/fir boughs!
      const tierCount = detail === 'hero' ? (isFir ? 15 : 16) : isFir ? 13 : 14;
      const yStart = isFir ? 0.14 : 0.18;
      const yEnd = 0.975;

      for (let t = 0; t < tierCount; t++) {
        const frac = t / (tierCount - 1);
        const y = yStart + frac * (yEnd - yStart);

        const envelope = isFir
          ? Math.pow(1.0 - frac * 0.92, 0.82) * (0.94 + Math.sin(frac * Math.PI) * 0.14)
          : Math.pow(1.0 - frac * 0.95, 0.88) * (0.92 + Math.sin(frac * Math.PI) * 0.15);

        const whorlR = Math.max(0.048, maxCrownR * envelope * (0.88 + rng() * 0.24));
        const boughsInWhorl = detail === 'hero' ? (frac < 0.78 ? 5 : 4) : frac < 0.74 ? 5 : 3;
        const azOffset = t * 2.39996 + rng() * 0.42;

        const cx = crookX * y * y;
        const cz = crookZ * y * y;

        // Deep rich dark evergreen interior -> warm sunlit outer spruce needle tips
        const coreBrightness = 0.44 + frac * 0.16;
        const innerCol: [number, number, number] = [
          coreBrightness * 0.94,
          coreBrightness * 1.05,
          coreBrightness * 0.90,
        ];
        const tipBrightness = 1.02 + frac * 0.20;
        const outerCol: [number, number, number] = [
          tipBrightness * (1.04 + (rng() - 0.5) * 0.08),
          tipBrightness * (1.06 + (rng() - 0.5) * 0.06),
          tipBrightness * (0.92 + (rng() - 0.5) * 0.06),
        ];
        const swayBase = 0.24 + frac * 0.72;

        for (let b = 0; b < boughsInWhorl; b++) {
          const az = azOffset + (b / boughsInWhorl) * Math.PI * 2 + (rng() - 0.5) * 0.26;
          const branchY = y + (rng() - 0.5) * 0.032;
          const bLen = whorlR * (0.88 + rng() * 0.28);
          const phase = az * 1.8 + y * 4.8 + seed * 0.1;

          // Sweeping downward-drooping spruce sprigs! (NEVER flat horizontal plates!)
          const sprigLen = Math.max(0.082, bLen * (0.76 + rng() * 0.16));
          const sprigHalfW = Math.max(0.044, sprigLen * (isFir ? 0.52 : 0.46));
          // Strong graceful downward alpine conifer droop so boughs overlap vertically into a lush spire!
          const droopAmt = bLen * (isFir ? 0.48 + rng() * 0.22 : 0.64 + rng() * 0.26);
          const archUpAmt = bLen * (isFir ? 0.12 : 0.08);

          const ca = Math.cos(az);
          const sa = Math.sin(az);

          // Sprig 1: Inner sweeping bough connecting core mantle to mid-crown
          const innerStartR = bLen * 0.16;
          const innerMid: [number, number, number] = [
            (innerCol[0] + outerCol[0]) * 0.46,
            (innerCol[1] + outerCol[1]) * 0.48,
            (innerCol[2] + outerCol[2]) * 0.44,
          ];
          addNeedleSprigCard(
            cx + ca * innerStartR,
            branchY + 0.008,
            cz + sa * innerStartR,
            az + (rng() - 0.5) * 0.22,
            sprigLen * 0.92,
            sprigHalfW * 0.96,
            droopAmt * 1.08,
            archUpAmt * 0.5,
            (rng() - 0.5) * 0.55,
            swayBase * 0.72,
            phase,
            innerCol,
            innerMid,
            0.28, // outer-tilted drooping bough surface
            0.22
          );

          // Sprig 2: Outer dramatic downward-sweeping feathery spruce bough reaching to jagged outer silhouette
          const outerStartR = bLen * 0.42;
          addNeedleSprigCard(
            cx + ca * outerStartR,
            branchY + archUpAmt * 0.35,
            cz + sa * outerStartR,
            az,
            sprigLen * 1.06,
            sprigHalfW * 1.02,
            droopAmt * 1.15,
            archUpAmt * 0.2,
            (rng() - 0.5) * 0.48,
            swayBase * 1.05,
            phase + 0.6,
            innerMid,
            outerCol,
            0.44 + frac * 0.14, // gently upward-facing outer slope -> catches pillowy snow WITHOUT flat saucer look!
            0.72 + frac * 0.22
          );

          // Sprig 3: Crossed steeper-drooping side frond giving full 3D conical volume from eye level & summit view!
          const midStartR = bLen * 0.30;
          const isUpperSprig = (b + t) % 2 === 0;
          const tiltedRoll = isUpperSprig ? 0.72 + rng() * 0.26 : -0.72 - rng() * 0.26;
          addNeedleSprigCard(
            cx + ca * midStartR,
            branchY + (isUpperSprig ? 0.01 : -0.02),
            cz + sa * midStartR,
            az + (isUpperSprig ? 0.30 : -0.34) + (rng() - 0.5) * 0.18,
            sprigLen * 0.96,
            sprigHalfW * 0.96,
            droopAmt * 1.22,
            isUpperSprig ? archUpAmt * 0.5 : -archUpAmt * 0.15,
            tiltedRoll,
            swayBase * 0.92,
            phase + 1.35,
            [innerCol[0] * 1.1, innerCol[1] * 1.12, innerCol[2] * 1.08],
            isUpperSprig ? outerCol : [outerCol[0] * 0.78, outerCol[1] * 0.84, outerCol[2] * 0.78],
            isUpperSprig ? 0.32 : -0.22,
            isUpperSprig ? 0.46 + frac * 0.22 : 0.06
          );
        }
      }

      // Lush feathery leader crown spire at apex
      for (let s = 0; s < 4; s++) {
        const az = (s / 4) * Math.PI * 2 + rng() * 0.25;
        const apexCol: [number, number, number] = [1.10, 1.16, 0.98];
        addNeedleSprigCard(
          crookX * 0.95,
          0.945,
          crookZ * 0.95,
          az,
          0.072,
          0.042,
          0.028, // drooping gently from apex spire
          0.015,
          0.35,
          1.05,
          s * 1.5,
          [0.74, 0.82, 0.70],
          apexCol,
          0.56,
          0.85
        );
      }
    } else if (species === 'pine') {
      // Iconic Alpine Scots Pine (Pinus sylvestris):
      // Sculptural irregular 3D pine-needle fascicle tufts anchored directly along gnarled upper limbs,
      // with crisp blue sky filtering gracefully between organic windswept highland pine clouds!
      const crookX = (rng() - 0.5) * 0.068;
      const crookZ = (rng() - 0.5) * 0.068;

      const clusterCount = detail === 'hero' ? 8 : 7;
      const clusters: Array<{ ox: number; oy: number; oz: number; rad: number; azBase: number }> = [];
      for (let k = 0; k < clusterCount; k++) {
        const frac = k / (clusterCount - 1);
        const oy = 0.52 + frac * 0.43 + (rng() - 0.5) * 0.04;
        const radFromTrunk = k === clusterCount - 1 ? 0.018 : 0.052 + (1 - frac) * 0.088 + rng() * 0.042;
        const az = k * 2.39996 + rng() * 0.50;
        const cx = crookX * oy * oy + Math.cos(az) * radFromTrunk;
        const cz = crookZ * oy * oy + Math.sin(az) * radFromTrunk;
        const tuftRad = (k === clusterCount - 1 ? 0.115 : 0.128 + (1 - Math.abs(frac - 0.34)) * 0.056) * (0.86 + rng() * 0.24);
        clusters.push({ ox: cx, oy, oz: cz, rad: tuftRad, azBase: az });
      }

      for (let ci = 0; ci < clusters.length; ci++) {
        const cl = clusters[ci];
        const upperCrown = cl.oy > 0.74;
        const coreCol: [number, number, number] = [0.50 + cl.oy * 0.14, 0.60 + cl.oy * 0.14, 0.43 + cl.oy * 0.10];
        const sunCol: [number, number, number] = [
          1.08 + cl.oy * 0.16 + (rng() - 0.5) * 0.08,
          1.14 + cl.oy * 0.14 + (rng() - 0.5) * 0.06,
          0.88 + cl.oy * 0.10,
        ];

        // 6 compact anchored criss-crossed pine-needle sprays per cluster (never detached floating balls!)
        const sprays = 6;
        for (let b = 0; b < sprays; b++) {
          const az = cl.azBase + (b / sprays) * Math.PI * 2 + (rng() - 0.5) * 0.32;
          const ca = Math.cos(az);
          const sa = Math.sin(az);
          const bLen = cl.rad * (0.84 + rng() * 0.34);
          const bHalfW = bLen * 0.56;
          const isUp = b === 0 || b === 3;

          addNeedleSprigCard(
            cl.ox,
            cl.oy + (b % 2 === 0 ? 0.015 : -0.018),
            cl.oz,
            az,
            bLen,
            bHalfW,
            isUp ? -0.022 : bLen * (0.28 + rng() * 0.18),
            isUp ? bLen * 0.26 : bLen * 0.08,
            isUp ? 0.68 + rng() * 0.22 : (b % 2 === 0 ? 0.32 : -0.52),
            0.65 + cl.oy * 0.42,
            az * 2.0 + cl.oy * 5.0 + ci,
            coreCol,
            isUp ? sunCol : [sunCol[0] * 0.90, sunCol[1] * 0.95, sunCol[2] * 0.88],
            isUp ? 0.56 : -0.12,
            isUp && upperCrown ? 0.68 : 0.12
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

  private buildSplinteredStumpGeometry(radius: number): { barkGeo: THREE.BufferGeometry; heartGeo: THREE.BufferGeometry } {
    const stumpH = 0.44;
    const sides = 10;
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
      const rBase = radius * 1.38;
      const rTop = radius * 1.04;
      const shardH = stumpH + (i % 2 === 0 ? 0.14 : -0.04) * (0.6 + Math.sin(i * 2.7) * 0.4);

      positions.push(ca * rBase, 0, sa * rBase);
      positions.push(ca * rTop, shardH, sa * rTop);
      normals.push(ca, 0.1, sa, ca, 0.2, sa);
      uvs.push(i / sides, 0, i / sides, 0.3);
      colors.push(0.62, 0.68, 0.56, 0.9, 0.88, 0.84);

      if (i < sides) {
        const k = i * 2;
        indices.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);

        const aNext = ((i + 1) / sides) * Math.PI * 2;
        const shardHNext = stumpH + ((i + 1) % 2 === 0 ? 0.14 : -0.04) * (0.6 + Math.sin((i + 1) * 2.7) * 0.4);
        const idx = heartPositions.length / 3;
        heartPositions.push(0, stumpH * 0.85, 0);
        heartPositions.push(ca * rTop * 0.98, shardH, sa * rTop * 0.98);
        heartPositions.push(Math.cos(aNext) * rTop * 0.98, shardHNext, Math.sin(aNext) * rTop * 0.98);
        heartNormals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        heartUvs.push(0.5, 0.5, 0.5 + ca * 0.45, 0.5 + sa * 0.45, 0.5 + Math.cos(aNext) * 0.45, 0.5 + Math.sin(aNext) * 0.45);
        // Pale warm freshly splintered pine heartwood
        heartColors.push(1.05, 0.96, 0.84, 1.0, 0.91, 0.78, 0.96, 0.88, 0.75);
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
   * Builds spatially partitioned (4 valley quadrants x species + distant non-shadow-casting rim)
   * instanced scenic forest with `frustumCulled = true` and computed bounding spheres!
   */
  private buildInstancedForest(scenicTrees: TreeInstance[]): void {
    const buckets = new Map<string, { species: TreeSpecies; castShadow: boolean; trees: TreeInstance[] }>();

    for (const t of scenicTrees) {
      const distFromValley = Math.hypot(t.x - 2, t.z + 4);
      const isOuterRim = distFromValley >= 104;
      let sector: string;
      let castShadow: boolean;
      if (t.species === 'snag') {
        sector = 'SNAG';
        castShadow = false;
      } else if (isOuterRim) {
        sector = t.x < 2 ? 'WRIM' : 'ERIM';
        castShadow = false;
      } else {
        sector = `${t.x < 2 ? 'W' : 'E'}${t.z < -8 ? 'N' : 'S'}`;
        castShadow = true;
      }
      const key = `${sector}_${t.species}`;
      let entry = buckets.get(key);
      if (!entry) {
        entry = { species: t.species, castShadow, trees: [] };
        buckets.set(key, entry);
      }
      entry.trees.push(t);
    }

    const dummy = new THREE.Object3D();

    for (const [key, entry] of buckets.entries()) {
      const groupTrees = entry.trees;
      if (groupTrees.length === 0) continue;
      const species = entry.species;
      const seed = hashStr(key) + 4041;

      const trunkBase = this.buildTrunkGeometry(species, seed, 'scenic');
      const branchBase = this.buildStructuralBranchesGeometry(species, seed);
      const trunkGeo = this.mergeGeometries([trunkBase, branchBase]);
      trunkBase.dispose();
      branchBase.dispose();
      ensureUv1(trunkGeo);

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
      if (species !== 'snag') {
        const canopyGeo = this.buildCanopyGeometry(species, seed + 77, 'scenic')!;
        const canopyMat = this.scenicFoliageMaterials.get(species)!;
        foliageMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, groupTrees.length);
        foliageMesh.castShadow = entry.castShadow;
        foliageMesh.receiveShadow = true;
        foliageMesh.customDepthMaterial = this.scenicDepthMaterials.get(species);
        foliageMesh.frustumCulled = true;
      }

      const matrices: THREE.Matrix4[] = [];
      const canopyMatrices: (THREE.Matrix4 | null)[] = [];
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
          // Lush, natural alpine conifer crown proportional to height (full feathery spruces & sculpted pines!)
          const crownScale = t.height * (t.species === 'pine' ? 1.04 : t.species === 'fir' ? 1.04 : 1.00);
          dummy.position.set(t.x, t.y, t.z);
          dummy.rotation.set(0, t.rotationY, 0);
          dummy.scale.set(crownScale, t.height, crownScale);
          dummy.updateMatrix();
          const canMat4 = dummy.matrix.clone();
          canopyMatrices.push(canMat4);
          foliageMesh.setMatrixAt(i, canMat4);
        } else {
          canopyMatrices.push(null);
        }
      }

      trunkMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.computeBoundingSphere();
      if (foliageMesh) {
        foliageMesh.instanceMatrix.needsUpdate = true;
        foliageMesh.computeBoundingSphere();
      }

      this.group.add(trunkMesh);
      if (foliageMesh) this.group.add(foliageMesh);

      this.scenicBatches.push({
        species,
        sectorKey: key,
        trunkMesh,
        foliageMesh,
        treeIds,
        matrices,
        canopyMatrices,
        castShadow: entry.castShadow,
      });
    }
  }

  /**
   * Builds shared-material instanced hero conifer pools with a single `aShudder` InstancedBufferAttribute
   * per species (replaces 26+ cloned materials & ~175 Draw Calls with 7 Draw Calls!).
   */
  private buildInstancedHeroForest(heroTrees: TreeInstance[]): void {
    // Pre-build unified hero stump pool & hero contact shadow pool (1 Draw Call each!)
    const { barkGeo, heartGeo } = this.buildSplinteredStumpGeometry(0.30);
    const stumpMerged = this.mergeGeometries([barkGeo, heartGeo]);
    barkGeo.dispose();
    heartGeo.dispose();
    ensureUv1(stumpMerged);

    this.heroStumpMesh = new THREE.InstancedMesh(stumpMerged, this.heroStumpMaterial!, this.heroStumpCapacity);
    this.heroStumpMesh.castShadow = false;
    this.heroStumpMesh.receiveShadow = true;
    this.heroStumpMesh.frustumCulled = false;
    for (let i = 0; i < this.heroStumpCapacity; i++) {
      this.heroStumpMesh.setMatrixAt(i, ZERO_MATRIX);
    }
    this.heroStumpMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.heroStumpMesh);

    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.sharedContactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.56,
    });
    this.ownedMaterials.push(shadowMat);
    this.heroShadowDiscMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, this.heroShadowCapacity);
    this.heroShadowDiscMesh.castShadow = false;
    this.heroShadowDiscMesh.receiveShadow = false;
    this.heroShadowDiscMesh.frustumCulled = false;
    for (let i = 0; i < this.heroShadowCapacity; i++) {
      this.heroShadowDiscMesh.setMatrixAt(i, ZERO_MATRIX);
    }
    this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
    this.group.add(this.heroShadowDiscMesh);

    // Group hero trees by species (spruce, pine, fir)
    const bySpecies: Record<LiveConiferSpecies, TreeInstance[]> = { spruce: [], pine: [], fir: [] };
    for (const t of heroTrees) {
      if (t.species === 'spruce' || t.species === 'pine' || t.species === 'fir') {
        bySpecies[t.species].push(t);
      }
    }

    const dummy = new THREE.Object3D();
    const shadowDummy = new THREE.Object3D();

    const speciesList: LiveConiferSpecies[] = ['spruce', 'pine', 'fir'];
    for (let si = 0; si < speciesList.length; si++) {
      const species = speciesList[si];
      const list = bySpecies[species];
      if (list.length === 0) continue;

      const capacity = list.length + 6; // +6 spare slots if scenic trees are dynamically chopped!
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

      for (let i = 0; i < capacity; i++) {
        trunkMesh.setMatrixAt(i, ZERO_MATRIX);
        foliageMesh.setMatrixAt(i, ZERO_MATRIX);
      }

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

      trunkMesh.instanceMatrix.needsUpdate = true;
      foliageMesh.instanceMatrix.needsUpdate = true;
      trunkMesh.computeBoundingSphere();
      foliageMesh.computeBoundingSphere();

      this.group.add(trunkMesh, foliageMesh);
      this.heroBatches.set(species, batch);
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
    const crownScale = tree.height * (tree.species === 'pine' ? 1.04 : tree.species === 'fir' ? 1.04 : 1.00);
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

    const stumpSlot = this.heroStumpUsed++;
    const shadowSlot = this.heroShadowUsed++;
    const shadowScale = Math.max(1.4, tree.radius * 5.6);
    if (this.heroShadowDiscMesh && shadowSlot < this.heroShadowCapacity) {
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
   * Subtle GPU drifting alpine snowflake flurries around Frostspire Summit (y > 22m, 1 Draw Call).
   */
  private buildSummitSnowflakes(): void {
    const count = 420;
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    const rng = createRng(770419);

    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rng() - 0.5) * 28;
      positions[i * 3 + 1] = (rng() - 0.5) * 12;
      positions[i * 3 + 2] = (rng() - 0.5) * 28;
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
   * Triggers shudder via `aShudder` on shared hero pool, and initiates a 2.6s parabolic fall when felled.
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

    // Ensure tree has a live hero pool slot (dynamically promote scenic tree if chopped directly!)
    if (!visual) {
      tree.health = Math.max(0, tree.health - 1);
      if (tree.species !== 'snag') {
        const heroSpecies: LiveConiferSpecies = tree.species;
        const batch = this.heroBatches.get(heroSpecies);
        if (batch && batch.usedSlots < batch.capacity) {
          const dummy = new THREE.Object3D();
          const shadowDummy = new THREE.Object3D();
          tree.isChoppable = true;
          visual = this.registerHeroTreeInBatch(batch, tree, dummy, shadowDummy, true);
          batch.trunkMesh.instanceMatrix.needsUpdate = true;
          batch.foliageMesh.instanceMatrix.needsUpdate = true;
          batch.trunkMesh.computeBoundingSphere();
          batch.foliageMesh.computeBoundingSphere();
          if (this.heroShadowDiscMesh) this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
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
      if (this.heroStumpMesh && visual.stumpSlot < this.heroStumpCapacity) {
        const stumpDummy = new THREE.Object3D();
        stumpDummy.position.set(tree.x, tree.y, tree.z);
        stumpDummy.rotation.set(0, tree.rotationY, 0);
        stumpDummy.scale.setScalar(Math.max(0.75, tree.scale));
        stumpDummy.updateMatrix();
        this.heroStumpMesh.setMatrixAt(visual.stumpSlot, stumpDummy.matrix);
        this.heroStumpMesh.instanceMatrix.needsUpdate = true;
      }
      // Hide ground contact shadow disc once falling
      if (this.heroShadowDiscMesh && visual.shadowSlot < this.heroShadowCapacity) {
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
    for (const batch of this.scenicBatches) {
      const idx = batch.treeIds.indexOf(id);
      if (idx !== -1) {
        batch.trunkMesh.setMatrixAt(idx, ZERO_MATRIX);
        batch.trunkMesh.instanceMatrix.needsUpdate = true;
        if (batch.foliageMesh) {
          batch.foliageMesh.setMatrixAt(idx, ZERO_MATRIX);
          batch.foliageMesh.instanceMatrix.needsUpdate = true;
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

  public update(dt: number, elapsed: number, atmo: AtmosphereState, playerPos?: Vec3): void {
    // Compute smooth physical night factor (0 = bright daylight, 1 = deep starry night)
    const nightFactor = atmo.isNight
      ? 1.0
      : atmo.sunElevation < 0.12
      ? Math.max(0, Math.min(1, 1.0 - Math.max(0, atmo.sunElevation) / 0.12))
      : 0.0;

    this.uniforms.uTime.value = elapsed;
    this.uniforms.uWindSpeed.value = atmo.windSpeed;
    this.uniforms.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
    this.uniforms.uSunDir.value
      .set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z)
      .normalize();
    this.uniforms.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    this.uniforms.uSunIntensity.value = atmo.sunIntensity;
    this.uniforms.uWetness.value = atmo.wetness;
    this.uniforms.uSnowLineY.value = atmo.isNight ? 21.5 : 22.8;
    this.uniforms.uSnowAmount.value =
      atmo.weather === 'storm' || atmo.rainIntensity > 0.7 ? 0.8 : atmo.isNight ? 0.62 : 0.48;
    this.uniforms.uNightFactor.value = nightFactor;

    const pPos = this.resolvePlayerPosition(playerPos);
    if (this.summitSnowPoints && pPos) {
      this.summitSnowPoints.visible = pPos.y > this.uniforms.uSnowLineY.value - 2.2;
    }

    // Update hero choppable trees (shudders via aShudder InstancedBufferAttribute + 2.6s parabolic timber fall)
    const dummy = new THREE.Object3D();
    const shudderDirtyBatches = new Set<HeroSpeciesBatch>();
    const matrixDirtyBatches = new Set<HeroSpeciesBatch>();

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

        // Compose exact parabolic fall matrix around tree base aligned with fallYaw
        dummy.position.set(tree.x, visual.baseY, tree.z);
        dummy.rotation.set(0, visual.fallYaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();

        const fallTransform = new THREE.Matrix4();
        const liftMat = new THREE.Matrix4().makeTranslation(0, liftY, 0);
        const rotMat = new THREE.Matrix4().makeRotationX(angle);
        const swayMat = new THREE.Matrix4().makeRotationZ(lateralSway);
        fallTransform.multiply(dummy.matrix).multiply(liftMat).multiply(rotMat).multiply(swayMat);

        const scaleT = new THREE.Matrix4().makeScale(
          visual.baseTrunkScale.x,
          visual.baseTrunkScale.y,
          visual.baseTrunkScale.z
        );
        batch.trunkMesh.setMatrixAt(visual.slot, new THREE.Matrix4().multiplyMatrices(fallTransform, scaleT));

        const scaleC = new THREE.Matrix4().makeScale(
          visual.baseCanopyScale.x,
          visual.baseCanopyScale.y,
          visual.baseCanopyScale.z
        );
        batch.foliageMesh.setMatrixAt(visual.slot, new THREE.Matrix4().multiplyMatrices(fallTransform, scaleC));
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

    // Restore scenic instanced forest matrices
    for (const batch of this.scenicBatches) {
      for (let i = 0; i < batch.matrices.length; i++) {
        batch.trunkMesh.setMatrixAt(i, batch.matrices[i]);
        if (batch.foliageMesh && batch.canopyMatrices[i]) {
          batch.foliageMesh.setMatrixAt(i, batch.canopyMatrices[i]!);
        }
      }
      batch.trunkMesh.instanceMatrix.needsUpdate = true;
      if (batch.foliageMesh) batch.foliageMesh.instanceMatrix.needsUpdate = true;
    }

    // Restore hero instanced pools, zero all shudders, hide all stumps, restore contact shadows
    const restoredHeroBatches = new Set<HeroSpeciesBatch>();
    const shadowDummy = new THREE.Object3D();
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
        if (this.heroStumpMesh && visual.stumpSlot < this.heroStumpCapacity) {
          this.heroStumpMesh.setMatrixAt(visual.stumpSlot, ZERO_MATRIX);
        }
        if (this.heroShadowDiscMesh && visual.shadowSlot < this.heroShadowCapacity) {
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

      if (this.heroStumpMesh && visual.stumpSlot < this.heroStumpCapacity) {
        this.heroStumpMesh.setMatrixAt(visual.stumpSlot, ZERO_MATRIX);
      }
      if (this.heroShadowDiscMesh && visual.shadowSlot < this.heroShadowCapacity) {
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
      b.trunkMesh.instanceMatrix.needsUpdate = true;
      b.foliageMesh.instanceMatrix.needsUpdate = true;
      b.aShudderAttr.needsUpdate = true;
    }
    if (this.heroStumpMesh) this.heroStumpMesh.instanceMatrix.needsUpdate = true;
    if (this.heroShadowDiscMesh) this.heroShadowDiscMesh.instanceMatrix.needsUpdate = true;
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
    this.summitSnowPoints = null;
    this.summitSnowMat = null;
  }
}
