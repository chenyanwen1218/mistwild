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
    uPlayerPos: { value: new THREE.Vector3(0, -999, 0) },
  };
}

/**
 * Generates a photorealistic multi-blade alpine grass tuft alpha-cutout texture (256x256)
 * with tapered curved meadow blades ranging from lush deep olive base to sunlit golden-green tips.
 */
export function createAlpineGrassTexture(): THREE.CanvasTexture {
  const size = 256;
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

  const bladeCount = 32;
  for (let i = 0; i < bladeCount; i++) {
    const rootX = size * 0.5 + (rand() - 0.5) * size * 0.52;
    const rootY = size * 0.98;
    const height = size * (0.45 + rand() * 0.48);
    const leanX = (rand() - 0.5) * size * 0.48;
    const width = 5.5 + rand() * 5.5;

    // Harmonized sunlit alpine meadow greens matching TerrainSystem leafy_grass meadow!
    const dry = rand() < 0.2;
    const baseR = dry ? 104 : 74;
    const baseG = dry ? 114 : 104;
    const baseB = dry ? 60 : 46;
    const tipR = dry ? 168 : 144;
    const tipG = dry ? 166 : 168;
    const tipB = dry ? 98 : 82;

    const grad = ctx.createLinearGradient(rootX, rootY, rootX + leanX, rootY - height);
    grad.addColorStop(0, `rgb(${baseR},${baseG},${baseB})`);
    grad.addColorStop(0.62, `rgb(${Math.floor((baseR + tipR) * 0.54)},${Math.floor((baseG + tipG) * 0.56)},${Math.floor((baseB + tipB) * 0.52)})`);
    grad.addColorStop(1, `rgb(${tipR},${tipG},${tipB})`);

    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(rootX - width * 0.5, rootY);
    ctx.quadraticCurveTo(
      rootX + leanX * 0.42 - width * 0.32,
      rootY - height * 0.55,
      rootX + leanX,
      rootY - height
    );
    ctx.quadraticCurveTo(
      rootX + leanX * 0.42 + width * 0.32,
      rootY - height * 0.55,
      rootX + width * 0.5,
      rootY
    );
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a serrated woodland fern frond alpha-cutout texture (512x512)
 * extending from stem base (v=0) to arched tapered frond tip (v=1).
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
  // Central rachis stem from bottom to top
  ctx.strokeStyle = '#2f4f26';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, size * 0.98);
  ctx.quadraticCurveTo(cx, size * 0.5, cx, size * 0.05);
  ctx.stroke();

  // Paired serrated pinnae leaflets along the frond
  const pairs = 22;
  for (let i = 0; i < pairs; i++) {
    const t = (i + 1) / (pairs + 1);
    const y = size * (0.94 - t * 0.88);
    const envelope = Math.sin(Math.pow(t, 0.65) * Math.PI * 0.96);
    const leafLen = size * 0.44 * (0.28 + envelope * 0.72);
    const leafW = 14 + envelope * 12;

    for (let s = -1; s <= 1; s += 2) {
      const bright = 0.72 + t * 0.32 + (rand() - 0.5) * 0.14;
      const r = Math.round(46 * bright);
      const g = Math.round(94 * bright);
      const b = Math.round(42 * bright);
      ctx.fillStyle = `rgb(${r},${g},${b})`;

      // Slightly serrated fern leaflet shape
      ctx.beginPath();
      ctx.moveTo(cx, y);
      const tipX = cx + s * leafLen;
      const tipY = y - leafLen * 0.18;
      const midX = cx + s * leafLen * 0.5;
      const midY = y - leafW * 0.5;
      ctx.quadraticCurveTo(midX, midY - 4, tipX, tipY);
      ctx.quadraticCurveTo(midX, y + leafW * 0.55, cx, y + 5);
      ctx.closePath();
      ctx.fill();

      // Subtle serration notches along pinna edge
      ctx.strokeStyle = `rgba(${Math.min(255, r + 18)},${Math.min(255, g + 26)},${Math.min(255, b + 14)},0.65)`;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, y + 2);
      ctx.lineTo(tipX * 0.96 + cx * 0.04, tipY + 1);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Injects organic multi-wave wind animation, player-proximity gentle parting,
 * sun-backlit leaf translucency (SSS), and rain wetness into a vegetation MeshStandardMaterial.
 */
export function patchVegetationMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: VegetationShaderUniforms,
  options: {
    swayStrength?: number; // 0.3 for stiff reeds, 1.0 for grass/wildflowers, 0.55 for ferns
    waveScale?: number;
    translucency?: number;
    baseDarken?: number;
  }
): void {
  const swayStrength = options.swayStrength ?? 1.0;
  const waveScale = options.waveScale ?? 0.35;
  const translucency = options.translucency ?? 0.55;
  const baseDarken = options.baseDarken ?? 0.65;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindSpeed = uniforms.uWindSpeed;
    shader.uniforms.uWindDir = uniforms.uWindDir;
    shader.uniforms.uSunDir = uniforms.uSunDir;
    shader.uniforms.uSunColor = uniforms.uSunColor;
    shader.uniforms.uSunIntensity = uniforms.uSunIntensity;
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uPlayerPos = uniforms.uPlayerPos;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute float aSway; // 0 anchored at root, 1 flexible blade/frond tip
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        uniform vec3 uPlayerPos;
        varying vec3 vVegWorldPos;
        varying float vBladeTip;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>

        vec4 vegWorldBase = vec4(0.0, 0.0, 0.0, 1.0);
        #ifdef USE_INSTANCING
          vegWorldBase = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #else
          vegWorldBase = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #endif

        float phase = vegWorldBase.x * ${waveScale.toFixed(3)} + vegWorldBase.z * ${(waveScale * 1.17).toFixed(3)};
        float windAmp = (0.18 + uWindSpeed * 1.15) * ${swayStrength.toFixed(3)};

        // Rolling meadow wave traveling across valley in uWindDir + organic blade flutter
        float primaryWave = sin(uTime * (1.75 + uWindSpeed * 1.4) - phase) * 0.55;
        float crossWave = sin(uTime * 3.1 - phase * 1.73 + 1.4) * 0.28;
        float flutter = sin(uTime * 6.2 + phase * 4.1 + transformed.y * 4.0) * 0.17 * (0.35 + uWindSpeed);
        float bend = (primaryWave + crossWave + flutter) * windAmp * aSway * aSway;

        vec2 perp = vec2(-uWindDir.y, uWindDir.x);
        vec2 windDisp = uWindDir * bend * 0.26 + perp * (crossWave * windAmp * aSway * 0.07);

        // Subtle reactive parting when player walks through tall grass/ferns
        vec2 fromPlayer = vegWorldBase.xz - uPlayerPos.xz;
        float pDist = length(fromPlayer);
        if (pDist < 1.15 && pDist > 0.01) {
          float push = (1.0 - pDist / 1.15) * aSway * 0.22;
          windDisp += normalize(fromPlayer) * push;
        }

        transformed.x += windDisp.x;
        transformed.z += windDisp.y;
        transformed.y -= length(windDisp) * 0.18;

        vBladeTip = aSway;
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 vwPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          vwPos = modelMatrix * instanceMatrix * vwPos;
        #else
          vwPos = modelMatrix * vwPos;
        #endif
        vVegWorldPos = vwPos.xyz;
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
        varying vec3 vVegWorldPos;
        varying float vBladeTip;
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Root-to-tip gentle grounding (harmonized with sunlit meadow soil — never harsh dark spikes!)
        float rootAO = mix(${baseDarken.toFixed(3)}, 1.12, smoothstep(0.0, 0.72, vBladeTip));
        diffuseColor.rgb *= rootAO;

        // Subtle spatial macro variation so meadow drifts look organic
        vec2 cell = floor(vVegWorldPos.xz * 0.45);
        float h = fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
        diffuseColor.rgb *= (0.92 + h * 0.18);

        // Rain wetness darkening
        diffuseColor.rgb *= mix(1.0, 0.82, uWetness * 0.68);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.38, uWetness * 0.65);
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        // Sun-backlit translucent leaf/blade subsurface scattering + soft skylight fill
        vec3 vDir = normalize(cameraPosition - vVegWorldPos);
        float backLit = pow(clamp(dot(vDir, -normalize(uSunDir)), 0.0, 1.0), 2.4);
        float tipThin = smoothstep(0.1, 0.92, vBladeTip);
        float sunFactor = clamp(uSunIntensity * 0.42, 0.0, 1.25);
        vec3 sssTint = vec3(0.95, 1.14, 0.54) * uSunColor * sunFactor * backLit * tipThin * ${translucency.toFixed(3)};
        outgoingLight += diffuseColor.rgb * (sssTint + vec3(0.24, 0.32, 0.22));

        #include <opaque_fragment>
        `
      );
  };

  material.customProgramCacheKey = () =>
    `veg-sway-${swayStrength.toFixed(2)}-${waveScale.toFixed(2)}-${translucency.toFixed(2)}`;
  material.needsUpdate = true;
}
