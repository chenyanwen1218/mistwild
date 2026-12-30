import * as THREE from 'three';
import type { LoadedAssets } from '../assets/TextureLibrary';

export interface TerrainShaderUniforms {
  uGrassAlbedo: { value: THREE.Texture };
  uForestAlbedo: { value: THREE.Texture };
  uGravelAlbedo: { value: THREE.Texture };
  uRockAlbedo: { value: THREE.Texture };
  uSnowAlbedo: { value: THREE.Texture };
  uRockNormal: { value: THREE.Texture };
  uGrassNormal: { value: THREE.Texture };
  uSnowNormal: { value: THREE.Texture };
  uTerrainAoRough: { value: THREE.Texture };
  uDetailNoise: { value: THREE.Texture };
  uWetness: { value: number };
  uRainIntensity: { value: number };
  uAmbientTempC: { value: number };
  uSnowWeather: { value: number };
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uSunFogColor: { value: THREE.Color };
  uAerialColor: { value: THREE.Color };
  uSkyHorizonColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uValleyMistDensity: { value: number };
  uLakeLevel: { value: number };
  uUnderwater: { value: number };
  uLakeColor: { value: THREE.Color };
  uIsNight: { value: number };
  uNightFactor: { value: number };
  uSunIntensity: { value: number };
  uAlpenglowFactor: { value: number };
  uDistantMode: { value: number };
}

export interface HeightFogSharedUniforms {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uSunFogColor: { value: THREE.Color };
  uAerialColor: { value: THREE.Color };
  uSkyHorizonColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uValleyMistDensity: { value: number };
  uLakeLevel: { value: number };
  uUnderwater: { value: number };
  uLakeColor: { value: THREE.Color };
  uIsNight: { value: number };
  uNightFactor: { value: number };
  uSunIntensity: { value: number };
  uAlpenglowFactor: { value: number };
}

export function createSharedHeightFogUniforms(lakeLevel = 0): HeightFogSharedUniforms {
  return {
    uSunDir: { value: new THREE.Vector3(0.88, 0.36, -0.22).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.92, 0.76) },
    uFogColor: { value: new THREE.Color(0.38, 0.56, 0.76) },
    uSunFogColor: { value: new THREE.Color(0.96, 0.88, 0.74) },
    uAerialColor: { value: new THREE.Color(0.32, 0.50, 0.74) },
    uSkyHorizonColor: { value: new THREE.Color(0.54, 0.74, 0.92) },
    uFogDensity: { value: 0.0024 },
    uValleyMistDensity: { value: 0.0038 },
    uLakeLevel: { value: lakeLevel },
    uUnderwater: { value: 0 },
    uLakeColor: { value: new THREE.Color(0.032, 0.18, 0.22) },
    uIsNight: { value: 0 },
    uNightFactor: { value: 0 },
    uSunIntensity: { value: 2.6 },
    uAlpenglowFactor: { value: 0 },
  };
}

function createFallbackTexture(r: number, g: number, b: number, a: number, isSRGB: boolean): THREE.DataTexture {
  const data = new Uint8Array([r, g, b, a]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function samplePixelsRGBA(tex: THREE.Texture | null | undefined, size: number): Uint8ClampedArray | null {
  const img = tex?.image as { width?: number; height?: number } | undefined;
  if (!img || !img.width || !img.height) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img as CanvasImageSource, 0, 0, size, size);
    return ctx.getImageData(0, 0, size, size).data;
  } catch {
    return null;
  }
}

/**
 * Bakes a fast, 100% tileable 256x256 RGBA Detail Noise & Pre-Baked Micro-Slope DataTexture
 * directly from `assets.detailNoise` using true seamless wrapped multi-octave 2D lattice noise
 * (ZERO crossing sine grids -> ZERO plaid/checkerboard artifacts on grass or shallow lakebeds!):
 * - R: smooth multi-octave tileable FBM (macro/meso variation, anti-tiling, Sastrugi)
 * - G: crisp high-frequency mineral/dirt/wind-scour grain
 * - B: pre-baked X-derivative of micro-surface height (replaces microTerrainBump dFdx!)
 * - A: pre-baked Z-derivative of micro-surface height (replaces microTerrainBump dFdy!)
 */
function createPackedDetailNoiseTexture(detailNoise: THREE.Texture | null | undefined): THREE.DataTexture {
  const size = 256;
  const mask = size - 1;
  const data = new Uint8Array(size * size * 4);
  const dSrc = samplePixelsRGBA(detailNoise, size);

  // Seamless wrapped periodic 2D value noise (100% organic, ZERO grid/plaid sine interference!)
  const hashCell = (ix: number, iy: number, period: number, seed: number): number => {
    const wx = ((ix % period) + period) % period;
    const wy = ((iy % period) + period) % period;
    let h = Math.imul(wx, 374761393) + Math.imul(wy, 668265263) + Math.imul(seed, 1442695041);
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const periodicValNoise = (u: number, v: number, period: number, seed: number): number => {
    const fx = u * period;
    const fy = v * period;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = fx - ix;
    const ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = hashCell(ix, iy, period, seed);
    const b = hashCell(ix + 1, iy, period, seed);
    const c = hashCell(ix, iy + 1, period, seed);
    const d = hashCell(ix + 1, iy + 1, period, seed);
    return (a + (b - a) * sx) + ((c + (d - c) * sx) - (a + (b - a) * sx)) * sy;
  };

  const fbmArr = new Float32Array(size * size);
  const grainArr = new Float32Array(size * size);
  const heightArr = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const p4 = idx * 4;

      const srcFine = dSrc ? dSrc[p4] / 255 : 0.5;
      const srcMacro = dSrc ? dSrc[p4 + 1] / 255 : 0.5;
      const srcCell = dSrc ? dSrc[p4 + 2] / 255 : 0.5;

      // Seamless periodic 4-octave organic FBM blended with scanned detailNoise
      const n1 = periodicValNoise(u, v, 4, 101);
      const n2 = periodicValNoise(u, v, 8, 211);
      const n3 = periodicValNoise(u, v, 16, 307);
      const n4 = periodicValNoise(u, v, 32, 419);
      const organicFbm = n1 * 0.46 + n2 * 0.28 + n3 * 0.17 + n4 * 0.09;
      const macroFbm = Math.max(0, Math.min(1, organicFbm * 0.74 + srcMacro * 0.26));

      // Fine organic grain & speckle (zero directional plaid!)
      const g1 = periodicValNoise(u, v, 16, 521);
      const g2 = periodicValNoise(u, v, 32, 631);
      const g3 = periodicValNoise(u, v, 64, 743);
      const fineGrain = Math.max(0, Math.min(1, (g1 * 0.45 + g2 * 0.35 + g3 * 0.20) * 0.68 + srcFine * 0.32));

      // Organic isotropic micro-relief height for pre-baked surface slope
      const mh =
        periodicValNoise(u, v, 16, 853) * 0.45 +
        periodicValNoise(u, v, 32, 967) * 0.35 +
        periodicValNoise(u, v, 64, 1087) * 0.20 +
        (srcFine - 0.5) * 0.14;

      fbmArr[idx] = macroFbm;
      grainArr[idx] = fineGrain;
      heightArr[idx] = mh;
    }
  }

  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask;
    const yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask;
      const xp = (x + 1) & mask;
      const idx = y * size + x;
      const p4 = idx * 4;

      const dhdx = heightArr[y * size + xp] - heightArr[y * size + xm];
      const dhdy = heightArr[yp * size + x] - heightArr[ym * size + x];

      const slopeX = Math.max(0, Math.min(1, 0.5 + dhdx * 1.25));
      const slopeY = Math.max(0, Math.min(1, 0.5 + dhdy * 1.25));

      data[p4] = Math.round(fbmArr[idx] * 255);
      data[p4 + 1] = Math.round(grainArr[idx] * 255);
      data[p4 + 2] = Math.round(slopeX * 255);
      data[p4 + 3] = Math.round(slopeY * 255);
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Packs real scanned AO & roughness textures across terrain biomes into a single RGBA map:
 * R = rock AO, G = gravel AO, B = forest AO, A = snow roughness/AO.
 */
function createPackedTerrainAoRoughTexture(assets: LoadedAssets): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const t = assets?.terrain;

  const rockAo = samplePixelsRGBA(t?.rock?.ao, size) ?? samplePixelsRGBA(t?.rock?.roughness, size);
  const gravelAo = samplePixelsRGBA(t?.gravel?.ao, size) ?? samplePixelsRGBA(t?.gravel?.roughness, size);
  const forestAo = samplePixelsRGBA(t?.forest?.ao, size) ?? samplePixelsRGBA(t?.forest?.roughness, size);
  const snowRough = samplePixelsRGBA(t?.snow?.roughness, size) ?? samplePixelsRGBA(t?.snow?.ao, size);

  for (let i = 0; i < size * size; i++) {
    const p = i * 4;
    data[p] = rockAo ? rockAo[p] : 215;
    data[p + 1] = gravelAo ? gravelAo[p] : 210;
    data[p + 2] = forestAo ? forestAo[p] : 195;
    data[p + 3] = snowRough ? snowRough[p] : 165;
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

const FALLBACK_ALBEDO = createFallbackTexture(128, 134, 118, 255, true);
const FALLBACK_NORMAL = createFallbackTexture(128, 128, 255, 255, false);

export interface CreatedTerrainMaterial {
  material: THREE.MeshStandardMaterial;
  uniforms: TerrainShaderUniforms;
}

export interface TerrainMaterialOptions {
  isDistant?: boolean;
  lakeLevel?: number;
  sharedFog?: HeightFogSharedUniforms;
}

/**
 * Optimized AAA PBR terrain material extending THREE.MeshStandardMaterial via onBeforeCompile
 * (strictly 10 custom fragment samplers so it compiles cleanly on ALL WebGL2 GPUs):
 * - Replaces ~45 procedural FBM/noise ALU calls with 2-3 taps of baked `uDetailNoise` (R=FBM, G=grain, BA=slope)!
 * - Lean 2-tap albedo/normal sampling gated by active biome weights (~10-14 taps max instead of 26+!)
 * - Summer rain frost suppression below y < 14m when ambientTempC > 3.5°C (NEVER frosts shoreline or valley in rain!)
 * - Clean natural lakebed depth absorption (ZERO yellow caustic rings in `03_lake_shore.jpg`!)
 * - Unified Rayleigh cold-blue aerial perspective by day and deep midnight indigo at night via sharedFog uniforms.
 */
export function createTerrainMaterial(
  assets: LoadedAssets,
  options: TerrainMaterialOptions = {}
): CreatedTerrainMaterial {
  const isDistant = options.isDistant ?? false;
  const lakeLevel = options.lakeLevel ?? 0;
  const fog = options.sharedFog ?? createSharedHeightFogUniforms(lakeLevel);
  const t = assets?.terrain;

  // CRITICAL BUG FIX: NEVER mutate shared assets.terrain.rock.ao.channel!
  // Clone the texture cleanly before binding channel = 1 for terrain uv1 AO!
  let rockAoTex: THREE.Texture | null = null;
  if (t?.rock?.ao) {
    rockAoTex = t.rock.ao.clone();
    rockAoTex.channel = 1;
    rockAoTex.needsUpdate = true;
  }

  const uniforms: TerrainShaderUniforms = {
    uGrassAlbedo: { value: t?.grass?.albedo ?? FALLBACK_ALBEDO },
    uForestAlbedo: { value: t?.forest?.albedo ?? FALLBACK_ALBEDO },
    uGravelAlbedo: { value: t?.gravel?.albedo ?? FALLBACK_ALBEDO },
    uRockAlbedo: { value: t?.rock?.albedo ?? FALLBACK_ALBEDO },
    uSnowAlbedo: { value: t?.snow?.albedo ?? FALLBACK_ALBEDO },
    uRockNormal: { value: t?.rock?.normal ?? FALLBACK_NORMAL },
    uGrassNormal: { value: t?.grass?.normal ?? FALLBACK_NORMAL },
    uSnowNormal: { value: t?.snow?.normal ?? FALLBACK_NORMAL },
    uTerrainAoRough: { value: createPackedTerrainAoRoughTexture(assets) },
    uDetailNoise: { value: createPackedDetailNoiseTexture(assets?.detailNoise) },
    uWetness: { value: 0.0 },
    uRainIntensity: { value: 0.0 },
    uAmbientTempC: { value: 14.0 },
    uSnowWeather: { value: 0.0 },
    uTime: { value: 0.0 },
    uSunDir: fog.uSunDir,
    uSunColor: fog.uSunColor,
    uFogColor: fog.uFogColor,
    uSunFogColor: fog.uSunFogColor,
    uAerialColor: fog.uAerialColor,
    uSkyHorizonColor: fog.uSkyHorizonColor,
    uFogDensity: fog.uFogDensity,
    uValleyMistDensity: fog.uValleyMistDensity,
    uLakeLevel: fog.uLakeLevel,
    uUnderwater: fog.uUnderwater,
    uLakeColor: fog.uLakeColor,
    uIsNight: fog.uIsNight,
    uNightFactor: fog.uNightFactor,
    uSunIntensity: fog.uSunIntensity,
    uAlpenglowFactor: fog.uAlpenglowFactor,
    uDistantMode: { value: isDistant ? 1.0 : 0.0 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.02,
    vertexColors: false,
    fog: true,
    aoMap: rockAoTex,
    aoMapIntensity: 1.0,
    envMapIntensity: isDistant ? 0.42 : 0.62,
  });

  material.customProgramCacheKey = () => `mistwild-terrain-shader-v7-${isDistant ? 'dist' : 'main'}`;

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = /* glsl */ `
      attribute vec4 aBiomeWeights;
      attribute vec4 aTerrainMeta;

      varying vec3 vTerrainWorldPos;
      varying vec3 vTerrainWorldNormal;
      varying vec4 vBiomeWeights;
      varying vec4 vTerrainMeta;

      ${shader.vertexShader}
    `.replace(
      '#include <begin_vertex>',
      /* glsl */ `
      #include <begin_vertex>
      vec4 terrainWP = modelMatrix * vec4(transformed, 1.0);
      vTerrainWorldPos = terrainWP.xyz;
      vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
      vBiomeWeights = aBiomeWeights;
      vTerrainMeta = aTerrainMeta;
      `
    );

    shader.fragmentShader = /* glsl */ `
      uniform sampler2D uGrassAlbedo;
      uniform sampler2D uForestAlbedo;
      uniform sampler2D uGravelAlbedo;
      uniform sampler2D uRockAlbedo;
      uniform sampler2D uSnowAlbedo;
      uniform sampler2D uRockNormal;
      uniform sampler2D uGrassNormal;
      uniform sampler2D uSnowNormal;
      uniform sampler2D uTerrainAoRough;
      uniform sampler2D uDetailNoise;

      uniform float uWetness;
      uniform float uRainIntensity;
      uniform float uAmbientTempC;
      uniform float uSnowWeather;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform vec3 uSunFogColor;
      uniform vec3 uAerialColor;
      uniform vec3 uSkyHorizonColor;
      uniform float uFogDensity;
      uniform float uValleyMistDensity;
      uniform float uLakeLevel;
      uniform float uUnderwater;
      uniform vec3 uLakeColor;
      uniform float uIsNight;
      uniform float uNightFactor;
      uniform float uSunIntensity;
      uniform float uAlpenglowFactor;
      uniform float uDistantMode;

      varying vec3 vTerrainWorldPos;
      varying vec3 vTerrainWorldNormal;
      varying vec4 vBiomeWeights;
      varying vec4 vTerrainMeta;

      float tHash(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Procedural expanding concentric raindrop ripple normal offset (ONLY called during active rain puddles!)
      vec2 raindropRippleNormal(vec2 wp, float time) {
        vec2 accum = vec2(0.0);
        for (int layer = 0; layer < 2; layer++) {
          float scale = layer == 0 ? 2.2 : 3.7;
          vec2 p = wp * scale + float(layer) * vec2(17.3, 9.1);
          vec2 cell = floor(p);
          vec2 f = fract(p) - 0.5;
          float h = tHash(cell + float(layer) * 31.7);
          float t = fract(time * (1.25 + 0.4 * h) + h * 6.2831);
          vec2 center = (vec2(tHash(cell + 4.1), tHash(cell + 9.7)) - 0.5) * 0.45;
          vec2 d = f - center;
          float r = length(d);
          float ringRadius = t * 0.48;
          float dist = r - ringRadius;
          float envelope = exp(-dist * dist * 140.0) * (1.0 - t) * (1.0 - smoothstep(0.15, 0.5, r));
          float wave = sin(dist * 45.0) * envelope;
          accum += (d / max(r, 0.001)) * wave * 0.55;
        }
        return accum;
      }

      ${shader.fragmentShader}
    `
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
      #include <map_fragment>

      vec3 wp = vTerrainWorldPos;
      vec3 wn = normalize(vTerrainWorldNormal);
      float nightAmt = clamp(max(uIsNight, uNightFactor), 0.0, 1.0);
      float isDistant = step(0.5, uDistantMode);
      float nearMode = 1.0 - isDistant;

      // Unpack baked biome weights and terrain metadata
      float wForest = vBiomeWeights.x;
      float wGrass  = vBiomeWeights.y;
      float wRock   = vBiomeWeights.z;
      float wGravel = vBiomeWeights.w;
      float wSnow   = vTerrainMeta.x;
      float bakedAO = vTerrainMeta.y;
      float moisture = vTerrainMeta.z;
      float shoreDist = vTerrainMeta.w;

      // FAST BAKED DETAIL NOISE LOOKUP (replaces ALL 6 multi-octave tFbm calls!)
      vec4 dnMacro = texture2D(uDetailNoise, wp.xz * mix(0.036, 0.018, isDistant));
      vec4 dnFine  = texture2D(uDetailNoise, wp.xz * 0.165 + vec2(0.31, 0.67));
      float macroNoise = dnMacro.r;
      float mesoNoise  = dnFine.r;
      float fineNoise  = dnFine.g;
      float edgeNoise  = (mesoNoise - 0.5) * 0.36 + (fineNoise - 0.5) * 0.16;

      // Slightly shift weights along biome borders for organic feathered boundaries
      vec4 bw = vBiomeWeights;
      bw.x = max(0.0, bw.x + edgeNoise * 0.55);
      bw.y = max(0.0, bw.y - edgeNoise * 0.45 + (macroNoise - 0.5) * 0.18);
      bw.z = max(0.0, bw.z + (fineNoise - 0.5) * 0.22);
      bw.w = max(0.0, bw.w + (mesoNoise - 0.5) * 0.28);

      // Summer rain frost suppression: low-elevation summer rain (y < 14m, temp > 3.5C) NEVER paints frost/snow!
      float localTempC = uAmbientTempC - max(0.0, wp.y - 4.0) * 0.32;
      float suppressSummerFrost = (1.0 - uSnowWeather) * (1.0 - step(14.0, wp.y)) * step(3.5, localTempC);

      // Slope-controlled crisp alpine snow accumulation (steep granite cliffs shed snow, ledges & cornices hold it!)
      float snowEdge = wSnow + (macroNoise - 0.5) * 0.32 + (mesoNoise - 0.5) * 0.16;
      float snowSlopeHold = smoothstep(0.28, 0.72, wn.y + smoothstep(0.45, 0.9, wSnow) * 0.24);
      float snowMask = smoothstep(0.10, 0.68, snowEdge) * snowSlopeHold * (1.0 - suppressSummerFrost);

      // Steep cliffs & wind-scoured alpine crags expose fractured granite rock faces!
      float cliffBoost = (1.0 - smoothstep(0.54, 0.80, wn.y)) * (1.0 - snowMask * smoothstep(0.70, 0.90, wn.y));
      // Wind-scoured alpine crags strictly above the lush mid-slope (y > 23.8m -> kills bald tan hill in 02/09!)
      float summitCragNoise = dnFine.g * 0.55 + (1.0 - wn.y) * 0.95 + (1.0 - mesoNoise) * 0.32;
      float summitWindScour = nearMode * smoothstep(23.8, 29.0, wp.y)
                            * smoothstep(0.48, 0.80, summitCragNoise)
                            * (1.0 - smoothstep(32.8, 34.4, wp.y) * (1.0 - smoothstep(0.56, 0.80, summitCragNoise))) * 0.80;
      bw.z = clamp(bw.z + cliffBoost * 0.94 + summitWindScour, 0.0, 1.0);
      float flatSum = max(bw.x + bw.y + bw.w, 0.0001);
      float nonRock = clamp(1.0 - bw.z, 0.0, 1.0);
      bw.x = (bw.x / flatSum) * nonRock;
      bw.y = (bw.y / flatSum) * nonRock;
      bw.w = (bw.w / flatSum) * nonRock;
      float rockWeight = bw.z;
      float totalW = max(bw.x + bw.y + rockWeight + bw.w + snowMask, 0.0001);
      wForest = bw.x / totalW;
      wGrass  = bw.y / totalW;
      wRock   = rockWeight / totalW;
      wGravel = bw.w / totalW;
      wSnow   = snowMask / totalW;

      // Anti-tiling warped world UVs at lean dual scales
      vec2 uvWarp  = (vec2(mesoNoise, fineNoise) - 0.5) * 0.30;
      vec2 uvMacro = wp.xz * 0.092 + uvWarp * 0.35;
      vec2 uvMid   = wp.xz * 0.28 + uvWarp * 0.55;
      vec2 uvFine  = wp.xz * 0.62 - uvWarp * 0.40;

      // Single packed per-biome AO/Roughness lookup
      vec4 aoRough = texture2D(uTerrainAoRough, mix(uvMid, uvFine, 0.42));

      // Shared locals always in scope for downstream chunks
      vec3 grassAlbedo  = vec3(0.0);
      vec3 forestAlbedo = vec3(0.0);
      vec3 gravelAlbedo = vec3(0.0);
      vec3 rockAlbedo   = vec3(0.0);
      vec3 snowAlbedo   = vec3(0.0);
      float sLuma       = 0.65;
      float rockScale   = mix(0.21, 0.072, isDistant);
      vec3 triWeights   = vec3(0.0, 1.0, 0.0);
      vec4 sastrugiTex  = dnFine;

      // -----------------------------------------------------------------------
      // 1. RICH EARTHY ALPINE MEADOW GRASS (lean 2-tap sampling, lush olive-emerald!)
      // -----------------------------------------------------------------------
      if (wGrass > 0.008) {
        vec3 grassA1 = texture2D(uGrassAlbedo, uvMid * 1.22).rgb;
        vec3 grassA2 = texture2D(uGrassAlbedo, uvMacro * 0.48 + vec2(0.37, 0.19)).rgb;
        grassAlbedo = mix(grassA1, grassA2, mix(0.42, 0.25, isDistant));
        float gLuma = dot(grassAlbedo, vec3(0.299, 0.587, 0.114));
        vec3 deepValleyOlive  = vec3(0.105, 0.195, 0.078);
        vec3 alpineEmerald    = vec3(0.175, 0.285, 0.105);
        vec3 sunlitDryMeadow  = vec3(0.255, 0.325, 0.132);
        vec3 meadowGrade = mix(
          mix(deepValleyOlive, alpineEmerald, smoothstep(0.18, 0.56, macroNoise)),
          sunlitDryMeadow,
          smoothstep(0.62, 0.92, macroNoise + (1.0 - moisture) * 0.14)
        );
        vec3 scannedMod = mix(vec3(gLuma * 0.92, gLuma * 1.02, gLuma * 0.82), grassAlbedo, 0.64);
        float bladeContrast = 0.66 + 0.74 * clamp(dot(scannedMod, vec3(0.333)) * 1.35, 0.25, 1.0);
        vec3 richAlpineGrass = meadowGrade * bladeContrast * (0.80 + 0.42 * (mesoNoise - 0.35));
        // Restrained organic dark soil patches ONLY in dry low valley meadow (kills bald tan patch on mid-slopes!)
        float midSlopeProtect = mix(1.0 - smoothstep(8.5, 13.5, wp.y) * (1.0 - smoothstep(19.0, 23.0, wp.y)) * 0.90, 1.0, step(23.0, wp.y));
        float earthPatch = smoothstep(0.58, 0.82, dnFine.g * 0.68 + (1.0 - moisture) * 0.32) * nearMode * midSlopeProtect;
        vec3 alpineLoam = mix(vec3(0.10, 0.095, 0.068), vec3(0.16, 0.145, 0.102), fineNoise) * (0.72 + 0.56 * gLuma);
        grassAlbedo = mix(richAlpineGrass, alpineLoam, earthPatch * 0.34);
      }

      // -----------------------------------------------------------------------
      // 2. PINE NEEDLE FOREST FLOOR (lean 1-tap deep dark organic humus + moss)
      // -----------------------------------------------------------------------
      if (wForest > 0.008) {
        vec3 forestA1 = texture2D(uForestAlbedo, uvMid * 1.18).rgb;
        vec3 darkHumus = forestA1 * vec3(0.50, 0.49, 0.43);
        vec3 mossPocket = vec3(0.078, 0.142, 0.058) * (0.75 + 0.45 * mesoNoise);
        float mossPatch = smoothstep(0.44, 0.74, macroNoise + moisture * 0.20) * 0.50;
        forestAlbedo = mix(darkHumus, mossPocket, mossPatch);
      }

      // -----------------------------------------------------------------------
      // 3. LAKESHORE & CREEK DARK WET GLACIAL PEBBLES / SILT (NO beige dam, NO foam!)
      // -----------------------------------------------------------------------
      float shoreWetBand = 0.0;
      float activeWetShore = 0.0;
      if (wGravel > 0.008 || shoreDist < 8.5) {
        vec3 gravelA1 = texture2D(uGravelAlbedo, uvFine * 1.15).rgb;
        float grLuma = dot(gravelA1, vec3(0.299, 0.587, 0.114));
        vec3 coolGlacialPebble = vec3(grLuma * 0.60, grLuma * 0.68, grLuma * 0.72);
        vec3 darkShoreMud = vec3(0.098, 0.108, 0.092) * (0.65 + 0.68 * fineNoise);
        float siltPatch = smoothstep(0.32, 0.74, mesoNoise * 0.6 + macroNoise * 0.4);
        gravelAlbedo = mix(gravelA1 * vec3(0.62, 0.66, 0.70), mix(coolGlacialPebble, darkShoreMud, siltPatch * 0.58), 0.72);
        float shoreMossEncroach = smoothstep(0.36, 0.72, macroNoise + fineNoise * 0.25) * smoothstep(0.25, 0.85, wn.y);
        gravelAlbedo = mix(gravelAlbedo, vec3(0.095, 0.152, 0.064) * (0.75 + 0.5 * grLuma), shoreMossEncroach * 0.48);

        // Clean dark wet shoreline pebble meniscus right at Mirrorwater Tarn waterline
        shoreWetBand = (1.0 - smoothstep(0.02, 1.65, abs(wp.y - uLakeLevel + (mesoNoise - 0.5) * 0.25))) * (1.0 - smoothstep(2.4, 7.2, max(shoreDist, 0.0)));
        activeWetShore = clamp(shoreWetBand, 0.0, 1.0);
        gravelAlbedo = mix(gravelAlbedo, gravelAlbedo * vec3(0.28, 0.33, 0.32), activeWetShore * 0.95);
      }

      // -----------------------------------------------------------------------
      // 4. COOL ALPINE GRANITE CLIFFS & DISTANT DOLOMITES ROCK FACES
      // -----------------------------------------------------------------------
      if (wRock > 0.008) {
        vec3 rawRock;
        if (wn.y > 0.82 && isDistant < 0.5) {
          // Fast 1-tap projection on gentle slopes
          rawRock = texture2D(uRockAlbedo, wp.xz * rockScale + uvWarp * 0.22).rgb;
        } else {
          triWeights = abs(wn);
          triWeights = triWeights * triWeights; // pow(..., 2.0) is 4x faster than pow(..., 4.0) and crisp!
          triWeights *= triWeights;
          triWeights /= max(triWeights.x + triWeights.y + triWeights.z, 0.0001);
          vec3 rockAlbedoX = texture2D(uRockAlbedo, wp.zy * rockScale + uvWarp * 0.22).rgb;
          vec3 rockAlbedoY = texture2D(uRockAlbedo, wp.xz * rockScale + uvWarp * 0.22).rgb;
          vec3 rockAlbedoZ = texture2D(uRockAlbedo, wp.xy * rockScale + uvWarp * 0.22).rgb;
          rawRock = rockAlbedoX * triWeights.x + rockAlbedoY * triWeights.y + rockAlbedoZ * triWeights.z;
        }

        float rockLuma = dot(rawRock, vec3(0.299, 0.587, 0.114));
        vec3 coolSlateGranite = vec3(rockLuma * 0.80, rockLuma * 0.92, rockLuma * 1.12);
        rockAlbedo = mix(rawRock, coolSlateGranite, mix(0.78, 0.90, isDistant));
        vec3 graniteBaseDay = mix(vec3(0.15, 0.185, 0.23), vec3(0.115, 0.158, 0.228), isDistant);
        rockAlbedo = mix(rockAlbedo, graniteBaseDay * (0.58 + rockLuma * 1.12), mix(0.42, 0.54, isDistant));
        float strata = 0.82 + 0.22 * sin(wp.y * mix(1.35, 0.42, isDistant) + macroNoise * 5.2);
        float verticalCouloirs = 1.0;
        if (isDistant > 0.5) {
          verticalCouloirs = mix(0.64, 1.18, texture2D(uDetailNoise, vec2((wp.x + wp.z) * 0.09, wp.y * 0.022)).r);
        }
        rockAlbedo *= vec3(0.90, 0.97, 1.09) * strata * verticalCouloirs;

        float rockMoss = nearMode * smoothstep(0.54, 0.88, wn.y) * (1.0 - smoothstep(19.0, 26.0, wp.y)) * smoothstep(0.30, 0.66, macroNoise + moisture * 0.25);
        vec3 ledgeMossColor = mix(vec3(0.075, 0.14, 0.055), vec3(0.145, 0.215, 0.088), mesoNoise);
        rockAlbedo = mix(rockAlbedo, ledgeMossColor, rockMoss * 0.54);

        if (isDistant > 0.5) {
          float timberline = (1.0 - smoothstep(36.0, 66.0, wp.y + (macroNoise - 0.5) * 16.0)) * smoothstep(0.34, 0.72, wn.y);
          vec3 distantConiferSlope = mix(vec3(0.045, 0.095, 0.075), vec3(0.095, 0.165, 0.125), mesoNoise);
          rockAlbedo = mix(rockAlbedo, distantConiferSlope, timberline * (1.0 - wSnow) * 0.88);
        }
      }

      // -----------------------------------------------------------------------
      // 5. CRISP HIGH-CONTRAST WIND-CARVED ALPINE SNOW (lean 2-tap, ZERO procedural FBM!)
      // -----------------------------------------------------------------------
      if (wSnow > 0.008) {
        float snowScale = mix(0.34, 0.085, isDistant);
        vec2 snowWindUv = wp.xz * snowScale + vec2(wp.z * 0.14, -wp.x * 0.09);
        vec3 snowA1 = texture2D(uSnowAlbedo, snowWindUv).rgb;
        vec3 snowA2 = texture2D(uSnowAlbedo, wp.xz * (snowScale * 0.38) + vec2(0.29, 0.71)).rgb;
        snowAlbedo = mix(snowA1, snowA2, mix(0.42, 0.28, isDistant));

        sLuma = dot(snowAlbedo, vec3(0.299, 0.587, 0.114));
        // Wind-carved Sastrugi ridges via single baked detailNoise tap (replaces 4-octave tFbm!)
        sastrugiTex = texture2D(uDetailNoise, vec2(wp.x * 0.42 + wp.z * 0.18, wp.z * 0.19 - wp.x * 0.11) + vec2(macroNoise * 0.18, mesoNoise * 0.12));
        float sastrugi = sastrugiTex.r * 0.74 + fineNoise * 0.26;
        float sastrugiCrest = smoothstep(0.26, 0.74, sastrugi);
        float rawSnowGrain = clamp(sLuma * 1.22, 0.22, 1.0);
        float snowContrast = mix(rawSnowGrain, 0.38 + 0.62 * sastrugiCrest, mix(0.44, 0.22, isDistant));
        vec3 snowBlueShadow = vec3(0.46, 0.64, 0.90);
        vec3 snowMidIce     = vec3(0.75, 0.86, 0.98);
        vec3 snowSunlit     = vec3(0.99, 1.00, 1.03);
        float snowCreviceAO = clamp(bakedAO * (0.70 + 0.30 * aoRough.a) * (0.72 + 0.28 * sastrugiCrest), 0.16, 1.0);
        vec3 sculptedSnow = mix(snowBlueShadow, snowMidIce, smoothstep(0.14, 0.60, snowContrast * snowCreviceAO));
        sculptedSnow = mix(sculptedSnow, snowSunlit, smoothstep(0.52, 0.94, snowContrast * (0.66 + 0.34 * snowCreviceAO)));
        float alpineGrit = nearMode * (1.0 - smoothstep(0.24, 0.55, sLuma)) * smoothstep(0.55, 0.82, fineNoise) * 0.42;
        snowAlbedo = sculptedSnow * (0.74 + 0.36 * sLuma);
        snowAlbedo = mix(snowAlbedo, vec3(0.20, 0.24, 0.30), alpineGrit);
      }

      // Blend all 5 biomes
      vec3 albedo =
        forestAlbedo * wForest +
        grassAlbedo  * wGrass  +
        gravelAlbedo * wGravel +
        rockAlbedo   * wRock   +
        snowAlbedo   * wSnow;

      // Dynamic rain & surface wetness darkening
      float localWetness = clamp(max(uWetness * (0.75 + 0.30 * moisture), activeWetShore), 0.0, 1.0);
      float wetDarken = localWetness * (1.0 - wSnow * 0.82);
      if (wetDarken > 0.01) {
        albedo = mix(albedo, sqrt(max(albedo, vec3(0.001))) * 0.96, wetDarken * 0.86);
      }

      // Rain puddles ONLY evaluated when ground is actually wet (0 ALU on clear days!)
      float puddleMask = 0.0;
      if ((uWetness > 0.05 || uRainIntensity > 0.05) && isDistant < 0.5) {
        float flatArea = smoothstep(0.87, 0.965, wn.y);
        float groundSuit = clamp(wGravel * 1.25 + wForest * 0.85 + wGrass * 0.75 + wRock * 0.28, 0.0, 1.0) * (1.0 - wSnow);
        float waterAboveLake = smoothstep(uLakeLevel + 0.12, uLakeLevel + 0.85, wp.y);
        float puddleNoise = dnMacro.r * 0.65 + dnFine.r * 0.35;
        puddleMask = smoothstep(0.42, 0.60, puddleNoise) * flatArea * groundSuit * waterAboveLake
                   * smoothstep(0.26, 0.72, max(uWetness, uRainIntensity * 1.08));
        albedo = mix(albedo, albedo * 0.38, puddleMask * 0.90);
      }

      // Clean glacial turquoise-emerald depth absorption on lakebed (ZERO yellow ring caustics in 03_lake_shore.jpg!)
      float underLakeDepth = max(0.0, uLakeLevel - wp.y);
      float isLakeBed = smoothstep(0.02, 0.25, underLakeDepth) * (1.0 - smoothstep(0.5, 4.5, max(shoreDist, 0.0)));
      if (isLakeBed > 0.005) {
        albedo *= mix(vec3(1.0), vec3(0.56, 0.86, 0.84), smoothstep(0.0, 3.4, underLakeDepth) * isLakeBed);
      }

      // Deep midnight alpine indigo-blue at night
      if (nightAmt > 0.005) {
        vec3 nightDistantAlpine = vec3(0.018, 0.032, 0.072);
        vec3 nightSnowAlpine    = vec3(0.036, 0.058, 0.115);
        vec3 distantNightAlbedo = mix(nightDistantAlpine, nightSnowAlpine, wSnow * 0.55);
        vec3 mainNightAlbedo    = albedo * vec3(0.28, 0.36, 0.58);
        vec3 nightTarget = mix(mainNightAlbedo, distantNightAlbedo, isDistant);
        albedo = mix(albedo, nightTarget, nightAmt * mix(0.86, 0.96, isDistant));
      }

      diffuseColor.rgb = albedo;
      `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
      #include <roughnessmap_fragment>

      // Lean per-biome PBR roughness driven by single packed AO/roughness map + baked noise
      float lumaA = dot(albedo, vec3(0.299, 0.587, 0.114));
      float rForest = clamp(0.86 + (1.0 - aoRough.b) * 0.12 - fineNoise * 0.10, 0.62, 0.98);
      float rGrass  = clamp(0.86 - mesoNoise * 0.14 + (0.35 - lumaA) * 0.14, 0.64, 0.97);
      float rGravel = clamp(0.72 + (1.0 - aoRough.g) * 0.12 - fineNoise * 0.18, 0.36, 0.94);
      float rRock   = clamp(0.74 + (1.0 - aoRough.r) * 0.14 - fineNoise * 0.14, 0.40, 0.96);
      float rSnow   = clamp(0.62 - (1.0 - aoRough.a) * 0.26 - (sLuma - 0.5) * 0.24, 0.16, 0.88);

      float terrainRough = clamp(rForest * wForest + rGrass * wGrass + rGravel * wGravel + rRock * wRock + rSnow * wSnow, 0.18, 0.98);

      // Wet specular sheen (suppressed on low-elevation summer rain snow)
      float specWet = clamp(max(uWetness * (0.78 + 0.25 * moisture), activeWetShore), 0.0, 1.0) * (1.0 - wSnow * 0.65);
      if (specWet > 0.01) {
        terrainRough = mix(terrainRough, 0.14, specWet * 0.86);
      }

      // Crystalline alpine snow sparkle (disabled during summer rain frost suppression!)
      if (wSnow > 0.02 && suppressSummerFrost < 0.5 && !(uRainIntensity > 0.1 && uSnowWeather < 0.5)) {
        float crystalGlint = smoothstep(0.62, 0.90, fineNoise * 0.65 + sLuma * 0.45) * wSnow * nearMode * (1.0 - uWetness * 0.5);
        terrainRough = mix(terrainRough, 0.12, crystalGlint * 0.65);
      }

      if (puddleMask > 0.01) {
        terrainRough = mix(terrainRough, 0.028, puddleMask * 0.96);
      }
      if (isLakeBed > 0.01) {
        terrainRough = mix(terrainRough, 0.24, isLakeBed * 0.68);
      }

      roughnessFactor = terrainRough;
      `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
      #include <normal_fragment_maps>

      // Fast pre-baked slope & 1-tap PBR normal perturbation (replaces 24-call microTerrainBump!)
      float nStrength = mix(1.0, 0.22, puddleMask) * (1.0 - isLakeBed * 0.35);
      vec2 flatN = vec2(0.0);
      float distCamT = length(wp - cameraPosition);
      float nearDetailFade = 1.0 - smoothstep(55.0, 145.0, distCamT);

      if (nearDetailFade > 0.01 && isDistant < 0.5) {
        vec2 microSlope1 = dnFine.ba * 2.0 - 1.0;
        vec2 microSlope2 = sastrugiTex.ba * 2.0 - 1.0;
        if (wForest + wGravel > 0.01) {
          vec2 fn = (texture2D(uGrassNormal, uvMid * 1.15).xy * 2.0 - 1.0) * 0.62 * nStrength;
          flatN += fn * (wForest + wGravel * 0.75) * nStrength;
        }
        if (wGrass > 0.01) {
          vec2 gn = (texture2D(uGrassNormal, uvMid * 1.15).xy * 2.0 - 1.0) * 0.62 * nStrength;
          flatN += (gn + microSlope1 * 0.14 * nearDetailFade) * (wGrass * nStrength);
        }
        if (wGravel > 0.01) {
          flatN += microSlope2 * 0.22 * (wGravel * nearDetailFade * nStrength);
        }
      }

      // Crisp wind-carved Sastrugi + single-tap snow_02 normal map
      if (wSnow > 0.01) {
        float snowNScale = mix(0.36, 0.095, isDistant);
        vec2 snowWindNuv = wp.xz * snowNScale + vec2(wp.z * 0.14, -wp.x * 0.09);
        vec2 sn = texture2D(uSnowNormal, snowWindNuv).xy * 2.0 - 1.0;
        vec2 sastrugiBump = (sastrugiTex.ba * 2.0 - 1.0) * 0.42 * nearDetailFade * nearMode;
        flatN += (sn * 0.92 + sastrugiBump) * (wSnow * nStrength);
      }

      // Ben Golus Whiteout Triplanar/Biplanar Rock Normal (weight-gated -> 0 taps on pure grass/snow!)
      vec3 rockPerturbedN = wn;
      if (wRock > 0.015) {
        float rns = mix(1.05, 1.15, isDistant) * (1.0 - puddleMask * 0.85);
        vec3 tny = texture2D(uRockNormal, wp.xz * rockScale).xyz * 2.0 - 1.0;
        tny.xy *= rns;
        vec3 wny = vec3(tny.xy + wn.xz, abs(tny.z) * wn.y);
        vec3 triN;
        if (wn.y > 0.80 && isDistant < 0.5) {
          triN = normalize(wny.xzy);
        } else {
          vec3 tnx = texture2D(uRockNormal, wp.zy * rockScale).xyz * 2.0 - 1.0;
          vec3 tnz = texture2D(uRockNormal, wp.xy * rockScale).xyz * 2.0 - 1.0;
          tnx.xy *= rns;
          tnz.xy *= rns;
          vec3 wnx = vec3(tnx.xy + wn.zy, abs(tnx.z) * wn.x);
          vec3 wnz = vec3(tnz.xy + wn.xy, abs(tnz.z) * wn.z);
          triN = normalize(wnx.zyx * triWeights.x + wny.xzy * triWeights.y + wnz.xyz * triWeights.z);
        }
        rockPerturbedN = normalize(mix(wn, triN, clamp(wRock * 1.22, 0.0, 1.0)));
      }

      // Animated raindrop puddle ripples ONLY when raining on wet ground
      vec2 puddleRipple = vec2(0.0);
      if (puddleMask > 0.01 && uRainIntensity > 0.01) {
        puddleRipple = raindropRippleNormal(wp.xz, uTime) * puddleMask * clamp(uRainIntensity * 1.35, 0.0, 1.2);
      }

      vec3 worldDetailN = normalize(vec3(
        rockPerturbedN.x + flatN.x + puddleRipple.x,
        max(0.12, rockPerturbedN.y + abs(puddleRipple.x) * 0.25 + abs(puddleRipple.y) * 0.25),
        rockPerturbedN.z + flatN.y + puddleRipple.y
      ));
      normal = normalize(mat3(viewMatrix) * worldDetailN);
      `
      )
      .replace(
        '#include <aomap_fragment>',
        /* glsl */ `
      #ifdef USE_AOMAP
        float scannedAo = wRock > 0.02
          ? mix(dot(aoRough.rgb, vec3(wRock, wGravel, wForest)), texture2D(aoMap, wp.xz * rockScale).r, clamp(wRock, 0.0, 1.0))
          : dot(aoRough.rgb, vec3(wRock, wGravel, wForest));
        float combinedAo = clamp(bakedAO * (0.72 + 0.28 * scannedAo), 0.18, 1.0);
        combinedAo = mix(combinedAo, 1.0, puddleMask * 0.45);
        float aoPow = pow(combinedAo, 1.25);
        reflectedLight.indirectDiffuse *= aoPow;
        reflectedLight.directDiffuse  *= mix(0.74, 1.0, combinedAo);
        reflectedLight.indirectSpecular *= mix(0.45, 1.0, combinedAo);
        reflectedLight.directSpecular  *= mix(0.66, 1.0, combinedAo);
      #else
        float ao = clamp(bakedAO, 0.18, 1.0);
        ao = mix(ao, 1.0, puddleMask * 0.45);
        float aoPow = pow(ao, 1.25);
        reflectedLight.indirectDiffuse *= aoPow;
        reflectedLight.directDiffuse  *= mix(0.74, 1.0, ao);
        reflectedLight.indirectSpecular *= mix(0.45, 1.0, ao);
        reflectedLight.directSpecular  *= mix(0.66, 1.0, ao);
      #endif

      // Pristine cool alpine snow crystalline bounce + GOLDEN ALPENGLOW on jagged peaks at 16:30-18:30!
      if (wSnow > 0.05 && nightAmt < 0.85 && suppressSummerFrost < 0.5) {
        float snowDayVis = wSnow * (1.0 - nightAmt);
        reflectedLight.indirectDiffuse += vec3(0.045, 0.075, 0.13) * snowDayVis * clamp(uSunIntensity * 0.40, 0.12, 1.0);
        reflectedLight.directDiffuse = mix(reflectedLight.directDiffuse, vec3(dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114))) * vec3(0.97, 0.99, 1.04), wSnow * 0.30);

        if (uAlpenglowFactor > 0.01 && wp.y > 22.0) {
          vec3 sDir = normalize(uSunDir + vec3(0.0001, 0.0001, 0.0001));
          float sunFacing = max(dot(wn, sDir), 0.0);
          float alpenElev = smoothstep(22.0, 82.0, wp.y);
          float alpenMask = uAlpenglowFactor * alpenElev * (wSnow * 0.88 + wRock * 0.25) * (0.25 + 0.75 * pow(sunFacing, 0.85));
          vec3 moltenAlpenglow = mix(vec3(1.35, 0.62, 0.34), vec3(1.58, 0.88, 0.48), sunFacing);
          reflectedLight.directDiffuse += moltenAlpenglow * alpenMask * (0.65 + 0.85 * isDistant);
          float shadowFace = (1.0 - sunFacing) * alpenElev * uAlpenglowFactor * 0.42;
          reflectedLight.indirectDiffuse *= (1.0 - shadowFace * 0.55);
          reflectedLight.indirectDiffuse += vec3(0.04, 0.07, 0.16) * shadowFace;
        }
      }

      // Clamp distant alpine peaks cleanly to authentic deep midnight indigo-blue at night!
      if (nightAmt > 0.05) {
        vec3 nightAlpineIndigo = mix(vec3(0.015, 0.028, 0.064), vec3(0.032, 0.052, 0.102), wSnow * 0.45);
        float directLuma = dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114));
        vec3 moonRim = vec3(0.022, 0.036, 0.068) * clamp(directLuma, 0.0, 0.35);
        if (isDistant > 0.5) {
          reflectedLight.directDiffuse   = mix(reflectedLight.directDiffuse, moonRim, nightAmt * 0.95);
          reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, nightAlpineIndigo * 0.78, nightAmt * 0.96);
          reflectedLight.directSpecular *= (1.0 - nightAmt * 0.88);
          reflectedLight.indirectSpecular *= (1.0 - nightAmt * 0.85);
        } else {
          reflectedLight.directDiffuse   *= mix(1.0, 0.42, nightAmt);
          reflectedLight.indirectDiffuse *= mix(1.0, 0.34, nightAmt);
          reflectedLight.indirectDiffuse += vec3(0.006, 0.012, 0.028) * nightAmt;
        }
      }
      `
      )
      .replace(
        '#include <fog_fragment>',
        /* glsl */ `
      #ifdef USE_FOG
        vec3 toFrag = vTerrainWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 viewDirWorld = toFrag / max(dist, 0.0001);
        vec3 safeSunDir = normalize(uSunDir + vec3(0.0001, 0.0001, 0.0001));

        float isStormy = clamp(uRainIntensity * 1.4 + (uFogDensity > 0.008 ? 0.55 : 0.0), 0.0, 1.0);
        float baseFog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        float hFrag = max(0.0, vTerrainWorldPos.y - uLakeLevel);
        float hCam  = max(0.0, cameraPosition.y - uLakeLevel);
        float hAvg  = (hFrag + hCam) * 0.5;
        float heightFactor = exp(-hAvg * 0.085) * mix(1.0, 0.25, smoothstep(12.0, 46.0, vTerrainWorldPos.y) * (1.0 - isStormy * 0.65));
        float mistFog = 1.0 - exp(-uValleyMistDensity * heightFactor * dist * 0.0034);

        float distAerial = smoothstep(260.0, 840.0, dist);
        float rayleighLift = (1.0 - uUnderwater) * distAerial * mix(0.22, 0.44, isDistant);

        float totalFog = clamp(max(baseFog, mistFog), 0.0, 1.0);

        float sunAmt = max(dot(viewDirWorld, safeSunDir), 0.0);
        float dayMieMask = (1.0 - nightAmt) * (1.0 - isStormy * 0.95);
        float mieGlow = (pow(sunAmt, 8.0) * 0.22 + pow(sunAmt, 22.0) * 0.26) * dayMieMask;
        vec3 baseAerial = mix(uFogColor, uAerialColor, distAerial * (1.0 - uUnderwater));

        if (isStormy > 0.25 && uUnderwater < 0.5) {
          vec3 stormSteelFog = mix(vec3(0.115, 0.148, 0.190), vec3(0.068, 0.094, 0.132), isStormy);
          baseAerial = mix(baseAerial, stormSteelFog, clamp(isStormy * 1.15, 0.0, 0.96));
        }

        vec3 aerialColor = mix(baseAerial, uSunFogColor, mieGlow * (1.0 - uUnderwater));

        if (nightAmt > 0.05) {
          vec3 nightAerial = mix(vec3(0.013, 0.025, 0.060), vec3(0.021, 0.037, 0.080), distAerial);
          float moonAmt = max(dot(viewDirWorld, safeSunDir), 0.0);
          aerialColor = mix(aerialColor, nightAerial + vec3(0.012, 0.020, 0.038) * pow(moonAmt, 8.0), nightAmt);
          totalFog = clamp(max(totalFog, distAerial * mix(0.42, 0.68, isDistant)), 0.0, 0.94);
        } else {
          float peakCrispGuard = mix(1.0, 0.72, smoothstep(45.0, 140.0, vTerrainWorldPos.y) * (1.0 - isStormy * 0.6));
          totalFog = clamp(max(totalFog * peakCrispGuard, rayleighLift * (0.55 + 0.35 * baseFog)), 0.0, 0.86);
        }

        if (uUnderwater > 0.5) {
          float uwFog = 1.0 - exp(-0.068 * dist);
          aerialColor = mix(uLakeColor * 1.35, uLakeColor * 0.55, smoothstep(0.0, 22.0, dist));
          totalFog = clamp(uwFog, 0.0, 0.98);
        }

        gl_FragColor.rgb = mix(gl_FragColor.rgb, aerialColor, totalFog);

        if (nightAmt > 0.25 && isDistant > 0.5 && uUnderwater < 0.5) {
          float maxNightLum = mix(0.115, 0.155, wSnow * 0.6);
          float curLum = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
          if (curLum > maxNightLum) {
            gl_FragColor.rgb *= maxNightLum / curLum;
          }
          vec3 deepNightAlpine = mix(vec3(0.016, 0.030, 0.070), vec3(0.032, 0.052, 0.105), wSnow * 0.45);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, deepNightAlpine, nightAmt * 0.78);
        }
      #endif
        `
      );
  };

  return { material, uniforms };
}
