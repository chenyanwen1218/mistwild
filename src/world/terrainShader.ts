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
  uForestNormal: { value: THREE.Texture };
  uSnowNormal: { value: THREE.Texture };
  uTerrainAoRough: { value: THREE.Texture };
  uDetailCaustics: { value: THREE.Texture };
  uWetness: { value: number };
  uRainIntensity: { value: number };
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
    uSunDir: { value: new THREE.Vector3(0.82, 0.35, 0.36).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.94, 0.84) },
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
    uSunIntensity: { value: 2.8 },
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
 * Combines detail noise (R, G) and underwater caustics (B, A) into one tileable RGBA DataTexture
 * to stay comfortably below WebGL2 MAX_TEXTURE_IMAGE_UNITS (16).
 */
function createPackedDetailCausticsTexture(
  detailNoise: THREE.Texture | null | undefined,
  caustics: THREE.Texture | null | undefined
): THREE.DataTexture {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  const rng = (x: number, y: number) => {
    let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
    h = (h ^ (h >>> 13)) >>> 0;
    h = Math.imul(h, 1274126177) >>> 0;
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const dSrc = samplePixelsRGBA(detailNoise, size);
  const cSrc = samplePixelsRGBA(caustics, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      const nx = Math.sin(u * Math.PI * 8) * Math.cos(v * Math.PI * 6) * 0.25 + rng(x, y) * 0.5 + 0.25;
      const ny = Math.cos(u * Math.PI * 10 + 1.1) * Math.sin(v * Math.PI * 10 - 0.7) * 0.25 + rng(x + 17, y + 31) * 0.5 + 0.25;
      const ca = Math.pow(Math.abs(Math.sin((u + v) * Math.PI * 6) * Math.cos((u - v) * Math.PI * 6)), 1.4);

      if (dSrc) {
        data[idx] = dSrc[idx];
        data[idx + 1] = dSrc[idx + 1];
      } else {
        data[idx] = Math.max(0, Math.min(255, Math.round(nx * 255)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(ny * 255)));
      }
      if (cSrc) {
        data[idx + 2] = cSrc[idx];
        data[idx + 3] = cSrc[idx + 1];
      } else {
        const cb = Math.max(0, Math.min(255, Math.round(ca * 255)));
        data[idx + 2] = cb;
        data[idx + 3] = cb;
      }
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
 * Creates an AAA photorealistic PBR terrain material extending THREE.MeshStandardMaterial
 * via onBeforeCompile (strictly <= 13 fragment texture units so it compiles cleanly on ALL WebGL2 GPUs):
 * - True snow normal map (`assets.terrain.snow.normal`) + cool blue-white crystalline snow (NEVER yellow-beige!)
 * - Bound `aoMap` + packed per-biome AO/roughness maps + procedural micro-detail grass-blade & pebble normals
 * - Cool alpine blue-slate granite triplanar shading + strict night darkening (`uIsNight`/`uNightFactor`)
 *   turning distant peaks into deep midnight alpine indigo-blue `[0.02, 0.035, 0.075]` at night!
 * - Unified Rayleigh cold-blue aerial perspective by day and deep indigo at night via sharedFog uniforms.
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
    uForestNormal: { value: t?.forest?.normal ?? FALLBACK_NORMAL },
    uSnowNormal: { value: t?.snow?.normal ?? FALLBACK_NORMAL },
    uTerrainAoRough: { value: createPackedTerrainAoRoughTexture(assets) },
    uDetailCaustics: { value: createPackedDetailCausticsTexture(assets?.detailNoise, assets?.caustics) },
    uWetness: { value: 0.0 },
    uRainIntensity: { value: 0.0 },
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

  material.customProgramCacheKey = () => `mistwild-terrain-shader-v6-${isDistant ? 'dist' : 'main'}`;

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
      uniform sampler2D uForestNormal;
      uniform sampler2D uSnowNormal;
      uniform sampler2D uTerrainAoRough;
      uniform sampler2D uDetailCaustics;

      uniform float uWetness;
      uniform float uRainIntensity;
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

      float tNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float a = tHash(i);
        float b = tHash(i + vec2(1.0, 0.0));
        float c = tHash(i + vec2(0.0, 1.0));
        float d = tHash(i + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float tFbm(vec2 p) {
        float v = 0.0;
        float a = 0.5;
        mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
        for (int i = 0; i < 4; i++) {
          v += a * tNoise(p);
          p = rot * p * 2.04 + vec2(13.7, 7.1);
          a *= 0.5;
        }
        return v;
      }

      // High-frequency procedural micro-detail bump slope (for alpine grass blades & lakeshore pebbles)
      vec2 microTerrainBump(vec2 p) {
        float e = 0.035;
        float hL = tNoise(p + vec2(-e, 0.0)) * 0.6 + tNoise(p * 2.3 + vec2(1.7, 4.2)) * 0.4;
        float hR = tNoise(p + vec2( e, 0.0)) * 0.6 + tNoise(p * 2.3 + vec2(1.7 + 2.3 * e, 4.2)) * 0.4;
        float hD = tNoise(p + vec2(0.0, -e)) * 0.6 + tNoise(p * 2.3 + vec2(1.7, 4.2)) * 0.4;
        float hU = tNoise(p + vec2(0.0,  e)) * 0.6 + tNoise(p * 2.3 + vec2(1.7, 4.2 + 2.3 * e)) * 0.4;
        return vec2(hL - hR, hD - hU) / (2.0 * e);
      }

      // Procedural expanding concentric raindrop ripple normal offset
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

      // Unpack baked biome weights and terrain metadata
      float wForest = vBiomeWeights.x;
      float wGrass  = vBiomeWeights.y;
      float wRock   = vBiomeWeights.z;
      float wGravel = vBiomeWeights.w;
      float wSnow   = vTerrainMeta.x;
      float bakedAO = vTerrainMeta.y;
      float moisture = vTerrainMeta.z;
      float shoreDist = vTerrainMeta.w;

      // Organic breakup noise for natural biome transition edges & anti-tiling
      float macroNoise = tFbm(wp.xz * (uDistantMode > 0.5 ? 0.014 : 0.028));
      vec4 packedDC = texture2D(uDetailCaustics, wp.xz * 0.14);
      float mesoNoise = packedDC.r;
      float fineNoise = packedDC.g;
      float edgeNoise = (mesoNoise - 0.5) * 0.36 + (fineNoise - 0.5) * 0.16;

      // Slightly shift weights along biome borders for organic feathered boundaries
      vec4 bw = vBiomeWeights;
      bw.x = max(0.0, bw.x + edgeNoise * 0.55);
      bw.y = max(0.0, bw.y - edgeNoise * 0.45 + (macroNoise - 0.5) * 0.16);
      bw.z = max(0.0, bw.z + (fineNoise - 0.5) * 0.22);
      bw.w = max(0.0, bw.w + (mesoNoise - 0.5) * 0.28);

      // Slope-controlled crisp alpine snow accumulation (steep granite cliffs shed snow, ledges & cornices hold it!)
      float snowEdge = wSnow + (macroNoise - 0.5) * 0.32 + (mesoNoise - 0.5) * 0.16;
      float snowSlopeHold = smoothstep(0.28, 0.72, wn.y + smoothstep(0.45, 0.9, wSnow) * 0.24);
      float snowMask = smoothstep(0.10, 0.68, snowEdge) * snowSlopeHold;

      // Steep cliffs & wind-scoured alpine crags expose dramatic fractured granite rock faces!
      float cliffBoost = (1.0 - smoothstep(0.54, 0.80, wn.y)) * (1.0 - snowMask * smoothstep(0.70, 0.90, wn.y));
      // Wind-scoured dark granite ridges & crag outcrops breaking right through Frostspire Summit snow (y > 18m)!
      float summitCragNoise = tFbm(wp.xz * 0.28 + vec2(3.7, -2.1)) * 0.55 + (1.0 - wn.y) * 0.95 + (1.0 - mesoNoise) * 0.32;
      float summitWindScour = (1.0 - uDistantMode) * smoothstep(18.0, 25.5, wp.y)
                            * smoothstep(0.46, 0.78, summitCragNoise)
                            * (1.0 - smoothstep(32.8, 34.4, wp.y) * (1.0 - smoothstep(0.56, 0.80, summitCragNoise))) * 0.88;
      bw.z = clamp(bw.z + cliffBoost * 0.96 + summitWindScour, 0.0, 1.0);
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

      // Anti-tiling warped world UVs at dual scales
      vec2 uvWarp = (vec2(mesoNoise, fineNoise) - 0.5) * 0.30;
      vec2 uvMacro = wp.xz * 0.088 + uvWarp * 0.35;
      vec2 uvMid   = wp.xz * 0.26 + uvWarp * 0.55;
      vec2 uvFine  = wp.xz * 0.58 - uvWarp * 0.4;

      // Sample packed per-biome AO/Roughness texture
      vec4 aoRoughFine = texture2D(uTerrainAoRough, uvFine);
      vec4 aoRoughMid  = texture2D(uTerrainAoRough, uvMid);
      vec4 aoRough = mix(aoRoughMid, aoRoughFine, 0.45);

      // -----------------------------------------------------------------------
      // 1. RICH EARTHY ALPINE MEADOW GRASS (NO flat 34% mint-green clay overlay!)
      // -----------------------------------------------------------------------
      vec3 grassA1 = texture2D(uGrassAlbedo, uvMid * 1.18).rgb;
      vec3 grassA2 = texture2D(uGrassAlbedo, uvMacro * 0.46 + vec2(0.37, 0.19)).rgb;
      vec3 grassA3 = texture2D(uGrassAlbedo, uvFine * 1.45 + vec2(0.13, 0.71)).rgb;
      vec3 grassAlbedo = mix(mix(grassA1, grassA2, 0.42), grassA3, uDistantMode > 0.5 ? 0.10 : 0.32);
      // Preserve 100% of scanned leafy_grass blade texture — NEVER overlay flat mint paint!
      float gLuma = dot(grassAlbedo, vec3(0.299, 0.587, 0.114));
      vec3 deepValleyOlive  = vec3(0.11, 0.19, 0.075);
      vec3 alpineEmerald    = vec3(0.19, 0.29, 0.11);
      vec3 sunlitDryMeadow  = vec3(0.32, 0.37, 0.155);
      float meadowVar = smoothstep(0.26, 0.76, macroNoise * 0.72 + mesoNoise * 0.28);
      vec3 meadowGrade = mix(mix(deepValleyOlive, alpineEmerald, smoothstep(0.18, 0.55, macroNoise)), sunlitDryMeadow, smoothstep(0.58, 0.90, macroNoise + (1.0 - moisture) * 0.18));
      // Multiply scanned detail grain into deep alpine olive-emerald so blades stay crisp & organic!
      vec3 scannedMod = mix(vec3(gLuma * 0.92, gLuma * 1.02, gLuma * 0.82), grassAlbedo, 0.62);
      float bladeContrast = 0.62 + 0.78 * clamp(dot(scannedMod, vec3(0.333)) * 1.35, 0.25, 1.0);
      vec3 richAlpineGrass = meadowGrade * bladeContrast * (0.78 + 0.44 * (mesoNoise - 0.35));
      // Organic earthy dry-soil / pine-duff patches breaking up meadow seamlessly!
      float earthPatch = smoothstep(0.52, 0.76, tFbm(wp.xz * 0.24 + vec2(2.1, 5.3)) * 0.68 + (1.0 - moisture) * 0.32) * (1.0 - uDistantMode);
      vec3 alpineLoam = mix(vec3(0.11, 0.095, 0.068), vec3(0.20, 0.165, 0.11), fineNoise) * (0.7 + 0.6 * gLuma);
      grassAlbedo = mix(richAlpineGrass, alpineLoam, earthPatch * 0.52);

      // -----------------------------------------------------------------------
      // 2. PINE NEEDLE FOREST FLOOR (deep dark organic humus + subtle moss pockets)
      // -----------------------------------------------------------------------
      vec3 forestA1 = texture2D(uForestAlbedo, uvMid * 1.15).rgb;
      vec3 forestA2 = texture2D(uForestAlbedo, uvMacro * 0.58 + vec2(0.11, 0.63)).rgb;
      vec3 forestAlbedo = mix(forestA1, forestA2, 0.45);
      // Deep rich humus brown darkened & cooled gently in pine shade, with subtle dark olive moss patches
      vec3 darkHumus = forestAlbedo * vec3(0.50, 0.49, 0.42);
      vec3 mossPocket = vec3(0.075, 0.135, 0.055) * (0.75 + 0.45 * mesoNoise);
      float mossPatch = smoothstep(0.44, 0.74, macroNoise + moisture * 0.20) * 0.52;
      forestAlbedo = mix(darkHumus, mossPocket, mossPatch);

      // -----------------------------------------------------------------------
      // 3. LAKESHORE & CREEK DARK WET GLACIAL PEBBLES / SILT (NO smooth beige dam!)
      // -----------------------------------------------------------------------
      vec3 gravelA1 = texture2D(uGravelAlbedo, uvFine * 1.15).rgb;
      vec3 gravelA2 = texture2D(uGravelAlbedo, uvMid * 0.58 + vec2(0.51, 0.27)).rgb;
      vec3 gravelAlbedo = mix(gravelA1, gravelA2, 0.45);
      // Deepen & cool glacial river-stone pebbles so shoreline reads as dark wet mossy rock & silt, NEVER beige clay!
      float grLuma = dot(gravelAlbedo, vec3(0.299, 0.587, 0.114));
      vec3 coolGlacialPebble = vec3(grLuma * 0.64, grLuma * 0.70, grLuma * 0.74);
      vec3 darkShoreMud = vec3(0.105, 0.112, 0.095) * (0.65 + 0.70 * fineNoise);
      float siltPatch = smoothstep(0.32, 0.74, mesoNoise * 0.6 + macroNoise * 0.4);
      gravelAlbedo = mix(gravelAlbedo * vec3(0.66, 0.69, 0.72), mix(coolGlacialPebble, darkShoreMud, siltPatch * 0.55), 0.68);
      // Subtle dark olive shore-moss encroaching onto damp shoreline pebbles!
      float shoreMossEncroach = smoothstep(0.36, 0.72, macroNoise + fineNoise * 0.25) * smoothstep(0.25, 0.85, wn.y);
      gravelAlbedo = mix(gravelAlbedo, vec3(0.10, 0.155, 0.068) * (0.75 + 0.5 * grLuma), shoreMossEncroach * 0.45);

      // Organic dark wet pebble/mud meniscus band right at Mirrorwater Tarn waterline (ZERO smooth beige dam!)
      float shoreWetBand = (1.0 - smoothstep(0.02, 1.35, abs(wp.y - uLakeLevel + (mesoNoise - 0.5) * 0.28))) * (1.0 - smoothstep(2.2, 6.8, max(shoreDist, 0.0)));
      float lapPulse = 0.5 + 0.5 * sin(uTime * 1.3 + wp.x * 0.42 + wp.z * 0.35);
      float activeWetShore = clamp(shoreWetBand * (0.82 + 0.18 * lapPulse), 0.0, 1.0);
      gravelAlbedo = mix(gravelAlbedo, gravelAlbedo * vec3(0.32, 0.37, 0.36), activeWetShore * 0.95);

      // -----------------------------------------------------------------------
      // 4. COOL ALPINE GRANITE CLIFFS & DISTANT DOLOMITES ROCK FACES (ZERO warm yellow!)
      // -----------------------------------------------------------------------
      float rockScale = uDistantMode > 0.5 ? 0.072 : 0.21;
      vec3 triWeights = pow(abs(wn), vec3(4.0));
      triWeights /= max(triWeights.x + triWeights.y + triWeights.z, 0.0001);
      vec3 rockAlbedoX = texture2D(uRockAlbedo, wp.zy * rockScale + uvWarp * 0.22).rgb;
      vec3 rockAlbedoY = texture2D(uRockAlbedo, wp.xz * rockScale + uvWarp * 0.22).rgb;
      vec3 rockAlbedoZ = texture2D(uRockAlbedo, wp.xy * rockScale + uvWarp * 0.22).rgb;
      vec3 rawRock = rockAlbedoX * triWeights.x + rockAlbedoY * triWeights.y + rockAlbedoZ * triWeights.z;

      // High-contrast cool blue-slate alpine granite calibration (deep shadowed couloirs & crisp sunlit crags!)
      float rockLuma = dot(rawRock, vec3(0.299, 0.587, 0.114));
      vec3 coolSlateGranite = vec3(rockLuma * 0.78, rockLuma * 0.90, rockLuma * 1.12);
      vec3 rockAlbedo = mix(rawRock, coolSlateGranite, uDistantMode > 0.5 ? 0.90 : 0.78);
      // Deep dark blue-gray alpine granite base tone + geological strata bands & vertical couloir fractures on distant peaks
      vec3 graniteBaseDay = uDistantMode > 0.5 ? vec3(0.11, 0.155, 0.225) : vec3(0.14, 0.18, 0.23);
      rockAlbedo = mix(rockAlbedo, graniteBaseDay * (0.55 + rockLuma * 1.15), uDistantMode > 0.5 ? 0.54 : 0.44);
      float strata = 0.80 + 0.24 * sin(wp.y * (uDistantMode > 0.5 ? 0.42 : 1.35) + macroNoise * 5.5);
      float verticalCouloirs = 1.0;
      if (uDistantMode > 0.5) {
        float couloirNoise = tFbm(vec2((wp.x + wp.z) * 0.085, wp.y * 0.016));
        verticalCouloirs = mix(0.62, 1.18, couloirNoise);
      }
      rockAlbedo *= vec3(0.88, 0.96, 1.10) * strata * verticalCouloirs;

      // Subtle alpine lichen & moss on gentler granite ledges below snowline (main valley)
      float rockMoss = (1.0 - uDistantMode) * smoothstep(0.54, 0.88, wn.y) * (1.0 - smoothstep(19.0, 26.0, wp.y)) * smoothstep(0.30, 0.66, macroNoise + moisture * 0.25);
      vec3 ledgeMossColor = mix(vec3(0.075, 0.14, 0.055), vec3(0.145, 0.215, 0.088), mesoNoise);
      rockAlbedo = mix(rockAlbedo, ledgeMossColor, rockMoss * 0.56);

      // Distant lower forested granite slopes (Tier 1 near cliffs & timberline belt, y < 58m)
      if (uDistantMode > 0.5) {
        float timberline = (1.0 - smoothstep(36.0, 66.0, wp.y + (macroNoise - 0.5) * 16.0)) * smoothstep(0.34, 0.72, wn.y);
        float pineCanopyPattern = tFbm(wp.xz * 0.22 + vec2(3.1, 7.4));
        vec3 distantConiferSlope = mix(vec3(0.045, 0.095, 0.075), vec3(0.095, 0.165, 0.125), pineCanopyPattern);
        rockAlbedo = mix(rockAlbedo, distantConiferSlope, timberline * (1.0 - wSnow) * 0.90);
      }

      // -----------------------------------------------------------------------
      // 5. CRISP HIGH-CONTRAST WIND-CARVED ALPINE SNOW (NO MARSHMALLOW CLAMP!)
      // -----------------------------------------------------------------------
      float snowScale = uDistantMode > 0.5 ? 0.085 : 0.34;
      vec2 snowWindUv = wp.xz * snowScale + vec2(wp.z * 0.14, -wp.x * 0.09);
      vec3 snowA1 = texture2D(uSnowAlbedo, snowWindUv).rgb;
      vec3 snowA2 = texture2D(uSnowAlbedo, wp.xz * snowScale * 0.32 + vec2(0.29, 0.71)).rgb;
      vec3 snowA3 = texture2D(uSnowAlbedo, wp.xz * (snowScale * 2.35) - vec2(0.17, 0.43)).rgb;
      vec3 snowAlbedo = mix(mix(snowA1, snowA2, 0.42), snowA3, uDistantMode > 0.5 ? 0.12 : 0.36);

      // COMPLETELY REMOVED [0.68, 1.0] clamp! Restore crisp high-contrast wind-carved snow grain & Sastrugi!
      float sLuma = dot(snowAlbedo, vec3(0.299, 0.587, 0.114));
      // Wind-carved Sastrugi ridges across alpine snow slopes (Frostspire Summit foreground & distant couloirs!)
      float sastrugi = tFbm(vec2(wp.x * 1.45 + wp.z * 0.62, wp.z * 0.54 - wp.x * 0.28) + vec2(macroNoise * 1.4, mesoNoise * 0.9));
      float sastrugiCrest = smoothstep(0.28, 0.72, sastrugi);
      float rawSnowGrain = clamp(sLuma * 1.22, 0.22, 1.0);
      float snowContrast = mix(rawSnowGrain, 0.38 + 0.62 * sastrugiCrest, uDistantMode > 0.5 ? 0.22 : 0.44);
      // Cool alpine glacier-blue shadow hollows -> bright sunlit wind-packed snow ridges
      vec3 snowBlueShadow = vec3(0.46, 0.64, 0.90);
      vec3 snowMidIce     = vec3(0.75, 0.86, 0.98);
      vec3 snowSunlit     = vec3(0.99, 1.00, 1.03);
      float snowCreviceAO = clamp(bakedAO * (0.70 + 0.30 * aoRough.a) * (0.72 + 0.28 * sastrugiCrest), 0.16, 1.0);
      vec3 sculptedSnow = mix(snowBlueShadow, snowMidIce, smoothstep(0.14, 0.60, snowContrast * snowCreviceAO));
      sculptedSnow = mix(sculptedSnow, snowSunlit, smoothstep(0.52, 0.94, snowContrast * (0.66 + 0.34 * snowCreviceAO)));
      // Preserve genuine snow_02 texture grain & fine wind-scoured alpine mineral grit specks!
      float alpineGrit = (1.0 - uDistantMode) * (1.0 - smoothstep(0.24, 0.55, sLuma)) * smoothstep(0.55, 0.82, fineNoise) * 0.45;
      snowAlbedo = sculptedSnow * (0.72 + 0.38 * sLuma);
      snowAlbedo = mix(snowAlbedo, vec3(0.20, 0.24, 0.30), alpineGrit);

      // Blend all 5 biomes
      vec3 albedo =
        forestAlbedo * wForest +
        grassAlbedo  * wGrass  +
        gravelAlbedo * wGravel +
        rockAlbedo   * wRock   +
        snowAlbedo   * wSnow;

      // Dynamic rain & surface wetness darkening (porous PBR darkening + lake-shore moisture)
      float localWetness = clamp(max(uWetness * (0.75 + 0.30 * moisture), activeWetShore), 0.0, 1.0);
      float porousFactor = (1.0 - wSnow * 0.82);
      float wetDarken = localWetness * porousFactor;
      albedo = mix(albedo, pow(max(albedo, vec3(0.001)), vec3(1.48)), wetDarken * 0.86);

      // Procedural rain puddle mask in flat depressions on soil/gravel/meadow/trails
      float puddleCandidate = tFbm(wp.xz * 0.19 + vec2(3.7, 1.9)) * 0.65 + tFbm(wp.xz * 0.47) * 0.35;
      float flatArea = smoothstep(0.87, 0.965, wn.y);
      float groundSuit = clamp(wGravel * 1.25 + wForest * 0.85 + wGrass * 0.75 + wRock * 0.28, 0.0, 1.0) * (1.0 - wSnow);
      float waterAboveLake = smoothstep(uLakeLevel + 0.12, uLakeLevel + 0.85, wp.y);
      float puddleMask = smoothstep(0.42, 0.60, puddleCandidate) * flatArea * groundSuit * waterAboveLake
                       * smoothstep(0.26, 0.72, max(uWetness, uRainIntensity * 1.08));
      puddleMask *= (1.0 - uDistantMode);

      // Deep wet puddle bed tint
      albedo = mix(albedo, albedo * 0.38, puddleMask * 0.90);

      // Underwater glacial emerald-teal absorption + ULTRA-SUBTLE organic sunlight dapple (ZERO waffle-grid caustics!)
      float underLakeDepth = max(0.0, uLakeLevel - wp.y);
      float isLakeBed = smoothstep(0.02, 0.25, underLakeDepth) * (1.0 - smoothstep(0.5, 4.5, max(shoreDist, 0.0)));
      if (isLakeBed > 0.005) {
        // Smooth Curl domain-warped organic underwater dapple (ZERO periodic Voronoi grid!)
        vec2 pC = wp.xz * 0.55;
        vec2 curlW = vec2(sin(pC.y * 1.1 + uTime * 0.65), cos(pC.x * 1.2 - uTime * 0.58)) * 0.55;
        float orgDapple = sin((pC.x + curlW.x) * 2.1 + uTime * 0.42) * cos((pC.y + curlW.y) * 2.3 - uTime * 0.37);
        float dappleLight = pow(max(0.0, orgDapple * 0.5 + 0.5), 3.2) * exp(-underLakeDepth * 0.42);
        float causticFade = (0.20 + 0.80 * smoothstep(-0.05, 0.25, uSunDir.y)) * (1.0 - nightAmt * 0.88);
        albedo *= mix(vec3(1.0), vec3(0.48, 0.88, 0.83), smoothstep(0.0, 3.8, underLakeDepth) * isLakeBed);
        albedo += uSunColor * dappleLight * causticFade * isLakeBed * 0.14;
      }

      // CRITICAL NIGHT BUG FIX: Distant mountains MUST darken decisively at night into deep midnight alpine indigo-blue!
      if (nightAmt > 0.005) {
        vec3 nightDistantAlpine = vec3(0.018, 0.032, 0.072);
        vec3 nightSnowAlpine    = vec3(0.036, 0.058, 0.115);
        vec3 distantNightAlbedo = mix(nightDistantAlpine, nightSnowAlpine, wSnow * 0.55);
        vec3 mainNightAlbedo    = albedo * vec3(0.28, 0.36, 0.58);
        vec3 nightTarget = mix(mainNightAlbedo, distantNightAlbedo, uDistantMode);
        albedo = mix(albedo, nightTarget, nightAmt * mix(0.86, 0.96, uDistantMode));
      }

      diffuseColor.rgb = albedo;
      `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
      #include <roughnessmap_fragment>

      // Real per-biome PBR roughness driven by scanned AO/roughness maps + micro-grain variation!
      float lumaA = dot(albedo, vec3(0.299, 0.587, 0.114));
      float rForest = clamp(0.86 + (1.0 - aoRough.b) * 0.12 - fineNoise * 0.10, 0.62, 0.98);
      float rGrass  = clamp(0.86 - mesoNoise * 0.14 + (0.35 - lumaA) * 0.14, 0.64, 0.97);
      float rGravel = clamp(0.72 + (1.0 - aoRough.g) * 0.12 - fineNoise * 0.18, 0.36, 0.94);
      float rRock   = clamp(0.74 + (1.0 - aoRough.r) * 0.14 - fineNoise * 0.14, 0.40, 0.96);
      float rSnow   = clamp(0.62 - (1.0 - aoRough.a) * 0.26 - (sLuma - 0.5) * 0.24, 0.16, 0.88);

      float terrainRough = rForest * wForest + rGrass * wGrass + rGravel * wGravel + rRock * wRock + rSnow * wSnow;
      terrainRough = clamp(terrainRough, 0.18, 0.98);

      // Wet specular sheen: porous ground drops roughness noticeably when wet
      float specWet = clamp(max(uWetness * (0.78 + 0.25 * moisture), activeWetShore), 0.0, 1.0) * (1.0 - wSnow * 0.65);
      terrainRough = mix(terrainRough, 0.14, specWet * 0.86);

      // High-frequency crystalline ice-crystal diamond-dust sparkle glint on sunlit alpine snow!
      float crystalGlint = smoothstep(0.62, 0.90, fineNoise * 0.65 + sLuma * 0.45) * wSnow * (1.0 - uWetness * 0.5) * (1.0 - uDistantMode);
      float snowSparkle = smoothstep(0.66, 0.92, fineNoise) * wSnow * (1.0 - uWetness * 0.5);
      terrainRough = mix(terrainRough, 0.10, crystalGlint * 0.72);
      terrainRough = mix(terrainRough, 0.18, snowSparkle * 0.50);

      // Mirror-smooth rain puddles!
      terrainRough = mix(terrainRough, 0.028, puddleMask * 0.96);

      // Underwater lakebed has smooth refractive sheen
      terrainRough = mix(terrainRough, 0.22, isLakeBed * 0.72);

      roughnessFactor = terrainRough;
      `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
      #include <normal_fragment_maps>

      // World-space micro-detail normal perturbation:
      // - Forest floor: scanned pine-needle normal
      // - Alpine grass & dark wet shoreline pebbles: strong tactile micro-blade & pebble bump normal!
      // - Snow: TRUE assets.terrain.snow.normal (uSnowNormal) + crisp wind-carved Sastrugi ridges!
      float nStrength = mix(1.0, 0.22, puddleMask) * (1.0 - isLakeBed * 0.35);
      vec2 nForest = (texture2D(uForestNormal, uvMid * 1.15).xy * 2.0 - 1.0) * ((wForest + wGravel * 0.80) * nStrength);

      // Tactile procedural micro-detail normals for rich alpine meadow grass & wet glacial pebbles!
      float nearDetailFade = 1.0 - smoothstep(55.0, 145.0, length(wp - cameraPosition));
      vec2 grassMicroN = microTerrainBump(wp.xz * 9.5) * 0.34 * wGrass * nearDetailFade * nStrength;
      vec2 pebbleMicroN = microTerrainBump(wp.xz * 13.5 + vec2(4.1, 2.7)) * 0.38 * wGravel * nearDetailFade * nStrength;
      vec2 nGrass = ((texture2D(uGrassNormal, uvMid * 1.15).xy * 2.0 - 1.0) * 0.68 * (1.0 - uDistantMode) + grassMicroN) * (wGrass * nStrength) + pebbleMicroN;

      // Crisp wind-carved Sastrugi + true snow_02 normal map (kills marshmallow smooth snow on Frostspire Summit!)
      float snowNScale = uDistantMode > 0.5 ? 0.095 : 0.36;
      vec2 snowWindNuv = wp.xz * snowNScale + vec2(wp.z * 0.14, -wp.x * 0.09);
      vec2 snowN1 = texture2D(uSnowNormal, snowWindNuv).xy * 2.0 - 1.0;
      vec2 snowN2 = texture2D(uSnowNormal, wp.xz * snowNScale * 2.6 + vec2(0.41, 0.63)).xy * 2.0 - 1.0;
      vec2 sastrugiBump = microTerrainBump(vec2(wp.x * 1.8 + wp.z * 0.75, wp.z * 0.72 - wp.x * 0.35)) * 0.42 * wSnow * nearDetailFade * (1.0 - uDistantMode);
      vec2 nSnow = ((snowN1 * 0.85 + snowN2 * 0.55) * (wSnow * 0.92 * nStrength) + sastrugiBump);

      vec2 flatN = nForest + nGrass + nSnow;

      // Ben Golus Whiteout Triplanar Rock Normal (zero stretching on steep alpine cliffs & distant granite!)
      vec3 rockPerturbedN = wn;
      if (wRock > 0.01) {
        vec3 tnx = texture2D(uRockNormal, wp.zy * rockScale).xyz * 2.0 - 1.0;
        vec3 tny = texture2D(uRockNormal, wp.xz * rockScale).xyz * 2.0 - 1.0;
        vec3 tnz = texture2D(uRockNormal, wp.xy * rockScale).xyz * 2.0 - 1.0;
        float rns = (uDistantMode > 0.5 ? 1.15 : 1.05) * (1.0 - puddleMask * 0.85);
        tnx.xy *= rns;
        tny.xy *= rns;
        tnz.xy *= rns;
        vec3 wnx = vec3(tnx.xy + wn.zy, abs(tnx.z) * wn.x);
        vec3 wny = vec3(tny.xy + wn.xz, abs(tny.z) * wn.y);
        vec3 wnz = vec3(tnz.xy + wn.xy, abs(tnz.z) * wn.z);
        vec3 triN = normalize(wnx.zyx * triWeights.x + wny.xzy * triWeights.y + wnz.xyz * triWeights.z);
        rockPerturbedN = normalize(mix(wn, triN, clamp(wRock * 1.22, 0.0, 1.0)));
      }

      // Combine world normal + flat biome detail normal + animated raindrop puddle ripples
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
        // Sample bound aoMap directly in world-space + combine with baked horizon AO & packed biome AO!
        float rockSampledAo = texture2D(aoMap, wp.xz * rockScale).r;
        float packedBiomeAo = dot(aoRough.rgb, vec3(wRock, wGravel, wForest));
        float scannedAo = mix(packedBiomeAo, rockSampledAo, clamp(wRock, 0.0, 1.0));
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
      if (wSnow > 0.05 && nightAmt < 0.85) {
        float snowDayVis = wSnow * (1.0 - nightAmt);
        reflectedLight.indirectDiffuse += vec3(0.045, 0.075, 0.13) * snowDayVis * clamp(uSunIntensity * 0.40, 0.12, 1.0);
        reflectedLight.directDiffuse = mix(reflectedLight.directDiffuse, vec3(dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114))) * vec3(0.97, 0.99, 1.04), wSnow * 0.30);

        // WARM GOLDEN ALPENGLOW: low-angle sunset kisses high jagged alpine snow ridges in molten rose-amber!
        if (uAlpenglowFactor > 0.01 && wp.y > 22.0) {
          vec3 sDir = normalize(uSunDir + vec3(0.0001, 0.0001, 0.0001));
          float sunFacing = max(dot(wn, sDir), 0.0);
          float alpenElev = smoothstep(22.0, 82.0, wp.y);
          float alpenMask = uAlpenglowFactor * alpenElev * (wSnow * 0.88 + wRock * 0.25) * (0.25 + 0.75 * pow(sunFacing, 0.85));
          vec3 moltenAlpenglow = mix(vec3(1.35, 0.62, 0.34), vec3(1.58, 0.88, 0.48), sunFacing);
          reflectedLight.directDiffuse += moltenAlpenglow * alpenMask * (0.65 + 0.85 * uDistantMode);
          // Deep cool cobalt-indigo shadow on opposite shaded granite faces for sculpted mountain drama!
          float shadowFace = (1.0 - sunFacing) * alpenElev * uAlpenglowFactor * 0.42;
          reflectedLight.indirectDiffuse *= (1.0 - shadowFace * 0.55);
          reflectedLight.indirectDiffuse += vec3(0.04, 0.07, 0.16) * shadowFace;
        }
      }

      // CRITICAL NIGHT BUG FIX: Clamp distant alpine peaks cleanly to authentic deep midnight indigo-blue [0.02, 0.035, 0.075]!
      if (nightAmt > 0.05) {
        vec3 nightAlpineIndigo = mix(vec3(0.015, 0.028, 0.064), vec3(0.032, 0.052, 0.102), wSnow * 0.45);
        float directLuma = dot(reflectedLight.directDiffuse, vec3(0.299, 0.587, 0.114));
        // Keep only delicate cool silver-blue moonlight rim on moonlit distant ridges
        vec3 moonRim = vec3(0.022, 0.036, 0.068) * clamp(directLuma, 0.0, 0.35);
        if (uDistantMode > 0.5) {
          reflectedLight.directDiffuse   = mix(reflectedLight.directDiffuse, moonRim, nightAmt * 0.95);
          reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, nightAlpineIndigo * 0.78, nightAmt * 0.96);
          reflectedLight.directSpecular *= (1.0 - nightAmt * 0.88);
          reflectedLight.indirectSpecular *= (1.0 - nightAmt * 0.85);
        } else {
          // Main valley at night: rich dark moonlit indigo-slate forest/meadow (never washed-out daylight!)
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
        // Physically-stratified alpine aerial perspective: CRISP sunlit/shadowed distant peaks by day,
        // brooding cold steel-slate in rain/storm, deep velvet indigo at night!
        vec3 toFrag = vTerrainWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 viewDirWorld = toFrag / max(dist, 0.0001);

        float isStormy = clamp(uRainIntensity * 1.4 + (uFogDensity > 0.008 ? 0.55 : 0.0), 0.0, 1.0);
        float baseFog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        // Height-stratified valley mist hugs Mirrorwater Tarn & low hollows, clearing sharply above y=16m so peaks stay crisp!
        float hFrag = max(0.0, vTerrainWorldPos.y - uLakeLevel);
        float hCam  = max(0.0, cameraPosition.y - uLakeLevel);
        float hAvg  = (hFrag + hCam) * 0.5;
        float heightFactor = exp(-hAvg * 0.085) * mix(1.0, 0.25, smoothstep(12.0, 46.0, vTerrainWorldPos.y) * (1.0 - isStormy * 0.65));
        float mistFog = 1.0 - exp(-uValleyMistDensity * heightFactor * dist * 0.0034);

        // Drastically reduced hazy wash on Tier 1 & Tier 2 peaks (keeps crisp snow ridges & shadowed granite faces!)
        // Stronger Rayleigh aerial perspective reserved strictly for distant Tier 3 horizon (420..850m)!
        float distAerial = smoothstep(260.0, 840.0, dist);
        float rayleighLift = (1.0 - uUnderwater) * distAerial * mix(0.22, 0.44, uDistantMode);

        float totalFog = clamp(max(baseFog, mistFog), 0.0, 1.0);

        // Mie sun-inscatter warm glow ONLY by clear day (NEVER in rain/storm, NEVER at night!)
        float sunAmt = max(dot(viewDirWorld, normalize(uSunDir + vec3(0.0001, 0.0001, 0.0001))), 0.0);
        float dayMieMask = (1.0 - nightAmt) * (1.0 - isStormy * 0.95);
        float mieGlow = (pow(sunAmt, 6.0) * 0.32 + pow(sunAmt, 22.0) * 0.30) * dayMieMask;
        vec3 baseAerial = mix(uFogColor, uAerialColor, distAerial * (1.0 - uUnderwater));

        // Storm/Rain cold steel-slate override so distant storm mountains NEVER appear pink or lavender!
        if (isStormy > 0.25 && uUnderwater < 0.5) {
          vec3 stormSteelFog = mix(vec3(0.115, 0.148, 0.190), vec3(0.068, 0.094, 0.132), isStormy);
          baseAerial = mix(baseAerial, stormSteelFog, clamp(isStormy * 1.15, 0.0, 0.96));
        }

        vec3 aerialColor = mix(baseAerial, uSunFogColor, mieGlow * (1.0 - uUnderwater));

        if (nightAmt > 0.05) {
          vec3 nightAerial = mix(vec3(0.013, 0.025, 0.060), vec3(0.021, 0.037, 0.080), distAerial);
          float moonAmt = max(dot(viewDirWorld, normalize(uSunDir + vec3(0.0001, 0.0001, 0.0001))), 0.0);
          aerialColor = mix(aerialColor, nightAerial + vec3(0.012, 0.020, 0.038) * pow(moonAmt, 8.0), nightAmt);
          totalFog = clamp(max(totalFog, distAerial * mix(0.42, 0.68, uDistantMode)), 0.0, 0.94);
        } else {
          // Crisp alpine daytime visibility: distant jagged Dolomites stand tall & sharp!
          float peakCrispGuard = mix(1.0, 0.72, smoothstep(45.0, 140.0, vTerrainWorldPos.y) * (1.0 - isStormy * 0.6));
          totalFog = clamp(max(totalFog * peakCrispGuard, rayleighLift * (0.55 + 0.35 * baseFog)), 0.0, 0.86);
        }

        if (uUnderwater > 0.5) {
          float uwFog = 1.0 - exp(-0.068 * dist);
          aerialColor = mix(uLakeColor * 1.35, uLakeColor * 0.55, smoothstep(0.0, 22.0, dist));
          totalFog = clamp(uwFog, 0.0, 0.98);
        }

        gl_FragColor.rgb = mix(gl_FragColor.rgb, aerialColor, totalFog);

        // Final ironclad night ceiling on distant alpine peaks so they NEVER glow beige at 21:48!
        if (nightAmt > 0.25 && uDistantMode > 0.5 && uUnderwater < 0.5) {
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
