import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { ASSET_MANIFEST, ModelManifestEntry, PbrMaterialKey } from './manifest';
import {
  createAlpineFoliageClusterTexture,
  createCausticsTexture,
  createConiferSpeciesSprigTexture,
  createContactShadowTexture,
  createDetailNoiseTexture,
  createFernFoliageTexture,
  createGrassBladeTexture,
  createNeedleFoliageTexture,
  createProceduralPbrSet,
  createSoftParticleTexture,
  createToolPbrTextures,
  createWaterNormalTexture,
  ProceduralSurfaceKind,
} from './proceduralTextures';

export interface PbrTextureSet {
  albedo: THREE.Texture;
  normal: THREE.Texture;
  roughness: THREE.Texture;
  ao: THREE.Texture;
}

export interface FoliageAssets {
  needleAlbedo: THREE.Texture;
  needleNormal: THREE.Texture;
  needleRoughness: THREE.Texture;
  spruceNeedleAlbedo: THREE.Texture;
  spruceNeedleNormal: THREE.Texture;
  spruceNeedleRoughness: THREE.Texture;
  firNeedleAlbedo: THREE.Texture;
  firNeedleNormal: THREE.Texture;
  firNeedleRoughness: THREE.Texture;
  pineNeedleAlbedo: THREE.Texture;
  pineNeedleNormal: THREE.Texture;
  pineNeedleRoughness: THREE.Texture;
  fernAlbedo: THREE.Texture;
  grassAlbedo: THREE.Texture;
  shrubLeafAlbedo: THREE.Texture;
  berryLeafAlbedo: THREE.Texture;
  herbSageAlbedo: THREE.Texture;
  flowerDaisyAlbedo: THREE.Texture;
  flowerLupineAlbedo: THREE.Texture;
  flowerButtercupAlbedo: THREE.Texture;
  grassBladeAlbedo: THREE.Texture;
  meadowTurfAlbedo: THREE.Texture;
  reedBladeAlbedo: THREE.Texture;
}

export interface ToolMaterialAssets {
  iron: PbrTextureSet;
  flint: PbrTextureSet;
  leather: PbrTextureSet;
  cloth: PbrTextureSet;
}

export interface LoadedAssets {
  terrain: {
    forest: PbrTextureSet;
    grass: PbrTextureSet;
    gravel: PbrTextureSet;
    rock: PbrTextureSet;
    snow: PbrTextureSet;
  };
  bark: PbrTextureSet;
  wood: PbrTextureSet;
  detailNoise: THREE.Texture;
  waterNormal: THREE.Texture;
  caustics: THREE.Texture;
  contactShadow: THREE.Texture;
  particles: {
    smoke: THREE.Texture;
    spark: THREE.Texture;
    mist: THREE.Texture;
    rain: THREE.Texture;
  };
  foliage: FoliageAssets;
  tools: ToolMaterialAssets;
  hdri: THREE.DataTexture | null;
  models: Record<string, THREE.Group>;
  usingPhotoscanned: boolean;
}

const ALL_PBR_KEYS: PbrMaterialKey[] = ['forest', 'grass', 'gravel', 'rock', 'snow', 'bark', 'wood'];

/**
 * Ensures a BufferGeometry has a `uv1` vertex attribute required for `aoMap` (channel 1) in Three.js r172+.
 * If `uv1` already exists, returns the geometry unchanged.
 */
export function ensureUv1(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geometry.getAttribute('uv1')) return geometry;
  const uv = geometry.getAttribute('uv');
  if (uv && uv.itemSize === 2) {
    const copy = new Float32Array(uv.count * 2);
    if (uv instanceof THREE.BufferAttribute || uv instanceof THREE.InterleavedBufferAttribute) {
      for (let i = 0; i < uv.count; i++) {
        copy[i * 2] = uv.getX(i);
        copy[i * 2 + 1] = uv.getY(i);
      }
    }
    geometry.setAttribute('uv1', new THREE.BufferAttribute(copy, 2));
  } else {
    const pos = geometry.getAttribute('position');
    const count = pos ? pos.count : 0;
    geometry.setAttribute('uv1', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  return geometry;
}

/**
 * Helper to configure AO map channel consistently for geometries that guarantee `uv1`.
 */
export function cloneAoMapForUv1(aoTex: THREE.Texture | null | undefined): THREE.Texture | null {
  if (!aoTex) return null;
  const cloned = aoTex.clone();
  cloned.channel = 1;
  cloned.needsUpdate = true;
  return cloned;
}

/**
 * Extracts a normalized GLTF model Group into instancing-ready { geometry, material } entries
 * with all nested transforms baked into geometry and `uv1` guaranteed for `aoMap`.
 * Does NOT mutate the source GLTF model.
 */
export function extractInstancedPartsFromGltf(
  model: THREE.Group
): Array<{ geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }> {
  const parts: Array<{ geometry: THREE.BufferGeometry; material: THREE.Material | THREE.Material[] }> = [];
  model.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(model.matrixWorld).invert();

  model.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const relMatrix = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    const geo = obj.geometry.clone();
    geo.applyMatrix4(relMatrix);
    ensureUv1(geo);
    if (!geo.getAttribute('normal')) {
      geo.computeVertexNormals();
    }
    parts.push({ geometry: geo, material: obj.material });
  });

  return parts;
}

/**
 * Merges all sub-meshes of a normalized GLTF Group (e.g. `fern.gltf` with 4 primitives)
 * sharing the same material into a single BufferGeometry (1 Draw Call for InstancedMesh!).
 */
export function mergeGltfModelToSingleGeometry(model: THREE.Group): {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
} | null {
  const parts = extractInstancedPartsFromGltf(model);
  if (parts.length === 0) return null;

  let totalVerts = 0;
  let totalIdx = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position');
    if (!pos) continue;
    totalVerts += pos.count;
    totalIdx += p.geometry.index ? p.geometry.index.count : pos.count;
  }
  if (totalVerts === 0) return null;

  const posArr = new Float32Array(totalVerts * 3);
  const normArr = new Float32Array(totalVerts * 3);
  const uvArr = new Float32Array(totalVerts * 2);
  const uv1Arr = new Float32Array(totalVerts * 2);
  const idxArr = new Uint32Array(totalIdx);

  let vOff = 0;
  let iOff = 0;
  for (const p of parts) {
    const pos = p.geometry.getAttribute('position');
    const norm = p.geometry.getAttribute('normal');
    const uv = p.geometry.getAttribute('uv');
    const uv1 = p.geometry.getAttribute('uv1');
    const count = pos.count;

    for (let i = 0; i < count; i++) {
      posArr[(vOff + i) * 3] = pos.getX(i);
      posArr[(vOff + i) * 3 + 1] = pos.getY(i);
      posArr[(vOff + i) * 3 + 2] = pos.getZ(i);

      if (norm) {
        normArr[(vOff + i) * 3] = norm.getX(i);
        normArr[(vOff + i) * 3 + 1] = norm.getY(i);
        normArr[(vOff + i) * 3 + 2] = norm.getZ(i);
      } else {
        normArr[(vOff + i) * 3 + 1] = 1;
      }

      if (uv) {
        uvArr[(vOff + i) * 2] = uv.getX(i);
        uvArr[(vOff + i) * 2 + 1] = uv.getY(i);
      }
      if (uv1) {
        uv1Arr[(vOff + i) * 2] = uv1.getX(i);
        uv1Arr[(vOff + i) * 2 + 1] = uv1.getY(i);
      } else if (uv) {
        uv1Arr[(vOff + i) * 2] = uv.getX(i);
        uv1Arr[(vOff + i) * 2 + 1] = uv.getY(i);
      }
    }

    if (p.geometry.index) {
      const idx = p.geometry.index;
      for (let k = 0; k < idx.count; k++) {
        idxArr[iOff + k] = idx.getX(k) + vOff;
      }
      iOff += idx.count;
    } else {
      for (let k = 0; k < count; k++) {
        idxArr[iOff + k] = vOff + k;
      }
      iOff += count;
    }

    p.geometry.dispose();
    vOff += count;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
  merged.setAttribute('uv1', new THREE.BufferAttribute(uv1Arr, 2));
  merged.setIndex(new THREE.BufferAttribute(idxArr, 1));
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  const firstMat = Array.isArray(parts[0].material) ? parts[0].material[0] : parts[0].material;
  return { geometry: merged, material: firstMat };
}

export class TextureLibrary {
  private disposed = false;
  private cachedProcedural: {
    detailNoise: THREE.Texture;
    waterNormal: THREE.Texture;
    caustics: THREE.Texture;
    contactShadow: THREE.Texture;
    particles: LoadedAssets['particles'];
    foliage: FoliageAssets;
    tools: ToolMaterialAssets;
  } | null = null;

  async load(
    renderer: THREE.WebGLRenderer,
    onProgress?: (p: number, status: string) => void
  ): Promise<LoadedAssets> {
    const report = (p: number, status: string) => {
      if (onProgress) onProgress(Math.max(0, Math.min(1, p)), status);
    };

    const maxAniso = renderer?.capabilities?.getMaxAnisotropy
      ? Math.min(8, Math.max(1, renderer.capabilities.getMaxAnisotropy()))
      : 4;

    const configureLoadedTexture = (
      tex: THREE.Texture,
      srgb: boolean,
      repeat = true
    ): THREE.Texture => {
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      if (repeat) {
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
      }
      tex.anisotropy = maxAniso;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.needsUpdate = true;
      return tex;
    };

    // ------------------------------------------------------------------------
    // Stage 1: Synthesize specialized organic detail, botanical foliage, particles & tools
    // ------------------------------------------------------------------------
    let detailNoise: THREE.Texture;
    let waterNormal: THREE.Texture;
    let caustics: THREE.Texture;
    let contactShadow: THREE.Texture;
    let foliage: FoliageAssets;
    let particles: LoadedAssets['particles'];
    let tools: ToolMaterialAssets;

    if (this.cachedProcedural) {
      ({ detailNoise, waterNormal, caustics, contactShadow, particles, foliage, tools } = this.cachedProcedural);
    } else {
      report(0.06, '正在合成有机水波、焦散与微表面...');
      await this.yieldFrame();

      detailNoise = createDetailNoiseTexture(renderer);
      waterNormal = createWaterNormalTexture(renderer);
      caustics = createCausticsTexture(renderer);
      contactShadow = createContactShadowTexture(renderer);

      report(0.15, '正在绘制 1024px 高山云杉针叶、灌木、野花与草甸纹理...');
      await this.yieldFrame();

      const spruceNeedle = createNeedleFoliageTexture(renderer);
      const firNeedle = createConiferSpeciesSprigTexture(renderer, 'fir');
      const pineNeedle = createConiferSpeciesSprigTexture(renderer, 'pine');
      const fernAlbedo = createFernFoliageTexture(renderer);
      const grassBladeAlbedo = createGrassBladeTexture(renderer);
      const meadowTurfAlbedo = createAlpineFoliageClusterTexture(renderer, 'meadow_turf');
      const shrubLeafAlbedo = createAlpineFoliageClusterTexture(renderer, 'shrub');
      const berryLeafAlbedo = createAlpineFoliageClusterTexture(renderer, 'berry_leaf');
      const herbSageAlbedo = createAlpineFoliageClusterTexture(renderer, 'herb_sage');
      const flowerDaisyAlbedo = createAlpineFoliageClusterTexture(renderer, 'flower_daisy');
      const flowerLupineAlbedo = createAlpineFoliageClusterTexture(renderer, 'flower_lupine');
      const flowerButtercupAlbedo = createAlpineFoliageClusterTexture(renderer, 'flower_buttercup');
      const reedBladeAlbedo = createAlpineFoliageClusterTexture(renderer, 'reed_blade');

      foliage = {
        needleAlbedo: spruceNeedle.albedo,
        needleNormal: spruceNeedle.normal,
        needleRoughness: spruceNeedle.roughness,
        spruceNeedleAlbedo: spruceNeedle.albedo,
        spruceNeedleNormal: spruceNeedle.normal,
        spruceNeedleRoughness: spruceNeedle.roughness,
        firNeedleAlbedo: firNeedle.albedo,
        firNeedleNormal: firNeedle.normal,
        firNeedleRoughness: firNeedle.roughness,
        pineNeedleAlbedo: pineNeedle.albedo,
        pineNeedleNormal: pineNeedle.normal,
        pineNeedleRoughness: pineNeedle.roughness,
        fernAlbedo,
        grassAlbedo: grassBladeAlbedo,
        shrubLeafAlbedo,
        berryLeafAlbedo,
        herbSageAlbedo,
        flowerDaisyAlbedo,
        flowerLupineAlbedo,
        flowerButtercupAlbedo,
        grassBladeAlbedo,
        meadowTurfAlbedo,
        reedBladeAlbedo,
      };

      report(0.25, '正在锻造铁器、燧石、皮革与帆布 PBR 材质...');
      await this.yieldFrame();

      particles = {
        smoke: createSoftParticleTexture(renderer, 'smoke'),
        spark: createSoftParticleTexture(renderer, 'spark'),
        mist: createSoftParticleTexture(renderer, 'mist'),
        rain: createSoftParticleTexture(renderer, 'rain'),
      };
      tools = createToolPbrTextures(renderer);
      this.cachedProcedural = {
        detailNoise,
        waterNormal,
        caustics,
        contactShadow,
        particles,
        foliage,
        tools,
      };
    }

    // ------------------------------------------------------------------------
    // Stage 2: Load 7 genuine CC0 Poly Haven 1K PBR texture sets (with fallback)
    // ------------------------------------------------------------------------
    report(0.32, '正在加载 1K 实拍 PBR 地貌、松皮与原木材质...');
    await this.yieldFrame();

    const texLoader = new THREE.TextureLoader();
    const loadedPbr = {} as Record<PbrMaterialKey, PbrTextureSet>;
    let photoscannedCount = 0;
    let completedSets = 0;

    const loadOnePbrSet = async (key: PbrMaterialKey): Promise<void> => {
      const entry = ASSET_MANIFEST.textures[key];
      const fallbackKind: ProceduralSurfaceKind = key;
      try {
        if (!entry) throw new Error(`Missing manifest entry for ${key}`);

        const loadMap = (url: string, srgb: boolean): Promise<THREE.Texture> =>
          new Promise((resolve, reject) => {
            texLoader.load(
              url,
              (tex) => resolve(configureLoadedTexture(tex, srgb, true)),
              undefined,
              (err) => reject(err)
            );
          });

        const [albedo, normal, roughness, ao] = await Promise.all([
          loadMap(entry.albedo, true),
          loadMap(entry.normal, false),
          loadMap(entry.roughness, false),
          loadMap(entry.ao, false).catch(() => this.createNeutralWhiteTexture(renderer)),
        ]);

        loadedPbr[key] = { albedo, normal, roughness, ao };
        photoscannedCount++;
      } catch {
        // Seamless procedural PBR fallback so the world never breaks offline
        loadedPbr[key] = createProceduralPbrSet(fallbackKind, renderer);
      } finally {
        completedSets++;
        report(
          0.32 + (completedSets / ALL_PBR_KEYS.length) * 0.3,
          `正在校准 PBR 材质 (${completedSets}/${ALL_PBR_KEYS.length})：${entry?.label ?? key}`
        );
      }
    };

    await Promise.all(ALL_PBR_KEYS.map((k) => loadOnePbrSet(k)));

    // ------------------------------------------------------------------------
    // Stage 3: Load crisp Alpine 1K HDRI environment map
    // ------------------------------------------------------------------------
    report(0.66, '正在载入阿尔卑斯高山天空 HDRI 环境光...');
    await this.yieldFrame();

    let hdri: THREE.DataTexture | null = null;
    try {
      if (ASSET_MANIFEST.hdri?.url) {
        const rgbeLoader = new RGBELoader();
        const loadedHdr = await rgbeLoader.loadAsync(ASSET_MANIFEST.hdri.url);
        loadedHdr.mapping = THREE.EquirectangularReflectionMapping;
        loadedHdr.colorSpace = THREE.LinearSRGBColorSpace;
        loadedHdr.minFilter = THREE.LinearFilter;
        loadedHdr.magFilter = THREE.LinearFilter;
        loadedHdr.generateMipmaps = false;
        loadedHdr.needsUpdate = true;
        hdri = loadedHdr;
      }
    } catch {
      hdri = null;
    }

    // ------------------------------------------------------------------------
    // Stage 4: Load decimated photoscanned CC0 GLTF nature props (offline local files)
    // ------------------------------------------------------------------------
    report(0.76, '正在载入实扫苔岩、老树桩、倒木、林蕨与营火石圈...');
    await this.yieldFrame();

    const gltfLoader = new GLTFLoader();
    const models: Record<string, THREE.Group> = {};
    const modelEntries = Object.values(ASSET_MANIFEST.models);
    let completedModels = 0;

    await Promise.all(
      modelEntries.map(async (entry: ModelManifestEntry) => {
        try {
          const gltf = await gltfLoader.loadAsync(entry.url);
          const normalized = this.normalizeGltfModel(
            gltf.scene,
            renderer,
            entry.id,
            entry.suggestedMeters,
            Boolean(entry.hasAlphaCutout),
            maxAniso
          );
          models[entry.id] = normalized;
        } catch {
          // Non-fatal: procedural prop geometry in LandmarkProps/VegetationSystem handles missing optional props cleanly
        } finally {
          completedModels++;
          report(
            0.76 + (completedModels / Math.max(1, modelEntries.length)) * 0.22,
            `正在布置实扫荒野道具 (${completedModels}/${modelEntries.length})：${entry.label}`
          );
        }
      })
    );

    const usingPhotoscanned = photoscannedCount >= 5;
    report(
      1.0,
      usingPhotoscanned
        ? '雾岭荒野 PBR 实扫资产与大气环境已就绪'
        : '雾岭荒野高精度程序化 PBR 资产已就绪'
    );

    return {
      terrain: {
        forest: loadedPbr.forest,
        grass: loadedPbr.grass,
        gravel: loadedPbr.gravel,
        rock: loadedPbr.rock,
        snow: loadedPbr.snow,
      },
      bark: loadedPbr.bark,
      wood: loadedPbr.wood,
      detailNoise,
      waterNormal,
      caustics,
      contactShadow,
      particles,
      foliage,
      tools,
      hdri,
      models,
      usingPhotoscanned,
    };
  }

  private createNeutralWhiteTexture(_renderer: THREE.WebGLRenderer): THREE.Texture {
    const data = new Uint8Array([255, 255, 255, 255]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Normalizes loaded photoscanned GLTF props so that:
   * - Grounded flush on y = 0
   * - Horizontally centered on (x = 0, z = 0)
   * - Proportionally scaled to natural alpine world meters (stored in userData.dimensions)
   * - Shadows, PBR texture color spaces, `uv1` for `aoMap`, & anisotropy properly configured
   */
  private normalizeGltfModel(
    rawScene: THREE.Group,
    _renderer: THREE.WebGLRenderer,
    key: string,
    suggestedMeters: number,
    hasAlphaCutout: boolean,
    maxAniso: number
  ): THREE.Group {
    rawScene.updateMatrixWorld(true);

    rawScene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      ensureUv1(obj.geometry);
      obj.castShadow = !hasAlphaCutout && key !== 'fern';
      obj.receiveShadow = true;

      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const mat of mats) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;

        if (mat.map) {
          mat.map.colorSpace = THREE.SRGBColorSpace;
          mat.map.anisotropy = maxAniso;
          mat.map.needsUpdate = true;
        }
        if (mat.normalMap) {
          mat.normalMap.colorSpace = THREE.NoColorSpace;
          mat.normalMap.anisotropy = maxAniso;
          mat.normalMap.needsUpdate = true;
        }
        if (mat.roughnessMap) {
          mat.roughnessMap.colorSpace = THREE.NoColorSpace;
          mat.roughnessMap.anisotropy = maxAniso;
          mat.roughnessMap.needsUpdate = true;
        }
        if (mat.metalnessMap) {
          mat.metalnessMap.colorSpace = THREE.NoColorSpace;
          mat.metalnessMap.anisotropy = maxAniso;
          mat.metalnessMap.needsUpdate = true;
        }
        if (mat.aoMap) {
          mat.aoMap.colorSpace = THREE.NoColorSpace;
          mat.aoMap.channel = 1;
          mat.aoMap.anisotropy = maxAniso;
          mat.aoMap.needsUpdate = true;
        }

        // Natural matte-outdoor PBR calibration for photoscanned alpine props
        mat.envMapIntensity = 0.82;
        mat.metalness = 0.0;
        mat.emissive = new THREE.Color(0x000000);
        mat.emissiveIntensity = 0.0;

        if (hasAlphaCutout || mat.alphaTest > 0 || mat.transparent) {
          mat.alphaTest = 0.42;
          mat.alphaToCoverage = true;
          mat.transparent = false;
          mat.depthWrite = true;
          mat.side = THREE.DoubleSide;
          mat.roughness = 0.90;
          mat.envMapIntensity = 0.24;
          obj.castShadow = false;
        }
        mat.needsUpdate = true;
      }
    });

    // Measure native world-space bounding box (Poly Haven GLTFs vary wildly in mm/cm/m units)
    const nativeBox = new THREE.Box3().setFromObject(rawScene);
    const nativeSize = new THREE.Vector3();
    nativeBox.getSize(nativeSize);

    const maxHoriz = Math.max(nativeSize.x, nativeSize.z);
    const maxAny = Math.max(nativeSize.x, nativeSize.y, nativeSize.z);
    const refDim = maxHoriz > 1e-5 ? maxHoriz : maxAny;
    const targetWidth = suggestedMeters > 0 ? suggestedMeters : 1.0;
    const uniformScale = refDim > 1e-6 && Number.isFinite(refDim) ? targetWidth / refDim : 1.0;

    const wrapper = new THREE.Group();
    wrapper.name = `asset_model_${key}`;
    rawScene.scale.multiplyScalar(uniformScale);
    wrapper.add(rawScene);
    wrapper.updateMatrixWorld(true);

    // Re-measure after scaling and align bottom flush to y = 0 and center X/Z to 0
    const scaledBox = new THREE.Box3().setFromObject(wrapper);
    const scaledSize = new THREE.Vector3();
    const scaledCenter = new THREE.Vector3();
    scaledBox.getSize(scaledSize);
    scaledBox.getCenter(scaledCenter);

    if (Number.isFinite(scaledCenter.x) && Number.isFinite(scaledBox.min.y) && Number.isFinite(scaledCenter.z)) {
      rawScene.position.x -= scaledCenter.x;
      rawScene.position.y -= scaledBox.min.y;
      rawScene.position.z -= scaledCenter.z;
    }
    wrapper.updateMatrixWorld(true);

    const finalBox = new THREE.Box3().setFromObject(wrapper);
    const finalSize = new THREE.Vector3();
    finalBox.getSize(finalSize);

    wrapper.userData = {
      modelKey: key,
      grounded: true,
      dimensions: {
        x: Number(finalSize.x.toFixed(3)),
        y: Number(finalSize.y.toFixed(3)),
        z: Number(finalSize.z.toFixed(3)),
      },
      height: Number(finalSize.y.toFixed(3)),
      radius: Number((Math.max(finalSize.x, finalSize.z) * 0.5).toFixed(3)),
    };

    return wrapper;
  }

  private yieldFrame(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
}
