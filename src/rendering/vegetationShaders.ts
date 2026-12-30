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
 * harmonized with calibrated alpine emerald-olive meadow terrain.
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

  const bladeCount = 44;
  for (let i = 0; i < bladeCount; i++) {
    const rootX = size * 0.16 + rand() * size * 0.68;
    const rootY = size * 0.99;
    const height = size * (0.48 + rand() * 0.46);
    const leanX = (rootX - size * 0.5) * 0.75 + (rand() - 0.5) * 75;
    const width = 4.2 + rand() * 4.8;
    const isDry = rand() < 0.14;

    const tipX = rootX + leanX;
    const tipY = rootY - height;
    const grad = ctx.createLinearGradient(rootX, rootY, tipX, tipY);
    if (isDry) {
      grad.addColorStop(0, '#273619');
      grad.addColorStop(0.55, '#5b7036');
      grad.addColorStop(1, '#a79862');
    } else {
      grad.addColorStop(0, '#243418');
      grad.addColorStop(0.52, '#4e7331');
      grad.addColorStop(0.88, '#739349');
      grad.addColorStop(1, '#93a85a');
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
 * Fallback serrated woodland fern frond alpha-cutout texture (512x512).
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
  ctx.strokeStyle = '#2f4f26';
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.98);
  ctx.quadraticCurveTo(cx, size * 0.5, cx, size * 0.05);
  ctx.stroke();

  const pairs = 22;
  for (let i = 0; i < pairs; i++) {
    const t = (i + 1) / (pairs + 1);
    const y = size * (0.94 - t * 0.88);
    const envelope = Math.sin(Math.pow(t, 0.65) * Math.PI * 0.96);
    const leafLen = size * 0.44 * (0.28 + envelope * 0.72);
    const leafW = 12 + envelope * 10;

    for (let s = -1; s <= 1; s += 2) {
      const bright = 0.72 + t * 0.32 + (rand() - 0.5) * 0.14;
      const r = Math.round(40 * bright);
      const g = Math.round(86 * bright);
      const b = Math.round(36 * bright);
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
  terrainColorMatch?: boolean; // harmonize macro emerald/olive patches with TerrainSystem meadow
  useUvSway?: boolean; // derive sway weight from uv.y when no custom aSway attribute exists
  nightDarkenStrength?: number;
}

/**
 * Injects multi-wave alpine meadow wind animation, smooth player-proximity grass parting,
 * upward-biased grass normals, terrain-matched meadow tones, sunlit subsurface translucency,
 * and strict physical night darkening (`uNightFactor` — ZERO glowing green at night!).
 */
export function patchVegetationMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: VegetationShaderUniforms,
  options: VegetationPatchOptions = {}
): void {
  const swayStrength = options.swayStrength ?? 1.0;
  const waveScale = options.waveScale ?? 0.32;
  const translucency = options.translucency ?? 0.55;
  const baseDarken = options.baseDarken ?? 0.82;
  const normalUpBias = options.normalUpBias ?? 0.0;
  const terrainColorMatch = Boolean(options.terrainColorMatch);
  const useUvSway = Boolean(options.useUvSway);
  const nightDarkenStrength = options.nightDarkenStrength ?? 1.0;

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
        float windAmp = (0.14 + uWindSpeed * 1.15) * ${swayStrength.toFixed(3)};

        float broadGust = sin(uTime * (1.35 + uWindSpeed * 1.25) - phase1) * 0.54;
        float crossSwell = sin(uTime * 2.45 - phase2 * 1.4 + 1.3) * 0.28;
        float tipFlutter = sin(uTime * 5.8 + phase1 * 3.7 + phase2 * 2.9 + transformed.y * 4.2) * 0.18 * (0.32 + uWindSpeed);
        float bend = (broadGust + crossSwell + tipFlutter) * windAmp * swaySq;

        vec2 perp = vec2(-uWindDir.y, uWindDir.x);
        vec2 windDisp = uWindDir * bend * 0.28 + perp * (crossSwell * windAmp * swaySq * 0.085);

        // Smooth organic parting as player walks or runs through alpine meadow grass
        vec2 fromPlayer = vegWorldBase.xz - uPlayerPos.xz;
        float pDist = length(fromPlayer);
        if (pDist < 1.45 && pDist > 0.01) {
          float push = (1.0 - pDist / 1.45) * swaySq * 0.34;
          windDisp += normalize(fromPlayer) * push;
        }

        #ifdef USE_INSTANCING
          // Convert world-space wind push cleanly into instance local orientation
          vec2 localPush = windDisp / max(instScaleY * 0.45, 0.35);
          transformed.x += localPush.x;
          transformed.z += localPush.y;
          transformed.y -= length(localPush) * 0.20;
        #else
          transformed.x += windDisp.x;
          transformed.z += windDisp.y;
          transformed.y -= length(windDisp) * 0.20;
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
        // Seamless natural emerald-olive alpine meadow tone matching TerrainSystem terrainShader.ts!
        float macroN = vNoise(vVegWorldPos.xz * 0.085);
        vec3 alpineEmerald = vec3(0.84, 1.00, 0.78);
        vec3 sunlitOlive   = vec3(1.10, 1.02, 0.78);
        vec3 meadowHue     = mix(alpineEmerald, sunlitOlive, smoothstep(0.28, 0.74, macroN));
        diffuseColor.rgb  *= meadowHue;
        // Gentle distance softening so mid-ground grass melts smoothly into terrain meadow
        float camDist = length(cameraPosition.xz - vVegWorldPos.xz);
        float distSettle = smoothstep(22.0, 58.0, camDist);
        diffuseColor.rgb  *= mix(1.0, 0.90, distSettle);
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
        // Natural root-to-tip meadow grounding (harmonized with terrain — NEVER harsh black spikes!)
        float rootAO = mix(${baseDarken.toFixed(3)}, 1.12, smoothstep(0.0, 0.72, vBladeTip));
        diffuseColor.rgb *= rootAO;

        // Organic macro meadow patch variation
        float patchN = vNoise(vVegWorldPos.xz * 0.12);
        diffuseColor.rgb *= (0.93 + patchN * 0.14);
        ${terrainMatchSnippet}

        // Rain wetness darkening & deeper chlorophyll saturation
        float nightClamped = clamp(uNightFactor, 0.0, 1.0) * ${nightDarkenStrength.toFixed(3)};
        diffuseColor.rgb *= mix(1.0, 0.78, uWetness * 0.72);

        // Subtle physical nocturnal darkening so grass/flowers NEVER glow neon green at 21:48!
        diffuseColor.rgb *= mix(1.0, 0.64, nightClamped);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.36, uWetness * 0.68);
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        // Sun-backlit translucent leaf/blade subsurface scattering + physically calibrated sky fill
        // STRICTLY gated by (1.0 - uNightFactor) and uSunIntensity (KILLS night brightening hack!)
        vec3 vDir = normalize(cameraPosition - vVegWorldPos);
        vec3 sunN = normalize(uSunDir);
        float dayPresence = 1.0 - clamp(uNightFactor, 0.0, 1.0);
        float backLit = pow(clamp(dot(vDir, -sunN), 0.0, 1.0), 2.3);
        float tipThin = smoothstep(0.08, 0.92, vBladeTip);
        float sunFactor = clamp(uSunIntensity * 0.34, 0.0, 1.15) * (1.0 - clamp(uNightFactor, 0.0, 1.0) * 0.92);
        vec3 sssTint = vec3(0.92, 1.12, 0.54) * uSunColor * sunFactor * backLit * tipThin * ${translucency.toFixed(3)};

        float daySkyFill = dayPresence * clamp(uSunIntensity * 0.24, 0.0, 1.0);
        vec3 skyFill = vec3(0.15, 0.22, 0.16) * daySkyFill + vec3(0.015, 0.028, 0.052) * clamp(uNightFactor, 0.0, 1.0);
        outgoingLight += diffuseColor.rgb * (sssTint + skyFill);

        #include <opaque_fragment>
        `
      );
  };

  material.customProgramCacheKey = () =>
    `veg-v3-${swayStrength.toFixed(2)}-${waveScale.toFixed(2)}-${translucency.toFixed(2)}-${normalUpBias.toFixed(2)}-${
      terrainColorMatch ? 'tm1' : 'tm0'
    }-${useUvSway ? 'uv1' : 'sw1'}-${nightDarkenStrength.toFixed(2)}`;
  material.needsUpdate = true;
}
