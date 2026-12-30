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
}

export function createForestShaderUniforms(): ForestShaderUniforms {
  return {
    uTime: { value: 0 },
    uWindSpeed: { value: 0.28 },
    uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
    uSunDir: { value: new THREE.Vector3(0.3, 0.6, -0.7).normalize() },
    uSunColor: { value: new THREE.Color(1.0, 0.94, 0.84) },
    uSunIntensity: { value: 2.5 },
    uWetness: { value: 0.0 },
    uSnowLineY: { value: 23.0 },
    uSnowAmount: { value: 0.55 },
    uAmbientBoost: { value: 0.0 },
  };
}

/**
 * Generates a photorealistic botanical conifer needle-spray alpha-cutout texture (512x512).
 * Features delicate feathery radiating alpine spruce/pine/fir needle sprays with luminous sunlit
 * tips, visible woody twigs, and airy negative space so sunlight filters organically through canopies.
 */
export function createConiferNeedleTexture(
  species: 'spruce' | 'pine' | 'fir'
): { albedo: THREE.CanvasTexture; normal: THREE.CanvasTexture; roughness: THREE.CanvasTexture } {
  const size = 512;

  // Natural sunlit alpine conifer needle palettes (calibrated for PBR daylight + sky fill)
  const palette =
    species === 'pine'
      ? {
          deep: [52, 82, 42],
          mid: [86, 118, 58],
          tip: [132, 158, 86],
          twig: [94, 66, 46],
        }
      : species === 'fir'
      ? {
          deep: [44, 82, 62],
          mid: [74, 118, 86],
          tip: [118, 156, 114],
          twig: [76, 58, 44],
        }
      : {
          // Alpine Spruce: rich natural evergreen forest green
          deep: [44, 78, 48],
          mid: [78, 116, 66],
          tip: [124, 156, 92],
          twig: [82, 60, 46],
        };

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const ctx = albedoCanvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const heightCanvas = document.createElement('canvas');
  heightCanvas.width = size;
  heightCanvas.height = size;
  const hctx = heightCanvas.getContext('2d')!;
  hctx.fillStyle = '#505050';
  hctx.fillRect(0, 0, size, size);

  let seed = species === 'pine' ? 6131 : species === 'fir' ? 9411 : 3191;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const drawTwig = (x1: number, y1: number, x2: number, y2: number, width: number, shade: number) => {
    ctx.strokeStyle = `rgb(${Math.floor(palette.twig[0] * shade)}, ${Math.floor(palette.twig[1] * shade)}, ${Math.floor(palette.twig[2] * shade)})`;
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    hctx.strokeStyle = '#c0c0c0';
    hctx.lineWidth = Math.max(1.2, width);
    hctx.beginPath();
    hctx.moveTo(x1, y1);
    hctx.lineTo(x2, y2);
    hctx.stroke();
  };

  // Draw a dense, airy, feathery spray of individual conifer needles along a curved twig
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

      // Radiate 2-3 needles per station for lush botanical fullness with airy gaps
      const needlesPerStep = species === 'pine' ? 2 : 3;
      for (let n = 0; n < needlesPerStep; n++) {
        const side = n === 0 ? -1 : n === 1 ? 1 : 0;
        const fanAngle = angle + side * (spread * (0.45 + rand() * 0.55)) + (rand() - 0.5) * 0.28;
        const taper = Math.sin(t * Math.PI * 0.88 + 0.16);
        const nLen = needleLenBase * (0.62 + taper * 0.65) * (0.72 + rand() * 0.55);
        const nx = px + Math.cos(fanAngle) * nLen;
        const ny = py + Math.sin(fanAngle) * nLen;
        if (nx < 5 || nx > size - 5 || ny < 5 || ny > size - 5) continue;

        const lum = Math.max(0, Math.min(1, brightness * (0.68 + t * 0.42) + (rand() - 0.5) * 0.28));
        const r = Math.round(palette.deep[0] + (palette.tip[0] - palette.deep[0]) * lum);
        const g = Math.round(palette.deep[1] + (palette.tip[1] - palette.deep[1]) * lum);
        const b = Math.round(palette.deep[2] + (palette.tip[2] - palette.deep[2]) * lum);

        ctx.strokeStyle = `rgba(${r},${g},${b},${(0.84 + rand() * 0.16).toFixed(2)})`;
        ctx.lineWidth = species === 'pine' ? 2.8 + rand() * 1.4 : 2.4 + rand() * 1.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py);
        // Slight natural needle curve
        const mx = (px + nx) * 0.5 - Math.sin(fanAngle) * 1.5;
        const my = (py + ny) * 0.5 + Math.cos(fanAngle) * 1.5;
        ctx.quadraticCurveTo(mx, my, nx, ny);
        ctx.stroke();

        const hVal = Math.floor(135 + lum * 105);
        hctx.strokeStyle = `rgb(${hVal},${hVal},${hVal})`;
        hctx.lineWidth = 2.4;
        hctx.beginPath();
        hctx.moveTo(px, py);
        hctx.lineTo(nx, ny);
        hctx.stroke();
      }
    }
  };

  const baseX = size * 0.5;
  const baseY = size * 0.96;
  const tipX = size * 0.5;
  const tipY = size * 0.06;

  // Graceful central woody twig spine
  drawTwig(baseX, baseY, tipX, tipY, species === 'pine' ? 8.5 : 6.8, 1.0);

  // Subtle dark-green inner core wisps along the spine (airy, NEVER a solid opaque rectangle!)
  const coreCount = 42;
  for (let i = 0; i < coreCount; i++) {
    const t = (i + 0.5) / coreCount;
    const cy = baseY - 16 - t * (baseY - tipY - 24);
    const env = Math.sin(Math.pow(t, 0.7) * Math.PI * 0.96);
    const halfW = (species === 'pine' ? 125 : 148) * env;
    for (let s = -1; s <= 1; s += 2) {
      const cx = baseX + s * halfW * (0.18 + rand() * 0.32);
      const radX = 14 + rand() * 18 * (0.5 + env * 0.6);
      const radY = 10 + rand() * 12;
      const shade = 0.35 + t * 0.25 + rand() * 0.2;
      const r = Math.round(palette.deep[0] + (palette.mid[0] - palette.deep[0]) * shade);
      const g = Math.round(palette.deep[1] + (palette.mid[1] - palette.deep[1]) * shade);
      const b = Math.round(palette.deep[2] + (palette.mid[2] - palette.deep[2]) * shade);
      ctx.fillStyle = `rgba(${r},${g},${b},0.76)`;
      ctx.beginPath();
      ctx.ellipse(cx, cy + (rand() - 0.5) * 12, radX, radY, s * 0.35, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Multi-tiered feathered lateral branchlets radiating organically off the central stem
  const tiers = species === 'pine' ? 13 : 16;
  const needleBase = species === 'pine' ? 26 : species === 'fir' ? 22 : 23;

  for (let i = 0; i < tiers; i++) {
    const t = (i + 1) / (tiers + 1);
    const sy = baseY - 22 - t * (baseY - tipY - 40);
    const env = Math.sin(Math.pow(t, 0.58) * Math.PI * 0.95);
    const sideLen = Math.max(30, (species === 'pine' ? 215 : 218) * env * (0.84 + rand() * 0.24));

    for (let s = -1; s <= 1; s += 2) {
      // Graceful slightly swept-back conifer branchlet angle
      const ang = -Math.PI * 0.5 + s * (0.76 + (1 - t) * 0.26 + (rand() - 0.5) * 0.16);
      const ex = Math.max(20, Math.min(size - 20, baseX + Math.cos(ang) * sideLen));
      const ey = Math.max(16, Math.min(size - 16, sy + Math.sin(ang) * sideLen * 0.72));

      drawTwig(baseX, sy, ex, ey, Math.max(1.8, 4.2 * (1 - t * 0.55)), 0.92);
      const actualAng = Math.atan2(ey - sy, ex - baseX);
      const actualLen = Math.hypot(ex - baseX, ey - sy);

      // Secondary sub-twig branching off mid-limb for feathery natural pine/spruce silhouette
      const midX = baseX + (ex - baseX) * 0.52;
      const midY = sy + (ey - sy) * 0.52;
      const subAng = actualAng - s * 0.42;
      const subLen = actualLen * 0.48;
      drawTwig(midX, midY, midX + Math.cos(subAng) * subLen, midY + Math.sin(subAng) * subLen, 1.8, 0.88);
      drawFeatherySpray(midX, midY, subAng, subLen, 0.85, Math.max(6, Math.floor(subLen / 4.2)), 0.72 + t * 0.26, needleBase * 0.85);

      // Full feathery needle spray along main side boughlet (back layer + bright sunlit front layer)
      drawFeatherySpray(baseX, sy, actualAng, actualLen, 0.92, Math.max(8, Math.floor(actualLen / 3.8)), 0.44 + t * 0.22, needleBase);
      drawFeatherySpray(
        baseX + (ex - baseX) * 0.14,
        sy + (ey - sy) * 0.14,
        actualAng,
        actualLen * 0.88,
        0.78,
        Math.max(8, Math.floor(actualLen / 3.6)),
        0.78 + t * 0.24,
        needleBase * 1.05
      );
    }

    // Sunlit needles along central leader spine
    drawFeatherySpray(baseX, sy, -Math.PI * 0.5, 30 + 22 * (1 - t), 0.92, 11, 0.64 + t * 0.34, needleBase * 0.95);
  }

  // Soft organic alpha feathering along 8px border
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = Math.min(x, size - 1 - x, y, size - 1 - y);
      if (edge < 8) {
        const idx = (y * size + x) * 4 + 3;
        d[idx] = Math.floor(d[idx] * (edge / 8));
      }
    }
  }
  ctx.putImageData(img, 0, 0);

  // Derive tangent-space normal map from needle height map
  const hImg = hctx.getImageData(0, 0, size, size);
  const hData = hImg.data;
  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nctx = normCanvas.getContext('2d')!;
  const nImg = nctx.createImageData(size, size);
  const nd = nImg.data;

  const strength = 2.0;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xL = Math.max(0, x - 1);
      const xR = Math.min(size - 1, x + 1);
      const yU = Math.max(0, y - 1);
      const yD = Math.min(size - 1, y + 1);

      const hL = hData[(y * size + xL) * 4] / 255;
      const hR = hData[(y * size + xR) * 4] / 255;
      const hU = hData[(yU * size + x) * 4] / 255;
      const hD = hData[(yD * size + x) * 4] / 255;

      let nx = (hL - hR) * strength;
      let ny = (hU - hD) * strength;
      let nz = 1.0;
      const invLen = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen;
      ny *= invLen;
      nz *= invLen;

      const idx = (y * size + x) * 4;
      nd[idx] = Math.floor((nx * 0.5 + 0.5) * 255);
      nd[idx + 1] = Math.floor((ny * 0.5 + 0.5) * 255);
      nd[idx + 2] = Math.floor((nz * 0.5 + 0.5) * 255);
      nd[idx + 3] = 255;
    }
  }
  nctx.putImageData(nImg, 0, 0);

  // Natural waxy needle roughness map
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rctx = roughCanvas.getContext('2d')!;
  rctx.fillStyle = '#999999';
  rctx.fillRect(0, 0, size, size);
  const aData = img.data;
  const rImg = rctx.getImageData(0, 0, size, size);
  const rd = rImg.data;
  for (let i = 0; i < aData.length; i += 4) {
    const luma = (aData[i] * 0.3 + aData[i + 1] * 0.6 + aData[i + 2] * 0.1) / 255;
    const roughVal = Math.round(mix(0.84, 0.56, clamp01(luma * 1.45)) * 255);
    rd[i] = roughVal;
    rd[i + 1] = roughVal;
    rd[i + 2] = roughVal;
    rd[i + 3] = 255;
  }
  rctx.putImageData(rImg, 0, 0);

  const albedo = new THREE.CanvasTexture(albedoCanvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = 4;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.needsUpdate = true;

  const normal = new THREE.CanvasTexture(normCanvas);
  normal.colorSpace = THREE.NoColorSpace;
  normal.anisotropy = 4;
  normal.wrapS = THREE.ClampToEdgeWrapping;
  normal.wrapT = THREE.ClampToEdgeWrapping;
  normal.needsUpdate = true;

  const roughness = new THREE.CanvasTexture(roughCanvas);
  roughness.colorSpace = THREE.NoColorSpace;
  roughness.anisotropy = 4;
  roughness.wrapS = THREE.ClampToEdgeWrapping;
  roughness.wrapT = THREE.ClampToEdgeWrapping;
  roughness.needsUpdate = true;

  return { albedo, normal, roughness };
}

/**
 * Patches a MeshStandardMaterial for photorealistic wind-animated conifer needle foliage
 * with sun-backlit subsurface translucency (SSS), sky-lit underside fill, wetness sheen, and alpine snow dusting.
 */
export function patchConiferFoliageMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: ForestShaderUniforms,
  options?: {
    shudderUniform?: { value: number };
    swayMultiplier?: number;
    tintStrength?: number;
  }
): void {
  const swayMult = options?.swayMultiplier ?? 1.0;
  const tintStrength = options?.tintStrength ?? 0.14;
  const shudderUniform = options?.shudderUniform ?? { value: 0 };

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
    shader.uniforms.uShudder = shudderUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute vec2 aSway; // x = sway weight (0 trunk..1 bough tips), y = phase offset
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        uniform float uShudder;
        varying vec3 vFoliageWorldPos;
        varying vec3 vFoliageWorldNormal;
        varying float vCanopyInner;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>

        vec4 localWorldOrigin = vec4(0.0, 0.0, 0.0, 1.0);
        vec3 worldPosTmp = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #ifdef USE_INSTANCING
          localWorldOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          worldPosTmp = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          localWorldOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #endif

        float swayW = aSway.x * ${swayMult.toFixed(3)};
        float phase = aSway.y;
        float windMag = 0.16 + uWindSpeed * 0.92;

        // Traveling alpine gust wave sweeping across valley in uWindDir
        float gustCoord = dot(localWorldOrigin.xz, uWindDir) * 0.085;
        float gustWave = sin(uTime * (1.15 + uWindSpeed * 1.3) - gustCoord) * 0.55
                       + sin(uTime * (2.35 + uWindSpeed * 1.8) - gustCoord * 1.9 + phase) * 0.30
                       + sin(uTime * 5.1 + phase * 2.4 + worldPosTmp.y * 1.4) * 0.15;

        vec2 swayOffset = uWindDir * (gustWave * windMag * swayW * (0.24 + 0.24 * uWindSpeed));
        vec2 perpWind = vec2(-uWindDir.y, uWindDir.x);
        swayOffset += perpWind * (sin(uTime * 3.4 + phase * 3.1) * 0.07 * windMag * swayW);

        transformed.x += swayOffset.x;
        transformed.z += swayOffset.y;
        transformed.y -= abs(gustWave) * 0.04 * windMag * swayW;

        if (uShudder > 0.001) {
          float shake = sin(uTime * 46.0 + transformed.y * 2.5) * uShudder * swayW * 0.16;
          transformed.x += shake;
          transformed.z += shake * 0.6;
        }

        // Gentle canopy interior depth factor (never crushes into black silhouette!)
        float localR = length(transformed.xz);
        float innerRadial = 1.0 - smoothstep(0.2, 2.3, localR);
        float heightShade = 1.0 - clamp(aSway.x, 0.0, 1.0);
        vCanopyInner = clamp(innerRadial * 0.52 + heightShade * 0.35, 0.0, 1.0);
        `
      )
      .replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 fWorldPos = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          fWorldPos = modelMatrix * instanceMatrix * fWorldPos;
        #else
          fWorldPos = modelMatrix * fWorldPos;
        #endif
        vFoliageWorldPos = fWorldPos.xyz;
        vFoliageWorldNormal = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);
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
        varying vec3 vFoliageWorldPos;
        varying vec3 vFoliageWorldNormal;
        varying float vCanopyInner;

        float fHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Natural lush canopy depth gradient (rich pine green in core, luminous sunlit needles on tips)
        float canopyAO = mix(1.14, 0.80, vCanopyInner);
        diffuseColor.rgb *= canopyAO;

        // Organic spatial hue & sunlit brightness variation across the alpine forest
        float vSeed = fHash(floor(vFoliageWorldPos.xz * 0.22));
        vec3 warmShift = vec3(1.06, 1.02, 0.94);
        vec3 coolShift = vec3(0.94, 1.02, 1.04);
        diffuseColor.rgb *= mix(coolShift, warmShift, vSeed) * (1.0 - ${tintStrength.toFixed(3)} + vSeed * ${(tintStrength * 2.0).toFixed(3)});

        // Wet needle darkening during rain/storm
        diffuseColor.rgb *= mix(1.0, 0.78, uWetness * 0.75);

        // Crisp alpine snow dusting on upward-facing boughs near snowline or cold weather
        float snowElev = smoothstep(uSnowLineY - 3.5, uSnowLineY + 6.5, vFoliageWorldPos.y);
        float upMask = smoothstep(0.22, 0.72, normalize(vFoliageWorldNormal).y);
        float snowNoise = 0.65 + 0.35 * fHash(floor(vFoliageWorldPos.xz * 1.4 + vFoliageWorldPos.y));
        float snowMask = clamp((snowElev * 0.88 + uSnowAmount * 0.22 * snowElev) * upMask * snowNoise, 0.0, 0.9);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.90, 0.94, 0.98), snowMask);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.32, uWetness * 0.7);
        `
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
        // Sun-backlit conifer needle subsurface translucency (SSS) + soft ambient canopy transmission
        vec3 viewDirWorld = normalize(cameraPosition - vFoliageWorldPos);
        vec3 sunN = normalize(uSunDir);
        float backScatter = pow(clamp(dot(viewDirWorld, -sunN), 0.0, 1.0), 2.6);
        float sunLitSide = clamp(dot(normalize(vFoliageWorldNormal), sunN) * 0.5 + 0.5, 0.0, 1.0);
        float rimThin = clamp((1.0 - vCanopyInner) * 0.72 + 0.28, 0.0, 1.0);
        float sunVis = clamp(uSunIntensity * 0.44, 0.0, 1.35);
        vec3 sssColor = vec3(0.98, 1.18, 0.56) * uSunColor * sunVis * (backScatter * 0.95 + sunLitSide * 0.22) * rimThin;
        outgoingLight += diffuseColor.rgb * sssColor;

        // Gentle natural sky transmission through needles so shaded canopies stay rich forest green, never black!
        outgoingLight += diffuseColor.rgb * vec3(0.32, 0.42, 0.46) * (1.0 - sunVis * 0.45);

        #include <opaque_fragment>
        `
      );
  };

  material.customProgramCacheKey = () => `conifer-foliage-v2-${swayMult.toFixed(2)}-${tintStrength.toFixed(2)}`;
  material.needsUpdate = true;
}

/**
 * Creates a shadow-casting MeshDepthMaterial synchronized with the conifer wind sway.
 */
export function createConiferDepthMaterial(
  map: THREE.Texture,
  alphaTest: number,
  uniforms: ForestShaderUniforms,
  swayMultiplier = 1.0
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

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `
        #include <common>
        attribute vec2 aSway;
        uniform float uTime;
        uniform float uWindSpeed;
        uniform vec2 uWindDir;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        #include <begin_vertex>
        vec4 localWorldOrigin = vec4(0.0, 0.0, 0.0, 1.0);
        #ifdef USE_INSTANCING
          localWorldOrigin = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #else
          localWorldOrigin = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0);
        #endif
        float swayW = aSway.x * ${swayMultiplier.toFixed(3)};
        float phase = aSway.y;
        float windMag = 0.16 + uWindSpeed * 0.92;
        float gustCoord = dot(localWorldOrigin.xz, uWindDir) * 0.085;
        float gustWave = sin(uTime * (1.15 + uWindSpeed * 1.3) - gustCoord) * 0.55
                       + sin(uTime * (2.35 + uWindSpeed * 1.8) - gustCoord * 1.9 + phase) * 0.30
                       + sin(uTime * 5.1 + phase * 2.4 + transformed.y * 1.4) * 0.15;
        vec2 swayOffset = uWindDir * (gustWave * windMag * swayW * (0.24 + 0.24 * uWindSpeed));
        transformed.x += swayOffset.x;
        transformed.z += swayOffset.y;
        `
      );
  };

  depthMat.customProgramCacheKey = () => `conifer-depth-v2-${swayMultiplier.toFixed(2)}`;
  return depthMat;
}

/**
 * Patches trunk bark MeshStandardMaterial with rugged dark bark contrast, mossy root collar,
 * rain wetness sheen, and alpine snow dusting near snowline.
 */
export function patchConiferBarkMaterial(
  material: THREE.MeshStandardMaterial,
  uniforms: ForestShaderUniforms
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWetness = uniforms.uWetness;
    shader.uniforms.uSnowLineY = uniforms.uSnowLineY;
    shader.uniforms.uSnowAmount = uniforms.uSnowAmount;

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
        #ifdef USE_INSTANCING
          bwPos = modelMatrix * instanceMatrix * bwPos;
        #else
          bwPos = modelMatrix * bwPos;
        #endif
        vBarkWorldPos = bwPos.xyz;
        vBarkWorldNormal = normalize((modelMatrix * vec4(objectNormal, 0.0)).xyz);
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
        varying float vLocalY;
        varying vec3 vBarkWorldPos;
        varying vec3 vBarkWorldNormal;
        `
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        // Deep weathered bark furrow richness & organic root shadow collar
        float rootShadow = mix(0.52, 1.04, smoothstep(0.0, 0.24, vLocalY));
        diffuseColor.rgb *= rootShadow;

        // Rich damp alpine moss hugging tree root flare
        float mossBand = (1.0 - smoothstep(0.05, 1.55, vLocalY)) * smoothstep(-0.2, 0.45, normalize(vBarkWorldNormal).y + 0.32);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.27, 0.12), mossBand * 0.62);

        // Rain darkening on bark
        diffuseColor.rgb *= mix(1.0, 0.68, uWetness * 0.82);

        // Snow clinging to windward ridges above snowline
        float snowElev = smoothstep(uSnowLineY - 2.0, uSnowLineY + 7.0, vBarkWorldPos.y);
        float snowCling = clamp(snowElev * (0.45 + uSnowAmount * 0.45), 0.0, 0.72);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.92, 0.96), snowCling);
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.46, uWetness * 0.68);
        `
      );
  };

  material.customProgramCacheKey = () => 'conifer-bark-v2';
  material.needsUpdate = true;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
