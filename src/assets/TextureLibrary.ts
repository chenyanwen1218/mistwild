import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { ASSET_MANIFEST, ModelManifestEntry, PbrMaterialKey } from './manifest';
import {
  createCausticsTexture,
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
  fernAlbedo: THREE.Texture;
  grassAlbedo: THREE.Texture;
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

export class TextureLibrary {
  private disposed = false;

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
    // Stage 1: Synthesize specialized organic detail, foliage, particles & tools
    // ------------------------------------------------------------------------
    report(0.06, '正在合成有机水波、焦散、针叶与工具微表面...');
    await this.yieldFrame();

    const detailNoise = createDetailNoiseTexture(renderer);
    const waterNormal = createWaterNormalTexture(renderer);
    const caustics = createCausticsTexture(renderer);
    const contactShadow = createContactShadowTexture(renderer);

    report(0.16, '正在绘制云杉针叶、林间蕨类与高山草甸纹理...');
    await this.yieldFrame();

    const needleSet = createNeedleFoliageTexture(renderer);
    const fernAlbedo = createFernFoliageTexture(renderer);
    const grassAlbedo = createGrassBladeTexture(renderer);
    const foliage: FoliageAssets = {
      needleAlbedo: needleSet.albedo,
      needleNormal: needleSet.normal,
      needleRoughness: needleSet.roughness,
      fernAlbedo,
      grassAlbedo,
    };

    report(0.25, '正在锻造铁器、燧石、皮革与帆布 PBR 材质...');
    await this.yieldFrame();

    const particles = {
      smoke: createSoftParticleTexture(renderer, 'smoke'),
      spark: createSoftParticleTexture(renderer, 'spark'),
      mist: createSoftParticleTexture(renderer, 'mist'),
      rain: createSoftParticleTexture(renderer, 'rain'),
    };
    const tools = createToolPbrTextures(renderer);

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
    // Stage 4: Load photoscanned CC0 GLTF nature props (offline local files)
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

  private createNeutralWhiteTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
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
   * - Shadows, PBR texture color spaces & anisotropy properly configured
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
      obj.castShadow = true;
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
          mat.aoMap.anisotropy = maxAniso;
          mat.aoMap.needsUpdate = true;
        }

        // Natural matte-outdoor PBR calibration for photoscanned alpine props
        mat.envMapIntensity = 0.85;

        if (hasAlphaCutout || mat.alphaTest > 0 || mat.transparent) {
          mat.alphaTest = 0.42;
          mat.transparent = false;
          mat.depthWrite = true;
          mat.side = THREE.DoubleSide;
          obj.castShadow = true;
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
