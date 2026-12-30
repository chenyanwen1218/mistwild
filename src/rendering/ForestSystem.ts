import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  TreeInstance,
  Vec3,
  WORLD_CONFIG,
} from '../types/game';
import type { LoadedAssets } from '../assets/TextureLibrary';
import type { ITerrainSystem } from '../world/TerrainSystem';
import {
  ForestShaderUniforms,
  createConiferDepthMaterial,
  createConiferNeedleTexture,
  createForestShaderUniforms,
  patchConiferBarkMaterial,
  patchConiferFoliageMaterial,
} from './forestShaders';

type TreeSpecies = 'spruce' | 'pine' | 'fir' | 'snag';

interface HeroTreeVisual {
  id: string;
  instance: TreeInstance;
  pivot: THREE.Group; // positioned at (x, y, z), rotated Y toward fall direction
  body: THREE.Group; // rotated X during parabolic fall
  stump: THREE.Group; // revealed once falling/felled
  shadowDisc: THREE.Mesh;
  shudderUniform: { value: number };
  shudderTimer: number;
  shudderDirX: number;
  shudderDirZ: number;
  lastHealthSeen: number;
  baseY: number;
  slopeLift: number;
}

interface InstancedBatch {
  species: TreeSpecies;
  variant: number;
  trunkMesh: THREE.InstancedMesh;
  foliageMesh: THREE.InstancedMesh | null;
  treeIds: string[];
  matrices: THREE.Matrix4[];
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

export class ForestSystem {
  public group: THREE.Group;
  public trees: TreeInstance[] = [];

  private terrain: ITerrainSystem | null = null;
  private assets: LoadedAssets | null = null;
  private uniforms: ForestShaderUniforms = createForestShaderUniforms();

  private instancedBatches: InstancedBatch[] = [];
  private heroVisuals = new Map<string, HeroTreeVisual>();
  private initialTreeSnapshots: TreeInstance[] = [];

  // Cached shared geometries & materials
  private sharedNeedleTextures: Record<'spruce' | 'pine' | 'fir', { albedo: THREE.Texture; normal: THREE.Texture; roughness: THREE.Texture }> | null = null;
  private sharedContactShadowTex: THREE.Texture | null = null;
  private trunkMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private foliageMaterials = new Map<string, THREE.MeshStandardMaterial>();
  private depthMaterials = new Map<string, THREE.MeshDepthMaterial>();
  private snagMaterial: THREE.MeshStandardMaterial | null = null;
  private stumpBarkMaterial: THREE.MeshStandardMaterial | null = null;
  private stumpHeartwoodMaterial: THREE.MeshStandardMaterial | null = null;
  private stumpMossMaterial: THREE.MeshStandardMaterial | null = null;
  private heroTreeCounter = 0;
  private fallbackShadowTex: THREE.Texture | null = null;

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'ForestSystem';
  }

  public init(terrain: ITerrainSystem, assets: LoadedAssets): void {
    this.terrain = terrain;
    this.assets = assets;
    this.clearSceneObjects();

    this.trees = [];
    this.instancedBatches = [];
    this.heroVisuals.clear();
    this.initialTreeSnapshots = [];
    this.heroTreeCounter = 0;

    this.sharedContactShadowTex = assets.contactShadow || this.createFallbackContactShadow();

    // Create rich species-specific conifer needle-cluster textures
    this.sharedNeedleTextures = {
      spruce: createConiferNeedleTexture('spruce'),
      pine: createConiferNeedleTexture('pine'),
      fir: createConiferNeedleTexture('fir'),
    };

    // Build shared PBR materials with custom wind, SSS, wetness & snowline shaders
    this.buildSharedMaterials(assets);

    // Generate scenic instanced forest (~250 trees) + ~30 choppable hero conifers
    const rng = createRng(20260412);
    const scenicTrees = this.populateScenicForest(terrain, rng);
    const heroTrees = this.populateHeroChoppableTrees(terrain, rng);

    // Combine into public trees array (hero trees first so players/physics/survival find them immediately)
    this.trees.push(...heroTrees, ...scenicTrees);
    this.initialTreeSnapshots = this.trees.map((t) => ({ ...t }));

    // Build instanced meshes for scenic trees (4 species x 2 variants)
    this.buildInstancedForest(scenicTrees);

    // Scatter photoscanned forest-floor heritage props (mossy stumps & fallen dead logs) when available
    this.scatterForestFloorHeritageProps(terrain, assets, rng);

    // Build individual articulated visuals for the 30 choppable hero conifers
    for (const hero of heroTrees) {
      this.createHeroTreeVisual(hero);
    }
  }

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

    if (stumpModel) {
      let placed = 0;
      for (let i = 0; i < 90 && placed < 16; i++) {
        const x = (rng() - 0.5) * 170;
        const z = (rng() - 0.5) * 150 - 10;
        if (this.blocksSpawnVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.05);
        if (!site.valid) continue;
        const stump = stumpModel.clone(true);
        const sc = 0.75 + rng() * 0.55;
        stump.scale.setScalar(sc);
        stump.position.set(x, site.y - 0.05, z);
        stump.rotation.y = rng() * Math.PI * 2;
        propGroup.add(stump);
        placed++;
      }
    }

    if (deadLogModel) {
      let placed = 0;
      for (let i = 0; i < 90 && placed < 12; i++) {
        const x = (rng() - 0.5) * 160;
        const z = (rng() - 0.5) * 140 - 12;
        if (this.blocksSpawnVista(x, z)) continue;
        const site = this.isValidTreeSite(x, z, terrain, 0.02);
        if (!site.valid) continue;
        const log = deadLogModel.clone(true);
        const sc = 0.78 + rng() * 0.45;
        log.scale.setScalar(sc);
        log.position.set(x, site.y - 0.06, z);
        log.rotation.y = rng() * Math.PI * 2;
        propGroup.add(log);
        placed++;
      }
    }

    if (propGroup.children.length > 0) {
      this.group.add(propGroup);
    }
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

    // 1. Bark trunk material (photo-scanned / procedural PBR bark + mossy base + wetness/snow)
    const trunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x8e735c),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.65, 1.65),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.94,
      aoMap: bark?.ao ?? null,
      aoMapIntensity: 0.95,
      vertexColors: true,
    });
    patchConiferBarkMaterial(trunkMat, this.uniforms);
    this.trunkMaterials.set('living', trunkMat);

    // Scots Pine iconic warm reddish-cinnamon fissured upper bark
    const pineTrunkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xa87154),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.75, 1.75),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.92,
      aoMap: bark?.ao ?? null,
      aoMapIntensity: 0.9,
      vertexColors: true,
    });
    patchConiferBarkMaterial(pineTrunkMat, this.uniforms);
    this.trunkMaterials.set('pine', pineTrunkMat);

    // Weathered silvery-grey dead snag trunk material
    this.snagMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x9b9388),
      map: bark?.albedo ?? null,
      normalMap: bark?.normal ?? null,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.96,
      vertexColors: true,
    });
    patchConiferBarkMaterial(this.snagMaterial, this.uniforms);

    // Stump materials (bark exterior, pale splintered fresh wood heartwood, moss rim)
    this.stumpBarkMaterial = trunkMat;
    this.stumpHeartwoodMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc9a476),
      map: wood?.albedo ?? null,
      normalMap: wood?.normal ?? null,
      roughness: 0.86,
    });
    this.stumpMossMaterial = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x3f5832),
      roughness: 0.95,
    });

    // 2. Conifer needle foliage PBR materials (Spruce, Pine, Fir — luminous natural alpine greens!)
    const speciesConfig: Array<{ key: 'spruce' | 'pine' | 'fir'; color: number; roughness: number; sway: number; tint: number }> = [
      { key: 'spruce', color: 0xeef6ec, roughness: 0.74, sway: 0.95, tint: 0.14 },
      { key: 'pine', color: 0xf4f6e4, roughness: 0.7, sway: 1.15, tint: 0.15 },
      { key: 'fir', color: 0xe4f2ec, roughness: 0.76, sway: 0.85, tint: 0.13 },
    ];

    for (const cfg of speciesConfig) {
      const tex = this.sharedNeedleTextures![cfg.key];
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(cfg.color),
        map: tex.albedo,
        normalMap: tex.normal,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: tex.roughness,
        roughness: cfg.roughness,
        metalness: 0.0,
        alphaTest: 0.26,
        side: THREE.DoubleSide,
        vertexColors: true,
      });
      patchConiferFoliageMaterial(mat, this.uniforms, {
        swayMultiplier: cfg.sway,
        tintStrength: cfg.tint,
      });
      this.foliageMaterials.set(cfg.key, mat);

      const depthMat = createConiferDepthMaterial(tex.albedo, 0.26, this.uniforms, cfg.sway);
      this.depthMaterials.set(cfg.key, depthMat);
    }
  }

  /**
   * Guarantees the iconic Spawn Overlook Vista to Mirrorwater Tarn & Frostspire Summit
   * remains 100% unobstructed, and respects lake, creek, landmark clearings, and alpine treeline.
   */
  private blocksSpawnVista(x: number, z: number): boolean {
    const sx = WORLD_CONFIG.SPAWN_POS.x; // -14
    const sz = WORLD_CONFIG.SPAWN_POS.z; // 38

    // Immediate spawn bluff clearing (including title camera orbit)
    const distSpawn = Math.hypot(x - sx, z - sz);
    if (distSpawn < 15.0) return true;

    // Keep Trailhead Overlook Cairn clearing open
    const cairn = DEFAULT_LANDMARKS[0].position;
    if (Math.hypot(x - cairn.x, z - cairn.z) < 10.5) return true;

    // Wide, breathtaking unobstructed sightline bowl from Spawn (-14, 38) across Mirrorwater Tarn (26, -18),
    // northern alpine ridge (8, -24) and Frostspire Summit (-64, -78)!
    if (z < sz + 4 && z > -46) {
      const dz = sz - z; // positive going north from spawn
      if (dz > -4 && dz < 86) {
        // Left edge of vista cone: line from spawn (-14, 38) to Frostspire slope (-36, -34)
        const leftEdgeX = sx - dz * 0.42 - 4.0;
        // Right edge of vista cone: line from spawn (-14, 38) to east shore of Mirrorwater Tarn (36, -12)
        const rightEdgeX = sx + dz * 0.88 + 8.0;
        if (x > leftEdgeX && x < rightEdgeX) {
          return true;
        }
      }
    }

    // Clear Mirrorwater Tarn shoreline vista edge (prevent tall trees right on the front viewing bank)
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

  private isValidTreeSite(x: number, z: number, terrain: ITerrainSystem, minWaterDepth = 0.14): { valid: boolean; y: number } {
    if (!terrain.isInsideBounds(x, z)) return { valid: false, y: 0 };

    const y = terrain.getHeight(x, z);
    if (!Number.isFinite(y)) return { valid: false, y: 0 };

    // Keep alpine treeline below Frostspire Summit snow peak (above ~25.5m rock & snow take over)
    if (y > 25.5 || y < 0.35) return { valid: false, y };

    // Keep out of Mirrorwater Tarn lake & creek channel
    const waterDepth = terrain.getWaterDepth(x, z);
    if (waterDepth > minWaterDepth) return { valid: false, y };

    // Steep granite cliffs stay bare rock
    const slope = terrain.getSlope(x, z);
    if (slope > 0.72) return { valid: false, y };

    // Respect landmark clearings (Surveyor Camp, Standing Stones, Summit Beacon, Cairn)
    for (const lm of DEFAULT_LANDMARKS) {
      const clearR = lm.id === 'standing_stones' ? 9.5 : lm.id === 'surveyor_ruin' ? 10.5 : lm.id === 'frostspire_summit' ? 14 : 8.5;
      if (Math.hypot(x - lm.position.x, z - lm.position.z) < clearR) {
        return { valid: false, y };
      }
    }

    return { valid: true, y };
  }

  private populateScenicForest(terrain: ITerrainSystem, rng: () => number): TreeInstance[] {
    const list: TreeInstance[] = [];
    const targetCount = 252;
    const minDistSq = 4.4 * 4.4;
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

    // Organic forest grove anchors framing the 440m x 440m alpine valley
    const groves: Array<{ cx: number; cz: number; rx: number; rz: number; count: number; speciesBias: TreeSpecies }> = [
      // Western Mountain Fir & Spruce Woods around Standing Stones
      { cx: -82, cz: 18, rx: 54, rz: 62, count: 46, speciesBias: 'fir' },
      { cx: -92, cz: -32, rx: 52, rz: 58, count: 44, speciesBias: 'spruce' },
      // Eastern Scots Pine Ridge & terrace above Surveyor Camp
      { cx: 84, cz: -18, rx: 54, rz: 65, count: 48, speciesBias: 'pine' },
      { cx: 72, cz: 44, rx: 48, rz: 48, count: 36, speciesBias: 'pine' },
      // Northern Ridge slopes framing Mirrorwater Tarn & creek gorge (below snowline)
      { cx: 12, cz: -88, rx: 62, rz: 48, count: 42, speciesBias: 'spruce' },
      { cx: -32, cz: -68, rx: 42, rz: 44, count: 30, speciesBias: 'fir' },
      // Southern overlook flanking woods (left & right of Spawn Vista — framing without blocking!)
      { cx: -46, cz: 58, rx: 34, rz: 30, count: 18, speciesBias: 'spruce' },
      { cx: 26, cz: 66, rx: 32, rz: 28, count: 16, speciesBias: 'pine' },
      // Far outer valley wilderness rim for 360-degree immersion
      { cx: -110, cz: 92, rx: 58, rz: 46, count: 14, speciesBias: 'fir' },
      { cx: 106, cz: -88, rx: 56, rz: 46, count: 14, speciesBias: 'spruce' },
    ];

    const pickSpecies = (bias: TreeSpecies, y: number): TreeSpecies => {
      const r = rng();
      if (y > 18.5 && r < 0.28) return 'snag'; // Weathered snags near upper alpine timberline
      if (bias === 'spruce') return r < 0.64 ? 'spruce' : r < 0.82 ? 'fir' : r < 0.94 ? 'pine' : 'snag';
      if (bias === 'pine') return r < 0.62 ? 'pine' : r < 0.84 ? 'spruce' : r < 0.95 ? 'fir' : 'snag';
      return r < 0.62 ? 'fir' : r < 0.82 ? 'spruce' : r < 0.94 ? 'pine' : 'snag';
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
        const site = this.isValidTreeSite(x, z, terrain);
        if (!site.valid) continue;
        if (!canPlace(x, z)) continue;

        record(x, z);
        placedInGrove++;

        const species = pickSpecies(g.speciesBias, site.y);
        const scale = 0.82 + rng() * 0.58;
        const baseHeight = species === 'pine' ? 14.5 : species === 'spruce' ? 13.8 : species === 'fir' ? 12.2 : 9.2;
        const baseRadius = species === 'pine' ? 0.36 : species === 'spruce' ? 0.34 : species === 'fir' ? 0.38 : 0.28;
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
   * Places ~30 individually choppable hero pines, spruces & firs along the playable valley floor:
   * reachable from spawn, clearly visible framing the meadow/lake sides without blocking the Tarn vista.
   */
  private populateHeroChoppableTrees(terrain: ITerrainSystem, rng: () => number): TreeInstance[] {
    const list: TreeInstance[] = [];
    // Carefully composed valley-floor & overlook-flanking hero conifer sites
    const curatedSites: Array<{ x: number; z: number; species: TreeSpecies; scale: number }> = [
      // Near-spawn flank pines & spruces (immediately discoverable & choppable, framing vista!)
      { x: -24.5, z: 32.0, species: 'spruce', scale: 1.04 },
      { x: -26.5, z: 24.5, species: 'pine', scale: 1.1 },
      { x: -23.5, z: 16.0, species: 'fir', scale: 0.98 },
      { x: -30.0, z: 12.0, species: 'spruce', scale: 1.02 },
      { x: 4.5, z: 35.0, species: 'pine', scale: 1.08 },
      { x: 10.5, z: 31.5, species: 'spruce', scale: 0.98 },
      { x: 14.5, z: 26.5, species: 'pine', scale: 1.05 },
      { x: 18.0, z: 32.5, species: 'fir', scale: 0.94 },

      // Southern meadow & far lakeside flanks (keeping central Tarn vista 100% OPEN!)
      { x: -22.5, z: 19.5, species: 'pine', scale: 1.04 },
      { x: -28.0, z: 9.0, species: 'spruce', scale: 0.96 },
      { x: -26.5, z: 0.5, species: 'fir', scale: 1.02 },
      { x: -21.5, z: -9.5, species: 'pine', scale: 1.06 },
      { x: 27.5, z: 22.5, species: 'pine', scale: 1.0 },
      { x: 35.0, z: 19.0, species: 'spruce', scale: 0.96 },
      { x: 43.5, z: 12.5, species: 'pine', scale: 1.12 },
      { x: 48.5, z: 3.5, species: 'pine', scale: 1.04 },

      // Western valley woods edge
      { x: -32.0, z: 4.0, species: 'fir', scale: 1.06 },
      { x: -35.0, z: -5.0, species: 'spruce', scale: 1.0 },
      { x: -30.5, z: -14.0, species: 'fir', scale: 1.08 },
      { x: -37.5, z: -22.0, species: 'spruce', scale: 1.04 },
      { x: -41.0, z: -9.0, species: 'pine', scale: 1.05 },

      // Eastern lakeside & Surveyor Camp perimeter
      { x: 54.0, z: -12.0, species: 'pine', scale: 1.12 },
      { x: 55.5, z: -26.0, species: 'spruce', scale: 1.02 },
      { x: 47.0, z: -34.0, species: 'pine', scale: 1.08 },
      { x: 22.0, z: -42.5, species: 'spruce', scale: 0.98 },
      { x: 10.0, z: -46.5, species: 'fir', scale: 1.04 },

      // Northern creek & Frostspire lower trail
      { x: -16.0, z: -38.0, species: 'spruce', scale: 1.0 },
      { x: -24.0, z: -46.0, species: 'fir', scale: 0.96 },
      { x: -34.0, z: -52.0, species: 'spruce', scale: 0.94 },
      { x: -45.0, z: -42.0, species: 'pine', scale: 0.98 },
      { x: 2.0, z: -52.0, species: 'pine', scale: 1.06 },
    ];

    for (let i = 0; i < curatedSites.length; i++) {
      const s = curatedSites[i];
      // Jitter slightly and ensure dry land
      let px = s.x + (rng() - 0.5) * 1.4;
      let pz = s.z + (rng() - 0.5) * 1.4;
      let site = this.isValidTreeSite(px, pz, terrain, 0.05);
      if (!site.valid) {
        // Nudge slightly away from water if needed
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

      const baseHeight = s.species === 'pine' ? 14.2 : s.species === 'spruce' ? 13.4 : 11.8;
      const baseRadius = s.species === 'pine' ? 0.36 : s.species === 'spruce' ? 0.35 : 0.39;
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
  // PHOTOREALISTIC CONIFER GEOMETRY BUILDERS (Trunk + Layered Drooping Boughs)
  // ===========================================================================

  private buildTrunkGeometry(species: TreeSpecies, seed: number, detail: 'hero' | 'scenic'): THREE.BufferGeometry {
    const rng = createRng(seed);
    const height = 1.0; // Normalized 0..1 height, scaled by (radius, treeHeight, radius)
    const radialSegs = detail === 'hero' ? 10 : 7;
    const heightSegs = detail === 'hero' ? 10 : 7;

    // Scots Pine & Dead Snag have slightly thicker sculpted trunks and subtle natural crook
    const isSnag = species === 'snag';
    const isPine = species === 'pine';
    const crookX = (rng() - 0.5) * (isSnag ? 0.16 : isPine ? 0.06 : 0.04);
    const crookZ = (rng() - 0.5) * (isSnag ? 0.16 : isPine ? 0.06 : 0.04);

    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const ringCount = heightSegs + 1;
    const vertCountPerRing = radialSegs + 1;

    for (let iy = 0; iy <= heightSegs; iy++) {
      const t = iy / heightSegs;
      const y = t * height;

      // Flared root buttress at base + organic taper
      let rad: number;
      if (isSnag) {
        rad = t < 0.12 ? 1.0 + (0.12 - t) * 4.5 : Math.max(0.08, 1.0 - Math.pow(t, 0.85) * 0.78);
        if (t > 0.86) rad *= 0.62 + Math.sin(iy * 2.1) * 0.25; // jagged broken snag crown
      } else if (isPine) {
        rad = t < 0.1 ? 1.0 + (0.1 - t) * 3.8 : Math.max(0.14, 1.0 - Math.pow(t, 1.05) * 0.82);
      } else {
        rad = t < 0.1 ? 1.0 + (0.1 - t) * 4.2 : Math.max(0.08, 1.0 - Math.pow(t, 0.78) * 0.92);
      }

      const bendFactor = t * t;
      const cx = crookX * bendFactor;
      const cz = crookZ * bendFactor;

      // Mossy green-brown darkening near trunk root base
      const mossStrength = Math.max(0, 1 - t * 5.2);
      const shade = 0.72 + t * 0.28;
      const rCol = shade * (1 - mossStrength * 0.44);
      const gCol = shade * (1 - mossStrength * 0.18);
      const bCol = shade * (1 - mossStrength * 0.48);

      for (let ix = 0; ix <= radialSegs; ix++) {
        const u = ix / radialSegs;
        const angle = u * Math.PI * 2;

        // Gnarled buttress lobes near base & vertical bark ridges
        const buttress = t < 0.16 ? (1 - t / 0.16) * 0.36 * (0.5 + 0.5 * Math.cos(angle * 4 + seed)) : 0;
        const barkRidge = 1.0 + Math.sin(angle * 5 + iy * 0.9 + seed) * 0.07;
        const finalRad = rad * barkRidge + buttress;

        const px = cx + Math.cos(angle) * finalRad;
        const pz = cz + Math.sin(angle) * finalRad;
        const nx = Math.cos(angle);
        const nz = Math.sin(angle);

        positions.push(px, y, pz);
        normals.push(nx, 0.12 * (1 - t), nz);
        // Bark tiling: crisp vertical pine/spruce bark texture
        uvs.push(u * 1.1, t * 6.2);
        colors.push(rCol, gCol, bCol);
      }
    }

    for (let iy = 0; iy < heightSegs; iy++) {
      for (let ix = 0; ix < radialSegs; ix++) {
        const a = iy * vertCountPerRing + ix;
        const b = a + 1;
        const c = (iy + 1) * vertCountPerRing + ix;
        const d = c + 1;
        indices.push(a, c, b);
        indices.push(b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds a lush multi-layered drooping conifer bough-skirt geometry in normalized space
   * (y in 0..1, crown radius scaled cleanly when instanced/scaled by tree height).
   * Each bough is a 3D arched drooping branch with intersecting needle fronds so silhouettes
   * look authentically feathery from every angle, NEVER geometric cones!
   */
  private buildCanopyGeometry(
    species: 'spruce' | 'pine' | 'fir' | 'snag',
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
    const indices: number[] = [];

    // Curved 2-segment drooping conifer frond ribbon (6 vertices, 4 triangles)
    const addDroopingBough = (
      ox: number,
      oy: number,
      oz: number,
      azimuth: number,
      length: number,
      width: number,
      droop: number,
      archUp: number,
      rollTilt: number,
      swayBase: number,
      phase: number,
      innerShade: number,
      outerShade: number,
      frondPitchExtra = 0
    ) => {
      const ca = Math.cos(azimuth);
      const sa = Math.sin(azimuth);
      const px = -sa;
      const pz = ca;

      const tiltSin = Math.sin(rollTilt);
      const tiltCos = Math.cos(rollTilt);
      const nx = ca * 0.28 - px * tiltSin * 0.62;
      const ny = tiltCos * 0.86 + frondPitchExtra;
      const nz = sa * 0.28 - pz * tiltSin * 0.62;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      const nnx = nx / nLen;
      const nny = ny / nLen;
      const nnz = nz / nLen;

      const y0 = oy;
      const y1 = oy + archUp - droop * 0.14;
      const y2 = oy + archUp * 0.2 - droop;

      const r0 = 0.0;
      const r1 = length * 0.54;
      const r2 = length;

      const w0 = width * 0.86;
      const w1 = width * 1.0;
      const w2 = width * 0.74;

      const baseIdx = positions.length / 3;

      const pts: Array<[number, number, number, number, number, number, number, number, number, number]> = [
        [ox + ca * r0 - px * w0, y0 - Math.abs(w0) * 0.08, oz + sa * r0 - pz * w0, 0, 0, swayBase * 0.78, innerShade * 0.96, innerShade, innerShade * 0.95, 0.85],
        [ox + ca * r0 + px * w0, y0 + Math.abs(w0) * 0.08, oz + sa * r0 + pz * w0, 1, 0, swayBase * 0.78, innerShade * 0.96, innerShade, innerShade * 0.95, 0.85],
        [ox + ca * r1 - px * w1, y1 - Math.abs(w1) * 0.14, oz + sa * r1 - pz * w1, 0, 0.52, swayBase * 0.9, (innerShade + outerShade) * 0.48, (innerShade + outerShade) * 0.5, (innerShade + outerShade) * 0.47, 0.42],
        [ox + ca * r1 + px * w1, y1 + Math.abs(w1) * 0.14, oz + sa * r1 + pz * w1, 1, 0.52, swayBase * 0.9, (innerShade + outerShade) * 0.48, (innerShade + outerShade) * 0.5, (innerShade + outerShade) * 0.47, 0.42],
        [ox + ca * r2 - px * w2, y2 - Math.abs(w2) * 0.06, oz + sa * r2 - pz * w2, 0, 1.0, swayBase * 1.12, outerShade * 0.98, outerShade, outerShade * 0.96, 0.05],
        [ox + ca * r2 + px * w2, y2 + Math.abs(w2) * 0.06, oz + sa * r2 + pz * w2, 1, 1.0, swayBase * 1.12, outerShade * 0.98, outerShade, outerShade * 0.96, 0.05],
      ];

      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(nnx, nny, nnz);
        uvs.push(p[3], p[4]);
        colors.push(p[6], p[7], p[8]);
        swayArr.push(p[5], phase + p[9] * 0.35);
      }

      indices.push(baseIdx, baseIdx + 1, baseIdx + 2);
      indices.push(baseIdx + 1, baseIdx + 3, baseIdx + 2);
      indices.push(baseIdx + 2, baseIdx + 3, baseIdx + 4);
      indices.push(baseIdx + 3, baseIdx + 5, baseIdx + 4);
    };

    if (species === 'spruce' || species === 'fir') {
      const isFir = species === 'fir';
      const tierCount = detail === 'hero' ? (isFir ? 13 : 14) : (isFir ? 10 : 11);
      const yStart = isFir ? 0.14 : 0.18;
      const yEnd = 0.985;
      const maxCrownR = isFir ? 0.25 : 0.215;

      const crookX = (rng() - 0.5) * 0.032;
      const crookZ = (rng() - 0.5) * 0.032;

      for (let t = 0; t < tierCount; t++) {
        const frac = t / (tierCount - 1);
        const y = yStart + frac * (yEnd - yStart);

        // Graceful natural alpine conifer silhouette (fuller mid-skirt, gentle organic taper)
        const envelope = isFir
          ? Math.pow(1.0 - frac * 0.91, 0.84) * (0.94 + Math.sin(frac * Math.PI) * 0.16)
          : Math.pow(1.0 - frac * 0.95, 0.92) * (0.92 + Math.sin(frac * Math.PI) * 0.15);

        const whorlR = Math.max(0.025, maxCrownR * envelope * (0.9 + rng() * 0.22));
        const boughsInWhorl = detail === 'hero' ? (frac < 0.78 ? 7 : 5) : (frac < 0.8 ? 6 : 4);
        const azOffset = t * 2.39996 + rng() * 0.42;

        const cx = crookX * y * y;
        const cz = crookZ * y * y;
        const innerShade = 0.78 + frac * 0.16;
        const outerShade = 1.02 + frac * 0.14;
        const swayBase = 0.2 + frac * 0.74;

        for (let b = 0; b < boughsInWhorl; b++) {
          const az = azOffset + (b / boughsInWhorl) * Math.PI * 2 + (rng() - 0.5) * 0.22;
          const bLen = whorlR * (0.86 + rng() * 0.26);
          const bWidth = bLen * (isFir ? 0.5 : 0.46);
          // Natural gentle evergreen drape (NOT harsh pointy downward spikes!)
          const droop = bLen * (isFir ? 0.14 + rng() * 0.14 : 0.22 + rng() * 0.16);
          const archUp = bLen * (isFir ? 0.16 : 0.12);
          const phase = az * 1.7 + y * 4.5 + seed * 0.1;

          // Primary lush horizontal-drooping bough drape
          addDroopingBough(
            cx,
            y + (rng() - 0.5) * 0.022,
            cz,
            az,
            bLen,
            bWidth,
            droop,
            archUp,
            (rng() - 0.5) * 0.24,
            swayBase,
            phase,
            innerShade,
            outerShade
          );

          // Soft angled underside filler frond giving rich 3D conifer body from eye level
          addDroopingBough(
            cx + Math.cos(az) * bLen * 0.14,
            y - 0.014,
            cz + Math.sin(az) * bLen * 0.14,
            az + 0.32,
            bLen * 0.84,
            bWidth * 0.92,
            droop * 1.15,
            archUp * 0.45,
            0.36 + (rng() - 0.5) * 0.16,
            swayBase * 0.9,
            phase + 1.3,
            innerShade * 0.94,
            outerShade * 0.98,
            0.12
          );
        }
      }

      // Delicate lush leader crown spire at apex
      for (let s = 0; s < 4; s++) {
        const az = (s / 4) * Math.PI * 2;
        addDroopingBough(
          0,
          0.985,
          0,
          az,
          0.052,
          0.036,
          -0.03,
          0.012,
          0.22,
          1.08,
          s * 1.5,
          0.96,
          1.16,
          0.18
        );
      }
    } else if (species === 'pine') {
      // Iconic alpine Scots Pine: tall cinnamon-brown lower trunk crowned by multiple asymmetrical,
      // airy sunlit pine-needle cloud tufts with blue sky filtering cleanly between limbs!
      const crookX = (rng() - 0.5) * 0.055;
      const crookZ = (rng() - 0.5) * 0.055;

      // 6 distinct airy crown clusters (irregular sculpted highland pine silhouette, NEVER a solid mushroom!)
      const tuftCount = detail === 'hero' ? 7 : 5;
      const tufts: Array<{ ox: number; oy: number; oz: number; rad: number; azBase: number }> = [];
      for (let k = 0; k < tuftCount; k++) {
        const frac = k / Math.max(1, tuftCount - 1);
        const oy = 0.56 + frac * 0.39 + (rng() - 0.5) * 0.05;
        const radFromTrunk = k === tuftCount - 1 ? 0.02 : 0.055 + (1 - frac) * 0.085 + rng() * 0.045;
        const az = k * 2.39996 + rng() * 0.55;
        const cx = crookX * oy * oy + Math.cos(az) * radFromTrunk;
        const cz = crookZ * oy * oy + Math.sin(az) * radFromTrunk;
        const tuftRad = (k === tuftCount - 1 ? 0.13 : 0.16 + (1 - Math.abs(frac - 0.35)) * 0.085) * (0.88 + rng() * 0.26);
        tufts.push({ ox: cx, oy, oz: cz, rad: tuftRad, azBase: az });
      }

      for (let ti = 0; ti < tufts.length; ti++) {
        const tf = tufts[ti];
        const sprays = detail === 'hero' ? 6 : 5;
        for (let b = 0; b < sprays; b++) {
          const az = tf.azBase + (b / sprays) * Math.PI * 2 + (rng() - 0.5) * 0.35;
          const bLen = tf.rad * (0.78 + rng() * 0.38);
          const bWidth = bLen * 0.44;
          const droop = bLen * (0.08 + rng() * 0.16);
          const archUp = bLen * (0.18 + rng() * 0.14);
          const phase = az * 2.1 + tf.oy * 5.2 + ti;

          // Airy outward arching pine-needle spray
          addDroopingBough(
            tf.ox,
            tf.oy + (rng() - 0.5) * 0.024,
            tf.oz,
            az,
            bLen,
            bWidth,
            droop,
            archUp,
            (rng() - 0.5) * 0.22,
            0.65 + tf.oy * 0.45,
            phase,
            0.82,
            1.08
          );
          // Angled upper-needle tuft for sculpted 3D pine cloud volume
          if (b % 2 === 0 || detail === 'hero') {
            addDroopingBough(
              tf.ox + Math.cos(az) * bLen * 0.25,
              tf.oy + 0.02,
              tf.oz + Math.sin(az) * bLen * 0.25,
              az + 0.55,
              bLen * 0.74,
              bWidth * 0.82,
              droop * 0.4,
              archUp * 1.25,
              0.42,
              0.7 + tf.oy * 0.42,
              phase + 1.7,
              0.9,
              1.14,
              0.22
            );
          }
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(swayArr, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds gnarled weathered bare side branches for Dead Snag and lower trunk branch stubs for Scots Pine.
   */
  private buildBranchStubsGeometry(species: TreeSpecies, seed: number): THREE.BufferGeometry {
    const rng = createRng(seed + 991);
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];

    const branchCount = species === 'snag' ? 9 : 5;
    const yMin = species === 'snag' ? 0.26 : 0.24;
    const yMax = species === 'snag' ? 0.88 : 0.52;
    const baseRad = species === 'snag' ? 0.14 : 0.22;

    for (let i = 0; i < branchCount; i++) {
      const t = i / Math.max(1, branchCount - 1);
      const y = yMin + t * (yMax - yMin) + (rng() - 0.5) * 0.04;
      const az = i * 2.39996 + rng() * 0.6;
      const len = (species === 'snag' ? 0.16 : 0.1) * (0.65 + rng() * 0.7);
      const tiltY = (rng() - 0.35) * 0.14;
      const r0 = baseRad * (0.35 - t * 0.14);
      const r1 = r0 * 0.32;

      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const px = -sa;
      const pz = ca;

      const x0 = ca * baseRad * (1.0 - t * 0.5);
      const z0 = sa * baseRad * (1.0 - t * 0.5);
      const x1 = x0 + ca * len;
      const y1 = y + tiltY;
      const z1 = z0 + sa * len;

      const b = positions.length / 3;
      // 2-sided tapered twig box (4 verts)
      const pts = [
        [x0 - px * r0, y - r0 * 0.5, z0 - pz * r0],
        [x0 + px * r0, y + r0 * 0.5, z0 + pz * r0],
        [x1 - px * r1, y1 - r1 * 0.5, z1 - pz * r1],
        [x1 + px * r1, y1 + r1 * 0.5, z1 + pz * r1],
        // Vertical thickness
        [x0 - px * r0, y + r0 * 0.8, z0 - pz * r0],
        [x0 + px * r0, y - r0 * 0.3, z0 + pz * r0],
        [x1 - px * r1, y1 + r1 * 0.6, z1 - pz * r1],
        [x1 + px * r1, y1 - r1 * 0.2, z1 + pz * r1],
      ];
      for (let k = 0; k < pts.length; k++) {
        positions.push(pts[k][0], pts[k][1], pts[k][2]);
        normals.push(k % 2 === 0 ? px : -px, 0.3, k % 2 === 0 ? pz : -pz);
        uvs.push(k % 2, k < 4 ? 0 : 1);
        const sh = 0.62 + (k >= 4 ? 0.1 : 0);
        colors.push(sh, sh * 0.95, sh * 0.9);
      }
      indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      indices.push(b + 4, b + 6, b + 5, b + 5, b + 6, b + 7);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildSplinteredStumpGeometry(radius: number): { barkGeo: THREE.BufferGeometry; heartGeo: THREE.BufferGeometry } {
    // Jagged splintered timber stump (~0.42m tall) with vertical split wood shards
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

        // Fresh splintered pale wood heartwood cap + vertical spikes
        const aNext = ((i + 1) / sides) * Math.PI * 2;
        const shardHNext = stumpH + ((i + 1) % 2 === 0 ? 0.14 : -0.04) * (0.6 + Math.sin((i + 1) * 2.7) * 0.4);
        const idx = heartPositions.length / 3;
        heartPositions.push(0, stumpH * 0.85, 0);
        heartPositions.push(ca * rTop * 0.98, shardH, sa * rTop * 0.98);
        heartPositions.push(Math.cos(aNext) * rTop * 0.98, shardHNext, Math.sin(aNext) * rTop * 0.98);
        heartNormals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        heartUvs.push(0.5, 0.5, 0.5 + ca * 0.45, 0.5 + sa * 0.45, 0.5 + Math.cos(aNext) * 0.45, 0.5 + Math.sin(aNext) * 0.45);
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
    heartGeo.setIndex(heartIndices);
    heartGeo.computeVertexNormals();

    return { barkGeo, heartGeo };
  }

  private buildInstancedForest(scenicTrees: TreeInstance[]): void {
    // Group scenic trees by species + variant (0 or 1) for natural silhouette diversity with minimal draw calls
    const buckets = new Map<string, TreeInstance[]>();
    for (const t of scenicTrees) {
      const variant = hashStr(t.id) % 2;
      const key = `${t.species}_${variant}`;
      let arr = buckets.get(key);
      if (!arr) {
        arr = [];
        buckets.set(key, arr);
      }
      arr.push(t);
    }

    const dummy = new THREE.Object3D();

    for (const [key, groupTrees] of buckets.entries()) {
      if (groupTrees.length === 0) continue;
      const [speciesStr, variantStr] = key.split('_');
      const species = speciesStr as TreeSpecies;
      const variant = Number(variantStr);
      const seed = hashStr(key) + 4041;

      const trunkGeo = this.buildTrunkGeometry(species, seed, 'scenic');
      // Merge snag/pine bare side branches directly into trunk geometry for instancing!
      if (species === 'snag' || species === 'pine') {
        const stubGeo = this.buildBranchStubsGeometry(species, seed);
        const merged = this.mergeGeometries([trunkGeo, stubGeo]);
        trunkGeo.copy(merged);
        merged.dispose();
        stubGeo.dispose();
      }

      const trunkMat =
        species === 'snag'
          ? this.snagMaterial!
          : species === 'pine'
          ? this.trunkMaterials.get('pine')!
          : this.trunkMaterials.get('living')!;

      const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, groupTrees.length);
      trunkMesh.castShadow = true;
      trunkMesh.receiveShadow = true;
      trunkMesh.frustumCulled = false;

      let foliageMesh: THREE.InstancedMesh | null = null;
      if (species !== 'snag') {
        const canopyGeo = this.buildCanopyGeometry(species, seed + 77, 'scenic')!;
        const canopyMat = this.foliageMaterials.get(species)!;
        foliageMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, groupTrees.length);
        foliageMesh.castShadow = true;
        foliageMesh.receiveShadow = true;
        foliageMesh.customDepthMaterial = this.depthMaterials.get(species);
        foliageMesh.frustumCulled = false;
      }

      const matrices: THREE.Matrix4[] = [];
      const treeIds: string[] = [];

      for (let i = 0; i < groupTrees.length; i++) {
        const t = groupTrees[i];
        dummy.position.set(t.x, t.y, t.z);
        dummy.rotation.set(0, t.rotationY, 0);
        // Trunk scaled horizontally by trunkRadius, vertically by treeHeight;
        // Canopy normalized in XZ around crownRadius proportional to treeHeight
        const trunkR = t.radius;
        dummy.scale.set(trunkR, t.height, trunkR);
        dummy.updateMatrix();
        const trunkMat4 = dummy.matrix.clone();
        matrices.push(trunkMat4);
        treeIds.push(t.id);
        trunkMesh.setMatrixAt(i, trunkMat4);

        if (foliageMesh) {
          const crownScale = t.height * (t.species === 'pine' ? 1.05 : t.species === 'fir' ? 1.02 : 0.96);
          dummy.position.set(t.x, t.y, t.z);
          dummy.rotation.set(0, t.rotationY, 0);
          dummy.scale.set(crownScale, t.height, crownScale);
          dummy.updateMatrix();
          foliageMesh.setMatrixAt(i, dummy.matrix);
        }
      }

      trunkMesh.instanceMatrix.needsUpdate = true;
      if (foliageMesh) foliageMesh.instanceMatrix.needsUpdate = true;

      this.group.add(trunkMesh);
      if (foliageMesh) this.group.add(foliageMesh);

      this.instancedBatches.push({
        species,
        variant,
        trunkMesh,
        foliageMesh,
        treeIds,
        matrices,
      });
    }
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
    const col = new Float32Array(totalVerts * 3);
    const idx = new Uint32Array(totalIdx);

    let vOff = 0;
    let iOff = 0;
    for (const g of geos) {
      const p = g.attributes.position;
      const n = g.attributes.normal;
      const u = g.attributes.uv;
      const c = g.attributes.color;
      const count = p.count;
      pos.set(p.array as Float32Array, vOff * 3);
      if (n) norm.set(n.array as Float32Array, vOff * 3);
      if (u) uv.set(u.array as Float32Array, vOff * 2);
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
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.setIndex(new THREE.BufferAttribute(idx, 1));
    return out;
  }

  private createHeroTreeVisual(tree: TreeInstance): void {
    const idx = this.heroTreeCounter++;
    const seed = hashStr(tree.id) + 8123;

    const pivot = new THREE.Group();
    pivot.position.set(tree.x, tree.y, tree.z);
    pivot.rotation.y = tree.rotationY;

    const body = new THREE.Group();

    // Higher-detail sculpted trunk + gnarled pine branch stubs
    const trunkGeo = this.buildTrunkGeometry(tree.species, seed, 'hero');
    const trunkMat =
      tree.species === 'pine'
        ? this.trunkMaterials.get('pine')!
        : this.trunkMaterials.get('living')!;
    const trunkMesh = new THREE.Mesh(trunkGeo, trunkMat);
    trunkMesh.scale.set(tree.radius, tree.height, tree.radius);
    trunkMesh.castShadow = true;
    trunkMesh.receiveShadow = true;
    body.add(trunkMesh);

    if (tree.species === 'pine') {
      const stubGeo = this.buildBranchStubsGeometry('pine', seed);
      const stubMesh = new THREE.Mesh(stubGeo, trunkMat);
      stubMesh.scale.set(tree.radius * 1.4, tree.height, tree.radius * 1.4);
      stubMesh.castShadow = true;
      body.add(stubMesh);
    }

    // Dedicated shudder uniform so this individual hero tree shakes realistically on axe blows
    const shudderUniform = { value: 0 };
    if (tree.species !== 'snag') {
      const canopyGeo = this.buildCanopyGeometry(tree.species, seed + 55, 'hero')!;
      const baseCanopyMat = this.foliageMaterials.get(tree.species)!;
      const canopyMat = baseCanopyMat.clone();
      patchConiferFoliageMaterial(canopyMat, this.uniforms, {
        shudderUniform,
        swayMultiplier: tree.species === 'pine' ? 1.15 : 1.0,
        tintStrength: 0.12,
      });
      const canopyMesh = new THREE.Mesh(canopyGeo, canopyMat);
      const crownScale = tree.height * (tree.species === 'pine' ? 1.06 : tree.species === 'fir' ? 1.04 : 0.98);
      canopyMesh.scale.set(crownScale, tree.height, crownScale);
      canopyMesh.castShadow = true;
      canopyMesh.receiveShadow = true;
      canopyMesh.customDepthMaterial = this.depthMaterials.get(tree.species);
      body.add(canopyMesh);
    }

    pivot.add(body);

    // Splintered stump (hidden until tree begins felling)
    const stump = new THREE.Group();
    const { barkGeo, heartGeo } = this.buildSplinteredStumpGeometry(tree.radius);
    const stumpBark = new THREE.Mesh(barkGeo, this.stumpBarkMaterial!);
    const stumpHeart = new THREE.Mesh(heartGeo, this.stumpHeartwoodMaterial!);
    stumpBark.castShadow = true;
    stumpBark.receiveShadow = true;
    stumpHeart.receiveShadow = true;
    // Subtle moss ring around severed stump roots
    const mossRim = new THREE.Mesh(
      new THREE.RingGeometry(tree.radius * 1.05, tree.radius * 1.85, 12),
      this.stumpMossMaterial!
    );
    mossRim.rotation.x = -Math.PI / 2;
    mossRim.position.y = 0.03;
    stump.add(stumpBark, stumpHeart, mossRim);
    stump.visible = false;

    // Grounded contact shadow disc under trunk roots
    const shadowDisc = new THREE.Mesh(
      new THREE.PlaneGeometry(tree.radius * 6.5, tree.radius * 6.5),
      new THREE.MeshBasicMaterial({
        map: this.sharedContactShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.65,
      })
    );
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.set(tree.x, tree.y + 0.08, tree.z);

    this.group.add(pivot, stump, shadowDisc);

    this.heroVisuals.set(tree.id, {
      id: tree.id,
      instance: tree,
      pivot,
      body,
      stump,
      shadowDisc,
      shudderUniform,
      shudderTimer: 0,
      shudderDirX: 1,
      shudderDirZ: 0,
      lastHealthSeen: tree.health,
      baseY: tree.y,
      slopeLift: 0,
    });
  }

  /**
   * Handles axe hit on a tree.
   * Triggers shudder on non-fatal hits, and initiates a 2.6s parabolic timber-felling arc when felled.
   */
  public chopTree(id: string, hitDirX: number, hitDirZ: number): { felled: boolean; fallPos?: Vec3 } {
    const tree = this.trees.find((t) => t.id === id);
    if (!tree || tree.state !== 'standing') {
      return { felled: false };
    }

    const len = Math.hypot(hitDirX, hitDirZ);
    const dirX = len > 1e-4 ? hitDirX / len : 1;
    const dirZ = len > 1e-4 ? hitDirZ / len : 0;

    // Support BOTH caller conventions without double-decrementing:
    // 1) Caller did NOT decrement tree.health yet -> we decrement by 1 here.
    // 2) Caller ALREADY decremented tree.health right before calling chopTree -> honor their value.
    const visual = this.heroVisuals.get(id);
    if (visual) {
      if (tree.health >= visual.lastHealthSeen) {
        tree.health = Math.max(0, tree.health - 1);
      }
      visual.lastHealthSeen = tree.health;
      visual.shudderTimer = 0.55;
      visual.shudderDirX = dirX;
      visual.shudderDirZ = dirZ;
    } else {
      // Instanced scenic tree fallback if chopped directly
      tree.health = Math.max(0, tree.health - 1);
    }

    if (tree.health > 0) {
      return { felled: false };
    }

    // Begin felling!
    tree.state = 'falling';
    tree.fallProgress = 0;
    tree.fallDirX = dirX;
    tree.fallDirZ = dirZ;

    // Compute target fall landing point along parabolic trajectory
    const fallDist = tree.height * 0.48;
    let fx = tree.x + dirX * fallDist;
    let fz = tree.z + dirZ * fallDist;
    if (this.terrain && !this.terrain.isInsideBounds(fx, fz)) {
      fx = tree.x + dirX * (fallDist * 0.45);
      fz = tree.z + dirZ * (fallDist * 0.45);
    }
    const fy = this.terrain ? this.terrain.getHeight(fx, fz) : tree.y;

    // Ensure hero visual exists (dynamically convert instanced tree into choppable visual if needed)
    if (!visual) {
      tree.isChoppable = true;
      this.createHeroTreeVisual(tree);
      this.hideInstancedTreeById(id);
    }

    const activeVisual = this.heroVisuals.get(id);
    if (activeVisual) {
      // Rotate fallPivot so local +Z aligns with (dirX, dirZ)
      activeVisual.pivot.rotation.y = Math.atan2(dirX, dirZ);
      activeVisual.stump.position.set(tree.x, tree.y, tree.z);
      activeVisual.stump.visible = true;

      // Sample terrain slope along fall direction so trunk rests flush on hills
      const aheadX = tree.x + dirX * Math.min(3.5, tree.height * 0.32);
      const aheadZ = tree.z + dirZ * Math.min(3.5, tree.height * 0.32);
      const aheadY = this.terrain ? this.terrain.getHeight(aheadX, aheadZ) : tree.y;
      activeVisual.slopeLift = Math.max(0, aheadY - tree.y);
    }

    return {
      felled: true,
      fallPos: { x: fx, y: fy, z: fz },
    };
  }

  private hideInstancedTreeById(id: string): void {
    const zeroMat = new THREE.Matrix4().makeScale(0, 0, 0);
    for (const batch of this.instancedBatches) {
      const idx = batch.treeIds.indexOf(id);
      if (idx !== -1) {
        batch.trunkMesh.setMatrixAt(idx, zeroMat);
        batch.trunkMesh.instanceMatrix.needsUpdate = true;
        if (batch.foliageMesh) {
          batch.foliageMesh.setMatrixAt(idx, zeroMat);
          batch.foliageMesh.instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState): void {
    // Update shared wind, sunlight, wetness & alpine snowline shader uniforms
    this.uniforms.uTime.value = elapsed;
    this.uniforms.uWindSpeed.value = atmo.windSpeed;
    this.uniforms.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
    this.uniforms.uSunDir.value
      .set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z)
      .normalize();
    this.uniforms.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    this.uniforms.uSunIntensity.value = atmo.sunIntensity;
    this.uniforms.uWetness.value = atmo.wetness;
    this.uniforms.uSnowLineY.value = 22.0 + (atmo.isNight ? -1.5 : 0);
    this.uniforms.uSnowAmount.value =
      atmo.weather === 'storm' || atmo.rainIntensity > 0.7 ? 0.8 : atmo.isNight ? 0.6 : 0.45;

    // Update each hero choppable tree (axe hit shudders + 2.6s parabolic timber-felling arc)
    for (const visual of this.heroVisuals.values()) {
      const tree = visual.instance;

      // Detect external health drops (e.g. if SurvivalSystem decremented health directly)
      if (tree.state === 'standing' && tree.health < visual.lastHealthSeen) {
        visual.lastHealthSeen = tree.health;
        visual.shudderTimer = 0.55;
      }

      // Decay axe-hit shudder vibration
      if (visual.shudderTimer > 0) {
        visual.shudderTimer = Math.max(0, visual.shudderTimer - dt * 1.85);
        visual.shudderUniform.value = visual.shudderTimer * visual.shudderTimer;
      } else if (visual.shudderUniform.value !== 0) {
        visual.shudderUniform.value = 0;
      }

      // Realistic 2.6s parabolic timber-felling arc
      if (tree.state === 'falling') {
        tree.fallProgress = Math.min(1, tree.fallProgress + dt / 2.6);
        const t = tree.fallProgress;

        let angle: number;
        let lateralSway = 0;
        if (t < 0.16) {
          // Phase 1: wood fibers creaking & initial lean
          const p = t / 0.16;
          angle = p * p * 0.13 + Math.sin(p * Math.PI * 3) * 0.015 * (1 - p);
        } else if (t < 0.92) {
          // Phase 2: accelerating parabolic gravity fall (cubic-quadratic timber drop)
          const p = (t - 0.16) / 0.76;
          angle = 0.13 + Math.pow(p, 2.15) * 1.38;
          lateralSway = Math.sin(p * Math.PI) * 0.045;
        } else {
          // Phase 3: ground thud & subtle settle bounce
          const p = (t - 0.92) / 0.08;
          const bounce = Math.sin(p * Math.PI) * (1 - p) * 0.065;
          angle = 1.51 + Math.sin(p * Math.PI * 0.5) * 0.05 - bounce;
        }

        tree.fallAngle = angle;
        visual.body.rotation.x = angle;
        visual.body.rotation.z = lateralSway;

        // Subtle realistic root pivot lift when falling uphill
        if (visual.slopeLift > 0.01) {
          visual.body.position.y = Math.sin(angle) * visual.slopeLift * 0.45;
        }

        if (t >= 1.0) {
          tree.state = 'felled';
          tree.fallProgress = 1.0;
          tree.fallAngle = 1.56;
          visual.body.rotation.x = 1.56;
          visual.body.rotation.z = 0;
          visual.shudderUniform.value = 0;
        }
      }
    }
  }

  public reset(): void {
    // Restore all trees to pristine standing state & restore any hidden instanced trees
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

    // Restore instanced matrices
    for (const batch of this.instancedBatches) {
      for (let i = 0; i < batch.matrices.length; i++) {
        batch.trunkMesh.setMatrixAt(i, batch.matrices[i]);
        if (batch.foliageMesh) batch.foliageMesh.setMatrixAt(i, batch.matrices[i]);
      }
      batch.trunkMesh.instanceMatrix.needsUpdate = true;
      if (batch.foliageMesh) batch.foliageMesh.instanceMatrix.needsUpdate = true;
    }

    // Restore hero choppable trees
    for (const visual of this.heroVisuals.values()) {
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
      visual.shudderUniform.value = 0;
      visual.pivot.position.set(visual.instance.x, visual.baseY, visual.instance.z);
      visual.pivot.rotation.set(0, visual.instance.rotationY, 0);
      visual.body.position.set(0, 0, 0);
      visual.body.rotation.set(0, 0, 0);
      visual.stump.visible = false;
      visual.shadowDisc.visible = true;
    }
  }

  private clearSceneObjects(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
        }
      });
    }
    this.sharedNeedleTextures = null;
  }
}
