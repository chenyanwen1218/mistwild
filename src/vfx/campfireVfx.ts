import * as THREE from 'three';
import { AtmosphereState, PlacedStructure } from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';

export interface CampfireInstanceVisual {
  id: string;
  isSummitBeacon: boolean;
  group: THREE.Group;
  flameGroup: THREE.Group;
  flameUniforms: {
    uTime: { value: number };
    uIntensity: { value: number };
    uWindDir: { value: THREE.Vector2 };
    uWindSpeed: { value: number };
    uRainIntensity: { value: number };
    uNightBoost: { value: number };
  };
  emberMat: THREE.MeshStandardMaterial;
  emberCrackUniforms: {
    uTime: { value: number };
    uEmberGlow: { value: number };
  };
  lightPoolMat: THREE.ShaderMaterial;
  beaconAuraGroup: THREE.Group | null;
  beaconHaloMat: THREE.ShaderMaterial | null;
  beaconBeamMat: THREE.ShaderMaterial | null;
  sparks: THREE.Points;
  sparkPositions: Float32Array;
  sparkMeta: Float32Array;
  sparkUniforms: {
    uIntensity: { value: number };
    uScale: { value: number };
    uMaxPointSize: { value: number };
  };
  smokeGroup: THREE.Group;
  smokePuffs: Array<{
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    uniformSeed: { value: number };
    age: number;
    maxAge: number;
    driftX: number;
    driftZ: number;
    scaleBase: number;
    baseRot: number;
  }>;
  /** Rain-hit hissing white steam wisps rising when atmo.rainIntensity > 0.3! */
  steamHissGroup: THREE.Group;
  steamHissPuffs: Array<{
    mesh: THREE.Mesh;
    mat: THREE.ShaderMaterial;
    age: number;
    maxAge: number;
    angle: number;
    radius: number;
    speed: number;
    seed: number;
    baseRot: number;
  }>;
  light: THREE.PointLight;
  fuelFactor: number;
  litFactor: number;
}

/**
 * Sculpted curved flame tongue sheet geometry (curved gently around Y-axis with clean base y=0..height).
 */
function makeCurvedFlameGeometry(
  radiusBottom: number,
  radiusMid: number,
  height: number,
  arcAngle = 0.78
): THREE.BufferGeometry {
  const segsY = 8;
  const segsX = 4;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= segsY; iy++) {
    const v = iy / segsY;
    const y = v * height;
    const r =
      v < 0.38
        ? THREE.MathUtils.lerp(radiusBottom, radiusMid, v / 0.38)
        : THREE.MathUtils.lerp(radiusMid, 0.028, Math.pow((v - 0.38) / 0.62, 0.84));
    const curveScale = Math.sin(v * Math.PI * 0.82) * 0.28 + 0.72;

    for (let ix = 0; ix <= segsX; ix++) {
      const u = ix / segsX;
      const a = (u - 0.5) * arcAngle;
      const x = Math.sin(a) * r * curveScale;
      const z = (1.0 - Math.cos(a)) * r * 0.52;
      positions.push(x, y, z);
      uvs.push(u, v);
    }
  }

  const stride = segsX + 1;
  for (let iy = 0; iy < segsY; iy++) {
    for (let ix = 0; ix < segsX; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Merges multiple BufferGeometries cleanly (stones, logs with aLogLocal, coal chunks) into 1 Draw Call.
 */
function mergeGeometriesWithOptionalLocal(
  parts: Array<{ geo: THREE.BufferGeometry; keepLocalAttr?: boolean }>
): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;
  for (const p of parts) {
    totalVerts += p.geo.attributes.position.count;
    totalIndices += p.geo.index ? p.geo.index.count : p.geo.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const logLocals = new Float32Array(totalVerts * 3);
  const indices = new Uint32Array(totalIndices);

  let vOff = 0;
  let iOff = 0;

  for (const p of parts) {
    const g = p.geo;
    if (!g.attributes.normal) g.computeVertexNormals();

    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute | undefined;

    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i);
      const py = pos.getY(i);
      const pz = pos.getZ(i);
      positions[(vOff + i) * 3] = px;
      positions[(vOff + i) * 3 + 1] = py;
      positions[(vOff + i) * 3 + 2] = pz;

      if (p.keepLocalAttr) {
        logLocals[(vOff + i) * 3] = px;
        logLocals[(vOff + i) * 3 + 1] = py;
        logLocals[(vOff + i) * 3 + 2] = pz;
      }

      normals[(vOff + i) * 3] = norm.getX(i);
      normals[(vOff + i) * 3 + 1] = norm.getY(i);
      normals[(vOff + i) * 3 + 2] = norm.getZ(i);

      if (uv) {
        uvs[(vOff + i) * 2] = uv.getX(i);
        uvs[(vOff + i) * 2 + 1] = uv.getY(i);
      }
    }

    if (g.index) {
      const idx = g.index.array;
      for (let k = 0; k < idx.length; k++) {
        indices[iOff++] = idx[k] + vOff;
      }
    } else {
      for (let k = 0; k < pos.count; k++) {
        indices[iOff++] = vOff + k;
      }
    }

    vOff += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute('aLogLocal', new THREE.BufferAttribute(logLocals, 3));
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Photorealistic layered blackbody campfire flame shader with premultiplied-alpha weighting!
 * Layer types:
 *  0.0 = Outer curling crimson-orange flame tongues (transparent wispy tips)
 *  0.5 = Low wrap-around crimson combustion licks encircling charred logs
 *  1.0 = Mid rich curling blazing orange flame tongues
 *  2.0 = Compact warm golden inner combustion heart (localized — NEVER a flat pale-yellow strip!)
 */
function createVolumetricFlameMaterial(
  flameUniforms: CampfireInstanceVisual['flameUniforms'],
  seedOffset: number,
  layerType: number
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: flameUniforms.uTime,
      uIntensity: flameUniforms.uIntensity,
      uWindDir: flameUniforms.uWindDir,
      uWindSpeed: flameUniforms.uWindSpeed,
      uRainIntensity: flameUniforms.uRainIntensity,
      uNightBoost: flameUniforms.uNightBoost,
      uSeed: { value: seedOffset },
      uLayerType: { value: layerType },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uSeed;
      uniform float uIntensity;
      uniform vec2 uWindDir;
      uniform float uWindSpeed;
      uniform float uRainIntensity;

      void main() {
        vUv = uv;
        vec3 pos = position;
        float h = clamp(uv.y, 0.0, 1.0);
        float hf = pow(h, 1.12);

        // Lively multi-frequency turbulent upward convection & curling flame tongue tips
        float gust = 1.0 + uWindSpeed * 1.35 + uRainIntensity * 0.22;
        float w1 = sin(uTime * 8.6 + uSeed * 4.9 + pos.y * 5.8) * 0.18 * hf * gust;
        float w2 = cos(uTime * 12.4 + uSeed * 3.1 + pos.x * 8.2 - uTime * 3.4) * 0.14 * hf;
        float w3 = sin(uTime * 16.8 + uSeed * 6.3 + uv.x * 10.2) * 0.065 * (0.18 + hf);
        float sway = sin(uTime * 6.2 + uSeed * 2.1 - h * 4.2) * 0.08 * hf;

        float taper = mix(1.12, 0.22, pow(h, 0.86));
        float pulse = 0.84 + 0.26 * uIntensity;
        pos.xz *= taper * pulse;

        // Wind-driven lean & organic dancing curl
        float lean = h * h * (0.26 + uWindSpeed * 0.44);
        pos.x += w1 + w3 + sway + uWindDir.x * lean;
        pos.z += w2 - w3 - sway * 0.6 + uWindDir.y * lean;
        pos.y *= (0.74 + 0.34 * uIntensity) * (0.91 + 0.15 * sin(uTime * 11.4 + uSeed * 3.3) + 0.09 * cos(uTime * 16.5 + uSeed));

        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uSeed;
      uniform float uIntensity;
      uniform float uLayerType;
      uniform float uRainIntensity;
      uniform float uNightBoost;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      float fbm(vec2 p) {
        float v = 0.0;
        float amp = 0.54;
        for (int i = 0; i < 3; i++) {
          v += amp * noise(p);
          p = p * 2.08 + vec2(13.7, 7.1);
          amp *= 0.5;
        }
        return v;
      }

      void main() {
        if (uIntensity <= 0.01) discard;
        vec2 uv = vUv;
        float h = uv.y;
        float isCore = step(1.5, uLayerType);
        float isMid = step(0.75, uLayerType) * (1.0 - isCore);
        float isBase = step(0.25, uLayerType) * (1.0 - step(0.75, uLayerType));

        float speed = 3.8 + uIntensity * 1.25 + uRainIntensity * 0.5;
        vec2 p1 = vec2(uv.x * 4.4 + uSeed * 5.7, h * 3.2 - uTime * speed);
        vec2 warp = vec2(
          fbm(p1 * 0.72 + vec2(2.3, -uTime * 1.5)),
          fbm(p1 * 0.72 - vec2(4.1, uTime * 1.9))
        ) - 0.5;
        float n = fbm(vec2(uv.x * 5.4 + warp.x * 1.25 + uSeed * 3.9, h * 4.4 - uTime * (speed * 1.18) + warp.y * 0.9));

        // Multi-tongue splitting silhouette so flames break into distinct dancing curling tongues!
        float tonguesA = 0.5 + 0.5 * sin((uv.x * 3.1 + uSeed * 0.42) * 6.2831 + (n - 0.5) * 4.4);
        float tonguesB = 0.5 + 0.5 * cos((uv.x * 5.4 - uSeed * 0.27) * 6.2831 - uTime * 2.4 + n * 3.1);
        float tongueProfile = mix(tonguesA, tonguesB, 0.35);

        float edgeMask = pow(max(0.0, 1.0 - pow(abs(uv.x - 0.5) * 2.0, 1.5)), 1.25);
        float bodyShape =
          edgeMask * (1.0 - h * 0.84) +
          (n - 0.46) * (0.68 + h * 0.56) +
          (tongueProfile - 0.5) * 0.34 * (0.35 + h * 0.95);

        float lowFade = smoothstep(0.02, 0.16, h);
        if (isCore > 0.5) lowFade = smoothstep(0.04, 0.18, h);
        float topFade = 1.0 - smoothstep(0.28 + 0.18 * n, 0.96, h);
        float alpha = smoothstep(0.18, 0.62, bodyShape) * lowFade * topFade;
        alpha *= clamp(uIntensity * 1.18, 0.0, 1.0);

        // Keep lower center slightly translucent around charred logs so glowing red ember cracks remain clearly visible!
        float logWindow = (1.0 - smoothstep(0.14, 0.38, h)) * (1.0 - isCore * 0.35);
        alpha *= (1.0 - logWindow * 0.34);

        if (isBase > 0.5) alpha *= 0.66;
        if (alpha <= 0.008) discard;

        // Physically layered blackbody campfire ramp (calibrated through ACES/AgX so orange tongues stay rich & saturated!):
        // crimson base [1.20, 0.22, 0.04] -> deep orange [1.85, 0.44, 0.04] -> rich curling orange [2.55, 0.76, 0.10] -> warm golden core [4.20, 2.40, 0.85]
        vec3 crimsonBase = vec3(1.20, 0.22, 0.04);
        vec3 deepOrange  = vec3(1.85, 0.44, 0.04);
        vec3 richOrange  = vec3(2.55, 0.76, 0.10);
        vec3 warmAmber   = vec3(3.15, 1.28, 0.26);
        vec3 goldenCore  = vec3(4.20, 2.40, 0.85);
        vec3 emberBlue   = vec3(0.42, 0.56, 1.25);

        // Temperature scalar: hotter in lower dense pockets, cooler crimson-orange at rising wispy tips
        float heat = clamp(bodyShape * 1.15 - h * 0.42, 0.0, 1.0);

        vec3 outerCol = mix(deepOrange, crimsonBase, smoothstep(0.22, 0.92, h));
        outerCol = mix(outerCol, richOrange, smoothstep(0.38, 0.86, heat) * (1.0 - h * 0.65));

        vec3 midCol = mix(richOrange, deepOrange, smoothstep(0.36, 0.95, h));
        midCol = mix(midCol, warmAmber, smoothstep(0.42, 0.88, heat) * (1.0 - smoothstep(0.25, 0.78, h)) * 0.78);

        vec3 coreCol = mix(goldenCore, richOrange, smoothstep(0.18, 0.78, h));

        vec3 col = outerCol;
        col = mix(col, midCol, clamp(isMid * 0.92, 0.0, 1.0));
        col = mix(col, coreCol, clamp(isCore * 0.95, 0.0, 1.0));

        // Subtle crimson-blue wood-gas combustion collar right at the burning charred log base
        float baseCollar = (1.0 - smoothstep(0.03, 0.15, h)) * (1.0 - isCore * 0.55);
        col = mix(col, emberBlue * 0.55 + crimsonBase * 0.85, baseCollar * 0.36);

        // Modest organic flame luminance flutter (never clips out internal orange layering!)
        col *= (0.94 + 0.12 * sin(uTime * 13.2 + uSeed * 2.3 + h * 4.2));
        col *= (0.96 + 0.10 * uNightBoost);

        // Premultiplied alpha weighting (NormalBlending + premultipliedAlpha: true -> ONE, ONE_MINUS_SRC_ALPHA)
        // Ensures rich saturated layered orange tongues WITHOUT additive blowout, while glowing warmly in HDR!
        float maxOpacity = mix(0.56, 0.78, max(isCore, isMid * 0.85));
        float opacity = clamp(alpha * maxOpacity, 0.0, 0.84);
        vec3 premul = col * opacity;
        gl_FragColor = vec4(premul, opacity);
      }
    `,
    transparent: true,
    premultipliedAlpha: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Generates a soft billowing radial smoke sprite texture if none supplied.
 */
export function createSoftSmokeTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  g.addColorStop(0, 'rgba(255,255,255,0.76)');
  g.addColorStop(0.42, 'rgba(235,235,235,0.42)');
  g.addColorStop(0.78, 'rgba(210,210,210,0.11)');
  g.addColorStop(1, 'rgba(200,200,200,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a terrain-hugging radial ground light-pool + contact-AO mesh right beneath the fire.
 */
function createGroundLightPool(
  baseY: number,
  poolRadius: number,
  structureX: number,
  structureZ: number,
  terrain?: ITerrainSystem | null,
  isSummitBeacon = false
): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
  const rings = 10;
  const segs = 28;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  let centerLift = 0.055;
  if (terrain) {
    centerLift = Math.max(0.03, terrain.getHeight(structureX, structureZ) - baseY + 0.055);
  }
  positions.push(0, centerLift, 0);
  uvs.push(0.5, 0.5);

  for (let ir = 1; ir <= rings; ir++) {
    const frac = ir / rings;
    const r = frac * poolRadius;
    for (let is = 0; is <= segs; is++) {
      const a = (is / segs) * Math.PI * 2;
      const lx = Math.cos(a) * r;
      const lz = Math.sin(a) * r;
      let ly = 0.055;
      if (terrain) {
        const wx = structureX + lx;
        const wz = structureZ + lz;
        const gy = terrain.getHeight(wx, wz);
        ly = THREE.MathUtils.clamp(gy - baseY + 0.055, -0.8, 1.0);
      }
      positions.push(lx, ly, lz);
      uvs.push(0.5 + (lx / (poolRadius * 2)), 0.5 + (lz / (poolRadius * 2)));
    }
  }

  const stride = segs + 1;
  for (let is = 0; is < segs; is++) {
    indices.push(0, 1 + is + 1, 1 + is);
  }
  for (let ir = 1; ir < rings; ir++) {
    const row0 = 1 + (ir - 1) * stride;
    const row1 = 1 + ir * stride;
    for (let is = 0; is < segs; is++) {
      const a = row0 + is;
      const b = row0 + is + 1;
      const c = row1 + is;
      const d = row1 + is + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeBoundingSphere();

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
      uRadius: { value: poolRadius },
      uNightBoost: { value: 0.0 },
      uRainDamp: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vLocalXZ;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vLocalXZ = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vLocalXZ;
      varying vec2 vUv;
      uniform float uTime;
      uniform float uIntensity;
      uniform float uRadius;
      uniform float uNightBoost;
      uniform float uRainDamp;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        float dist = length(vLocalXZ);
        float normR = clamp(dist / max(uRadius, 0.01), 0.0, 1.0);
        if (normR >= 0.99) discard;

        float ang = atan(vLocalXZ.y, vLocalXZ.x);
        float flick1 = noise(vLocalXZ * 1.45 + vec2(sin(uTime * 2.1) * 0.3, uTime * 0.65));
        float flick2 = sin(ang * 4.0 + uTime * 5.4) * 0.08 + cos(ang * 7.0 - uTime * 3.8) * 0.05;
        float radialFalloff = pow(1.0 - normR, 1.78) * (0.84 + 0.24 * flick1 + flick2);

        // Rich grounded amber-crimson hearth light pool (never pale washed yellow or blown-out white on summit snow!)
        float nightGain = 1.0 + uNightBoost * (uRadius > 5.5 ? 0.28 : 0.48);
        float rainGain = 1.0 + uRainDamp * 0.18;
        vec3 innerWarm = uRadius > 5.5 ? vec3(1.45, 0.52, 0.10) : vec3(2.15, 0.72, 0.14);
        vec3 outerAmber = uRadius > 5.5 ? vec3(0.72, 0.21, 0.03) : vec3(0.95, 0.27, 0.05);
        vec3 lightCol = mix(innerWarm, outerAmber, smoothstep(0.12, 0.78, normR));

        float contactAO = (1.0 - smoothstep(0.30, min(1.18, uRadius * 0.28), dist)) * 0.62;
        float summitCap = uRadius > 5.5 ? 0.44 : 0.78;
        float warmAlpha = clamp(radialFalloff * (0.42 + 0.22 * uNightBoost) * uIntensity * nightGain * rainGain, 0.0, summitCap);
        float totalAlpha = clamp(max(warmAlpha, contactAO), 0.0, 0.86);

        float shadowMix = clamp(contactAO / max(totalAlpha, 0.001), 0.0, 1.0) * (1.0 - smoothstep(0.24, 0.92, dist));
        vec3 finalCol = mix(lightCol * (0.82 + 0.32 * uIntensity), vec3(0.025, 0.018, 0.015), shadowMix);

        gl_FragColor = vec4(finalCol, totalAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  return { mesh, mat };
}

/**
 * Charred log PBR material enhanced with pulsing glowing crimson-orange ember cracks in crevices!
 * Uses per-vertex attribute aLogLocal so all criss-crossed logs merge into 1 Draw Call while retaining
 * crisp individual log ember fissures!
 */
function createCharredEmberLogMaterial(
  barkMap: THREE.Texture | null,
  emberCrackUniforms: CampfireInstanceVisual['emberCrackUniforms']
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x1c120c,
    map: barkMap,
    roughness: 0.95,
    metalness: 0.02,
    emissive: new THREE.Color(0xd93206),
    emissiveIntensity: 1.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEmberTime = emberCrackUniforms.uTime;
    shader.uniforms.uEmberGlow = emberCrackUniforms.uEmberGlow;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aLogLocal;\nvarying vec3 vLocalLogPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocalLogPos = aLogLocal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `
          #include <common>
          varying vec3 vLocalLogPos;
          uniform float uEmberTime;
          uniform float uEmberGlow;
          float crackHash(vec3 p) {
            return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);
          }
          float crackNoise(vec3 p) {
            vec3 i = floor(p);
            vec3 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            float n000 = crackHash(i);
            float n100 = crackHash(i + vec3(1.0, 0.0, 0.0));
            float n010 = crackHash(i + vec3(0.0, 1.0, 0.0));
            float n110 = crackHash(i + vec3(1.0, 1.0, 0.0));
            float n001 = crackHash(i + vec3(0.0, 0.0, 1.0));
            float n101 = crackHash(i + vec3(1.0, 0.0, 1.0));
            float n011 = crackHash(i + vec3(0.0, 1.0, 1.0));
            float n111 = crackHash(i + vec3(1.0, 1.0, 1.0));
            return mix(
              mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
              mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
              f.z
            );
          }
        `
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
          #include <emissivemap_fragment>
          if (uEmberGlow > 0.01) {
            vec3 cp = vLocalLogPos * vec3(13.5, 5.2, 13.5);
            float c1 = crackNoise(cp);
            float c2 = crackNoise(cp * 2.4 + vec3(4.2, 1.7, 8.1));
            float vein = 1.0 - smoothstep(0.03, 0.17, abs(c1 - 0.5 + (c2 - 0.5) * 0.22));
            float endChar = smoothstep(0.22, -0.02, abs(vLocalLogPos.y));
            float undersideGlow = smoothstep(0.14, -0.08, vLocalLogPos.y) * 0.35;
            float pulse = 0.74 + 0.26 * sin(uEmberTime * 5.2 + c2 * 6.28) * cos(uEmberTime * 2.9 + c1 * 4.1);
            float intensity = clamp((vein * 1.35 + endChar * 0.55 + undersideGlow) * uEmberGlow * pulse, 0.0, 1.0);
            // Rich deep pulsing crimson ember cracks glowing through dark charred firewood!
            vec3 emberRed = vec3(1.45, 0.18, 0.015);
            vec3 emberOrange = vec3(2.20, 0.42, 0.035);
            totalEmissiveRadiance = mix(vec3(0.0), mix(emberRed, emberOrange, clamp(vein * 0.95 + endChar * 0.35, 0.0, 1.0)), intensity);
          } else {
            totalEmissiveRadiance = vec3(0.0);
          }
        `
      );
  };
  mat.customProgramCacheKey = () => 'campfire_charred_ember_cracks_v3';
  return mat;
}

/**
 * Custom GLSL glowing fire sparks particle shader:
 * Tiny crisp incandescent embers (strictly capped at 6.5px max for campfires — NEVER large orange polka-dots!).
 */
function createFireSparksSystem(
  count: number,
  sparkTex: THREE.Texture | null,
  sizeScale: number,
  maxPointSize: number
): {
  points: THREE.Points;
  positions: Float32Array;
  meta: Float32Array;
  uniforms: CampfireInstanceVisual['sparkUniforms'];
} {
  const positions = new Float32Array(count * 3);
  const meta = new Float32Array(count * 3); // x: lifeNorm(0..1), y: size, z: phaseSeed
  for (let i = 0; i < count; i++) {
    const ang = Math.random() * Math.PI * 2;
    const r = Math.random() * 0.26 * sizeScale;
    const lifeNorm = Math.random();
    positions[i * 3] = Math.cos(ang) * r;
    positions[i * 3 + 1] = 0.25 + lifeNorm * 2.6 * sizeScale;
    positions[i * 3 + 2] = Math.sin(ang) * r;
    meta[i * 3] = lifeNorm;
    meta[i * 3 + 1] = (0.58 + Math.random() * 0.78) * Math.min(sizeScale, 1.35);
    meta[i * 3 + 2] = Math.random() * 100.0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSparkMeta', new THREE.BufferAttribute(meta, 3));

  const uniforms = {
    uIntensity: { value: 1.0 },
    uScale: { value: 1.0 },
    uMaxPointSize: { value: maxPointSize },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 aSparkMeta;
      uniform float uScale;
      uniform float uMaxPointSize;
      varying float vLife;
      varying float vSeed;
      varying float vViewZ;
      void main() {
        vLife = aSparkMeta.x;
        vSeed = aSparkMeta.z;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewZ = -mvPos.z;
        gl_Position = projectionMatrix * mvPos;
        float size = aSparkMeta.y * (1.0 - vLife * 0.52) * 0.12 * uScale;
        // Strictly tiny crisp glowing embers — 6.5px max for campfires (ZERO giant orange polka-dots!)
        gl_PointSize = clamp(size * 145.0 / max(-mvPos.z, 0.5), 1.3, uMaxPointSize);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uIntensity;
      varying float vLife;
      varying float vSeed;
      varying float vViewZ;
      void main() {
        if (uIntensity <= 0.02) discard;
        vec2 p = gl_PointCoord - 0.5;
        float r = length(p) * 2.0;
        if (r >= 1.0) discard;
        float core = pow(1.0 - r, 2.8);
        float twinkle = 0.70 + 0.30 * sin(vSeed * 3.4 + vLife * 20.0);
        // Fade out if floating right in front of the camera lens
        float nearFade = smoothstep(1.2, 2.8, vViewZ);
        vec3 hotCol = vec3(4.6, 2.55, 0.82);
        vec3 midCol = vec3(3.1, 0.92, 0.14);
        vec3 coolCol = vec3(1.25, 0.20, 0.03);
        vec3 col = mix(hotCol, midCol, smoothstep(0.0, 0.42, vLife));
        col = mix(col, coolCol, smoothstep(0.42, 1.0, vLife));
        float alpha = core * (1.0 - smoothstep(0.55, 1.0, vLife)) * smoothstep(0.0, 0.08, vLife) * nearFade * uIntensity * twinkle;
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });

  void sparkTex;
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = 4;
  return { points, positions, meta, uniforms };
}

/**
 * Custom GLSL delicate wispy woodsmoke shader:
 * Translucent, feathery, warmly amber-lit right at the flame base -> cool alpine silver-blue drifting sideways!
 * Strictly calibrated so campfire smoke NEVER forms thick opaque white marshmallow pillars blocking the crosshair.
 */
function createSmokePuffMaterial(seed: number): {
  mat: THREE.ShaderMaterial;
  uniformSeed: { value: number };
} {
  const uniformSeed = { value: seed };
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSeed: uniformSeed,
      uTime: { value: 0 },
      uHeightNorm: { value: 0 },
      uOpacity: { value: 0.14 },
      uWarmGlow: { value: 1.0 },
      uNightFactor: { value: 0.0 },
      uRainFactor: { value: 0.0 },
      uBaseColor: { value: new THREE.Color(0.46, 0.52, 0.60) },
      uFlameTint: { value: new THREE.Color(1.85, 0.72, 0.18) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uSeed;
      uniform float uTime;
      uniform float uHeightNorm;
      uniform float uOpacity;
      uniform float uWarmGlow;
      uniform float uNightFactor;
      uniform float uRainFactor;
      uniform vec3 uBaseColor;
      uniform vec3 uFlameTint;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r >= 1.0) discard;

        // Multi-octave wispy turbulence eroding edges into airy tendrils (ZERO thick marshmallow tube!)
        float n1 = noise(vUv * 4.4 + vec2(uSeed * 4.3, -uTime * 0.55));
        float n2 = noise(vUv * 9.2 - vec2(uTime * 0.42, uSeed * 2.9));
        float n3 = noise(vUv * 15.0 + vec2(uTime * 0.28, -uSeed * 3.7));
        float wispyNoise = n1 * 0.50 + n2 * 0.34 + n3 * 0.16;
        float softDisc = pow(max(0.0, 1.0 - r), 2.15);
        float billow = smoothstep(0.24, 0.86, softDisc * (0.38 + 0.92 * wispyNoise));
        float alpha = billow * uOpacity;
        if (alpha < 0.004) discard;

        // Warm amber firelight kiss strictly near flame base -> subtle cool alpine silver-blue higher up!
        float warmMask = pow(clamp(1.0 - uHeightNorm * 2.9, 0.0, 1.0), 1.9) * uWarmGlow;
        vec3 upperCol = uBaseColor * (1.0 - uNightFactor * 0.44);
        // Never turn smoke into bright opaque white in rain!
        upperCol = mix(upperCol, vec3(0.46, 0.52, 0.60), uRainFactor * 0.22);
        vec3 warmCol = mix(upperCol, uFlameTint, clamp(warmMask * (0.74 + 0.28 * uNightFactor), 0.0, 1.0));

        gl_FragColor = vec4(warmCol, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
  return { mat, uniformSeed };
}

/**
 * Delicate wispy rain-hit campfire hiss steam curling sideways off the outer firepit stones
 * when atmo.rainIntensity > 0.3! Strictly translucent so the roaring campfire & misty lake remain crystal clear.
 */
function createRainSteamHissMaterial(seed: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSeed: { value: seed },
      uTime: { value: 0 },
      uLife: { value: 0 },
      uIntensity: { value: 0.0 },
      uNightFactor: { value: 0.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uSeed;
      uniform float uTime;
      uniform float uLife;
      uniform float uIntensity;
      uniform float uNightFactor;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
      }
      float noise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
          mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x),
          f.y
        );
      }

      void main() {
        if (uIntensity <= 0.01) discard;
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r >= 1.0) discard;

        // Feathery delicate wispy tendrils (ZERO opaque white marshmallow pillars!)
        float n1 = noise(vUv * 4.8 + vec2(uSeed * 5.1 + sin(uTime * 3.1 + uSeed) * 0.45, -uTime * 1.65));
        float n2 = noise(vUv * 10.2 - vec2(uTime * 1.25, uSeed * 3.3));
        float n3 = noise(vUv * 16.0 + vec2(uTime * 0.9, uSeed * 1.7));
        float turb = n1 * 0.48 + n2 * 0.34 + n3 * 0.18;
        float wispy = smoothstep(0.28, 0.88, pow(max(0.0, 1.0 - r), 2.1) * (0.34 + 0.96 * turb));
        float fade = smoothstep(0.0, 0.22, uLife) * pow(max(0.0, 1.0 - uLife), 1.55);
        float alpha = wispy * fade * uIntensity;
        if (alpha < 0.004) discard;

        // Warm amber-kissed base fading into soft translucent silver-blue mist (NEVER opaque white!)
        vec3 coolMist = mix(vec3(0.68, 0.74, 0.82), vec3(0.42, 0.50, 0.62), clamp(uNightFactor * 0.55 + 0.25, 0.0, 1.0));
        vec3 baseKiss = vec3(1.35, 0.56, 0.16);
        vec3 col = mix(coolMist, baseKiss, pow(1.0 - uLife, 2.8) * (0.56 + 0.26 * uNightFactor));
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Creates the epic Frostspire Summit Beacon distant-visibility warm amber-gold glow halo & subtle atmospheric plume.
 * Carefully calibrated so standing close to the brazier NEVER washes the banner/snow into a flat white glare wall!
 */
function createSummitBeaconAura(): {
  group: THREE.Group;
  haloMat: THREE.ShaderMaterial;
  beamMat: THREE.ShaderMaterial;
} {
  const group = new THREE.Group();
  group.name = 'FrostspireBeaconAura';

  // 1. Tight warm translucent amber-gold corona hugging the 5m alpine flame tongues (NO opaque white haze!)
  const haloGeo = new THREE.PlaneGeometry(6.4, 6.4);
  haloGeo.translate(0, 2.35, 0);
  const haloMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0.0 },
      uNightFactor: { value: 0.0 },
      uNearDim: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uIntensity;
      uniform float uNightFactor;
      uniform float uNearDim;
      void main() {
        if (uIntensity <= 0.01) discard;
        vec2 p = (vUv - vec2(0.5, 0.42)) * vec2(2.0, 2.1);
        float r = length(p);
        if (r >= 1.0) discard;
        float glow = pow(max(0.0, 1.0 - r), 2.85);
        float flick = 0.90 + 0.10 * sin(uTime * 8.4) * cos(uTime * 5.3);
        // Saturated rich amber-gold (low blue channel so AgX/ACES NEVER clips to flat white haze!)
        vec3 core = vec3(1.45, 0.56, 0.10);
        vec3 outer = vec3(0.68, 0.18, 0.025);
        vec3 col = mix(core, outer, smoothstep(0.05, 0.72, r));
        float alpha = clamp(glow * flick * uIntensity * (0.18 + 0.12 * uNightFactor) * uNearDim, 0.0, 0.30);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const haloMesh = new THREE.Mesh(haloGeo, haloMat);
  haloMesh.frustumCulled = false;
  haloMesh.renderOrder = 3;
  group.add(haloMesh);

  // 2. Slender warm amber-gold distant signal plume visible across Mirrorwater Tarn (subtle & translucent!)
  const beamGeo = new THREE.PlaneGeometry(3.2, 16.5);
  beamGeo.translate(0, 8.25, 0);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0.0 },
      uNightFactor: { value: 0.0 },
      uNearDim: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uIntensity;
      uniform float uNightFactor;
      uniform float uNearDim;
      void main() {
        if (uIntensity <= 0.01) discard;
        // Soft horizontal gaussian falloff (zero harsh vertical edges!)
        float horiz = exp(-pow(abs(vUv.x - 0.5) * 4.6, 2.0));
        // Smooth vertical fade from blazing fire crown to soft golden atmospheric glow high into the stars
        float vert = smoothstep(0.0, 0.16, vUv.y) * pow(max(0.0, 1.0 - vUv.y), 1.75);
        float shimmer = 0.86 + 0.14 * sin(vUv.y * 13.0 - uTime * 3.8) * cos(vUv.x * 7.0 + uTime * 2.1);
        // Deep amber-gold tone (never washes out left screen!)
        vec3 col = mix(vec3(1.32, 0.50, 0.09), vec3(0.54, 0.19, 0.03), vUv.y);
        float alpha = clamp(horiz * vert * shimmer * uIntensity * (0.085 + 0.085 * uNightFactor) * uNearDim, 0.0, 0.16);
        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
  });
  const beamMesh = new THREE.Mesh(beamGeo, beamMat);
  beamMesh.frustumCulled = false;
  beamMesh.renderOrder = 2;
  group.add(beamMesh);

  return { group, haloMat, beamMat };
}

/**
 * Creates a photorealistic layered blackbody campfire OR the unified colossal 5m Frostspire Summit Beacon.
 * PERFORMANCE NOTE: PointLight.castShadow is ALWAYS FALSE (60 FPS!), and stones/logs/coals are merged to minimize DC!
 */
export function createCampfireVisual(
  structure: PlacedStructure,
  smokeTex: THREE.Texture,
  sparkTex: THREE.Texture | null,
  stoneMap: THREE.Texture | null,
  barkMap: THREE.Texture | null,
  firePitModel?: THREE.Group | null,
  options?: {
    isSummitBeacon?: boolean;
    terrain?: ITerrainSystem | null;
  }
): CampfireInstanceVisual {
  const isSummitBeacon = Boolean(options?.isSummitBeacon);
  const terrain = options?.terrain ?? null;

  const group = new THREE.Group();
  group.name = isSummitBeacon ? `SummitBeacon_${structure.id}` : `Campfire_${structure.id}`;
  group.position.set(structure.x, structure.y, structure.z);
  group.rotation.y = structure.rotationY;

  // Align cleanly inside the raised stone brazier crown & iron fire grate on Frostspire Summit (LandmarkProps brazier grate y = 1.00m)
  const hearthLift = isSummitBeacon ? 0.78 : firePitModel ? 0.08 : 0.0;

  // 1. Soft terrain-hugging radial warm amber light-pool + contact AO decal on ground beneath fire!
  const poolRadius = isSummitBeacon ? 6.8 : 4.2;
  const lightPool = createGroundLightPool(
    structure.y,
    poolRadius,
    structure.x,
    structure.z,
    terrain,
    isSummitBeacon
  );
  group.add(lightPool.mesh);

  // 2. Stone hearth ring (merged into 1 Draw Call when procedural; castShadow = FALSE ALWAYS!)
  const stoneMat = new THREE.MeshStandardMaterial({
    color: isSummitBeacon ? 0x848a90 : 0x6d706e,
    map: stoneMap,
    roughness: 0.92,
    metalness: 0.02,
    envMapIntensity: 0.85,
  });

  if (firePitModel) {
    const pitClone = firePitModel.clone(true);
    if (isSummitBeacon) pitClone.scale.multiplyScalar(1.45);
    pitClone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = true;
      }
    });
    group.add(pitClone);
  } else {
    const stoneCount = isSummitBeacon ? 14 : 10;
    const baseRingR = isSummitBeacon ? 0.96 : 0.56;
    const stoneParts: Array<{ geo: THREE.BufferGeometry }> = [];
    for (let i = 0; i < stoneCount; i++) {
      const a = (i / stoneCount) * Math.PI * 2;
      const r = baseRingR + Math.sin(i * 3.1) * 0.045;
      const sg = new THREE.DodecahedronGeometry(isSummitBeacon ? 0.22 : 0.145, 1);
      sg.scale(1.14 + (i % 3) * 0.12, 0.72 + (i % 2) * 0.14, 0.96);
      sg.rotateY(i * 1.1);
      sg.rotateZ(i * 0.2);
      sg.translate(Math.cos(a) * r, (isSummitBeacon ? 0.14 : 0.075) + (i % 2) * 0.022, Math.sin(a) * r);
      stoneParts.push({ geo: sg });
    }
    const mergedStones = new THREE.Mesh(mergeGeometriesWithOptionalLocal(stoneParts), stoneMat);
    mergedStones.castShadow = false;
    mergedStones.receiveShadow = true;
    group.add(mergedStones);
  }

  // 3. Glowing dark charred firewood logs with pulsing crimson ember cracks + hot coal bed (clearly visible inside firepit!)
  const emberCrackUniforms = {
    uTime: { value: 0 },
    uEmberGlow: { value: structure.lit && structure.fuel > 0 ? 1.0 : 0.0 },
  };
  const charredLogMat = createCharredEmberLogMaterial(barkMap, emberCrackUniforms);

  const emberMat = new THREE.MeshStandardMaterial({
    color: 0x1a0e09,
    emissive: new THREE.Color(0xd42a04),
    emissiveIntensity: 2.8,
    roughness: 0.96,
  });
  const coalRadius = isSummitBeacon ? 0.62 : 0.36;
  const emberBed = new THREE.Mesh(
    new THREE.CylinderGeometry(coalRadius, coalRadius * 1.18, isSummitBeacon ? 0.20 : 0.11, 14),
    emberMat
  );
  emberBed.position.y = (isSummitBeacon ? 0.26 : 0.065) + hearthLift * 0.4;
  emberBed.castShadow = false;
  emberBed.receiveShadow = true;
  group.add(emberBed);

  // Sculpted criss-crossed charred firewood logs merged into 1 Draw Call (with per-log aLogLocal for pulsing crimson cracks!)
  const logCount = isSummitBeacon ? 8 : 6;
  const logLen = isSummitBeacon ? 1.48 : 0.86;
  const logRad = isSummitBeacon ? 0.095 : 0.062;
  const logParts: Array<{ geo: THREE.BufferGeometry; keepLocalAttr: boolean }> = [];
  for (let i = 0; i < logCount; i++) {
    const a = (i / logCount) * Math.PI * 2 + 0.28;
    const spread = isSummitBeacon ? 0.28 : 0.17;
    const lg = new THREE.CylinderGeometry(logRad * 0.84, logRad * 1.12, logLen, 8);
    lg.rotateZ(Math.PI * 0.34 + (i % 2 === 0 ? 0.12 : -0.1));
    lg.rotateY(-a);
    lg.translate(
      Math.cos(a) * spread,
      (isSummitBeacon ? 0.40 : 0.145) + hearthLift * 0.45 + (i % 2) * (isSummitBeacon ? 0.16 : 0.055),
      Math.sin(a) * spread
    );
    logParts.push({ geo: lg, keepLocalAttr: true });
  }
  const mergedLogs = new THREE.Mesh(mergeGeometriesWithOptionalLocal(logParts), charredLogMat);
  mergedLogs.castShadow = false;
  mergedLogs.receiveShadow = true;
  group.add(mergedLogs);

  // Extra glowing charcoal chunks merged into 1 Draw Call nestled between logs
  const coalChunkCount = isSummitBeacon ? 10 : 7;
  const coalParts: Array<{ geo: THREE.BufferGeometry }> = [];
  for (let i = 0; i < coalChunkCount; i++) {
    const a = (i / coalChunkCount) * Math.PI * 2 + 0.4;
    const r = (isSummitBeacon ? 0.36 : 0.22) * (0.52 + (i % 3) * 0.28);
    const cg = new THREE.DodecahedronGeometry(isSummitBeacon ? 0.12 : 0.072, 0);
    cg.scale(1.1, 0.65, 0.95);
    cg.rotateY(i * 1.3);
    cg.rotateZ(i * 0.4);
    cg.translate(Math.cos(a) * r, (isSummitBeacon ? 0.34 : 0.11) + hearthLift * 0.4, Math.sin(a) * r);
    coalParts.push({ geo: cg });
  }
  const mergedCoals = new THREE.Mesh(mergeGeometriesWithOptionalLocal(coalParts), emberMat);
  mergedCoals.castShadow = false;
  group.add(mergedCoals);

  // 4. Layered blackbody dancing GLSL volumetric flame group (rich curling orange tongues, NO flat pale-yellow strip!)
  // Summit Beacon reaches a colossal ~5.0m tall roaring alpine bonfire (flameScale = 3.45 * ~1.45m)!
  const flameScale = isSummitBeacon ? 3.45 : 1.08;
  const flameGroup = new THREE.Group();
  flameGroup.position.y = (isSummitBeacon ? 0.44 : 0.16) + hearthLift * 0.45;
  const flameUniforms = {
    uTime: { value: 0 },
    uIntensity: { value: structure.lit && structure.fuel > 0 ? 1.0 : 0.0 },
    uWindDir: { value: new THREE.Vector2(0.8, 0.6) },
    uWindSpeed: { value: 0.25 },
    uRainIntensity: { value: 0.0 },
    uNightBoost: { value: 0.0 },
  };

  // Wide, organically curling dancing proportions (campfire ~1.25m sculpted tongues; Summit Beacon ~5.0m colossal roaring fire!)
  const outerFlameGeo = makeCurvedFlameGeometry(0.42 * flameScale, 0.30 * flameScale, 1.24 * flameScale, 0.82);
  const baseWrapGeo = makeCurvedFlameGeometry(0.46 * flameScale, 0.41 * flameScale, 0.50 * flameScale, 1.08);
  const midFlameGeo = makeCurvedFlameGeometry(0.28 * flameScale, 0.20 * flameScale, 1.02 * flameScale, 0.80);
  const coreFlameGeo = makeCurvedFlameGeometry(0.18 * flameScale, 0.13 * flameScale, 0.68 * flameScale, 0.76);

  // Low wrap-around crimson-orange licks encircling charred logs (leaves front windows for glowing red ember cracks!)
  const baseLayers = isSummitBeacon ? 3 : 2;
  for (let i = 0; i < baseLayers; i++) {
    const baseMesh = new THREE.Mesh(baseWrapGeo, createVolumetricFlameMaterial(flameUniforms, 1.4 + i * 2.3, 0.5));
    baseMesh.rotation.y = (i / baseLayers) * Math.PI + 0.55;
    baseMesh.position.y = -0.02 * flameScale;
    baseMesh.frustumCulled = false;
    baseMesh.renderOrder = 3;
    flameGroup.add(baseMesh);
  }

  // Outer curling crimson-orange tongues
  const outerCount = isSummitBeacon ? 4 : 3;
  for (let i = 0; i < outerCount; i++) {
    const outer = new THREE.Mesh(outerFlameGeo, createVolumetricFlameMaterial(flameUniforms, i * 2.15 + 0.4, 0.0));
    outer.rotation.y = (i / outerCount) * Math.PI + 0.25;
    outer.frustumCulled = false;
    outer.renderOrder = 3;
    flameGroup.add(outer);
  }

  // Mid rich blazing orange tongues
  const midCount = isSummitBeacon ? 3 : 2;
  for (let i = 0; i < midCount; i++) {
    const mid = new THREE.Mesh(midFlameGeo, createVolumetricFlameMaterial(flameUniforms, 6.3 + i * 2.5, 1.0));
    mid.rotation.y = (i / midCount) * Math.PI + 0.75;
    mid.frustumCulled = false;
    mid.renderOrder = 3;
    flameGroup.add(mid);
  }

  // Compact warm golden inner combustion heart (localized inside the logs, NEVER a blown-out pale strip!)
  const coreCount = isSummitBeacon ? 2 : 1;
  for (let i = 0; i < coreCount; i++) {
    const core = new THREE.Mesh(coreFlameGeo, createVolumetricFlameMaterial(flameUniforms, 11.8 + i * 2.8, 2.0));
    core.rotation.y = i * (Math.PI * 0.5) + 0.35;
    core.frustumCulled = false;
    core.renderOrder = 3;
    flameGroup.add(core);
  }
  group.add(flameGroup);

  // 5. Epic Frostspire Summit Beacon distant valley-visible glow halo & 19.5m warm golden fire pillar!
  let beaconAuraGroup: THREE.Group | null = null;
  let beaconHaloMat: THREE.ShaderMaterial | null = null;
  let beaconBeamMat: THREE.ShaderMaterial | null = null;
  if (isSummitBeacon) {
    const aura = createSummitBeaconAura();
    aura.group.position.y = 0.95;
    beaconAuraGroup = aura.group;
    beaconHaloMat = aura.haloMat;
    beaconBeamMat = aura.beamMat;
    beaconAuraGroup.visible = structure.lit && structure.fuel > 0;
    group.add(beaconAuraGroup);
  }

  // 6. Tiny crisp glowing embers (strictly max 6.5px for campfires; swirling golden ember vortex for Summit Beacon!)
  const sparkCount = isSummitBeacon ? 148 : 52;
  const sparkScale = isSummitBeacon ? 2.2 : 1.0;
  const sparkMaxPx = isSummitBeacon ? 7.0 : 6.5;
  const sparkSys = createFireSparksSystem(sparkCount, sparkTex, sparkScale, sparkMaxPx);
  group.add(sparkSys.points);

  // 7. Delicate wind-drifted woodsmoke wisps (warm-lit amber near flame base, translucent silver-blue drifting sideways!)
  const smokeGroup = new THREE.Group();
  smokeGroup.position.y = (isSummitBeacon ? 2.25 : 0.72) + hearthLift * 0.4;
  const smokePuffs: CampfireInstanceVisual['smokePuffs'] = [];
  const smokePlane = new THREE.PlaneGeometry(1, 1);
  const puffCount = isSummitBeacon ? 6 : 5;
  const smokeScale = isSummitBeacon ? 1.55 : 0.72;
  for (let i = 0; i < puffCount; i++) {
    const seed = i * 1.37 + Math.random() * 3.1;
    const { mat, uniformSeed } = createSmokePuffMaterial(seed);
    const mesh = new THREE.Mesh(smokePlane, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    const maxAge = (2.6 + (i % 3) * 0.45) * (isSummitBeacon ? 1.45 : 1.0);
    const age = (i / puffCount) * maxAge;
    smokeGroup.add(mesh);
    smokePuffs.push({
      mesh,
      mat,
      uniformSeed,
      age,
      maxAge,
      driftX: (Math.random() - 0.5) * 0.26,
      driftZ: (Math.random() - 0.5) * 0.26,
      scaleBase: (0.34 + Math.random() * 0.24) * smokeScale,
      baseRot: Math.random() * Math.PI * 2,
    });
  }
  group.add(smokeGroup);

  // 7b. Delicate rain-hit steam hiss wisps curling softly off the outer firepit stones when atmo.rainIntensity > 0.3! (0 DC when dry!)
  const steamHissGroup = new THREE.Group();
  steamHissGroup.name = 'CampfireRainSteamHiss';
  steamHissGroup.position.y = (isSummitBeacon ? 1.05 : 0.28) + hearthLift * 0.42;
  steamHissGroup.visible = false;
  const steamHissPuffs: CampfireInstanceVisual['steamHissPuffs'] = [];
  const hissCount = isSummitBeacon ? 5 : 4;
  const hissRimR = isSummitBeacon ? 1.12 : 0.64;
  for (let i = 0; i < hissCount; i++) {
    const seed = i * 2.17 + Math.random() * 4.1;
    const mat = createRainSteamHissMaterial(seed);
    const mesh = new THREE.Mesh(smokePlane, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.renderOrder = 2;
    const maxAge = 0.95 + Math.random() * 0.55;
    const age = (i / hissCount) * maxAge;
    const angle = (i / hissCount) * Math.PI * 2 + Math.random() * 0.5;
    steamHissGroup.add(mesh);
    steamHissPuffs.push({
      mesh,
      mat,
      age,
      maxAge,
      angle,
      radius: hissRimR * (0.78 + Math.random() * 0.34),
      speed: (0.85 + Math.random() * 0.45) * (isSummitBeacon ? 1.8 : 1.0),
      seed,
      baseRot: Math.random() * Math.PI * 2,
    });
  }
  group.add(steamHissGroup);

  // 8. Dynamic flickering warm PointLight — Summit Beacon tamed to 38.0 (NO white glare wall!), castShadow = FALSE ALWAYS! (60 FPS!)
  const light = new THREE.PointLight(
    isSummitBeacon ? 0xff7b26 : 0xff7e2c,
    isSummitBeacon ? 38.0 : 18.0,
    isSummitBeacon ? 46.0 : 22.0,
    isSummitBeacon ? 1.68 : 1.68
  );
  light.position.set(0, (isSummitBeacon ? 2.45 : 0.74) + hearthLift * 0.45, 0);
  light.castShadow = false;
  group.add(light);

  const initiallyBurning = structure.lit && structure.fuel > 0;
  flameGroup.visible = initiallyBurning;
  sparkSys.points.visible = initiallyBurning;
  light.visible = initiallyBurning;
  if (beaconAuraGroup) beaconAuraGroup.visible = initiallyBurning;
  steamHissGroup.visible = false;

  void smokeTex;

  return {
    id: structure.id,
    isSummitBeacon,
    group,
    flameGroup,
    flameUniforms,
    emberMat,
    emberCrackUniforms,
    lightPoolMat: lightPool.mat,
    beaconAuraGroup,
    beaconHaloMat,
    beaconBeamMat,
    sparks: sparkSys.points,
    sparkPositions: sparkSys.positions,
    sparkMeta: sparkSys.meta,
    sparkUniforms: sparkSys.uniforms,
    smokeGroup,
    smokePuffs,
    steamHissGroup,
    steamHissPuffs,
    light,
    fuelFactor: Math.max(0, Math.min(1, structure.fuel)),
    litFactor: initiallyBurning ? 1.0 : 0.0,
  };
}

export function updateCampfireVisual(
  cf: CampfireInstanceVisual,
  structure: PlacedStructure,
  dt: number,
  elapsed: number,
  atmo: AtmosphereState,
  cameraPos: THREE.Vector3
): void {
  cf.group.position.set(structure.x, structure.y, structure.z);

  const targetLit = structure.lit && structure.fuel > 0 ? 1.0 : 0.0;
  const targetFuel = Math.max(0, Math.min(1, structure.fuel));
  const rampSpeed = cf.isSummitBeacon ? 2.6 : 4.2;
  cf.litFactor += (targetLit - cf.litFactor) * Math.min(1, dt * rampSpeed);
  cf.fuelFactor += (targetFuel - cf.fuelFactor) * Math.min(1, dt * 3.2);

  const intensity = cf.litFactor * (0.44 + cf.fuelFactor * 0.64);
  const nightBoost = atmo.isNight ? 1.0 : 0.0;

  cf.flameUniforms.uTime.value = elapsed;
  cf.flameUniforms.uIntensity.value = intensity;
  cf.flameUniforms.uWindDir.value.set(atmo.windDirX, atmo.windDirZ);
  cf.flameUniforms.uWindSpeed.value = atmo.windSpeed;
  cf.flameUniforms.uRainIntensity.value = atmo.rainIntensity;
  cf.flameUniforms.uNightBoost.value = nightBoost;

  const isBurning = cf.litFactor > 0.02 && cf.fuelFactor > 0.005;
  cf.flameGroup.visible = isBurning;
  cf.sparks.visible = isBurning;
  if (cf.beaconAuraGroup) cf.beaconAuraGroup.visible = isBurning;

  // Glowing pulsing coal bed & dark charred log crimson ember cracks clearly visible inside firepit!
  const emberPulse =
    0.78 +
    0.22 * Math.sin(elapsed * 6.4 + structure.x) * Math.cos(elapsed * 3.8) +
    0.10 * Math.sin(elapsed * 13.7);
  cf.emberMat.emissiveIntensity = isBurning ? (1.45 + intensity * 1.35) * emberPulse : 0.08;
  cf.emberCrackUniforms.uTime.value = elapsed;
  cf.emberCrackUniforms.uEmberGlow.value = isBurning ? (0.80 + intensity * 0.60) * emberPulse : cf.fuelFactor * 0.10;

  // Ground warm amber light-pool + contact AO shader
  const lpU = cf.lightPoolMat.uniforms;
  lpU.uTime.value = elapsed;
  lpU.uIntensity.value = isBurning ? intensity : 0.08;
  lpU.uNightBoost.value = nightBoost;
  lpU.uRainDamp.value = atmo.rainIntensity;

  // Epic Frostspire Summit Beacon warm translucent amber-gold aura (tamed & dimmed when camera stands close — NO white glare wall!)
  const distToCam = Math.hypot(structure.x - cameraPos.x, structure.z - cameraPos.z);
  if (cf.isSummitBeacon && cf.beaconHaloMat && cf.beaconBeamMat) {
    const nearDim = THREE.MathUtils.lerp(0.24, 1.0, THREE.MathUtils.smoothstep(distToCam, 6.0, 26.0));
    cf.beaconHaloMat.uniforms.uTime.value = elapsed;
    cf.beaconHaloMat.uniforms.uIntensity.value = intensity * 0.72;
    cf.beaconHaloMat.uniforms.uNightFactor.value = nightBoost;
    cf.beaconHaloMat.uniforms.uNearDim.value = nearDim;
    cf.beaconBeamMat.uniforms.uTime.value = elapsed;
    cf.beaconBeamMat.uniforms.uIntensity.value = intensity * 0.72;
    cf.beaconBeamMat.uniforms.uNightFactor.value = nightBoost;
    cf.beaconBeamMat.uniforms.uNearDim.value = nearDim;
  }

  // Flickering warm PointLight — Summit Beacon tamed to ~38.0 (ZERO whiteout glare!), STRICTLY castShadow = FALSE ALWAYS!
  cf.light.castShadow = false;
  const lightVisibleDist = cf.isSummitBeacon ? 135.0 : 58.0;
  cf.light.visible = isBurning && distToCam < lightVisibleDist;
  if (isBurning) {
    const flick =
      0.88 +
      0.12 * Math.sin(elapsed * 19.1 + structure.z) +
      0.08 * Math.cos(elapsed * 31.4 + structure.x) +
      0.06 * Math.sin(elapsed * 11.2);
    const nightMult = cf.isSummitBeacon
      ? 1.12
      : atmo.isNight
      ? 1.48
      : atmo.weather === 'rain' || atmo.weather === 'storm'
      ? 1.25
      : 1.0;
    const rainDamp = 1.0 - atmo.rainIntensity * 0.08;
    // Spec: Reduce Summit Beacon PointLight intensity from 105.0 -> 38.0 (never blows out banner/snow to white!)
    const baseLight = cf.isSummitBeacon ? 28.0 + intensity * 10.0 : 13.0 + intensity * 11.5;
    cf.light.intensity = baseLight * flick * nightMult * rainDamp;

    const jitterScale = cf.isSummitBeacon ? 0.12 : 0.04;
    const baseLightY = cf.isSummitBeacon ? 2.45 : 0.74;
    cf.light.position.set(
      Math.sin(elapsed * 13.1) * jitterScale,
      baseLightY + Math.sin(elapsed * 17.9) * jitterScale,
      Math.cos(elapsed * 15.3) * jitterScale
    );
  }

  // Tiny crisp glowing embers drifting smoothly upward (and helical golden ember vortex for Summit Beacon!)
  if (isBurning) {
    cf.sparkUniforms.uIntensity.value = Math.min(1.15, intensity * 1.1);
    const posAttr = cf.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const metaAttr = cf.sparks.geometry.attributes.aSparkMeta as THREE.BufferAttribute;
    const windStrength = cf.isSummitBeacon ? 1.45 : 0.85;
    const windX = atmo.windDirX * (0.24 + atmo.windSpeed * 0.72) * windStrength;
    const windZ = atmo.windDirZ * (0.24 + atmo.windSpeed * 0.72) * windStrength;
    const rainDouse = 1.0 - atmo.rainIntensity * 0.30;
    const maxRiseY = cf.isSummitBeacon ? 13.8 : 2.9;
    const baseR = cf.isSummitBeacon ? 0.85 : 0.22;
    const riseMult = cf.isSummitBeacon ? 2.35 : 1.0;

    for (let i = 0; i < posAttr.count; i++) {
      let sx = posAttr.getX(i);
      let sy = posAttr.getY(i);
      let sz = posAttr.getZ(i);
      let lifeNorm = metaAttr.getX(i);
      const speed = (0.72 + (i % 5) * 0.16) * riseMult * Math.max(0.35, intensity) * rainDouse;
      sy += dt * speed;
      lifeNorm = Math.min(1.0, lifeNorm + dt * (0.30 / Math.sqrt(riseMult)) * Math.max(0.4, intensity));

      if (cf.isSummitBeacon) {
        // Dramatic swirling golden ember vortex spiraling up into the alpine night sky!
        const vortexRad = 0.45 + sy * 0.22;
        const spin = elapsed * (2.2 + (i % 4) * 0.25) + i * 0.85 + sy * 0.65;
        const targetVx = Math.cos(spin) * vortexRad * 0.75;
        const targetVz = Math.sin(spin) * vortexRad * 0.75;
        sx += (targetVx - sx) * Math.min(1, dt * 1.9) + windX * dt * 0.65;
        sz += (targetVz - sz) * Math.min(1, dt * 1.9) + windZ * dt * 0.65;
      } else {
        const swirl = Math.sin(elapsed * 3.4 + i * 2.13) * 0.18;
        sx += (windX + swirl) * dt;
        sz += (windZ + Math.cos(elapsed * 3.1 + i * 1.71) * 0.18) * dt;
      }

      if (sy > maxRiseY + (i % 4) * 0.45 || lifeNorm >= 1.0) {
        const a = (i * 2.399963 + elapsed * 1.4) % (Math.PI * 2);
        const r = baseR * (0.32 + (i % 5) * 0.18);
        sx = Math.cos(a) * r;
        sy = (cf.isSummitBeacon ? 1.4 : 0.24) + Math.random() * (cf.isSummitBeacon ? 2.6 : 0.35);
        sz = Math.sin(a) * r;
        lifeNorm = 0.0;
      }
      posAttr.setXYZ(i, sx, sy, sz);
      metaAttr.setX(i, lifeNorm);
    }
    posAttr.needsUpdate = true;
    metaAttr.needsUpdate = true;
  }

  const camLocalX = cameraPos.x - structure.x;
  const camLocalY = cameraPos.y - structure.y;
  const camLocalZ = cameraPos.z - structure.z;
  const camHorizDist = Math.hypot(camLocalX, camLocalZ) || 1;
  // Lateral cross-breeze perpendicular to view-to-fire line so wispy smoke/steam drifts SIDEWAYS (NEVER vertical pillars blocking crosshair!)
  const rightX = -camLocalZ / camHorizDist;
  const rightZ = camLocalX / camHorizDist;
  const windDotRight = atmo.windDirX * rightX + atmo.windDirZ * rightZ;
  const breezeSign = Math.abs(windDotRight) > 0.12 ? Math.sign(windDotRight) : 1.0;
  const crossBreezeX = rightX * breezeSign * (0.72 + atmo.windSpeed * 0.95);
  const crossBreezeZ = rightZ * breezeSign * (0.72 + atmo.windSpeed * 0.95);

  // Delicate wind-drifted woodsmoke wisps (translucent, warm amber at flame base, drifting sideways with alpine breeze!)
  const smokeRise = cf.isSummitBeacon ? 11.5 : 3.4;
  const windX = atmo.windDirX * (0.35 + atmo.windSpeed * 1.35) * (cf.isSummitBeacon ? 1.8 : 0.7) + crossBreezeX * (cf.isSummitBeacon ? 1.4 : 1.15);
  const windZ = atmo.windDirZ * (0.35 + atmo.windSpeed * 1.35) * (cf.isSummitBeacon ? 1.8 : 0.7) + crossBreezeZ * (cf.isSummitBeacon ? 1.4 : 1.15);

  let baseSmokeR = 0.42;
  let baseSmokeG = 0.48;
  let baseSmokeB = 0.56;
  if (atmo.isNight) {
    baseSmokeR = 0.26;
    baseSmokeG = 0.33;
    baseSmokeB = 0.46;
  } else if (atmo.rainIntensity > 0.35) {
    baseSmokeR = 0.40;
    baseSmokeG = 0.47;
    baseSmokeB = 0.56;
  }

  for (let i = 0; i < cf.smokePuffs.length; i++) {
    const puff = cf.smokePuffs[i];
    puff.age += dt * (isBurning ? 1.0 : 0.5);
    if (puff.age >= puff.maxAge) {
      puff.age -= puff.maxAge;
      puff.driftX = (Math.random() - 0.5) * 0.28;
      puff.driftZ = (Math.random() - 0.5) * 0.28;
    }
    const t = puff.age / puff.maxAge;
    const riseY = t * (isBurning ? smokeRise : smokeRise * 0.42);
    const horiz = Math.pow(t, 1.35);

    puff.mesh.position.set(
      puff.driftX + windX * horiz * (cf.isSummitBeacon ? 2.4 : 1.85) + Math.sin(elapsed * 1.8 + puff.age * 2.4) * 0.22 * t,
      riseY,
      puff.driftZ + windZ * horiz * (cf.isSummitBeacon ? 2.4 : 1.85) + Math.cos(elapsed * 1.5 + puff.age * 2.1) * 0.22 * t
    );
    const sc = puff.scaleBase * (0.45 + t * 1.75) * (0.82 + intensity * 0.30);
    puff.mesh.scale.set(sc * 1.15, sc * 0.88, 1);
    puff.mesh.lookAt(camLocalX, camLocalY, camLocalZ);
    puff.mesh.rotation.z = puff.baseRot + elapsed * 0.28 * (i % 2 === 0 ? 1 : -1);

    const fadeIn = Math.min(1, t * 4.4);
    const fadeOut = Math.pow(Math.max(0, 1.0 - t), 1.35);
    const rainDamp = 1.0 - atmo.rainIntensity * 0.16;
    // Spec: delicate, wispy, translucent (max opacity 0.22–0.32, gently lower at night/dusk) warmly amber-lit at base, drifting sideways!
    const maxSmokeOp = cf.isSummitBeacon ? 0.26 : 0.23;
    const u = puff.mat.uniforms;
    u.uTime.value = elapsed;
    u.uHeightNorm.value = t;
    u.uWarmGlow.value = isBurning ? (0.82 + 0.18 * Math.sin(elapsed * 11.3 + i)) * intensity : 0.0;
    u.uNightFactor.value = nightBoost;
    u.uRainFactor.value = atmo.rainIntensity;
    u.uBaseColor.value.setRGB(baseSmokeR, baseSmokeG, baseSmokeB);
    u.uOpacity.value = fadeIn * fadeOut * (isBurning ? (maxSmokeOp * (0.80 + 0.25 * intensity)) * rainDamp : 0.05);
  }

  // Delicate wispy rain-hit steam hiss curling softly SIDEWAYS off the outer stones when atmo.rainIntensity > 0.3!
  const rainHissActive = isBurning && atmo.rainIntensity > 0.28;
  cf.steamHissGroup.visible = rainHissActive;
  if (rainHissActive) {
    const hissStrength = THREE.MathUtils.clamp((atmo.rainIntensity - 0.25) / 0.55, 0.0, 1.0) * intensity;
    for (let i = 0; i < cf.steamHissPuffs.length; i++) {
      const sp = cf.steamHissPuffs[i];
      sp.mesh.visible = true;
      sp.age += dt * (1.05 + atmo.rainIntensity * 0.45);
      if (sp.age >= sp.maxAge) {
        sp.age -= sp.maxAge;
        sp.angle = Math.random() * Math.PI * 2;
        sp.baseRot = Math.random() * Math.PI * 2;
      }
      const t = sp.age / sp.maxAge;
      const yRise = t * sp.speed;
      const rad = sp.radius * (1.0 + t * 0.42);
      const curlAng = sp.angle + t * 1.15 + Math.sin(elapsed * 2.8 + sp.seed) * 0.32;
      // Drift gracefully sideways with breeze so steam NEVER forms vertical marshmallow pillars over the crosshair!
      const lateralDrift = Math.pow(t, 1.2) * (cf.isSummitBeacon ? 2.2 : 1.35);
      sp.mesh.position.set(
        Math.cos(curlAng) * rad + atmo.windDirX * t * t * 0.7 + crossBreezeX * lateralDrift,
        yRise,
        Math.sin(curlAng) * rad + atmo.windDirZ * t * t * 0.7 + crossBreezeZ * lateralDrift
      );
      const sc = (cf.isSummitBeacon ? 0.95 : 0.28) * (0.48 + t * 1.25);
      sp.mesh.scale.set(sc * 1.25, sc * 0.85, 1);
      sp.mesh.lookAt(camLocalX, camLocalY, camLocalZ);
      sp.mesh.rotation.z = sp.baseRot + elapsed * 0.65 * (i % 2 === 0 ? 1 : -1);

      const u = sp.mat.uniforms;
      u.uTime.value = elapsed;
      u.uLife.value = t;
      // Spec: delicate, wispy, translucent (max opacity ~0.22–0.26!)
      u.uIntensity.value = hissStrength * (cf.isSummitBeacon ? 0.24 : 0.22);
      u.uNightFactor.value = nightBoost;
    }
  }
}

export function disposeCampfireVisual(cf: CampfireInstanceVisual): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();
  cf.group.traverse((obj) => {
    if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
      if (!disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m && !disposedMats.has(m)) {
          disposedMats.add(m);
          m.dispose();
        }
      }
    }
  });
}
