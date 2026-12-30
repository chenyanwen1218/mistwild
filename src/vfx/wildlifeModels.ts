import * as THREE from 'three';
import {
  AtmosphereState,
  Vec3,
  WildlifeEntity,
  WORLD_CONFIG,
} from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';

// ============================================================================
// STRICT DRY-LAND CONSTANTS (NEVER ALLOW DEER HOOVES IN MIRRORWATER TARN!)
// ============================================================================

/** Minimum signed distance from Mirrorwater Tarn shore — strictly >= 2.2m EVERY frame! */
export const MIN_DEER_LAKE_SDF = 2.25;
/** Minimum terrain height for deer hooves — strictly >= 0.45m (WaterSystem renders up to +0.14m + waves)! */
export const MIN_DEER_GROUND_Y = 0.48;
/** Minimum distance from mountain creek banks for deer hooves. */
export const MIN_DEER_CREEK_DIST = 2.4;

export interface DeerRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  bones: THREE.Bone[];
  coatMesh: THREE.SkinnedMesh;
  detailMesh: THREE.SkinnedMesh;
  antlerMesh: THREE.SkinnedMesh | null;
  legs: Array<{
    upperBone: THREE.Bone;
    lowerBone: THREE.Bone;
    phaseOffset: number;
    side: number;
    isFront: boolean;
  }>;
  fleeTargetAngle: number;
  wanderTimer: number;
  alertTimer: number;
  turnRate: number;
  hoofStepTimer: number;
  fleeDuration: number;
  startleFleeTimer: number;
  isBuck: boolean;
  baseScale: number;
  neckRestPos: THREE.Vector3;
  headRestPos: THREE.Vector3;
  deadRoll: number;
  /** Seconds remaining before an unharvested deer corpse despawns (120s). */
  corpseTimer: number;
  /** Tracks transition from alive -> dead so grounded collapse animation triggers cleanly once. */
  wasDead: boolean;
  /** 0..1 smooth grounded collapse progress when shot. */
  collapseProgress: number;
}

export interface BirdRig {
  index: number;
  scale: number;
  isEagle: boolean;
  orbitCenterX: number;
  orbitCenterZ: number;
  orbitRadius: number;
  orbitAltitude: number;
  baseAltitude: number;
  orbitSpeed: number;
  orbitPhase: number;
  startleTimer: number;
  startleSoundCooldown: number;
  /** Active duration (seconds) of dramatic coordinated flock crossing across Mirrorwater Tarn! */
  lakeCrossingTimer: number;
  lakeCrossingPhase: number;
  lastHealth: number;
  flapSpeed: number;
  currentFlapAngle: number;
  bankAngle: number;
  tumbleRotX: number;
  tumbleRotZ: number;
  hitRadius: number;
  /** Seconds remaining before an unharvested grounded bird corpse despawns (120s). */
  corpseTimer: number;
  wasDead: boolean;
  fallTargetX: number;
  fallTargetZ: number;
  hasFallTarget: boolean;
}

export interface FishRig {
  slotIndex: number;
  bodyScale: number;
  orbitRadiusX: number;
  orbitRadiusZ: number;
  centerX: number;
  centerZ: number;
  depthOffset: number;
  swimSpeed: number;
  swimPhase: number;
  nextRippleTimer: number;
  spookTimer: number;
  /** Seconds remaining floating belly-up on the lake surface (20s before sinking!). */
  deadFloatTimer: number;
  isFloatingDead: boolean;
  sinkOffsetY: number;
  driftX: number;
  driftZ: number;
  tailWagAngle: number;
}

export interface WildlifeRuntime {
  entity: WildlifeEntity;
  deer?: DeerRig;
  bird?: BirdRig;
  fish?: FishRig;
}

export interface WildlifeUpdateContext {
  campfires?: ReadonlyArray<{ x: number; y: number; z: number; lit: boolean; fuel?: number }>;
  torchLit?: boolean;
  summitBeaconLit?: boolean;
  summitBeaconPos?: Vec3;
  onWildlifeSound?: (sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void;
}

export interface DeerSharedPalette {
  coat: THREE.MeshStandardMaterial;
  antler: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  contactShadowTex: THREE.Texture;
  coatUniforms: {
    uDeerNightFactor: { value: number };
    uDeerRimStrength: { value: number };
  };
  ownedTextures: THREE.Texture[];
}

export interface DeerContactShadowSystem {
  mesh: THREE.InstancedMesh;
  dummy: THREE.Object3D;
  count: number;
}

export interface BirdInstancedFlock {
  bodyInstanced: THREE.InstancedMesh;
  wingsInstanced: THREE.InstancedMesh;
  wingFlapAttr: THREE.InstancedBufferAttribute;
  count: number;
  ownedGeometries: THREE.BufferGeometry[];
  ownedMaterials: THREE.MeshStandardMaterial[];
}

export interface FishInstancedSchool {
  bodyInstanced: THREE.InstancedMesh;
  tailInstanced: THREE.InstancedMesh;
  tailWagAttr: THREE.InstancedBufferAttribute;
  maxSlots: number;
  ownedGeometries: THREE.BufferGeometry[];
  ownedMaterials: THREE.MeshStandardMaterial[];
}

export const LIVING_FISH_COUNT = 16; // 16 visible alpine lake trout (including drowned-pine & shallow schools!)
export const MAX_FISH_SLOTS = 20; // 16 living Mirrorwater Tarn trout + up to 4 simultaneous floating dead fish!

// Reusable scratch objects (zero per-frame GC)
const _tmpMat4 = new THREE.Matrix4();
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3();
const _tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _tmpColor = new THREE.Color();
const _hiddenMat4 = new THREE.Matrix4().makeScale(0, 0, 0);

// ============================================================================
// DETERMINISTIC RNG & GEOMETRY MERGING HELPERS
// ============================================================================

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Merges multiple BufferGeometries (position, normal, color, uv) into a single crisp BufferGeometry
 * with optional rigid bone binding for THREE.SkinnedMesh!
 */
function mergeColoredGeometries(
  parts: THREE.BufferGeometry[],
  bindBoneIndex?: number
): THREE.BufferGeometry {
  let totalVerts = 0;
  let totalIndices = 0;
  for (const g of parts) {
    totalVerts += g.attributes.position.count;
    totalIndices += g.index ? g.index.count : g.attributes.position.count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const indices = new Uint32Array(totalIndices);
  const hasSkinAttrs =
    bindBoneIndex !== undefined ||
    parts.some((g) => Boolean(g.attributes.skinIndex && g.attributes.skinWeight));
  const skinIndices = hasSkinAttrs ? new Uint16Array(totalVerts * 4) : null;
  const skinWeights = hasSkinAttrs ? new Float32Array(totalVerts * 4) : null;

  let vOff = 0;
  let iOff = 0;

  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const col = g.attributes.color as THREE.BufferAttribute | undefined;
    const uv = g.attributes.uv as THREE.BufferAttribute | undefined;
    const gSkinIdx = g.attributes.skinIndex as THREE.BufferAttribute | undefined;
    const gSkinWgt = g.attributes.skinWeight as THREE.BufferAttribute | undefined;

    positions.set(pos.array as Float32Array, vOff * 3);
    normals.set(norm.array as Float32Array, vOff * 3);
    if (col) {
      colors.set(col.array as Float32Array, vOff * 3);
    } else {
      colors.fill(1.0, vOff * 3, (vOff + pos.count) * 3);
    }
    if (uv) {
      uvs.set(uv.array as Float32Array, vOff * 2);
    }

    if (skinIndices && skinWeights) {
      if (bindBoneIndex !== undefined) {
        for (let i = 0; i < pos.count; i++) {
          const vi = (vOff + i) * 4;
          skinIndices[vi] = bindBoneIndex;
          skinIndices[vi + 1] = 0;
          skinIndices[vi + 2] = 0;
          skinIndices[vi + 3] = 0;
          skinWeights[vi] = 1.0;
          skinWeights[vi + 1] = 0.0;
          skinWeights[vi + 2] = 0.0;
          skinWeights[vi + 3] = 0.0;
        }
      } else if (gSkinIdx && gSkinWgt) {
        for (let i = 0; i < pos.count; i++) {
          const vi = (vOff + i) * 4;
          skinIndices[vi] = gSkinIdx.getX(i);
          skinIndices[vi + 1] = gSkinIdx.getY(i);
          skinIndices[vi + 2] = gSkinIdx.getZ(i);
          skinIndices[vi + 3] = gSkinIdx.getW(i);
          skinWeights[vi] = gSkinWgt.getX(i);
          skinWeights[vi + 1] = gSkinWgt.getY(i);
          skinWeights[vi + 2] = gSkinWgt.getZ(i);
          skinWeights[vi + 3] = gSkinWgt.getW(i);
        }
      } else {
        for (let i = 0; i < pos.count; i++) {
          const vi = (vOff + i) * 4;
          skinIndices[vi] = 0;
          skinWeights[vi] = 1.0;
        }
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
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  if (skinIndices && skinWeights) {
    merged.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndices, 4));
    merged.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeights, 4));
  }
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Paints vertex colors onto a geometry in-place.
 */
function paintGeometryColor(
  geo: THREE.BufferGeometry,
  fn: (x: number, y: number, z: number, idx: number) => [number, number, number]
): THREE.BufferGeometry {
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const col = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const [r, g, b] = fn(pos.getX(i), pos.getY(i), pos.getZ(i), i);
    col[i * 3] = r;
    col[i * 3 + 1] = g;
    col[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/**
 * Builds a smooth tapered tubular branch along a 3D CatmullRomCurve3 (used for organic curving antlers).
 */
function buildTaperedTube(
  curve: THREE.Curve<THREE.Vector3>,
  segments: number,
  radialSegs: number,
  radiusStart: number,
  radiusEnd: number,
  colorStart: [number, number, number],
  colorEnd: [number, number, number]
): THREE.BufferGeometry {
  const frames = curve.computeFrenetFrames(segments, false);
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const pt = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (let i = 0; i <= segments; i++) {
    const t = i / segments;
    curve.getPoint(t, pt);
    const rad = THREE.MathUtils.lerp(radiusStart, radiusEnd, Math.pow(t, 0.85));
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const cr = THREE.MathUtils.lerp(colorStart[0], colorEnd[0], t);
    const cg = THREE.MathUtils.lerp(colorStart[1], colorEnd[1], t);
    const cb = THREE.MathUtils.lerp(colorStart[2], colorEnd[2], t);

    for (let j = 0; j <= radialSegs; j++) {
      const v = (j / radialSegs) * Math.PI * 2;
      const sin = Math.sin(v);
      const cos = -Math.cos(v);
      normal.x = cos * N.x + sin * B.x;
      normal.y = cos * N.y + sin * B.y;
      normal.z = cos * N.z + sin * B.z;
      normals.push(normal.x, normal.y, normal.z);
      positions.push(pt.x + rad * normal.x, pt.y + rad * normal.y, pt.z + rad * normal.z);
      colors.push(cr, cg, cb);
      uvs.push(j / radialSegs, t);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const tipIdx = positions.length / 3;
  const tipPt = curve.getPoint(1.0);
  positions.push(tipPt.x, tipPt.y, tipPt.z);
  const tipTan = frames.tangents[segments];
  normals.push(tipTan.x, tipTan.y, tipTan.z);
  colors.push(colorEnd[0], colorEnd[1], colorEnd[2]);
  uvs.push(0.5, 1.0);
  const lastRing = segments * stride;
  for (let j = 0; j < radialSegs; j++) {
    indices.push(lastRing + j, lastRing + j + 1, tipIdx);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

// ============================================================================
// PROCEDURAL ALPINE RED DEER FUR-GRAIN PBR COAT WITH SUBTLE RIM-LIGHTING
// ============================================================================

/**
 * Generates procedural fur-grain PBR textures (albedo + subtle fur-strand normal + roughness),
 * subtle Fresnel fur rim-lighting shader enhancement, and shared instanced contact shadow texture!
 */
export function createDeerSharedPalette(): DeerSharedPalette {
  const size = 256;

  // 1. Fine directional alpine fur-grain albedo
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const actx = albedoCanvas.getContext('2d')!;
  actx.fillStyle = '#e6d9ca';
  actx.fillRect(0, 0, size, size);

  const rng = createRng(44019);
  for (let i = 0; i < 2400; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 6 + rng() * 18;
    const ang = (rng() - 0.5) * 0.22;
    const shade = 194 + Math.floor(rng() * 54);
    actx.strokeStyle = `rgba(${shade}, ${shade - 10}, ${shade - 20}, 0.34)`;
    actx.lineWidth = 1 + rng() * 1.1;
    actx.beginPath();
    actx.moveTo(x, y);
    actx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    actx.stroke();
  }
  for (let i = 0; i < 60; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 10 + rng() * 26;
    const grad = actx.createRadialGradient(x, y, 1, x, y, r);
    const warm = rng() > 0.5;
    grad.addColorStop(0, warm ? 'rgba(255,246,232,0.16)' : 'rgba(138,108,84,0.16)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    actx.fillStyle = grad;
    actx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const furAlbedo = new THREE.CanvasTexture(albedoCanvas);
  furAlbedo.colorSpace = THREE.SRGBColorSpace;
  furAlbedo.wrapS = THREE.RepeatWrapping;
  furAlbedo.wrapT = THREE.RepeatWrapping;
  furAlbedo.repeat.set(2, 2);
  furAlbedo.needsUpdate = true;

  // 2. Procedural fur-grain normal map
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nctx = normalCanvas.getContext('2d')!;
  const hBuf = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const strand =
        Math.sin(y * 1.15 + Math.sin(x * 0.08) * 2.4) * 0.45 +
        Math.sin(y * 2.7 + x * 0.25) * 0.25 +
        Math.cos(x * 0.14 + y * 0.09) * 0.3;
      hBuf[y * size + x] = strand;
    }
  }
  const nImg = nctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      const dx = (hBuf[y * size + xp] - hBuf[y * size + xm]) * 0.55;
      const dy = (hBuf[yp * size + x] - hBuf[ym * size + x]) * 0.85;
      const nz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, nz);
      const idx = (y * size + x) * 4;
      nImg.data[idx] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      nImg.data[idx + 3] = 255;
    }
  }
  nctx.putImageData(nImg, 0, 0);
  const furNormal = new THREE.CanvasTexture(normalCanvas);
  furNormal.colorSpace = THREE.NoColorSpace;
  furNormal.wrapS = THREE.RepeatWrapping;
  furNormal.wrapT = THREE.RepeatWrapping;
  furNormal.repeat.set(2, 2);
  furNormal.needsUpdate = true;

  // 3. Matte fur roughness map (~0.82..0.94)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = 128;
  roughCanvas.height = 128;
  const rctx = roughCanvas.getContext('2d')!;
  const rImg = rctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const v = 210 + Math.floor(Math.sin(y * 0.8 + Math.sin(x * 0.25) * 2.0) * 14);
      const idx = (y * 128 + x) * 4;
      rImg.data[idx] = v;
      rImg.data[idx + 1] = v;
      rImg.data[idx + 2] = v;
      rImg.data[idx + 3] = 255;
    }
  }
  rctx.putImageData(rImg, 0, 0);
  const furRoughness = new THREE.CanvasTexture(roughCanvas);
  furRoughness.colorSpace = THREE.NoColorSpace;
  furRoughness.wrapS = THREE.RepeatWrapping;
  furRoughness.wrapT = THREE.RepeatWrapping;
  furRoughness.repeat.set(2, 2);
  furRoughness.needsUpdate = true;

  // 4. Soft grounded contact shadow texture beneath deer hooves (natural deep forest-earth AO falloff!)
  const shCanvas = document.createElement('canvas');
  shCanvas.width = 128;
  shCanvas.height = 128;
  const sctx = shCanvas.getContext('2d')!;
  const sg = sctx.createRadialGradient(64, 64, 8, 64, 64, 62);
  sg.addColorStop(0, 'rgba(6, 10, 6, 0.78)');
  sg.addColorStop(0.36, 'rgba(10, 15, 10, 0.48)');
  sg.addColorStop(0.70, 'rgba(12, 18, 12, 0.18)');
  sg.addColorStop(1, 'rgba(12, 18, 12, 0)');
  sctx.fillStyle = sg;
  sctx.fillRect(0, 0, 128, 128);
  const contactShadowTex = new THREE.CanvasTexture(shCanvas);
  contactShadowTex.colorSpace = THREE.SRGBColorSpace;
  contactShadowTex.needsUpdate = true;

  const coatUniforms = {
    uDeerNightFactor: { value: 0.0 },
    uDeerRimStrength: { value: 0.28 },
  };

  const coat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: furAlbedo,
    normalMap: furNormal,
    normalScale: new THREE.Vector2(0.82, 0.82),
    roughnessMap: furRoughness,
    roughness: 0.88,
    metalness: 0.02,
    envMapIntensity: 0.85,
  });

  // Subtle alpine fur rim-lighting (Fresnel grazing coat sheen — warm sunlit rim by day, silver-blue moonlit rim by night!)
  coat.onBeforeCompile = (shader) => {
    shader.uniforms.uDeerNightFactor = coatUniforms.uDeerNightFactor;
    shader.uniforms.uDeerRimStrength = coatUniforms.uDeerRimStrength;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        '#include <common>\nuniform float uDeerNightFactor;\nuniform float uDeerRimStrength;'
      )
      .replace(
        '#include <opaque_fragment>',
        /* glsl */ `
          float furRim = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.1);
          vec3 sunlitFurRim = vec3(0.48, 0.38, 0.26);
          vec3 moonlitFurRim = vec3(0.10, 0.16, 0.26);
          vec3 rimTint = mix(sunlitFurRim, moonlitFurRim, uDeerNightFactor);
          outgoingLight += rimTint * furRim * uDeerRimStrength;
          #include <opaque_fragment>
        `
      );
  };
  coat.customProgramCacheKey = () => 'alpine_red_deer_fur_rim_v3';

  const antler = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.70,
    metalness: 0.04,
    envMapIntensity: 0.82,
  });

  const dark = new THREE.MeshStandardMaterial({
    color: 0x140f0c,
    roughness: 0.22,
    metalness: 0.08,
    envMapIntensity: 1.35,
  });

  return {
    coat,
    antler,
    dark,
    contactShadowTex,
    coatUniforms,
    ownedTextures: [furAlbedo, furNormal, furRoughness, contactShadowTex],
  };
}

/**
 * Shared 1-Draw-Call InstancedMesh for ALL 6 deer grounded contact shadows!
 * Anchored to terrain slope with polygonOffset so deer look firmly planted on meadow grass!
 */
export function createDeerContactShadowSystem(
  count: number,
  palette: DeerSharedPalette
): DeerContactShadowSystem {
  const geo = new THREE.PlaneGeometry(1.54, 2.40);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x0f1710,
    map: palette.contactShadowTex,
    transparent: true,
    opacity: 0.64,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 1;
  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  dummy.scale.setScalar(0.001);
  dummy.updateMatrix();
  for (let i = 0; i < count; i++) {
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.instanceMatrix.needsUpdate = true;
  return { mesh, dummy, count };
}

// ============================================================================
// ANATOMICALLY SCULPTED ALPINE RED DEER (3 DC PER DEER VIA SKINNED MESH!)
// ============================================================================

function geoFromArrays(
  positions: number[],
  colors: number[],
  uvs: number[],
  indices: number[]
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Muscular deep-chested alpine red-deer torso (rest pose in deer-local bind space!).
 * Proud muscular withers & shoulder collar blending smoothly into the shorter sloping neck!
 */
function buildDeerTorsoBindGeometry(isBuck: boolean): THREE.BufferGeometry {
  const stations: Array<{
    z: number;
    yCenter: number;
    rx: number;
    ryTop: number;
    ryBot: number;
  }> = [
    { z: -0.64, yCenter: 0.94, rx: 0.08, ryTop: 0.10, ryBot: 0.10 }, // Rump center / tail root
    { z: -0.54, yCenter: 0.95, rx: 0.20, ryTop: 0.18, ryBot: 0.20 }, // Muscular hindquarters (pale buff patch!)
    { z: -0.38, yCenter: 0.96, rx: isBuck ? 0.26 : 0.22, ryTop: 0.22, ryBot: 0.23 }, // Haunch
    { z: -0.18, yCenter: 0.97, rx: isBuck ? 0.23 : 0.21, ryTop: 0.20, ryBot: 0.20 }, // Athletic flank
    { z: 0.04, yCenter: 0.95, rx: isBuck ? 0.25 : 0.22, ryTop: 0.22, ryBot: 0.24 }, // Deep ribcage barrel
    { z: 0.24, yCenter: 0.97, rx: isBuck ? 0.29 : 0.24, ryTop: isBuck ? 0.28 : 0.24, ryBot: isBuck ? 0.29 : 0.25 }, // Powerful muscular chest & withers hump!
    { z: 0.39, yCenter: 1.00, rx: isBuck ? 0.25 : 0.21, ryTop: isBuck ? 0.25 : 0.22, ryBot: 0.24 }, // Broad sloping shoulder collar
    { z: 0.49, yCenter: 1.02, rx: isBuck ? 0.16 : 0.13, ryTop: 0.16, ryBot: 0.15 }, // Seamless neck-base join
  ];

  const circSegs = 14;
  const ringCount = stations.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Rich authentic European Alpine Red Deer (Cervus elaphus) coat tones
  const colFlank: [number, number, number] = isBuck ? [0.54, 0.32, 0.18] : [0.59, 0.39, 0.23];
  const colShoulder: [number, number, number] = isBuck ? [0.38, 0.22, 0.13] : [0.50, 0.32, 0.19];
  const colDorsal: [number, number, number] = [0.18, 0.11, 0.07];
  const colBelly: [number, number, number] = [0.80, 0.72, 0.60];
  const colRump: [number, number, number] = [0.88, 0.79, 0.64];

  for (let i = 0; i < ringCount; i++) {
    const s = stations[i];
    const vCoord = i / (ringCount - 1);
    for (let j = 0; j <= circSegs; j++) {
      const uCoord = j / circSegs;
      const theta = uCoord * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const ry = cosT >= 0 ? s.ryTop : s.ryBot;
      const x = sinT * s.rx;
      const y = s.yCenter + cosT * ry;
      const z = s.z;
      positions.push(x, y, z);
      uvs.push(vCoord, uCoord);

      let r = colFlank[0];
      let g = colFlank[1];
      let b = colFlank[2];

      // Subtle darker muscular stag shoulder mantle
      const shoulderMask = THREE.MathUtils.smoothstep(z, 0.18, 0.44) * THREE.MathUtils.smoothstep(cosT, -0.25, 0.65);
      r = THREE.MathUtils.lerp(r, colShoulder[0], shoulderMask * 0.62);
      g = THREE.MathUtils.lerp(g, colShoulder[1], shoulderMask * 0.62);
      b = THREE.MathUtils.lerp(b, colShoulder[2], shoulderMask * 0.62);

      // Dark dorsal stripe along spine
      const dorsalMask = THREE.MathUtils.smoothstep(cosT, 0.72, 0.98);
      r = THREE.MathUtils.lerp(r, colDorsal[0], dorsalMask * 0.85);
      g = THREE.MathUtils.lerp(g, colDorsal[1], dorsalMask * 0.85);
      b = THREE.MathUtils.lerp(b, colDorsal[2], dorsalMask * 0.85);

      // Pale creamy underbelly & inner lower flank
      const bellyMask = THREE.MathUtils.smoothstep(-cosT, 0.35, 0.92);
      r = THREE.MathUtils.lerp(r, colBelly[0], bellyMask * 0.80);
      g = THREE.MathUtils.lerp(g, colBelly[1], bellyMask * 0.80);
      b = THREE.MathUtils.lerp(b, colBelly[2], bellyMask * 0.80);

      // Iconic pale buff alpine red deer rump patch
      const rumpLong = THREE.MathUtils.smoothstep(-z, 0.42, 0.64);
      const rumpHeight = 1.0 - THREE.MathUtils.smoothstep(Math.abs(cosT), 0.35, 0.92);
      const rumpMask = rumpLong * (0.45 + 0.55 * rumpHeight);
      r = THREE.MathUtils.lerp(r, colRump[0], rumpMask * 0.90);
      g = THREE.MathUtils.lerp(g, colRump[1], rumpMask * 0.90);
      b = THREE.MathUtils.lerp(b, colRump[2], rumpMask * 0.90);

      colors.push(r, g, b);
    }
  }

  const stride = circSegs + 1;
  for (let i = 0; i < ringCount - 1; i++) {
    for (let j = 0; j < circSegs; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const backCenterIdx = positions.length / 3;
  positions.push(0, 0.93, -0.66);
  uvs.push(0, 0.5);
  colors.push(colRump[0], colRump[1], colRump[2]);
  for (let j = 0; j < circSegs; j++) indices.push(backCenterIdx, j + 1, j);

  const frontCenterIdx = positions.length / 3;
  positions.push(0, 1.02, 0.50);
  uvs.push(1, 0.5);
  colors.push(colShoulder[0], colShoulder[1], colShoulder[2]);
  const frontRingStart = (ringCount - 1) * stride;
  for (let j = 0; j < circSegs; j++) indices.push(frontCenterIdx, frontRingStart + j, frontRingStart + j + 1);

  return geoFromArrays(positions, colors, uvs, indices);
}

/**
 * UPGRADED: Shorter, more muscular sloping Alpine Red Deer neck!
 * Completely replaces the stiff vertical "giraffe tube" silhouette with a powerful, broad-chested,
 * forward-sloping stag neck featuring a subtle throat ruff and warm creamy throat patch.
 */
function buildDeerNeckBindGeometry(isBuck: boolean, neckBasePos: THREE.Vector3): THREE.BufferGeometry {
  const segs = 7;
  const circ = 12;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Shorter, thicker, sloping forward ~38 degrees out of the muscular shoulder collar (NOT a vertical pole!)
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.08, -0.10),
    new THREE.Vector3(0, 0.08, 0.04),
    new THREE.Vector3(0, 0.20, 0.16),
    new THREE.Vector3(0, 0.29, 0.25),
  ]);
  const frames = curve.computeFrenetFrames(segs, false);

  const coatDark: [number, number, number] = isBuck ? [0.36, 0.21, 0.12] : [0.52, 0.33, 0.20];
  const throatPale: [number, number, number] = [0.78, 0.69, 0.57];
  const maneRidge: [number, number, number] = isBuck ? [0.25, 0.15, 0.09] : [0.40, 0.26, 0.16];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const pt = curve.getPoint(t);
    // Muscular broad base tapering solidly into a sturdy red-deer poll (NO thin giraffe tube!)
    const rX = THREE.MathUtils.lerp(isBuck ? 0.22 : 0.175, isBuck ? 0.115 : 0.095, Math.pow(t, 0.82));
    const rZ = THREE.MathUtils.lerp(isBuck ? 0.24 : 0.185, isBuck ? 0.125 : 0.102, Math.pow(t, 0.85));
    // Subtle muscular stag throat mane bulge along lower-mid neck
    const ruffBulge = isBuck ? Math.sin(t * Math.PI) * 0.032 : 0;
    const N = frames.normals[i];
    const B = frames.binormals[i];

    for (let j = 0; j <= circ; j++) {
      const u = j / circ;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const px = neckBasePos.x + pt.x + (N.x * ca * rX + B.x * sa * (rZ + ruffBulge));
      const py = neckBasePos.y + pt.y + (N.y * ca * rX + B.y * sa * (rZ + ruffBulge));
      const pz = neckBasePos.z + pt.z + (N.z * ca * rX + B.z * sa * (rZ + ruffBulge));
      positions.push(px, py, pz);
      uvs.push(t, u);

      const throatMask = THREE.MathUtils.smoothstep(sa, 0.35, 0.95) * (1.0 - t * 0.45);
      const crestMask = THREE.MathUtils.smoothstep(-sa, 0.45, 0.95);
      let r = THREE.MathUtils.lerp(coatDark[0], throatPale[0], throatMask * 0.72);
      let g = THREE.MathUtils.lerp(coatDark[1], throatPale[1], throatMask * 0.72);
      let b = THREE.MathUtils.lerp(coatDark[2], throatPale[2], throatMask * 0.72);
      r = THREE.MathUtils.lerp(r, maneRidge[0], crestMask * 0.55);
      g = THREE.MathUtils.lerp(g, maneRidge[1], crestMask * 0.55);
      b = THREE.MathUtils.lerp(b, maneRidge[2], crestMask * 0.55);
      colors.push(r, g, b);
    }
  }

  const stride = circ + 1;
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < circ; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  return geoFromArrays(positions, colors, uvs, indices);
}

/**
 * Sculpted elongated noble cervid head with broad expressive brow, tapered muzzle, pale chin & orbital highlights.
 */
function buildDeerHeadBindGeometry(isBuck: boolean, headWorldPos: THREE.Vector3): THREE.BufferGeometry {
  const stations: Array<{ z: number; y: number; rx: number; ryTop: number; ryBot: number }> = [
    { z: -0.10, y: 0.01, rx: 0.088, ryTop: 0.088, ryBot: 0.082 },
    { z: 0.02, y: 0.02, rx: isBuck ? 0.128 : 0.118, ryTop: 0.112, ryBot: 0.108 }, // Broad noble brow
    { z: 0.13, y: 0.00, rx: 0.106, ryTop: 0.095, ryBot: 0.095 },
    { z: 0.23, y: -0.02, rx: 0.074, ryTop: 0.074, ryBot: 0.078 },
    { z: 0.31, y: -0.035, rx: 0.052, ryTop: 0.052, ryBot: 0.054 },
    { z: 0.35, y: -0.04, rx: 0.036, ryTop: 0.038, ryBot: 0.038 },
  ];

  const circ = 12;
  const ringCount = stations.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const colCoat: [number, number, number] = isBuck ? [0.48, 0.29, 0.16] : [0.55, 0.36, 0.21];
  const colBrow: [number, number, number] = [0.28, 0.18, 0.11];
  const colChin: [number, number, number] = [0.84, 0.77, 0.66];

  for (let i = 0; i < ringCount; i++) {
    const s = stations[i];
    const v = i / (ringCount - 1);
    for (let j = 0; j <= circ; j++) {
      const u = j / circ;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const ry = cosT >= 0 ? s.ryTop : s.ryBot;
      positions.push(headWorldPos.x + sinT * s.rx, headWorldPos.y + s.y + cosT * ry, headWorldPos.z + s.z);
      uvs.push(v, u);

      let r = colCoat[0];
      let g = colCoat[1];
      let b = colCoat[2];

      const topMask = THREE.MathUtils.smoothstep(cosT, 0.55, 0.96) * THREE.MathUtils.smoothstep(s.z, -0.02, 0.25);
      r = THREE.MathUtils.lerp(r, colBrow[0], topMask * 0.65);
      g = THREE.MathUtils.lerp(g, colBrow[1], topMask * 0.65);
      b = THREE.MathUtils.lerp(b, colBrow[2], topMask * 0.65);

      const chinMask = THREE.MathUtils.smoothstep(-cosT, 0.25, 0.88) * THREE.MathUtils.smoothstep(s.z, 0.08, 0.30);
      r = THREE.MathUtils.lerp(r, colChin[0], chinMask * 0.82);
      g = THREE.MathUtils.lerp(g, colChin[1], chinMask * 0.82);
      b = THREE.MathUtils.lerp(b, colChin[2], chinMask * 0.82);

      colors.push(r, g, b);
    }
  }

  const stride = circ + 1;
  for (let i = 0; i < ringCount - 1; i++) {
    for (let j = 0; j < circ; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const noseIdx = positions.length / 3;
  positions.push(headWorldPos.x, headWorldPos.y - 0.04, headWorldPos.z + 0.37);
  uvs.push(1, 0.5);
  colors.push(colChin[0] * 0.72, colChin[1] * 0.72, colChin[2] * 0.72);
  const frontStart = (ringCount - 1) * stride;
  for (let j = 0; j < circ; j++) indices.push(noseIdx, frontStart + j, frontStart + j + 1);

  const backIdx = positions.length / 3;
  positions.push(headWorldPos.x, headWorldPos.y + 0.01, headWorldPos.z - 0.11);
  uvs.push(0, 0.5);
  colors.push(colCoat[0], colCoat[1], colCoat[2]);
  for (let j = 0; j < circ; j++) indices.push(backIdx, j + 1, j);

  return geoFromArrays(positions, colors, uvs, indices);
}

/**
 * Sculpted cupped leaf-shaped deer ear already baked in bind space at its bone pivot!
 */
function buildDeerEarBindGeometry(
  boneWorldPos: THREE.Vector3,
  rotX: number,
  rotY: number,
  rotZ: number,
  earScale: number
): THREE.BufferGeometry {
  const len = 0.21 * earScale;
  const segs = 5;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const outerCol: [number, number, number] = [0.48, 0.30, 0.17];
  const innerCol: [number, number, number] = [0.85, 0.74, 0.63];

  for (let layer = 0; layer < 2; layer++) {
    const zSign = layer === 0 ? 1 : -1;
    const col = layer === 0 ? innerCol : outerCol;
    const base = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const y = t * len;
      const w = Math.sin(Math.pow(t, 0.78) * Math.PI) * 0.072 * earScale * (1.0 - t * 0.15) + 0.008 * (1 - t);
      const cup = Math.sin(t * Math.PI) * (layer === 0 ? 0.018 : -0.012);
      positions.push(-w, y, cup + zSign * 0.004, 0, y, cup + zSign * 0.022, w, y, cup + zSign * 0.004);
      uvs.push(0, t, 0.5, t, 1, t);
      for (let k = 0; k < 3; k++) colors.push(col[0], col[1], col[2]);
    }
    for (let i = 0; i < segs; i++) {
      const r0 = base + i * 3;
      const r1 = r0 + 3;
      if (layer === 0) {
        indices.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1);
        indices.push(r0 + 1, r1 + 1, r0 + 2, r0 + 2, r1 + 1, r1 + 2);
      } else {
        indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1);
        indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1);
      }
    }
  }

  const geo = geoFromArrays(positions, colors, uvs, indices);
  geo.rotateX(rotX);
  geo.rotateY(rotY);
  geo.rotateZ(rotZ);
  geo.translate(boneWorldPos.x, boneWorldPos.y, boneWorldPos.z);
  return geo;
}

/**
 * Sculpted muscular upper deer leg baked in bind space (attached to upper leg bone).
 */
function buildUpperLegBindGeometry(
  isFront: boolean,
  isBuck: boolean,
  pivot: THREE.Vector3
): THREE.BufferGeometry {
  const len = isFront ? 0.40 : 0.42;
  const topR = isFront ? (isBuck ? 0.084 : 0.070) : (isBuck ? 0.112 : 0.094);
  const botR = 0.045;
  const geo = new THREE.CylinderGeometry(botR, topR, len, 7, 3);
  geo.translate(0, -len * 0.48, 0.0);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = THREE.MathUtils.clamp(-y / len, 0, 1);
    const bulge = Math.sin(t * Math.PI) * (isFront ? 0.016 : 0.034);
    pos.setZ(i, pos.getZ(i) + bulge * (isFront ? 1 : -1));
  }
  geo.computeVertexNormals();
  const topCol: [number, number, number] = isBuck ? [0.50, 0.30, 0.17] : [0.56, 0.36, 0.21];
  const lowCol: [number, number, number] = [0.34, 0.21, 0.13];
  paintGeometryColor(geo, (_x, y) => {
    const t = THREE.MathUtils.clamp(-y / len, 0, 1);
    return [
      THREE.MathUtils.lerp(topCol[0], lowCol[0], t),
      THREE.MathUtils.lerp(topCol[1], lowCol[1], t),
      THREE.MathUtils.lerp(topCol[2], lowCol[2], t),
    ];
  });
  geo.translate(pivot.x, pivot.y, pivot.z);
  return geo;
}

/**
 * Slender anatomical lower deer leg + dark cloven hoof baked in bind space (attached to lower leg bone).
 */
function buildLowerLegBindGeometry(
  isFront: boolean,
  kneeWorldPos: THREE.Vector3
): THREE.BufferGeometry {
  const shinLen = isFront ? 0.42 : 0.41;
  const shinGeo = new THREE.CylinderGeometry(0.026, 0.041, shinLen - 0.06, 6, 2);
  shinGeo.translate(0, -(shinLen - 0.06) * 0.5, 0);
  paintGeometryColor(shinGeo, (_x, y) => {
    const t = THREE.MathUtils.clamp(-y / shinLen, 0, 1);
    return [
      THREE.MathUtils.lerp(0.32, 0.20, t),
      THREE.MathUtils.lerp(0.20, 0.13, t),
      THREE.MathUtils.lerp(0.12, 0.09, t),
    ];
  });

  const hoofGeo = new THREE.CylinderGeometry(0.031, 0.041, 0.095, 6);
  hoofGeo.translate(0, -shinLen + 0.04, 0.015);
  paintGeometryColor(hoofGeo, () => [0.11, 0.09, 0.08]);

  const merged = mergeColoredGeometries([shinGeo, hoofGeo]);
  merged.translate(kneeWorldPos.x, kneeWorldPos.y, kneeWorldPos.z);
  return merged;
}

/**
 * Builds a sleek, anatomically sculpted Alpine Red Deer using THREE.SkinnedMesh + 14-bone Skeleton!
 * Draw Call Budget per deer:
 * - Doe: 2 DC (1 skinned fur coat+legs+hooves + 1 skinned glossy eyes/nose; castShadow = false!)
 * - Buck: 3 DC (fur coat+legs+hooves + glossy eyes/nose + branching antlers; castShadow = false!)
 * - Shared across ALL 6 deer: 1 DC InstancedMesh grounded contact shadow!
 */
export function createAlpineDeer(
  entity: WildlifeEntity,
  isBuck: boolean,
  rng: () => number,
  palette: DeerSharedPalette
): { group: THREE.Group; rig: DeerRig } {
  const root = new THREE.Group();
  root.name = `Deer_${entity.id}`;
  const baseScale = isBuck ? 0.87 + rng() * 0.07 : 0.78 + rng() * 0.06;

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // Build 14-bone anatomical hierarchy at origin & unit scale BEFORE binding!
  const pelvisBone = new THREE.Bone();
  pelvisBone.name = 'pelvis';
  pelvisBone.position.set(0, 0, 0);

  const neckRestPos = new THREE.Vector3(0, 1.00, 0.36);
  const neckBone = new THREE.Bone();
  neckBone.name = 'neck';
  neckBone.position.copy(neckRestPos);
  pelvisBone.add(neckBone);

  const headLocalOffset = new THREE.Vector3(0, 0.29, 0.25);
  const headRestPos = new THREE.Vector3().copy(neckRestPos).add(headLocalOffset);
  const headBone = new THREE.Bone();
  headBone.name = 'head';
  headBone.position.copy(headLocalOffset);
  neckBone.add(headBone);

  const earLLocal = new THREE.Vector3(-0.10, 0.10, -0.05);
  const earLRestRot = { x: -0.18, y: -0.25, z: 0.68 };
  const earLBone = new THREE.Bone();
  earLBone.name = 'earL';
  earLBone.position.copy(earLLocal);
  earLBone.rotation.set(earLRestRot.x, earLRestRot.y, earLRestRot.z);
  headBone.add(earLBone);

  const earRLocal = new THREE.Vector3(0.10, 0.10, -0.05);
  const earRRestRot = { x: -0.18, y: 0.25, z: -0.68 };
  const earRBone = new THREE.Bone();
  earRBone.name = 'earR';
  earRBone.position.copy(earRLocal);
  earRBone.rotation.set(earRRestRot.x, earRRestRot.y, earRRestRot.z);
  headBone.add(earRBone);

  const tailRestPos = new THREE.Vector3(0, 1.02, -0.62);
  const tailBone = new THREE.Bone();
  tailBone.name = 'tail';
  tailBone.position.copy(tailRestPos);
  pelvisBone.add(tailBone);

  const legSpecs = [
    { x: -0.155, y: 0.86, z: 0.29, len: 0.40, phase: 0, side: -1, isFront: true },
    { x: 0.155, y: 0.86, z: 0.29, len: 0.40, phase: Math.PI, side: 1, isFront: true },
    { x: -0.165, y: 0.88, z: -0.35, len: 0.42, phase: Math.PI * 0.5, side: -1, isFront: false },
    { x: 0.165, y: 0.88, z: -0.35, len: 0.42, phase: Math.PI * 1.5, side: 1, isFront: false },
  ];

  const bones: THREE.Bone[] = [pelvisBone, neckBone, headBone, earLBone, earRBone, tailBone];
  const legs: DeerRig['legs'] = [];

  for (const lc of legSpecs) {
    const upperBone = new THREE.Bone();
    upperBone.position.set(lc.x, lc.y, lc.z);
    pelvisBone.add(upperBone);
    const upperIdx = bones.length;
    bones.push(upperBone);

    const lowerBone = new THREE.Bone();
    lowerBone.position.set(0, -lc.len, 0);
    upperBone.add(lowerBone);
    const lowerIdx = bones.length;
    bones.push(lowerBone);

    legs.push({
      upperBone,
      lowerBone,
      phaseOffset: lc.phase,
      side: lc.side,
      isFront: lc.isFront,
    });
    void upperIdx;
    void lowerIdx;
  }

  bodyGroup.add(pelvisBone);
  root.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);

  // Build bind-space body part geometries and merge by material into SkinnedMeshes!
  const earScale = isBuck ? 0.96 : 1.12;
  const earLWorld = new THREE.Vector3().copy(headRestPos).add(earLLocal);
  const earRWorld = new THREE.Vector3().copy(headRestPos).add(earRLocal);

  const coatParts: THREE.BufferGeometry[] = [
    mergeColoredGeometries([buildDeerTorsoBindGeometry(isBuck)], 0),
    mergeColoredGeometries([buildDeerNeckBindGeometry(isBuck, neckRestPos)], 1),
    mergeColoredGeometries([buildDeerHeadBindGeometry(isBuck, headRestPos)], 2),
    mergeColoredGeometries([buildDeerEarBindGeometry(earLWorld, earLRestRot.x, earLRestRot.y, earLRestRot.z, earScale)], 3),
    mergeColoredGeometries([buildDeerEarBindGeometry(earRWorld, earRRestRot.x, earRRestRot.y, earRRestRot.z, earScale)], 4),
  ];

  // White-flagged alpine tail in bind space
  const tailGeo = new THREE.ConeGeometry(0.056, 0.22, 6);
  tailGeo.rotateX(Math.PI - 0.55);
  tailGeo.translate(tailRestPos.x, tailRestPos.y - 0.09, tailRestPos.z - 0.04);
  paintGeometryColor(tailGeo, (_x, y) => (y < tailRestPos.y - 0.08 ? [0.88, 0.80, 0.67] : [0.38, 0.24, 0.15]));
  coatParts.push(mergeColoredGeometries([tailGeo], 5));

  // 4 articulated 2-segment legs + dark cloven hooves (all merged into coat SkinnedMesh = 0 extra DC!)
  for (let i = 0; i < legSpecs.length; i++) {
    const lc = legSpecs[i];
    const upBoneIdx = 6 + i * 2;
    const loBoneIdx = 7 + i * 2;
    const hipPos = new THREE.Vector3(lc.x, lc.y, lc.z);
    const kneePos = new THREE.Vector3(lc.x, lc.y - lc.len, lc.z);
    coatParts.push(mergeColoredGeometries([buildUpperLegBindGeometry(lc.isFront, isBuck, hipPos)], upBoneIdx));
    coatParts.push(mergeColoredGeometries([buildLowerLegBindGeometry(lc.isFront, kneePos)], loBoneIdx));
  }

  const coatGeo = mergeColoredGeometries(coatParts);
  const coatMesh = new THREE.SkinnedMesh(coatGeo, palette.coat);
  coatMesh.castShadow = false; // Spec: castShadow = false on legs/antlers, soft grounded contact shadow disc!
  coatMesh.receiveShadow = true;
  coatMesh.frustumCulled = false;
  coatMesh.bind(skeleton, new THREE.Matrix4());
  root.add(coatMesh);

  // Glossy dark wet eyes + wet nose pad merged into 1 SkinnedMesh (bound to head bone #2!)
  const noseGeo = new THREE.SphereGeometry(0.036, 7, 5);
  noseGeo.scale(1.08, 0.85, 0.95);
  noseGeo.translate(headRestPos.x, headRestPos.y - 0.038, headRestPos.z + 0.366);
  const eyeLGeo = new THREE.SphereGeometry(0.026, 6, 5);
  eyeLGeo.scale(0.85, 1.0, 1.15);
  eyeLGeo.translate(headRestPos.x - 0.116, headRestPos.y + 0.036, headRestPos.z + 0.122);
  const eyeRGeo = new THREE.SphereGeometry(0.026, 6, 5);
  eyeRGeo.scale(0.85, 1.0, 1.15);
  eyeRGeo.translate(headRestPos.x + 0.116, headRestPos.y + 0.036, headRestPos.z + 0.122);
  const detailGeo = mergeColoredGeometries([noseGeo, eyeLGeo, eyeRGeo], 2);
  const detailMesh = new THREE.SkinnedMesh(detailGeo, palette.dark);
  detailMesh.castShadow = false;
  detailMesh.frustumCulled = false;
  detailMesh.bind(skeleton, new THREE.Matrix4());
  root.add(detailMesh);

  // Organic curving branching antlers on stags/bucks (1 SkinnedMesh bound to head bone #2, castShadow = false!)
  let antlerMesh: THREE.SkinnedMesh | null = null;
  if (isBuck) {
    const antlerRawParts: THREE.BufferGeometry[] = [];
    const burrCol: [number, number, number] = [0.44, 0.37, 0.29];
    const midCol: [number, number, number] = [0.68, 0.61, 0.50];
    const tipCol: [number, number, number] = [0.88, 0.84, 0.76];
    for (const s of [-1, 1]) {
      const mainCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 0.08, 0.09, -0.02),
        new THREE.Vector3(s * 0.16, 0.22, -0.11),
        new THREE.Vector3(s * 0.26, 0.37, -0.14),
        new THREE.Vector3(s * 0.32, 0.50, -0.04),
        new THREE.Vector3(s * 0.28, 0.62, 0.10),
        new THREE.Vector3(s * 0.20, 0.70, 0.19),
      ]);
      antlerRawParts.push(buildTaperedTube(mainCurve, 8, 5, 0.026, 0.009, burrCol, tipCol));

      const browCurve = new THREE.CatmullRomCurve3([
        mainCurve.getPoint(0.18),
        new THREE.Vector3(s * 0.15, 0.22, 0.08),
        new THREE.Vector3(s * 0.13, 0.31, 0.18),
        new THREE.Vector3(s * 0.11, 0.37, 0.23),
      ]);
      antlerRawParts.push(buildTaperedTube(browCurve, 5, 4, 0.016, 0.006, midCol, tipCol));

      const trezCurve = new THREE.CatmullRomCurve3([
        mainCurve.getPoint(0.55),
        new THREE.Vector3(s * 0.27, 0.51, 0.02),
        new THREE.Vector3(s * 0.22, 0.61, 0.09),
        new THREE.Vector3(s * 0.17, 0.68, 0.12),
      ]);
      antlerRawParts.push(buildTaperedTube(trezCurve, 5, 4, 0.014, 0.006, midCol, tipCol));

      const crownCurve = new THREE.CatmullRomCurve3([
        mainCurve.getPoint(0.76),
        new THREE.Vector3(s * 0.34, 0.59, -0.06),
        new THREE.Vector3(s * 0.36, 0.70, 0.01),
        new THREE.Vector3(s * 0.33, 0.77, 0.08),
      ]);
      antlerRawParts.push(buildTaperedTube(crownCurve, 5, 4, 0.012, 0.005, midCol, tipCol));
    }
    const antlerGeo = mergeColoredGeometries(antlerRawParts, 2);
    antlerGeo.scale(0.84, 0.84, 0.84);
    antlerGeo.translate(headRestPos.x, headRestPos.y, headRestPos.z);
    antlerMesh = new THREE.SkinnedMesh(antlerGeo, palette.antler);
    antlerMesh.castShadow = false;
    antlerMesh.receiveShadow = true;
    antlerMesh.frustumCulled = false;
    antlerMesh.bind(skeleton, new THREE.Matrix4());
    root.add(antlerMesh);
  }

  // Apply scale & spawn transform AFTER bind!
  root.scale.setScalar(baseScale);

  const rig: DeerRig = {
    root,
    bodyGroup,
    bones,
    coatMesh,
    detailMesh,
    antlerMesh,
    legs,
    fleeTargetAngle: entity.rotationY,
    wanderTimer: 2.5 + rng() * 4.5,
    alertTimer: 0,
    turnRate: 0,
    hoofStepTimer: 0.2 + rng() * 0.2,
    fleeDuration: 0,
    startleFleeTimer: 0,
    isBuck,
    baseScale,
    neckRestPos,
    headRestPos,
    deadRoll: 0,
    corpseTimer: 0,
    wasDead: false,
    collapseProgress: 0,
  };

  return { group: root, rig };
}

// ============================================================================
// SLEEK FEATHERED MOUNTAIN BIRDS — 2 INSTANCED MESHES TOTAL FOR ALL 9 BIRDS!
// ============================================================================

function buildInstancedBirdBodyGeometry(): THREE.BufferGeometry {
  // Neutral white-to-feather-shaded body so per-instance setColorAt tints Golden Eagles vs Alpine Choughs cleanly!
  const parts: THREE.BufferGeometry[] = [];

  const body = new THREE.SphereGeometry(1, 9, 7);
  body.scale(0.082, 0.076, 0.27);
  body.rotateX(-0.1);
  paintGeometryColor(body, (_x, y, z) => {
    const shade = 0.78 + (y > 0 ? 0.16 : -0.06) + THREE.MathUtils.smoothstep(z, 0.05, 0.22) * 0.12;
    return [shade, shade, shade];
  });
  parts.push(body);

  const head = new THREE.SphereGeometry(0.062, 7, 5);
  head.scale(0.9, 0.88, 1.24);
  head.translate(0, 0.052, 0.24);
  paintGeometryColor(head, () => [1.0, 0.98, 0.95]);
  parts.push(head);

  const beak = new THREE.ConeGeometry(0.022, 0.10, 5);
  beak.rotateX(Math.PI * 0.55);
  beak.translate(0, 0.038, 0.33);
  paintGeometryColor(beak, () => [0.95, 0.78, 0.42]);
  parts.push(beak);

  // 5 fanned tail feathers
  for (let k = -2; k <= 2; k++) {
    const fGeo = new THREE.BoxGeometry(0.044, 0.01, 0.27 * (1.0 - Math.abs(k) * 0.1));
    fGeo.rotateY(k * 0.13);
    fGeo.translate(k * 0.038, 0.01, -0.35);
    const shade = 0.72 + (2 - Math.abs(k)) * 0.06;
    paintGeometryColor(fGeo, () => [shade, shade, shade]);
    parts.push(fGeo);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Merged BOTH-WINGS feathered geometry (left + right swept cambered wings in ONE BufferGeometry!)
 * animated smoothly on GPU via aWingFlap InstancedBufferAttribute -> ONLY 1 Draw Call for all 9 birds!
 */
function buildInstancedBirdWingsGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const innerSpan = 0.42;
  const outerSpan = 0.46;

  for (const side of [-1, 1]) {
    // 1. Arched airfoil inner covert
    const innerGeo = new THREE.BufferGeometry();
    const inX = 4;
    const inZ = 2;
    const pos: number[] = [];
    const col: number[] = [];
    const uv: number[] = [];
    const idx: number[] = [];
    for (let ix = 0; ix <= inX; ix++) {
      const u = ix / inX;
      const x = side * (0.05 + u * innerSpan);
      const camberY = Math.sin(u * Math.PI * 0.9) * 0.058 + u * 0.02;
      const leadZ = 0.13 - u * 0.04;
      const trailZ = -0.20 + u * 0.04;
      for (let iz = 0; iz <= inZ; iz++) {
        const v = iz / inZ;
        const z = THREE.MathUtils.lerp(leadZ, trailZ, v);
        const y = camberY * (1.0 - v * 0.55);
        pos.push(x, y, z);
        uv.push(u, v);
        const shade = 0.92 - v * 0.22 - u * 0.10;
        col.push(shade, shade, shade);
      }
    }
    const stride = inZ + 1;
    for (let ix = 0; ix < inX; ix++) {
      for (let iz = 0; iz < inZ; iz++) {
        const a = ix * stride + iz;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        if (side > 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
    innerGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    innerGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    innerGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    innerGeo.setIndex(idx);
    innerGeo.computeVertexNormals();
    parts.push(innerGeo);

    // 2. Swept curved primary flight feathers
    const featherCount = 6;
    for (let i = 0; i < featherCount; i++) {
      const f = i / (featherCount - 1);
      const featherLen = outerSpan * (1.08 - Math.pow(Math.abs(f - 0.45), 1.6) * 0.60);
      const featherWidth = 0.050 * (1.0 - f * 0.26);
      const baseX = side * (0.05 + innerSpan * (0.32 + f * 0.70));
      const baseY = Math.sin((0.45 + f * 0.55) * Math.PI * 0.85) * 0.055 + 0.015;
      const baseZ = 0.04 - f * 0.10;

      const fGeo = new THREE.BufferGeometry();
      const pArr = [
        0, 0, featherWidth * 0.45,
        side * featherLen * 0.45, 0.018, featherWidth * 0.55,
        side * featherLen, -0.024, 0,
        side * featherLen * 0.45, 0.012, -featherWidth * 0.65,
      ];
      const shade = 0.76 + (1.0 - f) * 0.22;
      const cArr = [
        shade * 1.04, shade * 1.04, shade * 1.04,
        shade * 0.94, shade * 0.94, shade * 0.94,
        shade * 0.72, shade * 0.72, shade * 0.72,
        shade * 0.86, shade * 0.86, shade * 0.86,
      ];
      const uvArr = [0, 0, 0.5, 0, 1, 0.5, 0.5, 1];
      const iArr = side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
      fGeo.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
      fGeo.setAttribute('color', new THREE.Float32BufferAttribute(cArr, 3));
      fGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
      fGeo.setIndex(iArr);
      fGeo.translate(baseX, baseY, baseZ);
      fGeo.rotateY(side * -(0.12 + f * 0.42));
      fGeo.computeVertexNormals();
      parts.push(fGeo);
    }
  }

  return mergeColoredGeometries(parts);
}

/**
 * Builds the 2-Draw-Call InstancedMesh flock for ALL 9 Golden Eagles & Alpine Choughs!
 * Down from 27 Draw Calls -> EXACTLY 2 Draw Calls (body + GPU-flapping wings)!
 */
export function createBirdInstancedFlock(count: number): BirdInstancedFlock {
  const bodyGeo = buildInstancedBirdBodyGeometry();
  const wingsGeo = buildInstancedBirdWingsGeometry();

  const wingFlapArr = new Float32Array(count);
  const wingFlapAttr = new THREE.InstancedBufferAttribute(wingFlapArr, 1);
  wingFlapAttr.setUsage(THREE.DynamicDrawUsage);
  wingsGeo.setAttribute('aWingFlap', wingFlapAttr);

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.80,
    metalness: 0.04,
    envMapIntensity: 0.85,
    side: THREE.DoubleSide,
  });

  const wingMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.80,
    metalness: 0.04,
    envMapIntensity: 0.85,
    side: THREE.DoubleSide,
  });

  // GPU wing-beat animation around shoulder hinges (±0.055, 0.03, 0.04) per instance!
  wingMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aWingFlap;')
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
          #include <beginnormal_vertex>
          float wSideN = position.x >= 0.0 ? 1.0 : -1.0;
          float wAngN = wSideN * aWingFlap;
          float wCosN = cos(wAngN);
          float wSinN = sin(wAngN);
          vec2 nXY = vec2(objectNormal.x * wCosN - objectNormal.y * wSinN, objectNormal.x * wSinN + objectNormal.y * wCosN);
          objectNormal.xy = nXY;
        `
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
          vec3 transformed = vec3(position);
          float wSide = position.x >= 0.0 ? 1.0 : -1.0;
          float pivotX = wSide * 0.055;
          float dx = position.x - pivotX;
          float dy = position.y - 0.03;
          float spanNorm = clamp((abs(position.x) - 0.055) / 0.85, 0.0, 1.0);
          float wAng = wSide * (aWingFlap - aWingFlap * aWingFlap * 0.08 * spanNorm);
          float wCos = cos(wAng);
          float wSin = sin(wAng);
          transformed.x = pivotX + (dx * wCos - dy * wSin);
          transformed.y = 0.03 + (dx * wSin + dy * wCos) - abs(aWingFlap) * 0.03 * spanNorm * spanNorm;
        `
      );
  };
  wingMaterial.customProgramCacheKey = () => 'alpine_bird_instanced_wings_v3';

  const bodyInstanced = new THREE.InstancedMesh(bodyGeo, bodyMaterial, count);
  bodyInstanced.frustumCulled = false;
  bodyInstanced.castShadow = false;

  const wingsInstanced = new THREE.InstancedMesh(wingsGeo, wingMaterial, count);
  wingsInstanced.frustumCulled = false;
  wingsInstanced.castShadow = false;

  // Tint Golden Eagles (warm tawny brown) vs Alpine Choughs (deep charcoal-slate) per instance!
  for (let i = 0; i < count; i++) {
    const isEagle = i < 4;
    if (isEagle) {
      _tmpColor.setRGB(0.56, 0.39, 0.25);
    } else {
      _tmpColor.setRGB(0.18, 0.22, 0.28);
    }
    bodyInstanced.setColorAt(i, _tmpColor);
    wingsInstanced.setColorAt(i, _tmpColor);
  }
  if (bodyInstanced.instanceColor) bodyInstanced.instanceColor.needsUpdate = true;
  if (wingsInstanced.instanceColor) wingsInstanced.instanceColor.needsUpdate = true;

  for (let i = 0; i < count; i++) {
    bodyInstanced.setMatrixAt(i, _hiddenMat4);
    wingsInstanced.setMatrixAt(i, _hiddenMat4);
  }
  bodyInstanced.instanceMatrix.needsUpdate = true;
  wingsInstanced.instanceMatrix.needsUpdate = true;

  return {
    bodyInstanced,
    wingsInstanced,
    wingFlapAttr,
    count,
    ownedGeometries: [bodyGeo, wingsGeo],
    ownedMaterials: [bodyMaterial, wingMaterial],
  };
}

export function createMountainBirdRig(
  entity: WildlifeEntity,
  index: number,
  terrain: ITerrainSystem,
  rng: () => number
): BirdRig {
  const isEagle = index < 4;
  const scale = isEagle ? 1.12 : 0.78;

  const anchors = [
    { cx: WORLD_CONFIG.LAKE_CENTER.x - 6, cz: WORLD_CONFIG.LAKE_CENTER.z + 6, alt: 15 + rng() * 5, r: 20 + rng() * 12 },
    { cx: -64, cz: -78, alt: 36 + rng() * 10, r: 22 + rng() * 14 },
    { cx: -16, cz: 4, alt: 13 + rng() * 6, r: 22 + rng() * 12 },
    { cx: 36, cz: -26, alt: 20 + rng() * 8, r: 20 + rng() * 12 },
    { cx: 14, cz: 14, alt: 12 + rng() * 6, r: 17 + rng() * 10 },
  ];
  const anchor = anchors[index % anchors.length];
  const orbitPhase = rng() * Math.PI * 2;
  const groundY = terrain.getHeight(anchor.cx, anchor.cz);
  const baseAlt = Math.max(groundY + 9, anchor.alt);
  const startX = anchor.cx + Math.cos(orbitPhase) * anchor.r;
  const startZ = anchor.cz + Math.sin(orbitPhase) * anchor.r;
  const startY = Math.max(terrain.getHeight(startX, startZ) + 7, baseAlt);

  entity.x = startX;
  entity.y = startY;
  entity.z = startZ;
  entity.rotationY = -orbitPhase;

  return {
    index,
    scale,
    isEagle,
    orbitCenterX: anchor.cx,
    orbitCenterZ: anchor.cz,
    orbitRadius: anchor.r,
    orbitAltitude: baseAlt,
    baseAltitude: baseAlt,
    orbitSpeed: (0.26 + rng() * 0.16) * (rng() > 0.5 ? 1 : -1),
    orbitPhase,
    startleTimer: 0,
    startleSoundCooldown: 0,
    lakeCrossingTimer: 0,
    lakeCrossingPhase: (index / 9) * Math.PI * 2,
    lastHealth: entity.health,
    flapSpeed: 5.8 + rng() * 2.2,
    currentFlapAngle: 0.15,
    bankAngle: 0,
    tumbleRotX: 0,
    tumbleRotZ: 0,
    hitRadius: isEagle ? 0.95 : 0.72,
    corpseTimer: 0,
    wasDead: false,
    fallTargetX: startX,
    fallTargetZ: startZ,
    hasFallTarget: false,
  };
}

// ============================================================================
// SLEEK SCULPTED ALPINE LAKE TROUT + FLOATING BELLY-UP DEAD FISH — 2 DC TOTAL!
// ============================================================================

function buildTroutBodyGeometry(isBrook: boolean): THREE.BufferGeometry {
  // High-contrast iridescent Alpine Brook & Rainbow Lake Trout coloring so darting fish stand out clearly underwater!
  const dorsalCol: [number, number, number] = isBrook ? [0.18, 0.34, 0.26] : [0.22, 0.40, 0.38];
  const lateralCol: [number, number, number] = isBrook ? [0.96, 0.56, 0.44] : [0.84, 0.94, 0.94];
  const bellyCol: [number, number, number] = [0.98, 0.98, 0.92];
  const finCol: [number, number, number] = [0.92, 0.44, 0.24];

  const stations: Array<{ z: number; rx: number; ryTop: number; ryBot: number }> = [
    { z: 0.32, rx: 0.020, ryTop: 0.026, ryBot: 0.026 },
    { z: 0.22, rx: 0.064, ryTop: 0.082, ryBot: 0.074 },
    { z: 0.06, rx: 0.090, ryTop: 0.118, ryBot: 0.104 },
    { z: -0.09, rx: 0.074, ryTop: 0.098, ryBot: 0.086 },
    { z: -0.24, rx: 0.030, ryTop: 0.048, ryBot: 0.046 },
  ];
  const circ = 10;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i < stations.length; i++) {
    const s = stations[i];
    const v = i / (stations.length - 1);
    for (let j = 0; j <= circ; j++) {
      const u = j / circ;
      const a = u * Math.PI * 2;
      const cosA = Math.cos(a);
      const sinA = Math.sin(a);
      const ry = cosA >= 0 ? s.ryTop : s.ryBot;
      positions.push(sinA * s.rx, cosA * ry, s.z);
      uvs.push(v, u);

      let r: number;
      let g: number;
      let b: number;
      if (cosA > 0.38) {
        r = dorsalCol[0];
        g = dorsalCol[1];
        b = dorsalCol[2];
      } else if (cosA < -0.32) {
        r = bellyCol[0];
        g = bellyCol[1];
        b = bellyCol[2];
      } else {
        const lat = 1.0 - Math.abs(cosA) / 0.38;
        r = THREE.MathUtils.lerp(dorsalCol[0], lateralCol[0], 0.45 + lat * 0.55);
        g = THREE.MathUtils.lerp(dorsalCol[1], lateralCol[1], 0.45 + lat * 0.55);
        b = THREE.MathUtils.lerp(dorsalCol[2], lateralCol[2], 0.45 + lat * 0.55);
        // Crisp bright iridescent lateral shimmer stripe along trout flank!
        if (Math.abs(cosA + 0.02) < 0.14) {
          r = Math.min(1.0, r * 1.18);
          g = Math.min(1.0, g * 1.18);
          b = Math.min(1.0, b * 1.15);
        }
      }
      const spot = Math.sin(s.z * 48.0) * Math.sin(cosA * 15.0) > 0.58 && cosA > -0.18 ? 0.42 : 1.0;
      colors.push(r * spot, g * spot, b * spot);
    }
  }

  const stride = circ + 1;
  for (let i = 0; i < stations.length - 1; i++) {
    for (let j = 0; j < circ; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  const fusiform = geoFromArrays(positions, colors, uvs, indices);

  const dorsalFin = new THREE.ConeGeometry(0.052, 0.15, 4);
  dorsalFin.scale(0.22, 1.0, 1.65);
  dorsalFin.rotateX(-0.28);
  dorsalFin.translate(0, 0.145, 0.01);
  paintGeometryColor(dorsalFin, () => finCol);

  const pectL = new THREE.ConeGeometry(0.036, 0.12, 4);
  pectL.scale(0.25, 1.0, 1.25);
  pectL.rotateZ(1.25);
  pectL.rotateY(0.35);
  pectL.translate(-0.085, -0.04, 0.13);
  paintGeometryColor(pectL, () => finCol);

  const pectR = new THREE.ConeGeometry(0.036, 0.12, 4);
  pectR.scale(0.25, 1.0, 1.25);
  pectR.rotateZ(-1.25);
  pectR.rotateY(-0.35);
  pectR.translate(0.085, -0.04, 0.13);
  paintGeometryColor(pectR, () => finCol);

  return mergeColoredGeometries([fusiform, dorsalFin, pectL, pectR]);
}

function buildTroutTailGeometry(): THREE.BufferGeometry {
  const dorsalCol: [number, number, number] = [0.24, 0.38, 0.30];
  const finCol: [number, number, number] = [0.92, 0.46, 0.26];
  const tailFinGeo = new THREE.BufferGeometry();
  const tPos = [
    0, 0.035, 0.0,
    0, 0.132, -0.18,
    0, 0.0, -0.10,
    0, -0.132, -0.18,
    0, -0.035, 0.0,
  ];
  const tCol = [
    dorsalCol[0], dorsalCol[1], dorsalCol[2],
    finCol[0] * 1.12, finCol[1] * 1.12, finCol[2] * 1.12,
    finCol[0] * 0.95, finCol[1] * 0.95, finCol[2] * 0.95,
    finCol[0] * 1.08, finCol[1] * 1.08, finCol[2] * 1.08,
    dorsalCol[0], dorsalCol[1], dorsalCol[2],
  ];
  tailFinGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
  tailFinGeo.setAttribute('color', new THREE.Float32BufferAttribute(tCol, 3));
  tailFinGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0.5, 0.5, 1, 1, 1, 0], 2));
  tailFinGeo.setIndex([0, 1, 2, 0, 2, 4, 4, 2, 3]);
  tailFinGeo.computeVertexNormals();
  return tailFinGeo;
}

/**
 * Builds the 2-Draw-Call InstancedMesh school for ALL 16 living Mirrorwater Tarn trout + up to 4 floating dead fish!
 * Down from 32 Draw Calls -> EXACTLY 2 Draw Calls (body + GPU-wagging caudal tail)!
 * Enhanced iridescent underwater scale sheen so darting alpine trout are clearly visible in `11_underwater_drowned_pines.jpg`!
 */
export function createFishInstancedSchool(maxSlots = MAX_FISH_SLOTS): FishInstancedSchool {
  const bodyGeo = buildTroutBodyGeometry(true);
  const tailGeo = buildTroutTailGeometry();

  const tailWagArr = new Float32Array(maxSlots);
  const tailWagAttr = new THREE.InstancedBufferAttribute(tailWagArr, 1);
  tailWagAttr.setUsage(THREE.DynamicDrawUsage);
  tailGeo.setAttribute('aTailWag', tailWagAttr);

  const bodyMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.24,
    metalness: 0.18,
    emissive: new THREE.Color(0x2f5450),
    emissiveIntensity: 0.48,
    envMapIntensity: 1.35,
    side: THREE.DoubleSide,
  });

  const tailMaterial = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.28,
    metalness: 0.14,
    emissive: new THREE.Color(0x2f4d46),
    emissiveIntensity: 0.40,
    envMapIntensity: 1.25,
    side: THREE.DoubleSide,
  });

  // Subtle iridescent underwater scale Fresnel shimmer so darting trout catch light visibly beneath Mirrorwater Tarn!
  bodyMaterial.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      /* glsl */ `
        float fishRim = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 2.2);
        outgoingLight += vec3(0.28, 0.46, 0.44) * fishRim * 0.58;
        #include <opaque_fragment>
      `
    );
  };
  bodyMaterial.customProgramCacheKey = () => 'alpine_trout_iridescent_body_v4';

  // GPU caudal tail oscillation in fish-local space before instanceMatrix places fish!
  tailMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float aTailWag;')
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
          vec3 transformed = vec3(position);
          float wagScale = clamp(-position.z / 0.16, 0.0, 1.0);
          transformed.x += aTailWag * wagScale * 0.16;
        `
      );
  };
  tailMaterial.customProgramCacheKey = () => 'alpine_trout_instanced_tail_v4';

  const bodyInstanced = new THREE.InstancedMesh(bodyGeo, bodyMaterial, maxSlots);
  bodyInstanced.frustumCulled = false;
  bodyInstanced.castShadow = false;

  const tailInstanced = new THREE.InstancedMesh(tailGeo, tailMaterial, maxSlots);
  tailInstanced.frustumCulled = false;
  tailInstanced.castShadow = false;

  // Crisp alpine brook-crimson vs rainbow-silver tint variation across trout slots
  for (let i = 0; i < maxSlots; i++) {
    if (i % 2 === 0) _tmpColor.setRGB(1.0, 0.97, 0.93);
    else _tmpColor.setRGB(0.94, 1.0, 1.0);
    bodyInstanced.setColorAt(i, _tmpColor);
    tailInstanced.setColorAt(i, _tmpColor);
    bodyInstanced.setMatrixAt(i, _hiddenMat4);
    tailInstanced.setMatrixAt(i, _hiddenMat4);
  }
  bodyInstanced.instanceColor!.needsUpdate = true;
  tailInstanced.instanceColor!.needsUpdate = true;
  bodyInstanced.instanceMatrix.needsUpdate = true;
  tailInstanced.instanceMatrix.needsUpdate = true;

  return {
    bodyInstanced,
    tailInstanced,
    tailWagAttr,
    maxSlots,
    ownedGeometries: [bodyGeo, tailGeo],
    ownedMaterials: [bodyMaterial, tailMaterial],
  };
}

/**
 * Spawns living Mirrorwater Tarn trout across 3 distinct schools:
 *  - School 1 (slots 0..5):  Deep underwater drowned-pine school around (11..22, 3..9) at depth -0.68..-1.42m (`11_underwater_drowned_pines.jpg`!)
 *  - School 2 (slots 6..11): Clear south-shore shallows (5..28, 3..10) at depth -0.26..-0.78m (`03_lake_shore.jpg`!)
 *  - School 3 (slots 12..15): Central & north lake including north drowned pine (15.2, -28.4) at depth -0.34..-1.18m!
 */
export function createLakeFishRig(
  entity: WildlifeEntity,
  slotIndex: number,
  terrain: ITerrainSystem,
  rng: () => number
): FishRig {
  let centerX: number;
  let centerZ: number;
  let orbitRadiusX: number;
  let orbitRadiusZ: number;
  let depthOffset: number;

  if (slotIndex < 6) {
    // School 1: Underwater Drowned Pines zone (right around submerged pines x = 11..22, z = 2.5..8.5!) — unmistakable in `11_underwater_drowned_pines.jpg`!
    const drownedHubs: Array<[number, number]> = [
      [14.0, 6.6],
      [17.6, 4.8],
      [11.4, 4.4],
      [20.6, 5.2],
      [15.8, 3.6],
      [13.2, 5.4],
    ];
    const hub = drownedHubs[slotIndex % drownedHubs.length];
    centerX = hub[0] + (rng() - 0.5) * 1.2;
    centerZ = hub[1] + (rng() - 0.5) * 1.0;
    orbitRadiusX = 1.3 + rng() * 1.8;
    orbitRadiusZ = 1.1 + rng() * 1.5;
    depthOffset = -(0.78 + rng() * 0.58);
  } else if (slotIndex < 12) {
    // School 2: Southern & southwestern clear shallows (visible from shore in `03_lake_shore.jpg` & wading!)
    const frac = (slotIndex - 6) / 5;
    centerX = 8.5 + frac * 18.0 + (rng() - 0.5) * 2.5;
    centerZ = 3.2 + Math.sin(frac * Math.PI) * 3.0 + (rng() - 0.5) * 1.6;
    orbitRadiusX = 1.8 + rng() * 2.2;
    orbitRadiusZ = 1.4 + rng() * 1.8;
    depthOffset = -(0.30 + rng() * 0.46);
  } else {
    // School 3: Deep central & eastern drowned-pine basin (including submerged pine at 41.2, 2.4!)
    const basinHubs: Array<[number, number]> = [
      [40.5, 1.5],
      [28.0, 2.5],
      [22.0, -6.0],
      [36.0, -12.0],
    ];
    const hub = basinHubs[(slotIndex - 12) % basinHubs.length];
    centerX = hub[0] + (rng() - 0.5) * 3.0;
    centerZ = hub[1] + (rng() - 0.5) * 2.5;
    orbitRadiusX = 2.0 + rng() * 2.8;
    orbitRadiusZ = 1.8 + rng() * 2.4;
    depthOffset = -(0.58 + rng() * 0.82);
  }

  // Ensure center is genuinely inside navigable water (>= 0.45m deep)
  if (terrain.getWaterDepth(centerX, centerZ) < 0.45) {
    centerX = THREE.MathUtils.lerp(centerX, WORLD_CONFIG.LAKE_CENTER.x, 0.35);
    centerZ = THREE.MathUtils.lerp(centerZ, WORLD_CONFIG.LAKE_CENTER.z, 0.35);
  }

  const swimPhase = rng() * Math.PI * 2;
  const x = centerX + Math.cos(swimPhase) * orbitRadiusX;
  const z = centerZ + Math.sin(swimPhase) * orbitRadiusZ;
  const bedY = terrain.getHeight(x, z);
  const clampedY = THREE.MathUtils.clamp(
    WORLD_CONFIG.LAKE_LEVEL + depthOffset,
    Math.min(WORLD_CONFIG.LAKE_LEVEL - 0.22, bedY + 0.28),
    WORLD_CONFIG.LAKE_LEVEL - 0.20
  );

  entity.x = x;
  entity.y = clampedY;
  entity.z = z;
  entity.rotationY = -swimPhase;

  return {
    slotIndex,
    bodyScale: 1.36 + rng() * 0.34,
    orbitRadiusX,
    orbitRadiusZ,
    centerX,
    centerZ,
    depthOffset,
    swimSpeed: 0.52 + rng() * 0.44,
    swimPhase,
    nextRippleTimer: 2.8 + rng() * 5.5,
    spookTimer: 0,
    deadFloatTimer: 0,
    isFloatingDead: false,
    sinkOffsetY: 0,
    driftX: 0,
    driftZ: 0,
    tailWagAngle: 0,
  };
}

// ============================================================================
// STRICT DRY-LAND, CAMPFIRE-AVOIDING, AUDIO-ACTIVE WILDLIFE SIMULATION
// ============================================================================

/**
 * Ironclad strict dry-land check for Alpine Red Deer:
 * Enforces lakeSdf >= 2.2m, lakeDistance >= 2.2m, terrain height >= 0.45m, ZERO water depth,
 * creekDistance >= 2.4m, inside bounds, and walkable alpine slope!
 */
export function isStrictlyDryLandForDeer(terrain: ITerrainSystem, x: number, z: number): boolean {
  if (!terrain.isInsideBounds(x, z, 10)) return false;
  if (terrain.getWaterDepth(x, z) > 0.002) return false;
  if (terrain.getLakeSignedDistance(x, z) < MIN_DEER_LAKE_SDF) return false;
  if (terrain.getLakeDistance(x, z) < MIN_DEER_LAKE_SDF) return false;
  if (terrain.getHeight(x, z) < MIN_DEER_GROUND_Y) return false;
  if (terrain.getCreekDistance(x, z) < MIN_DEER_CREEK_DIST) return false;
  if (terrain.getSlope(x, z) > 0.54) return false;
  return true;
}

/**
 * Finds the nearest strictly dry elevated alpine meadow spot for spawning or emergency inland safety snap!
 * Strictly enforces lakeDistance > 7.5m && height > 1.2m && lakeSdf >= 2.2m (NEVER in shallow lake water!).
 */
export function findNearestDryDeerSpot(
  terrain: ITerrainSystem,
  startX: number,
  startZ: number,
  avoidFires?: ReadonlyArray<{ x: number; z: number }>
): { x: number; z: number } {
  const isValidSpawn = (x: number, z: number, strictSpawn: boolean): boolean => {
    if (!terrain.isInsideBounds(x, z, 12)) return false;
    if (terrain.getWaterDepth(x, z) > 0.001) return false;
    const lsdf = terrain.getLakeSignedDistance(x, z);
    const ldist = terrain.getLakeDistance(x, z);
    const h = terrain.getHeight(x, z);
    if (lsdf < MIN_DEER_LAKE_SDF || ldist < MIN_DEER_LAKE_SDF || h < MIN_DEER_GROUND_Y) return false;
    if (strictSpawn && (ldist <= 7.5 || lsdf < 7.6 || h <= 1.2)) return false;
    if (terrain.getCreekDistance(x, z) < 3.8) return false;
    if (terrain.getSlope(x, z) >= 0.44) return false;
    if (avoidFires) {
      for (let i = 0; i < avoidFires.length; i++) {
        if (Math.hypot(x - avoidFires[i].x, z - avoidFires[i].z) < 18.0) return false;
      }
    }
    return true;
  };

  if (isValidSpawn(startX, startZ, true)) {
    return { x: startX, z: startZ };
  }

  // First search for strict elevated dry meadow (lakeDistance > 7.5m && height > 1.2m)
  for (let r = 1.5; r <= 48.0; r += 2.0) {
    for (let k = 0; k < 20; k++) {
      const a = (k / 20) * Math.PI * 2;
      const tx = startX + Math.cos(a) * r;
      const tz = startZ + Math.sin(a) * r;
      if (isValidSpawn(tx, tz, true)) {
        return { x: tx, z: tz };
      }
    }
  }

  // Fallback: guaranteed strictly dry land (lakeSdf >= 2.25 && height >= 0.48)
  for (let r = 1.0; r <= 55.0; r += 2.0) {
    for (let k = 0; k < 20; k++) {
      const a = (k / 20) * Math.PI * 2;
      const tx = startX + Math.cos(a) * r;
      const tz = startZ + Math.sin(a) * r;
      if (isValidSpawn(tx, tz, false)) {
        return { x: tx, z: tz };
      }
    }
  }
  return { x: -14, z: 28 };
}

function collectActiveFireThreats(
  ctx: WildlifeUpdateContext | undefined,
  summitPosFallback: Vec3,
  out: Array<{ x: number; z: number }>
): void {
  out.length = 0;
  if (ctx?.campfires) {
    for (let i = 0; i < ctx.campfires.length; i++) {
      const cf = ctx.campfires[i];
      if (cf.lit && (cf.fuel ?? 1) > 0) {
        out.push({ x: cf.x, z: cf.z });
      }
    }
  }
  if (ctx?.summitBeaconLit) {
    const sp = ctx.summitBeaconPos ?? summitPosFallback;
    out.push({ x: sp.x, z: sp.z });
  }
}

function nearestFireToPoint(
  activeFires: ReadonlyArray<{ x: number; z: number }>,
  x: number,
  z: number
): { dist: number; fx: number; fz: number } {
  let best = 999;
  let bx = 0;
  let bz = 0;
  for (let i = 0; i < activeFires.length; i++) {
    const f = activeFires[i];
    const d = Math.hypot(x - f.x, z - f.z);
    if (d < best) {
      best = d;
      bx = f.x;
      bz = f.z;
    }
  }
  return { dist: best, fx: bx, fz: bz };
}

const _activeFiresScratch: Array<{ x: number; z: number }> = [];

/**
 * Per-frame Alpine Red Deer update:
 * - Strict dry-land enforcement (lakeSdf >= 2.25m && height >= 0.48m EVERY SINGLE FRAME!)
 * - Muscular sloping cervid gait with grounded hooves
 * - Fast startled flee (7.2 m/s) when sprinting player approaches, axe swings (startleWildlife), or campfire lights!
 */
export function updateDeerRuntime(
  wr: WildlifeRuntime,
  dt: number,
  elapsed: number,
  atmo: AtmosphereState,
  playerPos: Vec3,
  playerSpeed: number,
  terrain: ITerrainSystem,
  onFishRipple: (pos: Vec3) => void,
  ctx: WildlifeUpdateContext | undefined,
  palette: DeerSharedPalette | null
): void {
  const e = wr.entity;
  const rig = wr.deer;
  if (!rig) return;

  if (palette) {
    palette.coatUniforms.uDeerNightFactor.value = atmo.isNight ? 1.0 : 0.0;
    palette.coatUniforms.uDeerRimStrength.value = atmo.isNight ? 0.22 : 0.30;
  }

  rig.root.visible = !(e.harvested || e.state === 'harvested');
  if (e.harvested || e.state === 'harvested') return;

  const emitSound = ctx?.onWildlifeSound;
  const summitFallback: Vec3 = { x: -57.6, y: 33.95, z: -73.9 };

  if (e.state === 'dead') {
    // Persist corpse visibly on grass until player walks up & presses [E] (120s despawn safeguard if unharvested!)
    rig.wasDead = true;
    if (rig.corpseTimer <= 0) {
      rig.corpseTimer = 120.0;
    } else {
      rig.corpseTimer -= dt;
      if (rig.corpseTimer <= 0) {
        e.harvested = true;
        e.state = 'harvested';
        rig.root.visible = false;
        return;
      }
    }

    const gy = Math.max(MIN_DEER_GROUND_Y, terrain.getHeight(e.x, e.z));
    // Keep downed deer corpse cleanly on dry grass bank (never drifting into deep water!)
    if (
      terrain.getWaterDepth(e.x, e.z) > 0.002 ||
      terrain.getLakeSignedDistance(e.x, e.z) < 1.45 ||
      gy < MIN_DEER_GROUND_Y
    ) {
      const safe = findNearestDryDeerSpot(terrain, e.x, e.z);
      e.x = safe.x;
      e.z = safe.z;
      e.y = terrain.getHeight(safe.x, safe.z);
    } else {
      e.y = gy;
    }

    // Natural grounded side-rest collapse pose on alpine grass (no floating, no stiff 90-deg pole flip!)
    rig.collapseProgress = Math.min(1.0, rig.collapseProgress + dt * 2.4);
    const norm = terrain.getNormal(e.x, e.z);
    rig.root.visible = true;
    rig.root.position.set(e.x, e.y + 0.02 * rig.baseScale, e.z);
    rig.root.rotation.y = e.rotationY;
    rig.root.rotation.x = THREE.MathUtils.clamp(-norm.z * 0.42, -0.32, 0.32);
    rig.root.rotation.z = THREE.MathUtils.clamp(norm.x * 0.42, -0.32, 0.32);

    rig.deadRoll += (1.38 - rig.deadRoll) * Math.min(1, dt * 4.2);
    rig.bodyGroup.rotation.z = rig.deadRoll;
    // Rest flank cleanly ON the grass surface (exact vertical balance for rolled torso + gentle settle)
    const rollLift = (1.0 - Math.cos(rig.deadRoll)) * 0.115 * rig.baseScale;
    const settleBob = Math.sin(rig.collapseProgress * Math.PI) * 0.07 * rig.baseScale;
    rig.root.position.y = e.y + (0.085 + rollLift) * rig.baseScale + settleBob;

    // Relax neck, head & folded legs naturally on the meadow grass
    const neckBone = rig.bones[1];
    const headBone = rig.bones[2];
    neckBone.rotation.x += (0.34 - neckBone.rotation.x) * Math.min(1, dt * 3.8);
    neckBone.rotation.z += (-0.18 - neckBone.rotation.z) * Math.min(1, dt * 3.8);
    headBone.rotation.x += (0.22 - headBone.rotation.x) * Math.min(1, dt * 3.8);
    headBone.rotation.z += (0.14 - headBone.rotation.z) * Math.min(1, dt * 3.8);
    for (const leg of rig.legs) {
      const targetUp = leg.isFront ? 0.48 : -0.32;
      const targetLow = leg.isFront ? 0.65 : 0.42;
      leg.upperBone.rotation.x += (targetUp - leg.upperBone.rotation.x) * Math.min(1, dt * 3.8);
      leg.lowerBone.rotation.x += (targetLow - leg.lowerBone.rotation.x) * Math.min(1, dt * 3.8);
    }
    return;
  }

  rig.wasDead = false;
  rig.collapseProgress = 0;
  rig.deadRoll = 0;
  rig.bodyGroup.rotation.z = 0;
  rig.root.rotation.x = 0;
  rig.root.rotation.z = 0;

  const dxP = e.x - playerPos.x;
  const dzP = e.z - playerPos.z;
  const distP = Math.hypot(dxP, dzP);

  collectActiveFireThreats(ctx, summitFallback, _activeFiresScratch);
  const fireNow = nearestFireToPoint(_activeFiresScratch, e.x, e.z);

  if (rig.startleFleeTimer > 0) rig.startleFleeTimer = Math.max(0, rig.startleFleeTimer - dt);

  // 1a. IRONCLAD EVERY-SINGLE-FRAME STRICT DRY-LAND CHECK (lakeSdf >= 2.25m && height >= 0.48m!)
  const curWaterDepth = terrain.getWaterDepth(e.x, e.z);
  const curLakeSdf = terrain.getLakeSignedDistance(e.x, e.z);
  const curLakeDist = terrain.getLakeDistance(e.x, e.z);
  const curGroundY = terrain.getHeight(e.x, e.z);
  const curCreekDist = terrain.getCreekDistance(e.x, e.z);
  const inOrTooCloseToWater =
    curWaterDepth > 0.002 ||
    curLakeSdf < MIN_DEER_LAKE_SDF ||
    curLakeDist < MIN_DEER_LAKE_SDF ||
    curGroundY < MIN_DEER_GROUND_Y ||
    curCreekDist < MIN_DEER_CREEK_DIST;

  // 1b. FIRE AVOIDANCE: NEVER approach or stand near ANY lit campfire within 18m!
  const tooCloseToFire = fireNow.dist < 18.0;
  // 1c. PLAYER AVOIDANCE (active day & night; sprinting & torch spook from farther away!)
  const torchLit = Boolean(ctx?.torchLit);
  const isPlayerSprinting = playerSpeed > 4.0;
  const playerFleeThreshold = torchLit
    ? 21.0
    : atmo.isNight
    ? isPlayerSprinting
      ? 15.0
      : 9.5
    : isPlayerSprinting
    ? 18.0
    : 11.5;
  const playerTooClose = distP < playerFleeThreshold;

  if (inOrTooCloseToWater) {
    e.state = 'fleeing';
    rig.fleeDuration = Math.max(rig.fleeDuration, 1.8);
    rig.startleFleeTimer = Math.max(rig.startleFleeTimer, 1.5);
    rig.fleeTargetAngle = findDryEscapeHeading(terrain, e.x, e.z, e.rotationY, _activeFiresScratch);
  } else if (tooCloseToFire) {
    if (e.state !== 'fleeing') {
      e.state = 'fleeing';
      rig.fleeDuration = 2.8;
      rig.startleFleeTimer = Math.max(rig.startleFleeTimer, 2.0);
    }
    const awayFireAngle = Math.atan2(e.x - fireNow.fx, e.z - fireNow.fz);
    rig.fleeTargetAngle = steerDryTangentAwayFromThreat(
      terrain,
      e.x,
      e.z,
      awayFireAngle,
      fireNow.fx,
      fireNow.fz,
      _activeFiresScratch
    );
  } else if (playerTooClose || rig.startleFleeTimer > 0) {
    if (e.state !== 'fleeing') {
      e.state = 'fleeing';
      rig.fleeDuration = 2.4;
      const awayPlayerAngle = Math.atan2(dxP, dzP);
      rig.fleeTargetAngle = steerDryTangentAwayFromThreat(
        terrain,
        e.x,
        e.z,
        awayPlayerAngle,
        playerPos.x,
        playerPos.z,
        _activeFiresScratch
      );
    } else {
      rig.fleeDuration = Math.max(rig.fleeDuration, 1.1);
      const desired = Math.atan2(dxP, dzP);
      const safeDesired = steerDryTangentAwayFromThreat(
        terrain,
        e.x,
        e.z,
        desired,
        playerPos.x,
        playerPos.z,
        _activeFiresScratch
      );
      rig.fleeTargetAngle = lerpAngle(rig.fleeTargetAngle, safeDesired, Math.min(1, dt * 4.8));
    }
  } else if (e.state === 'fleeing') {
    rig.fleeDuration -= dt;
    if (rig.fleeDuration <= 0 && distP > playerFleeThreshold + 6 && fireNow.dist > 21) {
      e.state = 'alert';
      rig.alertTimer = 1.8;
    }
  } else if (distP < (atmo.isNight ? 16.5 : 22.0) || fireNow.dist < 22.0) {
    if (fireNow.dist < 21.0) {
      e.state = 'wandering';
      rig.fleeTargetAngle = steerDryTangentAwayFromThreat(
        terrain,
        e.x,
        e.z,
        Math.atan2(e.x - fireNow.fx, e.z - fireNow.fz),
        fireNow.fx,
        fireNow.fz,
        _activeFiresScratch
      );
      rig.wanderTimer = 3.0;
    } else if (e.state !== 'alert') {
      e.state = 'alert';
      rig.alertTimer = 2.4;
    }
  } else if (e.state === 'alert') {
    rig.alertTimer -= dt;
    if (rig.alertTimer <= 0) {
      e.state = 'wandering';
      rig.wanderTimer = 3.5;
    }
  }

  // State-driven movement & gait timing (startled deer flee FAST at 7.2 m/s!)
  let moveSpeed = 0;
  if (e.state === 'fleeing') {
    moveSpeed = 7.2;
    e.animPhase += dt * 14.0;
  } else if (e.state === 'wandering') {
    rig.wanderTimer -= dt;
    if (rig.wanderTimer <= 0) {
      if (Math.random() < 0.56) {
        e.state = 'grazing';
        rig.wanderTimer = 4.5 + Math.random() * 6.0;
      } else {
        rig.fleeTargetAngle = findSafeWanderHeading(terrain, e.x, e.z, e.rotationY, _activeFiresScratch);
        rig.wanderTimer = 3.5 + Math.random() * 4.5;
      }
    } else {
      const probeX = e.x + Math.sin(rig.fleeTargetAngle) * 2.6;
      const probeZ = e.z + Math.cos(rig.fleeTargetAngle) * 2.6;
      const probeFire = nearestFireToPoint(_activeFiresScratch, probeX, probeZ);
      if (!isStrictlyDryLandForDeer(terrain, probeX, probeZ) || probeFire.dist < 17.0) {
        rig.fleeTargetAngle = findSafeWanderHeading(terrain, e.x, e.z, e.rotationY, _activeFiresScratch);
        rig.wanderTimer = Math.max(rig.wanderTimer, 1.8);
      }
    }
    moveSpeed = 1.12;
    e.animPhase += dt * 4.0;
  } else if (e.state === 'grazing') {
    rig.wanderTimer -= dt;
    if (rig.wanderTimer <= 0) {
      e.state = 'wandering';
      rig.fleeTargetAngle = findSafeWanderHeading(terrain, e.x, e.z, e.rotationY, _activeFiresScratch);
      rig.wanderTimer = 3.5 + Math.random() * 4.0;
    }
    moveSpeed = 0;
    e.animPhase += dt * 1.4;
  } else {
    e.animPhase += dt * 2.0;
  }

  // Execute movement with STRICT dry-land enforcement EVERY SINGLE STEP!
  if (moveSpeed > 0.05) {
    const turnSpeed = e.state === 'fleeing' ? 5.8 : 2.4;
    const angDiff = shortestAngleDiff(e.rotationY, rig.fleeTargetAngle);
    e.rotationY += Math.sign(angDiff) * Math.min(Math.abs(angDiff), dt * turnSpeed);

    const stepDist = moveSpeed * dt;
    let moveAng = e.rotationY;
    let moved = false;

    const candidateOffsets = [0, 0.35, -0.35, 0.72, -0.72, 1.15, -1.15, 1.65, -1.65, 2.2, -2.2];
    for (let k = 0; k < candidateOffsets.length; k++) {
      const tryAng = moveAng + candidateOffsets[k];
      const nx = e.x + Math.sin(tryAng) * stepDist;
      const nz = e.z + Math.cos(tryAng) * stepDist;

      const nextWater = terrain.getWaterDepth(nx, nz);
      const nextLakeSdf = terrain.getLakeSignedDistance(nx, nz);
      const nextLakeDist = terrain.getLakeDistance(nx, nz);
      const nextGroundY = terrain.getHeight(nx, nz);
      const nextCreekDist = terrain.getCreekDistance(nx, nz);
      const nextSlope = terrain.getSlope(nx, nz);

      // STRICT DRY LAND GUARD EVERY SINGLE STEP (nextLakeSdf >= 2.25m && height >= 0.48m!)
      if (!inOrTooCloseToWater) {
        if (
          nextWater > 0.002 ||
          nextLakeSdf < MIN_DEER_LAKE_SDF ||
          nextLakeDist < MIN_DEER_LAKE_SDF ||
          nextGroundY < MIN_DEER_GROUND_Y ||
          nextCreekDist < MIN_DEER_CREEK_DIST ||
          nextSlope > 0.62
        ) {
          continue;
        }
        // Also verify front hoof won't dip toward Mirrorwater Tarn shoreline!
        const hoofX = nx + Math.sin(tryAng) * 0.55;
        const hoofZ = nz + Math.cos(tryAng) * 0.55;
        if (
          terrain.getLakeSignedDistance(hoofX, hoofZ) < MIN_DEER_LAKE_SDF ||
          terrain.getHeight(hoofX, hoofZ) < MIN_DEER_GROUND_Y
        ) {
          continue;
        }
      } else {
        // Emergency escape inland — must strictly improve dry-land score!
        const curScore = curLakeSdf + curGroundY * 3.0 - curWaterDepth * 12.0;
        const nextScore = nextLakeSdf + nextGroundY * 3.0 - nextWater * 12.0;
        if (nextScore <= curScore + 0.01 && !isStrictlyDryLandForDeer(terrain, nx, nz)) {
          continue;
        }
      }

      const nextFire = nearestFireToPoint(_activeFiresScratch, nx, nz);
      if (nextFire.dist < 12.0 && nextFire.dist <= fireNow.dist) {
        continue;
      }

      e.x = nx;
      e.z = nz;
      e.velocityX = Math.sin(tryAng) * moveSpeed;
      e.velocityZ = Math.cos(tryAng) * moveSpeed;
      if (k > 0) rig.fleeTargetAngle = tryAng;
      moved = true;
      break;
    }

    if (!moved) {
      // Safe inland nudge away from lake center so deer can NEVER get wedged near water!
      const awayLakeX = e.x - WORLD_CONFIG.LAKE_CENTER.x;
      const awayLakeZ = e.z - WORLD_CONFIG.LAKE_CENTER.z;
      const lLen = Math.hypot(awayLakeX, awayLakeZ) || 1;
      const nx = e.x + (awayLakeX / lLen) * stepDist * 0.9;
      const nz = e.z + (awayLakeZ / lLen) * stepDist * 0.9;
      if (
        terrain.isInsideBounds(nx, nz, 8) &&
        terrain.getLakeSignedDistance(nx, nz) >= curLakeSdf &&
        terrain.getWaterDepth(nx, nz) <= curWaterDepth
      ) {
        e.x = nx;
        e.z = nz;
        rig.fleeTargetAngle = Math.atan2(awayLakeX, awayLakeZ);
      }
      e.velocityX = 0;
      e.velocityZ = 0;
    }

    if (emitSound && moved && (e.state === 'fleeing' || distP < 20.0)) {
      rig.hoofStepTimer -= dt;
      if (rig.hoofStepTimer <= 0) {
        const fleeVol = e.state === 'fleeing' ? 0.88 : 0.38;
        const atten = THREE.MathUtils.clamp(1.0 - distP / 28.0, 0.08, 1.0);
        emitSound('deer_step', e.x, terrain.getHeight(e.x, e.z) + 0.12, e.z, fleeVol * atten);
        rig.hoofStepTimer = e.state === 'fleeing' ? 0.20 : 0.56;
      }
    }
  } else {
    e.velocityX = 0;
    e.velocityZ = 0;
  }

  // FINAL UNCONDITIONAL PER-FRAME IRONCLAD DRY-LAND GUARD!
  // Guarantees NO deer hoof EVER stands in Mirrorwater Tarn shallow water (lakeSdf >= 2.25m && height >= 0.48m)!
  const postLakeSdf = terrain.getLakeSignedDistance(e.x, e.z);
  const postLakeDist = terrain.getLakeDistance(e.x, e.z);
  const postGroundY = terrain.getHeight(e.x, e.z);
  const postWater = terrain.getWaterDepth(e.x, e.z);
  if (
    postWater > 0.002 ||
    postLakeSdf < MIN_DEER_LAKE_SDF ||
    postLakeDist < MIN_DEER_LAKE_SDF ||
    postGroundY < MIN_DEER_GROUND_Y
  ) {
    const safe = findNearestDryDeerSpot(terrain, e.x, e.z, _activeFiresScratch);
    e.x = safe.x;
    e.z = safe.z;
    e.y = terrain.getHeight(safe.x, safe.z);
    rig.root.position.set(e.x, e.y, e.z);
  }

  // Terrain height & natural alpine hillside alignment
  const gy = terrain.getHeight(e.x, e.z);
  e.y = gy;
  rig.root.position.set(e.x, gy, e.z);
  rig.root.rotation.y = e.rotationY;

  const fwdX = Math.sin(e.rotationY) * 0.50;
  const fwdZ = Math.cos(e.rotationY) * 0.50;
  const hFront = terrain.getHeight(e.x + fwdX, e.z + fwdZ);
  const hBack = terrain.getHeight(e.x - fwdX, e.z - fwdZ);
  const leftX = Math.cos(e.rotationY) * 0.32;
  const leftZ = -Math.sin(e.rotationY) * 0.32;
  const hLeft = terrain.getHeight(e.x - leftX, e.z - leftZ);
  const hRight = terrain.getHeight(e.x + leftX, e.z + leftZ);
  const targetPitch = THREE.MathUtils.clamp((hBack - hFront) * 0.42, -0.22, 0.22);
  const targetRoll = THREE.MathUtils.clamp((hRight - hLeft) * 0.42, -0.20, 0.20);
  rig.root.rotation.x += (targetPitch - rig.root.rotation.x) * Math.min(1, dt * 6.0);
  rig.root.rotation.z += (targetRoll - rig.root.rotation.z) * Math.min(1, dt * 6.0);

  // Muscular red deer skeletal bone animation (shorter sloping neck looks natural & grounded — ZERO giraffe stiffness!)
  const pelvisBone = rig.bones[0];
  const neckBone = rig.bones[1];
  const headBone = rig.bones[2];
  const earLBone = rig.bones[3];
  const earRBone = rig.bones[4];
  const tailBone = rig.bones[5];

  if (e.state === 'grazing') {
    // Sample ground height right beneath muzzle so grazing touches real alpine meadow grass cleanly!
    const muzzleX = e.x + Math.sin(e.rotationY) * 0.88;
    const muzzleZ = e.z + Math.cos(e.rotationY) * 0.88;
    const muzzleGroundY = terrain.getHeight(muzzleX, muzzleZ);
    const deltaH = gy - muzzleGroundY;
    // Dry-shore drinking ONLY strictly on elevated dry pebble bank (lakeSdf >= 2.8m && height >= 0.60m!)
    const isDryShoreDrink =
      curWaterDepth === 0 &&
      curLakeSdf >= 2.8 &&
      curLakeDist >= 2.8 &&
      curGroundY >= 0.60 &&
      Math.sin(elapsed * 0.45 + e.x) > 0.35;
    if (isDryShoreDrink) {
      const toLakeAng = Math.atan2(WORLD_CONFIG.LAKE_CENTER.x - e.x, WORLD_CONFIG.LAKE_CENTER.z - e.z);
      e.rotationY = lerpAngle(e.rotationY, toLakeAng, Math.min(1, dt * 1.8));
      if (Math.random() < dt * 0.08) {
        onFishRipple({
          x: WORLD_CONFIG.LAKE_CENTER.x + (e.x - WORLD_CONFIG.LAKE_CENTER.x) * 0.88,
          y: WORLD_CONFIG.LAKE_LEVEL + 0.025,
          z: WORLD_CONFIG.LAKE_CENTER.z + (e.z - WORLD_CONFIG.LAKE_CENTER.z) * 0.88,
        });
      }
    }
    const grazeBob = Math.sin(e.animPhase * 2.8) * 0.055;
    const neckTarget = THREE.MathUtils.clamp(1.02 + deltaH * 0.55 + grazeBob + (isDryShoreDrink ? 0.08 : 0), 0.78, 1.32);
    neckBone.rotation.x += (neckTarget - neckBone.rotation.x) * Math.min(1, dt * 3.8);
    neckBone.rotation.y += (Math.sin(elapsed * 0.65 + e.x) * 0.12 - neckBone.rotation.y) * Math.min(1, dt * 2.5);
    headBone.rotation.x += (0.40 - grazeBob * 0.50 - headBone.rotation.x) * Math.min(1, dt * 3.8);
    headBone.rotation.y *= 0.92;
    earLBone.rotation.z += (0.64 + Math.sin(elapsed * 2.6 + e.x) * 0.16 - earLBone.rotation.z) * Math.min(1, dt * 6.0);
    earRBone.rotation.z += (-0.64 - Math.cos(elapsed * 2.2 + e.z) * 0.16 - earRBone.rotation.z) * Math.min(1, dt * 6.0);
    tailBone.rotation.x = 0.52 + Math.sin(elapsed * 4.1 + e.x) * 0.08;
    pelvisBone.position.y = Math.sin(e.animPhase * 1.5) * 0.01;
    pelvisBone.rotation.x = 0;
    for (const leg of rig.legs) {
      leg.upperBone.rotation.x *= 0.86;
      leg.lowerBone.rotation.x *= 0.86;
    }
  } else if (e.state === 'alert') {
    // Noble proud alert posture with muscular sloping neck held forward & attentive!
    neckBone.rotation.x += (-0.14 - neckBone.rotation.x) * Math.min(1, dt * 6.5);
    neckBone.rotation.y *= 0.88;
    headBone.rotation.x += (0.06 - headBone.rotation.x) * Math.min(1, dt * 6.5);
    headBone.rotation.y = Math.sin(elapsed * 2.3 + e.x) * 0.14;
    earLBone.rotation.z += (0.26 + Math.sin(elapsed * 4.5) * 0.08 - earLBone.rotation.z) * Math.min(1, dt * 8.0);
    earRBone.rotation.z += (-0.26 - Math.cos(elapsed * 4.1) * 0.08 - earRBone.rotation.z) * Math.min(1, dt * 8.0);
    tailBone.rotation.x = 0.72;
    pelvisBone.position.y = Math.sin(elapsed * 3.0) * 0.012;
    pelvisBone.rotation.x = 0;
    for (const leg of rig.legs) {
      leg.upperBone.rotation.x *= 0.84;
      leg.lowerBone.rotation.x *= 0.84;
    }
  } else if (e.state === 'fleeing') {
    // Fast dynamic alpine bounding gallop + raised white alarm flag tail!
    const p = e.animPhase;
    const bound = Math.sin(p);
    neckBone.rotation.x += (0.22 + bound * 0.14 - neckBone.rotation.x) * Math.min(1, dt * 11.0);
    neckBone.rotation.y *= 0.85;
    headBone.rotation.x += (0.10 - headBone.rotation.x) * Math.min(1, dt * 10.0);
    headBone.rotation.y *= 0.85;
    earLBone.rotation.z += (0.45 - earLBone.rotation.z) * Math.min(1, dt * 8.0);
    earRBone.rotation.z += (-0.45 - earRBone.rotation.z) * Math.min(1, dt * 8.0);
    pelvisBone.position.y = Math.max(0, Math.sin(p * 2.0)) * 0.22;
    pelvisBone.rotation.x = bound * 0.14;
    tailBone.rotation.x = 1.28;
    for (const leg of rig.legs) {
      const lp = p + (leg.isFront ? 0 : 1.45) + leg.side * 0.22;
      leg.upperBone.rotation.x = Math.sin(lp) * 0.88;
      leg.lowerBone.rotation.x = (leg.isFront ? -1 : 1) * Math.max(0, Math.cos(lp)) * 0.96;
    }
  } else {
    // Graceful 4-beat diagonal walking stride with natural knee/hock flexion
    const p = e.animPhase;
    neckBone.rotation.x += (0.12 + Math.sin(p * 2.0) * 0.04 - neckBone.rotation.x) * Math.min(1, dt * 4.8);
    neckBone.rotation.y *= 0.9;
    headBone.rotation.x += (0.12 - headBone.rotation.x) * Math.min(1, dt * 4.8);
    headBone.rotation.y *= 0.9;
    earLBone.rotation.z += (0.54 + Math.sin(elapsed * 2.4 + e.x) * 0.14 - earLBone.rotation.z) * Math.min(1, dt * 5.0);
    earRBone.rotation.z += (-0.54 - Math.cos(elapsed * 2.1 + e.z) * 0.14 - earRBone.rotation.z) * Math.min(1, dt * 5.0);
    tailBone.rotation.x = 0.60;
    pelvisBone.position.y = Math.abs(Math.sin(p)) * 0.032;
    pelvisBone.rotation.x = Math.sin(p * 2.0) * 0.02;
    for (const leg of rig.legs) {
      const lp = p + leg.phaseOffset;
      leg.upperBone.rotation.x = Math.sin(lp) * 0.44;
      leg.lowerBone.rotation.x = (leg.isFront ? 1 : -1) * Math.max(0, Math.cos(lp)) * 0.46;
    }
  }
}

/**
 * Per-frame Feathered Mountain Bird update (Golden Eagles & Alpine Choughs):
 * Includes dramatic coordinated Flock Crossing across Mirrorwater Tarn when Frostspire Summit Beacon is lit!
 */
export function updateBirdRuntime(
  wr: WildlifeRuntime,
  dt: number,
  elapsed: number,
  atmo: AtmosphereState,
  playerPos: Vec3,
  terrain: ITerrainSystem,
  ctx?: WildlifeUpdateContext
): void {
  const e = wr.entity;
  const rig = wr.bird;
  if (!rig) return;

  if (rig.startleSoundCooldown > 0) rig.startleSoundCooldown = Math.max(0, rig.startleSoundCooldown - dt);
  const emitSound = ctx?.onWildlifeSound;

  if (e.harvested || e.state === 'harvested') return;

  if (e.state === 'dead') {
    rig.wasDead = true;
    if (!rig.hasFallTarget) {
      rig.hasFallTarget = true;
      // If shot over Mirrorwater Tarn water, gently glide to nearest dry grassy bank so player can walk up & press [E]!
      if (terrain.getWaterDepth(e.x, e.z) > 0.01 || terrain.getLakeSignedDistance(e.x, e.z) < 0.8) {
        const safe = findNearestDryDeerSpot(terrain, e.x, e.z);
        rig.fallTargetX = safe.x;
        rig.fallTargetZ = safe.z;
      } else {
        rig.fallTargetX = e.x;
        rig.fallTargetZ = e.z;
      }
    }

    const targetGroundY = Math.max(
      terrain.getHeight(rig.fallTargetX, rig.fallTargetZ),
      terrain.getWaterDepth(rig.fallTargetX, rig.fallTargetZ) > 0.01 ? MIN_DEER_GROUND_Y : -50
    ) + 0.08;

    if (e.y > targetGroundY + 0.03) {
      // Glide smoothly onto dry grass while tumbling gently down!
      const glide = Math.min(1, dt * 3.4);
      e.x += (rig.fallTargetX - e.x) * glide;
      e.z += (rig.fallTargetZ - e.z) * glide;
      e.y = Math.max(targetGroundY, e.y - 6.4 * dt);
      rig.tumbleRotZ += dt * 3.1;
      rig.tumbleRotX += dt * 2.2;
      rig.currentFlapAngle = Math.sin(elapsed * 15.0) * 0.26 - 0.32;
    } else {
      // Settled visibly on the grass with folded wings until player presses [E] to harvest (120s despawn safeguard!)
      e.x = rig.fallTargetX;
      e.z = rig.fallTargetZ;
      e.y = terrain.getHeight(e.x, e.z) + 0.08;
      rig.tumbleRotX = 0.18;
      rig.tumbleRotZ = 1.46;
      rig.currentFlapAngle = -0.66;

      if (rig.corpseTimer <= 0) {
        rig.corpseTimer = 120.0;
      } else {
        rig.corpseTimer -= dt;
        if (rig.corpseTimer <= 0) {
          e.harvested = true;
          e.state = 'harvested';
        }
      }
    }
    return;
  }

  rig.wasDead = false;
  rig.hasFallTarget = false;
  rig.corpseTimer = 0;

  if (e.health < rig.lastHealth) {
    rig.lastHealth = e.health;
    rig.startleTimer = Math.max(rig.startleTimer, 4.5);
    if (emitSound && rig.startleSoundCooldown <= 0) {
      const vol = THREE.MathUtils.clamp(1.0 - Math.hypot(e.x - playerPos.x, e.y - playerPos.y, e.z - playerPos.z) / 42.0, 0.25, 0.95);
      emitSound('bird_startle', e.x, e.y, e.z, vol);
      rig.startleSoundCooldown = 2.5;
    }
  }

  const distP = Math.hypot(e.x - playerPos.x, e.z - playerPos.z);
  const dyP = Math.abs(e.y - (playerPos.y + 1.5));
  const closeToPlayer = distP < 18.0 && dyP < 14.0;

  if (closeToPlayer && rig.startleTimer <= 0.2 && rig.lakeCrossingTimer <= 0) {
    rig.startleTimer = 3.8;
    rig.orbitAltitude = Math.min(54, rig.orbitAltitude + 6.5);
    if (emitSound && rig.startleSoundCooldown <= 0) {
      const vol = THREE.MathUtils.clamp(1.0 - distP / 34.0, 0.25, 0.92);
      emitSound('bird_startle', e.x, e.y, e.z, vol);
      rig.startleSoundCooldown = 4.5;
    }
  }

  const prevX = e.x;
  const prevZ = e.z;
  let targetX = e.x;
  let targetY = e.y;
  let targetZ = e.z;

  if (rig.lakeCrossingTimer > 0) {
    // EPIC FLOCK ACROSS MIRRORWATER TARN (triggered by Frostspire Summit Beacon / launchAllBirdsAcrossLake!)
    rig.lakeCrossingTimer = Math.max(0, rig.lakeCrossingTimer - dt);
    const cx = WORLD_CONFIG.LAKE_CENTER.x;
    const cz = WORLD_CONFIG.LAKE_CENTER.z;
    const sweepRadiusX = 34 + (rig.index % 3) * 8;
    const sweepRadiusZ = 24 + (rig.index % 3) * 5;
    const dir = rig.index % 2 === 0 ? 1 : -1;
    rig.lakeCrossingPhase += dt * (0.48 + (rig.index % 3) * 0.05) * dir;

    // Wide dramatic sweeping alpine arc soaring right across Mirrorwater Tarn & visible from both Summit & Lake!
    targetX = cx + Math.cos(rig.lakeCrossingPhase) * sweepRadiusX;
    targetZ = cz + Math.sin(rig.lakeCrossingPhase) * sweepRadiusZ;
    const baseFlockAlt = 16.5 + (rig.index % 4) * 3.2 + Math.sin(rig.lakeCrossingPhase * 1.5 + rig.index) * 1.8;
    const gy = terrain.getHeight(targetX, targetZ);
    targetY = Math.max(gy + 9.0, baseFlockAlt);
    rig.orbitAltitude = targetY;

    const blend = Math.min(1, dt * 3.4);
    e.x += (targetX - e.x) * blend;
    e.z += (targetZ - e.z) * blend;
    e.y += (targetY - e.y) * blend;

    const flapFreq = rig.flapSpeed * 1.9;
    rig.currentFlapAngle = Math.sin(elapsed * flapFreq + rig.index * 1.4) * 0.62 + 0.14;
    e.state = 'soaring';
    e.animPhase += dt;
  } else {
    if (rig.startleTimer > 0) {
      rig.startleTimer = Math.max(0, rig.startleTimer - dt);
      rig.orbitAltitude = Math.min(54, rig.orbitAltitude + dt * 4.2);
    } else {
      const gy = terrain.getHeight(e.x, e.z);
      const targetAlt = Math.max(gy + 10, rig.baseAltitude);
      rig.orbitAltitude += (targetAlt - rig.orbitAltitude) * Math.min(1, dt * 0.35);
    }

    rig.orbitPhase += rig.orbitSpeed * dt * (rig.startleTimer > 0 ? 1.95 : 1.0);
    targetX = rig.orbitCenterX + Math.cos(rig.orbitPhase) * rig.orbitRadius;
    targetZ = rig.orbitCenterZ + Math.sin(rig.orbitPhase) * rig.orbitRadius;
    const gy = terrain.getHeight(targetX, targetZ);
    targetY = Math.max(gy + 8.5, rig.orbitAltitude + Math.sin(elapsed * 0.7 + rig.orbitPhase) * 1.35);

    const blend = Math.min(1, dt * 3.8);
    e.x += (targetX - e.x) * blend;
    e.z += (targetZ - e.z) * blend;
    e.y += (targetY - e.y) * blend;

    const flapFreq = rig.startleTimer > 0 ? rig.flapSpeed * 2.25 : rig.flapSpeed;
    const glideWave =
      rig.startleTimer > 0 ? 1.0 : Math.max(0.18, Math.sin(elapsed * 0.8 + rig.orbitPhase * 2.1) * 0.5 + 0.5);
    rig.currentFlapAngle = Math.sin(elapsed * flapFreq + rig.orbitPhase * 3.0) * (0.22 + glideWave * 0.52) + 0.10;
    e.state = rig.startleTimer > 0 ? 'fleeing' : 'soaring';
    e.animPhase += dt;
  }

  const vx = e.x - prevX;
  const vz = e.z - prevZ;
  if (Math.hypot(vx, vz) > 0.001) {
    e.rotationY = Math.atan2(vx, vz);
  }
  e.velocityX = vx / Math.max(dt, 0.001);
  e.velocityZ = vz / Math.max(dt, 0.001);
  const bankTarget = rig.lakeCrossingTimer > 0 ? 0.22 * (rig.index % 2 === 0 ? 1 : -1) : -rig.orbitSpeed * 0.26;
  rig.bankAngle += (bankTarget - rig.bankAngle) * Math.min(1, dt * 4.0);
  void atmo;
}

/**
 * Updates BOTH InstancedMesh matrices (body + GPU-flapping wings) for all 9 birds — ZERO GC!
 */
export function syncBirdInstanceMatrices(
  flock: BirdInstancedFlock,
  runtimes: ReadonlyArray<WildlifeRuntime>
): void {
  const flapArr = flock.wingFlapAttr.array as Float32Array;
  for (let i = 0; i < flock.count; i++) {
    const wr = runtimes[i];
    if (!wr || !wr.bird || wr.entity.harvested || wr.entity.state === 'harvested') {
      flock.bodyInstanced.setMatrixAt(i, _hiddenMat4);
      flock.wingsInstanced.setMatrixAt(i, _hiddenMat4);
      flapArr[i] = 0;
      continue;
    }
    const e = wr.entity;
    const rig = wr.bird;
    _tmpPos.set(e.x, e.y, e.z);
    _tmpScale.setScalar(rig.scale * (e.state === 'dead' ? 1.15 : 1.0));
    if (e.state === 'dead') {
      _tmpEuler.set(rig.tumbleRotX, e.rotationY, rig.tumbleRotZ, 'YXZ');
    } else {
      _tmpEuler.set(0, e.rotationY, rig.bankAngle, 'YXZ');
    }
    _tmpQuat.setFromEuler(_tmpEuler);
    _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
    flock.bodyInstanced.setMatrixAt(i, _tmpMat4);
    flock.wingsInstanced.setMatrixAt(i, _tmpMat4);
    flapArr[i] = rig.currentFlapAngle;
  }
  flock.bodyInstanced.instanceMatrix.needsUpdate = true;
  flock.wingsInstanced.instanceMatrix.needsUpdate = true;
  flock.wingFlapAttr.needsUpdate = true;
}

/**
 * Per-frame Alpine Lake Trout & Floating Dead Fish update!
 * - Living trout swim gracefully in Mirrorwater Tarn crystal-clear shallows & dart away from wading player.
 * - Shot fish float BELLY-UP on the lake surface for 20s before gently sinking so player can wade up and press [E]!
 */
export function updateFishRuntime(
  wr: WildlifeRuntime,
  dt: number,
  elapsed: number,
  playerPos: Vec3,
  terrain: ITerrainSystem,
  onFishRipple: (pos: Vec3) => void
): void {
  const e = wr.entity;
  const rig = wr.fish;
  if (!rig) return;

  if (e.state === 'harvested') {
    rig.isFloatingDead = false;
    return;
  }

  // Floating belly-up dead fish on Mirrorwater Tarn surface (20s before sinking!)
  if (e.state === 'dead' || rig.isFloatingDead) {
    e.state = 'dead';
    rig.isFloatingDead = true;
    rig.deadFloatTimer -= dt;

    // Gentle drift on lake surface current
    const nx = e.x + rig.driftX * dt;
    const nz = e.z + rig.driftZ * dt;
    if (terrain.getWaterDepth(nx, nz) > 0.08) {
      e.x = nx;
      e.z = nz;
    }
    rig.driftX *= Math.max(0, 1 - dt * 0.35);
    rig.driftZ *= Math.max(0, 1 - dt * 0.35);

    // Float belly-up on surface for 20s, then gently sink during final 3s!
    if (rig.deadFloatTimer <= 0) {
      e.harvested = true;
      e.state = 'harvested';
      rig.isFloatingDead = false;
      return;
    }
    if (rig.deadFloatTimer < 3.0) {
      rig.sinkOffsetY -= dt * 0.24;
    } else {
      rig.sinkOffsetY = 0;
    }

    const bob = Math.sin(elapsed * 2.4 + rig.slotIndex * 1.9) * 0.018;
    e.y = WORLD_CONFIG.LAKE_LEVEL + 0.032 + bob + rig.sinkOffsetY;
    // Limp, delicate surface sway (no active swimming wag)
    rig.tailWagAngle = Math.sin(elapsed * 3.2 + rig.slotIndex) * 0.08;

    rig.nextRippleTimer -= dt;
    if (rig.nextRippleTimer <= 0 && rig.deadFloatTimer > 2.0) {
      rig.nextRippleTimer = 2.6 + Math.random() * 1.8;
      onFishRipple({ x: e.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.025, z: e.z });
    }
    return;
  }

  // Living swimming trout (strictly submerged below surface & above lakebed; lively around drowned pines!)
  const distP = Math.hypot(e.x - playerPos.x, e.z - playerPos.z);
  const playerRightInWater = playerPos.y < WORLD_CONFIG.LAKE_LEVEL - 0.12 && distP < 3.1;
  if (playerRightInWater) {
    rig.spookTimer = 1.5;
  } else if (rig.spookTimer > 0) {
    rig.spookTimer = Math.max(0, rig.spookTimer - dt);
  }

  const spookBoost = rig.spookTimer > 0 ? 2.6 : 1.0;
  rig.swimPhase += dt * rig.swimSpeed * spookBoost;

  let nx = rig.centerX + Math.cos(rig.swimPhase) * rig.orbitRadiusX;
  let nz = rig.centerZ + Math.sin(rig.swimPhase) * rig.orbitRadiusZ;

  if (rig.spookTimer > 0 && distP > 0.05) {
    const awayX = (e.x - playerPos.x) / distP;
    const awayZ = (e.z - playerPos.z) / distP;
    const dartX = nx + awayX * dt * 2.6;
    const dartZ = nz + awayZ * dt * 2.6;
    if (terrain.getWaterDepth(dartX, dartZ) >= 0.30) {
      nx = dartX;
      nz = dartZ;
    }
  }

  if (terrain.getWaterDepth(nx, nz) < 0.36) {
    rig.centerX += (WORLD_CONFIG.LAKE_CENTER.x - rig.centerX) * dt * 1.4;
    rig.centerZ += (WORLD_CONFIG.LAKE_CENTER.z - rig.centerZ) * dt * 1.4;
    nx = e.x;
    nz = e.z;
  }

  const vx = nx - e.x;
  const vz = nz - e.z;
  e.x = nx;
  e.z = nz;
  const bedY = terrain.getHeight(nx, nz);
  const maxSwimY = WORLD_CONFIG.LAKE_LEVEL - 0.18;
  const minSwimY = Math.min(maxSwimY, bedY + 0.26);
  e.y = THREE.MathUtils.clamp(
    WORLD_CONFIG.LAKE_LEVEL + rig.depthOffset + Math.sin(elapsed * 2.4 + rig.swimPhase) * 0.08,
    minSwimY,
    maxSwimY
  );
  if (Math.hypot(vx, vz) > 0.0005) {
    e.rotationY = Math.atan2(vx, vz);
  }
  e.velocityX = vx / Math.max(dt, 0.001);
  e.velocityZ = vz / Math.max(dt, 0.001);
  e.animPhase += dt * 10.5 * spookBoost;

  rig.tailWagAngle = Math.sin(e.animPhase * 2.0) * 0.98;

  rig.nextRippleTimer -= dt;
  if (rig.nextRippleTimer <= 0) {
    rig.nextRippleTimer = 6.5 + Math.random() * 8.5;
    if (distP < 32 && e.y > WORLD_CONFIG.LAKE_LEVEL - 0.55) {
      onFishRipple({ x: e.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.02, z: e.z });
    }
  }
}

/**
 * Updates BOTH InstancedMesh matrices (body + GPU-wagging caudal tail) for ALL fish & floating dead fish — ZERO GC!
 */
export function syncFishInstanceMatrices(
  school: FishInstancedSchool,
  fishRuntimes: ReadonlyArray<WildlifeRuntime>
): void {
  const wagArr = school.tailWagAttr.array as Float32Array;
  for (let slot = 0; slot < school.maxSlots; slot++) {
    // Find runtime occupying this slot
    let active: WildlifeRuntime | null = null;
    for (let i = 0; i < fishRuntimes.length; i++) {
      if (fishRuntimes[i].fish && fishRuntimes[i].fish!.slotIndex === slot) {
        active = fishRuntimes[i];
        break;
      }
    }
    if (!active || !active.fish || active.entity.harvested || active.entity.state === 'harvested') {
      school.bodyInstanced.setMatrixAt(slot, _hiddenMat4);
      school.tailInstanced.setMatrixAt(slot, _hiddenMat4);
      wagArr[slot] = 0;
      continue;
    }
    const e = active.entity;
    const rig = active.fish;
    _tmpPos.set(e.x, e.y, e.z);
    _tmpScale.setScalar(rig.bodyScale);
    if (e.state === 'dead' || rig.isFloatingDead) {
      // BELLY-UP floating dead trout clearly visible on Mirrorwater Tarn surface!
      const bellyUpRoll = Math.PI + Math.sin(e.animPhase + rig.slotIndex * 2.1) * 0.16;
      const bellyUpPitch = Math.cos(e.animPhase * 0.7 + rig.slotIndex) * 0.06;
      _tmpEuler.set(bellyUpPitch, e.rotationY, bellyUpRoll, 'YXZ');
    } else {
      const bodySway = Math.sin(e.animPhase * 1.9 - 0.7) * 0.10;
      _tmpEuler.set(0, e.rotationY + bodySway, 0, 'YXZ');
    }
    _tmpQuat.setFromEuler(_tmpEuler);
    _tmpMat4.compose(_tmpPos, _tmpQuat, _tmpScale);

    school.bodyInstanced.setMatrixAt(slot, _tmpMat4);
    school.tailInstanced.setMatrixAt(slot, _tmpMat4);
    wagArr[slot] = rig.tailWagAngle;
  }
  school.bodyInstanced.instanceMatrix.needsUpdate = true;
  school.tailInstanced.instanceMatrix.needsUpdate = true;
  school.tailWagAttr.needsUpdate = true;
}

/**
 * Launches ALL 9 mountain birds soaring dramatically in coordinated flock formation across Mirrorwater Tarn!
 */
export function launchBirdsAcrossLake(
  runtimes: ReadonlyArray<WildlifeRuntime>,
  onWildlifeSound?: (sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void
): void {
  const cx = WORLD_CONFIG.LAKE_CENTER.x;
  const cz = WORLD_CONFIG.LAKE_CENTER.z;
  let birdIdx = 0;
  for (let i = 0; i < runtimes.length; i++) {
    const wr = runtimes[i];
    if (!wr.bird || wr.entity.state === 'dead' || wr.entity.state === 'harvested') continue;
    const rig = wr.bird;
    rig.lakeCrossingTimer = 18.0 + (birdIdx % 3) * 1.5;
    // Spread flock dramatically across sweeping arc spanning Frostspire -> Mirrorwater Tarn!
    rig.lakeCrossingPhase = (birdIdx / 9) * Math.PI * 1.45 - 2.1;
    rig.startleTimer = 4.2;
    rig.orbitAltitude = Math.max(rig.orbitAltitude, 22.0 + (birdIdx % 4) * 2.8);
    if (onWildlifeSound && rig.startleSoundCooldown <= 0) {
      const x = wr.entity.x;
      const y = wr.entity.y;
      const z = wr.entity.z;
      onWildlifeSound('bird_startle', x, y, z, 0.85);
      rig.startleSoundCooldown = 2.0 + (birdIdx % 4) * 0.45;
    }
    void cx;
    void cz;
    birdIdx++;
  }
}

/**
 * Gently startles nearby birds into panicked flight with 'bird_startle' audio & bolts nearby deer at 7.2 m/s!
 */
export function startleNearbyWildlife(
  runtimes: ReadonlyArray<WildlifeRuntime>,
  pos: Vec3,
  radius: number,
  onWildlifeSound?: (sound: 'deer_step' | 'bird_startle', x: number, y: number, z: number, volume?: number) => void
): void {
  for (let i = 0; i < runtimes.length; i++) {
    const wr = runtimes[i];
    const e = wr.entity;
    if (e.state === 'dead' || e.state === 'harvested') continue;
    const d = Math.hypot(e.x - pos.x, e.y - pos.y, e.z - pos.z);
    if (wr.bird && d < radius) {
      wr.bird.startleTimer = Math.max(wr.bird.startleTimer, 4.2);
      wr.bird.orbitAltitude = Math.min(54, wr.bird.orbitAltitude + 6.0);
      if (onWildlifeSound && wr.bird.startleSoundCooldown <= 0) {
        onWildlifeSound('bird_startle', e.x, e.y, e.z, THREE.MathUtils.clamp(1.0 - d / (radius * 1.4), 0.25, 0.95));
        wr.bird.startleSoundCooldown = 3.5;
      }
    } else if (wr.deer && d < radius * 0.92) {
      // Startled deer (axe swing, sprint, fire!) bolt swiftly at 7.2 m/s!
      e.state = 'fleeing';
      wr.deer.fleeDuration = Math.max(wr.deer.fleeDuration, 3.4);
      wr.deer.startleFleeTimer = Math.max(wr.deer.startleFleeTimer, 3.0);
      wr.deer.fleeTargetAngle = Math.atan2(e.x - pos.x, e.z - pos.z);
    } else if (wr.fish && d < radius * 0.55) {
      wr.fish.spookTimer = Math.max(wr.fish.spookTimer, 2.2);
    }
  }
}

// ============================================================================
// DRY-LAND & STEERING MATH HELPERS
// ============================================================================

function findDryEscapeHeading(
  terrain: ITerrainSystem,
  x: number,
  z: number,
  curAngle: number,
  activeFires: ReadonlyArray<{ x: number; z: number }>
): number {
  let bestAng = curAngle;
  let bestScore = -Infinity;
  for (let k = 0; k < 12; k++) {
    const a = curAngle + (k / 12) * Math.PI * 2;
    const tx = x + Math.sin(a) * 2.4;
    const tz = z + Math.cos(a) * 2.4;
    if (!terrain.isInsideBounds(tx, tz, 8)) continue;
    const wd = terrain.getWaterDepth(tx, tz);
    const lsdf = terrain.getLakeSignedDistance(tx, tz);
    const gy = terrain.getHeight(tx, tz);
    const cd = terrain.getCreekDistance(tx, tz);
    const slope = terrain.getSlope(tx, tz);
    const fire = nearestFireToPoint(activeFires, tx, tz);
    const curFire = nearestFireToPoint(activeFires, x, z);
    const fireScore = fire.dist >= curFire.dist ? 4.0 : -6.0;
    const score = lsdf * 1.8 + gy * 2.5 - wd * 18.0 + Math.min(cd, 6) * 0.5 - slope * 4.0 + fireScore;
    if (score > bestScore) {
      bestScore = score;
      bestAng = a;
    }
  }
  return bestAng;
}

function steerDryTangentAwayFromThreat(
  terrain: ITerrainSystem,
  x: number,
  z: number,
  desiredAwayAngle: number,
  threatX: number,
  threatZ: number,
  activeFires: ReadonlyArray<{ x: number; z: number }>
): number {
  const tx = x + Math.sin(desiredAwayAngle) * 2.6;
  const tz = z + Math.cos(desiredAwayAngle) * 2.6;
  const curFire = nearestFireToPoint(activeFires, x, z);
  const nextFire = nearestFireToPoint(activeFires, tx, tz);

  if (
    isStrictlyDryLandForDeer(terrain, tx, tz) &&
    (nextFire.dist >= 15.0 || nextFire.dist > curFire.dist + 0.2)
  ) {
    return desiredAwayAngle;
  }

  let bestAng = desiredAwayAngle;
  let bestScore = -Infinity;
  for (const offset of [0, 0.4, -0.4, 0.8, -0.8, 1.25, -1.25, 1.7, -1.7, 2.2, -2.2]) {
    const a = desiredAwayAngle + offset;
    const px = x + Math.sin(a) * 2.6;
    const pz = z + Math.cos(a) * 2.6;
    if (!isStrictlyDryLandForDeer(terrain, px, pz)) continue;
    const fNext = nearestFireToPoint(activeFires, px, pz);
    if (fNext.dist < 13.0 && fNext.dist <= curFire.dist) continue;
    const dThreat = Math.hypot(px - threatX, pz - threatZ);
    const lsdf = terrain.getLakeSignedDistance(px, pz);
    const score = dThreat * 0.9 + Math.min(lsdf, 18) * 0.55 - Math.abs(offset) * 1.1 + Math.min(fNext.dist, 24) * 0.3;
    if (score > bestScore) {
      bestScore = score;
      bestAng = a;
    }
  }
  return bestAng;
}

function findSafeWanderHeading(
  terrain: ITerrainSystem,
  x: number,
  z: number,
  curAngle: number,
  activeFires: ReadonlyArray<{ x: number; z: number }>
): number {
  const curFire = nearestFireToPoint(activeFires, x, z);
  let bestAng = curAngle + (Math.random() - 0.5) * 1.4;
  let bestScore = -Infinity;
  for (let k = 0; k < 12; k++) {
    const offset = (k / 12) * Math.PI * 2 - Math.PI;
    const a = curAngle + offset;
    const tx = x + Math.sin(a) * 4.2;
    const tz = z + Math.cos(a) * 4.2;
    if (!isStrictlyDryLandForDeer(terrain, tx, tz)) continue;
    const fNext = nearestFireToPoint(activeFires, tx, tz);
    if (fNext.dist < 18.0 && fNext.dist <= curFire.dist) continue;
    const lsdf = terrain.getLakeSignedDistance(tx, tz);
    const score = Math.min(fNext.dist, 26) * 0.5 + Math.min(lsdf, 20) * 0.45 - Math.abs(offset) * 0.85;
    if (score > bestScore) {
      bestScore = score;
      bestAng = a;
    }
  }
  return bestAng;
}

function shortestAngleDiff(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function lerpAngle(from: number, to: number, t: number): number {
  return from + shortestAngleDiff(from, to) * t;
}
