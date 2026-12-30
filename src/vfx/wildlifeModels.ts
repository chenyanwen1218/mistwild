import * as THREE from 'three';
import {
  AtmosphereState,
  Vec3,
  WildlifeEntity,
  WORLD_CONFIG,
} from '../types/game';
import type { ITerrainSystem } from '../world/TerrainSystem';

export interface DeerRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  neckGroup: THREE.Group;
  headGroup: THREE.Group;
  earL: THREE.Mesh;
  earR: THREE.Mesh;
  tail: THREE.Mesh;
  contactShadow: THREE.Mesh;
  legs: Array<{
    upper: THREE.Group;
    lower: THREE.Group;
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
  isBuck: boolean;
  baseScale: number;
}

export interface BirdRig {
  root: THREE.Group;
  wingL: THREE.Mesh;
  wingR: THREE.Mesh;
  orbitCenterX: number;
  orbitCenterZ: number;
  orbitRadius: number;
  orbitAltitude: number;
  baseAltitude: number;
  orbitSpeed: number;
  orbitPhase: number;
  startleTimer: number;
  startleSoundCooldown: number;
  lastHealth: number;
  flapSpeed: number;
  hitRadius: number;
}

export interface FishRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  tailGroup: THREE.Group;
  orbitRadiusX: number;
  orbitRadiusZ: number;
  centerX: number;
  centerZ: number;
  depthOffset: number;
  swimSpeed: number;
  swimPhase: number;
  nextRippleTimer: number;
  spookTimer: number;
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
  ownedTextures: THREE.Texture[];
}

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
 * Merges multiple non-indexed/indexed BufferGeometries that share position/normal/color/uv attributes
 * into a single crisp BufferGeometry (dramatically cutting wildlife Draw Calls!).
 */
function mergeColoredGeometries(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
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

  let vOff = 0;
  let iOff = 0;

  for (const g of parts) {
    if (!g.attributes.normal) g.computeVertexNormals();
    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const col = g.attributes.color as THREE.BufferAttribute | undefined;
    const uv = g.attributes.uv as THREE.BufferAttribute | undefined;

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
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Paints uniform or gradient vertex colors onto a geometry.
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
 * Builds a smooth tapered tubular branch along a 3D CatmullRomCurve3 (used for organic curving antlers & limbs).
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

  // Cap tip cleanly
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
// PROCEDURAL ALPINE RED DEER FUR-GRAIN PBR COAT TEXTURES & SHARED PALETTE
// ============================================================================

/**
 * Generates procedural fur-grain PBR textures (albedo + subtle fur-strand normal + roughness)
 * and soft contact shadow disc shared across all Alpine Red Deer (low memory, zero per-deer canvas cost!).
 */
export function createDeerSharedPalette(): DeerSharedPalette {
  const size = 256;

  // 1. Fine directional fur-grain albedo (light warm neutral base multiplied by anatomical vertex colors!)
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const actx = albedoCanvas.getContext('2d')!;
  actx.fillStyle = '#e8dcd0';
  actx.fillRect(0, 0, size, size);

  const rng = createRng(44019);
  // Fine directional alpine hair strands running smoothly horizontally along the torso
  for (let i = 0; i < 2400; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 6 + rng() * 18;
    const ang = (rng() - 0.5) * 0.22;
    const shade = 198 + Math.floor(rng() * 52);
    actx.strokeStyle = `rgba(${shade}, ${shade - 10}, ${shade - 20}, 0.32)`;
    actx.lineWidth = 1 + rng() * 1.1;
    actx.beginPath();
    actx.moveTo(x, y);
    actx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    actx.stroke();
  }
  // Subtle natural coat mottling
  for (let i = 0; i < 60; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 10 + rng() * 26;
    const grad = actx.createRadialGradient(x, y, 1, x, y, r);
    const warm = rng() > 0.5;
    grad.addColorStop(0, warm ? 'rgba(255,246,232,0.16)' : 'rgba(145,118,95,0.14)');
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

  // 2. Procedural fur-grain subtle normal map from directional hair height
  const normalCanvas = document.createElement('canvas');
  normalCanvas.width = size;
  normalCanvas.height = size;
  const nctx = normalCanvas.getContext('2d')!;
  const hBuf = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Fine directional fur grooves + soft organic ripple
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

  // 3. Subtle matte fur roughness map (~0.80..0.94)
  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = 128;
  roughCanvas.height = 128;
  const rctx = roughCanvas.getContext('2d')!;
  const rImg = rctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    for (let x = 0; x < 128; x++) {
      const v = 208 + Math.floor(Math.sin(y * 0.8 + Math.sin(x * 0.25) * 2.0) * 16);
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

  // 4. Soft grounded contact shadow texture beneath deer hooves
  const shCanvas = document.createElement('canvas');
  shCanvas.width = 128;
  shCanvas.height = 128;
  const sctx = shCanvas.getContext('2d')!;
  const sg = sctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  sg.addColorStop(0, 'rgba(0,0,0,0.62)');
  sg.addColorStop(0.48, 'rgba(0,0,0,0.30)');
  sg.addColorStop(1, 'rgba(0,0,0,0)');
  sctx.fillStyle = sg;
  sctx.fillRect(0, 0, 128, 128);
  const contactShadowTex = new THREE.CanvasTexture(shCanvas);
  contactShadowTex.colorSpace = THREE.SRGBColorSpace;
  contactShadowTex.needsUpdate = true;

  const coat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    map: furAlbedo,
    normalMap: furNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: furRoughness,
    roughness: 0.88,
    metalness: 0.02,
    envMapIntensity: 0.9,
  });

  const antler = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.04,
    envMapIntensity: 0.85,
  });

  const dark = new THREE.MeshStandardMaterial({
    color: 0x16110e,
    roughness: 0.22,
    metalness: 0.08,
    envMapIntensity: 1.35,
  });

  return {
    coat,
    antler,
    dark,
    contactShadowTex,
    ownedTextures: [furAlbedo, furNormal, furRoughness, contactShadowTex],
  };
}

// ============================================================================
// ANATOMICALLY SCULPTED ALPINE RED DEER GEOMETRY BUILDERS
// ============================================================================

/**
 * Sculpted continuous lofted cervid torso (tapered hindquarters, athletic tucked flank, deep chest, proud withers)
 * with baked anatomical vertex colors: warm chestnut flanks, dark dorsal spine stripe, creamy belly & pale buff rump!
 */
function buildDeerTorsoGeometry(isBuck: boolean): THREE.BufferGeometry {
  // Longitudinal stations from rump (z = -0.66) to front chest/neck-collar (z = +0.46)
  const stations: Array<{
    z: number;
    yCenter: number;
    rx: number;
    ryTop: number;
    ryBot: number;
  }> = [
    { z: -0.66, yCenter: 0.94, rx: 0.08, ryTop: 0.10, ryBot: 0.10 }, // Tail base / pale rump center
    { z: -0.56, yCenter: 0.95, rx: 0.19, ryTop: 0.17, ryBot: 0.19 }, // Muscular hindquarters (pale buff patch!)
    { z: -0.40, yCenter: 0.96, rx: isBuck ? 0.25 : 0.22, ryTop: 0.21, ryBot: 0.23 }, // Haunch / pelvis
    { z: -0.20, yCenter: 0.97, rx: 0.22, ryTop: 0.19, ryBot: 0.20 }, // Tucked athletic loin/flank
    { z: 0.02, yCenter: 0.95, rx: 0.24, ryTop: 0.21, ryBot: 0.24 }, // Ribcage barrel
    { z: 0.22, yCenter: 0.96, rx: isBuck ? 0.27 : 0.23, ryTop: isBuck ? 0.25 : 0.22, ryBot: 0.27 }, // Deep chest & withers!
    { z: 0.38, yCenter: 0.99, rx: isBuck ? 0.24 : 0.20, ryTop: 0.23, ryBot: 0.23 }, // Shoulder collar
    { z: 0.49, yCenter: 1.03, rx: 0.14, ryTop: 0.15, ryBot: 0.14 }, // Smooth neck-join taper
  ];

  const circSegs = 16;
  const ringCount = stations.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  // Natural alpine red deer coat colors (linear-ish balanced against sRGB fur map)
  const colFlank: [number, number, number] = isBuck ? [0.60, 0.37, 0.21] : [0.64, 0.43, 0.27];
  const colDorsal: [number, number, number] = [0.20, 0.13, 0.09];
  const colBelly: [number, number, number] = [0.82, 0.75, 0.64];
  const colRump: [number, number, number] = [0.88, 0.80, 0.66];

  for (let i = 0; i < ringCount; i++) {
    const s = stations[i];
    const vCoord = i / (ringCount - 1);
    for (let j = 0; j <= circSegs; j++) {
      const uCoord = j / circSegs;
      const theta = uCoord * Math.PI * 2; // 0 = top spine, PI/2 = right flank, PI = belly, 3PI/2 = left flank
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const ry = cosT >= 0 ? s.ryTop : s.ryBot;
      const x = sinT * s.rx;
      const y = s.yCenter + cosT * ry;
      const z = s.z;
      positions.push(x, y, z);
      uvs.push(vCoord, uCoord);

      // Anatomical coat color blending!
      let r = colFlank[0];
      let g = colFlank[1];
      let b = colFlank[2];

      // Dark dorsal stripe along top of spine (cosT > 0.78)
      const dorsalMask = THREE.MathUtils.smoothstep(cosT, 0.72, 0.98);
      r = THREE.MathUtils.lerp(r, colDorsal[0], dorsalMask * 0.85);
      g = THREE.MathUtils.lerp(g, colDorsal[1], dorsalMask * 0.85);
      b = THREE.MathUtils.lerp(b, colDorsal[2], dorsalMask * 0.85);

      // Pale creamy-buff underbelly & inner lower flank (cosT < -0.35)
      const bellyMask = THREE.MathUtils.smoothstep(-cosT, 0.35, 0.92);
      r = THREE.MathUtils.lerp(r, colBelly[0], bellyMask * 0.82);
      g = THREE.MathUtils.lerp(g, colBelly[1], bellyMask * 0.82);
      b = THREE.MathUtils.lerp(b, colBelly[2], bellyMask * 0.82);

      // Iconic pale buff alpine red deer rump patch framing the rear around the tail!
      const rumpLong = THREE.MathUtils.smoothstep(-z, 0.44, 0.65);
      const rumpHeight = 1.0 - THREE.MathUtils.smoothstep(Math.abs(cosT), 0.35, 0.92);
      const rumpMask = rumpLong * (0.45 + 0.55 * rumpHeight);
      r = THREE.MathUtils.lerp(r, colRump[0], rumpMask * 0.92);
      g = THREE.MathUtils.lerp(g, colRump[1], rumpMask * 0.92);
      b = THREE.MathUtils.lerp(b, colRump[2], rumpMask * 0.92);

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

  // Cap rear & front ends smoothly
  const backCenterIdx = positions.length / 3;
  positions.push(0, 0.93, -0.68);
  uvs.push(0, 0.5);
  colors.push(colRump[0], colRump[1], colRump[2]);
  for (let j = 0; j < circSegs; j++) {
    indices.push(backCenterIdx, j + 1, j);
  }

  const frontCenterIdx = positions.length / 3;
  positions.push(0, 1.03, 0.51);
  uvs.push(1, 0.5);
  colors.push(colFlank[0], colFlank[1], colFlank[2]);
  const frontRingStart = (ringCount - 1) * stride;
  for (let j = 0; j < circSegs; j++) {
    indices.push(frontCenterIdx, frontRingStart + j, frontRingStart + j + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted graceful sloping cervid neck with gentle throat mane (buck) and creamy pale throat underside.
 */
function buildDeerNeckGeometry(isBuck: boolean): THREE.BufferGeometry {
  const segs = 8;
  const circ = 12;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.04, -0.06),
    new THREE.Vector3(0, 0.16, 0.06),
    new THREE.Vector3(0, 0.34, 0.16),
    new THREE.Vector3(0, 0.48, 0.23),
  ]);
  const frames = curve.computeFrenetFrames(segs, false);

  const coatDark: [number, number, number] = isBuck ? [0.44, 0.25, 0.14] : [0.58, 0.38, 0.23];
  const throatPale: [number, number, number] = [0.80, 0.72, 0.60];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const pt = curve.getPoint(t);
    const rX = THREE.MathUtils.lerp(isBuck ? 0.175 : 0.145, 0.095, t) * (1.0 + (isBuck ? 0.14 * Math.sin(t * Math.PI) : 0));
    const rZ = THREE.MathUtils.lerp(isBuck ? 0.20 : 0.165, 0.105, t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    for (let j = 0; j <= circ; j++) {
      const u = j / circ;
      const a = u * Math.PI * 2;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const px = pt.x + (N.x * ca * rX + B.x * sa * rZ);
      const py = pt.y + (N.y * ca * rX + B.y * sa * rZ);
      const pz = pt.z + (N.z * ca * rX + B.z * sa * rZ);
      positions.push(px, py, pz);
      uvs.push(t, u);

      // Pale throat strip on front/underside of neck, darker mane along back ridge
      const throatMask = THREE.MathUtils.smoothstep(sa, 0.35, 0.95) * (1.0 - t * 0.4);
      const r = THREE.MathUtils.lerp(coatDark[0], throatPale[0], throatMask * 0.78);
      const g = THREE.MathUtils.lerp(coatDark[1], throatPale[1], throatMask * 0.78);
      const b = THREE.MathUtils.lerp(coatDark[2], throatPale[2], throatMask * 0.78);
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

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted elongated cervid head with broad brow, tapered muzzle, gentle cheek contour, and pale chin/eye-ring accents.
 */
function buildDeerHeadGeometry(isBuck: boolean): THREE.BufferGeometry {
  const stations: Array<{ z: number; y: number; rx: number; ryTop: number; ryBot: number }> = [
    { z: -0.10, y: 0.02, rx: 0.085, ryTop: 0.085, ryBot: 0.08 }, // Occiput / crown
    { z: 0.02, y: 0.03, rx: 0.118, ryTop: 0.105, ryBot: 0.105 }, // Broad cranium & brow
    { z: 0.13, y: 0.01, rx: 0.102, ryTop: 0.095, ryBot: 0.095 }, // Eye ridge & cheek
    { z: 0.23, y: -0.01, rx: 0.072, ryTop: 0.075, ryBot: 0.078 }, // Tapered nasal bridge
    { z: 0.32, y: -0.03, rx: 0.052, ryTop: 0.052, ryBot: 0.054 }, // Slender muzzle
    { z: 0.37, y: -0.035, rx: 0.036, ryTop: 0.038, ryBot: 0.038 }, // Snout / lips
  ];

  const circ = 12;
  const ringCount = stations.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const colCoat: [number, number, number] = isBuck ? [0.54, 0.34, 0.20] : [0.59, 0.40, 0.25];
  const colBrow: [number, number, number] = [0.32, 0.21, 0.14];
  const colChin: [number, number, number] = [0.84, 0.78, 0.68];

  for (let i = 0; i < ringCount; i++) {
    const s = stations[i];
    const v = i / (ringCount - 1);
    for (let j = 0; j <= circ; j++) {
      const u = j / circ;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const ry = cosT >= 0 ? s.ryTop : s.ryBot;
      positions.push(sinT * s.rx, s.y + cosT * ry, s.z);
      uvs.push(v, u);

      let r = colCoat[0];
      let g = colCoat[1];
      let b = colCoat[2];

      // Subtle darker forehead/bridge stripe
      const topMask = THREE.MathUtils.smoothstep(cosT, 0.55, 0.96) * THREE.MathUtils.smoothstep(s.z, -0.02, 0.26);
      r = THREE.MathUtils.lerp(r, colBrow[0], topMask * 0.65);
      g = THREE.MathUtils.lerp(g, colBrow[1], topMask * 0.65);
      b = THREE.MathUtils.lerp(b, colBrow[2], topMask * 0.65);

      // Pale cream chin, lower muzzle & delicate orbital highlight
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

  // Cap front & back cleanly
  const noseIdx = positions.length / 3;
  positions.push(0, -0.035, 0.385);
  uvs.push(1, 0.5);
  colors.push(colChin[0] * 0.8, colChin[1] * 0.8, colChin[2] * 0.8);
  const frontStart = (ringCount - 1) * stride;
  for (let j = 0; j < circ; j++) indices.push(noseIdx, frontStart + j, frontStart + j + 1);

  const backIdx = positions.length / 3;
  positions.push(0, 0.02, -0.11);
  uvs.push(0, 0.5);
  colors.push(colCoat[0], colCoat[1], colCoat[2]);
  for (let j = 0; j < circ; j++) indices.push(backIdx, j + 1, j);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Sculpted leaf-shaped cupped deer ear (outer chestnut edge, warm pale inner cup).
 */
function buildDeerEarGeometry(side: number): THREE.BufferGeometry {
  const len = 0.21;
  const segs = 6;
  const positions: number[] = [];
  const colors: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const outerCol: [number, number, number] = [0.54, 0.35, 0.21];
  const innerCol: [number, number, number] = [0.85, 0.74, 0.64];

  // Cupped double-surface leaf ear
  for (let layer = 0; layer < 2; layer++) {
    const zSign = layer === 0 ? 1 : -1;
    const col = layer === 0 ? innerCol : outerCol;
    const base = positions.length / 3;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const y = t * len;
      const w = Math.sin(Math.pow(t, 0.78) * Math.PI) * 0.072 * (1.0 - t * 0.15) + 0.008 * (1 - t);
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
  // Flip side if needed so natural slight cup tilts outward
  if (side < 0) {
    const idx = geoFromArrays(positions, colors, uvs, indices);
    return idx;
  }
  return geoFromArrays(positions, colors, uvs, indices);
}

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
 * Sculpted organic curving branching alpine red deer antlers (smooth swept beams + 3 tapering branching tines per side,
 * merged into a SINGLE 1-Draw-Call antler geometry!).
 */
function buildBranchingAntlersGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const burrCol: [number, number, number] = [0.46, 0.39, 0.31]; // rugged dark burr base
  const midCol: [number, number, number] = [0.68, 0.61, 0.50]; // weathered alpine bone
  const tipCol: [number, number, number] = [0.86, 0.82, 0.74]; // polished ivory tips

  for (const s of [-1, 1]) {
    // Main sweeping beam: rises from pedicle, sweeps back & out, then curves gracefully forward & up!
    const mainCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(s * 0.08, 0.09, -0.02),
      new THREE.Vector3(s * 0.16, 0.22, -0.11),
      new THREE.Vector3(s * 0.26, 0.37, -0.14),
      new THREE.Vector3(s * 0.32, 0.51, -0.04),
      new THREE.Vector3(s * 0.28, 0.64, 0.10),
      new THREE.Vector3(s * 0.20, 0.72, 0.20),
    ]);
    parts.push(buildTaperedTube(mainCurve, 10, 6, 0.025, 0.009, burrCol, tipCol));

    // Brow tine curving forward over forehead
    const browCurve = new THREE.CatmullRomCurve3([
      mainCurve.getPoint(0.18),
      new THREE.Vector3(s * 0.15, 0.22, 0.08),
      new THREE.Vector3(s * 0.13, 0.31, 0.18),
      new THREE.Vector3(s * 0.11, 0.38, 0.24),
    ]);
    parts.push(buildTaperedTube(browCurve, 6, 5, 0.016, 0.006, midCol, tipCol));

    // Middle trez tine sweeping upward & slightly inward
    const trezCurve = new THREE.CatmullRomCurve3([
      mainCurve.getPoint(0.55),
      new THREE.Vector3(s * 0.27, 0.52, 0.02),
      new THREE.Vector3(s * 0.22, 0.63, 0.09),
      new THREE.Vector3(s * 0.17, 0.70, 0.12),
    ]);
    parts.push(buildTaperedTube(trezCurve, 6, 5, 0.014, 0.006, midCol, tipCol));

    // Royal crown fork branching upward from upper beam
    const crownCurve = new THREE.CatmullRomCurve3([
      mainCurve.getPoint(0.76),
      new THREE.Vector3(s * 0.34, 0.61, -0.06),
      new THREE.Vector3(s * 0.36, 0.72, 0.01),
      new THREE.Vector3(s * 0.33, 0.80, 0.08),
    ]);
    parts.push(buildTaperedTube(crownCurve, 6, 5, 0.012, 0.005, midCol, tipCol));
  }

  return mergeColoredGeometries(parts);
}

/**
 * Sculpted muscular upper deer leg (foreleg shoulder or hindleg haunch tapering cleanly to knee/hock joint).
 */
function buildUpperLegGeometry(isFront: boolean, isBuck: boolean): THREE.BufferGeometry {
  const len = isFront ? 0.40 : 0.42;
  const topR = isFront ? (isBuck ? 0.082 : 0.068) : (isBuck ? 0.108 : 0.092);
  const botR = 0.044;
  const geo = new THREE.CylinderGeometry(botR, topR, len, 8, 3);
  geo.translate(0, -len * 0.48, 0.0);
  // Slight anatomical muscle curve on haunch / shoulder
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = THREE.MathUtils.clamp(-y / len, 0, 1);
    const bulge = Math.sin(t * Math.PI) * (isFront ? 0.015 : 0.032);
    pos.setZ(i, pos.getZ(i) + bulge * (isFront ? 1 : -1));
  }
  geo.computeVertexNormals();

  const topCol: [number, number, number] = isBuck ? [0.56, 0.34, 0.19] : [0.61, 0.40, 0.25];
  const lowCol: [number, number, number] = [0.38, 0.24, 0.15];
  return paintGeometryColor(geo, (_x, y) => {
    const t = THREE.MathUtils.clamp(-y / len, 0, 1);
    return [
      THREE.MathUtils.lerp(topCol[0], lowCol[0], t),
      THREE.MathUtils.lerp(topCol[1], lowCol[1], t),
      THREE.MathUtils.lerp(topCol[2], lowCol[2], t),
    ];
  });
}

/**
 * Slender anatomical lower deer leg (cannon bone + subtle fetlock + dark cloven hoof merged via vertex colors -> 1 DC!).
 */
function buildLowerLegGeometry(isFront: boolean): THREE.BufferGeometry {
  const shinLen = isFront ? 0.41 : 0.40;
  // Upper cannon bone
  const shinGeo = new THREE.CylinderGeometry(0.025, 0.040, shinLen - 0.06, 7, 2);
  shinGeo.translate(0, -(shinLen - 0.06) * 0.5, 0);
  paintGeometryColor(shinGeo, (_x, y) => {
    const t = THREE.MathUtils.clamp(-y / shinLen, 0, 1);
    const r = THREE.MathUtils.lerp(0.36, 0.22, t);
    const g = THREE.MathUtils.lerp(0.23, 0.15, t);
    const b = THREE.MathUtils.lerp(0.14, 0.10, t);
    return [r, g, b];
  });

  // Dark cloven hoof (tapered subtly forward at toe!)
  const hoofGeo = new THREE.CylinderGeometry(0.030, 0.040, 0.095, 7);
  hoofGeo.translate(0, -shinLen + 0.04, 0.015);
  paintGeometryColor(hoofGeo, () => [0.12, 0.10, 0.09]);

  return mergeColoredGeometries([shinGeo, hoofGeo]);
}

/**
 * Builds a sleek, anatomically sculpted Alpine Red Deer (buck/stag or doe/hind) with:
 * - Fur-grain PBR coat (albedo + subtle normal + roughness) & anatomical coat markings (dorsal stripe, pale belly & buff rump)
 * - Organic curving branching antlers on stags
 * - Slender articulated multi-segment legs with knee/hock joints & dark hooves
 * - Cleanly batched per body part (ONLY 3 shadow-casting meshes per deer — zero 30-sphere bloat!)
 */
export function createAlpineDeer(
  entity: WildlifeEntity,
  rng: () => number,
  palette: DeerSharedPalette
): { group: THREE.Group; rig: DeerRig } {
  const root = new THREE.Group();
  root.name = `Deer_${entity.id}`;

  const isBuck = rng() > 0.46;
  const baseScale = isBuck ? 0.88 + rng() * 0.07 : 0.78 + rng() * 0.06;
  root.scale.setScalar(baseScale);

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // 1. Sculpted continuous lofted torso (1 Draw Call, castShadow = TRUE)
  const torsoGeo = buildDeerTorsoGeometry(isBuck);
  const torso = new THREE.Mesh(torsoGeo, palette.coat);
  torso.castShadow = true;
  torso.receiveShadow = true;
  bodyGroup.add(torso);

  // 2. Sculpted expressive white-flagged alpine tail (1 Draw Call, castShadow = FALSE)
  const tailGeo = new THREE.ConeGeometry(0.055, 0.22, 7);
  tailGeo.rotateX(Math.PI - 0.55);
  tailGeo.translate(0, -0.09, -0.04);
  paintGeometryColor(tailGeo, (_x, y) => {
    // Pale buff underside + darker dorsal stripe on top of tail
    return y < -0.08 ? [0.88, 0.80, 0.67] : [0.42, 0.27, 0.17];
  });
  const tail = new THREE.Mesh(tailGeo, palette.coat);
  tail.position.set(0, 1.03, -0.63);
  tail.castShadow = false;
  tail.receiveShadow = true;
  bodyGroup.add(tail);

  // 3. Graceful sloping neck (1 Draw Call, castShadow = TRUE)
  const neckGroup = new THREE.Group();
  neckGroup.position.set(0, 1.01, 0.43);
  bodyGroup.add(neckGroup);

  const neck = new THREE.Mesh(buildDeerNeckGeometry(isBuck), palette.coat);
  neck.castShadow = true;
  neck.receiveShadow = true;
  neckGroup.add(neck);

  // 4. Sculpted elongated head (1 Draw Call, castShadow = TRUE) + dark wet eyes & nose (1 DC)
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.47, 0.23);
  neckGroup.add(headGroup);

  const headMesh = new THREE.Mesh(buildDeerHeadGeometry(isBuck), palette.coat);
  headMesh.castShadow = true;
  headMesh.receiveShadow = true;
  headGroup.add(headMesh);

  // Merged dark glossy eyes + wet dark nose pad (1 Draw Call!)
  const noseGeo = new THREE.SphereGeometry(0.036, 8, 6);
  noseGeo.scale(1.08, 0.85, 0.95);
  noseGeo.translate(0, -0.032, 0.385);
  const eyeLGeo = new THREE.SphereGeometry(0.024, 7, 6);
  eyeLGeo.scale(0.85, 1.0, 1.15);
  eyeLGeo.translate(-0.108, 0.042, 0.125);
  const eyeRGeo = new THREE.SphereGeometry(0.024, 7, 6);
  eyeRGeo.scale(0.85, 1.0, 1.15);
  eyeRGeo.translate(0.108, 0.042, 0.125);
  const darkDetailsGeo = mergeColoredGeometries([noseGeo, eyeLGeo, eyeRGeo]);
  const darkDetails = new THREE.Mesh(darkDetailsGeo, palette.dark);
  darkDetails.castShadow = false;
  headGroup.add(darkDetails);

  // 5. Sculpted leaf-shaped cupped swiveling ears (2 Draw Calls, castShadow = FALSE)
  const earScale = isBuck ? 0.95 : 1.14; // Does have slightly larger, more delicate alert ears!
  const earL = new THREE.Mesh(buildDeerEarGeometry(-1), palette.coat);
  earL.position.set(-0.10, 0.10, -0.05);
  earL.rotation.set(-0.18, -0.25, 0.68);
  earL.scale.setScalar(earScale);
  earL.castShadow = false;
  headGroup.add(earL);

  const earR = new THREE.Mesh(buildDeerEarGeometry(1), palette.coat);
  earR.position.set(0.10, 0.10, -0.05);
  earR.rotation.set(-0.18, 0.25, -0.68);
  earR.scale.setScalar(earScale);
  earR.castShadow = false;
  headGroup.add(earR);

  // 6. Organic curving branching antlers on stags/bucks (1 merged Draw Call, castShadow = FALSE)
  if (isBuck) {
    const antlers = new THREE.Mesh(buildBranchingAntlersGeometry(), palette.antler);
    antlers.scale.set(0.84, 0.86, 0.86);
    antlers.castShadow = false;
    antlers.receiveShadow = true;
    headGroup.add(antlers);
  }

  // 7. Four slender articulated multi-segment legs with knee/hock joints & dark cloven hooves (castShadow = FALSE!)
  const upperFrontGeo = buildUpperLegGeometry(true, isBuck);
  const upperHindGeo = buildUpperLegGeometry(false, isBuck);
  const lowerFrontGeo = buildLowerLegGeometry(true);
  const lowerHindGeo = buildLowerLegGeometry(false);

  const legConfigs = [
    { x: -0.155, y: 0.85, z: 0.31, phase: 0, side: -1, isFront: true },
    { x: 0.155, y: 0.85, z: 0.31, phase: Math.PI, side: 1, isFront: true },
    { x: -0.165, y: 0.87, z: -0.36, phase: Math.PI * 0.5, side: -1, isFront: false },
    { x: 0.165, y: 0.87, z: -0.36, phase: Math.PI * 1.5, side: 1, isFront: false },
  ];
  const legs: DeerRig['legs'] = [];
  for (const lc of legConfigs) {
    const upper = new THREE.Group();
    upper.position.set(lc.x, lc.y, lc.z);
    bodyGroup.add(upper);

    const thighLen = lc.isFront ? 0.40 : 0.42;
    const upperMesh = new THREE.Mesh(lc.isFront ? upperFrontGeo : upperHindGeo, palette.coat);
    upperMesh.castShadow = false;
    upperMesh.receiveShadow = true;
    upper.add(upperMesh);

    const lower = new THREE.Group();
    lower.position.y = -thighLen;
    upper.add(lower);

    const lowerMesh = new THREE.Mesh(lc.isFront ? lowerFrontGeo : lowerHindGeo, palette.coat);
    lowerMesh.castShadow = false;
    lowerMesh.receiveShadow = true;
    lower.add(lowerMesh);

    legs.push({ upper, lower, phaseOffset: lc.phase, side: lc.side, isFront: lc.isFront });
  }

  // 8. Soft grounded contact shadow disc right beneath hooves (grounding without heavy leg shadows!)
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(0.95 * baseScale, 1.75 * baseScale),
    new THREE.MeshBasicMaterial({
      map: palette.contactShadowTex,
      transparent: true,
      opacity: 0.46,
      depthWrite: false,
    })
  );
  contactShadow.rotation.x = -Math.PI / 2;
  contactShadow.position.y = 0.04;
  root.add(contactShadow);

  const rig: DeerRig = {
    root,
    bodyGroup,
    neckGroup,
    headGroup,
    earL,
    earR,
    tail,
    contactShadow,
    legs,
    fleeTargetAngle: entity.rotationY,
    wanderTimer: 2.5 + rng() * 4.5,
    alertTimer: 0,
    turnRate: 0,
    hoofStepTimer: 0.2 + rng() * 0.2,
    fleeDuration: 0,
    isBuck,
    baseScale,
  };

  return { group: root, rig };
}

// ============================================================================
// SLEEK FEATHERED MOUNTAIN BIRDS (GOLDEN EAGLES & ALPINE CHOUGHS)
// ============================================================================

/**
 * Sculpted streamlined avian torso, raptor/corvid head, beak, and swept tapered feathered tail (1 merged mesh!).
 */
function buildBirdBodyGeometry(isEagle: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const bodyCol: [number, number, number] = isEagle ? [0.32, 0.22, 0.15] : [0.14, 0.17, 0.21];
  const accentCol: [number, number, number] = isEagle ? [0.76, 0.66, 0.50] : [0.20, 0.24, 0.29];
  const beakCol: [number, number, number] = isEagle ? [0.88, 0.64, 0.22] : [0.24, 0.24, 0.26];

  // Sleek teardrop aerodynamic fuselage
  const body = new THREE.SphereGeometry(1, 10, 8);
  body.scale(isEagle ? 0.088 : 0.068, isEagle ? 0.082 : 0.065, isEagle ? 0.28 : 0.21);
  body.rotateX(-0.1);
  paintGeometryColor(body, (_x, y, z) => {
    // Lighter tawny-golden nape & breast accent on golden eagle
    const nape = THREE.MathUtils.smoothstep(z, 0.04, 0.24) * (y > 0 ? 0.7 : 0.4);
    return [
      THREE.MathUtils.lerp(bodyCol[0], accentCol[0], nape),
      THREE.MathUtils.lerp(bodyCol[1], accentCol[1], nape),
      THREE.MathUtils.lerp(bodyCol[2], accentCol[2], nape),
    ];
  });
  parts.push(body);

  // Sculpted streamlined avian head
  const head = new THREE.SphereGeometry(isEagle ? 0.068 : 0.052, 8, 6);
  head.scale(0.9, 0.88, 1.25);
  head.translate(0, isEagle ? 0.055 : 0.042, isEagle ? 0.25 : 0.19);
  paintGeometryColor(head, () => accentCol);
  parts.push(head);

  // Hooked raptor beak / sleek corvid beak
  const beak = new THREE.ConeGeometry(isEagle ? 0.026 : 0.018, isEagle ? 0.105 : 0.082, 6);
  beak.rotateX(Math.PI * 0.55);
  beak.translate(0, isEagle ? 0.042 : 0.032, isEagle ? 0.34 : 0.25);
  paintGeometryColor(beak, () => beakCol);
  parts.push(beak);

  // Swept tapered fanned tail silhouette (5 overlapping sleek tail feathers!)
  const tailLen = isEagle ? 0.30 : 0.22;
  const tailW = isEagle ? 0.048 : 0.036;
  for (let k = -2; k <= 2; k++) {
    const fGeo = new THREE.BoxGeometry(tailW, 0.01, tailLen * (1.0 - Math.abs(k) * 0.1));
    fGeo.rotateY(k * 0.13);
    fGeo.translate(k * tailW * 0.85, 0.01, -(isEagle ? 0.27 : 0.20) - tailLen * 0.35);
    const shade = 1.0 - Math.abs(k) * 0.06;
    paintGeometryColor(fGeo, () => [accentCol[0] * shade, accentCol[1] * shade, accentCol[2] * shade]);
    parts.push(fGeo);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Sleek swept curved feathered wing with cambered covert arch & splayed curved primary feathers!
 * Replaces boxy rectangular planks completely (1 Draw Call per wing!).
 */
function buildFeatheredWingGeometry(side: number, isEagle: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const innerSpan = isEagle ? 0.44 : 0.32;
  const outerSpan = isEagle ? 0.48 : 0.36;

  const covertCol: [number, number, number] = isEagle ? [0.36, 0.25, 0.17] : [0.16, 0.19, 0.24];
  const primaryCol: [number, number, number] = isEagle ? [0.21, 0.15, 0.11] : [0.11, 0.13, 0.17];

  // 1. Continuous smoothly arched airfoil inner wing covert (swept curved, tapered trailing edge!)
  const innerGeo = new THREE.BufferGeometry();
  const inX = 5;
  const inZ = 3;
  const pos: number[] = [];
  const col: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let ix = 0; ix <= inX; ix++) {
    const u = ix / inX; // 0 at shoulder root, 1 at wrist
    const x = side * (u * innerSpan);
    const camberY = Math.sin(u * Math.PI * 0.9) * (isEagle ? 0.065 : 0.048) + u * 0.02;
    const leadZ = 0.13 - u * 0.04;
    const trailZ = -0.21 + u * 0.04;
    for (let iz = 0; iz <= inZ; iz++) {
      const v = iz / inZ; // 0 leading edge, 1 trailing edge
      const z = THREE.MathUtils.lerp(leadZ, trailZ, v);
      const y = camberY * (1.0 - v * 0.55);
      pos.push(x, y, z);
      uv.push(u, v);
      const shade = 1.0 - v * 0.22 - u * 0.12;
      col.push(covertCol[0] * shade, covertCol[1] * shade, covertCol[2] * shade);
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

  // 2. Swept curved splayed primary flight feathers fanning cleanly from wrist to tapered wingtips!
  const featherCount = 7;
  for (let i = 0; i < featherCount; i++) {
    const f = i / (featherCount - 1); // 0 = innermost secondary, 1 = outermost primary tip
    const featherLen = outerSpan * (1.08 - Math.pow(Math.abs(f - 0.45), 1.6) * 0.62);
    const featherWidth = (isEagle ? 0.056 : 0.042) * (1.0 - f * 0.28);
    const baseX = side * (innerSpan * (0.32 + f * 0.72));
    const baseY = Math.sin((0.45 + f * 0.55) * Math.PI * 0.85) * (isEagle ? 0.06 : 0.045) + 0.015;
    const baseZ = 0.04 - f * 0.11;

    // Curved tapered feather silhouette (custom 4-segment diamond-blade feather!)
    const fGeo = new THREE.BufferGeometry();
    const pArr: number[] = [
      0, 0, featherWidth * 0.45,
      side * featherLen * 0.45, 0.018, featherWidth * 0.55,
      side * featherLen, -0.025, 0,
      side * featherLen * 0.45, 0.012, -featherWidth * 0.65,
    ];
    const shade = 0.88 + (1.0 - f) * 0.18;
    const cArr: number[] = [
      covertCol[0] * shade, covertCol[1] * shade, covertCol[2] * shade,
      primaryCol[0] * 1.15, primaryCol[1] * 1.15, primaryCol[2] * 1.15,
      primaryCol[0] * 0.85, primaryCol[1] * 0.85, primaryCol[2] * 0.85,
      primaryCol[0], primaryCol[1], primaryCol[2],
    ];
    const uvArr = [0, 0, 0.5, 0, 1, 0.5, 0.5, 1];
    const iArr = side > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
    fGeo.setAttribute('position', new THREE.Float32BufferAttribute(pArr, 3));
    fGeo.setAttribute('color', new THREE.Float32BufferAttribute(cArr, 3));
    fGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
    fGeo.setIndex(iArr);
    fGeo.translate(baseX, baseY, baseZ);
    // Sweep feathers progressively backward toward trailing tip!
    fGeo.rotateY(side * -(0.12 + f * 0.42));
    fGeo.computeVertexNormals();
    parts.push(fGeo);
  }

  return mergeColoredGeometries(parts);
}

/**
 * Builds a sleek feathered Alpine Golden Eagle or Alpine Chough / Corvid!
 * Only 3 Draw Calls per bird, castShadow = false, ready for soaring & bow hunting!
 */
export function createMountainBird(
  entity: WildlifeEntity,
  index: number,
  terrain: ITerrainSystem,
  rng: () => number
): { group: THREE.Group; rig: BirdRig } {
  const root = new THREE.Group();
  root.name = `Bird_${entity.id}`;

  const isEagle = index < 4;
  const size = isEagle ? 1.12 : 0.76;
  root.scale.setScalar(size);

  const plumageMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.80,
    metalness: 0.04,
    envMapIntensity: 0.85,
    side: THREE.DoubleSide,
  });

  const body = new THREE.Mesh(buildBirdBodyGeometry(isEagle), plumageMat);
  body.castShadow = false;
  root.add(body);

  const wingL = new THREE.Mesh(buildFeatheredWingGeometry(-1, isEagle), plumageMat);
  wingL.position.set(isEagle ? -0.06 : -0.045, 0.03, 0.04);
  wingL.castShadow = false;
  const wingR = new THREE.Mesh(buildFeatheredWingGeometry(1, isEagle), plumageMat);
  wingR.position.set(isEagle ? 0.06 : 0.045, 0.03, 0.04);
  wingR.castShadow = false;
  root.add(wingL, wingR);

  // Thermal soaring anchors around Mirrorwater Tarn, Frostspire Summit & valley ridges
  // Mix lower huntable heights (12..21m) & high ridge soaring (22..42m) so skilled archers can hunt birds!
  const anchors = [
    { cx: WORLD_CONFIG.LAKE_CENTER.x - 6, cz: WORLD_CONFIG.LAKE_CENTER.z + 6, alt: 15 + rng() * 6, r: 20 + rng() * 14 },
    { cx: -64, cz: -78, alt: 36 + rng() * 12, r: 22 + rng() * 16 }, // Circling Frostspire Summit!
    { cx: -16, cz: 4, alt: 13 + rng() * 7, r: 22 + rng() * 14 }, // Low soaring over SW meadow (huntable!)
    { cx: 36, cz: -26, alt: 20 + rng() * 9, r: 20 + rng() * 14 },
    { cx: 14, cz: 14, alt: 12 + rng() * 6, r: 17 + rng() * 11 },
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

  root.position.set(startX, startY, startZ);

  const rig: BirdRig = {
    root,
    wingL,
    wingR,
    orbitCenterX: anchor.cx,
    orbitCenterZ: anchor.cz,
    orbitRadius: anchor.r,
    orbitAltitude: baseAlt,
    baseAltitude: baseAlt,
    orbitSpeed: (0.26 + rng() * 0.16) * (rng() > 0.5 ? 1 : -1),
    orbitPhase,
    startleTimer: 0,
    startleSoundCooldown: 0,
    lastHealth: entity.health,
    flapSpeed: 5.8 + rng() * 2.2,
    hitRadius: isEagle ? 0.95 : 0.72,
  };

  return { group: root, rig };
}

// ============================================================================
// SLEEK SCULPTED ALPINE LAKE TROUT
// ============================================================================

/**
 * Builds a sleek sculpted alpine lake trout swimming in Mirrorwater Tarn crystal-clear shallows!
 * Only 2 Draw Calls per fish (body+fins merged, articulated forked caudal tail).
 */
export function createLakeFish(
  entity: WildlifeEntity,
  index: number,
  rng: () => number
): { group: THREE.Group; rig: FishRig } {
  const root = new THREE.Group();
  root.name = `Fish_${entity.id}`;

  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.26,
    metalness: 0.18,
    envMapIntensity: 1.25,
    side: THREE.DoubleSide,
  });

  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const isBrook = index % 2 === 0;
  const dorsalCol: [number, number, number] = isBrook ? [0.22, 0.30, 0.22] : [0.26, 0.34, 0.32];
  const lateralCol: [number, number, number] = isBrook ? [0.82, 0.54, 0.46] : [0.66, 0.74, 0.74];
  const bellyCol: [number, number, number] = [0.88, 0.90, 0.86];
  const finCol: [number, number, number] = [0.58, 0.32, 0.22];

  // 1. Sculpted fusiform trout body (lofted smoothly from nose to narrow caudal peduncle!)
  const stations: Array<{ z: number; rx: number; ryTop: number; ryBot: number }> = [
    { z: 0.30, rx: 0.018, ryTop: 0.022, ryBot: 0.024 }, // Snout
    { z: 0.21, rx: 0.056, ryTop: 0.072, ryBot: 0.065 }, // Head / operculum
    { z: 0.06, rx: 0.078, ryTop: 0.105, ryBot: 0.092 }, // Deep streamlined trunk
    { z: -0.09, rx: 0.064, ryTop: 0.088, ryBot: 0.076 }, // Rear flank
    { z: -0.23, rx: 0.028, ryTop: 0.042, ryBot: 0.040 }, // Slender caudal peduncle
  ];
  const circ = 12;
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

      // Dappled alpine trout spotting + rosy-silver lateral line + creamy belly!
      let r: number;
      let g: number;
      let b: number;
      if (cosA > 0.35) {
        r = dorsalCol[0];
        g = dorsalCol[1];
        b = dorsalCol[2];
      } else if (cosA < -0.35) {
        r = bellyCol[0];
        g = bellyCol[1];
        b = bellyCol[2];
      } else {
        const lat = 1.0 - Math.abs(cosA) / 0.35;
        r = THREE.MathUtils.lerp(dorsalCol[0], lateralCol[0], 0.4 + lat * 0.6);
        g = THREE.MathUtils.lerp(dorsalCol[1], lateralCol[1], 0.4 + lat * 0.6);
        b = THREE.MathUtils.lerp(dorsalCol[2], lateralCol[2], 0.4 + lat * 0.6);
      }
      // Subtle dappled trout spots along upper flank
      const spot = Math.sin(s.z * 52.0) * Math.sin(cosA * 16.0) > 0.62 && cosA > -0.15 ? 0.45 : 1.0;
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

  // Swept dorsal fin + pectoral fins merged cleanly into body (1 Draw Call!)
  const dorsalFin = new THREE.ConeGeometry(0.045, 0.13, 4);
  dorsalFin.scale(0.22, 1.0, 1.6);
  dorsalFin.rotateX(-0.28);
  dorsalFin.translate(0, 0.13, 0.01);
  paintGeometryColor(dorsalFin, () => finCol);

  const pectL = new THREE.ConeGeometry(0.03, 0.11, 4);
  pectL.scale(0.25, 1.0, 1.2);
  pectL.rotateZ(1.25);
  pectL.rotateY(0.35);
  pectL.translate(-0.075, -0.04, 0.12);
  paintGeometryColor(pectL, () => finCol);

  const pectR = new THREE.ConeGeometry(0.03, 0.11, 4);
  pectR.scale(0.25, 1.0, 1.2);
  pectR.rotateZ(-1.25);
  pectR.rotateY(-0.35);
  pectR.translate(0.075, -0.04, 0.12);
  paintGeometryColor(pectR, () => finCol);

  const mergedBody = mergeColoredGeometries([fusiform, dorsalFin, pectL, pectR]);
  const bodyMesh = new THREE.Mesh(mergedBody, bodyMat);
  bodyMesh.castShadow = false;
  bodyGroup.add(bodyMesh);

  // 2. Deeply forked translucent trout caudal tail fin (1 Draw Call!)
  const tailGroup = new THREE.Group();
  tailGroup.position.set(0, 0, -0.23);
  const tailFinGeo = new THREE.BufferGeometry();
  const tPos = [
    0, 0.03, 0.01,
    0, 0.115, -0.17,
    0, 0.0, -0.095,
    0, -0.115, -0.17,
    0, -0.03, 0.01,
  ];
  const tCol = [
    dorsalCol[0], dorsalCol[1], dorsalCol[2],
    finCol[0] * 1.15, finCol[1] * 1.15, finCol[2] * 1.15,
    finCol[0] * 0.9, finCol[1] * 0.9, finCol[2] * 0.9,
    finCol[0] * 1.1, finCol[1] * 1.1, finCol[2] * 1.1,
    dorsalCol[0], dorsalCol[1], dorsalCol[2],
  ];
  tailFinGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
  tailFinGeo.setAttribute('color', new THREE.Float32BufferAttribute(tCol, 3));
  tailFinGeo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0.5, 0.5, 1, 1, 1, 0], 2));
  tailFinGeo.setIndex([0, 1, 2, 0, 2, 4, 4, 2, 3]);
  tailFinGeo.computeVertexNormals();

  const tailMesh = new THREE.Mesh(tailFinGeo, bodyMat);
  tailMesh.castShadow = false;
  tailGroup.add(tailMesh);
  bodyGroup.add(tailGroup);

  // Place 8 trout in Mirrorwater Tarn crystal-clear shallow margins
  const shallowAngle = (index / 8) * Math.PI * 2 + rng() * 0.45;
  const shallowDist = 0.45 + rng() * 0.32;
  const centerX = WORLD_CONFIG.LAKE_CENTER.x + Math.cos(shallowAngle) * WORLD_CONFIG.LAKE_RADIUS_X * shallowDist;
  const centerZ = WORLD_CONFIG.LAKE_CENTER.z + Math.sin(shallowAngle) * WORLD_CONFIG.LAKE_RADIUS_Z * shallowDist;
  const depthOffset = -(0.14 + rng() * 0.26);
  const orbitRadiusX = 2.4 + rng() * 4.0;
  const orbitRadiusZ = 1.8 + rng() * 3.2;
  const swimPhase = rng() * Math.PI * 2;

  const x = centerX + Math.cos(swimPhase) * orbitRadiusX;
  const z = centerZ + Math.sin(swimPhase) * orbitRadiusZ;
  const y = WORLD_CONFIG.LAKE_LEVEL + depthOffset;

  entity.x = x;
  entity.y = y;
  entity.z = z;
  entity.rotationY = -swimPhase;

  root.position.set(x, y, z);

  const rig: FishRig = {
    root,
    bodyGroup,
    tailGroup,
    orbitRadiusX,
    orbitRadiusZ,
    centerX,
    centerZ,
    depthOffset,
    swimSpeed: 0.48 + rng() * 0.42,
    swimPhase,
    nextRippleTimer: 3.0 + rng() * 6.0,
    spookTimer: 0,
  };

  return { group: root, rig };
}

// ============================================================================
// STRICT DRY-LAND, CAMPFIRE-AVOIDING, AUDIO-ACTIVE WILDLIFE SIMULATION
// ============================================================================

/**
 * Strict dry-land check for Alpine Red Deer:
 * Must be strictly inside bounds, ZERO water depth, safely clear of Mirrorwater Tarn shoreline (>= 1.2m)
 * and mountain creek banks (>= 2.0m), and on walkable alpine slope (< 0.56 rad).
 */
export function isStrictlyDryLandForDeer(terrain: ITerrainSystem, x: number, z: number): boolean {
  if (!terrain.isInsideBounds(x, z, 10)) return false;
  if (terrain.getWaterDepth(x, z) > 0.005) return false;
  if (terrain.getLakeDistance(x, z) < 1.2) return false;
  if (terrain.getCreekDistance(x, z) < 2.0) return false;
  if (terrain.getSlope(x, z) > 0.56) return false;
  return true;
}

/**
 * Finds the nearest strictly dry sunlit land position around a candidate home coordinate.
 */
export function findNearestDryDeerSpot(
  terrain: ITerrainSystem,
  startX: number,
  startZ: number
): { x: number; z: number } {
  if (
    terrain.isInsideBounds(startX, startZ, 10) &&
    terrain.getWaterDepth(startX, startZ) === 0 &&
    terrain.getLakeDistance(startX, startZ) > 6.0 &&
    terrain.getCreekDistance(startX, startZ) > 4.5 &&
    terrain.getSlope(startX, startZ) < 0.42
  ) {
    return { x: startX, z: startZ };
  }

  // Spiral outward to locate nearest guaranteed dry meadow hill (lakeDistance > 6.5m, waterDepth === 0)
  for (let r = 2.0; r <= 42.0; r += 2.5) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const tx = startX + Math.cos(a) * r;
      const tz = startZ + Math.sin(a) * r;
      if (
        terrain.isInsideBounds(tx, tz, 12) &&
        terrain.getWaterDepth(tx, tz) === 0 &&
        terrain.getLakeDistance(tx, tz) > 6.5 &&
        terrain.getCreekDistance(tx, tz) > 4.5 &&
        terrain.getSlope(tx, tz) < 0.42
      ) {
        return { x: tx, z: tz };
      }
    }
  }
  return { x: -12, z: 24 };
}

interface FireThreatInfo {
  nearestDist: number;
  nearestX: number;
  nearestZ: number;
  activeFires: Array<{ x: number; z: number }>;
}

function collectActiveFireThreats(
  ctx: WildlifeUpdateContext | undefined,
  summitPosFallback: Vec3
): FireThreatInfo {
  const activeFires: Array<{ x: number; z: number }> = [];
  if (ctx?.campfires) {
    for (let i = 0; i < ctx.campfires.length; i++) {
      const cf = ctx.campfires[i];
      if (cf.lit && (cf.fuel ?? 1) > 0) {
        activeFires.push({ x: cf.x, z: cf.z });
      }
    }
  }
  if (ctx?.summitBeaconLit) {
    const sp = ctx.summitBeaconPos ?? summitPosFallback;
    activeFires.push({ x: sp.x, z: sp.z });
  }
  return { nearestDist: 999, nearestX: 0, nearestZ: 0, activeFires };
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

/**
 * Core per-frame wildlife update for Alpine Red Deer, Soaring Feathered Birds, and Mirrorwater Tarn Trout.
 */
export function updateWildlifeRuntime(
  wr: WildlifeRuntime,
  dt: number,
  elapsed: number,
  atmo: AtmosphereState,
  playerPos: Vec3,
  playerSpeed: number,
  terrain: ITerrainSystem,
  onFishRipple: (pos: Vec3) => void,
  ctx?: WildlifeUpdateContext
): void {
  const e = wr.entity;
  const emitSound = ctx?.onWildlifeSound;
  const summitFallback: Vec3 = { x: -64, y: 34, z: -78 };

  if (e.state === 'harvested') {
    if (wr.deer) wr.deer.root.visible = false;
    if (wr.bird) wr.bird.root.visible = false;
    if (wr.fish) wr.fish.root.visible = false;
    return;
  }

  // -------------------------------------------------------------------------
  // 1. ALPINE RED DEER BEHAVIOR, STRICT WATER/FIRE AVOIDANCE & SCULPTED GAIT
  // -------------------------------------------------------------------------
  if (wr.deer) {
    const rig = wr.deer;
    const dxP = e.x - playerPos.x;
    const dzP = e.z - playerPos.z;
    const distP = Math.hypot(dxP, dzP);

    const threats = collectActiveFireThreats(ctx, summitFallback);
    const fireNow = nearestFireToPoint(threats.activeFires, e.x, e.z);

    if (e.state === 'dead') {
      // Fallen deer settles naturally along terrain slope (no underground clipping!)
      const gy = terrain.getHeight(e.x, e.z);
      const norm = terrain.getNormal(e.x, e.z);
      e.y = gy;
      rig.root.position.set(e.x, gy + 0.14 * rig.baseScale, e.z);
      rig.root.rotation.y = e.rotationY;
      rig.root.rotation.x = THREE.MathUtils.clamp(-norm.z * 0.45, -0.35, 0.35);
      rig.root.rotation.z = THREE.MathUtils.clamp(norm.x * 0.45, -0.35, 0.35);
      rig.bodyGroup.position.y = 0;
      rig.bodyGroup.rotation.z += (1.45 - rig.bodyGroup.rotation.z) * Math.min(1, dt * 4.5);
      rig.neckGroup.rotation.x += (0.32 - rig.neckGroup.rotation.x) * Math.min(1, dt * 3.5);
      for (const leg of rig.legs) {
        leg.upper.rotation.x += ((leg.isFront ? 0.35 : -0.35) - leg.upper.rotation.x) * Math.min(1, dt * 3.5);
        leg.lower.rotation.x += (0.45 - leg.lower.rotation.x) * Math.min(1, dt * 3.5);
      }
      rig.contactShadow.visible = false;
      return;
    }

    rig.bodyGroup.rotation.z = 0;
    rig.contactShadow.visible = true;
    rig.root.rotation.x = 0;
    rig.root.rotation.z = 0;

    // 1a. EVERY-SINGLE-FRAME STRICT WATER CHECK (even while grazing or alert!)
    const curWaterDepth = terrain.getWaterDepth(e.x, e.z);
    const curLakeDist = terrain.getLakeDistance(e.x, e.z);
    const curCreekDist = terrain.getCreekDistance(e.x, e.z);
    const curLakeSdf = terrain.getLakeSignedDistance(e.x, e.z);
    const inOrTooCloseToWater = curWaterDepth > 0.01 || curLakeSdf < 0.5 || curCreekDist < 1.7;

    // 1b. FIRE AVOIDANCE: NEVER approach or stand near ANY lit campfire within 17m!
    const tooCloseToFire = fireNow.dist < 17.0;
    // 1c. PLAYER AVOIDANCE (active BOTH day AND night! Torch doubles fear radius!)
    const torchLit = Boolean(ctx?.torchLit);
    const playerFleeThreshold = torchLit
      ? 19.5
      : atmo.isNight
      ? playerSpeed > 4.0
        ? 13.5
        : 8.8
      : playerSpeed > 4.0
      ? 16.5
      : 11.5;
    const playerTooClose = distP < playerFleeThreshold;

    if (inOrTooCloseToWater) {
      // Immediate urgent retreat back onto strictly dry land!
      e.state = 'fleeing';
      rig.fleeDuration = Math.max(rig.fleeDuration, 1.2);
      rig.fleeTargetAngle = findDryEscapeHeading(terrain, e.x, e.z, e.rotationY, threats.activeFires);
    } else if (tooCloseToFire) {
      // Immediate flee away from lit campfire (steering cleanly around lake edge if needed!)
      if (e.state !== 'fleeing') {
        e.state = 'fleeing';
        rig.fleeDuration = 2.2;
      }
      const awayFireAngle = Math.atan2(e.x - fireNow.fx, e.z - fireNow.fz);
      rig.fleeTargetAngle = steerDryTangentAwayFromThreat(
        terrain,
        e.x,
        e.z,
        awayFireAngle,
        fireNow.fx,
        fireNow.fz,
        threats.activeFires
      );
    } else if (playerTooClose) {
      if (e.state !== 'fleeing') {
        e.state = 'fleeing';
        rig.fleeDuration = 2.0;
        const awayPlayerAngle = Math.atan2(dxP, dzP);
        rig.fleeTargetAngle = steerDryTangentAwayFromThreat(
          terrain,
          e.x,
          e.z,
          awayPlayerAngle,
          playerPos.x,
          playerPos.z,
          threats.activeFires
        );
      } else {
        rig.fleeDuration = Math.max(rig.fleeDuration, 0.9);
        const desired = Math.atan2(dxP, dzP);
        const safeDesired = steerDryTangentAwayFromThreat(
          terrain,
          e.x,
          e.z,
          desired,
          playerPos.x,
          playerPos.z,
          threats.activeFires
        );
        rig.fleeTargetAngle = lerpAngle(rig.fleeTargetAngle, safeDesired, Math.min(1, dt * 4.2));
      }
    } else if (e.state === 'fleeing') {
      rig.fleeDuration -= dt;
      if (rig.fleeDuration <= 0 && distP > playerFleeThreshold + 6 && fireNow.dist > 20) {
        e.state = 'alert';
        rig.alertTimer = 1.6;
      }
    } else if (distP < (atmo.isNight ? 16.5 : 22.0) || fireNow.dist < 22.0) {
      // Stay alert if moderately close to player OR approaching within 22m of a lit campfire (then calmly turn away!)
      if (fireNow.dist < 21.0) {
        e.state = 'wandering';
        rig.fleeTargetAngle = steerDryTangentAwayFromThreat(
          terrain,
          e.x,
          e.z,
          Math.atan2(e.x - fireNow.fx, e.z - fireNow.fz),
          fireNow.fx,
          fireNow.fz,
          threats.activeFires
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

    // State-driven movement & gait timing
    let moveSpeed = 0;
    if (e.state === 'fleeing') {
      moveSpeed = inOrTooCloseToWater ? 5.2 : 6.4;
      e.animPhase += dt * 12.2;
    } else if (e.state === 'wandering') {
      rig.wanderTimer -= dt;
      if (rig.wanderTimer <= 0) {
        if (Math.random() < 0.56) {
          e.state = 'grazing';
          rig.wanderTimer = 4.5 + Math.random() * 6.0;
        } else {
          // Pick a new strictly dry, fire-free wander direction!
          const candidateAng = findSafeWanderHeading(terrain, e.x, e.z, e.rotationY, threats.activeFires);
          rig.fleeTargetAngle = candidateAng;
          rig.wanderTimer = 3.5 + Math.random() * 4.5;
        }
      } else {
        // Continuously keep wander heading strictly away from water & campfires!
        const probeX = e.x + Math.sin(rig.fleeTargetAngle) * 2.6;
        const probeZ = e.z + Math.cos(rig.fleeTargetAngle) * 2.6;
        const probeFire = nearestFireToPoint(threats.activeFires, probeX, probeZ);
        if (!isStrictlyDryLandForDeer(terrain, probeX, probeZ) || probeFire.dist < 16.0) {
          rig.fleeTargetAngle = findSafeWanderHeading(terrain, e.x, e.z, e.rotationY, threats.activeFires);
          rig.wanderTimer = Math.max(rig.wanderTimer, 1.8);
        }
      }
      moveSpeed = 1.12;
      e.animPhase += dt * 4.2;
    } else if (e.state === 'grazing') {
      rig.wanderTimer -= dt;
      // Grazing occasionally approaches dry shoreline edge (NEVER into water!) if safely dry & fire-free
      if (rig.wanderTimer <= 0) {
        e.state = 'wandering';
        rig.fleeTargetAngle = findSafeWanderHeading(terrain, e.x, e.z, e.rotationY, threats.activeFires);
        rig.wanderTimer = 3.5 + Math.random() * 4.0;
      }
      moveSpeed = 0;
      e.animPhase += dt * 1.4;
    } else {
      // alert
      e.animPhase += dt * 2.0;
    }

    // Execute movement with STRICT dry-land & fire avoidance + smooth shoreline-tangent sliding (NEVER freezes!)
    if (moveSpeed > 0.05) {
      const turnSpeed = e.state === 'fleeing' ? 5.2 : 2.4;
      const angDiff = shortestAngleDiff(e.rotationY, rig.fleeTargetAngle);
      e.rotationY += Math.sign(angDiff) * Math.min(Math.abs(angDiff), dt * turnSpeed);

      const stepDist = moveSpeed * dt;
      let moveAng = e.rotationY;
      let moved = false;

      // Try direct step first, then progressively rotate along shoreline tangent if blocked by water/slope/fire!
      const candidateOffsets = [0, 0.35, -0.35, 0.72, -0.72, 1.15, -1.15, 1.65, -1.65, 2.2, -2.2];
      for (let k = 0; k < candidateOffsets.length; k++) {
        const tryAng = moveAng + candidateOffsets[k];
        const nx = e.x + Math.sin(tryAng) * stepDist;
        const nz = e.z + Math.cos(tryAng) * stepDist;

        // Hard water & bounds check EVERY SINGLE STEP!
        if (!inOrTooCloseToWater) {
          const nextWater = terrain.getWaterDepth(nx, nz);
          const nextLakeSdf = terrain.getLakeSignedDistance(nx, nz);
          const nextCreekDist = terrain.getCreekDistance(nx, nz);
          const nextSlope = terrain.getSlope(nx, nz);
          if (nextWater > 0.015 || nextLakeSdf < 0.55 || nextCreekDist < 1.75 || nextSlope > 0.64) {
            continue;
          }
        } else {
          // When escaping shallow edge, accept ANY step that strictly reduces water depth / increases lakeSignedDistance!
          const nextWater = terrain.getWaterDepth(nx, nz);
          const nextLakeSdf = terrain.getLakeSignedDistance(nx, nz);
          const curScore = curLakeSdf - curWaterDepth * 6.0;
          const nextScore = nextLakeSdf - nextWater * 6.0;
          if (nextScore <= curScore + 0.01 && !isStrictlyDryLandForDeer(terrain, nx, nz)) {
            continue;
          }
        }

        // Never walk toward a lit campfire!
        const nextFire = nearestFireToPoint(threats.activeFires, nx, nz);
        if (nextFire.dist < 12.0 && nextFire.dist <= fireNow.dist) {
          continue;
        }

        e.x = nx;
        e.z = nz;
        e.velocityX = Math.sin(tryAng) * moveSpeed;
        e.velocityZ = Math.cos(tryAng) * moveSpeed;
        if (k > 0) {
          // Smoothly curve along shoreline tangent instead of snapping or freezing!
          rig.fleeTargetAngle = tryAng;
        }
        moved = true;
        break;
      }

      if (!moved) {
        // Last-resort tiny inland nudge away from lake center so deer can NEVER get wedged!
        const awayLakeX = e.x - WORLD_CONFIG.LAKE_CENTER.x;
        const awayLakeZ = e.z - WORLD_CONFIG.LAKE_CENTER.z;
        const lLen = Math.hypot(awayLakeX, awayLakeZ) || 1;
        const nx = e.x + (awayLakeX / lLen) * stepDist * 0.8;
        const nz = e.z + (awayLakeZ / lLen) * stepDist * 0.8;
        if (terrain.isInsideBounds(nx, nz, 8) && terrain.getWaterDepth(nx, nz) <= curWaterDepth) {
          e.x = nx;
          e.z = nz;
          rig.fleeTargetAngle = Math.atan2(awayLakeX, awayLakeZ);
        }
        e.velocityX = 0;
        e.velocityZ = 0;
      }

      // Emit spatial hoofbeats ('deer_step') when fleeing or walking close to player!
      if (emitSound && moved && (e.state === 'fleeing' || distP < 20.0)) {
        rig.hoofStepTimer -= dt;
        if (rig.hoofStepTimer <= 0) {
          const fleeVol = e.state === 'fleeing' ? 0.85 : 0.38;
          const atten = THREE.MathUtils.clamp(1.0 - distP / 26.0, 0.08, 1.0);
          emitSound('deer_step', e.x, terrain.getHeight(e.x, e.z) + 0.12, e.z, fleeVol * atten);
          rig.hoofStepTimer = e.state === 'fleeing' ? 0.24 : 0.58;
        }
      }
    } else {
      e.velocityX = 0;
      e.velocityZ = 0;
    }

    // Terrain height & gentle natural slope alignment + grounded contact shadow
    const gy = terrain.getHeight(e.x, e.z);
    e.y = gy;
    rig.root.position.set(e.x, gy, e.z);
    rig.root.rotation.y = e.rotationY;

    // Subtle alpine hillside pitch/roll alignment (prevents stiff horizontal floating on slopes!)
    const fwdX = Math.sin(e.rotationY) * 0.55;
    const fwdZ = Math.cos(e.rotationY) * 0.55;
    const hFront = terrain.getHeight(e.x + fwdX, e.z + fwdZ);
    const hBack = terrain.getHeight(e.x - fwdX, e.z - fwdZ);
    const leftX = Math.cos(e.rotationY) * 0.35;
    const leftZ = -Math.sin(e.rotationY) * 0.35;
    const hLeft = terrain.getHeight(e.x - leftX, e.z - leftZ);
    const hRight = terrain.getHeight(e.x + leftX, e.z + leftZ);
    const targetPitch = THREE.MathUtils.clamp((hBack - hFront) * 0.45, -0.24, 0.24);
    const targetRoll = THREE.MathUtils.clamp((hRight - hLeft) * 0.45, -0.22, 0.22);
    rig.root.rotation.x += (targetPitch - rig.root.rotation.x) * Math.min(1, dt * 6.0);
    rig.root.rotation.z += (targetRoll - rig.root.rotation.z) * Math.min(1, dt * 6.0);
    rig.contactShadow.position.y = 0.045 + Math.abs(Math.sin(e.animPhase)) * 0.02;

    // Sculpted anatomical poses & natural multi-joint leg gaits
    if (e.state === 'grazing') {
      // Sample ground height right beneath muzzle so grazing meets actual alpine grass smoothly!
      const muzzleX = e.x + Math.sin(e.rotationY) * 0.92;
      const muzzleZ = e.z + Math.cos(e.rotationY) * 0.92;
      const muzzleGroundY = terrain.getHeight(muzzleX, muzzleZ);
      const deltaH = gy - muzzleGroundY;
      // If grazing on strictly dry shoreline (0.6m..2.2m from Mirrorwater Tarn, feet 100% dry!),
      // allow an occasional gentle dry-shore drinking sip facing the water!
      const isDryShoreDrink =
        curWaterDepth === 0 &&
        curLakeDist >= 0.6 &&
        curLakeDist <= 2.4 &&
        Math.sin(elapsed * 0.45 + e.x) > 0.25;
      if (isDryShoreDrink) {
        const toLakeAng = Math.atan2(WORLD_CONFIG.LAKE_CENTER.x - e.x, WORLD_CONFIG.LAKE_CENTER.z - e.z);
        e.rotationY = lerpAngle(e.rotationY, toLakeAng, Math.min(1, dt * 2.2));
        if (Math.random() < dt * 0.14 && curLakeDist < 1.8) {
          onFishRipple({
            x: e.x + Math.sin(e.rotationY) * (curLakeDist * 0.85),
            y: WORLD_CONFIG.LAKE_LEVEL + 0.025,
            z: e.z + Math.cos(e.rotationY) * (curLakeDist * 0.85),
          });
        }
      }
      const grazeBob = Math.sin(e.animPhase * 2.8) * 0.055;
      const neckTarget = THREE.MathUtils.clamp(1.12 + deltaH * 0.55 + grazeBob + (isDryShoreDrink ? 0.12 : 0), 0.82, 1.38);
      rig.neckGroup.rotation.x += (neckTarget - rig.neckGroup.rotation.x) * Math.min(1, dt * 3.4);
      rig.neckGroup.rotation.y += (Math.sin(elapsed * 0.65 + e.x) * 0.12 - rig.neckGroup.rotation.y) * Math.min(1, dt * 2.5);
      rig.headGroup.rotation.x += (0.46 - grazeBob * 0.55 - rig.headGroup.rotation.x) * Math.min(1, dt * 3.4);
      rig.headGroup.rotation.y *= 0.92;
      // Alert swiveling ears scanning the alpine forest
      rig.earL.rotation.z += (0.62 + Math.sin(elapsed * 2.6 + e.x) * 0.18 - rig.earL.rotation.z) * Math.min(1, dt * 6.0);
      rig.earR.rotation.z += (-0.62 - Math.cos(elapsed * 2.2 + e.z) * 0.18 - rig.earR.rotation.z) * Math.min(1, dt * 6.0);
      rig.tail.rotation.x = 0.55 + Math.sin(elapsed * 4.1 + e.x) * 0.08;
      rig.bodyGroup.position.y = Math.sin(e.animPhase * 1.5) * 0.01;
      rig.bodyGroup.rotation.x = 0;
      for (const leg of rig.legs) {
        leg.upper.rotation.x *= 0.86;
        leg.lower.rotation.x *= 0.86;
      }
    } else if (e.state === 'alert') {
      // Tall proud upright neck, forward-pricked swiveling ears, attentive gaze!
      rig.neckGroup.rotation.x += (-0.16 - rig.neckGroup.rotation.x) * Math.min(1, dt * 6.5);
      rig.neckGroup.rotation.y *= 0.88;
      rig.headGroup.rotation.x += (0.06 - rig.headGroup.rotation.x) * Math.min(1, dt * 6.5);
      rig.headGroup.rotation.y = Math.sin(elapsed * 2.3 + e.x) * 0.14;
      rig.earL.rotation.z += (0.26 + Math.sin(elapsed * 4.5) * 0.08 - rig.earL.rotation.z) * Math.min(1, dt * 8.0);
      rig.earR.rotation.z += (-0.26 - Math.cos(elapsed * 4.1) * 0.08 - rig.earR.rotation.z) * Math.min(1, dt * 8.0);
      rig.tail.rotation.x = 0.72;
      rig.bodyGroup.position.y = Math.sin(elapsed * 3.0) * 0.012;
      rig.bodyGroup.rotation.x = 0;
      for (const leg of rig.legs) {
        leg.upper.rotation.x *= 0.84;
        leg.lower.rotation.x *= 0.84;
      }
    } else if (e.state === 'fleeing') {
      // Dynamic graceful alpine bounding gallop + raised white alarm flag tail!
      const p = e.animPhase;
      const bound = Math.sin(p);
      rig.neckGroup.rotation.x += (0.28 + bound * 0.14 - rig.neckGroup.rotation.x) * Math.min(1, dt * 10.0);
      rig.neckGroup.rotation.y *= 0.85;
      rig.headGroup.rotation.x += (0.10 - rig.headGroup.rotation.x) * Math.min(1, dt * 10.0);
      rig.headGroup.rotation.y *= 0.85;
      rig.earL.rotation.z += (0.45 - rig.earL.rotation.z) * Math.min(1, dt * 8.0);
      rig.earR.rotation.z += (-0.45 - rig.earR.rotation.z) * Math.min(1, dt * 8.0);
      rig.bodyGroup.position.y = Math.max(0, Math.sin(p * 2.0)) * 0.20;
      rig.bodyGroup.rotation.x = bound * 0.14;
      rig.tail.rotation.x = 1.25; // White-tailed alarm flag lifted high!
      for (const leg of rig.legs) {
        const lp = p + (leg.isFront ? 0 : 1.45) + leg.side * 0.22;
        leg.upper.rotation.x = Math.sin(lp) * 0.84;
        leg.lower.rotation.x = (leg.isFront ? -1 : 1) * Math.max(0, Math.cos(lp)) * 0.92;
      }
    } else {
      // Graceful 4-beat diagonal walking stride with natural knee/hock flexion
      const p = e.animPhase;
      rig.neckGroup.rotation.x += (0.16 + Math.sin(p * 2.0) * 0.04 - rig.neckGroup.rotation.x) * Math.min(1, dt * 4.8);
      rig.neckGroup.rotation.y *= 0.9;
      rig.headGroup.rotation.x += (0.14 - rig.headGroup.rotation.x) * Math.min(1, dt * 4.8);
      rig.headGroup.rotation.y *= 0.9;
      rig.earL.rotation.z += (0.52 + Math.sin(elapsed * 2.4 + e.x) * 0.14 - rig.earL.rotation.z) * Math.min(1, dt * 5.0);
      rig.earR.rotation.z += (-0.52 - Math.cos(elapsed * 2.1 + e.z) * 0.14 - rig.earR.rotation.z) * Math.min(1, dt * 5.0);
      rig.tail.rotation.x = 0.62;
      rig.bodyGroup.position.y = Math.abs(Math.sin(p)) * 0.032;
      rig.bodyGroup.rotation.x = Math.sin(p * 2.0) * 0.02;
      for (const leg of rig.legs) {
        const lp = p + leg.phaseOffset;
        leg.upper.rotation.x = Math.sin(lp) * 0.44;
        // Authentic joint bend: front knee folds backward, hind hock folds forward!
        leg.lower.rotation.x = (leg.isFront ? 1 : -1) * Math.max(0, Math.cos(lp)) * 0.46;
      }
    }

    // Guarantee final world position NEVER sits in water!
    if (terrain.getWaterDepth(e.x, e.z) > 0.01) {
      const safe = findNearestDryDeerSpot(terrain, e.x, e.z);
      e.x = safe.x;
      e.z = safe.z;
      e.y = terrain.getHeight(safe.x, safe.z);
      rig.root.position.set(e.x, e.y, e.z);
    }
  }

  // -------------------------------------------------------------------------
  // 2. SLEEK FEATHERED SOARING BIRDS (THERMAL SOARING, STARTLE AUDIO & HUNTING!)
  // -------------------------------------------------------------------------
  if (wr.bird) {
    const rig = wr.bird;
    if (rig.startleSoundCooldown > 0) rig.startleSoundCooldown = Math.max(0, rig.startleSoundCooldown - dt);

    if (e.state === 'dead') {
      // Shot bird tumbles downward and settles on terrain (huntable carcass until harvested!)
      const gy = terrain.getHeight(e.x, e.z) + 0.08;
      if (e.y > gy + 0.02) {
        e.y = Math.max(gy, e.y - 5.2 * dt);
        rig.root.rotation.z += dt * 3.1;
        rig.root.rotation.x += dt * 2.3;
        const limp = Math.sin(elapsed * 16.0) * 0.35;
        rig.wingL.rotation.z = limp - 0.25;
        rig.wingR.rotation.z = -limp + 0.25;
      } else {
        e.y = gy;
        rig.root.rotation.x = 0.2;
        rig.root.rotation.z = 1.48;
        rig.wingL.rotation.z = -0.35;
        rig.wingR.rotation.z = -0.25;
      }
      rig.root.position.set(e.x, e.y, e.z);
      return;
    }

    // Detect arrow wound hit -> burst away startled with 'bird_startle'!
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

    if (closeToPlayer && rig.startleTimer <= 0.2) {
      rig.startleTimer = 3.8;
      rig.orbitAltitude = Math.min(54, rig.orbitAltitude + 6.5);
      if (emitSound && rig.startleSoundCooldown <= 0) {
        const vol = THREE.MathUtils.clamp(1.0 - distP / 34.0, 0.25, 0.92);
        emitSound('bird_startle', e.x, e.y, e.z, vol);
        rig.startleSoundCooldown = 4.5;
      }
    }

    if (rig.startleTimer > 0) {
      rig.startleTimer = Math.max(0, rig.startleTimer - dt);
      rig.orbitAltitude = Math.min(54, rig.orbitAltitude + dt * 4.2);
    } else {
      const gy = terrain.getHeight(e.x, e.z);
      const targetAlt = Math.max(gy + 10, rig.baseAltitude);
      rig.orbitAltitude += (targetAlt - rig.orbitAltitude) * Math.min(1, dt * 0.35);
    }

    rig.orbitPhase += rig.orbitSpeed * dt * (rig.startleTimer > 0 ? 1.95 : 1.0);
    const targetX = rig.orbitCenterX + Math.cos(rig.orbitPhase) * rig.orbitRadius;
    const targetZ = rig.orbitCenterZ + Math.sin(rig.orbitPhase) * rig.orbitRadius;
    const gy = terrain.getHeight(targetX, targetZ);
    const targetY = Math.max(gy + 8.5, rig.orbitAltitude + Math.sin(elapsed * 0.7 + rig.orbitPhase) * 1.35);

    const prevX = e.x;
    const prevZ = e.z;
    const blend = Math.min(1, dt * 3.8);
    e.x += (targetX - e.x) * blend;
    e.z += (targetZ - e.z) * blend;
    e.y += (targetY - e.y) * blend;

    const vx = e.x - prevX;
    const vz = e.z - prevZ;
    if (Math.hypot(vx, vz) > 0.001) {
      e.rotationY = Math.atan2(vx, vz);
    }
    e.velocityX = vx / Math.max(dt, 0.001);
    e.velocityZ = vz / Math.max(dt, 0.001);
    e.state = rig.startleTimer > 0 ? 'fleeing' : 'soaring';
    e.animPhase += dt;

    // Soaring glide + deep curved feathered wingbeats (rapid burst flapping when startled!)
    const flapFreq = rig.startleTimer > 0 ? rig.flapSpeed * 2.25 : rig.flapSpeed;
    const glideWave =
      rig.startleTimer > 0 ? 1.0 : Math.max(0.18, Math.sin(elapsed * 0.8 + rig.orbitPhase * 2.1) * 0.5 + 0.5);
    const flapAngle = Math.sin(elapsed * flapFreq + rig.orbitPhase * 3.0) * (0.22 + glideWave * 0.52);
    // Subtle soaring dihedral upward wing curve + downstroke!
    rig.wingL.rotation.z = flapAngle + 0.10;
    rig.wingR.rotation.z = -flapAngle - 0.10;

    rig.root.position.set(e.x, e.y, e.z);
    rig.root.rotation.y = e.rotationY;
    rig.root.rotation.z = -rig.orbitSpeed * 0.26; // Natural banked thermal turn!
  }

  // -------------------------------------------------------------------------
  // 3. MIRRORWATER TARN ALPINE TROUT (SCULPTED S-WAVE SWIMMING & SPOOK DARTING!)
  // -------------------------------------------------------------------------
  if (wr.fish) {
    const rig = wr.fish;
    const distP = Math.hypot(e.x - playerPos.x, e.z - playerPos.z);
    const playerNearWater = distP < 4.8 && playerPos.y < WORLD_CONFIG.LAKE_LEVEL + 1.4;
    if (playerNearWater) {
      rig.spookTimer = 1.8;
    } else if (rig.spookTimer > 0) {
      rig.spookTimer = Math.max(0, rig.spookTimer - dt);
    }

    const spookBoost = rig.spookTimer > 0 ? 3.1 : 1.0;
    rig.swimPhase += dt * rig.swimSpeed * spookBoost;

    let nx = rig.centerX + Math.cos(rig.swimPhase) * rig.orbitRadiusX;
    let nz = rig.centerZ + Math.sin(rig.swimPhase) * rig.orbitRadiusZ;

    // Dart gently away from wading/swimming player!
    if (rig.spookTimer > 0 && distP > 0.05) {
      const awayX = (e.x - playerPos.x) / distP;
      const awayZ = (e.z - playerPos.z) / distP;
      const dartX = nx + awayX * dt * 3.8;
      const dartZ = nz + awayZ * dt * 3.8;
      if (terrain.getWaterDepth(dartX, dartZ) >= 0.25) {
        nx = dartX;
        nz = dartZ;
      }
    }

    // Keep strictly inside Mirrorwater Tarn water basin
    if (terrain.getWaterDepth(nx, nz) < 0.24) {
      rig.centerX += (WORLD_CONFIG.LAKE_CENTER.x - rig.centerX) * dt * 1.6;
      rig.centerZ += (WORLD_CONFIG.LAKE_CENTER.z - rig.centerZ) * dt * 1.6;
      nx = e.x;
      nz = e.z;
    }

    const vx = nx - e.x;
    const vz = nz - e.z;
    e.x = nx;
    e.z = nz;
    e.y = WORLD_CONFIG.LAKE_LEVEL + rig.depthOffset + Math.sin(elapsed * 2.2 + rig.swimPhase) * 0.05;
    if (Math.hypot(vx, vz) > 0.0005) {
      e.rotationY = Math.atan2(vx, vz);
    }
    e.velocityX = vx / Math.max(dt, 0.001);
    e.velocityZ = vz / Math.max(dt, 0.001);
    e.animPhase += dt * 9.2 * spookBoost;

    // Sleek S-wave trout propulsion & caudal tail oscillation
    const tailWag = Math.sin(e.animPhase * 1.9) * 0.52;
    rig.tailGroup.rotation.y = tailWag;
    rig.bodyGroup.rotation.y = Math.sin(e.animPhase * 1.9 - 0.75) * 0.15;
    rig.root.position.set(e.x, e.y, e.z);
    rig.root.rotation.y = e.rotationY;

    // Occasional delicate surface ripple when trout rises near surface
    rig.nextRippleTimer -= dt;
    if (rig.nextRippleTimer <= 0) {
      rig.nextRippleTimer = 6.5 + Math.random() * 8.5;
      if (distP < 32) {
        onFishRipple({ x: e.x, y: WORLD_CONFIG.LAKE_LEVEL + 0.02, z: e.z });
      }
    }
  }
}

/**
 * Gently startles nearby birds into panicked flight with 'bird_startle' audio & alerts/flees nearby deer!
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
    } else if (wr.deer && d < radius * 0.72) {
      e.state = 'fleeing';
      wr.deer.fleeDuration = Math.max(wr.deer.fleeDuration, 2.4);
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
    const tx = x + Math.sin(a) * 2.2;
    const tz = z + Math.cos(a) * 2.2;
    if (!terrain.isInsideBounds(tx, tz, 8)) continue;
    const wd = terrain.getWaterDepth(tx, tz);
    const lsdf = terrain.getLakeSignedDistance(tx, tz);
    const cd = terrain.getCreekDistance(tx, tz);
    const slope = terrain.getSlope(tx, tz);
    const fire = nearestFireToPoint(activeFires, tx, tz);
    const curFire = nearestFireToPoint(activeFires, x, z);
    const fireScore = fire.dist >= curFire.dist ? 4.0 : -6.0;
    const score = lsdf * 1.4 - wd * 14.0 + Math.min(cd, 6) * 0.5 - slope * 4.0 + fireScore;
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

  // If direct away angle is strictly dry and fire-safe, take it!
  if (
    isStrictlyDryLandForDeer(terrain, tx, tz) &&
    (nextFire.dist >= 14.0 || nextFire.dist > curFire.dist + 0.2)
  ) {
    return desiredAwayAngle;
  }

  // Otherwise smoothly sweep around shoreline tangent (never freezes at lake edge!)
  let bestAng = desiredAwayAngle;
  let bestScore = -Infinity;
  for (const offset of [0, 0.4, -0.4, 0.8, -0.8, 1.25, -1.25, 1.7, -1.7, 2.2, -2.2]) {
    const a = desiredAwayAngle + offset;
    const px = x + Math.sin(a) * 2.6;
    const pz = z + Math.cos(a) * 2.6;
    if (!isStrictlyDryLandForDeer(terrain, px, pz)) continue;
    const fNext = nearestFireToPoint(activeFires, px, pz);
    if (fNext.dist < 12.0 && fNext.dist <= curFire.dist) continue;
    const dThreat = Math.hypot(px - threatX, pz - threatZ);
    const lsdf = terrain.getLakeSignedDistance(px, pz);
    const score = dThreat * 0.9 + Math.min(lsdf, 16) * 0.45 - Math.abs(offset) * 1.1 + Math.min(fNext.dist, 22) * 0.3;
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
  for (let k = 0; k < 10; k++) {
    const offset = (k / 10) * Math.PI * 2 - Math.PI;
    const a = curAngle + offset;
    const tx = x + Math.sin(a) * 4.2;
    const tz = z + Math.cos(a) * 4.2;
    if (!isStrictlyDryLandForDeer(terrain, tx, tz)) continue;
    const fNext = nearestFireToPoint(activeFires, tx, tz);
    if (fNext.dist < 17.0 && fNext.dist <= curFire.dist) continue;
    const lsdf = terrain.getLakeSignedDistance(tx, tz);
    const score = Math.min(fNext.dist, 26) * 0.5 + Math.min(lsdf, 18) * 0.35 - Math.abs(offset) * 0.85;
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
