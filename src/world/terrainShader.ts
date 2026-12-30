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
  uDetailCaustics: { value: THREE.Texture };
  uWetness: { value: number };
  uRainIntensity: { value: number };
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uSunFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uValleyMistDensity: { value: number };
  uLakeLevel: { value: number };
  uUnderwater: { value: number };
  uLakeColor: { value: THREE.Color };
  uDistantMode: { value: number };
}

export interface HeightFogSharedUniforms {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uSunFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uValleyMistDensity: { value: number };
  uLakeLevel: { value: number };
  uUnderwater: { value: number };
  uLakeColor: { value: THREE.Color };
}

export function createSharedHeightFogUniforms(lakeLevel = 0): HeightFogSharedUniforms {
  return {
    uSunDir: { value: new THREE.Vector3(0.45, 0.65, -0.6).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.92, 0.8) },
    uFogColor: { value: new THREE.Color(0.68, 0.78, 0.86) },
    uSunFogColor: { value: new THREE.Color(0.95, 0.86, 0.72) },
    uFogDensity: { value: 0.0032 },
    uValleyMistDensity: { value: 0.0055 },
    uLakeLevel: { value: lakeLevel },
    uUnderwater: { value: 0 },
    uLakeColor: { value: new THREE.Color(0.04, 0.22, 0.25) },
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

/**
 * Combines detail noise (R, G) and underwater caustics (B, A) into one tileable RGBA DataTexture
 * to stay comfortably below WebGL2 MAX_TEXTURE_IMAGE_UNITS (16) with zero visual compromise.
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
  const sampleTex = (tex: THREE.Texture | null | undefined): Uint8ClampedArray | null => {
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
  };

  const dSrc = sampleTex(detailNoise);
  const cSrc = sampleTex(caustics);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const u = x / size;
      const v = y / size;
      // Smooth tileable fallback noise & caustic web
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
 * via onBeforeCompile (strictly <= 12 fragment texture units so it compiles cleanly on ALL GPUs):
 * - Triplanar granite rock albedo & Whiteout normal mapping (zero stretching on steep cliffs)
 * - Multi-biome seamless blending (dark mossy pine-needle forest floor, lush alpine meadow grass
 *   with macro color variation to prevent tiling, wet dark lakeshore pebbles/mud near LAKE_LEVEL,
 *   fractured granite cliffs with upward moss tint, glistening alpine snowline)
 * - Dynamic wetness & rain puddle shader uniforms (uWetness, uRainIntensity, uTime, uSunDir):
 *   darkens soil/rock in rain, drops roughness for wet specular sheen, forms animated
 *   raindrop-rippled puddles in flat spots!
 * - Underwater glacial caustics & height-stratified valley mist aerial perspective.
 */
export function createTerrainMaterial(
  assets: LoadedAssets,
  options: TerrainMaterialOptions = {}
): CreatedTerrainMaterial {
  const isDistant = options.isDistant ?? false;
  const lakeLevel = options.lakeLevel ?? 0;
  const fog = options.sharedFog ?? createSharedHeightFogUniforms(lakeLevel);
  const t = assets?.terrain;

  const uniforms: TerrainShaderUniforms = {
    uGrassAlbedo: { value: t?.grass?.albedo ?? FALLBACK_ALBEDO },
    uForestAlbedo: { value: t?.forest?.albedo ?? FALLBACK_ALBEDO },
    uGravelAlbedo: { value: t?.gravel?.albedo ?? FALLBACK_ALBEDO },
    uRockAlbedo: { value: t?.rock?.albedo ?? FALLBACK_ALBEDO },
    uSnowAlbedo: { value: t?.snow?.albedo ?? FALLBACK_ALBEDO },
    uRockNormal: { value: t?.rock?.normal ?? FALLBACK_NORMAL },
    uGrassNormal: { value: t?.grass?.normal ?? FALLBACK_NORMAL },
    uForestNormal: { value: t?.forest?.normal ?? FALLBACK_NORMAL },
    uDetailCaustics: { value: createPackedDetailCausticsTexture(assets?.detailNoise, assets?.caustics) },
    uWetness: { value: 0.0 },
    uRainIntensity: { value: 0.0 },
    uTime: { value: 0.0 },
    uSunDir: fog.uSunDir,
    uSunColor: fog.uSunColor,
    uFogColor: fog.uFogColor,
    uSunFogColor: fog.uSunFogColor,
    uFogDensity: fog.uFogDensity,
    uValleyMistDensity: fog.uValleyMistDensity,
    uLakeLevel: fog.uLakeLevel,
    uUnderwater: fog.uUnderwater,
    uLakeColor: fog.uLakeColor,
    uDistantMode: { value: isDistant ? 1.0 : 0.0 },
  };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.88,
    metalness: 0.02,
    vertexColors: false,
    fog: true,
    envMapIntensity: 0.72,
  });

  material.customProgramCacheKey = () => `mistwild-terrain-shader-v4-${isDistant ? 'dist' : 'main'}`;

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
      uniform sampler2D uDetailCaustics;

      uniform float uWetness;
      uniform float uRainIntensity;
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      uniform vec3 uFogColor;
      uniform vec3 uSunFogColor;
      uniform float uFogDensity;
      uniform float uValleyMistDensity;
      uniform float uLakeLevel;
      uniform float uUnderwater;
      uniform vec3 uLakeColor;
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

      // Unpack baked biome weights and terrain metadata
      float wForest = vBiomeWeights.x;
      float wGrass  = vBiomeWeights.y;
      float wRock   = vBiomeWeights.z;
      float wGravel = vBiomeWeights.w;
      float wSnow   = vTerrainMeta.x;
      float bakedAO = vTerrainMeta.y;
      float moisture = vTerrainMeta.z;
      float shoreDist = vTerrainMeta.w;

      // Organic breakup noise for natural biome transition edges & anti-tiling (R, G of packed texture)
      float macroNoise = tFbm(wp.xz * 0.028);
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
      float snowMask = smoothstep(0.08, 0.72, wSnow + (macroNoise - 0.5) * 0.28 + (mesoNoise - 0.5) * 0.14);

      // Keep steep vertical cliffs free of flat biome smear; boost rock cleanly
      float cliffBoost = (1.0 - smoothstep(0.56, 0.80, wn.y)) * (1.0 - snowMask * smoothstep(0.74, 0.92, wn.y));
      bw.z = clamp(bw.z + cliffBoost * 0.85, 0.0, 1.0);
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
      vec2 uvWarp = (vec2(mesoNoise, fineNoise) - 0.5) * 0.28;
      vec2 uvMacro = wp.xz * 0.095 + uvWarp * 0.35;
      vec2 uvMid   = wp.xz * 0.28 + uvWarp * 0.55;
      vec2 uvFine  = wp.xz * 0.62 - uvWarp * 0.4;

      // Grass: dual-scale macro + detail with lush alpine hue/brightness variation
      vec3 grassA1 = texture2D(uGrassAlbedo, uvMid).rgb;
      vec3 grassA2 = texture2D(uGrassAlbedo, uvMacro * 0.43 + vec2(0.37, 0.19)).rgb;
      vec3 grassAlbedo = mix(grassA1, grassA2, 0.48);
      // Lush alpine emerald vs sun-warmed olive-gold meadow variation
      vec3 alpineEmerald = vec3(0.84, 1.06, 0.78);
      vec3 sunlitOlive   = vec3(1.14, 1.04, 0.74);
      vec3 meadowTint    = mix(alpineEmerald, sunlitOlive, smoothstep(0.32, 0.72, macroNoise));
      float grassPatch   = mix(0.84, 1.14, mesoNoise);
      grassAlbedo *= meadowTint * grassPatch;

      // Forest floor: rich dark mossy pine needles, dappled earth & warm humus
      vec3 forestA1 = texture2D(uForestAlbedo, uvMid * 1.18).rgb;
      vec3 forestA2 = texture2D(uForestAlbedo, uvMacro * 0.62 + vec2(0.11, 0.63)).rgb;
      vec3 forestAlbedo = mix(forestA1, forestA2, 0.44);
      forestAlbedo *= mix(vec3(0.68, 0.72, 0.62), vec3(0.94, 0.92, 0.80), macroNoise);

      // Lakeshore & creek gravel pebbles / wet dark mud near LAKE_LEVEL
      vec3 gravelA1 = texture2D(uGravelAlbedo, uvFine * 1.05).rgb;
      vec3 gravelA2 = texture2D(uGravelAlbedo, uvMid * 0.55 + vec2(0.51, 0.27)).rgb;
      vec3 gravelAlbedo = mix(gravelA1, gravelA2, 0.42);
      // Wet shoreline tide-line darkening & richness right at Mirrorwater Tarn shore
      float shoreWetBand = (1.0 - smoothstep(0.05, 1.55, abs(wp.y - uLakeLevel))) * (1.0 - smoothstep(2.5, 8.5, max(shoreDist, 0.0)));
      float lapPulse = 0.5 + 0.5 * sin(uTime * 1.4 + wp.x * 0.45 + wp.z * 0.38);
      float activeWetShore = clamp(shoreWetBand * (0.72 + 0.28 * lapPulse), 0.0, 1.0);
      gravelAlbedo = mix(gravelAlbedo, gravelAlbedo * vec3(0.42, 0.44, 0.40), activeWetShore);

      // Triplanar fractured granite rock (zero stretching on steep alpine cliffs!)
      float rockScale = uDistantMode > 0.5 ? 0.036 : 0.145;
      vec3 triWeights = pow(abs(wn), vec3(4.0));
      triWeights /= max(triWeights.x + triWeights.y + triWeights.z, 0.0001);
      vec3 rockAlbedoX = texture2D(uRockAlbedo, wp.zy * rockScale + uvWarp * 0.2).rgb;
      vec3 rockAlbedoY = texture2D(uRockAlbedo, wp.xz * rockScale + uvWarp * 0.2).rgb;
      vec3 rockAlbedoZ = texture2D(uRockAlbedo, wp.xy * rockScale + uvWarp * 0.2).rgb;
      vec3 rawRock = rockAlbedoX * triWeights.x + rockAlbedoY * triWeights.y + rockAlbedoZ * triWeights.z;
      // Desaturate warm brown scan into crisp cool alpine granite grey-slate with natural mineral strata
      float rockLuma = dot(rawRock, vec3(0.299, 0.587, 0.114));
      vec3 coolGranite = mix(rawRock, vec3(rockLuma * 0.96, rockLuma * 1.01, rockLuma * 1.09), 0.58);
      vec3 rockAlbedo = mix(coolGranite, vec3(0.28, 0.31, 0.35) * (0.75 + rockLuma * 0.9), 0.22);
      float strata = 0.88 + 0.16 * sin(wp.y * 1.15 + macroNoise * 5.0);
      rockAlbedo *= vec3(0.94, 0.98, 1.05) * strata;
      // Upward-facing moss & lichen tint on gentler granite ledges below snowline
      float rockMoss = smoothstep(0.52, 0.88, wn.y) * (1.0 - smoothstep(18.0, 26.0, wp.y)) * smoothstep(0.32, 0.68, macroNoise + moisture * 0.25);
      vec3 ledgeMossColor = mix(vec3(0.11, 0.19, 0.08), vec3(0.19, 0.26, 0.11), mesoNoise);
      rockAlbedo = mix(rockAlbedo, ledgeMossColor, rockMoss * 0.62);

      // Glistening alpine snowline (bright cool-white with subtle blue AO crevices & wind drift)
      float snowScale = uDistantMode > 0.5 ? 0.055 : 0.19;
      vec3 snowA1 = texture2D(uSnowAlbedo, wp.xz * snowScale).rgb;
      vec3 snowA2 = texture2D(uSnowAlbedo, wp.xz * snowScale * 0.32 + vec2(0.29, 0.71)).rgb;
      vec3 snowAlbedo = mix(snowA1, snowA2, 0.45);
      snowAlbedo = mix(snowAlbedo, vec3(0.95, 0.97, 1.0), 0.48);
      snowAlbedo *= mix(vec3(0.76, 0.85, 0.96), vec3(1.04, 1.03, 1.01), bakedAO);

      // Blend all 5 biomes
      vec3 albedo =
        forestAlbedo * wForest +
        grassAlbedo  * wGrass  +
        gravelAlbedo * wGravel +
        rockAlbedo   * wRock   +
        snowAlbedo   * wSnow;

      // Dynamic rain & surface wetness darkening (porous PBR darkening + lake-shore moisture)
      float localWetness = clamp(max(uWetness * (0.72 + 0.35 * moisture), activeWetShore), 0.0, 1.0);
      float porousFactor = (1.0 - wSnow * 0.78);
      float wetDarken = localWetness * porousFactor;
      albedo = mix(albedo, pow(max(albedo, vec3(0.001)), vec3(1.48)), wetDarken * 0.85);

      // Procedural rain puddle mask in flat depressions on soil/gravel/meadow/trails
      float puddleCandidate = tFbm(wp.xz * 0.19 + vec2(3.7, 1.9)) * 0.65 + tFbm(wp.xz * 0.47) * 0.35;
      float flatArea = smoothstep(0.87, 0.965, wn.y);
      float groundSuit = clamp(wGravel * 1.15 + wForest * 0.85 + wGrass * 0.75 + wRock * 0.22, 0.0, 1.0) * (1.0 - wSnow);
      float waterAboveLake = smoothstep(uLakeLevel + 0.15, uLakeLevel + 0.9, wp.y);
      float puddleMask = smoothstep(0.46, 0.64, puddleCandidate) * flatArea * groundSuit * waterAboveLake
                       * smoothstep(0.32, 0.78, max(uWetness, uRainIntensity * 1.05));
      puddleMask *= (1.0 - uDistantMode);

      // Deep wet puddle bed tint
      albedo = mix(albedo, albedo * 0.42, puddleMask * 0.88);

      // Subtle underwater glacial tint & dancing sunlit caustics below LAKE_LEVEL (B, A of packed texture)
      float underLakeDepth = max(0.0, uLakeLevel - wp.y);
      float isLakeBed = smoothstep(0.02, 0.25, underLakeDepth) * (1.0 - smoothstep(0.5, 4.5, max(shoreDist, 0.0)));
      if (isLakeBed > 0.005) {
        vec2 cUv1 = wp.xz * 0.13 + vec2(uTime * 0.045, uTime * 0.032);
        vec2 cUv2 = wp.xz * 0.17 - vec2(uTime * 0.038, -uTime * 0.041);
        vec2 c1 = texture2D(uDetailCaustics, cUv1).ba;
        vec2 c2 = texture2D(uDetailCaustics, cUv2).ba;
        float caustic = pow(clamp(min(c1.x, c2.y) * 1.45, 0.0, 1.0), 1.35);
        float causticFade = exp(-underLakeDepth * 0.32) * (0.25 + 0.75 * smoothstep(-0.05, 0.25, uSunDir.y));
        albedo *= mix(vec3(1.0), vec3(0.45, 0.88, 0.84), smoothstep(0.0, 3.8, underLakeDepth) * isLakeBed);
        albedo += uSunColor * caustic * causticFade * isLakeBed * 0.55;
      }

      diffuseColor.rgb = albedo;
      `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
      #include <roughnessmap_fragment>

      // Physically calibrated biome PBR roughness modulated by micro-grain & luminance crevices
      float lumaA = dot(albedo, vec3(0.299, 0.587, 0.114));
      float rForest = clamp(0.91 - fineNoise * 0.14 + (0.35 - lumaA) * 0.15, 0.65, 0.98);
      float rGrass  = clamp(0.88 - mesoNoise * 0.14 + (0.42 - lumaA) * 0.16, 0.62, 0.97);
      float rGravel = clamp(0.78 - fineNoise * 0.18 + (0.38 - lumaA) * 0.22, 0.44, 0.94);
      float rRock   = clamp(0.82 - fineNoise * 0.16 + (0.45 - lumaA) * 0.22, 0.46, 0.96);
      float rSnow   = clamp(0.66 - fineNoise * 0.24, 0.28, 0.88);

      float terrainRough = rForest * wForest + rGrass * wGrass + rGravel * wGravel + rRock * wRock + rSnow * wSnow;
      terrainRough = clamp(terrainRough, 0.22, 0.98);

      // Wet specular sheen: porous ground drops roughness noticeably when wet
      float specWet = clamp(max(uWetness * (0.78 + 0.25 * moisture), activeWetShore), 0.0, 1.0) * (1.0 - wSnow * 0.65);
      terrainRough = mix(terrainRough, 0.16, specWet * 0.82);

      // Subtle icy snow glint variation
      float snowSparkle = smoothstep(0.72, 0.92, fineNoise) * wSnow * (1.0 - uWetness * 0.5);
      terrainRough = mix(terrainRough, 0.20, snowSparkle * 0.45);

      // Mirror-smooth rain puddles!
      terrainRough = mix(terrainRough, 0.035, puddleMask * 0.96);

      // Underwater lakebed has smooth refractive sheen
      terrainRough = mix(terrainRough, 0.25, isLakeBed * 0.7);

      roughnessFactor = terrainRough;
      `
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
      #include <normal_fragment_maps>

      // World-space normal perturbation for flat biomes (only 3 normal samplers!)
      float nStrength = mix(0.85, 0.25, puddleMask) * (1.0 - isLakeBed * 0.4);
      vec2 nForest = (texture2D(uForestNormal, uvMid * 1.18).xy * 2.0 - 1.0) * ((wForest + wGravel * 0.85) * nStrength);
      vec2 nGrass  = (texture2D(uGrassNormal,  uvMid).xy * 2.0 - 1.0)       * (wGrass  * nStrength);
      vec2 nSnow   = (texture2D(uGrassNormal,  wp.xz * (uDistantMode > 0.5 ? 0.05 : 0.19)).xy * 2.0 - 1.0) * (wSnow * 0.45 * nStrength);
      vec2 flatN = nForest + nGrass + nSnow;

      // Ben Golus Whiteout Triplanar Rock Normal (zero stretching on steep cliffs!)
      vec3 rockPerturbedN = wn;
      if (wRock > 0.01) {
        vec3 tnx = texture2D(uRockNormal, wp.zy * rockScale).xyz * 2.0 - 1.0;
        vec3 tny = texture2D(uRockNormal, wp.xz * rockScale).xyz * 2.0 - 1.0;
        vec3 tnz = texture2D(uRockNormal, wp.xy * rockScale).xyz * 2.0 - 1.0;
        float rns = 0.95 * (1.0 - puddleMask * 0.85);
        tnx.xy *= rns;
        tny.xy *= rns;
        tnz.xy *= rns;
        vec3 wnx = vec3(tnx.xy + wn.zy, abs(tnx.z) * wn.x);
        vec3 wny = vec3(tny.xy + wn.xz, abs(tny.z) * wn.y);
        vec3 wnz = vec3(tnz.xy + wn.xy, abs(tnz.z) * wn.z);
        vec3 triN = normalize(wnx.zyx * triWeights.x + wny.xzy * triWeights.y + wnz.xyz * triWeights.z);
        rockPerturbedN = normalize(mix(wn, triN, clamp(wRock * 1.15, 0.0, 1.0)));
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
      #include <aomap_fragment>

      // Baked horizon ambient occlusion (enhanced gently in crevices, softened in mirror puddles)
      float ao = clamp(bakedAO, 0.18, 1.0);
      ao = mix(ao, 1.0, puddleMask * 0.45);
      float aoPow = pow(ao, 1.25);
      reflectedLight.indirectDiffuse *= aoPow;
      reflectedLight.directDiffuse  *= mix(0.76, 1.0, ao);
      reflectedLight.indirectSpecular *= mix(0.45, 1.0, ao);
      reflectedLight.directSpecular  *= mix(0.68, 1.0, ao);
      `
      )
      .replace(
        '#include <fog_fragment>',
        /* glsl */ `
      #ifdef USE_FOG
        // Physically-inspired exponential height fog + sun-inscattered aerial perspective
        vec3 toFrag = vTerrainWorldPos - cameraPosition;
        float dist = length(toFrag);
        vec3 viewDirWorld = toFrag / max(dist, 0.0001);

        float baseFog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
        // Height-stratified valley mist hugging Mirrorwater Tarn & alpine hollows (thins cleanly above y=32m!)
        float hFrag = max(0.0, vTerrainWorldPos.y - uLakeLevel);
        float hCam  = max(0.0, cameraPosition.y - uLakeLevel);
        float hAvg  = (hFrag + hCam) * 0.5;
        float heightFactor = exp(-hAvg * 0.065);
        float mistFog = 1.0 - exp(-uValleyMistDensity * heightFactor * dist * 0.0045);

        float totalFog = clamp(max(baseFog, mistFog), 0.0, 1.0);

        // Mie sun-inscatter warm glow when looking near the sun direction
        float sunAmt = max(dot(viewDirWorld, normalize(uSunDir)), 0.0);
        float mieGlow = pow(sunAmt, 6.0) * 0.55 + pow(sunAmt, 28.0) * 0.45;
        vec3 aerialColor = mix(uFogColor, uSunFogColor, mieGlow * (1.0 - uUnderwater));

        if (uUnderwater > 0.5) {
          float uwFog = 1.0 - exp(-0.068 * dist);
          aerialColor = mix(uLakeColor * 1.35, uLakeColor * 0.55, smoothstep(0.0, 22.0, dist));
          totalFog = clamp(uwFog, 0.0, 0.98);
        }

        gl_FragColor.rgb = mix(gl_FragColor.rgb, aerialColor, totalFog);
      #endif
        `
      );
  };

  return { material, uniforms };
}
