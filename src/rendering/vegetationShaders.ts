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
 * Fallback lush multi-blade alpine meadow grass tuft alpha-cutout texture (512x512)
 * in vibrant, sunlit Alpine Meadow Olive-Emerald & golden-green tones with mossy roots (ZERO black brush!).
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

  const bladeCount = 76;
  for (let i = 0; i < bladeCount; i++) {
    const rootX = size * 0.04 + rand() * size * 0.92;
    const rootY = size * 0.992;
    const centerBias = 1.0 - Math.abs(rootX - size * 0.5) / (size * 0.55);
    const height = size * (0.40 + centerBias * 0.24 + rand() * 0.30);
    const leanX = (rootX - size * 0.5) * 1.28 + (rand() - 0.5) * 104;
    const width = 3.6 + rand() * 4.0;
    const isDry = rand() < 0.18;

    const tipX = Math.max(8, Math.min(size - 8, rootX + leanX));
    const tipY = Math.max(8, rootY - height);
    const grad = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
    if (isDry) {
      grad.addColorStop(0, '#4a5b30');
      grad.addColorStop(0.45, '#82924e');
      grad.addColorStop(1, '#c2bc78');
    } else {
      grad.addColorStop(0, '#465a2e');
      grad.addColorStop(0.28, '#709446');
      grad.addColorStop(0.68, '#8aa852');
      grad.addColorStop(1, '#b0c272');
    }

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(rootX - width * 0.52, rootY);
    ctx.quadraticCurveTo(rootX + leanX * 0.34 - width * 0.34, rootY - height * 0.60, tipX, tipY);
    ctx.quadraticCurveTo(rootX + leanX * 0.34 + width * 0.34, rootY - height * 0.60, rootX + width * 0.52, rootY);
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
  hillTurfBlend?: boolean; // smooth grass-to-hill color transition (kills polka-dot black tufts on slopes!)
  sunlitVibrancy?: number; // warm golden-green backlit sunlit vibrancy
  luminousTurf?: boolean; // velvety ground-hugging meadow turf under-mat mode
  useUvSway?: boolean; // derive sway weight from uv.y when no custom aSway attribute exists
  nightDarkenStrength?: number;
  rootSoilBlend?: boolean; // earthy moss-blended root grounding for meadow grass
}

/**
 * Injects multi-wave alpine meadow wind animation, smooth player-proximity grass parting,
 * velvety moss-blended root grounding, vibrant sunlit Alpine Meadow Olive-Emerald & Golden-Green calibration,
 * seamless grass-to-hill color transition (kills black polka-dots!), warm backlit translucency, & night darkening.
 */
export function patchVegetationMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: VegetationShaderUniforms,
  options: VegetationPatchOptions = {}
): void {
  const swayStrength = options.swayStrength ?? 1.0;
  const waveScale = options.waveScale ?? 0.32;
  const translucency = options.translucency ?? 0.48;
  const baseDarken = options.baseDarken ?? 0.78;
  const normalUpBias = options.normalUpBias ?? 0.0;
  const terrainColorMatch = Boolean(options.terrainColorMatch);
  const hillTurfBlend = Boolean(options.hillTurfBlend);
  const sunlitVibrancy = options.sunlitVibrancy ?? 1.0;
  const luminousTurf = Boolean(options.luminousTurf);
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
        // Fast, organic, low-ALU Alpine Meadow Olive-Sage-Green calibration (ZERO sine-per-pixel noise!)
        float meadowMacroN = fract(sin(dot(floor(vVegWorldPos.xz * 4.0), vec2(127.1, 311.7))) * 43758.5453);
        vec3 deepOliveForest  = vec3(0.86, 0.96, 0.80);
        vec3 lushMeadowGreen  = vec3(1.00, 1.06, 0.86);
        vec3 sunlitGoldenTips = vec3(1.08, 1.04, 0.78);
        vec3 meadowHue = mix(deepOliveForest, lushMeadowGreen, meadowMacroN);
        diffuseColor.rgb *= meadowHue;
        float camDist = length(cameraPosition.xz - vVegWorldPos.xz);
        float distSettle = smoothstep(18.0, 52.0, camDist);
        diffuseColor.rgb *= mix(1.0, 0.95, distSettle);
        `
      : '';

    const hillBlendSnippet = hillTurfBlend
      ? /* glsl */ `
        float hillElev = smoothstep(5.2, 9.5, vVegWorldPos.y);
        float camDistH = length(cameraPosition.xz - vVegWorldPos.xz);
        float farSoft = smoothstep(13.0, 28.0, camDistH);
        vec3 sunlitHillTurf = vec3(0.44, 0.50, 0.31);
        float slopeBlendAmt = clamp(hillElev * 0.90 + farSoft * 0.48, 0.0, 0.94);
        diffuseColor.rgb = mix(diffuseColor.rgb, sunlitHillTurf, slopeBlendAmt);
        `
      : '';

    const rootSoilSnippet = rootSoilBlend
      ? /* glsl */ `
        // Soft mossy-loam root collar ONLY up close on flat meadow (fades out on hills & mid-distance -> ZERO dark dashes!)
        float hillFadeRoot = (1.0 - smoothstep(4.8, 8.2, vVegWorldPos.y)) * (1.0 - smoothstep(9.0, 16.0, length(cameraPosition.xz - vVegWorldPos.xz)));
        float soilMix = (1.0 - smoothstep(0.0, 0.12, vBladeTip)) * hillFadeRoot;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.19, 0.11), soilMix * 0.18);
        `
      : '';

    const turfBaseSnippet = luminousTurf
      ? /* glsl */ `
        // Subtle luminous turf mode (unused for discs, kept for API compatibility)
        diffuseColor.rgb *= 1.0;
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
        // Natural soft root-to-tip grounding gradient — lifted smoothly on hills & mid/far ground so NO dark horizontal dashes EVER appear!
        float camDistRoot = length(cameraPosition.xz - vVegWorldPos.xz);
        float hillOrFarLift = max(smoothstep(5.2, 9.6, vVegWorldPos.y), smoothstep(13.0, 26.0, camDistRoot));
        float effBase = mix(${baseDarken.toFixed(3)}, 0.98, hillOrFarLift * 0.92);
        float rootAO = mix(effBase, 1.08, smoothstep(0.0, 0.30, vBladeTip));
        diffuseColor.rgb *= rootAO;
        ${rootSoilSnippet}

        // Organic macro meadow patch variation
        float patchN = vNoise(vVegWorldPos.xz * 0.11);
        float macroN = patchN;
        diffuseColor.rgb *= (0.94 + patchN * 0.12);
        ${terrainMatchSnippet}
        ${hillBlendSnippet}
        ${turfBaseSnippet}

        // Rain wetness darkening & deeper earthy saturation
        float nightClamped = clamp(uNightFactor, 0.0, 1.0) * ${nightDarkenStrength.toFixed(3)};
        diffuseColor.rgb *= mix(1.0, 0.76, uWetness * 0.74);

        // Physical nocturnal darkening so grass/reeds NEVER glow neon green at night
        diffuseColor.rgb *= mix(1.0, 0.62, nightClamped);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor + 0.08, 0.78, 0.96);
        roughnessFactor = mix(roughnessFactor, 0.46, uWetness * 0.65);
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        vec3 vDir = normalize(cameraPosition - vVegWorldPos);
        vec3 sunN = normalize(uSunDir);
        float dayPresence = 1.0 - clamp(uNightFactor, 0.0, 1.0);

        // Clean natural daylight shading without pale sky glare
        outgoingLight = totalDiffuse * 0.96 + totalSpecular * 0.18;

        // Restrained, authentic warm alpine olive-gold backlit translucency (KILLED neon chartreuse blowout!)
        float backLit = pow(clamp(dot(vDir, -sunN), 0.0, 1.0), 2.4);
        float tipThin = smoothstep(0.14, 0.92, vBladeTip);
        float sunFactor = clamp(uSunIntensity * 0.26, 0.0, 0.95) * (1.0 - clamp(uNightFactor, 0.0, 1.0) * 0.94);
        vec3 sssTint = vec3(0.28, 0.36, 0.19) * uSunColor * sunFactor * (backLit * 0.52 + 0.10) * tipThin * ${translucency.toFixed(3)} * ${sunlitVibrancy.toFixed(3)};

        float daySkyFill = dayPresence * clamp(uSunIntensity * 0.26, 0.0, 0.96);
        vec3 skyFill = vec3(0.15, 0.22, 0.13) * daySkyFill + vec3(0.020, 0.034, 0.060) * clamp(uNightFactor, 0.0, 1.0);
        // Generous sunlit-hill & grazing-angle ambient lift kills ALL dark horizontal dashes on slopes & mid-ground!
        float hillAmbientLift = max(smoothstep(5.2, 9.0, vVegWorldPos.y) * 1.0, smoothstep(12.0, 24.0, length(cameraPosition.xz - vVegWorldPos.xz)) * 0.72);
        vec3 hillLiftCol = vec3(0.16, 0.19, 0.11) * dayPresence * clamp(uSunIntensity * 0.45, 0.0, 1.0) * hillAmbientLift;
        outgoingLight += diffuseColor.rgb * (sssTint + skyFill) + hillLiftCol;

        #include <opaque_fragment>
        `
      );
  };

  material.customProgramCacheKey = () =>
    `veg-v5-${swayStrength.toFixed(2)}-${waveScale.toFixed(2)}-${translucency.toFixed(2)}-${normalUpBias.toFixed(2)}-${
      terrainColorMatch ? 'tm1' : 'tm0'
    }-${hillTurfBlend ? 'hb1' : 'hb0'}-${sunlitVibrancy.toFixed(2)}-${luminousTurf ? 'lt1' : 'lt0'}-${
      useUvSway ? 'uv1' : 'sw1'
    }-${nightDarkenStrength.toFixed(2)}-${rootSoilBlend ? 'rs1' : 'rs0'}`;
  material.needsUpdate = true;
}

/**
 * Creates a lean alpha-tested shadow-casting MeshDepthMaterial for near hero meadow grass tufts
 * so sunlit meadow grass casts authentic grounded contact shadows without hurting 60 FPS!
 */
export function createGrassDepthMaterial(
  map: THREE.Texture | null,
  alphaTest: number,
  uniforms: VegetationShaderUniforms,
  swayStrength = 0.85,
  useUvSway = false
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

    const swayDecl = useUvSway ? '' : 'attribute float aSway;';

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        ${swayDecl}
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vec4 gBase = vec4(0.0, 0.0, 0.0, 1.0);
        float instScaleY = 1.0;
        #ifdef USE_INSTANCING
          gBase = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          instScaleY = max(length(instanceMatrix[1].xyz), 0.25);
        #else
          gBase = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #endif
        float swayAttr = ${useUvSway ? 'uv.y' : 'aSway'};
        float phase = dot(gBase.xz, uWindDir) * 0.28;
        float bend = sin(uTime * (1.4 + uWindSpeed * 1.1) - phase) * (0.14 + uWindSpeed * 0.85) * ${swayStrength.toFixed(3)} * swayAttr * swayAttr;
        vec2 windDisp = uWindDir * bend * 0.18;
        #ifdef USE_INSTANCING
          vec2 localPush = windDisp / max(instScaleY * 0.45, 0.35);
          transformed.x += localPush.x;
          transformed.z += localPush.y;
        #else
          transformed.x += windDisp.x;
          transformed.z += windDisp.y;
        #endif
        `
      );
  };

  depthMat.customProgramCacheKey = () =>
    `grass-depth-v5-${swayStrength.toFixed(2)}-${useUvSway ? 'uv1' : 'sw1'}`;
  return depthMat;
}
