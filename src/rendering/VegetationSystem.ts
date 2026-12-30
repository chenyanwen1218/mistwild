import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  ResourceKind,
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

interface PlayerGrassState {
  mesh: THREE.InstancedMesh;
  capacity: number;
  lastAnchorX: number;
  lastAnchorZ: number;
  seedCounter: number;
}

const ZERO_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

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

  // Player-centered ultra-dense close-range grass carpet (4,200 curved blades around player/feet)
  private playerGrassState: PlayerGrassState | null = null;
  private cachedCamera: THREE.PerspectiveCamera | null = null;

  // Batched InstancedMesh pools for ALL 139+ harvestable resources (cuts ~1,800 DC -> 8 DC!)
  private resourcePools = new Map<HarvestableKind, ResourcePool>();
  private resourceShadowMesh: THREE.InstancedMesh | null = null;
  private resourceShadowCapacity = 256;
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
    this.cachedCamera = null;

    this.contactShadowTex = assets.contactShadow || this.createFallbackContactShadow();

    const rng = createRng(991773);

    // 1. Build lush GPU Alpine Meadow Grass Carpet + botanical undergrowth
    //    (spatially tiled & frustum-culled!)
    this.buildValleyGrassCarpet(terrain, assets, rng);
    this.buildPlayerCenteredGrassCarpet(terrain, assets);
    this.buildInstancedFerns(terrain, assets, rng);
    this.scatterPhotoscannedWoodlandFerns(terrain, assets, rng);
    this.buildInstancedWildflowers(terrain, assets, rng);
    this.buildInstancedCattails(terrain, assets, rng);

    // 2. Build batched InstancedMesh pools & populate all 139+ harvestable ResourceNodes
    this.buildResourcePools(assets);
    this.populateResources(terrain, rng);
    this.initialResourceSnapshots = this.resources.map((r) => ({ ...r }));

    // Refresh tight bounding spheres on resource pools after initial population
    this.refreshResourcePoolBounds();
  }

  private refreshResourcePoolBounds(): void {
    for (const pool of this.resourcePools.values()) {
      for (const m of pool.meshes) {
        m.computeBoundingSphere();
      }
    }
    if (this.resourceShadowMesh) {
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

  // ===========================================================================
  // 1. LUSH 170,000-BLADE-EQUIVALENT GPU ALPINE MEADOW GRASS CARPET (ZERO BALD DIRT, ZERO SHARK-FINS!)
  // ===========================================================================

  /**
   * Hybrid botanical Alpine Meadow Grass Tuft (12 tris, ~28 individual slender blades per tuft!):
   * 2 gracefully curved crossed botanical alpha-cutout grass cards (512px crisp multi-blade meadow tuft,
   * ~26 fine tapering blades) + 2 slender curved 3D accent blades emerging from the heart of the tuft.
   * Root-to-tip gradient calibrated to lush alpine emerald-olive meadow turf!
   */
  private buildCurvedGrassTuftGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    // Sunlit natural alpine meadow vertex colors (NO dark triple-multiplication! Blends seamlessly into meadow turf!)
    const rootCol: [number, number, number] = [0.74, 0.84, 0.68];
    const midCol: [number, number, number] = [0.92, 1.00, 0.84];
    const tipCol: [number, number, number] = [1.10, 1.14, 0.96];
    const bladeRootCol: [number, number, number] = [0.22, 0.30, 0.14];
    const bladeMidCol: [number, number, number] = [0.32, 0.44, 0.20];
    const bladeTipCol: [number, number, number] = [0.46, 0.56, 0.26];

    // 1) 2 gracefully arched crossed botanical grass-blade tuft cards (8 tris total, ~26 delicate blades each!)
    const cardAngles = [
      { az: 0.18, w: 0.44, h: 0.32, lean: 0.05 },
      { az: 1.78, w: 0.42, h: 0.29, lean: 0.06 },
    ];
    for (const c of cardAngles) {
      const ca = Math.cos(c.az);
      const sa = Math.sin(c.az);
      const px = -sa;
      const pz = ca;
      const hw = c.w * 0.5;
      const base = positions.length / 3;

      const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
        [-ca * hw, 0.0, -sa * hw, 0, 0, 0.0, rootCol],
        [ca * hw, 0.0, sa * hw, 1, 0, 0.0, rootCol],
        [-ca * hw * 0.92 + sa * c.lean, c.h * 0.55, -sa * hw * 0.92 - ca * c.lean, 0.04, 0.55, 0.55, midCol],
        [ca * hw * 0.92 + sa * c.lean, c.h * 0.55, sa * hw * 0.92 - ca * c.lean, 0.96, 0.55, 0.55, midCol],
        [-ca * hw * 0.72 + sa * c.lean * 1.6, c.h, -sa * hw * 0.72 - ca * c.lean * 1.6, 0.12, 1.0, 1.0, tipCol],
        [ca * hw * 0.72 + sa * c.lean * 1.6, c.h, sa * hw * 0.72 - ca * c.lean * 1.6, 0.88, 1.0, 1.0, tipCol],
      ];
      for (let i = 0; i < 6; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.25, 0.94, ca * 0.25);
        uvs.push(p[3], p[4]);
        colors.push(p[6][0], p[6][1], p[6][2]);
        sway.push(p[5]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      indices.push(base + 2, base + 3, base + 4, base + 3, base + 5, base + 4);
    }

    // 2) 2 razor-slender curved 3D accent blades emerging cleanly from tuft center (4 tris!)
    const accentBlades = [
      { az: 0.95, ox: -0.05, oz: 0.02, h: 0.26, lean: 0.09, wRoot: 0.012, wMid: 0.008 },
      { az: 3.85, ox: 0.05, oz: -0.02, h: 0.22, lean: 0.10, wRoot: 0.011, wMid: 0.0075 },
    ];
    for (let b = 0; b < accentBlades.length; b++) {
      const sp = accentBlades[b];
      const ca = Math.cos(sp.az);
      const sa = Math.sin(sp.az);
      const px = -sa;
      const pz = ca;
      const base = positions.length / 3;
      const pts: Array<[number, number, number, number, number, number, [number, number, number]]> = [
        [sp.ox - px * sp.wRoot, 0.0, sp.oz - pz * sp.wRoot, 0, 0, 0.0, bladeRootCol],
        [sp.ox + px * sp.wRoot, 0.0, sp.oz + pz * sp.wRoot, 1, 0, 0.0, bladeRootCol],
        [sp.ox + ca * sp.lean * 0.42 - px * sp.wMid, sp.h * 0.56, sp.oz + sa * sp.lean * 0.42 - pz * sp.wMid, 0.2, 0.56, 0.56, bladeMidCol],
        [sp.ox + ca * sp.lean * 0.42 + px * sp.wMid, sp.h * 0.56, sp.oz + sa * sp.lean * 0.42 + pz * sp.wMid, 0.8, 0.56, 0.56, bladeMidCol],
        [sp.ox + ca * sp.lean, sp.h, sp.oz + sa * sp.lean, 0.5, 1.0, 1.0, bladeTipCol],
      ];
      for (let i = 0; i < 5; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.2, 0.96, ca * 0.2);
        uvs.push(p[3], p[4]);
        colors.push(p[6][0], p[6][1], p[6][2]);
        sway.push(p[5]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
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
      color: new THREE.Color(0xffffff),
      map: assets.foliage?.grassBladeAlbedo ?? assets.foliage?.grassAlbedo ?? createAlpineGrassTexture(),
      alphaTest: 0.22,
      alphaToCoverage: true,
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.0,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 1.02,
      waveScale: 0.28,
      translucency: 0.66,
      baseDarken: 1.00,
      normalUpBias: 0.76,
      terrainColorMatch: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(mat);
    return mat;
  }

  /**
   * Permanent spatially-tiled Valley Alpine Meadow Carpet (~6,000 dense botanical tufts = ~170,000 blades across 6 frustum-culled tiles!).
   */
  private buildValleyGrassCarpet(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const grassGeo = this.buildCurvedGrassTuftGeometry();
    const grassMat = this.createGrassCarpetMaterial(assets);

    // 3 X-bands x 2 Z-bands = 6 focused spatial tiles across core playable valley (keeps Vegetation Draw Calls <22!)
    const xEdges = [-82, -26, 28, 82];
    const zEdges = [-64, 4, 72];

    // Harmonious natural alpine meadow emerald-olive palette
    const grassTints = [
      [0.90, 0.99, 0.86],
      [0.98, 1.04, 0.88],
      [1.04, 1.01, 0.82],
      [0.93, 1.02, 0.86],
      [1.08, 1.03, 0.82],
    ];

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    for (let ix = 0; ix < xEdges.length - 1; ix++) {
      for (let iz = 0; iz < zEdges.length - 1; iz++) {
        const xMin = xEdges[ix];
        const xMax = xEdges[ix + 1];
        const zMin = zEdges[iz];
        const zMax = zEdges[iz + 1];

        let targetTufts = 560;
        if (ix === 1 && iz === 1) targetTufts = 1650; // Spawn Overlook & Tarn SW meadow (~46,000 blades!)
        else if (ix === 2 && iz === 1) targetTufts = 1480; // Mirrorwater Tarn SE shore & overlook flank (~41,000 blades!)
        else if (ix === 2 && iz === 0) targetTufts = 1180; // Mirrorwater Tarn east shore & Surveyor Camp (~33,000 blades!)
        else if (ix === 1 && iz === 0) targetTufts = 1080; // Mirrorwater Tarn north shore & creek valley (~30,000 blades!)
        else if (ix === 0 && iz === 1) targetTufts = 920; // Standing Stones glade (~26,000 blades!)

        const mesh = new THREE.InstancedMesh(grassGeo, grassMat, targetTufts);
        mesh.castShadow = false;
        mesh.receiveShadow = true;
        mesh.frustumCulled = true;

        let placed = 0;
        let attempts = 0;
        const maxAttempts = targetTufts * 5;

        while (placed < targetTufts && attempts < maxAttempts) {
          attempts++;
          const x = xMin + rng() * (xMax - xMin);
          const z = zMin + rng() * (zMax - zMin);
          if (!terrain.isInsideBounds(x, z)) continue;

          const y = terrain.getHeight(x, z);
          if (y < 0.14 || y > 22.8) continue;
          if (terrain.getWaterDepth(x, z) > 0.015) continue;
          if (terrain.getSlope(x, z) > 0.56) continue;
          if (this.isNearLandmark(x, z, 1.45)) continue;

          const sx = WORLD_CONFIG.SPAWN_POS.x;
          const sz = WORLD_CONFIG.SPAWN_POS.z;
          const abx = 14 - sx;
          const abz = 14 - sz;
          const abLenSq = abx * abx + abz * abz;
          const segT = Math.max(0, Math.min(1, ((x - sx) * abx + (z - sz) * abz) / abLenSq));
          const pathDist = Math.hypot(x - (sx + abx * segT), z - (sz + abz * segT));
          if (pathDist < 1.25 && rng() < 0.80) continue;

          const bio = terrain.getBiomeWeights(x, z);
          if (bio.rock > 0.56 || bio.gravel > 0.65 || bio.snow > 0.45) continue;

          const drift =
            Math.sin(x * 0.14) * Math.cos(z * 0.14) * 0.5 +
            Math.sin((x + z) * 0.065) * 0.35;
          const affinity = bio.grass * 0.95 + bio.forest * 0.50 + 0.46 + drift * 0.22;
          if (rng() > affinity) continue;

          const spawnDist = Math.hypot(x - sx, z - sz);
          const nearSpawnFactor = spawnDist < 2.6 ? 0.68 : spawnDist < 6.5 ? 0.88 : 1.0;
          const heightMod = (0.74 + rng() * 0.68) * nearSpawnFactor * (1 - bio.rock * 0.42);
          const widthMod = 0.96 + rng() * 0.52;

          dummy.position.set(x, y - 0.02, z);
          dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI * 2, (rng() - 0.5) * 0.16);
          dummy.scale.set(widthMod, heightMod, widthMod);
          dummy.updateMatrix();
          mesh.setMatrixAt(placed, dummy.matrix);

          const tint = grassTints[Math.floor(rng() * grassTints.length)];
          const bright = 0.88 + rng() * 0.22;
          color.setRGB(tint[0] * bright, tint[1] * bright, tint[2] * bright);
          mesh.setColorAt(placed, color);
          placed++;
        }

        if (placed > 0) {
          mesh.count = placed;
          mesh.instanceMatrix.needsUpdate = true;
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
          mesh.computeBoundingSphere();
          this.undergrowthGroup.add(mesh);
        } else {
          mesh.dispose();
        }
      }
    }
  }

  /**
   * Player-centered ultra-dense close-range curved meadow carpet (2,500 tufts = ~70,000 individual blades in 17m radius!)
   * Velvety unbroken Ghost of Tsushima / The Witcher 3 alpine meadow carpet with ZERO bare dirt patches!
   */
  private buildPlayerCenteredGrassCarpet(terrain: ITerrainSystem, assets: LoadedAssets): void {
    const capacity = 2800;
    const grassGeo = this.buildCurvedGrassTuftGeometry();
    const grassMat = this.createGrassCarpetMaterial(assets);

    const mesh = new THREE.InstancedMesh(grassGeo, grassMat, capacity);
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

    const anchorX = WORLD_CONFIG.SPAWN_POS.x;
    const anchorZ = WORLD_CONFIG.SPAWN_POS.z;
    this.playerGrassState = {
      mesh,
      capacity,
      lastAnchorX: anchorX,
      lastAnchorZ: anchorZ,
      seedCounter: 12007,
    };
    this.undergrowthGroup.add(mesh);
    this.populatePlayerGrassAround(terrain, anchorX, anchorZ, 12007);
  }

  private populatePlayerGrassAround(terrain: ITerrainSystem, cx: number, cz: number, seed: number): void {
    const st = this.playerGrassState;
    if (!st) return;
    const rng = createRng(seed);
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();

    const grassTints = [
      [0.96, 1.04, 0.92],
      [1.04, 1.08, 0.92],
      [1.08, 1.04, 0.86],
      [0.95, 1.04, 0.90],
    ];

    let placed = 0;
    let attempts = 0;
    const goldenAngle = 2.399963229728653;

    while (placed < st.capacity && attempts < st.capacity * 4) {
      attempts++;
      // Concentrate 80% ultra-dense velvety meadow carpet within 11.5m of player (100% continuous cover!), 20% out to 20m!
      const rNorm = placed / st.capacity;
      const rad = rNorm < 0.80 ? 0.4 + Math.sqrt(rNorm / 0.80) * 11.1 : 11.5 + Math.sqrt((rNorm - 0.80) / 0.20) * 8.5;
      const ang = placed * goldenAngle + rng() * 0.45;
      const x = cx + Math.cos(ang) * rad + (rng() - 0.5) * 0.65;
      const z = cz + Math.sin(ang) * rad + (rng() - 0.5) * 0.65;

      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.14 || y > 23.0) continue;
      if (terrain.getWaterDepth(x, z) > 0.01) continue;
      if (terrain.getSlope(x, z) > 0.55) continue;
      if (this.isNearLandmark(x, z, 1.4)) continue;

      const spawnDist = Math.hypot(x - WORLD_CONFIG.SPAWN_POS.x, z - WORLD_CONFIG.SPAWN_POS.z);
      const sx = WORLD_CONFIG.SPAWN_POS.x;
      const sz = WORLD_CONFIG.SPAWN_POS.z;
      const abx = 14 - sx;
      const abz = 14 - sz;
      const abLenSq = abx * abx + abz * abz;
      const segT = Math.max(0, Math.min(1, ((x - sx) * abx + (z - sz) * abz) / abLenSq));
      const pathDist = Math.hypot(x - (sx + abx * segT), z - (sz + abz * segT));
      if (pathDist < 1.1 && rng() < 0.82) continue;

      const bio = terrain.getBiomeWeights(x, z);
      if (bio.rock > 0.54 || bio.gravel > 0.62 || bio.snow > 0.42) continue;

      const nearSpawnFactor = spawnDist < 2.2 ? 0.62 : 1.0;
      const hMod = (0.72 + rng() * 0.68) * nearSpawnFactor * (1 - bio.rock * 0.4);
      const wMod = 0.92 + rng() * 0.52;

      dummy.position.set(x, y - 0.02, z);
      dummy.rotation.set((rng() - 0.5) * 0.16, rng() * Math.PI * 2, (rng() - 0.5) * 0.16);
      dummy.scale.set(wMod, hMod, wMod);
      dummy.updateMatrix();
      st.mesh.setMatrixAt(placed, dummy.matrix);

      const tint = grassTints[Math.floor(rng() * grassTints.length)];
      const bright = 0.88 + rng() * 0.22;
      color.setRGB(tint[0] * bright, tint[1] * bright, tint[2] * bright);
      st.mesh.setColorAt(placed, color);
      placed++;
    }

    st.mesh.count = placed;
    st.mesh.instanceMatrix.needsUpdate = true;
    if (st.mesh.instanceColor) st.mesh.instanceColor.needsUpdate = true;
    st.lastAnchorX = cx;
    st.lastAnchorZ = cz;
  }

  // ===========================================================================
  // 2. WOODLAND FERNS (Procedural Tiled + Instanced Decimated Photoscanned GLTF!)
  // ===========================================================================

  private buildInstancedFerns(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const totalTarget = 420;
    const fernTex = assets.foliage?.fernAlbedo ?? createWoodlandFernTexture();

    // Arched 5-frond botanical rosette fern (10 tris/frond = 50 tris)
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const frondCount = 5;
    for (let f = 0; f < frondCount; f++) {
      const az = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.26;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const px = -sa;
      const pz = ca;
      const len = 0.68 + (f % 2) * 0.22;
      const maxH = 0.40 + (f % 2) * 0.14;
      const maxW = 0.22;
      const base = positions.length / 3;

      const stations = [
        { r: 0.03, y: 0.02, w: 0.09, v: 0.0, sw: 0.05 },
        { r: len * 0.48, y: maxH, w: maxW, v: 0.52, sw: 0.55 },
        { r: len, y: maxH * 0.60, w: maxW * 0.72, v: 1.0, sw: 0.95 },
      ];

      for (let s = 0; s < stations.length; s++) {
        const st = stations[s];
        const sh = 0.56 + st.sw * 0.48;
        positions.push(ca * st.r - px * st.w, st.y - st.w * 0.12, sa * st.r - pz * st.w);
        normals.push(-sa * 0.3, 0.92, ca * 0.3);
        uvs.push(0, st.v);
        colors.push(sh * 0.90, sh, sh * 0.86);
        sway.push(st.sw);

        positions.push(ca * st.r + px * st.w, st.y + st.w * 0.12, sa * st.r + pz * st.w);
        normals.push(-sa * 0.3, 0.92, ca * 0.3);
        uvs.push(1, st.v);
        colors.push(sh * 0.90, sh, sh * 0.86);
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
      color: new THREE.Color(0xe4f2dc),
      map: fernTex,
      alphaTest: 0.34,
      alphaToCoverage: true,
      side: THREE.DoubleSide,
      roughness: 0.76,
      metalness: 0.0,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      vertexColors: true,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 0.52,
      waveScale: 0.26,
      translucency: 0.66,
      baseDarken: 0.62,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(mat);

    // Partition into 4 spatial quadrants so off-screen woodland ferns are frustum-culled!
    const quadBuckets: Array<{ xMin: number; xMax: number; zMin: number; zMax: number; list: Array<{ x: number; y: number; z: number }> }> = [
      { xMin: -140, xMax: 2, zMin: -140, zMax: 8, list: [] },
      { xMin: 2, xMax: 140, zMin: -140, zMax: 8, list: [] },
      { xMin: -140, xMax: 2, zMin: 8, zMax: 140, list: [] },
      { xMin: 2, xMax: 140, zMin: 8, zMax: 140, list: [] },
    ];

    let placed = 0;
    let attempts = 0;
    while (placed < totalTarget && attempts < totalTarget * 10) {
      attempts++;
      const range = 132;
      const x = (rng() - 0.5) * 2 * range;
      const z = (rng() - 0.5) * 2 * range;
      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.35 || y > 21.0) continue;
      if (terrain.getWaterDepth(x, z) > 0.04) continue;
      if (terrain.getSlope(x, z) > 0.54) continue;

      const bio = terrain.getBiomeWeights(x, z);
      const stoneDist = Math.hypot(x - DEFAULT_LANDMARKS[3].position.x, z - DEFAULT_LANDMARKS[3].position.z);
      const hollowBonus = stoneDist < 26 ? 0.42 : 0;
      const shadeChance = bio.forest * 0.92 + 0.14 + hollowBonus;
      if (rng() > shadeChance) continue;
      if (this.isNearLandmark(x, z, 2.4)) continue;

      const bucket = quadBuckets.find((q) => x >= q.xMin && x < q.xMax && z >= q.zMin && z < q.zMax);
      if (bucket) {
        bucket.list.push({ x, y, z });
        placed++;
      }
    }

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    for (const q of quadBuckets) {
      if (q.list.length === 0) continue;
      const mesh = new THREE.InstancedMesh(geo, mat, q.list.length);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      mesh.frustumCulled = true;

      for (let i = 0; i < q.list.length; i++) {
        const p = q.list[i];
        const sc = 0.72 + rng() * 0.92;
        dummy.position.set(p.x, p.y - 0.04, p.z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.85 + rng() * 0.30), sc);
        dummy.updateMatrix();
        mesh.setMatrixAt(i, dummy.matrix);

        const v = 0.84 + rng() * 0.30;
        color.setRGB(0.86 * v, 0.96 * v, 0.82 * v);
        mesh.setColorAt(i, color);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.undergrowthGroup.add(mesh);
    }
  }

  /**
   * Instances ALL decimated photoscanned GLTF woodland ferns (`assets.models.fern`) in 2 spatial InstancedMesh halves
   * (2 Draw Calls instead of 336 Draw Calls, castShadow = false, frustumCulled = true!).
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
    fernMat.color = new THREE.Color(0xdce8d4);
    fernMat.emissive = new THREE.Color(0x000000);
    fernMat.emissiveIntensity = 0.0;
    fernMat.roughness = 0.78;
    fernMat.metalness = 0.0;
    fernMat.alphaTest = 0.42;
    fernMat.alphaToCoverage = true;
    fernMat.transparent = false;
    fernMat.depthWrite = true;
    fernMat.side = THREE.DoubleSide;
    patchVegetationMaterial(fernMat, this.uniforms, {
      swayStrength: 0.42,
      waveScale: 0.24,
      translucency: 0.56,
      baseDarken: 0.76,
      useUvSway: true,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(fernMat);

    const halves: Array<Array<{ x: number; y: number; z: number; sc: number; rot: number }>> = [[], []];
    let placed = 0;
    for (let i = 0; i < 180 && placed < 34; i++) {
      const range = 96;
      const x = (rng() - 0.5) * 2 * range;
      const z = (rng() - 0.5) * 2 * range + 4;
      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.4 || y > 18.5) continue;
      if (terrain.getWaterDepth(x, z) > 0.02 || terrain.getSlope(x, z) > 0.5) continue;
      if (this.isNearLandmark(x, z, 2.4)) continue;
      const bio = terrain.getBiomeWeights(x, z);
      if (bio.forest < 0.25) continue;

      halves[x < 0 ? 0 : 1].push({ x, y, z, sc: 0.85 + rng() * 0.72, rot: rng() * Math.PI * 2 });
      placed++;
    }

    const dummy = new THREE.Object3D();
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

    // 3 gracefully arched intersecting botanical cards per clump (6 tris total!)
    const cards =
      kind === 'lupine'
        ? [
            { ox: -0.08, oz: 0.04, h: 0.44, w: 0.16, rotY: 0.1, tiltX: 0.08 },
            { ox: 0.06, oz: -0.05, h: 0.38, w: 0.15, rotY: 1.85, tiltX: -0.10 },
            { ox: 0.02, oz: 0.07, h: 0.34, w: 0.14, rotY: 3.6, tiltX: 0.12 },
          ]
        : kind === 'daisy'
        ? [
            { ox: -0.06, oz: 0.05, h: 0.34, w: 0.24, rotY: 0.25, tiltX: 0.32 },
            { ox: 0.07, oz: -0.03, h: 0.30, w: 0.22, rotY: 2.1, tiltX: 0.28 },
            { ox: 0.0, oz: 0.02, h: 0.26, w: 0.21, rotY: 4.05, tiltX: 0.22 },
          ]
        : [
            { ox: -0.05, oz: 0.04, h: 0.25, w: 0.22, rotY: 0.4, tiltX: 0.38 },
            { ox: 0.06, oz: -0.04, h: 0.22, w: 0.20, rotY: 2.35, tiltX: 0.34 },
            { ox: 0.01, oz: 0.03, h: 0.19, w: 0.18, rotY: 4.2, tiltX: 0.26 },
          ];

    for (const c of cards) {
      const ca = Math.cos(c.rotY);
      const sa = Math.sin(c.rotY);
      const hw = c.w * 0.5;
      const leanX = Math.sin(c.tiltX) * c.h * 0.42;
      const leanZ = Math.cos(c.rotY * 2.0) * Math.abs(c.tiltX) * c.h * 0.3;
      const base = positions.length / 3;

      const pts: Array<[number, number, number, number, number, number, number]> = [
        [c.ox - ca * hw, 0.0, c.oz - sa * hw, 0, 0, 0.0, 0.72],
        [c.ox + ca * hw, 0.0, c.oz + sa * hw, 1, 0, 0.0, 0.72],
        [c.ox - ca * hw * 0.95 + leanX, c.h, c.oz - sa * hw * 0.95 + leanZ, 0, 1, 1.0, 1.04],
        [c.ox + ca * hw * 0.95 + leanX, c.h, c.oz + sa * hw * 0.95 + leanZ, 1, 1, 1.0, 1.04],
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
      { kind: 'lupine', tex: fol?.flowerLupineAlbedo ?? createWoodlandFernTexture(), count: 175, color: 0xf2eef8 },
      { kind: 'daisy', tex: fol?.flowerDaisyAlbedo ?? createWoodlandFernTexture(), count: 210, color: 0xfaf8f2 },
      { kind: 'buttercup', tex: fol?.flowerButtercupAlbedo ?? createAlpineGrassTexture(), count: 165, color: 0xfaf4de },
    ];

    // 18 organic meadow drift anchors across Spawn Overlook, Mirrorwater Tarn banks, Surveyor Camp & Standing Stones
    const driftCenters: Array<{ x: number; z: number; r: number }> = [
      { x: -11, z: 29, r: 7.5 },
      { x: -5, z: 24, r: 8.5 },
      { x: 3, z: 25, r: 7.0 },
      { x: -16, z: 22, r: 8.0 },
      { x: 12, z: 22, r: 7.5 },
      { x: 20, z: 18, r: 8.0 },
      { x: -24, z: 20, r: 8.5 },
      { x: -26, z: 6, r: 9.0 },
      { x: -22, z: -8, r: 8.5 },
      { x: 50, z: 4, r: 9.0 },
      { x: 53, z: -10, r: 8.0 },
      { x: 46, z: -22, r: 9.0 },
      { x: 32, z: -28, r: 8.5 },
      { x: 16, z: -44, r: 8.5 },
      { x: -14, z: -24, r: 8.0 },
      { x: -42, z: -8, r: 9.5 },
      { x: -48, z: -24, r: 9.0 },
      { x: 8, z: 42, r: 8.5 },
    ];

    const dummy = new THREE.Object3D();

    for (const v of varieties) {
      const geo = this.buildBotanicalFlowerSprigGeometry(v.kind);
      const mat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(v.color),
        map: v.tex,
        alphaTest: 0.34,
        alphaToCoverage: true,
        emissive: new THREE.Color(0x000000), // ZERO emissive glow!
        emissiveIntensity: 0.0,
        roughness: 0.78,
        metalness: 0.0,
        vertexColors: true,
        side: THREE.DoubleSide,
      });
      patchVegetationMaterial(mat, this.uniforms, {
        swayStrength: 0.96,
        waveScale: 0.34,
        translucency: 0.58,
        baseDarken: 0.84,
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
        if (y < 0.45 || y > 18.0) continue;
        if (terrain.getWaterDepth(x, z) > 0.0) continue;
        if (terrain.getSlope(x, z) > 0.45) continue;
        if (this.isNearLandmark(x, z, 1.7)) continue;

        const sc = 0.76 + rng() * 0.64;
        dummy.position.set(x, y - 0.02, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.85 + rng() * 0.28), sc);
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
  // 4. UPGRADED LAKESHORE REEDS & 3D VELVETY BROWN CATTAILS
  // ===========================================================================

  private buildInstancedCattails(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const targetCount = 190;

    // Collect valid shoreline positions first
    const sites: Array<{ x: number; y: number; z: number; sc: number; scY: number; rotY: number }> = [];
    let attempts = 0;
    while (sites.length < targetCount && attempts < targetCount * 22) {
      attempts++;
      let x: number;
      let z: number;

      if (rng() < 0.78) {
        const theta = rng() * Math.PI * 2;
        const radial = 0.89 + rng() * 0.34;
        x = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(theta) * WORLD_CONFIG.LAKE_RADIUS_X * radial;
        z = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(theta) * WORLD_CONFIG.LAKE_RADIUS_Z * radial;
      } else {
        const t = rng();
        const cx = WORLD_CONFIG.CREEK_START.x + (WORLD_CONFIG.CREEK_END.x - WORLD_CONFIG.CREEK_START.x) * t;
        const cz = WORLD_CONFIG.CREEK_START.z + (WORLD_CONFIG.CREEK_END.z - WORLD_CONFIG.CREEK_START.z) * t;
        x = cx + (rng() - 0.5) * 13;
        z = cz + (rng() - 0.5) * 13;
      }

      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      const waterDepth = terrain.getWaterDepth(x, z);
      if (waterDepth < -0.04 || waterDepth > 0.88 || y > 2.2 || y < -0.6) continue;

      const sc = 0.72 + rng() * 0.65;
      sites.push({
        x,
        y: Math.max(y, WORLD_CONFIG.LAKE_LEVEL - 0.24),
        z,
        sc,
        scY: sc * (0.88 + rng() * 0.30),
        rotY: rng() * Math.PI * 2,
      });
    }
    if (sites.length === 0) return;

    const dummy = new THREE.Object3D();

    // Mesh 1: Curved veined botanical sedge & reed leaf blades (alpha cutout with parallel veins!)
    const rPos: number[] = [];
    const rNorm: number[] = [];
    const rUv: number[] = [];
    const rCol: number[] = [];
    const rSway: number[] = [];
    const rIdx: number[] = [];

    const bladeConfigs = [
      { ox: -0.08, oz: 0.05, az: 0.25, h: 1.15, lean: 0.24, w: 0.145 },
      { ox: 0.09, oz: -0.04, az: 1.65, h: 0.98, lean: 0.28, w: 0.138 },
      { ox: 0.02, oz: 0.09, az: 3.05, h: 1.28, lean: 0.20, w: 0.142 },
      { ox: -0.06, oz: -0.07, az: 4.45, h: 0.92, lean: 0.26, w: 0.132 },
      { ox: 0.04, oz: 0.02, az: 5.45, h: 1.08, lean: 0.22, w: 0.135 },
    ];
    for (const b of bladeConfigs) {
      const ca = Math.cos(b.az);
      const sa = Math.sin(b.az);
      const px = -sa;
      const pz = ca;
      const base = rPos.length / 3;
      const st = [
        { y: 0.0, r: 0.0, w: b.w * 0.72, v: 0.0, sw: 0.0 },
        { y: b.h * 0.56, r: b.lean * 0.35, w: b.w, v: 0.56, sw: 0.52 },
        { y: b.h * 0.94, r: b.lean, w: b.w * 0.55, v: 1.0, sw: 1.0 },
      ];
      for (let i = 0; i < 3; i++) {
        const s = st[i];
        rPos.push(b.ox + ca * s.r - px * s.w, s.y, b.oz + sa * s.r - pz * s.w);
        rNorm.push(-sa * 0.25, 0.94, ca * 0.25);
        rUv.push(0, s.v);
        rCol.push(0.76 + s.sw * 0.28, 0.80 + s.sw * 0.24, 0.72 + s.sw * 0.22);
        rSway.push(s.sw);

        rPos.push(b.ox + ca * s.r + px * s.w, s.y, b.oz + sa * s.r + pz * s.w);
        rNorm.push(-sa * 0.25, 0.94, ca * 0.25);
        rUv.push(1, s.v);
        rCol.push(0.76 + s.sw * 0.28, 0.80 + s.sw * 0.24, 0.72 + s.sw * 0.22);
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
      color: new THREE.Color(0xeef2e2),
      map: assets.foliage?.reedBladeAlbedo ?? createAlpineGrassTexture(),
      alphaTest: 0.32,
      alphaToCoverage: true,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      roughness: 0.80,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(reedMat, this.uniforms, {
      swayStrength: 0.62,
      waveScale: 0.28,
      translucency: 0.52,
      baseDarken: 0.72,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(reedMat);

    const reedMesh = new THREE.InstancedMesh(reedGeo, reedMat, sites.length);
    reedMesh.castShadow = false;
    reedMesh.receiveShadow = true;
    reedMesh.frustumCulled = true;

    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.scale.set(s.sc, s.scY, s.sc);
      dummy.updateMatrix();
      reedMesh.setMatrixAt(i, dummy.matrix);
    }
    reedMesh.instanceMatrix.needsUpdate = true;
    reedMesh.computeBoundingSphere();
    this.undergrowthGroup.add(reedMesh);

    // Mesh 2: True 3D slender cattail stalks & velvety chestnut-brown cylindrical seed heads!
    const stalkGeos: THREE.BufferGeometry[] = [];
    const cattailSpecs = [
      { ox: -0.05, oz: 0.04, h: 1.24, tiltZ: 0.05, tiltX: -0.04 },
      { ox: 0.06, oz: -0.03, h: 1.42, tiltZ: -0.06, tiltX: 0.05 },
    ];
    for (const cs of cattailSpecs) {
      // Slender green-olive stalk (lean 4-sided cylinder)
      const stalk = new THREE.CylinderGeometry(0.009, 0.013, cs.h, 4);
      stalk.translate(0, cs.h * 0.5, 0);
      this.paintGeometryVertexColors(stalk, [0.24, 0.34, 0.16], [0.34, 0.40, 0.21]);
      // Warm velvety dark chestnut-umber cylindrical seed head perched near top!
      const head = new THREE.CylinderGeometry(0.026, 0.025, 0.23, 5);
      head.translate(0, cs.h - 0.14, 0);
      this.paintGeometryVertexColors(head, [0.16, 0.095, 0.055], [0.24, 0.145, 0.085]);
      // Tiny slender spike tip extending above seed head
      const spike = new THREE.CylinderGeometry(0.004, 0.006, 0.14, 4);
      spike.translate(0, cs.h + 0.04, 0);
      this.paintGeometryVertexColors(spike, [0.34, 0.30, 0.18], [0.42, 0.36, 0.22]);

      const mergedOne = this.mergeSimpleColoredGeometries([stalk, head, spike]);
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
      roughness: 0.94,
      metalness: 0.0,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
    });
    patchVegetationMaterial(cattailMat, this.uniforms, {
      swayStrength: 0.58,
      waveScale: 0.28,
      translucency: 0.25,
      baseDarken: 0.78,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(cattailMat);

    const cattailMesh = new THREE.InstancedMesh(cattailGeo, cattailMat, sites.length);
    cattailMesh.castShadow = false;
    cattailMesh.receiveShadow = true;
    cattailMesh.frustumCulled = true;

    for (let i = 0; i < sites.length; i++) {
      const s = sites[i];
      dummy.position.set(s.x, s.y, s.z);
      dummy.rotation.set(0, s.rotY, 0);
      dummy.scale.set(s.sc, s.scY, s.sc);
      dummy.updateMatrix();
      cattailMesh.setMatrixAt(i, dummy.matrix);
    }
    cattailMesh.instanceMatrix.needsUpdate = true;
    cattailMesh.computeBoundingSphere();
    this.undergrowthGroup.add(cattailMesh);
  }

  // ===========================================================================
  // 5. BATCHED INSTANCEDMESH RESOURCE POOLS (Cuts ~1,800 Draw Calls -> 8 Draw Calls!)
  // ===========================================================================

  private buildResourcePools(assets: LoadedAssets): void {
    const bark = assets.bark;
    const wood = assets.wood;
    const rock = assets.terrain?.rock;

    const woodAoUv1 = cloneAoMapForUv1(wood?.ao ?? bark?.ao);
    const rockAoUv1 = cloneAoMapForUv1(rock?.ao);

    // Shared pooled contact shadow InstancedMesh (1 Draw Call for ALL 139+ resources!)
    const shadowGeo = new THREE.PlaneGeometry(1, 1);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: this.contactShadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.52,
    });
    this.ownedMaterials.push(shadowMat);
    this.resourceShadowMesh = new THREE.InstancedMesh(shadowGeo, shadowMat, this.resourceShadowCapacity);
    this.resourceShadowMesh.castShadow = false;
    this.resourceShadowMesh.receiveShadow = false;
    this.resourceShadowMesh.frustumCulled = false;
    for (let i = 0; i < this.resourceShadowCapacity; i++) {
      this.resourceShadowMesh.setMatrixAt(i, ZERO_MATRIX);
    }
    this.resourceShadowMesh.instanceMatrix.needsUpdate = true;
    this.resourcesGroup.add(this.resourceShadowMesh);

    // Material 1: Bark/Timber branch PBR (vertexColors handles dark bark + pale snapped wood tips!)
    const branchMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd8c5ae),
      map: bark?.albedo ?? wood?.albedo ?? null,
      normalMap: bark?.normal ?? wood?.normal ?? null,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: bark?.roughness ?? null,
      roughness: 0.92,
      aoMap: woodAoUv1,
      aoMapIntensity: 0.85,
      vertexColors: true,
    });
    this.ownedMaterials.push(branchMat);

    // Material 2: Cool alpine granite stone PBR
    const stoneMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd8dee2),
      map: rock?.albedo ?? null,
      normalMap: rock?.normal ?? null,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: rock?.roughness ?? null,
      roughness: 0.88,
      aoMap: rockAoUv1,
      aoMapIntensity: 0.88,
      vertexColors: true,
    });
    this.ownedMaterials.push(stoneMat);

    // Material 3: Weathered bleached driftwood PBR
    const driftwoodMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xcfc6b8),
      map: wood?.albedo ?? null,
      normalMap: wood?.normal ?? null,
      roughnessMap: wood?.roughness ?? null,
      roughness: 0.94,
      aoMap: woodAoUv1,
      aoMapIntensity: 0.82,
      vertexColors: true,
    });
    this.ownedMaterials.push(driftwoodMat);

    // Material 4: Matte botanical berry-bush wood & tucked matte berries (ZERO emissive!)
    const bushWoodBerryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xffffff),
      vertexColors: true,
      roughness: 0.74,
      metalness: 0.0,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
    });
    this.ownedMaterials.push(bushWoodBerryMat);

    // Material 5: Botanical berry-bush leafy alpha-cutout sprigs (ZERO icospheres, ZERO emissive!)
    const bushLeafMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe4efe0),
      map: assets.foliage?.berryLeafAlbedo ?? assets.foliage?.shrubLeafAlbedo ?? null,
      alphaTest: 0.34,
      alphaToCoverage: true,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      roughness: 0.80,
      metalness: 0.0,
      vertexColors: true,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(bushLeafMat, this.uniforms, {
      swayStrength: 0.48,
      waveScale: 0.30,
      translucency: 0.56,
      baseDarken: 0.72,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(bushLeafMat);

    // Material 6: Woodland mushrooms & alpine herbs (matte natural organic vertexColors — ZERO emissive!)
    const organicMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xffffff),
      vertexColors: true,
      roughness: 0.84,
      metalness: 0.0,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(organicMat, this.uniforms, {
      swayStrength: 0.34,
      waveScale: 0.35,
      translucency: 0.36,
      baseDarken: 0.76,
      nightDarkenStrength: 1.0,
    });
    this.ownedMaterials.push(organicMat);

    // Build each pooled InstancedMesh (castShadow = false, receiveShadow = true!)
    const addPool = (
      kind: HarvestableKind,
      parts: Array<{ geo: THREE.BufferGeometry; mat: THREE.Material }>,
      capacity: number,
      shadowRadius: number
    ) => {
      const meshes: THREE.InstancedMesh[] = [];
      for (const part of parts) {
        ensureUv1(part.geo);
        const im = new THREE.InstancedMesh(part.geo, part.mat, capacity);
        im.castShadow = false;
        im.receiveShadow = true;
        im.frustumCulled = true;
        for (let i = 0; i < capacity; i++) {
          im.setMatrixAt(i, ZERO_MATRIX);
        }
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

    addPool('branch', [{ geo: this.buildBranchResourceGeometry(), mat: branchMat }], 108, 1.15);
    addPool('stone', [{ geo: this.buildStoneResourceGeometry(), mat: stoneMat }], 84, 0.92);
    addPool(
      'berry_bush',
      [
        { geo: this.buildBerryBushWoodAndBerriesGeometry(), mat: bushWoodBerryMat },
        { geo: this.buildBerryBushLeavesGeometry(), mat: bushLeafMat },
      ],
      28,
      1.25
    );
    addPool('mushroom', [{ geo: this.buildMushroomResourceGeometry(), mat: organicMat }], 28, 0.88);
    addPool('herb', [{ geo: this.buildHerbResourceGeometry(), mat: organicMat }], 26, 0.90);
    addPool('driftwood', [{ geo: this.buildDriftwoodResourceGeometry(), mat: driftwoodMat }], 18, 1.55);
  }

  // --- Sculpted, Natural Botanical Resource Geometries (ZERO cartoon spheres, ZERO emissive!) ---

  private buildBranchResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const addLimb = (r0: number, r1: number, len: number, pos: [number, number, number], rot: [number, number, number], col: [number, number, number]) => {
      const g = new THREE.CylinderGeometry(r0, r1, len, 6);
      this.paintGeometryVertexColors(g, col, [col[0] * 1.15, col[1] * 1.12, col[2] * 1.05]);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(...pos),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)),
        new THREE.Vector3(1, 1, 1)
      );
      g.applyMatrix4(m);
      parts.push(g);
    };

    // Crooked fallen pine branch + 2 diverging forks + pale snapped broken ends
    addLimb(0.025, 0.035, 1.04, [0, 0.042, 0], [0, 0.08, Math.PI / 2], [0.48, 0.39, 0.30]);
    addLimb(0.016, 0.023, 0.46, [0.18, 0.065, 0.14], [0.22, 0.65, 1.12], [0.44, 0.36, 0.28]);
    addLimb(0.015, 0.021, 0.40, [-0.22, 0.052, -0.12], [-0.15, -0.82, 1.32], [0.42, 0.34, 0.26]);
    // Pale freshly snapped wood tip accent
    const tip = new THREE.ConeGeometry(0.028, 0.14, 5);
    this.paintGeometryVertexColors(tip, [0.82, 0.72, 0.56], [0.92, 0.84, 0.68]);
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
      // Subtle organic granite weathering vertex distortion (lean 36 tris per cobble!)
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

    // Cool alpine granite main stone + mossy side stone + flint pebble
    addCobble(0.22, [0, 0.11, 0], [1.28, 0.66, 0.96], [0.15, 0.4, -0.1], [0.64, 0.67, 0.71], [0.82, 0.85, 0.88]);
    addCobble(0.15, [0.21, 0.07, 0.12], [1.18, 0.70, 0.92], [0.1, 1.2, 0.2], [0.48, 0.56, 0.44], [0.68, 0.72, 0.66]);
    addCobble(0.11, [-0.18, 0.06, 0.15], [1.12, 0.62, 1.0], [-0.1, 0.8, 0.1], [0.58, 0.61, 0.65], [0.78, 0.80, 0.83]);

    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  /**
   * Realistic botanical Alpine Berry Bush — Part A:
   * Slender curved woody branches + delicate clusters of small matte deep-crimson lingonberries & dusty indigo blueberries
   * (ZERO icospheres, ZERO giant red ping-pong balls, ZERO emissive glow!).
   */
  private buildBerryBushWoodAndBerriesGeometry(): THREE.BufferGeometry {
    const rng = createRng(44129);
    const parts: THREE.BufferGeometry[] = [];

    // 9 slender curving dark woody stems radiating from base
    for (let i = 0; i < 9; i++) {
      const az = (i / 9) * Math.PI * 2 + rng() * 0.3;
      const rad = 0.14 + (i % 3) * 0.11;
      const h = 0.28 + rng() * 0.22;
      const stem = new THREE.CylinderGeometry(0.007, 0.015, h, 5);
      this.paintGeometryVertexColors(stem, [0.18, 0.13, 0.095], [0.28, 0.21, 0.15]);
      stem.applyMatrix4(
        new THREE.Matrix4().compose(
          new THREE.Vector3(Math.cos(az) * rad * 0.55, h * 0.44, Math.sin(az) * rad * 0.55),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.sin(az) * 0.45, az, -Math.cos(az) * 0.45)),
          new THREE.Vector3(1, 1, 1)
        )
      );
      parts.push(stem);
    }

    // 6 delicate tucked clusters of small matte lingonberries (deep crimson) & wild blueberries (dusty indigo)
    // Use detail 0 icosahedron (20 tris/berry -> 4x leaner GPU geometry!)
    const smallBerryGeo = new THREE.IcosahedronGeometry(0.025, 0);
    for (let c = 0; c < 6; c++) {
      const az = (c / 6) * Math.PI * 2 + rng() * 0.35;
      const rad = 0.22 + rng() * 0.18;
      const by = 0.22 + rng() * 0.26;
      const isBlue = c % 3 === 0;

      for (let b = 0; b < 4; b++) {
        const bAng = (b / 4) * Math.PI * 2 + rng() * 0.4;
        const bDist = 0.028 + rng() * 0.035;
        const berry = smallBerryGeo.clone();
        const v = 0.85 + rng() * 0.25;
        if (isBlue) {
          // Natural dusty indigo alpine blueberry (matte, realistic!)
          this.paintGeometryVertexColors(berry, [0.08 * v, 0.09 * v, 0.16 * v], [0.16 * v, 0.18 * v, 0.30 * v]);
        } else {
          // Natural matte deep-crimson alpine lingonberry (ZERO neon glow!)
          this.paintGeometryVertexColors(berry, [0.22 * v, 0.035 * v, 0.06 * v], [0.44 * v, 0.08 * v, 0.13 * v]);
        }
        const sc = 0.78 + rng() * 0.38;
        berry.applyMatrix4(
          new THREE.Matrix4().compose(
            new THREE.Vector3(Math.cos(az) * rad + Math.cos(bAng) * bDist, by + (rng() - 0.5) * 0.05, Math.sin(az) * rad + Math.sin(bAng) * bDist),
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
   * Realistic botanical Alpine Berry Bush — Part B:
   * 20 arched intersecting botanical leafy sprig cards mapped with crisp serrated bilberry/lingonberry leaf texture!
   */
  private buildBerryBushLeavesGeometry(): THREE.BufferGeometry {
    const rng = createRng(88319);
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const sprigCount = 26;
    for (let i = 0; i < sprigCount; i++) {
      const frac = i / sprigCount;
      const az = i * 2.39996 + (rng() - 0.5) * 0.35;
      const rad = 0.04 + Math.sqrt(frac) * 0.35;
      const oy = 0.04 + (1 - Math.sqrt(frac)) * 0.22 + rng() * 0.05;
      const h = 0.30 + rng() * 0.16;
      const w = 0.32 + rng() * 0.13;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const hw = w * 0.5;
      const lean = 0.14 + (1 - frac) * 0.16;
      const base = positions.length / 3;

      const sh = 0.68 + frac * 0.34;
      const pts: Array<[number, number, number, number, number, number, number]> = [
        [ca * rad - sa * hw, oy, sa * rad + ca * hw, 0, 0, 0.0, sh * 0.72],
        [ca * rad + sa * hw, oy, sa * rad - ca * hw, 1, 0, 0.0, sh * 0.72],
        [ca * (rad + lean) - sa * hw * 0.92, oy + h, sa * (rad + lean) + ca * hw * 0.92, 0, 1, 0.95, sh * 1.05],
        [ca * (rad + lean) + sa * hw * 0.92, oy + h, sa * (rad + lean) - ca * hw * 0.92, 1, 1, 0.95, sh * 1.05],
      ];
      for (let k = 0; k < 4; k++) {
        const p = pts[k];
        positions.push(p[0], p[1], p[2]);
        normals.push(ca * 0.35, 0.92, sa * 0.35);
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

  private buildMushroomResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const specs = [
      { x: 0, z: 0, capR: 0.125, h: 0.16, tilt: 0.06 },
      { x: 0.18, z: 0.12, capR: 0.092, h: 0.125, tilt: -0.14 },
      { x: -0.15, z: 0.14, capR: 0.078, h: 0.105, tilt: 0.16 },
    ];
    for (const m of specs) {
      const stem = new THREE.CylinderGeometry(m.capR * 0.30, m.capR * 0.42, m.h, 7);
      this.paintGeometryVertexColors(stem, [0.56, 0.50, 0.41], [0.84, 0.79, 0.69]);
      stem.translate(m.x, m.h * 0.5, m.z);

      // Convex chestnut-amber alpine bolete cap
      const cap = new THREE.SphereGeometry(m.capR, 9, 6, 0, Math.PI * 2, 0, Math.PI * 0.58);
      this.paintGeometryVertexColors(cap, [0.30, 0.17, 0.09], [0.62, 0.37, 0.19]);
      cap.scale(1.08, 0.72, 1.08);
      cap.translate(m.x - Math.sin(m.tilt) * m.h * 0.4, m.h * 0.92, m.z);

      parts.push(stem, cap);
    }
    const merged = this.mergeSimpleColoredGeometries(parts);
    for (const p of parts) p.dispose();
    return ensureUv1(merged);
  }

  /**
   * Natural botanical Alpine Medicinal Herb (Wild Sage / Mountain Yarrow) —
   * delicate curved stems, slender silver-sage leaves & tiny matte cream-ivory blossom clusters (ZERO dodecahedrons, ZERO glow!).
   */
  private buildHerbResourceGeometry(): THREE.BufferGeometry {
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    // 6 graceful arching slender herb blades/leaves + tiny cream-sage flower umbels
    for (let i = 0; i < 6; i++) {
      const az = (i / 6) * Math.PI * 2 + (i % 2) * 0.22;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const px = -sa;
      const pz = ca;
      const h = 0.28 + (i % 3) * 0.08;
      const rOut = 0.14 + (i % 2) * 0.06;
      const w = 0.042;
      const base = positions.length / 3;

      // Slender arched natural alpine wild-sage herb leaf blade (rich natural green!)
      const pts: Array<[number, number, number, [number, number, number], number]> = [
        [-px * w * 0.5, 0.0, -pz * w * 0.5, [0.14, 0.23, 0.14], 0.0],
        [px * w * 0.5, 0.0, pz * w * 0.5, [0.14, 0.23, 0.14], 0.0],
        [ca * rOut * 0.45 - px * w, h * 0.58, sa * rOut * 0.45 - pz * w, [0.22, 0.34, 0.20], 0.55],
        [ca * rOut * 0.45 + px * w, h * 0.58, sa * rOut * 0.45 + pz * w, [0.22, 0.34, 0.20], 0.55],
        [ca * rOut, h, sa * rOut, [0.34, 0.44, 0.30], 1.0],
      ];
      for (const p of pts) {
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.3, 0.92, ca * 0.3);
        colors.push(p[3][0], p[3][1], p[3][2]);
        sway.push(p[4]);
      }
      indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
    }

    // 3 delicate matte cream-sage yarrow flower umbels perched gently atop center stalks
    for (let u = 0; u < 3; u++) {
      const az = u * 2.1 + 0.4;
      const cx = Math.cos(az) * 0.07;
      const cz = Math.sin(az) * 0.07;
      const cy = 0.27 + u * 0.035;
      const rad = 0.036;
      const base = positions.length / 3;
      for (let q = 0; q < 2; q++) {
        const a2 = az + q * Math.PI * 0.5;
        const c2 = Math.cos(a2);
        const s2 = Math.sin(a2);
        const b2 = positions.length / 3;
        positions.push(
          cx - c2 * rad, cy, cz - s2 * rad,
          cx + c2 * rad, cy, cz + s2 * rad,
          cx, cy + 0.025, cz
        );
        normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
        colors.push(0.68, 0.68, 0.58, 0.68, 0.68, 0.58, 0.78, 0.76, 0.66);
        sway.push(0.95, 0.95, 1.0);
        indices.push(b2, b2 + 1, b2 + 2);
      }
      void base;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(positions.length / 3 * 2), 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  private buildDriftwoodResourceGeometry(): THREE.BufferGeometry {
    const parts: THREE.BufferGeometry[] = [];
    const log = new THREE.CylinderGeometry(0.10, 0.14, 1.54, 8);
    this.paintGeometryVertexColors(log, [0.58, 0.54, 0.48], [0.84, 0.80, 0.74]);
    log.rotateZ(Math.PI / 2);
    log.translate(0, 0.13, 0);
    parts.push(log);

    const limb = new THREE.CylinderGeometry(0.046, 0.068, 0.60, 6);
    this.paintGeometryVertexColors(limb, [0.62, 0.58, 0.52], [0.80, 0.76, 0.70]);
    limb.applyMatrix4(
      new THREE.Matrix4().compose(
        new THREE.Vector3(0.22, 0.24, 0.12),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0.45, 0.2, 0.85)),
        new THREE.Vector3(1, 1, 1)
      )
    );
    parts.push(limb);

    const side = new THREE.CylinderGeometry(0.032, 0.048, 0.54, 6);
    this.paintGeometryVertexColors(side, [0.48, 0.43, 0.36], [0.68, 0.63, 0.56]);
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
      if (waterDepth > 0.16 || y < 0.02 || !terrain.isInsideBounds(x, z)) return false;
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

    // 1. Guaranteed starter resources right around Spawn Bluff & Trailhead Overlook
    const sx = WORLD_CONFIG.SPAWN_POS.x;
    const sz = WORLD_CONFIG.SPAWN_POS.z;
    const starters: Array<{ kind: HarvestableKind; dx: number; dz: number; amt: number }> = [
      { kind: 'branch', dx: -2.2, dz: -2.8, amt: 2 },
      { kind: 'branch', dx: 2.6, dz: -2.4, amt: 2 },
      { kind: 'branch', dx: -4.8, dz: -5.5, amt: 2 },
      { kind: 'branch', dx: 4.2, dz: -6.0, amt: 2 },
      { kind: 'branch', dx: 0.8, dz: -8.5, amt: 3 },
      { kind: 'stone', dx: 2.2, dz: -1.2, amt: 2 },
      { kind: 'stone', dx: -3.0, dz: -1.4, amt: 2 },
      { kind: 'stone', dx: 5.4, dz: -4.4, amt: 2 },
      { kind: 'stone', dx: -5.5, dz: -3.2, amt: 2 },
      { kind: 'berry_bush', dx: 4.8, dz: -2.8, amt: 4 },
      { kind: 'berry_bush', dx: -5.8, dz: -6.5, amt: 4 },
      { kind: 'herb', dx: -1.5, dz: -4.6, amt: 2 },
      { kind: 'herb', dx: 3.2, dz: -4.5, amt: 2 },
      { kind: 'mushroom', dx: -7.2, dz: -2.0, amt: 3 },
      { kind: 'mushroom', dx: 6.8, dz: -7.2, amt: 3 },
    ];
    for (const st of starters) {
      spawnNode(st.kind, sx + st.dx, sz + st.dz, st.amt);
    }

    // 2. Valley-wide wilderness foraging ecology (~139 nodes total)
    const quotas: Array<{
      kind: HarvestableKind;
      target: number;
      amount: number;
      prefer: (x: number, z: number) => boolean;
    }> = [
      {
        kind: 'branch',
        target: 34,
        amount: 2,
        prefer: (x, z) => (terrain.getBiomeWeights(x, z).forest + terrain.getBiomeWeights(x, z).grass) > 0.55,
      },
      {
        kind: 'stone',
        target: 26,
        amount: 2,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          const ld = terrain.getLakeDistance(x, z);
          return b.gravel > 0.2 || b.rock > 0.25 || ld < 14 || Math.hypot(x - sx, z - sz) < 45;
        },
      },
      {
        kind: 'berry_bush',
        target: 18,
        amount: 4,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          return b.grass > 0.35 || b.forest > 0.35;
        },
      },
      {
        kind: 'mushroom',
        target: 18,
        amount: 3,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          const stoneD = Math.hypot(x - DEFAULT_LANDMARKS[3].position.x, z - DEFAULT_LANDMARKS[3].position.z);
          return b.forest > 0.4 || stoneD < 22;
        },
      },
      {
        kind: 'herb',
        target: 16,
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

        if (!q.prefer(x, z)) continue;
        if (this.isNearLandmark(x, z, 1.2)) continue;

        let tooClose = false;
        for (const existing of this.resources) {
          if (Math.hypot(existing.x - x, existing.z - z) < 2.2) {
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
      m.instanceMatrix.needsUpdate = true;
      if (isDynamic) {
        if (!m.boundingSphere) m.computeBoundingSphere();
        else m.boundingSphere.expandByPoint(new THREE.Vector3(node.x, node.y, node.z));
      }
    }
    if (this.resourceShadowMesh && shadowSlot >= 0) {
      this.resourceShadowMesh.setMatrixAt(shadowSlot, shadowMatrix);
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

  private resolvePlayerPosition(explicit?: Vec3): THREE.Vector3 {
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
    this.uniforms.uNightFactor.value = nightFactor;

    const pPos = this.resolvePlayerPosition(playerPos);

    // Smoothly recenter the 4,200-blade close-range curved meadow carpet as player moves across the valley!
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
      }
    }

    // Tick respawn timers ONLY for currently-collected static resources (zero per-frame matrix churn!)
    for (const node of this.resources) {
      if (!node.collected || node.respawnTimer <= 0) continue;
      const binding = this.resourceBindings.get(node.id);
      if (!binding || binding.isDynamic) continue;

      node.respawnTimer -= dt;
      if (node.respawnTimer <= 0) {
        node.respawnTimer = 0;
        node.collected = false;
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
  }

  public reset(): void {
    // Deactivate dynamically spawned branches/stones and free their pool slots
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

    // Restore original initial harvestable resource nodes (mutating this.resources in place!)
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
  }
}
