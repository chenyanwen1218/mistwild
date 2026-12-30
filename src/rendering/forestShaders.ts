import * as THREE from 'three';

export interface ForestShaderUniforms {
  uTime: { value: number };
  uWindSpeed: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSunIntensity: { value: number };
  uWetness: { value: number };
  uSnowLineY: { value: number };
  uSnowAmount: { value: number };
  uAmbientBoost: { value: number };
  uNightFactor: { value: number };
  uPlayerPos: { value: THREE.Vector3 };
}

export function createForestShaderUniforms(): ForestShaderUniforms {
  return {
    uTime: { value: 0 },
    uWindSpeed: { value: 0.25 },
    uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.94, 0.84) },
    uSunIntensity: { value: 2.4 },
    uWetness: { value: 0.0 },
    uSnowLineY: { value: 22.5 },
    uSnowAmount: { value: 0.5 },
    uAmbientBoost: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uPlayerPos: { value: new THREE.Vector3(-14, 6.5, 38) },
  };
}

/**
 * Generates a razor-crisp, feathery botanical alpine conifer needle-spray alpha-cutout texture (1024x1024).
 * Kept exported for compatibility & fallback when TextureLibrary foliage assets are absent.
 */
export function createConiferNeedleTexture(
  species: 'spruce' | 'pine' | 'fir'
): { albedo: THREE.CanvasTexture; normal: THREE.CanvasTexture; roughness: THREE.Texture } {
  const size = 1024;
  const palette =
    species === 'pine'
      ? { deep: [22, 44, 28], mid: [46, 82, 44], tip: [98, 128, 70], twig: [86, 56, 40] }
      : species === 'fir'
      ? { deep: [18, 42, 30], mid: [40, 76, 54], tip: [86, 128, 90], twig: [68, 52, 42] }
      : { deep: [18, 38, 23], mid: [38, 70, 41], tip: [84, 120, 63], twig: [76, 56, 42] };

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = size;
  heightCanvas.height = size;
  const hctx = heightCanvas.getContext('2d')!;
  hctx.fillStyle = '#000000';
  hctx.fillRect(0, 0, size, size);

  let seed = species === 'pine' ? 61307 : species === 'fir' ? 94117 : 31913;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const drawTwig = (x1: number, y1: number, x2: number, y2: number, w: number, shade: number) => {
    ctx.strokeStyle = `rgb(${Math.floor(palette.twig[0] * shade)}, ${Math.floor(palette.twig[1] * shade)}, ${Math.floor(palette.twig[2] * shade)})`;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const hv = Math.floor(155 * shade);
    hctx.strokeStyle = `rgb(${hv},${hv},${hv})`;
    hctx.lineWidth = Math.max(1.5, w);
    hctx.beginPath();
    hctx.moveTo(x1, y1);
    hctx.lineTo(x2, y2);
    hctx.stroke();
  };

  const drawFeatherySpray = (
    sx: number,
    sy: number,
    angle: number,
    length: number,
    spread: number,
    density: number,
    brightness: number,
    needleLenBase: number
  ) => {
    for (let i = 0; i < density; i++) {
      const t = (i + 0.5) / density;
      const px = sx + Math.cos(angle) * length * t;
      const py = sy + Math.sin(angle) * length * t;
      const needlesPerStep = 4;
      for (let n = 0; n < needlesPerStep; n++) {
        const side = n % 2 === 0 ? -1 : 1;
        const fanAngle = angle + side * (spread * (0.4 + rand() * 0.6)) + (rand() - 0.5) * 0.26;
        const taper = Math.sin(t * Math.PI * 0.86 + 0.18);
        const nLen = needleLenBase * (0.62 + taper * 0.6) * (0.72 + rand() * 0.5);
        const nx = px + Math.cos(fanAngle) * nLen;
        const ny = py + Math.sin(fanAngle) * nLen;
        if (nx < 6 || nx > size - 6 || ny < 6 || ny > size - 6) continue;

        const lum = Math.max(0, Math.min(1, brightness * (0.65 + t * 0.44) + (rand() - 0.5) * 0.26));
        const r = Math.round(palette.deep[0] + (palette.tip[0] - palette.deep[0]) * lum);
        const g = Math.round(palette.deep[1] + (palette.tip[1] - palette.deep[1]) * lum);
        const b = Math.round(palette.deep[2] + (palette.tip[2] - palette.deep[2]) * lum);

        ctx.strokeStyle = `rgb(${r},${g},${b})`;
        ctx.lineWidth = 1.25 + rand() * 0.85;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(nx, ny);
        ctx.stroke();

        const hVal = Math.floor(130 + lum * 115);
        hctx.strokeStyle = `rgb(${hVal},${hVal},${hVal})`;
        hctx.lineWidth = 2.0;
        hctx.beginPath();
        hctx.moveTo(px, py);
        hctx.lineTo(nx, ny);
        hctx.stroke();
      }
    }
  };

  const baseX = size * 0.5;
  const baseY = size * 0.96;
  const tipY = size * 0.05;
  drawTwig(baseX, baseY, baseX, tipY, species === 'pine' ? 9 : 6.5, 0.95);

  const tiers = species === 'pine' ? 12 : 17;
  const needleBase = species === 'pine' ? 52 : 38;
  for (let i = 0; i < tiers; i++) {
    const t = (i + 0.6) / (tiers + 0.4);
    const sy = baseY - 26 - t * (baseY - tipY - 46);
    const env = Math.sin(Math.pow(t, 0.6) * Math.PI * 0.96);
    const sideLen = Math.max(46, (species === 'pine' ? 365 : 405) * env * (0.85 + rand() * 0.22));

    for (let s = -1; s <= 1; s += 2) {
      const ang = -Math.PI * 0.5 + s * (0.92 + (1 - t) * 0.28 + (rand() - 0.5) * 0.14);
      const ex = Math.max(24, Math.min(size - 24, baseX + Math.cos(ang) * sideLen));
      const ey = Math.max(20, Math.min(size - 20, sy + Math.sin(ang) * sideLen * 0.78));
      drawTwig(baseX, sy, ex, ey, Math.max(1.8, 4.4 * (1 - t * 0.55)), 0.92);
      const actualAng = Math.atan2(ey - sy, ex - baseX);
      const actualLen = Math.hypot(ex - baseX, ey - sy);
      drawFeatherySpray(baseX, sy, actualAng, actualLen, 0.95, Math.max(12, Math.floor(actualLen / 6)), 0.58 + t * 0.34, needleBase);
    }
    drawFeatherySpray(baseX, sy, -Math.PI * 0.5, 54, 0.9, 16, 0.88, needleBase * 0.9);
  }

  // Subtle 6px border feather
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  const hImg = hctx.getImageData(0, 0, size, size);
  const hd = hImg.data;
  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nctx = normCanvas.getContext('2d')!;
  const nImg = nctx.createImageData(size, size);
  const nd = nImg.data;
  const roughData = new Uint8Array(size * size * 4);
  const strength = 2.4;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = Math.min(x, size - 1 - x, y, size - 1 - y);
      const idx = y * size + x;
      const p4 = idx * 4;
      if (edge < 6) d[p4 + 3] = Math.floor(d[p4 + 3] * (edge / 6));

      const hL = hd[(y * size + Math.max(0, x - 1)) * 4] / 255;
      const hR = hd[(y * size + Math.min(size - 1, x + 1)) * 4] / 255;
      const hU = hd[(Math.max(0, y - 1) * size + x) * 4] / 255;
      const hD = hd[(Math.min(size - 1, y + 1) * size + x) * 4] / 255;
      let nx = (hL - hR) * strength;
      let ny = (hU - hD) * strength;
      let nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      nd[p4] = Math.floor((nx * 0.5 + 0.5) * 255);
      nd[p4 + 1] = Math.floor((ny * 0.5 + 0.5) * 255);
      nd[p4 + 2] = Math.floor((nz * 0.5 + 0.5) * 255);
      nd[p4 + 3] = 255;

      const luma = (d[p4] * 0.25 + d[p4 + 1] * 0.6 + d[p4 + 2] * 0.15) / 255;
      const rv = Math.round(mix(0.88, 0.46, clamp01(luma * 1.8)) * 255);
      roughData[p4] = rv;
      roughData[p4 + 1] = rv;
      roughData[p4 + 2] = rv;
      roughData[p4 + 3] = d[p4 + 3];
    }
  }
  ctx.putImageData(img, 0, 0);
  nctx.putImageData(nImg, 0, 0);

  const roughTex = new THREE.DataTexture(roughData, size, size, THREE.RGBAFormat);
  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = 8;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.needsUpdate = true;

  const normal = new THREE.CanvasTexture(normCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.anisotropy = 4;
  normal.wrapS = THREE.ClampToEdgeWrapping;
  normal.wrapT = THREE.ClampToEdgeWrapping;
  normal.needsUpdate = true;

  roughTex.colorSpace = THREE.NoColorSpace;
  roughTex.anisotropy = 4;
  roughTex.wrapS = THREE.ClampToEdgeWrapping;
  roughTex.wrapT = THREE.ClampToEdgeWrapping;
  roughTex.generateMipmaps = true;
  roughTex.minFilter = THREE.LinearMipmapLinearFilter;
  roughTex.magFilter = THREE.LinearFilter;
  roughTex.needsUpdate = true;

  return { albedo, normal, roughness: roughTex };
}

/**
 * Patches a MeshStandardMaterial for photorealistic wind-animated botanical conifer needle foliage:
 * - Proper instanced world normals via `mat3(instanceMatrix)` + `mat3(modelMatrix)` inverse-transpose
 * - Consistent meter-scale wind sway across instanced & hero trees, with instanced `aShudder` support
 * - Organic pillowy alpine snow cushions ONLY on upward-facing outer boughs (NO white origami umbrellas!)
 * - Strict night darkness via `uNightFactor` (NEVER glowing neon green at night!)
 */
export function patchConiferFoliageMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: ForestShaderUniforms,
  options?: {
    shudderUniform?: { value: number };
    useInstancedShudder?: boolean;
    swayMultiplier?: number;
    tintStrength?: number;
  }
): void {
  const swayMult = options?.swayMultiplier ?? 1.0;
  const tintStrength = options?.tintStrength ?? 0.12;
  const shudderUniform = options?.shudderUniform ?? { value: 0 };
  const useInstancedShudder = Boolean(options?.useInstancedShudder);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindSpeed = uniforms.uWindSpeed;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uSnowLineY = uniforms.uSnowLineY;
    shader.uniforms.uSnowAmount = uniforms.uSnowAmount;
    shader.uniforms.uNightFactor = uniforms.uNightFactor;
    shader.uniforms.uShudder = shudderUniform;

    const instancedShudderDecl = useInstancedShudder
      ? '#define USE_INSTANCED_SHUDDER\nattribute float aShudder;'
      : '';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${instancedShudderDecl}
        attribute vec2 aSway;      // x = sway weight (0 trunk..1 bough tips), y = phase offset
        attribute float aSnowCatch; // 0 inner dark core / underside, 1 upward outer branch surface
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        uniform float uShudder;
        varying vec3 vFoliageWorldPos;
        varying vec3 vFoliageWorldNormal;
        varying float vCanopyInner;
        varying float vSnowCatch;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>

        vec4 localWorldOrigin = vec4(0.0, 0.0, 0.0, 1.0);
        vec3 invObjScale = vec3(1.0);
        #ifdef USE_INSTANCING
          localWorldOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mat3 instM = mat3(instanceMatrix);
          invObjScale = vec3(
            1.0 / max(length(instM[0]), 1e-4),
            1.0 / max(length(instM[1]), 1e-4),
            1.0 / max(length(instM[2]), 1e-4)
          );
        #else
          localWorldOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mat3 modM = mat3(modelMatrix);
          invObjScale = vec3(
            1.0 / max(length(modM[0]), 1e-4),
            1.0 / max(length(modM[1]), 1e-4),
            1.0 / max(length(modM[2]), 1e-4)
          );
        #endif

        float swayW = aSway.x * ${swayMult.toFixed(3)};
        float phase = aSway.y;
        float windMag = 0.12 + uWindSpeed * 0.78;

        // Multi-frequency traveling alpine valley gust wave in consistent world meters
        float gustCoord = dot(localWorldOrigin.xz, uWindDir) * 0.075;
        float gustWave = sin(uTime * (1.05 + uWindSpeed * 1.2) - gustCoord) * 0.54
                       + sin(uTime * (2.25 + uWindSpeed * 1.65) - gustCoord * 1.8 + phase) * 0.30
                       + sin(uTime * 4.8 + phase * 2.3 + transformed.y * 1.4) * 0.16;

        vec2 swayXZ = uWindDir * (gustWave * windMag * swayW * (0.24 + 0.22 * uWindSpeed));
        vec2 perpWind = vec2(-uWindDir.y, uWindDir.x);
        swayXZ += perpWind * (sin(uTime * 3.1 + phase * 2.8) * 0.065 * windMag * swayW);

        float shudderVal = uShudder;
        #ifdef USE_INSTANCED_SHUDDER
          shudderVal = aShudder;
        #endif
        if (shudderVal > 0.001) {
          float shake = sin(uTime * 44.0 + transformed.y * 3.0 + phase) * shudderVal * swayW * 0.22;
          swayXZ += vec2(shake, shake * 0.55);
        }
        float droopY = -abs(gustWave) * 0.04 * windMag * swayW;

        #ifdef USE_INSTANCING
          mat3 iM2 = mat3(instanceMatrix);
          vec3 iScaleSq2 = vec3(dot(iM2[0], iM2[0]), dot(iM2[1], iM2[1]), dot(iM2[2], iM2[2]));
          vec3 localDisp = (vec3(swayXZ.x, droopY, swayXZ.y) * invObjScale);
          // Project roughly back to instance local orientation
          transformed += vec3(
            dot(iM2[0], localDisp) / max(iScaleSq2.x, 1e-5),
            localDisp.y,
            dot(iM2[2], localDisp) / max(iScaleSq2.z, 1e-5)
          );
        #else
          transformed += vec3(swayXZ.x, droopY, swayXZ.y) * invObjScale;
        #endif

        // Canopy interior occlusion factor (0 = deep dark inner trunk core, 1 = airy outer needle tips)
        float localR = length(transformed.xz);
        float innerRadial = 1.0 - smoothstep(0.18, 1.85, localR);
        float heightShade = 1.0 - clamp(aSway.x, 0.0, 1.0);
        vCanopyInner = clamp(innerRadial * 0.62 + heightShade * 0.30, 0.0, 1.0);
        vSnowCatch = aSnowCatch;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 fWorldPos = vec4(transformed, 1.0);
        vec3 objN = objectNormal;
        #ifdef USE_INSTANCING
          fWorldPos = modelMatrix * instanceMatrix * fWorldPos;
          mat3 iM = mat3(instanceMatrix);
          vec3 iScaleSq = vec3(dot(iM[0], iM[0]), dot(iM[1], iM[1]), dot(iM[2], iM[2]));
          vec3 instN = iM * (objN / max(iScaleSq, vec3(1e-6)));
          mat3 mM = mat3(modelMatrix);
          vec3 mScaleSq = vec3(dot(mM[0], mM[0]), dot(mM[1], mM[1]), dot(mM[2], mM[2]));
          vFoliageWorldNormal = normalize(mM * (instN / max(mScaleSq, vec3(1e-6))));
        #else
          fWorldPos = modelMatrix * fWorldPos;
          mat3 mM = mat3(modelMatrix);
          vec3 mScaleSq = vec3(dot(mM[0], mM[0]), dot(mM[1], mM[1]), dot(mM[2], mM[2]));
          vFoliageWorldNormal = normalize(mM * (objN / max(mScaleSq, vec3(1e-6))));
        #endif
        vFoliageWorldPos = fWorldPos.xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform float uWetness;
        uniform float uSnowLineY;
        uniform float uSnowAmount;
        uniform float uAmbientBoost;
        uniform float uNightFactor;
        varying vec3 vFoliageWorldPos;
        varying vec3 vFoliageWorldNormal;
        varying float vCanopyInner;
        varying float vSnowCatch;

        float fHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        float fNoise2D(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = fHash(i);
          float b = fHash(i + vec2(1.0, 0.0));
          float c = fHash(i + vec2(0.0, 1.0));
          float d = fHash(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        float fFbm(vec2 p) {
          float v = 0.0;
          float a = 0.52;
          mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
          for (int i = 0; i < 3; i++) {
            v += a * fNoise2D(p);
            p = rot * p * 2.04 + vec2(19.3, 7.1);
            a *= 0.48;
          }
          return v;
        }
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Deep rich natural canopy AO gradient (dark shadowed evergreen core -> luminous sunlit outer tips)
        float canopyAO = mix(1.14, 0.78, vCanopyInner);
        diffuseColor.rgb *= canopyAO;

        // Organic spatial hue variation across the alpine forest
        float vSeed = fHash(floor(vFoliageWorldPos.xz * 0.18));
        vec3 warmShift = vec3(1.08, 1.04, 0.91);
        vec3 coolShift = vec3(0.94, 1.03, 1.05);
        diffuseColor.rgb *= mix(coolShift, warmShift, vSeed) * (1.0 - ${tintStrength.toFixed(3)} + vSeed * ${(tintStrength * 2.0).toFixed(3)});

        // Rain wetness darkening & deeper saturated pine needles during storms
        float nightClamped = clamp(uNightFactor, 0.0, 1.0);
        float rainDry = 1.0 - smoothstep(uSnowLineY - 1.5, uSnowLineY + 3.5, vFoliageWorldPos.y) * 0.72;
        float effectiveWet = uWetness * rainDry;
        diffuseColor.rgb *= mix(1.0, 0.76, effectiveWet * 0.78);

        // ORGANIC GRANULAR ALPINE SNOW CUSHIONS strictly on upward-facing outer boughs (NO white origami umbrellas!)
        vec3 worldN = normalize(vFoliageWorldNormal);
        float needleLuma = dot(diffuseColor.rgb, vec3(0.25, 0.62, 0.13));
        float needleDensity = smoothstep(0.015, 0.16, needleLuma);
        float snowElev = smoothstep(uSnowLineY - 2.0, uSnowLineY + 4.5, vFoliageWorldPos.y);
        float upMask = smoothstep(0.18, 0.65, worldN.y);
        float catchMask = smoothstep(0.20, 0.68, vSnowCatch);
        vec2 snowUv = vFoliageWorldPos.xz * 1.55 + vec2(vFoliageWorldPos.y * 1.05, -vFoliageWorldPos.y * 0.80);
        float clumpN = fFbm(snowUv);
        float fineGrain = fFbm(snowUv * 3.4 + vec2(5.2, 11.7));
        float clumpMask = smoothstep(0.30, 0.70, clumpN) * (0.45 + 0.55 * smoothstep(0.28, 0.74, fineGrain));
        float snowMask = clamp(
          snowElev * (0.66 + 0.34 * uSnowAmount) * upMask * catchMask * clumpMask * (0.58 + 0.42 * needleDensity),
          0.0,
          0.84
        );

        // Cool glacial ice-blue shadowed crevices -> crisp sunlit alpine powder white on top ridges
        vec3 snowShadowCol = vec3(0.70, 0.82, 0.96);
        vec3 snowLitCol    = vec3(0.97, 0.99, 1.0);
        float cushionShade = clamp(clumpN * 0.72 + fineGrain * 0.38, 0.0, 1.0);
        vec3 snowCol = mix(snowShadowCol, snowLitCol, cushionShade);
        // Retain needle micro-texture shadow inside snow cushion so it stays crisp & organic
        snowCol *= mix(0.84, 1.04, smoothstep(0.01, 0.24, needleLuma));
        // Slightly cool snow under night moonlight
        snowCol = mix(snowCol, vec3(0.54, 0.66, 0.84), nightClamped * 0.72);
        diffuseColor.rgb = mix(diffuseColor.rgb, snowCol, snowMask);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.28, effectiveWet * (1.0 - snowMask) * 0.72);
        roughnessFactor = mix(roughnessFactor, 0.64, snowMask);
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        // Sun-backlit conifer needle subsurface translucency (SSS) strictly attenuated at night
        vec3 viewDirWorld = normalize(cameraPosition - vFoliageWorldPos);
        vec3 sunN = normalize(uSunDir);
        float dayPresence = 1.0 - nightClamped;
        float backScatter = pow(clamp(dot(viewDirWorld, -sunN), 0.0, 1.0), 2.5);
        float sunLitSide = clamp(dot(worldN, sunN) * 0.5 + 0.5, 0.0, 1.0);
        float rimThin = clamp((1.0 - vCanopyInner) * 0.72 + 0.28, 0.0, 1.0);
        float sunVis = clamp(uSunIntensity * 0.38, 0.0, 1.25) * (1.0 - nightClamped * 0.90);
        vec3 sssColor = vec3(0.96, 1.16, 0.56) * uSunColor * sunVis * (backScatter * 0.92 + sunLitSide * 0.22) * rimThin;
        outgoingLight += diffuseColor.rgb * sssColor * (1.0 - snowMask * 0.6);

        // Real sky/ambient needle transmission — lush natural pine green by day, deep moonlit indigo at night!
        float daySkyScale = dayPresence * clamp(uSunIntensity * 0.30 + uAmbientBoost * 0.4, 0.0, 1.0);
        vec3 daySkyTrans = vec3(0.25, 0.35, 0.30) * daySkyScale;
        vec3 nightSkyTrans = vec3(0.022, 0.042, 0.078) * nightClamped;
        outgoingLight += diffuseColor.rgb * (daySkyTrans + nightSkyTrans);

        #include <opaque_fragment>
        `
      );
  };

  material.customProgramCacheKey = () =>
    `conifer-foliage-v3-${swayMult.toFixed(2)}-${tintStrength.toFixed(2)}-${useInstancedShudder ? 'ish' : 'ush'}`;
  material.needsUpdate = true;
}

/**
 * Creates a shadow-casting MeshDepthMaterial synchronized with conifer wind sway & instanced shudder.
 */
export function createConiferDepthMaterial(
  map: THREE.Texture,
  alphaTest: number,
  uniforms: ForestShaderUniforms,
  swayMultiplier = 1.0,
  useInstancedShudder = false
): THREE.MeshDepthMaterial {
  const depthMat = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map,
    alphaTest,
    side: THREE.DoubleSide,
  });

  depthMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindSpeed = uniforms.uWindSpeed;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uShudder = { value: 0 };

    const instancedShudderDecl = useInstancedShudder
      ? '#define USE_INSTANCED_SHUDDER\nattribute float aShudder;'
      : '';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${instancedShudderDecl}
        attribute vec2 aSway;
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        uniform float uShudder;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vec4 localWorldOrigin = vec4(0.0, 0.0, 0.0, 1.0);
        vec3 invObjScale = vec3(1.0);
        #ifdef USE_INSTANCING
          localWorldOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mat3 instM = mat3(instanceMatrix);
          invObjScale = vec3(
            1.0 / max(length(instM[0]), 1e-4),
            1.0 / max(length(instM[1]), 1e-4),
            1.0 / max(length(instM[2]), 1e-4)
          );
        #else
          localWorldOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          mat3 modM = mat3(modelMatrix);
          invObjScale = vec3(
            1.0 / max(length(modM[0]), 1e-4),
            1.0 / max(length(modM[1]), 1e-4),
            1.0 / max(length(modM[2]), 1e-4)
          );
        #endif
        float swayW = aSway.x * ${swayMultiplier.toFixed(3)};
        float phase = aSway.y;
        float windMag = 0.12 + uWindSpeed * 0.78;
        float gustCoord = dot(localWorldOrigin.xz, uWindDir) * 0.075;
        float gustWave = sin(uTime * (1.05 + uWindSpeed * 1.2) - gustCoord) * 0.54
                       + sin(uTime * (2.25 + uWindSpeed * 1.65) - gustCoord * 1.8 + phase) * 0.30
                       + sin(uTime * 4.8 + phase * 2.3 + transformed.y * 1.4) * 0.16;
        vec2 swayXZ = uWindDir * (gustWave * windMag * swayW * (0.24 + 0.22 * uWindSpeed));
        float shudderVal = uShudder;
        #ifdef USE_INSTANCED_SHUDDER
          shudderVal = aShudder;
        #endif
        if (shudderVal > 0.001) {
          swayXZ += vec2(sin(uTime * 44.0 + transformed.y * 3.0) * shudderVal * 0.22, 0.0);
        }
        #ifdef USE_INSTANCING
          mat3 iM2 = mat3(instanceMatrix);
          vec3 iScaleSq2 = vec3(dot(iM2[0], iM2[0]), dot(iM2[1], iM2[1]), dot(iM2[2], iM2[2]));
          vec3 localDisp = vec3(swayXZ.x, 0.0, swayXZ.y) * invObjScale;
          transformed += vec3(
            dot(iM2[0], localDisp) / max(iScaleSq2.x, 1e-5),
            0.0,
            dot(iM2[2], localDisp) / max(iScaleSq2.z, 1e-5)
          );
        #else
          transformed.x += swayXZ.x * invObjScale.x;
          transformed.z += swayXZ.y * invObjScale.z;
        #endif
        `
      );
  };

  depthMat.customProgramCacheKey = () =>
    `conifer-depth-v3-${swayMultiplier.toFixed(2)}-${useInstancedShudder ? 'ish' : 'ush'}`;
  return depthMat;
}

/**
 * Patches trunk bark MeshStandardMaterial with fixed instanced world normals, dark furrow richness,
 * mossy root collar, rain wetness sheen, and subtle patchy windward frost near snowline.
 */
export function patchConiferBarkMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: ForestShaderUniforms
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uSnowLineY = uniforms.uSnowLineY;
    shader.uniforms.uSnowAmount = uniforms.uSnowAmount;
    shader.uniforms.uNightFactor = uniforms.uNightFactor;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        varying float vLocalY;
        varying vec3 vBarkWorldPos;
        varying vec3 vBarkWorldNormal;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vLocalY = transformed.y;
        vec4 bwPos = vec4(transformed, 1.0);
        vec3 bObjN = objectNormal;
        #ifdef USE_INSTANCING
          bwPos = modelMatrix * instanceMatrix * bwPos;
          mat3 iM = mat3(instanceMatrix);
          vec3 iScaleSq = vec3(dot(iM[0], iM[0]), dot(iM[1], iM[1]), dot(iM[2], iM[2]));
          vec3 instN = iM * (bObjN / max(iScaleSq, vec3(1e-6)));
          mat3 mM = mat3(modelMatrix);
          vec3 mScaleSq = vec3(dot(mM[0], mM[0]), dot(mM[1], mM[1]), dot(mM[2], mM[2]));
          vBarkWorldNormal = normalize(mM * (instN / max(mScaleSq, vec3(1e-6))));
        #else
          bwPos = modelMatrix * bwPos;
          mat3 mM = mat3(modelMatrix);
          vec3 mScaleSq = vec3(dot(mM[0], mM[0]), dot(mM[1], mM[1]), dot(mM[2], mM[2]));
          vBarkWorldNormal = normalize(mM * (bObjN / max(mScaleSq, vec3(1e-6))));
        #endif
        vBarkWorldPos = bwPos.xyz;
        `
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform float uWetness;
        uniform float uSnowLineY;
        uniform float uSnowAmount;
        uniform float uNightFactor;
        varying float vLocalY;
        varying vec3 vBarkWorldPos;
        varying vec3 vBarkWorldNormal;

        float bHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float bNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(bHash(i), bHash(i + vec2(1.0, 0.0)), f.x),
            mix(bHash(i + vec2(0.0, 1.0)), bHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        vec3 bWorldN = normalize(vBarkWorldNormal);
        // Deep weathered bark furrow richness & organic root shadow collar
        float rootShadow = mix(0.48, 1.02, smoothstep(0.0, 0.26, vLocalY));
        diffuseColor.rgb *= rootShadow;

        // Rich damp alpine moss hugging tree root flare (driven by TRUE instanced world normal!)
        float mossBand = (1.0 - smoothstep(0.04, 1.45, vLocalY)) * smoothstep(-0.25, 0.48, bWorldN.y + 0.25);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.24, 0.11), mossBand * 0.58);

        // Rain darkening on bark (reduced above snowline)
        float rainDry = 1.0 - smoothstep(uSnowLineY - 1.5, uSnowLineY + 3.5, vBarkWorldPos.y) * 0.7;
        diffuseColor.rgb *= mix(1.0, 0.68, uWetness * rainDry * 0.82);

        // Subtle patchy windward frost/snow dusting on bark ridges above snowline (NEVER solid white poles!)
        float snowElev = smoothstep(uSnowLineY + 1.0, uSnowLineY + 8.5, vBarkWorldPos.y);
        float frostPatch = smoothstep(0.46, 0.78, bNoise(vec2(vBarkWorldPos.y * 1.6, (vBarkWorldPos.x + vBarkWorldPos.z) * 2.4)));
        float upwardCatch = smoothstep(0.05, 0.55, bWorldN.y + 0.15);
        float snowCling = clamp(snowElev * (0.35 + 0.65 * uSnowAmount) * frostPatch * upwardCatch * 0.52, 0.0, 0.48);
        vec3 frostCol = mix(vec3(0.80, 0.87, 0.95), vec3(0.55, 0.67, 0.84), clamp(uNightFactor, 0.0, 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, frostCol, snowCling);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.42, uWetness * rainDry * 0.68);
        `
      );
  };

  material.customProgramCacheKey = () => 'conifer-bark-v3';
  material.needsUpdate = true;
}

/**
 * Lightweight GPU shader for subtle drifting alpine snowflake particles around Frostspire Summit (y > 22m).
 */
export function createAlpineSnowflakeMaterial(uniforms: ForestShaderUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: uniforms.uTime,
      uWindSpeed: uniforms.uWindSpeed,
      uWindDir: uniforms.uWindDir,
      uPlayerPos: uniforms.uPlayerPos,
      uSnowLineY: uniforms.uSnowLineY,
      uNightFactor: uniforms.uNightFactor,
      uSunIntensity: uniforms.uSunIntensity,
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    vertexShader: /* glsl */ `
      attribute float aSeed;
      uniform float uTime;
      uniform float uWindSpeed;
      uniform vec2 uWindDir;
      uniform vec3 uPlayerPos;
      uniform float uSnowLineY;
      varying float vAlpha;

      void main() {
        // Wrap snowflakes in a 28m x 12m x 28m box anchored around player
        vec3 boxSize = vec3(28.0, 12.0, 28.0);
        float fallSpeed = 0.95 + fract(aSeed * 13.7) * 0.85;
        float t = uTime;

        vec3 drift = vec3(
          uWindDir.x * (1.1 + uWindSpeed * 2.2) + sin(t * 1.6 + aSeed * 31.4) * 0.55,
          -fallSpeed,
          uWindDir.y * (1.1 + uWindSpeed * 2.2) + cos(t * 1.3 + aSeed * 23.1) * 0.55
        );

        vec3 rel = mod(position + drift * t - uPlayerPos + boxSize * 0.5, boxSize) - boxSize * 0.5;
        vec3 worldPos = uPlayerPos + rel;

        // Smoothly appear strictly near/above Frostspire Summit snowline (y > uSnowLineY - 1.5)
        float elevFade = smoothstep(uSnowLineY - 1.5, uSnowLineY + 3.2, uPlayerPos.y);
        float distFade = 1.0 - smoothstep(9.0, 14.0, length(rel.xz));
        float vertFade = smoothstep(-5.5, -3.0, rel.y) * (1.0 - smoothstep(4.5, 6.0, rel.y));
        vAlpha = elevFade * distFade * vertFade * (0.42 + 0.58 * fract(aSeed * 7.3));

        vec4 mvPos = modelViewMatrix * vec4(worldPos, 1.0);
        float pSize = (28.0 + fract(aSeed * 17.1) * 34.0) / max(1.0, -mvPos.z);
        gl_PointSize = clamp(pSize, 1.5, 5.2);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uNightFactor;
      uniform float uSunIntensity;
      varying float vAlpha;

      void main() {
        if (vAlpha < 0.01) discard;
        vec2 uv = gl_PointCoord - vec2(0.5);
        float r = length(uv);
        if (r > 0.5) discard;
        float soft = pow(1.0 - r * 2.0, 1.85);
        float nightClamped = clamp(uNightFactor, 0.0, 1.0);
        vec3 dayCol = vec3(0.95, 0.98, 1.0) * clamp(0.65 + uSunIntensity * 0.22, 0.5, 1.1);
        vec3 nightCol = vec3(0.62, 0.76, 0.96);
        vec3 col = mix(dayCol, nightCol, nightClamped);
        gl_FragColor = vec4(col, soft * vAlpha * 0.78);
      }
    `,
  });
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
