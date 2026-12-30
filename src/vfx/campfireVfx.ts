import * as THREE from 'three';
import { AtmosphereState, PlacedStructure, Vec3 } from '../types/game';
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
  light: THREE.PointLight;
  fuelFactor: number;
  litFactor: number;
}

/**
 * Sculpted curved flame sheet geometry (curved gently around Y-axis with clean base y=0..height).
 */
function makeCurvedFlameGeometry(
  radiusBottom: number,
  radiusMid: number,
  height: number,
  arcAngle = 0.72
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
      v < 0.42
        ? THREE.MathUtils.lerp(radiusBottom, radiusMid, v / 0.42)
        : THREE.MathUtils.lerp(radiusMid, 0.035, Math.pow((v - 0.42) / 0.58, 0.88));
    const curveScale = Math.sin(v * Math.PI * 0.85) * 0.25 + 0.75;

    for (let ix = 0; ix <= segsX; ix++) {
      const u = ix / segsX;
      const a = (u - 0.5) * arcAngle;
      const x = Math.sin(a) * r * curveScale;
      const z = (1.0 - Math.cos(a)) * r * 0.55;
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
 * Cinematic roaring multi-layered volumetric GLSL campfire flame shader.
 * Layer types:
 *  0.0 = Outer curling crimson-amber tongues
 *  0.5 = Low wrap-around licking combustion base
 *  1.0 = Mid roaring blazing orange-gold flame body
 *  2.0 = Incandescent white-gold inner core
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
        float hf = pow(h, 1.15);

        // Multi-harmonic turbulent rising flame billows & curling tongue tips
        float gust = 1.0 + uWindSpeed * 1.4 + uRainIntensity * 0.25;
        float w1 = sin(uTime * 9.2 + uSeed * 4.7 + pos.y * 5.2) * 0.16 * hf * gust;
        float w2 = cos(uTime * 13.8 + uSeed * 2.9 + pos.x * 7.4 - uTime * 3.1) * 0.12 * hf;
        float w3 = sin(uTime * 18.5 + uSeed * 6.1 + uv.x * 9.0) * 0.055 * (0.2 + hf);

        float taper = mix(1.16, 0.28, pow(h, 0.82));
        float pulse = 0.86 + 0.24 * uIntensity;
        pos.xz *= taper * pulse;

        // Wind-driven lean & organic curl
        float lean = h * h * (0.24 + uWindSpeed * 0.42);
        pos.x += w1 + w3 + uWindDir.x * lean;
        pos.z += w2 - w3 + uWindDir.y * lean;
        pos.y *= (0.76 + 0.34 * uIntensity) * (0.92 + 0.14 * sin(uTime * 11.8 + uSeed * 3.3) + 0.08 * cos(uTime * 17.3 + uSeed));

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
        float amp = 0.55;
        for (int i = 0; i < 3; i++) {
          v += amp * noise(p);
          p = p * 2.04 + vec2(13.7, 7.1);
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

        float speed = 4.4 + uIntensity * 1.4 + uRainIntensity * 0.6;
        vec2 p1 = vec2(uv.x * 4.2 + uSeed * 5.3, h * 3.1 - uTime * speed);
        vec2 warp = vec2(fbm(p1 * 0.7 + vec2(2.3, -uTime * 1.4)), fbm(p1 * 0.7 - vec2(4.1, uTime * 1.8))) - 0.5;
        float n = fbm(vec2(uv.x * 5.2 + warp.x * 1.15 + uSeed * 3.7, h * 4.2 - uTime * (speed * 1.18) + warp.y * 0.85));

        // Multi-tongue licking silhouette so flame top splits into lively dancing tongues!
        float tongues = 0.5 + 0.5 * sin((uv.x * 2.4 + uSeed * 0.35) * 6.2831 + (n - 0.5) * 3.8);
        float edgeMask = 1.0 - pow(abs(uv.x - 0.5) * 2.0, 1.55);
        float bodyShape = edgeMask * (1.0 - h * 0.88) + (n - 0.44) * (0.62 + h * 0.52) + (tongues - 0.5) * 0.22 * h;

        float alpha = smoothstep(0.10, 0.52, bodyShape) * (1.0 - smoothstep(0.32, 1.0, h)) * smoothstep(0.0, 0.08, h);
        alpha *= clamp(uIntensity * 1.25, 0.0, 1.0);
        if (isBase > 0.5) alpha *= 0.68;

        // Blackbody fire color ramp: crimson base -> curling amber-orange -> blazing gold -> incandescent white-gold core
        vec3 crimson = vec3(2.35, 0.28, 0.04);
        vec3 deepOrange = vec3(4.1, 1.18, 0.14);
        vec3 brightAmber = vec3(5.2, 2.35, 0.38);
        vec3 whiteGold = vec3(6.2, 4.85, 2.55);
        vec3 blueBase = vec3(0.45, 0.72, 1.55);

        vec3 outerCol = mix(deepOrange, crimson, smoothstep(0.18, 0.95, h));
        vec3 midCol = mix(brightAmber, deepOrange, smoothstep(0.32, 1.0, h));
        vec3 coreCol = mix(whiteGold, brightAmber, smoothstep(0.28, 0.96, h));

        vec3 col = outerCol;
        col = mix(col, midCol, clamp(isMid * 0.85 + smoothstep(0.38, 0.84, bodyShape) * 0.65, 0.0, 1.0));
        col = mix(col, coreCol, isCore * smoothstep(0.26, 0.82, bodyShape));

        // Subtle blue-orange combustion collar right at wood base
        float baseCollar = (1.0 - smoothstep(0.02, 0.14, h)) * (1.0 - isCore * 0.5);
        col = mix(col, blueBase * 0.75 + deepOrange * 0.45, baseCollar * 0.45);

        // Extra luminous warmth at starry night so campfire reads heroically against deep indigo dark
        col *= (0.95 + 0.22 * uNightBoost);
        col *= (0.92 + 0.14 * sin(uTime * 14.0 + uSeed * 2.0 + h * 4.0));

        float opacity = alpha * mix(0.70, 0.92, max(isCore, isMid * 0.65));
        gl_FragColor = vec4(col, opacity);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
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
 * Replaces the catastrophic 6-face cube PointLight shadow map with zero-cost animated warmth + grounding!
 */
function createGroundLightPool(
  baseY: number,
  poolRadius: number,
  structureX: number,
  structureZ: number,
  terrain?: ITerrainSystem | null
): { mesh: THREE.Mesh; mat: THREE.ShaderMaterial } {
  const rings = 10;
  const segs = 28;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Center vertex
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
        // Clamp rise/fall smoothly so uneven terrain never pokes awkwardly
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

        // Organic dancing firelight flicker across surrounding grass, stones & snow!
        float ang = atan(vLocalXZ.y, vLocalXZ.x);
        float flick1 = noise(vLocalXZ * 1.45 + vec2(sin(uTime * 2.1) * 0.3, uTime * 0.65));
        float flick2 = sin(ang * 4.0 + uTime * 5.4) * 0.08 + cos(ang * 7.0 - uTime * 3.8) * 0.05;
        float radialFalloff = pow(1.0 - normR, 1.72) * (0.84 + 0.24 * flick1 + flick2);

        // Warm golden-orange firelight pool (rich HDR radiance so it blooms subtly against night & wet ground!)
        float nightGain = 1.0 + uNightBoost * 0.58;
        float rainGain = 1.0 + uRainDamp * 0.22;
        vec3 innerWarm = vec3(3.25, 1.32, 0.32);
        vec3 outerAmber = vec3(1.45, 0.46, 0.10);
        vec3 lightCol = mix(innerWarm, outerAmber, smoothstep(0.12, 0.78, normR));

        // Subtle dark hearth contact-AO ring right beneath the stone fire pit (r < 1.1m)
        float contactAO = (1.0 - smoothstep(0.32, Math.min(1.18, uRadius * 0.28), dist)) * 0.58;
        float warmAlpha = clamp(radialFalloff * (0.54 + 0.26 * uNightBoost) * uIntensity * nightGain * rainGain, 0.0, 0.88);
        float totalAlpha = clamp(max(warmAlpha, contactAO), 0.0, 0.92);

        // Blend dark grounding shadow right at hearth base with luminous warm firelight around it
        float shadowMix = clamp(contactAO / max(totalAlpha, 0.001), 0.0, 1.0) * (1.0 - smoothstep(0.25, 0.95, dist));
        vec3 finalCol = mix(lightCol * (0.85 + 0.35 * uIntensity), vec3(0.035, 0.025, 0.02), shadowMix);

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
 */
function createCharredEmberLogMaterial(
  barkMap: THREE.Texture | null,
  emberCrackUniforms: CampfireInstanceVisual['emberCrackUniforms']
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0x261a13,
    map: barkMap,
    roughness: 0.94,
    metalness: 0.02,
    emissive: new THREE.Color(0xff4408),
    emissiveIntensity: 1.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uEmberTime = emberCrackUniforms.uTime;
    shader.uniforms.uEmberGlow = emberCrackUniforms.uEmberGlow;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLocalLogPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocalLogPos = position;');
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
            vec3 cp = vLocalLogPos * vec3(11.0, 5.5, 11.0);
            float c1 = crackNoise(cp);
            float c2 = crackNoise(cp * 2.3 + vec3(4.2, 1.7, 8.1));
            float vein = 1.0 - smoothstep(0.04, 0.19, abs(c1 - 0.5 + (c2 - 0.5) * 0.22));
            float endChar = smoothstep(0.18, -0.02, abs(vLocalLogPos.y));
            float pulse = 0.76 + 0.24 * sin(uEmberTime * 5.2 + c2 * 6.28) * cos(uEmberTime * 2.9 + c1 * 4.1);
            float intensity = clamp((vein * 1.15 + endChar * 0.45) * uEmberGlow * pulse, 0.0, 1.0);
            totalEmissiveRadiance = mix(vec3(0.0), vec3(3.8, 0.82, 0.10), intensity);
          } else {
            totalEmissiveRadiance = vec3(0.0);
          }
        `
      );
  };
  mat.customProgramCacheKey = () => 'campfire_charred_ember_cracks_v2';
  return mat;
}

/**
 * Custom GLSL glowing fire sparks particle shader (bright incandescent gold-orange fading to deep crimson).
 */
function createFireSparksSystem(
  count: number,
  sparkTex: THREE.Texture | null,
  sizeScale: number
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
    const r = Math.random() * 0.28 * sizeScale;
    const lifeNorm = Math.random();
    positions[i * 3] = Math.cos(ang) * r;
    positions[i * 3 + 1] = 0.25 + lifeNorm * 2.6 * sizeScale;
    positions[i * 3 + 2] = Math.sin(ang) * r;
    meta[i * 3] = lifeNorm;
    meta[i * 3 + 1] = (0.65 + Math.random() * 0.85) * sizeScale;
    meta[i * 3 + 2] = Math.random() * 100.0;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSparkMeta', new THREE.BufferAttribute(meta, 3));

  const uniforms = {
    uIntensity: { value: 1.0 },
    uScale: { value: 1.0 },
  };

  const mat = new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec3 aSparkMeta;
      uniform float uScale;
      varying float vLife;
      varying float vSeed;
      void main() {
        vLife = aSparkMeta.x;
        vSeed = aSparkMeta.z;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPos;
        float size = aSparkMeta.y * (1.0 - vLife * 0.55) * 0.14 * uScale;
        gl_PointSize = clamp(size * 340.0 / max(-mvPos.z, 0.4), 1.5, 18.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uIntensity;
      varying float vLife;
      varying float vSeed;
      void main() {
        if (uIntensity <= 0.02) discard;
        vec2 p = gl_PointCoord - 0.5;
        float r = length(p) * 2.0;
        if (r >= 1.0) discard;
        float core = pow(1.0 - r, 2.1);
        float twinkle = 0.72 + 0.28 * sin(vSeed * 3.1 + vLife * 18.0);
        vec3 hotCol = vec3(5.2, 3.6, 1.45);
        vec3 midCol = vec3(4.0, 1.45, 0.22);
        vec3 coolCol = vec3(1.8, 0.28, 0.04);
        vec3 col = mix(hotCol, midCol, smoothstep(0.0, 0.45, vLife));
        col = mix(col, coolCol, smoothstep(0.45, 1.0, vLife));
        float alpha = core * (1.0 - smoothstep(0.55, 1.0, vLife)) * smoothstep(0.0, 0.08, vLife) * uIntensity * twinkle;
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
 * Custom GLSL volumetric billowing smoke puff shader:
 * Warm-lit amber near flame base -> cool alpine silver-blue higher up!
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
      uOpacity: { value: 0.2 },
      uWarmGlow: { value: 1.0 },
      uNightFactor: { value: 0.0 },
      uRainFactor: { value: 0.0 },
      uBaseColor: { value: new THREE.Color(0.62, 0.66, 0.72) },
      uFlameTint: { value: new THREE.Color(3.1, 1.15, 0.28) },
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

        // Wispy billowing smoke noise erosion
        float n = noise(vUv * 3.8 + vec2(uSeed * 4.3, -uTime * 0.45)) * 0.62
                + noise(vUv * 7.6 - vec2(uTime * 0.32, uSeed * 2.7)) * 0.38;
        float softDisc = pow(1.0 - r, 1.65);
        float billow = smoothstep(0.18, 0.78, softDisc * (0.72 + 0.58 * n));
        float alpha = billow * uOpacity;
        if (alpha < 0.004) discard;

        // Warm-lit amber glow near flame base -> cool alpine silver-blue higher up!
        float warmMask = pow(clamp(1.0 - uHeightNorm * 2.35, 0.0, 1.0), 1.75) * uWarmGlow;
        vec3 upperCol = uBaseColor * (1.0 - uNightFactor * 0.55);
        vec3 warmCol = mix(upperCol, uFlameTint, clamp(warmMask * (0.72 + 0.45 * uNightFactor), 0.0, 1.0));
        // Subtle rain steam brightening near lower smoke
        warmCol = mix(warmCol, vec3(0.75, 0.80, 0.86), uRainFactor * (1.0 - uHeightNorm * 0.6) * 0.28);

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
 * Creates the epic Frostspire Summit Beacon distant-visibility glow halo & towering subtle warm signal column.
 */
function createSummitBeaconAura(): {
  group: THREE.Group;
  haloMat: THREE.ShaderMaterial;
  beamMat: THREE.ShaderMaterial;
} {
  const group = new THREE.Group();
  group.name = 'FrostspireBeaconAura';

  // 1. Wide warm glowing fire halo visible across Mirrorwater Tarn & the entire valley!
  const haloGeo = new THREE.PlaneGeometry(8.2, 8.2);
  haloGeo.translate(0, 1.85, 0);
  const haloMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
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
      uniform float uTime;
      uniform float uIntensity;
      uniform float uNightFactor;
      void main() {
        if (uIntensity <= 0.01) discard;
        vec2 p = (vUv - vec2(0.5, 0.36)) * vec2(2.0, 2.25);
        float r = length(p);
        if (r >= 1.0) discard;
        float glow = pow(1.0 - r, 2.4);
        float flick = 0.88 + 0.12 * sin(uTime * 8.4) * cos(uTime * 5.3);
        vec3 core = vec3(4.6, 2.15, 0.62);
        vec3 outer = vec3(1.8, 0.56, 0.14);
        vec3 col = mix(core, outer, smoothstep(0.05, 0.72, r));
        float alpha = glow * flick * uIntensity * (0.46 + 0.34 * uNightFactor);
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

  // 2. Towering subtle warm volumetric beacon glow rising 14m above Frostspire Summit!
  const beamGeo = new THREE.PlaneGeometry(4.4, 14.5);
  beamGeo.translate(0, 7.25, 0);
  const beamMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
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
      uniform float uTime;
      uniform float uIntensity;
      uniform float uNightFactor;
      void main() {
        if (uIntensity <= 0.01) discard;
        // Soft horizontal gaussian falloff (zero harsh vertical edges!)
        float horiz = exp(-pow(abs(vUv.x - 0.5) * 4.4, 2.0));
        // Smooth vertical fade from bright base above flame to zero at 14m height
        float vert = smoothstep(0.0, 0.14, vUv.y) * pow(1.0 - vUv.y, 1.65);
        float shimmer = 0.84 + 0.16 * sin(vUv.y * 14.0 - uTime * 3.8) * cos(vUv.x * 8.0 + uTime * 1.9);
        vec3 col = mix(vec3(3.4, 1.38, 0.32), vec3(1.6, 0.72, 0.24), vUv.y);
        float alpha = horiz * vert * shimmer * uIntensity * (0.19 + 0.16 * uNightFactor);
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
 * Creates a cinematic volumetric campfire OR epic Frostspire Summit Beacon visual.
 * PERFORMANCE NOTE: PointLight.castShadow is ALWAYS FALSE (saves ~2M triangles & +35-45 FPS!).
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

  const hearthLift = isSummitBeacon ? 0.45 : firePitModel ? 0.08 : 0.0;

  // 1. Soft terrain-hugging radial warm light-pool + contact AO decal on ground beneath fire!
  const poolRadius = isSummitBeacon ? 8.8 : 4.5;
  const lightPool = createGroundLightPool(
    structure.y,
    poolRadius,
    structure.x,
    structure.z,
    terrain
  );
  group.add(lightPool.mesh);

  // 2. Stone hearth ring (castShadow = FALSE ALWAYS!)
  const stoneMat = new THREE.MeshStandardMaterial({
    color: isSummitBeacon ? 0x8d9398 : 0x7c807e,
    map: stoneMap,
    roughness: 0.91,
    metalness: 0.02,
    envMapIntensity: 0.9,
  });

  if (firePitModel) {
    const pitClone = firePitModel.clone(true);
    if (isSummitBeacon) pitClone.scale.multiplyScalar(1.5);
    pitClone.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        // Explicitly enforce castShadow = false on decimated fire_pit stone ring!
        obj.castShadow = false;
        obj.receiveShadow = true;
      }
    });
    group.add(pitClone);
  } else {
    const stoneGeo = new THREE.DodecahedronGeometry(isSummitBeacon ? 0.22 : 0.14, 1);
    const stoneCount = isSummitBeacon ? 14 : 10;
    const baseRingR = isSummitBeacon ? 0.92 : 0.54;
    for (let i = 0; i < stoneCount; i++) {
      const a = (i / stoneCount) * Math.PI * 2;
      const r = baseRingR + Math.sin(i * 3.1) * 0.045;
      const st = new THREE.Mesh(stoneGeo, stoneMat);
      st.position.set(Math.cos(a) * r, (isSummitBeacon ? 0.11 : 0.07) + (i % 2) * 0.02, Math.sin(a) * r);
      st.scale.set(1.14 + (i % 3) * 0.12, 0.72 + (i % 2) * 0.14, 0.96);
      st.rotation.set(i * 0.4, i * 1.1, i * 0.2);
      st.castShadow = false;
      st.receiveShadow = true;
      group.add(st);
    }
  }

  // 3. Glowing charred firewood logs with pulsing red ember cracks + hot coal bed!
  const emberCrackUniforms = {
    uTime: { value: 0 },
    uEmberGlow: { value: structure.lit && structure.fuel > 0 ? 1.0 : 0.0 },
  };
  const charredLogMat = createCharredEmberLogMaterial(barkMap, emberCrackUniforms);

  const emberMat = new THREE.MeshStandardMaterial({
    color: 0x1b110c,
    emissive: new THREE.Color(0xff4a0a),
    emissiveIntensity: 3.8,
    roughness: 0.96,
  });
  const coalRadius = isSummitBeacon ? 0.58 : 0.36;
  const emberBed = new THREE.Mesh(
    new THREE.CylinderGeometry(coalRadius, coalRadius * 1.18, isSummitBeacon ? 0.18 : 0.11, 14),
    emberMat
  );
  emberBed.position.y = (isSummitBeacon ? 0.28 : 0.07) + hearthLift * 0.4;
  emberBed.castShadow = false;
  emberBed.receiveShadow = true;
  group.add(emberBed);

  // Sculpted criss-crossed charred firewood logs (teepee / star lay, castShadow = false!)
  const logCount = isSummitBeacon ? 7 : 5;
  const logLen = isSummitBeacon ? 1.38 : 0.84;
  const logRad = isSummitBeacon ? 0.085 : 0.056;
  const logGeo = new THREE.CylinderGeometry(logRad * 0.84, logRad * 1.12, logLen, 7);
  for (let i = 0; i < logCount; i++) {
    const a = (i / logCount) * Math.PI * 2 + 0.28;
    const log = new THREE.Mesh(logGeo, charredLogMat);
    const spread = isSummitBeacon ? 0.26 : 0.16;
    log.position.set(
      Math.cos(a) * spread,
      (isSummitBeacon ? 0.42 : 0.15) + hearthLift * 0.45 + (i % 2) * (isSummitBeacon ? 0.14 : 0.05),
      Math.sin(a) * spread
    );
    log.rotation.set(0, -a, Math.PI * 0.34);
    log.castShadow = false;
    log.receiveShadow = true;
    group.add(log);
  }

  // Extra glowing charcoal chunks nestled inside hearth
  const coalChunkGeo = new THREE.DodecahedronGeometry(isSummitBeacon ? 0.11 : 0.065, 0);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.4;
    const r = (isSummitBeacon ? 0.34 : 0.2) * (0.55 + (i % 3) * 0.28);
    const chunk = new THREE.Mesh(coalChunkGeo, emberMat);
    chunk.position.set(Math.cos(a) * r, (isSummitBeacon ? 0.36 : 0.11) + hearthLift * 0.4, Math.sin(a) * r);
    chunk.scale.set(1.1, 0.65, 0.95);
    chunk.rotation.set(i * 0.7, i * 1.3, i * 0.4);
    chunk.castShadow = false;
    group.add(chunk);
  }

  // 4. Richer, taller, multi-layered dancing GLSL volumetric flame group!
  const flameScale = isSummitBeacon ? 3.25 : 1.24;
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

  // Generous roaring proportions (built campfire ~1.5m tall; Frostspire Summit Beacon ~4.5m-5.0m tall!)
  const outerFlameGeo = makeCurvedFlameGeometry(0.42 * flameScale, 0.31 * flameScale, 1.38 * flameScale, 0.85);
  const baseWrapGeo = makeCurvedFlameGeometry(0.48 * flameScale, 0.44 * flameScale, 0.56 * flameScale, 1.1);
  const midFlameGeo = makeCurvedFlameGeometry(0.30 * flameScale, 0.22 * flameScale, 1.12 * flameScale, 0.82);
  const coreFlameGeo = makeCurvedFlameGeometry(0.21 * flameScale, 0.16 * flameScale, 0.84 * flameScale, 0.78);

  // Low wrap-around flame licks encircling the charred logs
  const baseLayers = isSummitBeacon ? 3 : 2;
  for (let i = 0; i < baseLayers; i++) {
    const baseMesh = new THREE.Mesh(baseWrapGeo, createVolumetricFlameMaterial(flameUniforms, 1.3 + i * 2.1, 0.5));
    baseMesh.rotation.y = (i / baseLayers) * Math.PI + 0.35;
    baseMesh.position.y = -0.04 * flameScale;
    baseMesh.frustumCulled = false;
    baseMesh.renderOrder = 3;
    flameGroup.add(baseMesh);
  }

  // Outer curling crimson-amber tongues
  const outerCount = isSummitBeacon ? 4 : 3;
  for (let i = 0; i < outerCount; i++) {
    const outer = new THREE.Mesh(outerFlameGeo, createVolumetricFlameMaterial(flameUniforms, i * 1.95 + 0.4, 0.0));
    outer.rotation.y = (i / outerCount) * Math.PI + 0.15;
    outer.frustumCulled = false;
    outer.renderOrder = 3;
    flameGroup.add(outer);
  }

  // Mid blazing golden-orange flame body
  const midCount = isSummitBeacon ? 3 : 2;
  for (let i = 0; i < midCount; i++) {
    const mid = new THREE.Mesh(midFlameGeo, createVolumetricFlameMaterial(flameUniforms, 6.1 + i * 2.3, 1.0));
    mid.rotation.y = (i / midCount) * Math.PI + 0.55;
    mid.frustumCulled = false;
    mid.renderOrder = 3;
    flameGroup.add(mid);
  }

  // Intense white-gold incandescent core
  const coreCount = isSummitBeacon ? 2 : 2;
  for (let i = 0; i < coreCount; i++) {
    const core = new THREE.Mesh(coreFlameGeo, createVolumetricFlameMaterial(flameUniforms, 11.4 + i * 2.6, 2.0));
    core.rotation.y = i * (Math.PI * 0.5) + 0.25;
    core.frustumCulled = false;
    core.renderOrder = 3;
    flameGroup.add(core);
  }
  group.add(flameGroup);

  // 5. Epic Frostspire Summit Beacon distant glow halo & subtle warm signal light column
  let beaconAuraGroup: THREE.Group | null = null;
  let beaconHaloMat: THREE.ShaderMaterial | null = null;
  let beaconBeamMat: THREE.ShaderMaterial | null = null;
  if (isSummitBeacon) {
    const aura = createSummitBeaconAura();
    aura.group.position.y = 0.6;
    beaconAuraGroup = aura.group;
    beaconHaloMat = aura.haloMat;
    beaconBeamMat = aura.beamMat;
    beaconAuraGroup.visible = structure.lit && structure.fuel > 0;
    group.add(beaconAuraGroup);
  }

  // 6. Drifting bright sparks swirling up into the night sky
  const sparkCount = isSummitBeacon ? 128 : 64;
  const sparkScale = isSummitBeacon ? 2.5 : 1.0;
  const sparkSys = createFireSparksSystem(sparkCount, sparkTex, sparkScale);
  group.add(sparkSys.points);

  // 7. Thick wind-bent smoke column (warm-lit amber near flame base, silver-blue higher up!)
  const smokeGroup = new THREE.Group();
  smokeGroup.position.y = (isSummitBeacon ? 1.45 : 0.54) + hearthLift * 0.4;
  const smokePuffs: CampfireInstanceVisual['smokePuffs'] = [];
  const smokePlane = new THREE.PlaneGeometry(1, 1);
  const puffCount = isSummitBeacon ? 15 : 10;
  const smokeScale = isSummitBeacon ? 2.65 : 1.0;
  for (let i = 0; i < puffCount; i++) {
    const seed = i * 1.37 + Math.random() * 3.1;
    const { mat, uniformSeed } = createSmokePuffMaterial(seed);
    const mesh = new THREE.Mesh(smokePlane, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    const maxAge = (3.2 + (i % 4) * 0.55) * (isSummitBeacon ? 1.65 : 1.0);
    const age = (i / puffCount) * maxAge;
    smokeGroup.add(mesh);
    smokePuffs.push({
      mesh,
      mat,
      uniformSeed,
      age,
      maxAge,
      driftX: (Math.random() - 0.5) * 0.24,
      driftZ: (Math.random() - 0.5) * 0.24,
      scaleBase: (0.62 + Math.random() * 0.42) * smokeScale,
      baseRot: Math.random() * Math.PI * 2,
    });
  }
  group.add(smokeGroup);

  // 8. Dynamic flickering warm PointLight — castShadow = FALSE ALWAYS! (Instant +35-45 FPS!)
  const light = new THREE.PointLight(
    isSummitBeacon ? 0xff923c : 0xff8434,
    isSummitBeacon ? 95.0 : 24.0,
    isSummitBeacon ? 68.0 : 26.0,
    isSummitBeacon ? 1.42 : 1.65
  );
  light.position.set(0, (isSummitBeacon ? 2.35 : 0.82) + hearthLift * 0.45, 0);
  light.castShadow = false; // NEVER enable 6-face cube shadows on PointLight!
  group.add(light);

  const initiallyBurning = structure.lit && structure.fuel > 0;
  flameGroup.visible = initiallyBurning;
  sparkSys.points.visible = initiallyBurning;
  light.visible = initiallyBurning;
  if (beaconAuraGroup) beaconAuraGroup.visible = initiallyBurning;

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
  // Keep position synced cleanly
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

  // Glowing pulsing coal bed & charred log ember cracks
  const emberPulse =
    0.76 +
    0.24 * Math.sin(elapsed * 6.4 + structure.x) * Math.cos(elapsed * 3.8) +
    0.1 * Math.sin(elapsed * 13.7);
  cf.emberMat.emissiveIntensity = isBurning ? (2.6 + intensity * 3.4) * emberPulse : 0.14;
  cf.emberCrackUniforms.uTime.value = elapsed;
  cf.emberCrackUniforms.uEmberGlow.value = isBurning ? (0.75 + intensity * 0.65) * emberPulse : cf.fuelFactor * 0.12;

  // Ground warm light-pool + contact AO shader
  const lpU = cf.lightPoolMat.uniforms;
  lpU.uTime.value = elapsed;
  lpU.uIntensity.value = isBurning ? intensity : 0.08;
  lpU.uNightBoost.value = nightBoost;
  lpU.uRainDamp.value = atmo.rainIntensity;

  // Epic Frostspire Summit Beacon aura & towering warm glow column
  if (cf.isSummitBeacon && cf.beaconHaloMat && cf.beaconBeamMat) {
    cf.beaconHaloMat.uniforms.uTime.value = elapsed;
    cf.beaconHaloMat.uniforms.uIntensity.value = intensity;
    cf.beaconHaloMat.uniforms.uNightFactor.value = nightBoost;
    cf.beaconBeamMat.uniforms.uTime.value = elapsed;
    cf.beaconBeamMat.uniforms.uIntensity.value = intensity;
    cf.beaconBeamMat.uniforms.uNightFactor.value = nightBoost;
  }

  // Flickering warm PointLight — STRICTLY castShadow = FALSE ALWAYS!
  const distToCam = Math.hypot(structure.x - cameraPos.x, structure.z - cameraPos.z);
  cf.light.castShadow = false;
  const lightVisibleDist = cf.isSummitBeacon ? 125.0 : 58.0;
  cf.light.visible = isBurning && distToCam < lightVisibleDist;
  if (isBurning) {
    const flick =
      0.86 +
      0.14 * Math.sin(elapsed * 19.1 + structure.z) +
      0.09 * Math.cos(elapsed * 31.4 + structure.x) +
      0.07 * Math.sin(elapsed * 11.2);
    // Stronger luminous contrast at night so campfire warmly illuminates the dark alpine shore!
    const nightMult = atmo.isNight ? 1.85 : atmo.weather === 'rain' || atmo.weather === 'storm' ? 1.38 : 1.05;
    const rainDamp = 1.0 - atmo.rainIntensity * 0.12;
    const baseLight = cf.isSummitBeacon ? 68.0 + intensity * 52.0 : 16.5 + intensity * 16.5;
    cf.light.intensity = baseLight * flick * nightMult * rainDamp;

    const jitterScale = cf.isSummitBeacon ? 0.12 : 0.04;
    const baseLightY = cf.isSummitBeacon ? 2.35 : 0.78;
    cf.light.position.set(
      Math.sin(elapsed * 13.1) * jitterScale,
      baseLightY + Math.sin(elapsed * 17.9) * jitterScale,
      Math.cos(elapsed * 15.3) * jitterScale
    );
  }

  // Swirling bright sparks rising into the night sky
  if (isBurning) {
    cf.sparkUniforms.uIntensity.value = Math.min(1.25, intensity * 1.15);
    const posAttr = cf.sparks.geometry.attributes.position as THREE.BufferAttribute;
    const metaAttr = cf.sparks.geometry.attributes.aSparkMeta as THREE.BufferAttribute;
    const windStrength = cf.isSummitBeacon ? 1.65 : 1.0;
    const windX = atmo.windDirX * (0.28 + atmo.windSpeed * 0.85) * windStrength;
    const windZ = atmo.windDirZ * (0.28 + atmo.windSpeed * 0.85) * windStrength;
    const rainDouse = 1.0 - atmo.rainIntensity * 0.35;
    const maxRiseY = cf.isSummitBeacon ? 10.8 : 3.1;
    const baseR = cf.isSummitBeacon ? 0.72 : 0.22;
    const riseMult = cf.isSummitBeacon ? 2.15 : 1.0;

    for (let i = 0; i < posAttr.count; i++) {
      let sx = posAttr.getX(i);
      let sy = posAttr.getY(i);
      let sz = posAttr.getZ(i);
      let lifeNorm = metaAttr.getX(i);
      const speed = (0.78 + (i % 5) * 0.18) * riseMult * Math.max(0.35, intensity) * rainDouse;
      sy += dt * speed;
      lifeNorm = Math.min(1.0, lifeNorm + dt * (0.32 / Math.sqrt(riseMult)) * Math.max(0.4, intensity));

      // Gentle helical swirl + wind drift
      const swirl = Math.sin(elapsed * 3.8 + i * 2.13) * 0.22 * (cf.isSummitBeacon ? 1.8 : 1.0);
      sx += (windX + swirl) * dt;
      sz += (windZ + Math.cos(elapsed * 3.4 + i * 1.71) * 0.2 * (cf.isSummitBeacon ? 1.8 : 1.0)) * dt;

      if (sy > maxRiseY + (i % 4) * 0.45 || lifeNorm >= 1.0) {
        const a = (i * 2.399963 + elapsed * 1.4) % (Math.PI * 2);
        const r = baseR * (0.35 + (i % 5) * 0.18);
        sx = Math.cos(a) * r;
        sy = (cf.isSummitBeacon ? 0.8 : 0.25) + Math.random() * (cf.isSummitBeacon ? 2.2 : 0.35);
        sz = Math.sin(a) * r;
        lifeNorm = 0.0;
      }
      posAttr.setXYZ(i, sx, sy, sz);
      metaAttr.setX(i, lifeNorm);
    }
    posAttr.needsUpdate = true;
    metaAttr.needsUpdate = true;
  }

  // Thick wind-bent rising smoke column (warm-lit amber near flame base -> cool silver-blue higher up!)
  const smokeRise = cf.isSummitBeacon ? 15.5 : 5.0;
  const windX = atmo.windDirX * (0.5 + atmo.windSpeed * 1.75) * (cf.isSummitBeacon ? 2.6 : 1.0);
  const windZ = atmo.windDirZ * (0.5 + atmo.windSpeed * 1.75) * (cf.isSummitBeacon ? 2.6 : 1.0);
  const camLocalX = cameraPos.x - structure.x;
  const camLocalY = cameraPos.y - structure.y;
  const camLocalZ = cameraPos.z - structure.z;

  // Base alpine silver-blue smoke tint (cooler/bluer at night, damp silvery in rain)
  let baseSmokeR = 0.64;
  let baseSmokeG = 0.70;
  let baseSmokeB = 0.78;
  if (atmo.isNight) {
    baseSmokeR = 0.34;
    baseSmokeG = 0.43;
    baseSmokeB = 0.58;
  } else if (atmo.rainIntensity > 0.35) {
    baseSmokeR = 0.58;
    baseSmokeG = 0.63;
    baseSmokeB = 0.69;
  }

  for (let i = 0; i < cf.smokePuffs.length; i++) {
    const puff = cf.smokePuffs[i];
    puff.age += dt * (isBurning ? 1.0 : 0.55);
    if (puff.age >= puff.maxAge) {
      puff.age -= puff.maxAge;
      puff.driftX = (Math.random() - 0.5) * 0.22;
      puff.driftZ = (Math.random() - 0.5) * 0.22;
    }
    const t = puff.age / puff.maxAge;
    const riseY = t * (isBurning ? smokeRise : smokeRise * 0.45);
    const horiz = t * t;

    puff.mesh.position.set(
      puff.driftX + windX * horiz * (cf.isSummitBeacon ? 3.8 : 2.2) + Math.sin(elapsed * 1.7 + puff.age * 2.3) * 0.18 * t,
      riseY,
      puff.driftZ + windZ * horiz * (cf.isSummitBeacon ? 3.8 : 2.2) + Math.cos(elapsed * 1.4 + puff.age * 2.0) * 0.18 * t
    );
    const sc = puff.scaleBase * (0.45 + t * 3.1) * (0.76 + intensity * 0.46);
    puff.mesh.scale.set(sc, sc, 1);
    puff.mesh.lookAt(camLocalX, camLocalY, camLocalZ);
    puff.mesh.rotation.z = puff.baseRot + elapsed * 0.22 * (i % 2 === 0 ? 1 : -1);

    const fadeIn = Math.min(1, t * 4.2);
    const fadeOut = Math.pow(Math.max(0, 1.0 - t), 1.25);
    const u = puff.mat.uniforms;
    u.uTime.value = elapsed;
    u.uHeightNorm.value = t;
    u.uWarmGlow.value = isBurning ? (0.75 + 0.25 * Math.sin(elapsed * 11.3 + i)) * intensity : 0.0;
    u.uNightFactor.value = nightBoost;
    u.uRainFactor.value = atmo.rainIntensity;
    u.uBaseColor.value.setRGB(baseSmokeR, baseSmokeG, baseSmokeB);
    u.uOpacity.value =
      fadeIn *
      fadeOut *
      (isBurning ? (cf.isSummitBeacon ? 0.34 : 0.27) + intensity * 0.16 : 0.09);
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
