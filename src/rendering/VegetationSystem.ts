import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  ResourceNode,
  Vec3,
  WORLD_CONFIG,
} from '../types/game';
import {
  LoadedAssets,
  cloneAoMapForUv1,
  ensureUv1,
  mergeGltfModelToSingleGeometry,
} from '../assets/TextureLibrary';
import type { ITerrainSystem } from '../world/TerrainSystem';
import {
  VegetationShaderUniforms,
  createAlpineGrassTexture,
  createGrassDepthMaterial,
  createVegetationShaderUniforms,
  createWoodlandFernTexture,
  patchVegetationMaterial,
} from './vegetationShaders';

type HarvestableKind = 'branch' | 'stone' | 'berry_bush' | 'mushroom' | 'herb' | 'driftwood';

interface ResourcePool {
  meshes: THREE.InstancedMesh[];
  capacity: number;
  usedSlots: number;
  freeDynamicSlots: number[];
  activeIds: Array<string | null>;
  shadowRadius: number;
}

interface ResourceBinding {
  node: ResourceNode;
  kind: HarvestableKind;
  slot: number;
  shadowSlot: number;
  baseMatrix: THREE.Matrix4;
  shadowMatrix: THREE.Matrix4;
  isDynamic: boolean;
}

interface FireCullGroup {
  mesh: THREE.InstancedMesh;
  xs: Float32Array;
  zs: Float32Array;
  baseMatrices: THREE.Matrix4[];
  baseColors: (THREE.Color | null)[];
  hiddenByFire: Uint8Array;
}

interface PlayerGrassQuadrant {
  mesh: THREE.InstancedMesh;
  capacity: number;
  usedCount: number;
  offsetX: number; // quadrant center offset from anchor (e.g. +7.2 / -7.2)
  offsetZ: number;
  lastAnchorX: number;
  lastAnchorZ: number;
  seedOffset: number;
}

interface PlayerGrassState {
  quads: [PlayerGrassQuadrant, PlayerGrassQuadrant, PlayerGrassQuadrant, PlayerGrassQuadrant];
  lastAnchorX: number;
  lastAnchorZ: number;
  seedCounter: number;
}

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);
const CAMPFIRE_CLEAR_RADIUS = 2.3;
const CAMPFIRE_CLEAR_RADIUS_SQ = CAMPFIRE_CLEAR_RADIUS * CAMPFIRE_CLEAR_RADIUS;
const MAX_TRACKED_FIRES = 8;

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class VegetationSystem {
  public group: THREE.Group;
  public resources: ResourceNode[] = [];

  private terrain: ITerrainSystem | null = null;
  private assets: LoadedAssets | null = null;
  private uniforms: VegetationShaderUniforms = createVegetationShaderUniforms();

  private undergrowthGroup = new THREE.Group();
  private resourcesGroup = new THREE.Group();

  private resourceBindings = new Map<string, ResourceBinding>();
  private initialResourceSnapshots: ResourceNode[] = [];
  private dynamicResourceIds: string[] = [];
  private dynamicIdCounter = 1;
  private fallbackContactShadowTex: THREE.Texture | null = null;
  private contactShadowTex: THREE.Texture | null = null;
  private ownedMaterials: THREE.Material[] = [];

  // Player-centered ultra-lush close-range curved meadow carpet split into 4 frustum-cullable quadrants!
  private playerGrassState: PlayerGrassState | null = null;
  private shoreShadowMeshes: THREE.InstancedMesh[] = [];
  private shadowCastingResourceMeshes: THREE.InstancedMesh[] = [];
  private resourceShadowMat: THREE.MeshBasicMaterial | null = null;
  private cachedCamera: THREE.PerspectiveCamera | null = null;
  private cachedScene: THREE.Object3D | null = null;
  private _lastDaylightShadow = false;
  private _lastShoreShadow = false;
  private _lastGrassShadowMask = -1;

  // Track instanced vegetation groups that must clear/hide within 2.3m of active campfires (reeds, sedge, grass!)
  private fireCullGroups: FireCullGroup[] = [];

  // Pre-allocated zero-GC fire proximity state
  private _activeFirePool: Vec3[] = Array.from({ length: MAX_TRACKED_FIRES }, () => ({ x: 0, y: 0, z: 0 }));
  private _prevFirePool: Vec3[] = Array.from({ length: MAX_TRACKED_FIRES }, () => ({ x: 0, y: 0, z: 0 }));
  private _activeFireCount = 0;
  private _prevFireCount = -1;
  private _externalFireProvided = false;
  private _fireScanTimer = 0;

  // Pre-allocated zero-GC scratch objects
  private _dummy = new THREE.Object3D();
  private _camPos = new THREE.Vector3();
  private _camDir = new THREE.Vector3();
  private _tmpFireVec = new THREE.Vector3();

  // Batched InstancedMesh pools for ALL 139+ harvestable resources (im.count = usedSlots -> ZERO degenerate tris!)
  private resourcePools = new Map<HarvestableKind, ResourcePool>();
  private resourceShadowMesh: THREE.InstancedMesh | null = null;
  private resourceShadowCapacity = 224;
  private resourceShadowUsed = 0;
  private freeDynamicShadowSlots: number[] = [];

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'VegetationSystem';
    this.undergrowthGroup.name = 'Undergrowth';
    this.resourcesGroup.name = 'HarvestableResources';
    this.group.add(this.undergrowthGroup, this.resourcesGroup);
  }

  public init(terrain: ITerrainSystem, assets: LoadedAssets): void {
    this.terrain = terrain;
    this.assets = assets;
    this.clearGroups();

    this.resources = [];
    this.resourceBindings.clear();
    this.resourcePools.clear();
    this.initialResourceSnapshots = [];
    this.dynamicResourceIds = [];
    this.dynamicIdCounter = 1;
    this.resourceShadowMesh = null;
    this.resourceShadowUsed = 0;
    this.freeDynamicShadowSlots = [];
    this.playerGrassState = null;
    this.shoreShadowMeshes = [];
    this.shadowCastingResourceMeshes = [];
    this._lastDaylightShadow = false;
    this._lastShoreShadow = false;
    this._lastGrassShadowMask = -1;
    this.cachedCamera = null;
    this.cachedScene = null;
    this.fireCullGroups = [];
    this._activeFireCount = 0;
    this._prevFireCount = -1;
    this._externalFireProvided = false;
    this._fireScanTimer = 0;

    this.contactShadowTex = assets.contactShadow || this.createFallbackContactShadow();

    const rng = createRng(991773);

    // 1. Build lush GPU Alpine Meadow Grass Carpet + shoreline sedge + 4-quadrant 18m hero meadow carpet
    this.buildValleyGrassCarpet(terrain, assets, rng);
    this.buildLakeshoreSedgeCarpet(terrain, assets, rng);
    this.buildPlayerCenteredGrassCarpet(terrain, assets);
    this.buildInstancedFerns(terrain, assets, rng);
    this.scatterPhotoscannedWoodlandFerns(terrain, assets, rng);
    this.buildInstancedWildflowers(terrain, assets, rng);
    this.buildInstancedCattails(terrain, assets, rng);

    // 2. Build batched InstancedMesh pools & populate all harvestable ResourceNodes
    this.buildResourcePools(assets);
    this.populateResources(terrain, rng);
    this.initialResourceSnapshots = this.resources.map((r) => ({ ...r }));

    // Refresh tight bounding spheres & EXACT instance counts (eliminates 21K+ degenerate tris!)
    this.refreshResourcePoolBounds();
  }

  private refreshResourcePoolBounds(): void {
    for (const pool of this.resourcePools.values()) {
      for (const m of pool.meshes) {
        m.count = pool.usedSlots;
        m.visible = pool.usedSlots > 0;
        m.computeBoundingSphere();
      }
    }
    if (this.resourceShadowMesh) {
      this.resourceShadowMesh.count = this.resourceShadowUsed;
      this.resourceShadowMesh.visible = this.resourceShadowUsed > 0;
      this.resourceShadowMesh.computeBoundingSphere();
    }
  }

  private createFallbackContactShadow(): THREE.Texture {
    if (this.fallbackContactShadowTex) return this.fallbackContactShadowTex;
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const grad = ctx.createRadialGradient(32, 32, 4, 32, 32, 30);
    grad.addColorStop(0, 'rgba(0,0,0,0.55)');
    grad.addColorStop(0.6, 'rgba(0,0,0,0.22)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
    this.fallbackContactShadowTex = new THREE.CanvasTexture(c);
    return this.fallbackContactShadowTex;
  }

  private isNearLandmark(x: number, z: number, extraClear = 2.0): boolean {
    for (const lm of DEFAULT_LANDMARKS) {
      if (Math.hypot(x - lm.position.x, z - lm.position.z) < extraClear) return true;
    }
    return false;
  }

  private isInsideOpeningCrosshairCone(x: number, z: number, extraDist = 0): boolean {
    const sx = WORLD_CONFIG.SPAWN_POS.x; // -14
    const sz = WORLD_CONFIG.SPAWN_POS.z; // 38
    const dx = x - sx;
    const dz = z - sz;
    const dist = Math.hypot(dx, dz);
    if (dist < 4.4 + extraDist) return true;
    // Spawn faces 020° North (unit forward = +0.34, -0.94). Keep forward 7.5m corridor completely clear of pickups!
    const proj = dx * 0.342 + dz * -0.940;
    const perp = Math.abs(dx * 0.940 + dz * 0.342);
    if (proj > -0.5 && proj < 7.5 + extraDist && perp < 3.2 + extraDist) return true;
    return false;
  }

  // ===========================================================================
  // 1. LUSH ALPINE MEADOW GRASS CARPET + 4-QUADRANT FRUSTUM-CULLED HERO CARPET + SHORELINE SEDGE
  // ===========================================================================

  /**
   * Lush, soft, curved multi-blade Alpine Meadow Grass Tuft (12 tris for hero, 8 for valley, 10 for shoreline sedge):
   * Mossy soil-blended root -> vibrant sunlit olive-emerald -> sunlit golden-green tips (broad velvety spread, ZERO black spiky brushes!).
   */
  private buildCurvedGrassTuftGeometry(variant: 'hero' | 'valley' | 'sedge'): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    // Sunlit alpine meadow gradation (harmonizes cleanly with TerrainSystem meadow — NEVER black spiky base!)
    const rootCol: [number, number, number] =
      variant === 'sedge' ? [0.66, 0.76, 0.54] : [0.78, 0.86, 0.68];
    const midCol: [number, number, number] =
      variant === 'sedge' ? [0.90, 1.00, 0.74] : [0.94, 1.02, 0.78];
    const tipCol: [number, number, number] =
      variant === 'sedge' ? [1.04, 1.02, 0.74] : [1.06, 1.06, 0.78];

    if (variant === 'hero') {
      // 3 natural, gently arching, finely-bladed alpine meadow tufts (12 tris -> velvety continuous carpet!)
      const cards = [
        { az: 0.16, w: 0.78, h: 0.19, lean: 0.07, ox: 0.0, oz: 0.0 },
        { az: 1.32, w: 0.72, h: 0.22, lean: 0.08, ox: 0.03, oz: -0.02 },
        { az: 2.54, w: 0.68, h: 0.16, lean: 0.06, ox: -0.02, oz: 0.03 },
      ];
      for (const c of cards) {
        const ca = Math.cos(c.az);
        const sa = Math.sin(c.az);
        const hw = c.w * 0.5;
        const base = positions.length / 3;

        const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
          [c.ox - ca * hw * 1.04, -0.015, c.oz - sa * hw * 1.04, 0.0, 0.0, 0.0, rootCol],
          [c.ox + ca * hw * 1.04, -0.015, c.oz + sa * hw * 1.04, 1.0, 0.0, 0.0, rootCol],
          [c.ox - ca * hw * 0.94 + sa * c.lean, c.h * 0.54, c.oz - sa * hw * 0.94 - ca * c.lean, 0.03, 0.54, 0.54, midCol],
          [c.ox + ca * hw * 0.94 + sa * c.lean, c.h * 0.54, c.oz + sa * hw * 0.94 - ca * c.lean, 0.97, 0.54, 0.54, midCol],
          [c.ox - ca * hw * 0.76 + sa * c.lean * 1.8, c.h, c.oz - sa * hw * 0.76 - ca * c.lean * 1.8, 0.10, 1.0, 1.0, tipCol],
          [c.ox + ca * hw * 0.76 + sa * c.lean * 1.8, c.h, c.oz + sa * hw * 0.76 - ca * c.lean * 1.8, 0.90, 1.0, 1.0, tipCol],
        ];
        for (let i = 0; i < 6; i++) {
          const p = pts[i];
          positions.push(p[0], p[1], p[2]);
          normals.push(-sa * 0.16, 0.98, ca * 0.16);
          uvs.push(p[3], p[4]);
          colors.push(p[6][0], p[6][1], p[6][2]);
          sway.push(p[5]);
        }
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
      }
    } else if (variant === 'valley') {
      // Natural 2 curved crossed cards (8 tris!) for seamless valley floor alpine meadow carpet
      const cards = [
        { az: 0.22, w: 1.16, h: 0.21, lean: 0.06 },
        { az: 1.76, w: 1.10, h: 0.19, lean: 0.07 },
      ];
      for (const c of cards) {
        const ca = Math.cos(c.az);
        const sa = Math.sin(c.az);
        const hw = c.w * 0.5;
        const base = positions.length / 3;

        const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
          [-ca * hw, -0.015, -sa * hw, 0, 0, 0.0, rootCol],
          [ca * hw, -0.015, sa * hw, 1, 0, 0.0, rootCol],
          [-ca * hw * 0.94 + sa * c.lean, c.h * 0.54, -sa * hw * 0.94 - ca * c.lean, 0.03, 0.54, 0.54, midCol],
          [ca * hw * 0.94 + sa * c.lean, c.h * 0.54, sa * hw * 0.94 - ca * c.lean, 0.97, 0.54, 0.54, midCol],
          [-ca * hw * 0.78 + sa * c.lean * 1.7, c.h, -sa * hw * 0.78 - ca * c.lean * 1.7, 0.10, 1.0, 1.0, tipCol],
          [ca * hw * 0.78 + sa * c.lean * 1.7, c.h, sa * hw * 0.78 - ca * c.lean * 1.7, 0.90, 1.0, 1.0, tipCol],
        ];
        for (let i = 0; i < 6; i++) {
          const p = pts[i];
          positions.push(p[0], p[1], p[2]);
          normals.push(-sa * 0.16, 0.98, ca * 0.16);
          uvs.push(p[3], p[4]);
          colors.push(p[6][0], p[6][1], p[6][2]);
          sway.push(p[5]);
        }
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
      }
    } else {
      // Shoreline sedge & wet marsh tuft: 2 broad arching sedge cards + 1 angled tall marsh plume (10 tris!)
      const cards = [
        { az: 0.14, w: 0.72, h: 0.37, lean: 0.11, ox: 0.0, oz: 0.0 },
        { az: 1.56, w: 0.68, h: 0.33, lean: 0.12, ox: 0.03, oz: 0.02 },
      ];
      for (const c of cards) {
        const ca = Math.cos(c.az);
        const sa = Math.sin(c.az);
        const hw = c.w * 0.5;
        const base = positions.length / 3;
        const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
          [c.ox - ca * hw, -0.02, c.oz - sa * hw, 0, 0, 0.0, rootCol],
          [c.ox + ca * hw, -0.02, c.oz + sa * hw, 1, 0, 0.0, rootCol],
          [c.ox - ca * hw * 0.92 + sa * c.lean, c.h * 0.55, c.oz - sa * hw * 0.92 - ca * c.lean, 0.03, 0.55, 0.55, midCol],
          [c.ox + ca * hw * 0.92 + sa * c.lean, c.h * 0.55, c.oz + sa * hw * 0.92 - ca * c.lean, 0.97, 0.55, 0.55, midCol],
          [c.ox - ca * hw * 0.72 + sa * c.lean * 1.9, c.h * 0.92, c.oz - sa * hw * 0.72 - ca * c.lean * 1.9, 0.10, 0.94, 0.95, tipCol],
          [c.ox + ca * hw * 0.72 + sa * c.lean * 1.9, c.h * 0.92, c.oz + sa * hw * 0.72 - ca * c.lean * 1.9, 0.90, 0.94, 0.95, tipCol],
        ];
        for (let i = 0; i < 6; i++) {
          const p = pts[i];
          positions.push(p[0], p[1], p[2]);
          normals.push(-sa * 0.2, 0.96, ca * 0.2);
          uvs.push(p[3], p[4]);
          colors.push(p[6][0], p[6][1], p[6][2]);
          sway.push(p[5]);
        }
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
      }
      const az = 2.45;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const hw = 0.25;
      const base = positions.length / 3;
      const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
        [-ca * hw, -0.02, -sa * hw, 0, 0, 0.0, rootCol],
        [ca * hw, -0.02, sa * hw, 1, 0, 0.0, rootCol],
        [-ca * hw * 0.8 + sa * 0.14, 0.44, -sa * hw * 0.8 - ca * 0.14, 0.1, 1.0, 1.0, tipCol],
        [ca * hw * 0.8 + sa * 0.14, 0.44, sa * hw * 0.8 - ca * 0.14, 0.9, 1.0, 1.0, tipCol],
      ];
      for (let i = 0; i < 4; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.18, 0.96, ca * 0.18);
        uvs.push(p[3], p[4]);
        colors.push(p[6][0], p[6][1], p[6][2]);
        sway.push(p[5]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private createGrassCarpetMaterial(assets: LoadedAssets): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf5f8ee), // Natural sunlit alpine meadow olive-sage multiplier (ZERO neon lime!)
      map: assets.foliage?.grassBladeAlbedo ?? assets.foliage?.grassAlbedo ?? createAlpineGrassTexture(),
      alphaTest: 0.17,
      alphaToCoverage: true,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.20,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 0.86,
      waveScale: 0.28,
      translucency: 0.34, // Restrained natural warm olive-gold translucency (KILLED neon yellow blowout!)
      baseDarken: 0.88, // Soft velvety mossy root grounding (ZERO black dashes!)
      normalUpBias: 0.86, // Upward-biased sunlit grass normals -> crisp grounded shadows with ZERO shadow acne!
      terrainColorMatch: true,
      hillTurfBlend: true,
      sunlitVibrancy: 0.92,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(mat);
    return mat;
  }

  private createShorelineSedgeMaterial(assets: LoadedAssets): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf2f4e8),
      map: assets.foliage?.reedBladeAlbedo ?? assets.foliage?.grassBladeAlbedo ?? createAlpineGrassTexture(),
      alphaTest: 0.24,
      alphaToCoverage: true,
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.20,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 0.76,
      waveScale: 0.26,
      translucency: 0.38,
      baseDarken: 0.74,
      normalUpBias: 0.74,
      terrainColorMatch: true,
      hillTurfBlend: true,
      sunlitVibrancy: 0.96,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(mat);
    return mat;
  }

  private registerFireCullGroup(
    mesh: THREE.InstancedMesh,
    xs: number[],
    zs: number[],
    baseMatrices: THREE.Matrix4[],
    baseColors: (THREE.Color | null)[]
  ): void {
    this.fireCullGroups.push({
      mesh,
      xs: new Float32Array(xs),
      zs: new Float32Array(zs),
      baseMatrices,
      baseColors,
      hiddenByFire: new Uint8Array(xs.length),
    });
  }

  /**
   * Permanent spatially-tiled Valley Alpine Meadow Carpet (~4,200 lush natural olive-sage tufts across 6 frustum-culled tiles)
   * Blends seamlessly into the lower left slope below Frostspire Summit with ZERO bare clay & ZERO dark polka-dots on upper hill!
   */
  private buildValleyGrassCarpet(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const grassGeo = this.buildCurvedGrassTuftGeometry('valley');
    const grassMat = this.createGrassCarpetMaterial(assets);

    const xEdges = [-82, -24, 28, 82];
    const zEdges = [-62, 6, 72];

    // Natural harmonious Alpine Meadow Olive-Sage-Green tints (ZERO dark black dots, ZERO neon green!)
    const grassTints: Array<[number, number, number]> = [
      [0.88, 0.98, 0.78],
      [0.96, 1.04, 0.80],
      [1.04, 1.04, 0.76],
      [0.84, 0.96, 0.76],
      [1.06, 1.04, 0.78],
    ];

    const dummy = this._dummy;
    const color = new THREE.Color();

    for (let ix = 0; ix < xEdges.length - 1; ix++) {
      for (let iz = 0; iz < zEdges.length - 1; iz++) {
        const xMin = xEdges[ix];
        const xMax = xEdges[ix + 1];
        const zMin = zEdges[iz];
        const zMax = zEdges[iz + 1];

        let targetTufts = 240;
        if (ix === 1 && iz === 1) targetTufts = 740;
        else if (ix === 2 && iz === 1) targetTufts = 620;
        else if (ix === 2 && iz === 0) targetTufts = 500;
        else if (ix === 1 && iz === 0) targetTufts = 450;
        else if (ix === 0 && iz === 1) targetTufts = 420;

        const mesh = new THREE.InstancedMesh(grassGeo, grassMat, targetTufts);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;

        const xs: number[] = [];
        const zs: number[] = [];
        const mats: THREE.Matrix4[] = [];
        const cols: (THREE.Color | null)[] = [];

        let placed = 0;
        let attempts = 0;
        const maxAttempts = targetTufts * 6;

        while (placed < targetTufts && attempts < maxAttempts) {
          attempts++;
          const x = xMin + rng() * (xMax - xMin);
          const z = zMin + rng() * (zMax - zMin);
          if (!terrain.isInsideBounds(x, z)) continue;

          const y = terrain.getHeight(x, z);
          // Strict cap at y <= 10.2m AND keep steep western Frostspire flank completely free of dark horizontal grass dashes!
          if (y < 0.02 || y > 10.2) continue;
          if (x < -22 && y > 6.2) continue;
          const waterDepth = terrain.getWaterDepth(x, z);
          const lakeDist = terrain.getLakeDistance(x, z);
          const maxAllowedWaterDepth = lakeDist < 6.5 ? 0.08 : 0.02;
          if (waterDepth > maxAllowedWaterDepth) continue;
          if (terrain.getSlope(x, z) > 0.62) continue;
          if (this.isNearLandmark(x, z, 0.85)) continue;

          const sx = WORLD_CONFIG.SPAWN_POS.x;
          const sz = WORLD_CONFIG.SPAWN_POS.z;
          const abx = 14 - sx;
          const abz = 14 - sz;
          const abLenSq = abx * abx + abz * abz;
          const segT = Math.max(0, Math.min(1, ((x - sx) * abx + (z - sz) * abz) / abLenSq));
          const pathDist = Math.hypot(x - (sx + abx * segT), z - (sz + abz * segT));
          if (pathDist < 0.65 && rng() < 0.45) continue;

          const bio = terrain.getBiomeWeights(x, z);
          if (bio.rock > 0.46 || bio.gravel > 0.98 || bio.snow > 0.34) continue;

          const drift =
            Math.sin(x * 0.14) * Math.cos(z * 0.14) * 0.5 +
            Math.sin((x + z) * 0.065) * 0.35;
          const shoreBoost = lakeDist < 5.0 ? 0.45 : 0.0;
          const affinity = bio.grass * 1.08 + bio.forest * 0.44 + 0.46 + shoreBoost + drift * 0.22;
          if (rng() > affinity) continue;

          const spawnDist = Math.hypot(x - sx, z - sz);
          const nearSpawnFactor = spawnDist < 2.4 ? 0.68 : spawnDist < 6.5 ? 0.90 : 1.0;
          const heightMod = (0.72 + rng() * 0.40) * nearSpawnFactor * (1 - bio.rock * 0.25);
          const widthMod = 1.18 + rng() * 0.48;

          dummy.position.set(x, y - 0.015, z);
          dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
          dummy.scale.set(widthMod, heightMod, widthMod);
          dummy.updateMatrix();
          const mClone = dummy.matrix.clone();
          mesh.setMatrixAt(placed, mClone);

          const tint = grassTints[Math.floor(rng() * grassTints.length)];
          const bright = 0.90 + rng() * 0.20;
          color.setRGB(tint[0] * bright, tint[1] * bright, tint[2] * bright);
          mesh.setColorAt(placed, color);
          const cClone = color.clone();

          xs.push(x);
          zs.push(z);
          mats.push(mClone);
          cols.push(cClone);
          placed++;
        }

        if (placed > 0) {
          mesh.count = placed;
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
          mesh.computeBoundingSphere();
          this.undergrowthGroup.add(mesh);
          this.registerFireCullGroup(mesh, xs, zs, mats, cols);
        } else {
          mesh.dispose();
        }
      }
    }
  }

  /**
   * Lush Wild Lakeshore Sedge & Wet Marsh Grass Ring around Mirrorwater Tarn (4 frustum-cullable shoreline sectors!).
   */
  private buildLakeshoreSedgeCarpet(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const sedgeGeo = this.buildCurvedGrassTuftGeometry('sedge');
    const sedgeMat = this.createShorelineSedgeMaterial(assets);

    const cx = 25.5;
    const cz = -8.5;
    const sectorTargets = [280, 300, 220, 260];
    const sectorNames = ['ShoreNorth', 'ShoreEast', 'ShoreSouth', 'ShoreWest'];

    const sedgeTints: Array<[number, number, number]> = [
      [0.82, 0.94, 0.72],
      [0.90, 0.98, 0.74],
      [1.00, 0.98, 0.70],
      [0.76, 0.90, 0.68],
    ];

    const dummy = this._dummy;
    const color = new THREE.Color();

    for (let sIdx = 0; sIdx < 4; sIdx++) {
      const target = sectorTargets[sIdx];
      const mesh = new THREE.InstancedMesh(sedgeGeo, sedgeMat, target);
      mesh.name = sectorNames[sIdx];
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;

      const xs: number[] = [];
      const zs: number[] = [];
      const mats: THREE.Matrix4[] = [];
      const cols: (THREE.Color | null)[] = [];

      let placed = 0;
      let attempts = 0;
      const maxAttempts = target * 24;

      while (placed < target && attempts < maxAttempts) {
        attempts++;
        const x = -22 + rng() * 96;
        const z = -46 + rng() * 76;
        if (!terrain.isInsideBounds(x, z)) continue;

        const dx = x - cx;
        const dz = z - cz;
        const inSector =
          sIdx === 0
            ? dz < 0 && Math.abs(dz) >= Math.abs(dx) * 0.35
            : sIdx === 1
            ? dx >= 0 && Math.abs(dx) >= Math.abs(dz) * 0.35
            : sIdx === 2
            ? dz >= 0 && Math.abs(dz) >= Math.abs(dx) * 0.35
            : dx < 0 && Math.abs(dx) >= Math.abs(dz) * 0.35;
        if (!inSector) continue;

        const lakeSdf = terrain.getLakeSignedDistance(x, z);
        if (lakeSdf < -0.9 || lakeSdf > 7.2) continue;

        const ang = Math.atan2(dz, dx);
        const clusterWave = Math.sin(ang * 8.3 + 0.6) * 0.32 + Math.cos(ang * 15.1 - 1.1) * 0.24;
        const distFactor = 1.0 - Math.max(0, lakeSdf) / 8.0;
        if (rng() > distFactor * (0.78 + clusterWave) + 0.18) continue;

        const y = terrain.getHeight(x, z);
        const waterDepth = terrain.getWaterDepth(x, z);
        if (y < 0.02 || y > 3.0) continue;
        if (waterDepth > 0.16) continue;
        if (terrain.getSlope(x, z) > 0.72) continue;
        if (this.isNearLandmark(x, z, 1.1)) continue;

        const hMod = (0.82 + rng() * 0.76) * (lakeSdf < 1.8 ? 1.10 : 1.0);
        const wMod = (1.10 + rng() * 0.70) * (lakeSdf < 2.8 ? 1.14 : 1.0);

        dummy.position.set(x, Math.max(y - 0.02, 0.015), z);
        dummy.rotation.set((rng() - 0.5) * 0.22, rng() * Math.PI * 2, (rng() - 0.5) * 0.22);
        dummy.scale.set(wMod, hMod, wMod);
        dummy.updateMatrix();
        const mClone = dummy.matrix.clone();
        mesh.setMatrixAt(placed, mClone);

        const tint = sedgeTints[Math.floor(rng() * sedgeTints.length)];
        const bright = 0.90 + rng() * 0.22;
        color.setRGB(tint[0] * bright, tint[1] * bright, tint[2] * bright);
        mesh.setColorAt(placed, color);
        const cClone = color.clone();

        xs.push(x);
        zs.push(z);
        mats.push(mClone);
        cols.push(cClone);
        placed++;
      }

      if (placed > 0) {
        mesh.count = placed;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();
        this.undergrowthGroup.add(mesh);
        this.registerFireCullGroup(mesh, xs, zs, mats, cols);
        if (sIdx === 2 || sIdx === 3) {
          this.shoreShadowMeshes.push(mesh);
        }
      } else {
        mesh.dispose();
      }
    }
  }

  /**
   * Ultra-lush, seamless close-range 18m curved alpine meadow grass carpet (3,200 finely-bladed tufts across 4 frustum-cullable quadrants!)
   * True uniform stratified random distribution — ZERO concentric mowed stripes, ZERO bald clay patch in front of player's hands!
   */
  private buildPlayerCenteredGrassCarpet(terrain: ITerrainSystem, assets: LoadedAssets): void {
    const totalCapacity = 2200;
    const quadCap = Math.ceil(totalCapacity / 4) + 32;
    const grassGeo = this.buildCurvedGrassTuftGeometry('hero');
    const grassMat = this.createGrassCarpetMaterial(assets);
    const grassDepthMat = createGrassDepthMaterial(grassMat.map, 0.25, this.uniforms, 0.78, false);
    this.ownedMaterials.push(grassDepthMat);

    const anchorX = WORLD_CONFIG.SPAWN_POS.x;
    const anchorZ = WORLD_CONFIG.SPAWN_POS.z;

    const quadSpecs: Array<{ ox: number; oz: number; seedOff: number }> = [
      { ox: 8.2, oz: -8.2, seedOff: 11003 },
      { ox: -8.2, oz: -8.2, seedOff: 22003 },
      { ox: -8.2, oz: 8.2, seedOff: 33013 },
      { ox: 8.2, oz: 8.2, seedOff: 44017 },
    ];

    const makeQuad = (spec: { ox: number; oz: number; seedOff: number }): PlayerGrassQuadrant => {
      const mesh = new THREE.InstancedMesh(grassGeo, grassMat, quadCap);
      mesh.customDepthMaterial = grassDepthMat;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = true;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      this.undergrowthGroup.add(mesh);
      return {
        mesh,
        capacity: quadCap,
        usedCount: 0,
        offsetX: spec.ox,
        offsetZ: spec.oz,
        lastAnchorX: anchorX,
        lastAnchorZ: anchorZ,
        seedOffset: spec.seedOff,
      };
    };

    this.playerGrassState = {
      quads: [
        makeQuad(quadSpecs[0]),
        makeQuad(quadSpecs[1]),
        makeQuad(quadSpecs[2]),
        makeQuad(quadSpecs[3]),
      ],
      lastAnchorX: anchorX,
      lastAnchorZ: anchorZ,
      seedCounter: 12007,
    };

    this.populatePlayerGrassAround(terrain, anchorX, anchorZ, 12007);
  }

  private populatePlayerGrassAround(terrain: ITerrainSystem, cx: number, cz: number, seed: number): void {
    const st = this.playerGrassState;
    if (!st) return;
    const rng = createRng(seed);
    const dummy = this._dummy;
    const color = new THREE.Color();

    // Harmonious natural Alpine Meadow Olive-Sage-Green tints (ZERO neon lime, ZERO black brushes!)
    const grassTints: Array<[number, number, number]> = [
      [0.90, 1.00, 0.80],
      [0.98, 1.06, 0.82],
      [1.06, 1.06, 0.78],
      [0.86, 0.98, 0.78],
      [1.08, 1.06, 0.80],
    ];

    const spawnX = WORLD_CONFIG.SPAWN_POS.x;
    const spawnZ = WORLD_CONFIG.SPAWN_POS.z;
    const abx = 14 - spawnX;
    const abz = 14 - spawnZ;
    const abLenSq = abx * abx + abz * abz;

    // True uniform random polar area distribution inside each quadrant — ZERO concentric stripes, ZERO bald holes!
    const perQuadTarget = 800;

    for (let qi = 0; qi < 4; qi++) {
      const q = st.quads[qi];
      let placed = 0;
      let attempts = 0;
      const maxAttempts = perQuadTarget * 10;

      // Quadrant diagonal angle bounds: Q0 [-PI/2, 0], Q1 [-PI, -PI/2], Q2 [PI/2, PI], Q3 [0, PI/2]
      const aStart = qi === 0 ? -Math.PI * 0.5 : qi === 1 ? -Math.PI : qi === 2 ? Math.PI * 0.5 : 0;

      while (placed < perQuadTarget && attempts < maxAttempts) {
        attempts++;
        // Area-uniform random sampling (r = sqrt(u)) -> 100% even wild meadow coverage with ZERO spiral stripes!
        // 86% densely blankets the hero 13.4m radius right up to the player's feet, 14% bridges smoothly out to 18.2m!
        const inHero = placed < perQuadTarget * 0.86;
        const u = rng();
        const rad = inHero ? 0.18 + Math.sqrt(u) * 13.22 : 13.4 + Math.sqrt(u) * 4.8;
        const ang = aStart + rng() * (Math.PI * 0.5);
        const x = cx + Math.cos(ang) * rad;
        const z = cz + Math.sin(ang) * rad;

        if (!terrain.isInsideBounds(x, z)) continue;
        const y = terrain.getHeight(x, z);
        // Lush grass right down to shoreline & valley meadow; keep steep bare upper Frostspire flank clean!
        if (y < 0.02 || y > 10.6) continue;
        if (x < -23 && y > 6.2) continue;
        const waterDepth = terrain.getWaterDepth(x, z);
        const lakeDist = terrain.getLakeDistance(x, z);
        if (waterDepth > (lakeDist < 6.0 ? 0.08 : 0.02)) continue;
        if (terrain.getSlope(x, z) > 0.62) continue;
        if (this.isNearLandmark(x, z, 0.65)) continue;
        if (this.isPointNearAnyFire(x, z)) continue;

        const segT = Math.max(0, Math.min(1, ((x - spawnX) * abx + (z - spawnZ) * abz) / abLenSq));
        const pathDist = Math.hypot(x - (spawnX + abx * segT), z - (spawnZ + abz * segT));
        const onTrail = pathDist < 0.65;

        const bio = terrain.getBiomeWeights(x, z);
        // Allow lush velvety meadow grass right across the entire Spawn Overlook meadow & trail gravel (`bio.gravel <= 0.98`)!
        if (bio.rock > 0.46 || bio.gravel > 0.98 || bio.snow > 0.34) continue;

        // Natural multi-stratum velvety alpine meadow carpet (0.14m-0.25m -> soft, plush, gap-free!)
        const stratum = rng();
        let hMod: number;
        let wMod: number;
        if (stratum < 0.58) {
          // Low dense velvety meadow carpet layer (broad spread -> seals ALL bare clay gaps!)
          hMod = 0.13 / 0.22 + rng() * (0.06 / 0.22);
          wMod = 1.24 + rng() * 0.44;
        } else if (stratum < 0.90) {
          // Mid lush alpine meadow grass
          hMod = 0.19 / 0.22 + rng() * (0.06 / 0.22);
          wMod = 1.08 + rng() * 0.34;
        } else {
          // Graceful sunlit meadow grass tips
          hMod = 0.24 / 0.22 + rng() * (0.05 / 0.22);
          wMod = 0.96 + rng() * 0.28;
        }
        if (onTrail) {
          hMod *= 0.82; // Natural low grass tufting across meadow trail (NO bald concrete gap!)
        }
        if (y > 6.0) {
          wMod *= 1.15;
          hMod *= 0.72;
        }

        const spawnDist = Math.hypot(x - spawnX, z - spawnZ);
        const nearSpawnFactor = spawnDist < 1.6 ? 0.68 : 1.0;
        hMod *= nearSpawnFactor * (1 - bio.rock * 0.20);

        dummy.position.set(x, y - 0.008, z);
        dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
        dummy.scale.set(wMod, hMod, wMod);
        dummy.updateMatrix();
        q.mesh.setMatrixAt(placed, dummy.matrix);

        const tint = grassTints[Math.floor(rng() * grassTints.length)];
        const bright = 0.90 + rng() * 0.22;
        color.setRGB(tint[0] * bright, tint[1] * bright, tint[2] * bright);
        q.mesh.setColorAt(placed, color);
        placed++;
      }

      q.usedCount = placed;
      q.mesh.count = placed;
      q.mesh.instanceMatrix.needsUpdate = true;
      if (q.mesh.instanceColor) q.mesh.instanceColor.needsUpdate = true;
      q.mesh.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(cx + q.offsetX, terrain.getHeight(cx + q.offsetX, cz + q.offsetZ), cz + q.offsetZ),
        15.2
      );
      q.lastAnchorX = cx;
      q.lastAnchorZ = cz;
    }

    st.lastAnchorX = cx;
    st.lastAnchorZ = cz;
  }

  // ===========================================================================
  // 2. WOODLAND FERNS (Lean Procedural Forest-Shade Ferns + 18 Thoughtfully Placed Photoscanned GLTF Ferns!)
  // ===========================================================================

  private buildInstancedFerns(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const totalTarget = 180;
    const fernTex = assets.foliage?.fernAlbedo ?? createWoodlandFernTexture();

    // Graceful arched 3-frond botanical woodland rosette fern (18 tris, deep natural forest shade!)
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const frondCount = 3;
    for (let f = 0; f < frondCount; f++) {
      const az = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.34;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const px = -sa;
      const pz = ca;
      const len = 0.60 + (f % 2) * 0.20;
      const maxH = 0.36 + (f % 2) * 0.12;
      const maxW = 0.20;
      const base = positions.length / 3;

      const stations = [
        { r: 0.03, y: 0.02, w: 0.08, v: 0.0, sw: 0.05 },
        { r: len * 0.50, y: maxH, w: maxW, v: 0.52, sw: 0.55 },
        { r: len, y: maxH * 0.58, w: maxW * 0.70, v: 1.0, sw: 0.95 },
      ];

      for (let s = 0; s < stations.length; s++) {
        const st = stations[s];
        const sh = 0.48 + st.sw * 0.46;
        positions.push(ca * st.r - px * st.w, st.y - st.w * 0.12, sa * st.r - pz * st.w);
        normals.push(-sa * 0.3, 0.92, ca * 0.3);
        uvs.push(0, st.v);
        colors.push(sh * 0.84, sh * 0.96, sh * 0.78);
        sway.push(st.sw);

        positions.push(ca * st.r + px * st.w, st.y + st.w * 0.12, sa * st.r + pz * st.w);
        normals.push(-sa * 0.3, 0.92, ca * 0.3);
        uvs.push(1, st.v);
        colors.push(sh * 0.84, sh * 0.96, sh * 0.78);
        sway.push(st.sw);
      }

      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xb8caa8),
      map: fernTex,
      alphaTest: 0.38,
      alphaToCoverage: true,
      side: THREE.DoubleSide,
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.22,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      vertexColors: true,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 0.46,
      waveScale: 0.26,
      translucency: 0.44,
      baseDarken: 0.40,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(mat);

    // Partition into 4 spatial quadrants (strictly in shaded forest groves, NEVER on sunny spawn bluff!)
    const quadBuckets: Array<{ xMin: number; xMax: number; zMin: number; zMax: number; list: Array<{ x: number; y: number; z: number }> }> = [
      { xMin: -135, xMax: -18, zMin: -110, zMax: 18, list: [] },
      { xMin: 18, xMax: 135, zMin: -110, zMax: 18, list: [] },
      { xMin: -135, xMax: -18, zMin: 18, zMax: 110, list: [] },
      { xMin: 28, xMax: 135, zMin: 18, zMax: 110, list: [] },
    ];

    let placed = 0;
    let attempts = 0;
    while (placed < totalTarget && attempts < totalTarget * 10) {
      attempts++;
      const range = 128;
      const x = (rng() - 0.5) * 2 * range;
      const z = (rng() - 0.5) * 2 * range;
      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.45 || y > 20.0) continue;
      if (terrain.getWaterDepth(x, z) > 0.04) continue;
      if (terrain.getSlope(x, z) > 0.52) continue;
      // Keep ferns strictly in deep forest shade (NOT sunny open meadow or spawn bluff!)
      if (this.isInsideOpeningCrosshairCone(x, z, 4.0)) continue;

      const bio = terrain.getBiomeWeights(x, z);
      const stoneDist = Math.hypot(x - DEFAULT_LANDMARKS[3].position.x, z - DEFAULT_LANDMARKS[3].position.z);
      const hollowBonus = stoneDist < 26 ? 0.42 : 0;
      const shadeChance = bio.forest * 0.95 + 0.08 + hollowBonus;
      if (rng() > shadeChance) continue;
      if (this.isNearLandmark(x, z, 2.6)) continue;

      const bucket = quadBuckets.find((q) => x >= q.xMin && x < q.xMax && z >= q.zMin && z < q.zMax);
      if (bucket) {
        bucket.list.push({ x, y, z });
        placed++;
      }
    }

    const dummy = this._dummy;
    const color = new THREE.Color();
    for (const q of quadBuckets) {
      if (q.list.length === 0) continue;
      const mesh = new THREE.InstancedMesh(geo, mat, q.list.length);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;

      for (let i = 0; i < q.list.length; i++) {
        const p = q.list[i];
        const sc = 0.68 + rng() * 0.78;
        dummy.position.set(p.x, p.y - 0.04, p.z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.84 + rng() * 0.26), sc);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);

        const v = 0.78 + rng() * 0.28;
        color.setRGB(0.78 * v, 0.90 * v, 0.72 * v);
        mesh.setColorAt(i, color);
      }
      mesh.count = q.list.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.undergrowthGroup.add(mesh);
    }
  }

  /**
   * Instances 18 decimated photoscanned GLTF woodland ferns thoughtfully in hero forest shade
   * (cut from 34 -> 18, saving ~40K tris! castShadow = false, deep forest green!).
   */
  private scatterPhotoscannedWoodlandFerns(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const fernModel = assets.models?.fern;
    if (!fernModel) return;

    const merged = mergeGltfModelToSingleGeometry(fernModel);
    if (!merged) return;

    const fernMat = (merged.material as THREE.MeshStandardMaterial).clone();
    fernMat.color = new THREE.Color(0x9ab08a); // Deep shaded woodland green (NEVER neon bright triangles!)
    fernMat.emissive = new THREE.Color(0x000000);
    fernMat.emissiveIntensity = 0.0;
    fernMat.roughness = 0.92;
    fernMat.metalness = 0.0;
    fernMat.envMapIntensity = 0.18;
    fernMat.alphaTest = 0.48;
    fernMat.alphaToCoverage = true;
    fernMat.transparent = false;
    fernMat.depthWrite = true;
    fernMat.side = THREE.DoubleSide;
    patchVegetationMaterial(fernMat, this.uniforms, {
      swayStrength: 0.38,
      waveScale: 0.24,
      translucency: 0.40,
      baseDarken: 0.42,
      useUvSway: true,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(fernMat);

    // Thoughtful hero forest shade anchor points (Western Standing Stones pines & Eastern Surveyor pine ridge — NEVER spawn bluff!)
    const shadeAnchors: Array<{ x: number; z: number; r: number }> = [
      { x: -48, z: 12, r: 18 },
      { x: -56, z: -16, r: 16 },
      { x: -42, z: -30, r: 14 },
      { x: 56, z: -26, r: 16 },
      { x: 62, z: 12, r: 16 },
      { x: 44, z: -44, r: 14 },
    ];

    const halves: Array<Array<{ x: number; y: number; z: number; sc: number; rot: number }>> = [[], []];
    let placed = 0;
    const targetFerns = 18; // Cut 34 -> 18 (~40K fewer tris!)

    for (let i = 0; i < 160 && placed < targetFerns; i++) {
      const anc = shadeAnchors[i % shadeAnchors.length];
      const ang = rng() * Math.PI * 2;
      const dist = Math.sqrt(rng()) * anc.r;
      const x = anc.x + Math.cos(ang) * dist;
      const z = anc.z + Math.sin(ang) * dist;
      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.5 || y > 17.5) continue;
      if (terrain.getWaterDepth(x, z) > 0.02 || terrain.getSlope(x, z) > 0.48) continue;
      if (this.isNearLandmark(x, z, 2.8)) continue;

      halves[x < 0 ? 0 : 1].push({ x, y, z, sc: 0.64 + rng() * 0.42, rot: rng() * Math.PI * 2 });
      placed++;
    }

    const dummy = this._dummy;
    for (const list of halves) {
      if (list.length === 0) continue;
      const im = new THREE.InstancedMesh(merged.geometry, fernMat, list.length);
      for (let i = 0; i < list.length; i++) {
        const f = list[i];
        dummy.position.set(f.x, f.y - 0.03, f.z);
        dummy.rotation.set(0, f.rot, 0);
        dummy.scale.setScalar(f.sc);
        dummy.updateMatrix();
        im.setMatrixAt(i, dummy.matrix);
      }
      im.count = list.length;
      im.instanceMatrix.needsUpdate = true;
      im.castShadow = false;
      im.receiveShadow = true;
      im.frustumCulled = true;
      im.computeBoundingSphere();
      this.undergrowthGroup.add(im);
    }
  }

  // ===========================================================================
  // 3. BOTANICAL ALPINE WILDFLOWERS (Daisies, Soft Lavender Lupine, Buttercups — ZERO emissive!)
  // ===========================================================================

  private buildBotanicalFlowerSprigGeometry(kind: 'lupine' | 'daisy' | 'buttercup'): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const cards =
      kind === 'lupine'
        ? [
            { ox: -0.08, oz: 0.04, h: 0.42, w: 0.16, rotY: 0.1, tiltX: 0.08 },
            { ox: 0.06, oz: -0.05, h: 0.36, w: 0.15, rotY: 1.85, tiltX: -0.10 },
            { ox: 0.02, oz: 0.07, h: 0.32, w: 0.14, rotY: 3.6, tiltX: 0.12 },
          ]
        : kind === 'daisy'
        ? [
            { ox: -0.06, oz: 0.05, h: 0.32, w: 0.23, rotY: 0.25, tiltX: 0.32 },
            { ox: 0.07, oz: -0.03, h: 0.28, w: 0.21, rotY: 2.1, tiltX: 0.28 },
            { ox: 0.0, oz: 0.02, h: 0.24, w: 0.20, rotY: 4.05, tiltX: 0.22 },
          ]
        : [
            { ox: -0.05, oz: 0.04, h: 0.24, w: 0.21, rotY: 0.4, tiltX: 0.38 },
            { ox: 0.06, oz: -0.04, h: 0.21, w: 0.19, rotY: 2.35, tiltX: 0.34 },
            { ox: 0.01, oz: 0.03, h: 0.18, w: 0.17, rotY: 4.2, tiltX: 0.26 },
          ];

    for (const c of cards) {
      const ca = Math.cos(c.rotY);
      const sa = Math.sin(c.rotY);
      const hw = c.w * 0.5;
      const leanX = Math.sin(c.tiltX) * c.h * 0.42;
      const leanZ = Math.cos(c.rotY * 2.0) * Math.abs(c.tiltX) * c.h * 0.3;
      const base = positions.length / 3;

      const pts: Array<[number, number, number, number, number, number, number]> = [
        [c.ox - ca * hw, -0.01, c.oz - sa * hw, 0, 0, 0.0, 0.56],
        [c.ox + ca * hw, -0.01, c.oz + sa * hw, 1, 0, 0.0, 0.56],
        [c.ox - ca * hw * 0.95 + leanX, c.h, c.oz - sa * hw * 0.95 + leanZ, 0, 1, 1.0, 0.96],
        [c.ox + ca * hw * 0.95 + leanX, c.h, c.oz + sa * hw * 0.95 + leanZ, 1, 1, 1.0, 0.96],
      ];

      for (let i = 0; i < 4; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.35, 0.92, ca * 0.35);
        uvs.push(p[3], p[4]);
        colors.push(p[6], p[6], p[6]);
        sway.push(p[5]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildInstancedWildflowers(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const fol = assets.foliage;
    const varieties: Array<{
      kind: 'lupine' | 'daisy' | 'buttercup';
      tex: THREE.Texture;
      count: number;
      color: number;
    }> = [
      { kind: 'lupine', tex: fol?.flowerLupineAlbedo ?? createWoodlandFernTexture(), count: 130, color: 0xdcd8e2 },
      { kind: 'daisy', tex: fol?.flowerDaisyAlbedo ?? createWoodlandFernTexture(), count: 155, color: 0xe6e2da },
      { kind: 'buttercup', tex: fol?.flowerButtercupAlbedo ?? createAlpineGrassTexture(), count: 120, color: 0xe6dec4 },
    ];

    const driftCenters: Array<{ x: number; z: number; r: number }> = [
      { x: -11, z: 29, r: 7.5 },
      { x: -5, z: 24, r: 8.5 },
      { x: 3, z: 25, r: 7.0 },
      { x: -16, z: 22, r: 8.0 },
      { x: 14, z: 23, r: 7.5 },
      { x: 22, z: 19, r: 8.0 },
      { x: -24, z: 20, r: 8.5 },
      { x: -26, z: 6, r: 9.0 },
      { x: -22, z: -8, r: 8.5 },
      { x: 50, z: 6, r: 9.0 },
      { x: 53, z: -10, r: 8.0 },
      { x: 46, z: -22, r: 9.0 },
      { x: 32, z: -28, r: 8.5 },
      { x: 16, z: -44, r: 8.5 },
      { x: -14, z: -24, r: 8.0 },
      { x: -42, z: -8, r: 9.5 },
      { x: -48, z: -24, r: 9.0 },
      { x: 8, z: 42, r: 8.5 },
    ];

    const dummy = this._dummy;

    for (const v of varieties) {
      const geo = this.buildBotanicalFlowerSprigGeometry(v.kind);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(v.color),
        map: v.tex,
        alphaTest: 0.36,
        alphaToCoverage: true,
        envMapIntensity: 0.24,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0.0,
        roughness: 0.86,
        metalness: 0.0,
        vertexColors: true,
        side: THREE.DoubleSide,
      });
      patchVegetationMaterial(mat, this.uniforms, {
        swayStrength: 0.92,
        waveScale: 0.34,
        translucency: 0.44,
        baseDarken: 0.46,
        rootSoilBlend: true,
        nightDarkenStrength: 1.0,
      });
      this.ownedMaterials.push(mat);

      const mesh = new THREE.InstancedMesh(geo, mat, v.count);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;

      let placed = 0;
      let attempts = 0;
      while (placed < v.count && attempts < v.count * 12) {
        attempts++;
        const dc = driftCenters[Math.floor(rng() * driftCenters.length)];
        const ang = rng() * Math.PI * 2;
        const rad = Math.sqrt(rng()) * dc.r;
        const x = dc.x + Math.cos(ang) * rad;
        const z = dc.z + Math.sin(ang) * rad;

        if (!terrain.isInsideBounds(x, z)) continue;
        const y = terrain.getHeight(x, z);
        if (y < 0.10 || y > 18.0) continue;
        if (terrain.getWaterDepth(x, z) > 0.03) continue;
        if (terrain.getSlope(x, z) > 0.46) continue;
        if (this.isNearLandmark(x, z, 1.7)) continue;

        const sc = 0.74 + rng() * 0.56;
        dummy.position.set(x, y - 0.02, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.85 + rng() * 0.24), sc);
        dummy.updateMatrix();
        mesh.setMatrixAt(placed, dummy.matrix);
        placed++;
      }

      mesh.count = placed;
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.undergrowthGroup.add(mesh);
    }
  }

  // ===========================================================================
  // 4. UPGRADED LUSH CURVED LAKESHORE REEDS & VELVETY BROWN CATTAILS (WITH 2.3m CAMPFIRE CLEARING!)
  // ===========================================================================

  private buildInstancedCattails(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const targetCount = 180;

    // Collect lush organic shoreline & creek bank clusters (concentrated in natural irregular pockets!)
    const sites: Array<{ x: number; y: number; z: number; sc: number; scY: number; rotY: number }> = [];
    let attempts = 0;
    while (sites.length < targetCount && attempts < targetCount * 26) {
      attempts++;
      let x: number;
      let z: number;

      if (rng() < 0.82) {
        // 8 organic shoreline reed pockets around Mirrorwater Tarn so shore looks lush, wild & natural!
        const pocketIdx = Math.floor(rng() * 8);
        const baseTheta = (pocketIdx / 8) * Math.PI * 2 + Math.sin(pocketIdx * 2.7) * 0.22;
        const theta = baseTheta + (rng() - 0.5) * 0.34;
        const radial = 0.90 + rng() * 0.26;
        x = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(theta) * WORLD_CONFIG.LAKE_RADIUS_X * radial;
        z = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(theta) * WORLD_CONFIG.LAKE_RADIUS_Z * radial;
      } else {
        const t = rng();
        const cx = WORLD_CONFIG.CREEK_START.x + (WORLD_CONFIG.CREEK_END.x - WORLD_CONFIG.CREEK_START.x) * t;
        const cz = WORLD_CONFIG.CREEK_START.z + (WORLD_CONFIG.CREEK_END.z - WORLD_CONFIG.CREEK_START.z) * t;
        x = cx + (rng() - 0.5) * 12;
        z = cz + (rng() - 0.5) * 12;
      }

      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      const waterDepth = terrain.getWaterDepth(x, z);
      if (waterDepth < -0.05 || waterDepth > 0.92 || y > 2.0 || y < -0.55) continue;

      const sc = 0.74 + rng() * 0.62;
      sites.push({
        x,
        y: Math.max(y, WORLD_CONFIG.LAKE_LEVEL - 0.22),
        z,
        sc,
        scY: sc * (0.88 + rng() * 0.28),
        rotY: rng() * Math.PI * 2,
      });
    }
    if (sites.length === 0) return;

    const dummy = this._dummy;

    // Mesh 1: Lush, gently curved 5-blade lakeshore reed/sedge cluster (curved across 3 vertical stations!)
    const rPos: number[] = [];
    const rNorm: number[] = [];
    const rUv: number[] = [];
    const rCol: number[] = [];
    const rSway: number[] = [];
    const rIdx: number[] = [];

    const bladeConfigs = [
      { ox: -0.09, oz: 0.06, az: 0.22, h: 1.18, lean: 0.30, w: 0.165 },
      { ox: 0.10, oz: -0.05, az: 1.62, h: 1.04, lean: 0.34, w: 0.158 },
      { ox: 0.02, oz: 0.10, az: 2.96, h: 1.28, lean: 0.28, w: 0.160 },
      { ox: -0.06, oz: -0.08, az: 4.34, h: 0.96, lean: 0.35, w: 0.150 },
      { ox: 0.06, oz: 0.03, az: 5.54, h: 1.12, lean: 0.32, w: 0.152 },
    ];
    for (const b of bladeConfigs) {
      const ca = Math.cos(b.az);
      const sa = Math.sin(b.az);
      const px = -sa;
      const pz = ca;
      const base = rPos.length / 3;
      const st = [
        { y: -0.04, r: 0.0, w: b.w * 0.66, v: 0.0, sw: 0.0, col: [0.26, 0.34, 0.19] as [number, number, number] },
        { y: b.h * 0.54, r: b.lean * 0.42, w: b.w, v: 0.54, sw: 0.52, col: [0.72, 0.82, 0.48] as [number, number, number] },
        { y: b.h * 0.94, r: b.lean * 1.18, w: b.w * 0.42, v: 1.0, sw: 1.0, col: [0.94, 0.90, 0.62] as [number, number, number] },
      ];
      for (let i = 0; i < 3; i++) {
        const s = st[i];
        rPos.push(b.ox + ca * s.r - px * s.w, s.y, b.oz + sa * s.r - pz * s.w);
        rNorm.push(-sa * 0.25, 0.94, ca * 0.25);
        rUv.push(0, s.v);
        rCol.push(s.col[0], s.col[1], s.col[2]);
        rSway.push(s.sw);

        rPos.push(b.ox + ca * s.r + px * s.w, s.y, b.oz + sa * s.r + pz * s.w);
        rNorm.push(-sa * 0.25, 0.94, ca * 0.25);
        rUv.push(1, s.v);
        rCol.push(s.col[0], s.col[1], s.col[2]);
        rSway.push(s.sw);
      }
      rIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
    }

    const reedGeo = new THREE.BufferGeometry();
    reedGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    reedGeo.setAttribute('normal', new THREE.Float32BufferAttribute(rNorm, 3));
    reedGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
    reedGeo.setAttribute('color', new THREE.Float32BufferAttribute(rCol, 3));
    reedGeo.setAttribute('aSway', new THREE.Float32BufferAttribute(rSway, 1));
    reedGeo.setIndex(rIdx);
    reedGeo.computeVertexNormals();

    const reedMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xeff2e4),
      map: assets.foliage?.reedBladeAlbedo ?? createAlpineGrassTexture(),
      alphaTest: 0.30,
      alphaToCoverage: true,
      envMapIntensity: 0.22,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      roughness: 0.88,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(reedMat, this.uniforms, {
      swayStrength: 0.56,
      waveScale: 0.28,
      translucency: 0.42,
      baseDarken: 0.36,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(reedMat);

    const reedMesh = new THREE.InstancedMesh(reedGeo, reedMat, sites.length);
    reedMesh.castShadow = false;
    reedMesh.receiveShadow = true;
    reedMesh.frustumCulled = true;

    const xs: number[] = [];
    const zs: number[] = [];
    const reedMats: THREE.Matrix4[] = [];
    const reedCols: (THREE.Color | null)[] = [];
    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.scale.set(s.sc, s.scY, s.sc);
      dummy.updateMatrix();
      const mClone = dummy.matrix.clone();
      reedMesh.setMatrixAt(i, mClone);
      xs.push(s.x);
      zs.push(s.z);
      reedMats.push(mClone);
      reedCols.push(null);
    }
    reedMesh.count = sites.length;
    reedMesh.instanceMatrix.needsUpdate = true;
    reedMesh.computeBoundingSphere();
    this.undergrowthGroup.add(reedMesh);
    this.registerFireCullGroup(reedMesh, xs, zs, reedMats, reedCols);
    this.shoreShadowMeshes.push(reedMesh);

    // Mesh 2: Gently curved golden-green cattail stalks & plush velvety dark-chestnut seed heads (lean low-poly!)
    const stalkGeos: THREE.BufferGeometry[] = [];
    const cattailSpecs = [
      { ox: -0.06, oz: 0.04, h: 1.26, tiltZ: 0.07, tiltX: -0.05 },
      { ox: 0.07, oz: -0.03, h: 1.44, tiltZ: -0.08, tiltX: 0.06 },
    ];
    for (const cs of cattailSpecs) {
      // Curved golden-green stalk (lean 4-sided cylinder)
      const stalkLow = new THREE.CylinderGeometry(0.011, 0.014, cs.h * 0.54, 4, 1, true);
      stalkLow.translate(0, cs.h * 0.27, 0);
      this.paintGeometryVertexColors(stalkLow, [0.14, 0.20, 0.11], [0.28, 0.36, 0.18]);
      const stalkHigh = new THREE.CylinderGeometry(0.008, 0.011, cs.h * 0.48, 4, 1, true);
      stalkHigh.translate(0, cs.h * 0.74, 0);
      stalkHigh.rotateZ(cs.tiltZ * 0.55);
      stalkHigh.translate(-Math.sin(cs.tiltZ * 0.55) * cs.h * 0.22, 0, 0);
      this.paintGeometryVertexColors(stalkHigh, [0.30, 0.38, 0.19], [0.44, 0.44, 0.24]);

      // Soft velvety chestnut-brown cylindrical seed head (open-ended 5-sided -> super lean!)
      const headX = -Math.sin(cs.tiltZ * 0.55) * cs.h * 0.44;
      const head = new THREE.CylinderGeometry(0.028, 0.026, 0.24, 5, 1, false);
      head.translate(0, cs.h - 0.14, 0);
      head.rotateZ(cs.tiltZ * 0.35);
      head.translate(headX, 0, 0);
      this.paintGeometryVertexColors(head, [0.14, 0.082, 0.048], [0.24, 0.14, 0.082]);

      const mergedOne = this.mergeSimpleColoredGeometries([stalkLow, stalkHigh, head]);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(cs.ox, 0, cs.oz),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(cs.tiltX, 0, cs.tiltZ)),
        new THREE.Vector3(1, 1, 1)
      );
      mergedOne.applyMatrix4(m);
      stalkGeos.push(mergedOne);
    }
    const cattailGeo = this.mergeSimpleColoredGeometries(stalkGeos);
    for (const g of stalkGeos) g.dispose();

    const cattailMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.22,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
    });
    patchVegetationMaterial(cattailMat, this.uniforms, {
      swayStrength: 0.54,
      waveScale: 0.28,
      translucency: 0.20,
      baseDarken: 0.46,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(cattailMat);

    const cattailMesh = new THREE.InstancedMesh(cattailGeo, cattailMat, sites.length);
    cattailMesh.castShadow = false;
    cattailMesh.receiveShadow = true;
    cattailMesh.frustumCulled = true;

    const catMats: THREE.Matrix4[] = [];
    for (let i = 0; i < sites.length; i++) {
      const mClone = reedMats[i];
      cattailMesh.setMatrixAt(i, mClone);
      catMats.push(mClone);
    }
    cattailMesh.count = sites.length;
    cattailMesh.instanceMatrix.needsUpdate = true;
    cattailMesh.computeBoundingSphere();
    this.undergrowthGroup.add(cattailMesh);
    this.registerFireCullGroup(cattailMesh, xs, zs, catMats, reedCols);
    this.shoreShadowMeshes.push(cattailMesh);
  }

  // ===========================================================================
  // 5. BATCHED INSTANCEDMESH RESOURCE POOLS (im.count = usedSlots -> ZERO WASTE TRIS!)
  // ===========================================================================

  private buildResourcePools(assets: LoadedAssets): void {
    const bark = assets.bark;
    const wood = assets.wood;
    const rock = assets.terrain?.rock;

    const woodAoUv1 = cloneAoMapForUv1(wood?.ao ?? bark?.ao);
    const rockAoUv1 = cloneAoMapForUv1(rock?.ao);

    // Shared pooled contact shadow InstancedMesh (stronger grounded contact AO + polygonOffset!)
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.68,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    this.resourceShadowMat = shadowMat;
    this.ownedMaterials.push(shadowMat);
    this.resourceShadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, this.resourceShadowCapacity);
    this.resourceShadowMesh.castShadow = false;
    this.resourceShadowMesh.receiveShadow = false;
    this.resourceShadowMesh.frustumCulled = false;
    this.resourceShadowMesh.count = 0;
    this.resourceShadowMesh.visible = false;
    this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
    this.resourcesGroup.add(this.resourceShadowMesh);

    // Material 1: Bark/Timber branch PBR
    const branchMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc7b49e),
      map: bark?.albedo ?? wood?.albedo ?? null,
      normalMap: bark?.normal ?? wood?.normal ?? null,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.94,
      aoMap: woodAoUv1,
      aoMapIntensity: 0.86,
      envMapIntensity: 0.40,
      vertexColors: true,
    });
    this.ownedMaterials.push(branchMat);

    // Material 2: Cool alpine granite stone PBR
    const stoneMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xccd2d8),
      map: rock?.albedo ?? null,
      normalMap: rock?.normal ?? null,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: rock?.roughness ?? null,
      roughness: 0.90,
      aoMap: rockAoUv1,
      aoMapIntensity: 0.88,
      envMapIntensity: 0.42,
      vertexColors: true,
    });
    this.ownedMaterials.push(stoneMat);

    // Material 3: Weathered bleached driftwood PBR
    const driftwoodMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc4bbb0),
      map: wood?.albedo ?? null,
      normalMap: wood?.normal ?? null,
      roughnessMap: wood?.roughness ?? null,
      roughness: 0.95,
      aoMap: woodAoUv1,
      aoMapIntensity: 0.82,
      envMapIntensity: 0.40,
      vertexColors: true,
    });
    this.ownedMaterials.push(driftwoodMat);

    // Material 4: Matte botanical berry-bush wood & tiny tucked matte berries (ZERO emissive!)
    const bushWoodBerryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd8d0c4),
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.28,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
    });
    this.ownedMaterials.push(bushWoodBerryMat);

    // Material 5: Delicate organic feathery alpine blueberry sprigs (ZERO spiky sphere, ZERO emissive!)
    const bushLeafMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe2ead8),
      map: assets.foliage?.berryLeafAlbedo ?? assets.foliage?.shrubLeafAlbedo ?? createWoodlandFernTexture(),
      alphaTest: 0.34,
      alphaToCoverage: true,
      envMapIntensity: 0.22,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      roughness: 0.90,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(bushLeafMat, this.uniforms, {
      swayStrength: 0.44,
      waveScale: 0.28,
      translucency: 0.42,
      baseDarken: 0.54,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(bushLeafMat);

    // Material 6: Botanical Alpine Sage / Wild Yarrow veined leaf cutout (KILLED flat bright-green triangle herb!)
    const herbSageMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf0f2e6),
      map: assets.foliage?.herbSageAlbedo ?? createWoodlandFernTexture(),
      alphaTest: 0.34,
      alphaToCoverage: true,
      envMapIntensity: 0.22,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      roughness: 0.90,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(herbSageMat, this.uniforms, {
      swayStrength: 0.42,
      waveScale: 0.34,
      translucency: 0.38,
      baseDarken: 0.52,
      rootSoilBlend: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(herbSageMat);

    // Material 7: Woodland mushrooms (matte natural organic vertexColors — ZERO emissive!)
    const organicMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe2dcd2),
      vertexColors: true,
      roughness: 0.88,
      metalness: 0.0,
      envMapIntensity: 0.28,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    this.ownedMaterials.push(organicMat);

    // Build each pooled InstancedMesh with im.count initialized to 0 -> set to exact usedSlots!
    const addPool = (
      kind: HarvestableKind,
      parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }>,
      capacity: number,
      shadowRadius: number,
      castsDaylightShadow = false
    ) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (const part of parts) {
        ensureUv1(part.geo);
        const im = new THREE.InstancedMesh(part.geo, part.mat, capacity);
        im.castShadow = castsDaylightShadow;
        if (castsDaylightShadow) {
          this.shadowCastingResourceMeshes.push(im);
        }
        im.receiveShadow = true;
        im.frustumCulled = true;
        im.count = 0; // CRITICAL FIX: ZERO zero-scaled degenerate triangles!
        im.visible = false;
        im.instanceMatrix.needsUpdate = true;
        this.resourcesGroup.add(im);
        meshes.push(im);
      }
      this.resourcePools.set(kind, {
        meshes,
        capacity,
        usedSlots: 0,
        freeDynamicSlots: [],
        activeIds: new Array(capacity).fill(null),
        shadowRadius,
      });
    };

    addPool('branch', [{ geo: this.buildBranchResourceGeometry(), mat: branchMat }], 96, 1.25, true);
    addPool('stone', [{ geo: this.buildStoneResourceGeometry(), mat: stoneMat }], 76, 1.05, true);
    addPool(
      'berry_bush',
      [
        { geo: this.buildBerryBushWoodAndBerriesGeometry(), mat: bushWoodBerryMat },
        { geo: this.buildBerryBushLeavesGeometry(), mat: bushLeafMat },
      ],
      24,
      1.25,
      false
    );
    addPool('mushroom', [{ geo: this.buildMushroomResourceGeometry(), mat: organicMat }], 24, 0.92, false);
    addPool('herb', [{ geo: this.buildHerbResourceGeometry(), mat: herbSageMat }], 22, 0.95, false);
    addPool('driftwood', [{ geo: this.buildDriftwoodResourceGeometry(), mat: driftwoodMat }], 16, 1.65, true);
  }

  // --- Sculpted, Natural Botanical Resource Geometries ---

  private buildBranchResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const addLimb = (r0: number, r1: number, len: number, pos: [number, number, number], rot: [number, number, number], col: [number, number, number]) => {
      const g = new THREE.CylinderGeometry(r0, r1, len, 6);
      this.paintGeometryVertexColors(g, col, [col[0] * 1.12, col[1] * 1.10, col[2] * 1.04]);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(...pos),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
        new THREE.Vector3(1, 1, 1)
      );
      g.applyMatrix4(m);
      parts.push(g);
    };

    addLimb(0.025, 0.035, 1.04, [0, 0.042, 0], [0, 0.08, Math.PI / 2], [0.44, 0.36, 0.28]);
    addLimb(0.016, 0.023, 0.46, [0.18, 0.065, 0.14], [0.22, 0.65, 1.12], [0.40, 0.33, 0.25]);
    addLimb(0.015, 0.021, 0.40, [-0.22, 0.052, -0.12], [-0.15, -0.82, 1.32], [0.38, 0.31, 0.24]);
    const tip = new THREE.ConeGeometry(0.028, 0.14, 5);
    this.paintGeometryVertexColors(tip, [0.78, 0.68, 0.52], [0.88, 0.80, 0.64]);
    tip.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(0.56, 0.042, 0),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, -Math.PI / 2)),
        new THREE.Vector3(1, 1, 1)
      )
    );
    parts.push(tip);

    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  private buildStoneResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const addCobble = (
      r: number,
      pos: [number, number, number],
      scale: [number, number, number],
      rot: [number, number, number],
      colA: [number, number, number],
      colB: [number, number, number]
    ) => {
      const g = new THREE.DodecahedronGeometry(r, 0);
      const p = g.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        const vx = p.getX(i);
        const vy = p.getY(i);
        const vz = p.getZ(i);
        const n = 1.0 + Math.sin(vx * 19.3 + vy * 13.7 + vz * 17.1) * 0.12;
        p.setXYZ(i, vx * n, vy * n, vz * n);
      }
      g.computeVertexNormals();
      this.paintGeometryVertexColors(g, colA, colB);
      g.applyMatrix4(
        new THREE.Matrix4().compose(
          new THREE.Vector3(...pos),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
          new THREE.Vector3(...scale)
        )
      );
      parts.push(g);
    };

    addCobble(0.22, [0, 0.11, 0], [1.28, 0.66, 0.96], [0.15, 0.4, -0.1], [0.58, 0.61, 0.65], [0.76, 0.79, 0.82]);
    addCobble(0.15, [0.21, 0.07, 0.12], [1.18, 0.70, 0.92], [0.1, 1.2, 0.2], [0.42, 0.50, 0.38], [0.62, 0.66, 0.60]);
    addCobble(0.11, [-0.18, 0.06, 0.15], [1.12, 0.62, 1.0], [-0.1, 0.8, 0.1], [0.54, 0.57, 0.61], [0.74, 0.76, 0.80]);

    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  /**
   * Softened organic Alpine Blueberry & Lingonberry Bush — Part A:
   * Delicate low arching woody twigs + tiny tucked matte dark-crimson/indigo berries (ZERO spiky sphere, ZERO glow!).
   */
  private buildBerryBushWoodAndBerriesGeometry(): THREE.BufferGeometry {
    const rng = createRng(44129);
    const parts: THREE.BufferGeometry[] = [];

    // 7 slender low-curving woody stems
    for (let i = 0; i < 7; i++) {
      const az = (i / 7) * Math.PI * 2 + rng() * 0.34;
      const rad = 0.14 + (i % 3) * 0.10;
      const h = 0.22 + rng() * 0.16;
      const stem = new THREE.CylinderGeometry(0.005, 0.012, h, 4);
      this.paintGeometryVertexColors(stem, [0.15, 0.11, 0.08], [0.24, 0.18, 0.13]);
      stem.applyMatrix4(
        new THREE.Matrix4().compose(
          new THREE.Vector3(Math.cos(az) * rad * 0.55, h * 0.42, Math.sin(az) * rad * 0.55),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(az) * 0.56, az, -Math.cos(az) * 0.56)),
          new THREE.Vector3(1, 1, 1)
        )
      );
      parts.push(stem);
    }

    // 4 tiny tucked clusters of small matte dark-crimson lingonberries & dusty dark-indigo blueberries tucked inside foliage!
    const smallBerryGeo = new THREE.IcosahedronGeometry(0.019, 0);
    for (let c = 0; c < 4; c++) {
      const az = (c / 4) * Math.PI * 2 + rng() * 0.45;
      const rad = 0.16 + rng() * 0.13;
      const by = 0.18 + rng() * 0.16;
      const isBlue = c % 2 === 0;

      for (let b = 0; b < 3; b++) {
        const bAng = (b / 3) * Math.PI * 2 + rng() * 0.4;
        const bDist = 0.022 + rng() * 0.024;
        const berry = smallBerryGeo.clone();
        const v = 0.84 + rng() * 0.22;
        if (isBlue) {
          this.paintGeometryVertexColors(berry, [0.07 * v, 0.08 * v, 0.14 * v], [0.13 * v, 0.15 * v, 0.24 * v]);
        } else {
          this.paintGeometryVertexColors(berry, [0.18 * v, 0.03 * v, 0.045 * v], [0.34 * v, 0.065 * v, 0.10 * v]);
        }
        const sc = 0.78 + rng() * 0.30;
        berry.applyMatrix4(
          new THREE.Matrix4().compose(
            new THREE.Vector3(Math.cos(az) * rad + Math.cos(bAng) * bDist, by + (rng() - 0.5) * 0.04, Math.sin(az) * rad + Math.sin(bAng) * bDist),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(rng(), rng(), rng())),
            new THREE.Vector3(sc, sc * 0.94, sc)
          )
        );
        parts.push(berry);
      }
    }
    smallBerryGeo.dispose();

    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  /**
   * Softened organic Alpine Blueberry Bush — Part B:
   * 16 gracefully arching feathery sprigs in 3 low natural mounds (replaces rigid spiky hedgehog ball!).
   */
  private buildBerryBushLeavesGeometry(): THREE.BufferGeometry {
    const rng = createRng(88319);
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    // 3 asymmetric low arching sub-mounds -> natural wild alpine bilberry shrub silhouette!
    const mounds = [
      { cx: 0.0, cz: 0.0, r: 0.14, hScale: 1.0, count: 6 },
      { cx: 0.18, cz: 0.10, r: 0.13, hScale: 0.82, count: 5 },
      { cx: -0.16, cz: -0.11, r: 0.12, hScale: 0.76, count: 5 },
    ];

    for (const m of mounds) {
      for (let i = 0; i < m.count; i++) {
        const frac = i / m.count;
        const az = (i / m.count) * Math.PI * 2 + rng() * 0.45;
        const ca = Math.cos(az);
        const sa = Math.sin(az);
        const r0 = m.r * (0.25 + frac * 0.85);
        const ox = m.cx + ca * r0;
        const oz = m.cz + sa * r0;
        const oy = 0.02 + (1 - frac) * 0.10 * m.hScale;
        const h = (0.26 + rng() * 0.12) * m.hScale;
        const w = 0.28 + rng() * 0.10;
        const hw = w * 0.5;
        const lean = (0.16 + frac * 0.14) * m.hScale;
        const sh = 0.56 + (1 - frac) * 0.36;
        const base = positions.length / 3;

        // 2-segment gracefully arching leafy sprig (soft curving tips, ZERO sharp stiff spikes!)
        const pts: Array<[number, number, number, number, number, number, number]> = [
          [ox - sa * hw * 0.85, oy, oz + ca * hw * 0.85, 0, 0, 0.0, sh * 0.46],
          [ox + sa * hw * 0.85, oy, oz - ca * hw * 0.85, 1, 0, 0.0, sh * 0.46],
          [ox + ca * lean * 0.45 - sa * hw * 1.0, oy + h * 0.58, oz + sa * lean * 0.45 + ca * hw * 1.0, 0, 0.58, 0.55, sh * 0.88],
          [ox + ca * lean * 0.45 + sa * hw * 1.0, oy + h * 0.58, oz + sa * lean * 0.45 - ca * hw * 1.0, 1, 0.58, 0.55, sh * 0.88],
          [ox + ca * lean * 1.05 - sa * hw * 0.80, oy + h * 0.90, oz + sa * lean * 1.05 + ca * hw * 0.80, 0.08, 1.0, 1.0, sh * 1.00],
          [ox + ca * lean * 1.05 + sa * hw * 0.80, oy + h * 0.90, oz + sa * lean * 1.05 - ca * hw * 0.80, 0.92, 1.0, 1.0, sh * 1.00],
        ];
        for (let k = 0; k < 6; k++) {
          const p = pts[k];
          positions.push(p[0], p[1], p[2]);
          normals.push(ca * 0.30, 0.94, sa * 0.30);
          uvs.push(p[3], p[4]);
          colors.push(p[6] * 0.82, p[6] * 0.96, p[6] * 0.76);
          sway.push(p[5]);
        }
        indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
        indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildMushroomResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const specs = [
      { x: 0, z: 0, capR: 0.125, h: 0.16, tilt: 0.06 },
      { x: 0.18, z: 0.12, capR: 0.092, h: 0.125, tilt: -0.14 },
      { x: -0.15, z: 0.14, capR: 0.078, h: 0.105, tilt: 0.16 },
    ];
    for (const m of specs) {
      const stem = new THREE.CylinderGeometry(m.capR * 0.30, m.capR * 0.42, m.h, 7);
      this.paintGeometryVertexColors(stem, [0.52, 0.46, 0.37], [0.78, 0.73, 0.63]);
      stem.translate(m.x, m.h * 0.5, m.z);

      const cap = new THREE.SphereGeometry(m.capR, 9, 6, 0, Math.PI * 2, 0, Math.PI * 0.58);
      this.paintGeometryVertexColors(cap, [0.26, 0.15, 0.08], [0.54, 0.32, 0.16]);
      cap.scale(1.08, 0.72, 1.08);
      cap.translate(m.x - Math.sin(m.tilt) * m.h * 0.4, m.h * 0.92, m.z);

      parts.push(stem, cap);
    }
    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  /**
   * Graceful multi-stemmed botanical Alpine Sage & Wild Yarrow herb!
   * Uses curved, arching serrated veined alpha-cutout leaf clusters mapped with `herbSageAlbedo` (ZERO bright green flat triangles!).
   */
  private buildHerbResourceGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    // 5 gracefully arching intersecting botanical sage/yarrow stems (2 curved quads each = 20 tris!)
    const stemSpecs = [
      { ox: 0.0, oz: 0.0, az: 0.15, h: 0.36, w: 0.28, lean: 0.07 },
      { ox: 0.03, oz: -0.02, az: 1.38, h: 0.34, w: 0.27, lean: 0.08 },
      { ox: -0.03, oz: 0.03, az: 2.64, h: 0.30, w: 0.25, lean: 0.09 },
      { ox: 0.02, oz: 0.04, az: 3.88, h: 0.27, w: 0.24, lean: 0.10 },
      { ox: -0.04, oz: -0.03, az: 5.18, h: 0.25, w: 0.23, lean: 0.10 },
    ];

    for (const s of stemSpecs) {
      const ca = Math.cos(s.az);
      const sa = Math.sin(s.az);
      const hw = s.w * 0.5;
      const base = positions.length / 3;

      const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
        [s.ox - ca * hw * 0.85, -0.01, s.oz - sa * hw * 0.85, 0.0, 0.0, 0.0, [0.46, 0.54, 0.40]],
        [s.ox + ca * hw * 0.85, -0.01, s.oz + sa * hw * 0.85, 1.0, 0.0, 0.0, [0.46, 0.54, 0.40]],
        [s.ox - ca * hw * 0.94 + sa * s.lean * 0.42, s.h * 0.56, s.oz - sa * hw * 0.94 - ca * s.lean * 0.42, 0.02, 0.56, 0.55, [0.80, 0.90, 0.74]],
        [s.ox + ca * hw * 0.94 + sa * s.lean * 0.42, s.h * 0.56, s.oz + sa * hw * 0.94 - ca * s.lean * 0.42, 0.98, 0.56, 0.55, [0.80, 0.90, 0.74]],
        [s.ox - ca * hw * 0.82 + sa * s.lean, s.h, s.oz - sa * hw * 0.82 - ca * s.lean, 0.08, 1.0, 1.0, [0.98, 1.02, 0.90]],
        [s.ox + ca * hw * 0.82 + sa * s.lean, s.h, s.oz + sa * hw * 0.82 - ca * s.lean, 0.92, 1.0, 1.0, [0.98, 1.02, 0.90]],
      ];
      for (let i = 0; i < 6; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.26, 0.94, ca * 0.26);
        uvs.push(p[3], p[4]);
        colors.push(p[6][0], p[6][1], p[6][2]);
        sway.push(p[5]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildDriftwoodResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const log = new THREE.CylinderGeometry(0.10, 0.14, 1.54, 8);
    this.paintGeometryVertexColors(log, [0.52, 0.48, 0.42], [0.76, 0.72, 0.66]);
    log.rotateZ(Math.PI / 2);
    log.translate(0, 0.13, 0);
    parts.push(log);

    const limb = new THREE.CylinderGeometry(0.046, 0.068, 0.60, 6);
    this.paintGeometryVertexColors(limb, [0.56, 0.52, 0.46], [0.74, 0.70, 0.64]);
    limb.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(0.22, 0.24, 0.12),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.45, 0.2, 0.85)),
        new THREE.Vector3(1, 1, 1)
      )
    );
    parts.push(limb);

    const side = new THREE.CylinderGeometry(0.032, 0.048, 0.54, 6);
    this.paintGeometryVertexColors(side, [0.44, 0.39, 0.33], [0.62, 0.57, 0.51]);
    side.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(-0.36, 0.18, -0.14),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.35, -0.4, 1.05)),
        new THREE.Vector3(1, 1, 1)
      )
    );
    parts.push(side);

    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  // ===========================================================================
  // 6. POPULATE & MANAGE HARVESTABLE RESOURCE NODES (100% Backwards-Compatible API!)
  // ===========================================================================

  private populateResources(terrain: ITerrainSystem, rng: () => number): void {
    let idCounter = 1;
    const spawnNode = (kind: HarvestableKind, x: number, z: number, amount: number) => {
      const y = terrain.getHeight(x, z);
      const waterDepth = terrain.getWaterDepth(x, z);
      // Keep harvestable pickups strictly on valley meadow/shoreline (y <= 11.5m) — ZERO black dots on bare Frostspire slope!
      if (waterDepth > 0.16 || y < 0.02 || y > 11.5 || !terrain.isInsideBounds(x, z)) return false;
      const node: ResourceNode = {
        id: `res_${kind}_${idCounter++}`,
        kind,
        x,
        y,
        z,
        amount,
        collected: false,
        respawnTimer: 0,
      };
      if (!this.activateResourceInPool(node, rng() * Math.PI * 2, rng() * Math.PI * 2, false)) {
        return false;
      }
      this.resources.push(node);
      return true;
    };

    // 1. Guaranteed starter resources placed >= 4.5m to the LEFT/RIGHT flanks & behind Spawn (-14, 38)!
    //    ZERO pickups directly under the opening frame-1 crosshair (`02_gameplay_spawn.jpg` has NO `[E] 拾取溪石` popup!)
    const sx = WORLD_CONFIG.SPAWN_POS.x;
    const sz = WORLD_CONFIG.SPAWN_POS.z;
    const starters: Array<{ kind: HarvestableKind; dx: number; dz: number; amt: number }> = [
      // Left flank (>= 4.8m cleanly left of crosshair)
      { kind: 'stone', dx: -5.2, dz: -1.2, amt: 2 },
      { kind: 'branch', dx: -5.4, dz: -2.4, amt: 2 },
      { kind: 'branch', dx: -4.8, dz: 1.8, amt: 2 },
      { kind: 'herb', dx: -5.8, dz: -4.2, amt: 2 },
      { kind: 'berry_bush', dx: -6.6, dz: -3.5, amt: 4 },
      { kind: 'mushroom', dx: -7.4, dz: -1.2, amt: 3 },
      // Right flank (>= 4.8m cleanly right of crosshair)
      { kind: 'stone', dx: 4.9, dz: -1.4, amt: 2 },
      { kind: 'branch', dx: 5.2, dz: 1.2, amt: 2 },
      { kind: 'herb', dx: 5.6, dz: -3.6, amt: 2 },
      { kind: 'berry_bush', dx: 6.8, dz: -1.0, amt: 4 },
      { kind: 'mushroom', dx: 7.4, dz: -4.5, amt: 3 },
      // Behind & outer trail edges (100% outside frame-1 forward crosshair!)
      { kind: 'branch', dx: -1.4, dz: 4.6, amt: 2 },
      { kind: 'stone', dx: 2.5, dz: 4.8, amt: 2 },
      { kind: 'branch', dx: -7.2, dz: -7.2, amt: 2 },
      { kind: 'stone', dx: 7.4, dz: -7.0, amt: 2 },
    ];
    for (const st of starters) {
      spawnNode(st.kind, sx + st.dx, sz + st.dz, st.amt);
    }

    // 2. Valley-wide wilderness foraging ecology
    const quotas: Array<{
      kind: HarvestableKind;
      target: number;
      amount: number;
      prefer: (x: number, z: number) => boolean;
    }> = [
      {
        kind: 'branch',
        target: 32,
        amount: 2,
        prefer: (x, z) => (terrain.getBiomeWeights(x, z).forest + terrain.getBiomeWeights(x, z).grass) > 0.55,
      },
      {
        kind: 'stone',
        target: 24,
        amount: 2,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          const ld = terrain.getLakeDistance(x, z);
          return b.gravel > 0.2 || b.rock > 0.25 || ld < 14 || Math.hypot(x - sx, z - sz) < 45;
        },
      },
      {
        kind: 'berry_bush',
        target: 16,
        amount: 4,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          return b.grass > 0.35 || b.forest > 0.35;
        },
      },
      {
        kind: 'mushroom',
        target: 16,
        amount: 3,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          const stoneD = Math.hypot(x - DEFAULT_LANDMARKS[3].position.x, z - DEFAULT_LANDMARKS[3].position.z);
          return b.forest > 0.4 || stoneD < 22;
        },
      },
      {
        kind: 'herb',
        target: 14,
        amount: 2,
        prefer: (x, z) => {
          const stoneD = Math.hypot(x - DEFAULT_LANDMARKS[3].position.x, z - DEFAULT_LANDMARKS[3].position.z);
          return stoneD < 28 || terrain.getBiomeWeights(x, z).grass > 0.45;
        },
      },
      {
        kind: 'driftwood',
        target: 12,
        amount: 3,
        prefer: (x, z) => {
          const ld = terrain.getLakeDistance(x, z);
          return ld > 0.3 && ld < 5.5;
        },
      },
    ];

    for (const q of quotas) {
      let placed = 0;
      let attempts = 0;
      while (placed < q.target && attempts < q.target * 16) {
        attempts++;
        let x: number;
        let z: number;
        if (q.kind === 'driftwood') {
          const theta = rng() * Math.PI * 2;
          const r = 0.94 + rng() * 0.22;
          x = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(theta) * WORLD_CONFIG.LAKE_RADIUS_X * r;
          z = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(theta) * WORLD_CONFIG.LAKE_RADIUS_Z * r;
        } else {
          const inCore = rng() < 0.78;
          const range = inCore ? 95 : 155;
          x = (rng() - 0.5) * 2 * range + 2;
          z = (rng() - 0.5) * 2 * range + 4;
        }

        // Never let a random pickup land inside the opening spawn crosshair cone!
        if (this.isInsideOpeningCrosshairCone(x, z, 2.0)) continue;
        if (!q.prefer(x, z)) continue;
        if (this.isNearLandmark(x, z, 1.2)) continue;

        let tooClose = false;
        for (const existing of this.resources) {
          if (Math.hypot(existing.x - x, existing.z - z) < 2.4) {
            tooClose = true;
            break;
          }
        }
        if (tooClose) continue;

        if (spawnNode(q.kind, x, z, q.amount)) placed++;
      }
    }
  }

  private activateResourceInPool(
    node: ResourceNode,
    rotY: number,
    shadowScaleJitter: number,
    isDynamic: boolean
  ): boolean {
    const kind = node.kind as HarvestableKind;
    const pool = this.resourcePools.get(kind);
    if (!pool) return false;

    let slot = -1;
    if (isDynamic && pool.freeDynamicSlots.length > 0) {
      slot = pool.freeDynamicSlots.pop()!;
    } else if (pool.usedSlots < pool.capacity) {
      slot = pool.usedSlots++;
    } else if (pool.freeDynamicSlots.length > 0) {
      slot = pool.freeDynamicSlots.pop()!;
    } else {
      return false;
    }

    let shadowSlot = -1;
    if (isDynamic && this.freeDynamicShadowSlots.length > 0) {
      shadowSlot = this.freeDynamicShadowSlots.pop()!;
    } else if (this.resourceShadowUsed < this.resourceShadowCapacity) {
      shadowSlot = this.resourceShadowUsed++;
    } else if (this.freeDynamicShadowSlots.length > 0) {
      shadowSlot = this.freeDynamicShadowSlots.pop()!;
    }

    const scaleJitter = 0.88 + (shadowScaleJitter / (Math.PI * 2)) * 0.28;
    const baseMatrix = new THREE.Matrix4().compose(
      new THREE.Vector3(node.x, node.y, node.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, 0)),
      new THREE.Vector3(scaleJitter, scaleJitter * (0.92 + (rotY / (Math.PI * 2)) * 0.16), scaleJitter)
    );
    const sRad = pool.shadowRadius * scaleJitter;
    const shadowMatrix = new THREE.Matrix4().compose(
      new THREE.Vector3(node.x, node.y + 0.025, node.z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0, rotY, 0)),
      new THREE.Vector3(sRad, 1, sRad)
    );

    for (const m of pool.meshes) {
      m.setMatrixAt(slot, baseMatrix);
      m.count = pool.usedSlots;
      m.visible = pool.usedSlots > 0;
      m.instanceMatrix.needsUpdate = true;
      if (isDynamic) {
        if (!m.boundingSphere) m.computeBoundingSphere();
        else m.boundingSphere.expandByPoint(new THREE.Vector3(node.x, node.y, node.z));
      }
    }
    if (this.resourceShadowMesh && shadowSlot >= 0) {
      this.resourceShadowMesh.setMatrixAt(shadowSlot, shadowMatrix);
      this.resourceShadowMesh.count = this.resourceShadowUsed;
      this.resourceShadowMesh.visible = this.resourceShadowUsed > 0;
      this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
    }

    pool.activeIds[slot] = node.id;
    this.resourceBindings.set(node.id, {
      node,
      kind,
      slot,
      shadowSlot,
      baseMatrix,
      shadowMatrix,
      isDynamic,
    });
    return true;
  }

  public collectResource(id: string): void {
    const node = this.resources.find((r) => r.id === id);
    if (!node || node.collected) return;
    node.collected = true;
    node.respawnTimer = 165;

    const binding = this.resourceBindings.get(id);
    if (!binding) return;
    const pool = this.resourcePools.get(binding.kind);
    if (pool) {
      for (const m of pool.meshes) {
        m.setMatrixAt(binding.slot, ZERO_MATRIX);
        m.instanceMatrix.needsUpdate = true;
      }
    }
    if (this.resourceShadowMesh && binding.shadowSlot >= 0) {
      this.resourceShadowMesh.setMatrixAt(binding.shadowSlot, ZERO_MATRIX);
      this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
    }
  }

  public spawnBranchAt(x: number, y: number, z: number): void {
    const gy = this.terrain ? this.terrain.getHeight(x, z) : y;
    const rng = createRng((x * 7385 + z * 1934 + this.dynamicIdCounter * 97) >>> 0);
    const node: ResourceNode = {
      id: `res_dyn_branch_${this.dynamicIdCounter++}`,
      kind: 'branch',
      x,
      y: gy,
      z,
      amount: 2,
      collected: false,
      respawnTimer: 0,
    };
    if (this.activateResourceInPool(node, rng() * Math.PI * 2, rng() * Math.PI * 2, true)) {
      this.resources.push(node);
      this.dynamicResourceIds.push(node.id);
    }
  }

  public spawnStoneAt(x: number, y: number, z: number): void {
    const gy = this.terrain ? this.terrain.getHeight(x, z) : y;
    const rng = createRng((x * 5197 + z * 4211 + this.dynamicIdCounter * 131) >>> 0);
    const node: ResourceNode = {
      id: `res_dyn_stone_${this.dynamicIdCounter++}`,
      kind: 'stone',
      x,
      y: gy,
      z,
      amount: 2,
      collected: false,
      respawnTimer: 0,
    };
    if (this.activateResourceInPool(node, rng() * Math.PI * 2, rng() * Math.PI * 2, true)) {
      this.resources.push(node);
      this.dynamicResourceIds.push(node.id);
    }
  }

  // ===========================================================================
  // 7. CAMPFIRE PROXIMITY CLEARING (2.3m RADIUS — ZERO GC!)
  // ===========================================================================

  private isPointNearAnyFire(x: number, z: number): boolean {
    for (let i = 0; i < this._activeFireCount; i++) {
      const f = this._activeFirePool[i];
      const dx = x - f.x;
      const dz = z - f.z;
      if (dx * dx + dz * dz < CAMPFIRE_CLEAR_RADIUS_SQ) return true;
    }
    return false;
  }

  public setActiveFires(
    fires: ReadonlyArray<Vec3 | { pos: Vec3 } | { x: number; z: number }>
  ): void {
    this._externalFireProvided = true;
    this._activeFireCount = Math.min(MAX_TRACKED_FIRES, fires.length);
    for (let i = 0; i < this._activeFireCount; i++) {
      const item = fires[i] as { x?: number; y?: number; z?: number; pos?: Vec3 };
      const dst = this._activeFirePool[i];
      if (item.pos) {
        dst.x = item.pos.x;
        dst.y = item.pos.y;
        dst.z = item.pos.z;
      } else {
        dst.x = item.x ?? 0;
        dst.y = item.y ?? 0;
        dst.z = item.z ?? 0;
      }
    }
  }

  /**
   * Zero-GC fallback discovery of visible active Campfire_* / SummitBeacon_* objects in the scene
   * if the caller has not explicitly passed `activeFires`!
   */
  private scanSceneForActiveCampfires(): void {
    if (!this.cachedScene && this.group.parent) {
      this.cachedScene = this.group.parent;
    }
    if (!this.cachedScene) return;

    let count = 0;
    const sceneRoot = this.cachedScene;
    // Check top-level scene children and one level down (e.g. VfxAndWildlifeSystem.group.children)
    const scanList = (parent: THREE.Object3D) => {
      const kids = parent.children;
      for (let i = 0; i < kids.length && count < MAX_TRACKED_FIRES; i++) {
        const obj = kids[i];
        if (!obj.visible) continue;
        if (obj.name.startsWith('Campfire_') || obj.name.startsWith('SummitBeacon_')) {
          // Check if campfire has an active visible PointLight child (or no light children yet -> active!)
          let hasLight = false;
          let lightVisible = true;
          for (let c = 0; c < obj.children.length; c++) {
            const ch = obj.children[c];
            if (ch instanceof THREE.PointLight) {
              hasLight = true;
              lightVisible = ch.visible && ch.intensity > 0.01;
              break;
            }
          }
          if (!hasLight || lightVisible) {
            obj.getWorldPosition(this._tmpFireVec);
            const dst = this._activeFirePool[count++];
            dst.x = this._tmpFireVec.x;
            dst.y = this._tmpFireVec.y;
            dst.z = this._tmpFireVec.z;
          }
        } else if (obj.name === 'VfxAndWildlifeSystem' || obj.type === 'Group') {
          // Quick shallow scan for nested campfire container groups
          for (let j = 0; j < obj.children.length && count < MAX_TRACKED_FIRES; j++) {
            const sub = obj.children[j];
            if (!sub.visible) continue;
            if (sub.name.startsWith('Campfire_') || sub.name.startsWith('SummitBeacon_')) {
              let lightVisible = true;
              for (let c = 0; c < sub.children.length; c++) {
                const ch = sub.children[c];
                if (ch instanceof THREE.PointLight) {
                  lightVisible = ch.visible && ch.intensity > 0.01;
                  break;
                }
              }
              if (lightVisible) {
                sub.getWorldPosition(this._tmpFireVec);
                const dst = this._activeFirePool[count++];
                dst.x = this._tmpFireVec.x;
                dst.y = this._tmpFireVec.y;
                dst.z = this._tmpFireVec.z;
              }
            }
          }
        }
      }
    };

    scanList(sceneRoot);
    this._activeFireCount = count;
  }

  private applyCampfireVegetationClearance(): void {
    let changed = this._activeFireCount !== this._prevFireCount;
    if (!changed) {
      for (let i = 0; i < this._activeFireCount; i++) {
        const a = this._activeFirePool[i];
        const b = this._prevFirePool[i];
        const dx = a.x - b.x;
        const dz = a.z - b.z;
        if (dx * dx + dz * dz > 0.04) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) return;

    this._prevFireCount = this._activeFireCount;
    for (let i = 0; i < this._activeFireCount; i++) {
      this._prevFirePool[i].x = this._activeFirePool[i].x;
      this._prevFirePool[i].y = this._activeFirePool[i].y;
      this._prevFirePool[i].z = this._activeFirePool[i].z;
    }

    // Hide/restore any reed, cattail, lakeshore sedge, or valley grass instance within 2.3m of any active campfire!
    for (let g = 0; g < this.fireCullGroups.length; g++) {
      const grp = this.fireCullGroups[g];
      let dirty = false;
      const count = grp.xs.length;
      for (let i = 0; i < count; i++) {
        const nearFire = this.isPointNearAnyFire(grp.xs[i], grp.zs[i]) ? 1 : 0;
        if (nearFire !== grp.hiddenByFire[i]) {
          grp.hiddenByFire[i] = nearFire;
          if (nearFire) {
            grp.mesh.setMatrixAt(i, ZERO_MATRIX);
          } else {
            grp.mesh.setMatrixAt(i, grp.baseMatrices[i]);
          }
          dirty = true;
        }
      }
      if (dirty) {
        grp.mesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  private resolveCameraDirection(): void {
    if (!this.cachedCamera && this.group.parent) {
      for (const child of this.group.parent.children) {
        if (child instanceof THREE.PerspectiveCamera) {
          this.cachedCamera = child;
          break;
        }
      }
    }
    if (!this.cachedCamera) return;
    this.cachedCamera.getWorldPosition(this._camPos);
    this.cachedCamera.getWorldDirection(this._camDir);
  }

  private resolvePlayerPosition(explicit?: Vec3): THREE.Vector3 {
    if (explicit) {
      this.uniforms.uPlayerPos.value.set(explicit.x, explicit.y, explicit.z);
      return this.uniforms.uPlayerPos.value;
    }
    this.resolveCameraDirection();
    if (this.cachedCamera) {
      this.uniforms.uPlayerPos.value.copy(this._camPos);
    }
    return this.uniforms.uPlayerPos.value;
  }

  /**
   * 4-quadrant camera frustum culling for player-centered grass & velvety meadow turf so behind-camera turf is NEVER drawn! (Zero GC!)
   */
  private updateQuadrantFrustumCulling(
    quads: [PlayerGrassQuadrant, PlayerGrassQuadrant, PlayerGrassQuadrant, PlayerGrassQuadrant],
    anchorX: number,
    anchorZ: number,
    dotThreshold: number
  ): number {
    this.resolveCameraDirection();
    if (!this.cachedCamera) return 0;

    const camX = this._camPos.x;
    const camZ = this._camPos.z;
    let fx = this._camDir.x;
    let fz = this._camDir.z;
    const fLen = Math.hypot(fx, fz);
    if (fLen > 1e-4) {
      fx /= fLen;
      fz /= fLen;
    } else {
      fx = 0;
      fz = -1;
    }

    let visibleMask = 0;
    for (let qi = 0; qi < 4; qi++) {
      const q = quads[qi];
      if (q.usedCount === 0) {
        q.mesh.visible = false;
        continue;
      }
      const qx = anchorX + q.offsetX;
      const qz = anchorZ + q.offsetZ;
      const vx = qx - camX;
      const vz = qz - camZ;
      const dist = Math.hypot(vx, vz);
      if (dist < 4.5) {
        q.mesh.visible = true;
        visibleMask |= 1 << qi;
      } else {
        const dot = (vx * fx + vz * fz) / dist;
        const vis = dot > dotThreshold;
        q.mesh.visible = vis;
        if (vis) visibleMask |= 1 << qi;
      }
    }
    return visibleMask;
  }

  /**
   * Distance & daylight-gated grounded shadow casting for hero meadow grass, near resources & shoreline reeds.
   * Zero GC!
   */
  private updateVegetationShadows(
    atmo: AtmosphereState,
    pPos: THREE.Vector3,
    visibleGrassMask: number
  ): void {
    const allowDaylight = !atmo.isNight && atmo.sunElevation > 0.08;
    const allowShoreShadow =
      allowDaylight &&
      pPos.y <= 16.0 &&
      Math.hypot(pPos.x - WORLD_CONFIG.LAKE_CENTER.x, pPos.z - WORLD_CONFIG.LAKE_CENTER.z) < 48.0;

    if (allowDaylight !== this._lastDaylightShadow) {
      this._lastDaylightShadow = allowDaylight;
      for (let i = 0; i < this.shadowCastingResourceMeshes.length; i++) {
        this.shadowCastingResourceMeshes[i].castShadow = allowDaylight;
      }
      if (this.resourceShadowMat) {
        this.resourceShadowMat.opacity = allowDaylight ? 0.66 : 0.46;
      }
    }

    if (allowShoreShadow !== this._lastShoreShadow) {
      this._lastShoreShadow = allowShoreShadow;
      for (let i = 0; i < this.shoreShadowMeshes.length; i++) {
        this.shoreShadowMeshes[i].castShadow = allowShoreShadow;
      }
    }

    // Hero grass tufts cast grounded contact shadows ONLY on close visible front quadrants (<11.5m) during daylight!
    if (this.playerGrassState) {
      const st = this.playerGrassState;
      let mask = 0;
      if (allowDaylight && pPos.y <= 16.5) {
        for (let qi = 0; qi < 4; qi++) {
          const q = st.quads[qi];
          if ((visibleGrassMask & (1 << qi)) === 0) continue;
          const qd = Math.hypot(pPos.x - (st.lastAnchorX + q.offsetX), pPos.z - (st.lastAnchorZ + q.offsetZ));
          if (qd < 11.8) mask |= 1 << qi;
        }
      }
      if (mask !== this._lastGrassShadowMask) {
        this._lastGrassShadowMask = mask;
        for (let qi = 0; qi < 4; qi++) {
          st.quads[qi].mesh.castShadow = (mask & (1 << qi)) !== 0;
        }
      }
    }
  }

  public update(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    playerPos?: Vec3,
    activeFires?: ReadonlyArray<Vec3 | { pos: Vec3 } | { x: number; z: number }>
  ): void {
    const isWetRain = atmo.weather === 'rain' || atmo.weather === 'storm' || atmo.rainIntensity > 0.25;
    const nightFactor = atmo.isNight
      ? 1.0
      : isWetRain
      ? Math.min(0.30, Math.max(0, (0.05 - atmo.sunElevation) * 3.0))
      : atmo.sunElevation < 0.14
      ? Math.max(0, Math.min(1, 1.0 - Math.max(0, atmo.sunElevation) / 0.14))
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
    this.uniforms.uNightFactor.value = nightFactor;

    // 1. Resolve active campfires & clear any reeds/sedge/grass within 2.3m of roaring flames!
    if (activeFires !== undefined) {
      this.setActiveFires(activeFires);
    } else if (!this._externalFireProvided) {
      this._fireScanTimer -= dt;
      if (this._fireScanTimer <= 0) {
        this._fireScanTimer = 0.25;
        this.scanSceneForActiveCampfires();
      }
    }
    this.applyCampfireVegetationClearance();

    const pPos = this.resolvePlayerPosition(playerPos);
    let visibleGrassMask = 0;

    // 2. Smoothly recenter the 4-quadrant close-range 18m curved meadow carpet as player moves + 4-sector camera culling!
    if (this.terrain && this.playerGrassState) {
      const dx = pPos.x - this.playerGrassState.lastAnchorX;
      const dz = pPos.z - this.playerGrassState.lastAnchorZ;
      if (dx * dx + dz * dz > 6.5 * 6.5 && this.terrain.isInsideBounds(pPos.x, pPos.z, -8)) {
        this.playerGrassState.seedCounter = (this.playerGrassState.seedCounter + 9973) >>> 0;
        this.populatePlayerGrassAround(
          this.terrain,
          pPos.x,
          pPos.z,
          this.playerGrassState.seedCounter
        );
        this._lastGrassShadowMask = -1;
      }
      visibleGrassMask = this.updateQuadrantFrustumCulling(
        this.playerGrassState.quads,
        this.playerGrassState.lastAnchorX,
        this.playerGrassState.lastAnchorZ,
        -0.18
      );
    }

    // Distance & daylight gated grounded shadows for hero meadow grass, near resources & shoreline sedge/cattails!
    this.updateVegetationShadows(atmo, pPos, visibleGrassMask);

    // 3. Tick respawn timers ONLY for currently-collected static resources
    for (let i = 0; i < this.resources.length; i++) {
      const node = this.resources[i];
      if (!node.collected || node.respawnTimer <= 0) continue;
      const binding = this.resourceBindings.get(node.id);
      if (!binding || binding.isDynamic) continue;

      node.respawnTimer -= dt;
      if (node.respawnTimer <= 0) {
        node.respawnTimer = 0;
        node.collected = false;
        const pool = this.resourcePools.get(binding.kind);
        if (pool) {
          for (let k = 0; k < pool.meshes.length; k++) {
            const m = pool.meshes[k];
            m.setMatrixAt(binding.slot, binding.baseMatrix);
            m.instanceMatrix.needsUpdate = true;
          }
        }
        if (this.resourceShadowMesh && binding.shadowSlot >= 0) {
          this.resourceShadowMesh.setMatrixAt(binding.shadowSlot, binding.shadowMatrix);
          this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
        }
      }
    }
  }

  public reset(): void {
    for (const dynId of this.dynamicResourceIds) {
      const binding = this.resourceBindings.get(dynId);
      if (binding) {
        const pool = this.resourcePools.get(binding.kind);
        if (pool) {
          for (const m of pool.meshes) {
            m.setMatrixAt(binding.slot, ZERO_MATRIX);
            m.instanceMatrix.needsUpdate = true;
          }
          pool.activeIds[binding.slot] = null;
          pool.freeDynamicSlots.push(binding.slot);
        }
        if (this.resourceShadowMesh && binding.shadowSlot >= 0) {
          this.resourceShadowMesh.setMatrixAt(binding.shadowSlot, ZERO_MATRIX);
          this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
          this.freeDynamicShadowSlots.push(binding.shadowSlot);
        }
        this.resourceBindings.delete(dynId);
      }
    }
    this.dynamicResourceIds = [];

    this.resources.length = 0;
    for (const snap of this.initialResourceSnapshots) {
      const fresh = { ...snap, collected: false, respawnTimer: 0 };
      this.resources.push(fresh);
      const binding = this.resourceBindings.get(fresh.id);
      if (binding) {
        binding.node = fresh;
        const pool = this.resourcePools.get(binding.kind);
        if (pool) {
          for (const m of pool.meshes) {
            m.setMatrixAt(binding.slot, binding.baseMatrix);
            m.instanceMatrix.needsUpdate = true;
          }
        }
        if (this.resourceShadowMesh && binding.shadowSlot >= 0) {
          this.resourceShadowMesh.setMatrixAt(binding.shadowSlot, binding.shadowMatrix);
          this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
        }
      }
    }

    // Restore any fire-hidden reed/grass instances & reset fire tracking
    this._activeFireCount = 0;
    this._prevFireCount = -1;
    this._externalFireProvided = false;
    for (let g = 0; g < this.fireCullGroups.length; g++) {
      const grp = this.fireCullGroups[g];
      let dirty = false;
      for (let i = 0; i < grp.hiddenByFire.length; i++) {
        if (grp.hiddenByFire[i] !== 0) {
          grp.hiddenByFire[i] = 0;
          grp.mesh.setMatrixAt(i, grp.baseMatrices[i]);
          dirty = true;
        }
      }
      if (dirty) grp.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ===========================================================================
  // GEOMETRY UTILITIES
  // ===========================================================================

  private paintGeometryVertexColors(
    geo: THREE.BufferGeometry,
    colBottom: [number, number, number],
    colTop: [number, number, number]
  ): void {
    const pos = geo.getAttribute('position');
    if (!pos) return;
    const colors = new Float32Array(pos.count * 3);
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = Math.max(1e-4, maxY - minY);
    for (let i = 0; i < pos.count; i++) {
      const t = (pos.getY(i) - minY) / span;
      colors[i * 3] = colBottom[0] + (colTop[0] - colBottom[0]) * t;
      colors[i * 3 + 1] = colBottom[1] + (colTop[1] - colBottom[1]) * t;
      colors[i * 3 + 2] = colBottom[2] + (colTop[2] - colBottom[2]) * t;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }

  private mergeSimpleColoredGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
    let totalVerts = 0;
    let totalIdx = 0;
    for (const g of geos) {
      const p = g.getAttribute('position');
      if (!p) continue;
      totalVerts += p.count;
      totalIdx += g.index ? g.index.count : p.count;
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
      const p = g.getAttribute('position');
      if (!p) continue;
      const n = g.getAttribute('normal');
      const u = g.getAttribute('uv');
      const c = g.getAttribute('color');
      const count = p.count;

      for (let i = 0; i < count; i++) {
        pos[(vOff + i) * 3] = p.getX(i);
        pos[(vOff + i) * 3 + 1] = p.getY(i);
        pos[(vOff + i) * 3 + 2] = p.getZ(i);
        if (n) {
          norm[(vOff + i) * 3] = n.getX(i);
          norm[(vOff + i) * 3 + 1] = n.getY(i);
          norm[(vOff + i) * 3 + 2] = n.getZ(i);
        } else {
          norm[(vOff + i) * 3 + 1] = 1;
        }
        if (u) {
          uv[(vOff + i) * 2] = u.getX(i);
          uv[(vOff + i) * 2 + 1] = u.getY(i);
          uv1[(vOff + i) * 2] = u.getX(i);
          uv1[(vOff + i) * 2 + 1] = u.getY(i);
        }
        if (c) {
          col[(vOff + i) * 3] = c.getX(i);
          col[(vOff + i) * 3 + 1] = c.getY(i);
          col[(vOff + i) * 3 + 2] = c.getZ(i);
        } else {
          col[(vOff + i) * 3] = 1;
          col[(vOff + i) * 3 + 1] = 1;
          col[(vOff + i) * 3 + 2] = 1;
        }
      }

      if (g.index) {
        for (let k = 0; k < g.index.count; k++) {
          idx[iOff + k] = g.index.getX(k) + vOff;
        }
        iOff += g.index.count;
      } else {
        for (let k = 0; k < count; k++) {
          idx[iOff + k] = vOff + k;
        }
        iOff += count;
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

  private clearGroups(): void {
    for (const grp of [this.undergrowthGroup, this.resourcesGroup]) {
      while (grp.children.length > 0) {
        const child = grp.children[0];
        grp.remove(child);
        child.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose();
          }
        });
      }
    }
    for (const mat of this.ownedMaterials) {
      mat.dispose();
    }
    this.ownedMaterials = [];
    this.resourceShadowMat = null;
    this.shoreShadowMeshes = [];
    this.shadowCastingResourceMeshes = [];
    this._lastGrassShadowMask = -1;
  }
}
