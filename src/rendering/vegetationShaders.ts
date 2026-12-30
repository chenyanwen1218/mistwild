import * as THREE from 'three';

export interface VegetationShaderUniforms {
  uTime: { value: number };
  uWindSpeed: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uSunIntensity: { value: number };
  uWetness: { value: number };
  uNightFactor: { value: number };
  uPlayerPos: { value: THREE.Vector3 };
}

export function createVegetationShaderUniforms(): VegetationShaderUniforms {
  return {
    uTime: { value: 0 },
    uWindSpeed: { value: 0.25 },
    uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.95, 0.86) },
    uSunIntensity: { value: 2.4 },
    uWetness: { value: 0.0 },
    uNightFactor: { value: 0.0 },
    uPlayerPos: { value: new THREE.Vector3(-14, 6.5, 38) },
  };
}

/**
 * Fallback multi-blade alpine grass tuft alpha-cutout texture (512x512)
 * in authentic deep earthy Alpine Meadow Olive-Forest Green with dark soil-blended roots.
 */
export function createAlpineGrassTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  let seed = 88421;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const bladeCount = 54;
  for (let i = 0; i < bladeCount; i++) {
    const rootX = size * 0.08 + rand() * size * 0.84;
    const rootY = size * 0.995;
    const height = size * (0.44 + rand() * 0.52);
    const leanX = (rootX - size * 0.5) * 1.05 + (rand() - 0.5) * 92;
    const width = 2.8 + rand() * 3.4;
    const isDry = rand() < 0.20;

    const tipX = rootX + leanX;
    const tipY = rootY - height;
    const grad = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
    if (isDry) {
      grad.addColorStop(0, '#1f2814');
      grad.addColorStop(0.45, '#4d5a2b');
      grad.addColorStop(1, '#8f8c48');
    } else {
      grad.addColorStop(0, '#182110');
      grad.addColorStop(0.28, '#2e411b');
      grad.addColorStop(0.68, '#456226');
      grad.addColorStop(1, '#5e7630');
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(rootX - width * 0.5, rootY);
    ctx.quadraticCurveTo(rootX + leanX * 0.28 - width * 0.34, rootY - height * 0.58, tipX, tipY);
    ctx.quadraticCurveTo(rootX + leanX * 0.28 + width * 0.34, rootY - height * 0.58, rootX + width * 0.5, rootY);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Fallback serrated woodland fern frond alpha-cutout texture (512x512) in deep natural forest green.
 */
export function createWoodlandFernTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  let seed = 55219;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const cx = size * 0.5;
  ctx.strokeStyle = '#273f1f';
  ctx.lineWidth = 4.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.98);
  ctx.quadraticCurveTo(cx, size * 0.5, cx, size * 0.05);
  ctx.stroke();

  const pairs = 20;
  for (let i = 0; i < pairs; i++) {
    const t = (i + 1) / (pairs + 1);
    const y = size * (0.94 - t * 0.88);
    const envelope = Math.sin(Math.pow(t, 0.65) * Math.PI * 0.96);
    const leafLen = size * 0.42 * (0.28 + envelope * 0.72);
    const leafW = 10 + envelope * 8;

    for (let s = -1; s <= 1; s += 2) {
      const bright = 0.70 + t * 0.30 + (rand() - 0.5) * 0.14;
      const r = Math.round(28 * bright);
      const g = Math.round(62 * bright);
      const b = Math.round(26 * bright);
      ctx.fillStyle = `rgb(${r},${g},${b})`;

      ctx.beginPath();
      ctx.moveTo(cx, y);
      const tipX = cx + s * leafLen;
      const tipY = y - leafLen * 0.18;
      const midX = cx + s * leafLen * 0.5;
      const midY = y - leafW * 0.5;
      ctx.quadraticCurveTo(midX, midY - 3, tipX, tipY);
      ctx.quadraticCurveTo(midX, y + leafW * 0.55, cx, y + 4);
      ctx.closePath();
      ctx.fill();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

export interface VegetationPatchOptions {
  swayStrength?: number;
  waveScale?: number;
  translucency?: number;
  baseDarken?: number;
  normalUpBias?: number; // 0..1 blend normal toward (0,1,0) for lush sunlit grass carpet
  terrainColorMatch?: boolean; // harmonize macro olive-forest patches with TerrainSystem meadow
  useUvSway?: boolean; // derive sway weight from uv.y when no custom aSway attribute exists
  nightDarkenStrength?: number;
  rootSoilBlend?: boolean; // dark earthy soil-blended root grounding for meadow grass
}

/**
 * Injects multi-wave alpine meadow wind animation, smooth player-proximity grass parting,
 * dark soil-blended root grounding, earthy Alpine Meadow Olive-Forest Green calibration (NO mint clay!),
 * restrained natural olive-gold translucency, and physical night darkening.
 */
export function patchVegetationMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: VegetationShaderUniforms,
  options: VegetationPatchOptions = {}
): void {
  const swayStrength = options.swayStrength ?? 1.0;
  const waveScale = options.waveScale ?? 0.32;
  const translucency = options.translucency ?? 0.44;
  const baseDarken = options.baseDarken ?? 0.46;
  const normalUpBias = options.normalUpBias ?? 0.0;
  const terrainColorMatch = Boolean(options.terrainColorMatch);
  const useUvSway = Boolean(options.useUvSway);
  const nightDarkenStrength = options.nightDarkenStrength ?? 1.0;
  const rootSoilBlend = Boolean(options.rootSoilBlend);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindSpeed = uniforms.uWindSpeed;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uNightFactor = uniforms.uNightFactor;
    shader.uniforms.uPlayerPos = uniforms.uPlayerPos;

    const swayDecl = useUvSway ? '' : 'attribute float aSway;';
    const normalUpSnippet =
      normalUpBias > 0.001
        ? /* glsl */ `objectNormal = normalize(mix(objectNormal, vec3(0.0, 1.0, 0.0), ${normalUpBias.toFixed(3)}));`
        : '';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${swayDecl}
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        uniform vec3 uPlayerPos;
        varying vec3 vVegWorldPos;
        varying vec3 vVegWorldNormal;
        varying float vBladeTip;
        `
      )
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        #include <beginnormal_vertex>
        ${normalUpSnippet}
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>

        vec4 vegWorldBase = vec4(0.0, 0.0, 0.0, 1.0);
        float instScaleY = 1.0;
        #ifdef USE_INSTANCING
          vegWorldBase = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          instScaleY = max(length(instanceMatrix[1].xyz), 0.2);
        #else
          vegWorldBase = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #endif

        float swayAttr = ${useUvSway ? 'uv.y' : 'aSway'};
        float swaySq = swayAttr * swayAttr;

        // Multi-wave rolling alpine valley meadow wind + organic high-frequency blade flutter
        float phase1 = dot(vegWorldBase.xz, uWindDir) * ${waveScale.toFixed(3)};
        float phase2 = vegWorldBase.x * ${(waveScale * 0.62).toFixed(3)} - vegWorldBase.z * ${(waveScale * 0.54).toFixed(3)};
        float windAmp = (0.12 + uWindSpeed * 1.05) * ${swayStrength.toFixed(3)};

        float broadGust = sin(uTime * (1.32 + uWindSpeed * 1.18) - phase1) * 0.54;
        float crossSwell = sin(uTime * 2.42 - phase2 * 1.4 + 1.3) * 0.28;
        float tipFlutter = sin(uTime * 5.6 + phase1 * 3.7 + phase2 * 2.9 + transformed.y * 4.2) * 0.18 * (0.30 + uWindSpeed);
        float bend = (broadGust + crossSwell + tipFlutter) * windAmp * swaySq;

        vec2 perp = vec2(-uWindDir.y, uWindDir.x);
        vec2 windDisp = uWindDir * bend * 0.26 + perp * (crossSwell * windAmp * swaySq * 0.08);

        // Smooth organic parting as player walks or runs through alpine meadow grass
        vec2 fromPlayer = vegWorldBase.xz - uPlayerPos.xz;
        float pDist = length(fromPlayer);
        if (pDist < 1.45 && pDist > 0.01) {
          float push = (1.0 - pDist / 1.45) * swaySq * 0.32;
          windDisp += normalize(fromPlayer) * push;
        }

        #ifdef USE_INSTANCING
          vec2 localPush = windDisp / max(instScaleY * 0.45, 0.35);
          transformed.x += localPush.x;
          transformed.z += localPush.y;
          transformed.y -= length(localPush) * 0.18;
        #else
          transformed.x += windDisp.x;
          transformed.z += windDisp.y;
          transformed.y -= length(windDisp) * 0.18;
        #endif

        vBladeTip = swayAttr;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 vwPos = vec4(transformed, 1.0);
        vec3 vObjN = objectNormal;
        #ifdef USE_INSTANCING
          vwPos = modelMatrix * instanceMatrix * vwPos;
          mat3 iM = mat3(instanceMatrix);
          vec3 iScaleSq = vec3(dot(iM[0], iM[0]), dot(iM[1], iM[1]), dot(iM[2], iM[2]));
          vec3 instN = iM * (vObjN / max(iScaleSq, vec3(1e-6)));
          mat3 mM = mat3(modelMatrix);
          vec3 mScaleSq = vec3(dot(mM[0], mM[0]), dot(mM[1], mM[1]), dot(mM[2], mM[2]));
          vVegWorldNormal = normalize(mM * (instN / max(mScaleSq, vec3(1e-6))));
        #else
          vwPos = modelMatrix * vwPos;
          vVegWorldNormal = normalize((modelMatrix * vec4(vObjN, 0.0)).xyz);
        #endif
        vVegWorldPos = vwPos.xyz;
        `
      );

    const terrainMatchSnippet = terrainColorMatch
      ? /* glsl */ `
        // Deep, earthy Alpine Meadow Olive-Forest Green calibration (KILLED pale mint clay!)
        // Target linear tones: [0.16, 0.27, 0.11] -> [0.27, 0.39, 0.15] -> sunlit dry golden-straw tips [0.42, 0.44, 0.22]
        float macroN = vNoise(vVegWorldPos.xz * 0.085);
        float finePatch = vNoise(vVegWorldPos.xz * 0.36 + vec2(4.1, 7.3));
        vec3 deepOliveForest = vec3(0.78, 0.88, 0.68);
        vec3 lushMeadowGreen = vec3(0.94, 1.00, 0.80);
        vec3 dryStrawOlive   = vec3(1.06, 1.00, 0.72);
        vec3 meadowHue = mix(deepOliveForest, lushMeadowGreen, smoothstep(0.20, 0.72, macroN));
        meadowHue = mix(meadowHue, dryStrawOlive, smoothstep(0.58, 0.88, finePatch) * 0.42);
        diffuseColor.rgb *= meadowHue;
        // Subtle distance harmonization so mid-ground grass melts seamlessly into terrain meadow
        float camDist = length(cameraPosition.xz - vVegWorldPos.xz);
        float distSettle = smoothstep(20.0, 56.0, camDist);
        diffuseColor.rgb *= mix(1.0, 0.90, distSettle);
        `
      : '';

    const rootSoilSnippet = rootSoilBlend
      ? /* glsl */ `
        // Subtle earthy soil-blended root collar so every grass tuft anchors seamlessly into meadow turf!
        float soilMix = 1.0 - smoothstep(0.0, 0.22, vBladeTip);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055, 0.072, 0.036), soilMix * 0.46);
        `
      : '';

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSunColor;
        uniform float uSunIntensity;
        uniform float uWetness;
        uniform float uNightFactor;
        varying vec3 vVegWorldPos;
        varying vec3 vVegWorldNormal;
        varying float vBladeTip;

        float vHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float vNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(vHash(i), vHash(i + vec2(1.0, 0.0)), f.x),
            mix(vHash(i + vec2(0.0, 1.0)), vHash(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Dark root-to-tip grounding gradient (kills floating bright sticker look!)
        float rootAO = mix(${baseDarken.toFixed(3)}, 1.06, smoothstep(0.0, 0.42, vBladeTip));
        diffuseColor.rgb *= rootAO;
        ${rootSoilSnippet}

        // Organic macro meadow patch variation
        float patchN = vNoise(vVegWorldPos.xz * 0.12);
        diffuseColor.rgb *= (0.90 + patchN * 0.18);
        ${terrainMatchSnippet}

        // Rain wetness darkening & deeper earthy saturation
        float nightClamped = clamp(uNightFactor, 0.0, 1.0) * ${nightDarkenStrength.toFixed(3)};
        diffuseColor.rgb *= mix(1.0, 0.74, uWetness * 0.76);

        // Physical nocturnal darkening so grass/reeds NEVER glow neon green at night
        diffuseColor.rgb *= mix(1.0, 0.58, nightClamped);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + 0.08, 0.76, 0.98);
        roughnessFactor = mix(roughnessFactor, 0.44, uWetness * 0.65);
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        vec3 vDir = normalize(cameraPosition - vVegWorldPos);
        vec3 sunN = normalize(uSunDir);
        float dayPresence = 1.0 - clamp(uNightFactor, 0.0, 1.0);

        // Restrain pale sky specular glare on grass blades!
        outgoingLight = totalDiffuse * 0.94 + totalSpecular * 0.24;

        // Restrained natural warm olive-gold backlit translucency (NO fluorescent lime!)
        float backLit = pow(clamp(dot(vDir, -sunN), 0.0, 1.0), 2.5);
        float tipThin = smoothstep(0.16, 0.94, vBladeTip);
        float sunFactor = clamp(uSunIntensity * 0.30, 0.0, 1.05) * (1.0 - clamp(uNightFactor, 0.0, 1.0) * 0.94);
        vec3 sssTint = vec3(0.48, 0.60, 0.26) * uSunColor * sunFactor * backLit * tipThin * ${translucency.toFixed(3)};

        float daySkyFill = dayPresence * clamp(uSunIntensity * 0.20, 0.0, 0.95);
        vec3 skyFill = vec3(0.10, 0.16, 0.10) * daySkyFill + vec3(0.018, 0.032, 0.058) * clamp(uNightFactor, 0.0, 1.0);
        outgoingLight += diffuseColor.rgb * (sssTint + skyFill);

        #include <opaque_fragment>
        `
      );
  };

  material.customProgramCacheKey = () =>
    `veg-v4-${swayStrength.toFixed(2)}-${waveScale.toFixed(2)}-${translucency.toFixed(2)}-${normalUpBias.toFixed(2)}-${
      terrainColorMatch ? 'tm1' : 'tm0'
    }-${useUvSway ? 'uv1' : 'sw1'}-${nightDarkenStrength.toFixed(2)}-${rootSoilBlend ? 'rs1' : 'rs0'}`;
  material.needsUpdate = true;
}
