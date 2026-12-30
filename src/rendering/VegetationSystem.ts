import * as THREE from 'three';
import {
  AtmosphereState,
  DEFAULT_LANDMARKS,
  ResourceKind,
  ResourceNode,
  WORLD_CONFIG,
} from '../types/game';
import type { LoadedAssets } from '../assets/TextureLibrary';
import type { ITerrainSystem } from '../world/TerrainSystem';
import {
  VegetationShaderUniforms,
  createAlpineGrassTexture,
  createVegetationShaderUniforms,
  createWoodlandFernTexture,
  patchVegetationMaterial,
} from './vegetationShaders';

interface ResourceVisual {
  node: ResourceNode;
  group: THREE.Group;
  contactShadow: THREE.Mesh;
  swayPhase: number;
  baseRotY: number;
  isDynamic: boolean;
}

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

  private resourceVisuals = new Map<string, ResourceVisual>();
  private initialResourceSnapshots: ResourceNode[] = [];
  private dynamicResourceIds: string[] = [];
  private dynamicIdCounter = 1;
  private fallbackContactShadowTex: THREE.Texture | null = null;

  // Shared textures & materials for harvestable 3D resources
  private woodMat: THREE.MeshStandardMaterial | null = null;
  private bleachedWoodMat: THREE.MeshStandardMaterial | null = null;
  private stoneMat: THREE.MeshStandardMaterial | null = null;
  private mossStoneMat: THREE.MeshStandardMaterial | null = null;
  private foliageMat: THREE.MeshStandardMaterial | null = null;
  private berryMat: THREE.MeshStandardMaterial | null = null;
  private mushroomCapMat: THREE.MeshStandardMaterial | null = null;
  private mushroomStemMat: THREE.MeshStandardMaterial | null = null;
  private herbLeafMat: THREE.MeshStandardMaterial | null = null;
  private herbBlossomMat: THREE.MeshStandardMaterial | null = null;
  private contactShadowTex: THREE.Texture | null = null;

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
    this.resourceVisuals.clear();
    this.initialResourceSnapshots = [];
    this.dynamicResourceIds = [];
    this.dynamicIdCounter = 1;

    this.contactShadowTex = assets.contactShadow || this.createFallbackContactShadow();
    this.buildResourceMaterials(assets);

    const rng = createRng(991773);

    // 1. Build lush instanced undergrowth with custom wind-wave shaders
    this.buildInstancedGrass(terrain, assets, rng);
    this.buildInstancedFerns(terrain, assets, rng);
    this.buildInstancedWildflowers(terrain, rng);
    this.buildInstancedCattails(terrain, rng);
    this.scatterPhotoscannedWoodlandFerns(terrain, assets, rng);

    // 2. Populate harvestable 3D ResourceNodes across the playable valley
    this.populateResources(terrain, rng);
    this.initialResourceSnapshots = this.resources.map((r) => ({ ...r }));
  }

  /**
   * Scatters photoscanned Poly Haven woodland fern clusters (assets.models.fern) tucked into shaded groves.
   */
  private scatterPhotoscannedWoodlandFerns(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const fernModel = assets.models?.fern;
    if (!fernModel) return;
    const cluster = new THREE.Group();
    cluster.name = 'PhotoscannedFerns';
    let placed = 0;
    for (let i = 0; i < 180 && placed < 42; i++) {
      const range = 95;
      const x = (rng() - 0.5) * 2 * range;
      const z = (rng() - 0.5) * 2 * range + 4;
      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.4 || y > 18.0) continue;
      if (terrain.getWaterDepth(x, z) > 0.02 || terrain.getSlope(x, z) > 0.5) continue;
      if (this.isNearLandmark(x, z, 2.4)) continue;
      const bio = terrain.getBiomeWeights(x, z);
      if (bio.forest < 0.25) continue;
      const fern = fernModel.clone(true);
      const sc = 0.85 + rng() * 0.72;
      fern.scale.setScalar(sc);
      fern.position.set(x, y - 0.03, z);
      fern.rotation.y = rng() * Math.PI * 2;
      cluster.add(fern);
      placed++;
    }
    if (cluster.children.length > 0) {
      this.undergrowthGroup.add(cluster);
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

  private buildResourceMaterials(assets: LoadedAssets): void {
    const bark = assets.bark;
    const wood = assets.wood;
    const rock = assets.terrain?.rock;

    this.woodMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x7a5a3e),
      map: bark?.albedo ?? wood?.albedo ?? null,
      roughness: 0.9,
    });
    this.bleachedWoodMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x9e9384),
      map: wood?.albedo ?? null,
      roughness: 0.94,
    });
    this.stoneMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x8b8f91),
      map: rock?.albedo ?? null,
      normalMap: rock?.normal ?? null,
      roughnessMap: rock?.roughness ?? null,
      roughness: 0.86,
    });
    this.mossStoneMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x5c6b54),
      map: rock?.albedo ?? null,
      roughness: 0.92,
    });
    this.foliageMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x55843d),
      emissive: new THREE.Color(0x0b1608),
      emissiveIntensity: 0.35,
      roughness: 0.78,
      side: THREE.DoubleSide,
    });
    this.berryMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd4304f),
      emissive: new THREE.Color(0x540818),
      emissiveIntensity: 0.65,
      roughness: 0.32,
      metalness: 0.06,
    });
    this.mushroomCapMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xb87c46),
      roughness: 0.58,
    });
    this.mushroomStemMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd8cbb4),
      roughness: 0.78,
    });
    this.herbLeafMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x62855a),
      roughness: 0.74,
      side: THREE.DoubleSide,
    });
    this.herbBlossomMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd6d9e8),
      emissive: new THREE.Color(0x222838),
      emissiveIntensity: 0.2,
      roughness: 0.7,
    });
  }

  private isNearLandmark(x: number, z: number, extraClear = 2.2): boolean {
    for (const lm of DEFAULT_LANDMARKS) {
      if (Math.hypot(x - lm.position.x, z - lm.position.z) < extraClear) return true;
    }
    return false;
  }

  /**
   * 3,000 lush alpine grass tufts arranged in organic meadow drifts across the valley.
   */
  private buildInstancedGrass(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const targetCount = 3000;
    const grassTex = createAlpineGrassTexture();

    // Crossed 2-card organic grass tuft geometry (6 quads = 12 triangles per tuft!)
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const cardAngles = [0, Math.PI * 0.5, Math.PI * 0.25];
    for (let c = 0; c < cardAngles.length; c++) {
      const ang = cardAngles[c];
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const w = 0.42;
      const h = 0.46 + (c === 2 ? -0.05 : 0.03);
      const base = positions.length / 3;

      // Bottom-left, bottom-right, mid-left, mid-right, top-left, top-right
      const pts: Array<[number, number, number, number, number, number]> = [
        [-ca * w, 0, -sa * w, 0, 0, 0.0],
        [ca * w, 0, sa * w, 1, 0, 0.0],
        [-ca * w * 0.85, h * 0.52, -sa * w * 0.85, 0, 0.52, 0.55],
        [ca * w * 0.85, h * 0.52, sa * w * 0.85, 1, 0.52, 0.55],
        [-ca * w * 0.65, h, -sa * w * 0.65, 0, 1, 1.0],
        [ca * w * 0.65, h, sa * w * 0.65, 1, 1, 1.0],
      ];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        positions.push(p[0], p[1], p[2]);
        normals.push(-sa * 0.35, 0.92, ca * 0.35);
        uvs.push(p[3], p[4]);
        const shade = 0.88 + p[5] * 0.22;
        colors.push(shade, shade, shade * 0.96);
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

    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xf4f8e6),
      map: grassTex,
      alphaTest: 0.28,
      side: THREE.DoubleSide,
      roughness: 0.78,
      vertexColors: true,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 1.05,
      waveScale: 0.42,
      translucency: 0.68,
      baseDarken: 0.84,
    });

    const mesh = new THREE.InstancedMesh(geo, mat, targetCount);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = false;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    let attempts = 0;

    // Harmonized sunlit alpine meadow & forest-edge hues matching TerrainSystem meadow!
    const grassPalette = [
      new THREE.Color(0x8ca85c),
      new THREE.Color(0x7d9a4f),
      new THREE.Color(0xa1b468),
      new THREE.Color(0x95a85c),
      new THREE.Color(0xa8ab6a),
      new THREE.Color(0x75944b),
    ];

    while (placed < targetCount && attempts < targetCount * 8) {
      attempts++;
      // Bias 68% toward playable central valley & lush spawn overlook meadow, 32% broader alpine basin
      const inValley = rng() < 0.68;
      const range = inValley ? 72 : 165;
      const x = (rng() - 0.5) * 2 * range + (inValley ? 4 : 0);
      const z = (rng() - 0.5) * 2 * range + (inValley ? 16 : 0);

      if (!terrain.isInsideBounds(x, z)) continue;

      const y = terrain.getHeight(x, z);
      if (y < 0.15 || y > 23.0) continue;

      const waterDepth = terrain.getWaterDepth(x, z);
      if (waterDepth > 0.02) continue;

      const slope = terrain.getSlope(x, z);
      if (slope > 0.58) continue;

      if (this.isNearLandmark(x, z, 1.5)) continue;

      // Meadow drift noise modulation so grass forms organic lush patches rather than uniform scatter
      const drift =
        Math.sin(x * 0.085) * Math.cos(z * 0.085) +
        Math.sin((x + z) * 0.042) * 0.65;
      const bio = terrain.getBiomeWeights(x, z);
      const grassAffinity = bio.grass * 0.92 + bio.forest * 0.38 + 0.36 + drift * 0.26;
      if (rng() > grassAffinity) continue;

      // Natural meadow blade height near spawn & valley floor
      const spawnDist = Math.hypot(x - WORLD_CONFIG.SPAWN_POS.x, z - WORLD_CONFIG.SPAWN_POS.z);
      const scaleY = (0.74 + rng() * 0.85) * (spawnDist < 3.2 ? 0.58 : 1.0) * (1 - bio.rock * 0.45);
      const scaleXZ = 0.92 + rng() * 0.68;

      dummy.position.set(x, y - 0.03, z);
      dummy.rotation.set((rng() - 0.5) * 0.12, rng() * Math.PI * 2, (rng() - 0.5) * 0.12);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();
      mesh.setMatrixAt(placed, dummy.matrix);

      const baseCol = grassPalette[Math.floor(rng() * grassPalette.length)];
      const bright = 0.85 + rng() * 0.3;
      color.setRGB(baseCol.r * bright, baseCol.g * bright, baseCol.b * bright);
      mesh.setColorAt(placed, color);
      placed++;
    }

    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.undergrowthGroup.add(mesh);

    // Keep reference to assets.terrain.grass for compatibility if inspected
    if (assets.foliage?.grassAlbedo) {
      grassTex.anisotropy = assets.foliage.grassAlbedo.anisotropy || 4;
    }
  }

  /**
   * 450 arched woodland ferns tucked organically into shaded forest floors, tree roots & damp hollows.
   */
  private buildInstancedFerns(
    terrain: ITerrainSystem,
    assets: LoadedAssets,
    rng: () => number
  ): void {
    const targetCount = 450;
    const fernTex = assets.foliage?.fernAlbedo ?? createWoodlandFernTexture();

    // Arched multi-frond rosette fern geometry (7 gracefully arching serrated fronds!)
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const frondCount = 7;
    for (let f = 0; f < frondCount; f++) {
      const az = (f / frondCount) * Math.PI * 2 + (f % 2) * 0.22;
      const ca = Math.cos(az);
      const sa = Math.sin(az);
      const px = -sa;
      const pz = ca;
      const len = 0.72 + (f % 2) * 0.22;
      const maxH = 0.42 + (f % 2) * 0.14;
      const maxW = 0.22;
      const base = positions.length / 3;

      // 3 stations along arching frond: base -> arched shoulder -> drooping tip
      const stations = [
        { r: 0.03, y: 0.02, w: 0.09, v: 0.0, sw: 0.05 },
        { r: len * 0.48, y: maxH, w: maxW, v: 0.52, sw: 0.55 },
        { r: len, y: maxH * 0.62, w: maxW * 0.72, v: 1.0, sw: 0.95 },
      ];

      for (let s = 0; s < stations.length; s++) {
        const st = stations[s];
        const sh = 0.65 + st.sw * 0.4;
        // Left edge
        positions.push(ca * st.r - px * st.w, st.y - st.w * 0.12, sa * st.r - pz * st.w);
        normals.push(-sa * 0.3, 0.9, ca * 0.3);
        uvs.push(0, st.v);
        colors.push(sh * 0.92, sh, sh * 0.88);
        sway.push(st.sw);
        // Right edge
        positions.push(ca * st.r + px * st.w, st.y + st.w * 0.12, sa * st.r + pz * st.w);
        normals.push(-sa * 0.3, 0.9, ca * 0.3);
        uvs.push(1, st.v);
        colors.push(sh * 0.92, sh, sh * 0.88);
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
      color: new THREE.Color(0x7ea86a),
      map: fernTex,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
      roughness: 0.74,
      vertexColors: true,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 0.55,
      waveScale: 0.28,
      translucency: 0.72,
      baseDarken: 0.52,
    });

    const mesh = new THREE.InstancedMesh(geo, mat, targetCount);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.frustumCulled = false;

    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    let placed = 0;
    let attempts = 0;

    while (placed < targetCount && attempts < targetCount * 12) {
      attempts++;
      const range = 135;
      const x = (rng() - 0.5) * 2 * range;
      const z = (rng() - 0.5) * 2 * range;

      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      if (y < 0.35 || y > 20.5) continue;
      if (terrain.getWaterDepth(x, z) > 0.04) continue;
      if (terrain.getSlope(x, z) > 0.55) continue;

      const bio = terrain.getBiomeWeights(x, z);
      // Ferns thrive in shaded woodland & damp mossy hollows (Standing Stones woods, west/east slopes)
      const stoneDist = Math.hypot(x - DEFAULT_LANDMARKS[3].position.x, z - DEFAULT_LANDMARKS[3].position.z);
      const hollowBonus = stoneDist < 26 ? 0.42 : 0;
      const shadeChance = bio.forest * 0.9 + 0.12 + hollowBonus;
      if (rng() > shadeChance) continue;
      if (this.isNearLandmark(x, z, 2.6)) continue;

      const sc = 0.72 + rng() * 0.92;
      dummy.position.set(x, y - 0.04, z);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(sc, sc * (0.85 + rng() * 0.32), sc);
      dummy.updateMatrix();
      mesh.setMatrixAt(placed, dummy.matrix);

      const v = 0.78 + rng() * 0.34;
      color.setRGB(0.32 * v, 0.54 * v, 0.27 * v);
      mesh.setColorAt(placed, color);
      placed++;
    }

    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.undergrowthGroup.add(mesh);
  }

  /**
   * 350 alpine wildflowers in 3 botanical varieties: Lupine (violet-blue spire),
   * Arnica (golden-yellow alpine bloom), and Alpine Daisies (white petals + gold heart).
   */
  private buildInstancedWildflowers(terrain: ITerrainSystem, rng: () => number): void {
    // Build combined botanical alpine wildflower clump geometry (stems + leaves + sculpted blossoms)
    const buildFlowerCluster = (kind: 'lupine' | 'arnica' | 'daisy'): THREE.BufferGeometry => {
      const positions: number[] = [];
      const normals: number[] = [];
      const colors: number[] = [];
      const sway: number[] = [];
      const indices: number[] = [];

      const addQuad = (
        x1: number, y1: number, z1: number,
        x2: number, y2: number, z2: number,
        x3: number, y3: number, z3: number,
        x4: number, y4: number, z4: number,
        col: [number, number, number],
        sw1: number, sw2: number
      ) => {
        const b = positions.length / 3;
        positions.push(x1, y1, z1, x2, y2, z2, x3, y3, z3, x4, y4, z4);
        normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0);
        colors.push(col[0], col[1], col[2], col[0], col[1], col[2], col[0], col[1], col[2], col[0], col[1], col[2]);
        sway.push(sw1, sw1, sw2, sw2);
        indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      };

      const stemCol: [number, number, number] = [0.22, 0.42, 0.18];

      if (kind === 'lupine') {
        // Tall violet-indigo alpine lupine spires (3 stalks per clump)
        const petalColors: Array<[number, number, number]> = [
          [0.42, 0.32, 0.78],
          [0.58, 0.42, 0.86],
          [0.76, 0.62, 0.94],
        ];
        for (let s = 0; s < 3; s++) {
          const ox = (s - 1) * 0.11;
          const oz = Math.sin(s * 2.1) * 0.08;
          const h = 0.44 + (s === 1 ? 0.12 : 0.0);
          // Stem cross
          addQuad(ox - 0.015, 0, oz, ox + 0.015, 0, oz, ox + 0.012, h * 0.45, oz, ox - 0.012, h * 0.45, oz, stemCol, 0, 0.5);
          addQuad(ox, 0, oz - 0.015, ox, 0, oz + 0.015, ox, h * 0.45, oz + 0.012, ox, h * 0.45, oz - 0.012, stemCol, 0, 0.5);
          addQuad(ox - 0.012, h * 0.45, oz, ox + 0.012, h * 0.45, oz, ox + 0.008, h, oz, ox - 0.008, h, oz, stemCol, 0.5, 1.0);
          // Tiered violet-indigo flower florets along upper spire
          for (let t = 0; t < 4; t++) {
            const ty = h * (0.5 + t * 0.13);
            const r = (0.055 - t * 0.01);
            const col = petalColors[Math.min(2, t)];
            addQuad(ox - r, ty, oz - r, ox + r, ty, oz + r, ox + r * 0.85, ty + 0.07, oz + r * 0.85, ox - r * 0.85, ty + 0.07, oz - r * 0.85, col, 0.6 + t * 0.1, 0.75 + t * 0.08);
            addQuad(ox - r, ty, oz + r, ox + r, ty, oz - r, ox + r * 0.85, ty + 0.07, oz - r * 0.85, ox - r * 0.85, ty + 0.07, oz + r * 0.85, col, 0.6 + t * 0.1, 0.75 + t * 0.08);
          }
        }
      } else if (kind === 'arnica') {
        // Bright golden-orange mountain arnica flowers
        const goldCol: [number, number, number] = [0.98, 0.76, 0.16];
        const centerCol: [number, number, number] = [0.82, 0.44, 0.08];
        for (let s = 0; s < 3; s++) {
          const ang = s * 2.1;
          const ox = Math.cos(ang) * 0.12;
          const oz = Math.sin(ang) * 0.12;
          const h = 0.28 + s * 0.07;
          addQuad(ox - 0.012, 0, oz, ox + 0.012, 0, oz, ox + 0.01, h, oz, ox - 0.01, h, oz, stemCol, 0, 0.9);
          addQuad(ox, 0, oz - 0.012, ox, 0, oz + 0.012, ox, h, oz + 0.01, ox, h, oz - 0.01, stemCol, 0, 0.9);
          // 4-petal golden bloom head
          const r = 0.085;
          addQuad(ox - r, h, oz, ox + r, h, oz, ox + r * 0.5, h + 0.03, oz + r, ox - r * 0.5, h + 0.03, oz + r, goldCol, 0.9, 1.0);
          addQuad(ox + r, h, oz, ox - r, h, oz, ox - r * 0.5, h + 0.03, oz - r, ox + r * 0.5, h + 0.03, oz - r, goldCol, 0.9, 1.0);
          addQuad(ox - 0.032, h + 0.01, oz - 0.032, ox + 0.032, h + 0.01, oz - 0.032, ox + 0.032, h + 0.01, oz + 0.032, ox - 0.032, h + 0.01, oz + 0.032, centerCol, 1.0, 1.0);
        }
      } else {
        // Crisp alpine white mountain daisies with warm golden centers
        const whiteCol: [number, number, number] = [0.96, 0.96, 0.92];
        const centerCol: [number, number, number] = [0.95, 0.78, 0.22];
        for (let s = 0; s < 4; s++) {
          const ang = s * 1.57 + 0.3;
          const ox = Math.cos(ang) * 0.13;
          const oz = Math.sin(ang) * 0.13;
          const h = 0.2 + (s % 2) * 0.09;
          addQuad(ox - 0.009, 0, oz, ox + 0.009, 0, oz, ox + 0.008, h, oz, ox - 0.008, h, oz, stemCol, 0, 0.9);
          const r = 0.062;
          addQuad(ox - r, h, oz, ox, h + 0.02, oz - r, ox + r, h, oz, ox, h + 0.02, oz + r, whiteCol, 0.95, 1.0);
          addQuad(ox - r * 0.45, h + 0.01, oz - r * 0.45, ox + r * 0.45, h + 0.01, oz - r * 0.45, ox + r * 0.45, h + 0.01, oz + r * 0.45, ox - r * 0.45, h + 0.01, oz + r * 0.45, centerCol, 1.0, 1.0);
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
      geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    const varieties: Array<{ kind: 'lupine' | 'arnica' | 'daisy'; count: number }> = [
      { kind: 'lupine', count: 130 },
      { kind: 'arnica', count: 110 },
      { kind: 'daisy', count: 110 },
    ];

    const dummy = new THREE.Object3D();

    for (const v of varieties) {
      const geo = buildFlowerCluster(v.kind);
      const mat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        emissive: new THREE.Color(0x18150e),
        emissiveIntensity: 0.22,
        roughness: 0.68,
        side: THREE.DoubleSide,
      });
      patchVegetationMaterial(mat, this.uniforms, {
        swayStrength: 0.92,
        waveScale: 0.36,
        translucency: 0.62,
        baseDarken: 0.82,
      });

      const mesh = new THREE.InstancedMesh(geo, mat, v.count);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.frustumCulled = false;

      let placed = 0;
      let attempts = 0;
      while (placed < v.count && attempts < v.count * 14) {
        attempts++;
        // Cluster wildflowers into scenic sunny meadow drifts near spawn overlook & lake meadows
        const cx = WORLD_CONFIG.SPAWN_POS.x + 14 + (rng() - 0.5) * 92;
        const cz = WORLD_CONFIG.SPAWN_POS.z - 10 + (rng() - 0.5) * 86;
        const x = cx + (rng() - 0.5) * 14;
        const z = cz + (rng() - 0.5) * 14;

        if (!terrain.isInsideBounds(x, z)) continue;
        const y = terrain.getHeight(x, z);
        if (y < 0.6 || y > 17.5) continue;
        if (terrain.getWaterDepth(x, z) > 0.0) continue;
        if (terrain.getSlope(x, z) > 0.45) continue;
        if (this.isNearLandmark(x, z, 1.8)) continue;

        const sc = 0.8 + rng() * 0.72;
        dummy.position.set(x, y - 0.02, z);
        dummy.rotation.set(0, rng() * Math.PI * 2, 0);
        dummy.scale.set(sc, sc * (0.85 + rng() * 0.35), sc);
        dummy.updateMatrix();
        mesh.setMatrixAt(placed, dummy.matrix);
        placed++;
      }

      mesh.count = placed;
      mesh.instanceMatrix.needsUpdate = true;
      this.undergrowthGroup.add(mesh);
    }
  }

  /**
   * 220 lakeshore cattails & alpine reeds ringing Mirrorwater Tarn shallows & the mountain creek banks.
   */
  private buildInstancedCattails(terrain: ITerrainSystem, rng: () => number): void {
    const targetCount = 220;

    // Cattail clump geometry: 4 tall tapering reed blades + 2 brown velvet cattail seed heads
    const positions: number[] = [];
    const normals: number[] = [];
    const colors: number[] = [];
    const sway: number[] = [];
    const indices: number[] = [];

    const addBlade = (
      ox: number,
      oz: number,
      ang: number,
      h: number,
      w: number,
      lean: number,
      colBase: [number, number, number],
      colTip: [number, number, number],
      isSeedHead = false
    ) => {
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const px = -sa;
      const pz = ca;
      const b = positions.length / 3;

      const pts = [
        { x: ox - px * w, y: 0, z: oz - pz * w, sw: 0 },
        { x: ox + px * w, y: 0, z: oz + pz * w, sw: 0 },
        { x: ox + ca * lean * 0.4 - px * w * 0.72, y: h * 0.55, z: oz + sa * lean * 0.4 - pz * w * 0.72, sw: 0.55 },
        { x: ox + ca * lean * 0.4 + px * w * 0.72, y: h * 0.55, z: oz + sa * lean * 0.4 + pz * w * 0.72, sw: 0.55 },
        { x: ox + ca * lean - px * w * (isSeedHead ? 1.65 : 0.25), y: h, z: oz + sa * lean - pz * w * (isSeedHead ? 1.65 : 0.25), sw: 1.0 },
        { x: ox + ca * lean + px * w * (isSeedHead ? 1.65 : 0.25), y: h, z: oz + sa * lean + pz * w * (isSeedHead ? 1.65 : 0.25), sw: 1.0 },
      ];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        positions.push(p.x, p.y, p.z);
        normals.push(-sa * 0.3, 0.92, ca * 0.3);
        const t = p.sw;
        colors.push(
          colBase[0] + (colTip[0] - colBase[0]) * t,
          colBase[1] + (colTip[1] - colBase[1]) * t,
          colBase[2] + (colTip[2] - colBase[2]) * t
        );
        sway.push(p.sw);
      }
      indices.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
      indices.push(b + 2, b + 3, b + 4, b + 3, b + 5, b + 4);
    };

    // 5 green reed blades
    for (let i = 0; i < 5; i++) {
      const ang = (i / 5) * Math.PI * 2;
      addBlade(
        Math.cos(ang) * 0.09,
        Math.sin(ang) * 0.09,
        ang,
        0.95 + (i % 3) * 0.25,
        0.032,
        0.16 + (i % 2) * 0.1,
        [0.24, 0.38, 0.18],
        [0.52, 0.58, 0.28]
      );
    }
    // 2 iconic dark-brown cylindrical cattail heads perched atop stiff stalks
    for (let i = 0; i < 2; i++) {
      const ang = i * 2.4 + 0.5;
      const ox = Math.cos(ang) * 0.07;
      const oz = Math.sin(ang) * 0.07;
      const stalkH = 1.25 + i * 0.16;
      addBlade(ox, oz, ang, stalkH * 0.78, 0.018, 0.05, [0.28, 0.42, 0.2], [0.45, 0.48, 0.24]);
      addBlade(ox + Math.cos(ang) * 0.04, oz + Math.sin(ang) * 0.04, ang + Math.PI * 0.5, stalkH, 0.026, 0.06, [0.34, 0.21, 0.12], [0.42, 0.26, 0.15], true);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setAttribute('aSway', new THREE.Float32BufferAttribute(sway, 1));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.78,
      side: THREE.DoubleSide,
    });
    patchVegetationMaterial(mat, this.uniforms, {
      swayStrength: 0.62,
      waveScale: 0.3,
      translucency: 0.52,
      baseDarken: 0.68,
    });

    const mesh = new THREE.InstancedMesh(geo, mat, targetCount);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.frustumCulled = false;

    const dummy = new THREE.Object3D();
    let placed = 0;
    let attempts = 0;

    // Sample along Mirrorwater Tarn shoreline ellipse & mountain creek corridor
    while (placed < targetCount && attempts < targetCount * 20) {
      attempts++;
      let x: number;
      let z: number;

      if (rng() < 0.78) {
        // Around Mirrorwater Tarn irregular shoreline
        const theta = rng() * Math.PI * 2;
        const radial = 0.88 + rng() * 0.36;
        x = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(theta) * WORLD_CONFIG.LAKE_RADIUS_X * radial;
        z = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(theta) * WORLD_CONFIG.LAKE_RADIUS_Z * radial;
      } else {
        // Along mountain creek from CREEK_START to CREEK_END
        const t = rng();
        const cx = WORLD_CONFIG.CREEK_START.x + (WORLD_CONFIG.CREEK_END.x - WORLD_CONFIG.CREEK_START.x) * t;
        const cz = WORLD_CONFIG.CREEK_START.z + (WORLD_CONFIG.CREEK_END.z - WORLD_CONFIG.CREEK_START.z) * t;
        x = cx + (rng() - 0.5) * 14;
        z = cz + (rng() - 0.5) * 14;
      }

      if (!terrain.isInsideBounds(x, z)) continue;
      const y = terrain.getHeight(x, z);
      const waterDepth = terrain.getWaterDepth(x, z);
      // Cattails grow right in shallow water margins (depth 0.0..0.85m) and wet shoreline mud
      if (waterDepth < -0.05 || waterDepth > 0.92 || y > 2.4 || y < -0.65) continue;

      const sc = 0.72 + rng() * 0.68;
      dummy.position.set(x, Math.max(y, WORLD_CONFIG.LAKE_LEVEL - 0.28), z);
      dummy.rotation.set(0, rng() * Math.PI * 2, 0);
      dummy.scale.set(sc, sc * (0.88 + rng() * 0.32), sc);
      dummy.updateMatrix();
      mesh.setMatrixAt(placed, dummy.matrix);
      placed++;
    }

    mesh.count = placed;
    mesh.instanceMatrix.needsUpdate = true;
    this.undergrowthGroup.add(mesh);
  }

  // ===========================================================================
  // HARVESTABLE 3D RESOURCE NODES (branch, stone, berry_bush, mushroom, herb, driftwood)
  // ===========================================================================

  private populateResources(terrain: ITerrainSystem, rng: () => number): void {
    let idCounter = 1;
    const spawnNode = (kind: ResourceKind, x: number, z: number, amount: number) => {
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
      this.resources.push(node);
      this.createResourceVisual(node, rng, false);
      return true;
    };

    // 1. Guaranteed starter resources right around Spawn Bluff & Trailhead Overlook
    // so the player immediately finds sticks, stones, berries & herbs on their first steps!
    const sx = WORLD_CONFIG.SPAWN_POS.x;
    const sz = WORLD_CONFIG.SPAWN_POS.z;
    const starters: Array<{ kind: ResourceKind; dx: number; dz: number; amt: number }> = [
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

    // 2. Valley-wide wilderness foraging ecology
    const quotas: Array<{
      kind: ResourceKind;
      target: number;
      amount: number;
      prefer: (x: number, z: number) => boolean;
    }> = [
      {
        kind: 'branch',
        target: 34,
        amount: 2,
        prefer: (x, z) => {
          const b = terrain.getBiomeWeights(x, z);
          return (b.forest + b.grass) > 0.55;
        },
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
          // Trace Mirrorwater Tarn shoreline directly
          const theta = rng() * Math.PI * 2;
          const r = 0.94 + rng() * 0.22;
          x = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(theta) * WORLD_CONFIG.LAKE_RADIUS_X * r;
          z = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(theta) * WORLD_CONFIG.LAKE_RADIUS_Z * r;
        } else {
          // Keep majority within reachable playable valley (radius ~95m around center/spawn)
          const inCore = rng() < 0.78;
          const range = inCore ? 95 : 155;
          x = (rng() - 0.5) * 2 * range + 2;
          z = (rng() - 0.5) * 2 * range + 4;
        }

        if (!q.prefer(x, z)) continue;
        if (this.isNearLandmark(x, z, 1.2)) continue;
        // Avoid stacking directly on an existing resource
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

  private createResourceVisual(node: ResourceNode, rng: () => number, isDynamic: boolean): void {
    const g = new THREE.Group();
    const phase = rng() * Math.PI * 2;
    const rotY = rng() * Math.PI * 2;
    g.position.set(node.x, node.y, node.z);
    g.rotation.y = rotY;

    if (node.kind === 'branch') {
      // Fallen crooked forked pine sticks lying naturally on ground
      const mainStick = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.036, 1.05, 6), this.woodMat!);
      mainStick.rotation.z = Math.PI / 2;
      mainStick.position.y = 0.04;
      mainStick.castShadow = true;
      mainStick.receiveShadow = true;

      const fork1 = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 0.48, 5), this.woodMat!);
      fork1.position.set(0.18, 0.06, 0.14);
      fork1.rotation.set(0.2, 0.65, 1.1);
      fork1.castShadow = true;

      const fork2 = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.022, 0.42, 5), this.woodMat!);
      fork2.position.set(-0.22, 0.05, -0.12);
      fork2.rotation.set(-0.15, -0.8, 1.35);
      fork2.castShadow = true;

      // Pale freshly snapped twig tip accent
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.028, 0.14, 5),
        this.bleachedWoodMat!
      );
      tip.rotation.z = -Math.PI / 2;
      tip.position.set(0.56, 0.04, 0);

      g.add(mainStick, fork1, fork2, tip);
    } else if (node.kind === 'stone') {
      // Faceted alpine river/granite stones clustered cleanly
      const rockA = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 1), this.stoneMat!);
      rockA.scale.set(1.25, 0.65, 0.95);
      rockA.position.y = 0.12;
      rockA.rotation.set(0.2, 0.4, -0.1);
      rockA.castShadow = true;
      rockA.receiveShadow = true;

      const rockB = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16, 0), this.mossStoneMat!);
      rockB.scale.set(1.15, 0.72, 0.9);
      rockB.position.set(0.22, 0.08, 0.12);
      rockB.rotation.y = 1.1;
      rockB.castShadow = true;
      rockB.receiveShadow = true;

      const rockC = new THREE.Mesh(new THREE.DodecahedronGeometry(0.11, 0), this.stoneMat!);
      rockC.scale.set(1.1, 0.6, 1.0);
      rockC.position.set(-0.18, 0.06, 0.16);
      rockC.castShadow = true;

      g.add(rockA, rockB, rockC);
    } else if (node.kind === 'berry_bush') {
      // Organic multi-cluster alpine wild berry shrub with visible twig stems, leafy sprigs & glossy crimson berries!
      const leafGeo = new THREE.IcosahedronGeometry(0.16, 1);
      for (let i = 0; i < 16; i++) {
        const ang = i * 2.39996 + rng() * 0.3;
        const rad = 0.08 + (i / 16) * 0.42;
        const ly = 0.2 + Math.sin((1 - i / 16) * Math.PI * 0.7) * 0.34 + (rng() - 0.5) * 0.1;
        const leaf = new THREE.Mesh(leafGeo, this.foliageMat!);
        leaf.scale.set(1.15 + rng() * 0.45, 0.72 + rng() * 0.35, 1.1 + rng() * 0.45);
        leaf.position.set(Math.cos(ang) * rad, ly, Math.sin(ang) * rad);
        leaf.rotation.set(rng() * 0.5, rng() * Math.PI * 2, rng() * 0.5);
        leaf.castShadow = true;
        leaf.receiveShadow = true;
        g.add(leaf);
      }

      // Visible glossy crimson berry clusters distributed around outer bush surface
      const berryGeo = new THREE.SphereGeometry(0.058, 7, 6);
      for (let b = 0; b < 22; b++) {
        const ang = (b / 22) * Math.PI * 2 + rng() * 0.25;
        const rad = 0.24 + rng() * 0.28;
        const by = 0.24 + rng() * 0.34;
        const berry = new THREE.Mesh(berryGeo, this.berryMat!);
        berry.position.set(Math.cos(ang) * rad, by, Math.sin(ang) * rad);
        berry.scale.setScalar(0.85 + rng() * 0.4);
        g.add(berry);
      }
    } else if (node.kind === 'mushroom') {
      // Cluster of 3 sculpted alpine forest bolete mushrooms
      const specs = [
        { x: 0, z: 0, capR: 0.13, h: 0.16, tilt: 0.05 },
        { x: 0.18, z: 0.12, capR: 0.095, h: 0.12, tilt: -0.14 },
        { x: -0.15, z: 0.15, capR: 0.08, h: 0.1, tilt: 0.18 },
      ];
      for (const m of specs) {
        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(m.capR * 0.28, m.capR * 0.38, m.h, 7),
          this.mushroomStemMat!
        );
        stem.position.set(m.x, m.h * 0.5, m.z);
        stem.rotation.z = m.tilt;
        stem.castShadow = true;

        const cap = new THREE.Mesh(
          new THREE.SphereGeometry(m.capR, 9, 6, 0, Math.PI * 2, 0, Math.PI * 0.58),
          this.mushroomCapMat!
        );
        cap.scale.set(1.08, 0.72, 1.08);
        cap.position.set(m.x - Math.sin(m.tilt) * m.h * 0.5, m.h * 0.92, m.z);
        cap.castShadow = true;
        cap.receiveShadow = true;
        g.add(stem, cap);
      }
    } else if (node.kind === 'herb') {
      // Fragrant alpine medicinal herb cluster (silver-sage leaves + delicate pale blossoms)
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        const r = 0.14;
        const h = 0.28 + (i % 3) * 0.09;

        const stem = new THREE.Mesh(
          new THREE.CylinderGeometry(0.01, 0.015, h, 4),
          this.herbLeafMat!
        );
        stem.position.set(Math.cos(ang) * r, h * 0.5, Math.sin(ang) * r);
        stem.rotation.z = Math.cos(ang) * 0.25;
        stem.rotation.x = -Math.sin(ang) * 0.25;

        const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.065, 0.22, 4), this.herbLeafMat!);
        leaf.position.set(Math.cos(ang) * (r + 0.04), h * 0.48, Math.sin(ang) * (r + 0.04));
        leaf.rotation.z = Math.cos(ang) * 0.65;
        leaf.rotation.x = -Math.sin(ang) * 0.65;

        const bloom = new THREE.Mesh(new THREE.DodecahedronGeometry(0.052, 0), this.herbBlossomMat!);
        bloom.position.set(Math.cos(ang) * (r + 0.06), h + 0.01, Math.sin(ang) * (r + 0.06));

        g.add(stem, leaf, bloom);
      }
    } else if (node.kind === 'driftwood') {
      // Weathered bleached driftwood log washed up along Mirrorwater Tarn shoreline
      const log = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.15, 1.55, 8), this.bleachedWoodMat!);
      log.rotation.z = Math.PI / 2;
      log.position.y = 0.13;
      log.castShadow = true;
      log.receiveShadow = true;

      const brokenLimb = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.62, 6), this.bleachedWoodMat!);
      brokenLimb.position.set(0.22, 0.24, 0.12);
      brokenLimb.rotation.set(0.45, 0.2, 0.85);
      brokenLimb.castShadow = true;

      const sideBranch = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.55, 6), this.woodMat!);
      sideBranch.position.set(-0.36, 0.18, -0.14);
      sideBranch.rotation.set(-0.35, -0.4, 1.05);
      sideBranch.castShadow = true;

      g.add(log, brokenLimb, sideBranch);
    }

    const shadowRadius =
      node.kind === 'driftwood' ? 1.5 : node.kind === 'berry_bush' ? 1.25 : node.kind === 'stone' ? 0.85 : 0.95;
    const contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(shadowRadius, shadowRadius),
      new THREE.MeshBasicMaterial({
        map: this.contactShadowTex,
        transparent: true,
        depthWrite: false,
        opacity: 0.56,
      })
    );
    contactShadow.rotation.x = -Math.PI / 2;
    contactShadow.position.set(node.x, node.y + 0.03, node.z);

    this.resourcesGroup.add(g, contactShadow);
    this.resourceVisuals.set(node.id, {
      node,
      group: g,
      contactShadow,
      swayPhase: phase,
      baseRotY: rotY,
      isDynamic,
    });
  }

  public collectResource(id: string): void {
    const node = this.resources.find((r) => r.id === id);
    if (!node || node.collected) return;
    node.collected = true;
    node.respawnTimer = 165;

    const vis = this.resourceVisuals.get(id);
    if (vis) {
      vis.group.visible = false;
      vis.contactShadow.visible = false;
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
    this.resources.push(node);
    this.dynamicResourceIds.push(node.id);
    this.createResourceVisual(node, rng, true);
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
    this.resources.push(node);
    this.dynamicResourceIds.push(node.id);
    this.createResourceVisual(node, rng, true);
  }

  public update(dt: number, elapsed: number, atmo: AtmosphereState): void {
    this.uniforms.uTime.value = elapsed;
    this.uniforms.uWindSpeed.value = atmo.windSpeed;
    this.uniforms.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
    this.uniforms.uSunDir.value
      .set(atmo.sunDirection.x, atmo.sunDirection.y, atmo.sunDirection.z)
      .normalize();
    this.uniforms.uSunColor.value.setRGB(atmo.sunColor[0], atmo.sunColor[1], atmo.sunColor[2]);
    this.uniforms.uSunIntensity.value = atmo.sunIntensity;
    this.uniforms.uWetness.value = atmo.wetness;

    // Update subtle wind sway on berry bushes & alpine herbs, and tick resource respawn timers
    for (const vis of this.resourceVisuals.values()) {
      const node = vis.node;

      if (node.collected) {
        if (!vis.isDynamic && node.respawnTimer > 0) {
          node.respawnTimer -= dt;
          if (node.respawnTimer <= 0) {
            node.respawnTimer = 0;
            node.collected = false;
            vis.group.visible = true;
            vis.contactShadow.visible = true;
          }
        }
        continue;
      }

      if (node.kind === 'berry_bush' || node.kind === 'herb') {
        const sway = Math.sin(elapsed * (1.9 + atmo.windSpeed * 1.6) + vis.swayPhase) * (0.025 + atmo.windSpeed * 0.07);
        vis.group.rotation.z = sway * atmo.windDirX;
        vis.group.rotation.x = sway * atmo.windDirZ;
      }
    }
  }

  public reset(): void {
    // Remove any dynamically spawned branches/stones from felled trees
    for (const dynId of this.dynamicResourceIds) {
      const vis = this.resourceVisuals.get(dynId);
      if (vis) {
        this.disposeResourceVisual(vis);
        this.resourceVisuals.delete(dynId);
      }
    }
    this.dynamicResourceIds = [];

    // Restore original initial harvestable resource nodes
    this.resources = this.initialResourceSnapshots.map((snap) => ({ ...snap }));
    for (const node of this.resources) {
      const vis = this.resourceVisuals.get(node.id);
      if (vis) {
        vis.node = node;
        node.collected = false;
        node.respawnTimer = 0;
        vis.group.visible = true;
        vis.contactShadow.visible = true;
        vis.group.rotation.set(0, vis.baseRotY, 0);
      }
    }
  }

  private disposeResourceVisual(vis: ResourceVisual): void {
    this.resourcesGroup.remove(vis.group, vis.contactShadow);
    vis.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
      }
    });
    vis.contactShadow.geometry.dispose();
    (vis.contactShadow.material as THREE.Material).dispose();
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
  }
}
