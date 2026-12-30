import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { LoadedAssets, PbrTextureSet } from '../assets/TextureLibrary';
import {
  AtmosphereState,
  PlayerTransform,
  ToolSlot,
} from '../types/game';

export const FIRST_PERSON_LAYER = 1;

// ============================================================================
// Geometry & Merging Utilities (Zero NaN, Unified Attributes, uv1 for aoMap)
// ============================================================================

function ensureUv1(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geometry.getAttribute('uv')) return geometry;
  if (!geometry.getAttribute('uv1')) {
    geometry.setAttribute('uv1', geometry.getAttribute('uv'));
  }
  return geometry;
}

function ensureIndexed(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geometry.index) return geometry;
  const pos = geometry.getAttribute('position');
  if (!pos) return geometry;
  const count = pos.count;
  const index = count > 65535 ? new Uint32Array(count) : new Uint16Array(count);
  for (let i = 0; i < count; i++) {
    index[i] = i;
  }
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  return geometry;
}

interface MergePieceSpec {
  geometry: THREE.BufferGeometry;
  matrix?: THREE.Matrix4;
  color?: THREE.Color;
}

/**
 * Safely merges multiple BufferGeometries with consistent indexed layout,
 * position/normal/uv/uv1 (and optional vertex color) attributes into a single draw-call geometry.
 */
function mergeTransformedGeometries(
  pieces: MergePieceSpec[],
  includeVertexColor = false
): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  const white = new THREE.Color(1, 1, 1);

  for (let i = 0; i < pieces.length; i++) {
    const spec = pieces[i];
    const src = spec.geometry.clone();
    const geo = ensureIndexed(src);

    if (spec.matrix) {
      geo.applyMatrix4(spec.matrix);
    }
    if (!geo.getAttribute('normal')) {
      geo.computeVertexNormals();
    }
    if (!geo.getAttribute('uv')) {
      const posCount = geo.getAttribute('position').count;
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(posCount * 2), 2));
    }
    ensureUv1(geo);

    if (includeVertexColor) {
      const count = geo.getAttribute('position').count;
      const c = spec.color ?? white;
      const colArr = new Float32Array(count * 3);
      for (let k = 0; k < count; k++) {
        colArr[k * 3] = c.r;
        colArr[k * 3 + 1] = c.g;
        colArr[k * 3 + 2] = c.b;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    }

    // Keep exact canonical attribute set so Three.js mergeGeometries never rejects mismatched sets
    const keys = Object.keys(geo.attributes);
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      if (
        key !== 'position' &&
        key !== 'normal' &&
        key !== 'uv' &&
        key !== 'uv1' &&
        !(includeVertexColor && key === 'color')
      ) {
        geo.deleteAttribute(key);
      }
    }

    prepared.push(geo);
  }

  const merged = mergeGeometries(prepared, false);
  for (let i = 0; i < prepared.length; i++) {
    prepared[i].dispose();
  }

  if (!merged) {
    const fallback = new THREE.BoxGeometry(0.01, 0.01, 0.01);
    ensureUv1(fallback);
    return fallback;
  }

  merged.computeBoundingSphere();
  ensureUv1(merged);
  return merged;
}

function makeTransformMatrix(
  px = 0,
  py = 0,
  pz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  m.compose(
    new THREE.Vector3(px, py, pz),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz)
  );
  return m;
}

function markLayer1(object: THREE.Object3D, castShadow = false): void {
  object.layers.set(FIRST_PERSON_LAYER);
  object.traverse((child) => {
    child.layers.set(FIRST_PERSON_LAYER);
    if (child instanceof THREE.Mesh || child instanceof THREE.Line || child instanceof THREE.Points) {
      child.castShadow = castShadow;
      child.receiveShadow = false;
    }
  });
}

function createProceduralTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  srgb = true
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// Rich dark oiled saddle-leather fallback texture (deep pebbled grain & crease contrast, never flat!)
function createDarkSaddleLeatherFallback(): THREE.CanvasTexture {
  const size = 256;
  let seed = 6137;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#7a543b';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 1150; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const r = 1.2 + rand() * 3.8;
        ctx.fillStyle =
          rand() > 0.48 ? 'rgba(64,40,26,0.34)' : 'rgba(186,142,104,0.26)';
        ctx.fillRect(x, y, r, r);
      }
      // Subtle worn leather grain creases & scuff lines
      for (let i = 0; i < 65; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const len = 6 + rand() * 18;
        const ang = rand() * Math.PI;
        ctx.strokeStyle = rand() > 0.5 ? 'rgba(52,32,20,0.32)' : 'rgba(198,156,118,0.22)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        ctx.stroke();
      }
    },
    true
  );
}

// Weathered alpine expedition tan-olive skin albedo & subtle knuckle-crease bump map (NEVER pink plastic!)
function createWeatheredSkinTextures(): {
  albedo: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const size = 128;
  let seed = 8117;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const albedo = createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#a8856c';
      ctx.fillRect(0, 0, size, size);
      // Subtle weathered outdoor tonal mottling + knuckle shading bands
      for (let i = 0; i < 380; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const rx = 2 + rand() * 7;
        const ry = 1 + rand() * 4;
        ctx.fillStyle =
          rand() > 0.45 ? 'rgba(138,106,86,0.22)' : 'rgba(184,152,128,0.18)';
        ctx.fillRect(x, y, rx, ry);
      }
      // Subtle darker knuckle joint creases
      for (const ky of [0.32, 0.66]) {
        ctx.fillStyle = 'rgba(96,70,56,0.26)';
        ctx.fillRect(0, size * ky, size, 4);
      }
    },
    true
  );

  const bump = createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      // Fine weathered skin grain
      for (let i = 0; i < 520; i++) {
        const g = 112 + Math.floor(rand() * 32);
        ctx.fillStyle = `rgb(${g},${g},${g})`;
        ctx.fillRect(rand() * size, rand() * size, 2, 2);
      }
      // Subtle transverse knuckle crease ridges
      for (const ky of [0.30, 0.34, 0.64, 0.68]) {
        ctx.fillStyle = 'rgba(62,62,62,0.45)';
        ctx.fillRect(0, size * ky, size, 2);
      }
    },
    false
  );

  return { albedo, bump };
}

// Rugged alpine expedition dark waxed wool / high-contrast ribbed knit fallback
function createAlpineClothFallback(
  baseHex: string,
  weaveHex: string,
  ribbedKnit = false
): THREE.CanvasTexture {
  const size = 256;
  return createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, size, size);
      if (ribbedKnit) {
        // High-contrast alpine ribbed knit wales for crisp close-up wool cuffs
        for (let x = 0; x < size; x += 6) {
          ctx.fillStyle = 'rgba(28,22,16,0.28)';
          ctx.fillRect(x, 0, 2, size);
          ctx.fillStyle = 'rgba(255,246,230,0.14)';
          ctx.fillRect(x + 2, 0, 2, size);
        }
        for (let y = 0; y < size; y += 5) {
          ctx.fillStyle = y % 10 === 0 ? weaveHex : 'rgba(32,26,20,0.16)';
          ctx.fillRect(0, y, size, 2);
        }
      } else {
        for (let y = 0; y < size; y += 4) {
          ctx.fillStyle = y % 8 === 0 ? weaveHex : 'rgba(255,255,255,0.06)';
          ctx.fillRect(0, y, size, 2);
        }
        for (let x = 0; x < size; x += 4) {
          ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.07)' : 'rgba(22,20,18,0.22)';
          ctx.fillRect(x, 0, 2, size);
        }
      }
    },
    true
  );
}

function createHoneyWoodFallback(): { albedo: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const size = 256;
  let seed = 4019;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const albedo = createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#9e754e';
      ctx.fillRect(0, 0, size, size);
      for (let y = 0; y < size; y++) {
        const wave = Math.sin(y * 0.14) * 8 + Math.sin(y * 0.045) * 13;
        const shade = 0.82 + Math.sin((y + wave) * 0.25) * 0.14 + (rand() - 0.5) * 0.1;
        const r = Math.min(255, Math.floor(162 * shade));
        const g = Math.min(255, Math.floor(120 * shade));
        const b = Math.min(255, Math.floor(80 * shade));
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(0, y, size, 2);
      }
    },
    true
  );

  const bump = createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      for (let y = 0; y < size; y++) {
        const v = Math.floor(128 + Math.sin(y * 0.22 + Math.sin(y * 0.05) * 5) * 42);
        ctx.fillStyle = `rgb(${v},${v},${gSafe(v)})`;
        ctx.fillRect(0, y, size, 2);
      }
    },
    false
  );

  return { albedo, bump };
}

function gSafe(v: number): number {
  return Math.max(0, Math.min(255, v));
}

function createKnappedFlintFallback(): THREE.CanvasTexture {
  const size = 256;
  let seed = 9203;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#4e5762';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 65; i++) {
        const cx = rand() * size;
        const cy = rand() * size;
        const r = 14 + rand() * 36;
        const tone = 56 + Math.floor(rand() * 48);
        ctx.fillStyle = `rgb(${tone},${tone + 5},${tone + 11})`;
        ctx.beginPath();
        for (let k = 0; k < 5; k++) {
          const a = (k / 5) * Math.PI * 2 + rand() * 0.4;
          const px = cx + Math.cos(a) * r * (0.6 + rand() * 0.5);
          const py = cy + Math.sin(a) * r * (0.6 + rand() * 0.5);
          if (k === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = `rgba(182,196,212,${0.20 + rand() * 0.22})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    },
    true
  );
}

/**
 * Sculpted anatomical palm & back-of-hand BufferGeometry (lean 10x7 mesh,
 * smooth anatomical wrist-to-knuckle taper extending to z=-0.078 so resting fingers tuck cleanly underneath!).
 */
function createSculptedPalmGeometry(dir: number): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 10, 7);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    const sx = pos.getX(i);
    const sy = pos.getY(i);
    const sz = pos.getZ(i);

    // Map sz in [-1, 1] -> wrist (+Z, sz=+1) to knuckles (-Z, sz=-1)
    const tWristToKnuckle = (1.0 - sz) * 0.5;

    const widthProfile =
      0.030 +
      Math.sin(Math.pow(tWristToKnuckle, 0.72) * Math.PI * 0.85) * 0.014 -
      Math.pow(tWristToKnuckle, 3) * 0.004;
    const thickProfile = 0.020 + Math.sin(tWristToKnuckle * Math.PI) * 0.008;

    let x = sx * widthProfile;
    let y = sy * thickProfile;
    let z = -0.025 + sz * 0.055; // spans z in [-0.080, +0.030]

    if (sy < 0) {
      y += (-sy) * 0.004 * Math.sin(tWristToKnuckle * Math.PI);
    } else {
      const knuckleBulge = Math.exp(-Math.pow((tWristToKnuckle - 0.78) * 3.6, 2));
      y += knuckleBulge * 0.0046 * (1.0 - sx * sx * 0.45);
    }

    const thumbSide = -sx * dir;
    const thenar = Math.max(0, thumbSide) * Math.exp(-Math.pow((tWristToKnuckle - 0.34) * 3.2, 2));
    x -= dir * thenar * 0.008;
    y -= thenar * 0.003;

    const pinkySide = sx * dir;
    z += pinkySide * 0.005 * Math.pow(tWristToKnuckle, 1.4);

    pos.setXYZ(i, x, y, z);
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

/**
 * Contoured dark waxed wool alpine expedition coat sleeve WITH integrated turned-back storm cuff
 * (single continuous closed rim loft — ZERO intersecting cylinder z-fighting or pale cutouts!).
 */
function createSculptedSleeveGeometry(dir: number): THREE.BufferGeometry {
  const radialSegs = 12;
  const lengthSegs = 10;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= lengthSegs; iy++) {
    const v = iy / lengthSegs; // 0 at forearm (z=+0.30), 1 at turned-back cuff lip (z=+0.032)
    const z = THREE.MathUtils.lerp(0.30, 0.032, v);

    let baseR: number;
    if (v < 0.72) {
      baseR = THREE.MathUtils.lerp(0.070, 0.049, Math.pow(v / 0.72, 0.85));
    } else if (v < 0.90) {
      const tCuff = (v - 0.72) / 0.18;
      baseR = THREE.MathUtils.lerp(0.051, 0.059, Math.sin(tCuff * Math.PI * 0.5));
    } else {
      const tLip = (v - 0.90) / 0.10;
      baseR = THREE.MathUtils.lerp(0.059, 0.044, tLip * tLip);
    }

    const foldMask = 1.0 - THREE.MathUtils.smoothstep(v, 0.68, 0.76);
    const fold =
      (Math.sin(v * Math.PI * 4.0) * 0.0020 + Math.cos(v * Math.PI * 2.0) * 0.0014) * foldMask;

    // Sweep gently outward & downward toward bottom screen corner so sleeve always exits frame seamlessly
    const centerX = dir * (0.005 + (1.0 - v) * 0.044);
    const centerY = -0.004 - (1.0 - v) * 0.068;

    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const ang = u * Math.PI * 2;
      const rx = baseR * 1.08 + fold;
      const ry = baseR * 0.94 + fold;
      const px = centerX + Math.cos(ang) * rx;
      const py = centerY + Math.sin(ang) * ry;
      positions.push(px, py, z);
      uvs.push(u * 2.0, v * 2.4);
    }
  }

  const stride = radialSegs + 1;
  for (let iy = 0; iy < lengthSegs; iy++) {
    for (let ix = 0; ix < radialSegs; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

/**
 * Builds merged geometries for a single hand (sleeve, ribbed wool cuff, leather glove + curled fingers,
 * and tucked weathered alpine fingertips) in either 'relaxed' resting curl or 'grip' tool-hold curl.
 * Fingers curl DOWNWARD toward -Y (natural anatomical palm-down curl — NEVER upright toast forks!).
 */
function buildMergedHandGeometries(
  dir: number,
  grip: number
): {
  sleeveGeo: THREE.BufferGeometry;
  woolCuffGeo: THREE.BufferGeometry;
  gloveGeo: THREE.BufferGeometry;
  tipsGeo: THREE.BufferGeometry;
} {
  const colSleeve = new THREE.Color(1.0, 1.0, 1.0);
  const colWool = new THREE.Color(1.02, 0.98, 0.92);
  const colWoolRibDark = new THREE.Color(0.66, 0.61, 0.54);
  const colCuffStitch = new THREE.Color(1.85, 1.68, 1.42);
  const colLeatherPalm = new THREE.Color(1.06, 0.94, 0.82);
  const colLeatherGuard = new THREE.Color(0.76, 0.65, 0.54);
  const colLeatherFinger = new THREE.Color(0.94, 0.84, 0.72);
  const colSeamGroove = new THREE.Color(0.42, 0.34, 0.28);
  const colStitch = new THREE.Color(2.35, 2.04, 1.62);
  const colBuckle = new THREE.Color(1.38, 1.20, 1.02);

  // 1. Dark waxed wool alpine coat sleeve with integrated turned-back cuff + double-stitched hem piping (1 DC)
  const sleevePieces: MergePieceSpec[] = [
    { geometry: createSculptedSleeveGeometry(dir), color: colSleeve },
    // Double-stitched turned-back coat cuff hem piping where sleeve meets wool cuff
    {
      geometry: ensureUv1(new THREE.TorusGeometry(0.052, 0.0032, 4, 14)),
      matrix: makeTransformMatrix(dir * 0.001, 0.0, 0.048, 0, 0, 0, 1.08, 0.94, 1.0),
      color: colCuffStitch,
    },
    {
      geometry: ensureUv1(new THREE.TorusGeometry(0.054, 0.0026, 4, 14)),
      matrix: makeTransformMatrix(dir * 0.002, -0.001, 0.058, 0, 0, 0, 1.09, 0.95, 1.0),
      color: new THREE.Color(0.58, 0.62, 0.58),
    },
  ];
  const sleeveGeo = mergeTransformedGeometries(sleevePieces, true);
  for (const p of sleevePieces) p.geometry.dispose();

  // 2. High-contrast ribbed oatmeal wool inner storm cuff with deep knit grooves & rolled piping (1 DC!)
  const woolCuffPieces: MergePieceSpec[] = [
    {
      geometry: ensureUv1(new THREE.CylinderGeometry(0.041, 0.045, 0.054, 14)),
      matrix: makeTransformMatrix(dir * 0.001, 0.0, 0.017, Math.PI * 0.5, 0, 0),
      color: colWool,
    },
    // Recessed dark rib shadow collars for unmistakable close-up wool knit depth
    {
      geometry: ensureUv1(new THREE.TorusGeometry(0.0432, 0.0028, 4, 14)),
      matrix: makeTransformMatrix(dir * 0.001, 0.0, 0.012, 0, 0, 0, 1.04, 0.92, 1.0),
      color: colWoolRibDark,
    },
    {
      geometry: ensureUv1(new THREE.TorusGeometry(0.0448, 0.0028, 4, 14)),
      matrix: makeTransformMatrix(dir * 0.001, 0.0, 0.028, 0, 0, 0, 1.04, 0.92, 1.0),
      color: colWoolRibDark,
    },
    // Crisp braided oatmeal knit edge collar right where the wool cuff meets the leather glove wrist
    {
      geometry: ensureUv1(new THREE.TorusGeometry(0.040, 0.0052, 6, 14)),
      matrix: makeTransformMatrix(0, 0.001, -0.007, 0, 0, 0, 1.05, 0.92, 1.0),
      color: new THREE.Color(1.12, 1.05, 0.94),
    },
    {
      geometry: ensureUv1(new THREE.TorusGeometry(0.0415, 0.0042, 5, 14)),
      matrix: makeTransformMatrix(dir * 0.001, 0.0, 0.040, 0, 0, 0, 1.04, 0.92, 1.0),
      color: new THREE.Color(0.94, 0.88, 0.78),
    },
  ];
  const woolCuffGeo = mergeTransformedGeometries(woolCuffPieces, true);
  for (const p of woolCuffPieces) p.geometry.dispose();

  // 3. Stitched dark saddle-leather palm + dorsal knuckle guard + wrist gauntlet + crisp waxed stitching + fingers (1 merged DC)
  const glovePieces: MergePieceSpec[] = [];
  const tipPieces: MergePieceSpec[] = [];

  // Sculpted palm
  glovePieces.push({
    geometry: createSculptedPalmGeometry(dir),
    color: colLeatherPalm,
  });

  // Smooth tapered leather wrist gauntlet emerging seamlessly out of the ribbed oatmeal cuff
  glovePieces.push({
    geometry: ensureUv1(new THREE.CylinderGeometry(0.033, 0.039, 0.028, 12)),
    matrix: makeTransformMatrix(0, -0.001, 0.004, Math.PI * 0.5, 0, 0),
    color: colLeatherGuard,
  });
  glovePieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.0365, 0.0030, 5, 10)),
    matrix: makeTransformMatrix(dir * 0.035, 0.004, 0.004, 0, Math.PI * 0.5, 0, 1.25, 0.9, 0.72),
    color: colBuckle,
  });

  // Dorsal burnished stitched leather knuckle guard arching smoothly over back of hand (+Y)
  const guardGeo = new THREE.SphereGeometry(1, 10, 5);
  const gPos = guardGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < gPos.count; i++) {
    const sx = gPos.getX(i);
    const sy = gPos.getY(i);
    const sz = gPos.getZ(i);
    const dome = Math.max(0, sy) * 0.0090;
    gPos.setXYZ(i, sx * 0.0355, dome, -0.040 + sz * 0.032);
  }
  gPos.needsUpdate = true;
  guardGeo.computeVertexNormals();
  ensureUv1(guardGeo);
  glovePieces.push({ geometry: guardGeo, color: colLeatherGuard });

  // Recessed dark leather seam groove + crisp bright waxed linen saddle stitching along dorsal glove & wrist!
  glovePieces.push({
    geometry: ensureUv1(new THREE.BoxGeometry(0.052, 0.0024, 0.0044)),
    matrix: makeTransformMatrix(0, 0.0220, -0.064),
    color: colSeamGroove,
  });
  for (let i = 0; i < 6; i++) {
    glovePieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(0.0018, 0.0052, 1, 5)),
      matrix: makeTransformMatrix(-0.024 + i * 0.0096, 0.0236, -0.064, Math.PI * 0.5, 0, 0),
      color: colStitch,
    });
  }
  for (let i = 0; i < 5; i++) {
    const ang = (-0.45 + i * 0.225) * Math.PI;
    glovePieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(0.0014, 0.0042, 1, 4)),
      matrix: makeTransformMatrix(Math.cos(ang) * 0.036, Math.sin(ang) * 0.032 + 0.002, 0.011, 0, 0, ang),
      color: colStitch,
    });
  }

  // Four anatomically proportioned fingers curling smoothly DOWNWARD (-Y) tucked cleanly underneath palm!
  const fingerSpecs = [
    { x: -dir * 0.023, y: -0.009, z: -0.062, lenScale: 0.88, rad: 0.0082, spread: -dir * 0.018 },
    { x: -dir * 0.008, y: -0.008, z: -0.065, lenScale: 0.94, rad: 0.0086, spread: -dir * 0.005 },
    { x:  dir * 0.008, y: -0.010, z: -0.062, lenScale: 0.90, rad: 0.0080, spread:  dir * 0.012 },
    { x:  dir * 0.023, y: -0.012, z: -0.056, lenScale: 0.72, rad: 0.0074, spread:  dir * 0.030 },
  ];

  for (let i = 0; i < fingerSpecs.length; i++) {
    const spec = fingerSpecs[i];
    const l1 = 0.020 * spec.lenScale;
    const l2 = 0.014 * spec.lenScale;
    const l3 = 0.009 * spec.lenScale;

    const spreadZ = spec.spread * (1.0 - grip * 0.55);
    const curl1 = -(1.26 + i * 0.04 + grip * 0.06);
    const curl2 = -(1.48 + i * 0.03 + grip * 0.04);
    const curl3 = -(1.30);

    const rootM = makeTransformMatrix(spec.x, spec.y, spec.z, curl1, 0, spreadZ);

    glovePieces.push({
      geometry: ensureUv1(new THREE.SphereGeometry(spec.rad * 1.02, 6, 4)),
      matrix: rootM.clone().multiply(makeTransformMatrix(0, 0, 0, 0, 0, 0, 1.0, 0.88, 1.04)),
      color: colLeatherGuard,
    });
    glovePieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(spec.rad * 0.94, l1 * 0.60, 2, 5)),
      matrix: rootM.clone().multiply(makeTransformMatrix(0, 0, -l1 * 0.44, Math.PI * 0.5, 0, 0)),
      color: colLeatherFinger,
    });

    const midM = rootM.clone().multiply(makeTransformMatrix(0, -0.002, -l1 * 0.86, curl2, 0, 0));
    glovePieces.push({
      geometry: ensureUv1(new THREE.SphereGeometry(spec.rad * 0.86, 6, 4)),
      matrix: midM,
      color: colLeatherGuard,
    });
    glovePieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(spec.rad * 0.84, l2 * 0.62, 2, 5)),
      matrix: midM.clone().multiply(makeTransformMatrix(0, 0, -l2 * 0.38, Math.PI * 0.5, 0, 0)),
      color: colLeatherFinger,
    });

    const tipM = midM.clone().multiply(makeTransformMatrix(0, 0, -l2 * 0.70, curl3, 0, 0));
    tipPieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(spec.rad * 0.70, l3 * 0.55, 2, 5)),
      matrix: tipM.clone().multiply(makeTransformMatrix(0, -0.001, -l3 * 0.38, Math.PI * 0.5, 0, 0)),
    });
  }

  // Sleek tucked thumb nestled gently along the inner side of the leather palm (NO sticking-out lump!)
  const thumbCurl1 = -(0.44 + grip * 0.32);
  const thumbCurl2 = -(0.58 + grip * 0.30);
  const thumbRootM = makeTransformMatrix(
    -dir * 0.030,
    -0.006,
    -0.030,
    0.14 - grip * 0.12,
    dir * (0.34 + grip * 0.18),
    dir * (0.28 - grip * 0.12)
  );
  glovePieces.push({
    geometry: ensureUv1(new THREE.CapsuleGeometry(0.0102, 0.018, 2, 5)),
    matrix: thumbRootM.clone().multiply(makeTransformMatrix(0, -0.006, -0.015, Math.PI * 0.45 + thumbCurl1, 0, 0)),
    color: colLeatherFinger,
  });
  const thumbMidM = thumbRootM.clone().multiply(makeTransformMatrix(0, -0.012, -0.028, thumbCurl2, 0, 0));
  glovePieces.push({
    geometry: ensureUv1(new THREE.SphereGeometry(0.0084, 6, 4)),
    matrix: thumbMidM,
    color: colLeatherGuard,
  });
  tipPieces.push({
    geometry: ensureUv1(new THREE.CapsuleGeometry(0.0068, 0.011, 2, 5)),
    matrix: thumbMidM.clone().multiply(makeTransformMatrix(0, -0.003, -0.009, Math.PI * 0.44, 0, 0)),
  });

  const gloveGeo = mergeTransformedGeometries(glovePieces, true);
  const tipsGeo = mergeTransformedGeometries(tipPieces, false);
  for (const p of glovePieces) p.geometry.dispose();
  for (const p of tipPieces) p.geometry.dispose();

  return { sleeveGeo, woolCuffGeo, gloveGeo, tipsGeo };
}

/**
 * Builds visible worn first-person clothing cuff overlays for each arm (1 merged DC each, hidden when unworn!):
 * - furBracerGeo: plush winter fur-trimmed rawhide leather bracer (fur_wrap — 皮草护腕)
 * - deerCloakGeo: warm buckskin suede cuff + creamy deerhide shearling collar + buckskin fringe (deer_cloak — 鹿皮披肩)
 * - ponchoCuffGeo: flared waxed dark-green oilskin storm cuff drape (alpine_poncho — 防雨斗篷)
 * Layered cleanly along Z with guaranteed radial clearance so all 3 garments combine with ZERO z-fighting!
 */
function buildWornClothingCuffGeometries(dir: number): {
  furBracerGeo: THREE.BufferGeometry;
  deerCloakGeo: THREE.BufferGeometry;
  ponchoCuffGeo: THREE.BufferGeometry;
} {
  const buildCuffTube = (
    zStart: number,
    zEnd: number,
    rStart: number,
    rEnd: number,
    segsZ = 6,
    segsR = 14,
    flareProfile?: (t: number) => number
  ): THREE.BufferGeometry => {
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let iy = 0; iy <= segsZ; iy++) {
      const t = iy / segsZ;
      const z = THREE.MathUtils.lerp(zStart, zEnd, t);
      const baseR = THREE.MathUtils.lerp(rStart, rEnd, flareProfile ? flareProfile(t) : t);
      for (let ix = 0; ix <= segsR; ix++) {
        const u = ix / segsR;
        const ang = u * Math.PI * 2;
        const px = dir * (0.002 + t * 0.012) + Math.cos(ang) * baseR * 1.07;
        const py = -0.002 - t * 0.010 + Math.sin(ang) * baseR * 0.94;
        positions.push(px, py, z);
        uvs.push(u * 2.2, t * 2.0);
      }
    }
    const stride = segsR + 1;
    for (let iy = 0; iy < segsZ; iy++) {
      for (let ix = 0; ix < segsR; ix++) {
        const a = iy * stride + ix;
        const b = a + 1;
        const c = (iy + 1) * stride + ix;
        const d = c + 1;
        indices.push(a, c, b);
        indices.push(b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    ensureUv1(geo);
    return geo;
  };

  // 1. FUR-WRAPPED LEATHER BRACER (fur_wrap — 皮草护腕): plush scalloped alpine fur collar + cross-laced hide bracer!
  const furPieces: MergePieceSpec[] = [];
  const colHideBracer = new THREE.Color(0.64, 0.45, 0.30);
  const colHideEdge = new THREE.Color(0.44, 0.30, 0.20);
  const colCord = new THREE.Color(1.45, 1.22, 0.92);
  const colHorn = new THREE.Color(1.65, 1.42, 1.12);
  const furTones = [
    new THREE.Color(0.42, 0.30, 0.21), // deep sable root
    new THREE.Color(0.76, 0.58, 0.40), // warm russet-brown fur
    new THREE.Color(1.22, 1.06, 0.86), // cream-frosted fur tip
  ];

  // Tapered stitched rawhide bracer body sitting cleanly around wrist-to-cuff (z in [+0.014, +0.092])
  furPieces.push({
    geometry: buildCuffTube(0.012, 0.094, 0.046, 0.058),
    color: colHideBracer,
  });
  // Reinforced bracer leather edge binding rings
  furPieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.047, 0.0042, 5, 14)),
    matrix: makeTransformMatrix(0, 0, 0.016, 0, 0, 0, 1.08, 0.94, 1.0),
    color: colHideEdge,
  });
  furPieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.057, 0.0044, 5, 14)),
    matrix: makeTransformMatrix(dir * 0.006, -0.005, 0.088, 0, 0, 0, 1.08, 0.94, 1.0),
    color: colHideEdge,
  });

  // Plush two-tier alpine fur collar around the wrist junction (14 sculpted organic fur tufts!)
  for (let ring = 0; ring < 2; ring++) {
    const count = ring === 0 ? 10 : 8;
    const zBase = ring === 0 ? 0.024 : 0.048;
    const rBase = ring === 0 ? 0.048 : 0.053;
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + ring * 0.32;
      const rx = dir * 0.002 + Math.cos(ang) * rBase * 1.08;
      const ry = -0.002 + Math.sin(ang) * rBase * 0.94;
      const jitter = Math.sin(i * 2.7 + ring * 1.9) * 0.0045;
      const tuftScale = 0.85 + 0.25 * Math.cos(i * 3.1 + ring);
      furPieces.push({
        geometry: ensureUv1(new THREE.SphereGeometry(0.0145 * tuftScale, 6, 5)),
        matrix: makeTransformMatrix(
          rx,
          ry,
          zBase + jitter,
          Math.sin(ang) * 0.25,
          0,
          -Math.cos(ang) * 0.25,
          1.05,
          0.92,
          1.48
        ),
        color: furTones[(i + ring) % furTones.length],
      });
    }
  }

  // Criss-cross rawhide lacing cords & carved horn clasp toggle on outer dorsal forearm
  for (let s = 0; s < 3; s++) {
    const lz = 0.024 + s * 0.022;
    furPieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(0.0024, 0.032, 2, 5)),
      matrix: makeTransformMatrix(dir * 0.020, 0.049, lz, 0.25, dir * 0.55, dir * 0.72),
      color: colCord,
    });
    furPieces.push({
      geometry: ensureUv1(new THREE.CapsuleGeometry(0.0024, 0.032, 2, 5)),
      matrix: makeTransformMatrix(dir * 0.022, 0.048, lz, -0.25, -dir * 0.55, -dir * 0.72),
      color: colCord,
    });
  }
  furPieces.push({
    geometry: ensureUv1(new THREE.CapsuleGeometry(0.0052, 0.022, 2, 6)),
    matrix: makeTransformMatrix(dir * 0.032, 0.052, 0.056, Math.PI * 0.5, 0, dir * 0.2),
    color: colHorn,
  });

  // 2. WARM DEERHIDE CLOAK / SUEDE CUFF (deer_cloak — 鹿皮披肩): golden-tan buckskin cuff + cream shearling + fringe!
  const deerPieces: MergePieceSpec[] = [];
  const colBuckskin = new THREE.Color(0.94, 0.72, 0.46);
  const colSuedeTrim = new THREE.Color(0.62, 0.44, 0.28);
  const colShearlingCream = new THREE.Color(1.48, 1.34, 1.12);
  const colShearlingFawn = new THREE.Color(1.08, 0.88, 0.66);

  deerPieces.push({
    geometry: buildCuffTube(0.034, 0.128, 0.053, 0.066),
    color: colBuckskin,
  });
  // Stitched buckskin hem trim rings
  deerPieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.055, 0.0045, 5, 14)),
    matrix: makeTransformMatrix(dir * 0.002, -0.002, 0.036, 0, 0, 0, 1.08, 0.94, 1.0),
    color: colSuedeTrim,
  });
  deerPieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.064, 0.0048, 5, 14)),
    matrix: makeTransformMatrix(dir * 0.010, -0.009, 0.120, 0, 0, 0, 1.08, 0.94, 1.0),
    color: colSuedeTrim,
  });
  // Creamy deerhide shearling wool lining ring peeking warmly around cuff lip
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2;
    const rx = dir * 0.002 + Math.cos(ang) * 0.054 * 1.08;
    const ry = -0.002 + Math.sin(ang) * 0.054 * 0.94;
    deerPieces.push({
      geometry: ensureUv1(new THREE.SphereGeometry(0.0135, 6, 5)),
      matrix: makeTransformMatrix(rx, ry, 0.044 + Math.sin(i * 2.3) * 0.003, 0, 0, 0, 1.1, 0.95, 1.35),
      color: i % 2 === 0 ? colShearlingCream : colShearlingFawn,
    });
  }
  // Hand-cut buckskin suede fringe tassels hanging along outer forearm edge
  for (let f = 0; f < 5; f++) {
    const fz = 0.068 + f * 0.012;
    const fr = 0.060 + f * 0.0018;
    deerPieces.push({
      geometry: ensureUv1(new THREE.BoxGeometry(0.0042, 0.028, 0.0058)),
      matrix: makeTransformMatrix(dir * (fr + 0.004), -0.012, fz, 0.08 * (f - 2), 0, -dir * 0.24),
      color: f % 2 === 0 ? colBuckskin : colSuedeTrim,
    });
  }

  // 3. WAXED DARK-GREEN ALPINE PONCHO CUFF (alpine_poncho — 防雨斗篷): flared waxed oilskin storm bell & brass snap!
  const ponchoPieces: MergePieceSpec[] = [];
  const colOilskin = new THREE.Color(0.30, 0.50, 0.36);
  const colOilskinHem = new THREE.Color(0.18, 0.30, 0.22);
  const colBrassSnap = new THREE.Color(1.45, 1.20, 0.72);

  ponchoPieces.push({
    geometry: buildCuffTube(0.072, 0.240, 0.066, 0.090, 7, 14, (t) => Math.pow(t, 0.85)),
    color: colOilskin,
  });
  // Double-stitched waxed rain-storm cuff hem
  ponchoPieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.068, 0.0046, 5, 14)),
    matrix: makeTransformMatrix(dir * 0.004, -0.004, 0.078, 0, 0, 0, 1.08, 0.94, 1.0),
    color: colOilskinHem,
  });
  ponchoPieces.push({
    geometry: ensureUv1(new THREE.TorusGeometry(0.088, 0.0052, 5, 14)),
    matrix: makeTransformMatrix(dir * 0.014, -0.011, 0.228, 0, 0, 0, 1.08, 0.94, 1.0),
    color: colOilskinHem,
  });
  // Antique brass rain-flap snap fastener on outer forearm cuff
  ponchoPieces.push({
    geometry: ensureUv1(new THREE.SphereGeometry(0.0075, 6, 5)),
    matrix: makeTransformMatrix(dir * 0.072, 0.016, 0.126, 0, 0, 0, 0.5, 1.0, 1.0),
    color: colBrassSnap,
  });
  ponchoPieces.push({
    geometry: ensureUv1(new THREE.SphereGeometry(0.0068, 6, 5)),
    matrix: makeTransformMatrix(dir * 0.078, 0.010, 0.172, 0, 0, 0, 0.5, 1.0, 1.0),
    color: colBrassSnap,
  });

  const furBracerGeo = mergeTransformedGeometries(furPieces, true);
  const deerCloakGeo = mergeTransformedGeometries(deerPieces, true);
  const ponchoCuffGeo = mergeTransformedGeometries(ponchoPieces, true);
  for (const p of furPieces) p.geometry.dispose();
  for (const p of deerPieces) p.geometry.dispose();
  for (const p of ponchoPieces) p.geometry.dispose();

  return { furBracerGeo, deerCloakGeo, ponchoCuffGeo };
}

/**
 * Ergonomic tapered hand-carved wooden haft (ash/hickory) for the flint handaxe (compact 16x8).
 */
function createCarvedHaftGeometry(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.155, 0.036),
    new THREE.Vector3(0.002, -0.065, 0.014),
    new THREE.Vector3(-0.002, 0.035, -0.006),
    new THREE.Vector3(0, 0.135, -0.034),
    new THREE.Vector3(0, 0.225, -0.062),
  ]);

  const tubularSegs = 16;
  const radialSegs = 8;
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    const p = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    let rx: number;
    let rz: number;
    if (t < 0.14) {
      const s = t / 0.14;
      const cap = Math.sqrt(Math.max(0.05, 1 - (1 - s) * (1 - s)));
      rx = 0.021 * cap;
      rz = 0.017 * cap;
    } else if (t < 0.65) {
      const g = (t - 0.14) / 0.51;
      const grip = 0.0185 - Math.sin(g * Math.PI) * 0.0022;
      rx = grip * 1.12;
      rz = grip * 0.90;
    } else {
      const h = (t - 0.65) / 0.35;
      rx = THREE.MathUtils.lerp(0.0185, 0.026, h);
      rz = THREE.MathUtils.lerp(0.015, 0.030, Math.sin(h * Math.PI * 0.78));
    }

    for (let j = 0; j <= radialSegs; j++) {
      const u = j / radialSegs;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const grainWobble = 1.0 + Math.sin(t * 18.0 + theta * 2.0) * 0.035;
      const vx = p.x + (N.x * cosT * rx + B.x * sinT * rz) * grainWobble;
      const vy = p.y + (N.y * cosT * rx + B.y * sinT * rz) * grainWobble;
      const vz = p.z + (N.z * cosT * rx + B.z * sinT * rz) * grainWobble;
      positions.push(vx, vy, vz);
      uvs.push(u * 1.4, t * 3.2);
    }
  }

  const stride = radialSegs + 1;
  for (let i = 0; i < tubularSegs; i++) {
    for (let j = 0; j < radialSegs; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = (i + 1) * stride + j;
      const d = c + 1;
      indices.push(a, c, b);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

/**
 * Bi-convex knapped alpine flint wedge blade with sculpted central ridge & razor curved cutting crescent.
 */
function createKnappedFlintBladeGeometries(): {
  body: THREE.BufferGeometry;
  bevel: THREE.BufferGeometry;
} {
  const outerPts: Array<[number, number]> = [
    [-0.020, -0.034],
    [ 0.018, -0.048],
    [ 0.068, -0.064],
    [ 0.118, -0.058],
    [ 0.144, -0.024],
    [ 0.150,  0.006],
    [ 0.138,  0.044],
    [ 0.106,  0.064],
    [ 0.058,  0.062],
    [ 0.012,  0.046],
    [-0.020,  0.032],
  ];

  const buildBiConvexStone = (
    pts: Array<[number, number]>,
    thickFn: (xNorm: number) => number,
    scaleInner: number
  ): THREE.BufferGeometry => {
    const positions: number[] = [];
    const uvs: number[] = [];
    const n = pts.length;
    const cx = 0.058;
    const cy = 0.002;

    const ringSpecs = [
      { s: 0.0, zSign:  1, tMult: 1.0 },
      { s: 0.48, zSign: 1, tMult: 0.78 },
      { s: 0.84, zSign: 1, tMult: 0.34 },
      { s: 1.0, zSign:  1, tMult: 0.0 },
      { s: 1.0, zSign: -1, tMult: 0.0 },
      { s: 0.84, zSign:-1, tMult: 0.34 },
      { s: 0.48, zSign:-1, tMult: 0.78 },
    ];

    for (let r = 0; r < ringSpecs.length; r++) {
      const rs = ringSpecs[r];
      for (let i = 0; i < n; i++) {
        const [px, py] = pts[i];
        const flake = 1.0 + Math.sin(i * 2.1 + r * 1.7) * 0.09;
        const x = cx + (px - cx) * rs.s * scaleInner;
        const y = cy + (py - cy) * rs.s * scaleInner;
        const xNorm = THREE.MathUtils.clamp((x + 0.02) / 0.17, 0, 1);
        const z = rs.zSign * thickFn(xNorm) * rs.tMult * flake;
        positions.push(x, y, z);
        uvs.push((x + 0.03) * 5.2, (y + 0.07) * 6.5);
      }
    }

    const hubFrontIdx = positions.length / 3;
    positions.push(cx, cy, thickFn(0.45) * 1.04);
    uvs.push((cx + 0.03) * 5.2, (cy + 0.07) * 6.5);

    const hubBackIdx = positions.length / 3;
    positions.push(cx, cy, -thickFn(0.45) * 1.04);
    uvs.push((cx + 0.03) * 5.2, (cy + 0.07) * 6.5);

    const indices: number[] = [];
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      indices.push(hubFrontIdx, next, i);
    }
    for (let r = 0; r < ringSpecs.length - 1; r++) {
      const baseA = r * n;
      const baseB = (r + 1) * n;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        indices.push(baseA + i, baseA + next, baseB + i);
        indices.push(baseA + next, baseB + next, baseB + i);
      }
    }
    const lastRing = (ringSpecs.length - 1) * n;
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      indices.push(hubBackIdx, lastRing + i, lastRing + next);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    ensureUv1(geo);
    return geo;
  };

  const body = buildBiConvexStone(
    outerPts,
    (xNorm) => THREE.MathUtils.lerp(0.022, 0.005, Math.pow(xNorm, 1.45)),
    0.94
  );

  const bevelPts: Array<[number, number]> = [
    [0.095, -0.062],
    [0.128, -0.052],
    [0.148, -0.022],
    [0.153,  0.006],
    [0.142,  0.046],
    [0.110,  0.066],
    [0.090,  0.048],
    [0.112,  0.006],
    [0.092, -0.044],
  ];
  const bevel = buildBiConvexStone(
    bevelPts,
    (xNorm) => THREE.MathUtils.lerp(0.011, 0.0018, Math.min(1, xNorm)),
    1.0
  );

  return { body, bevel };
}

/**
 * Sculpted flat-tapered laminated recurve bow limb BufferGeometry (compact 12 segs).
 */
function createRecurveLimbGeometry(signY: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, signY * 0.14, -0.018),
    new THREE.Vector3(0, signY * 0.30, -0.048),
    new THREE.Vector3(0, signY * 0.44, -0.018),
    new THREE.Vector3(0, signY * 0.50,  0.036),
  ]);

  const segs = 12;
  const frames = curve.computeFrenetFrames(segs, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const corners: Array<[number, number]> = [
    [-1, -1],
    [ 1, -1],
    [ 1,  1],
    [-1,  1],
  ];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];
    const halfW = THREE.MathUtils.lerp(0.021, 0.0095, Math.pow(t, 0.85));
    const halfT = THREE.MathUtils.lerp(0.0085, 0.0045, t);

    for (let c = 0; c < 4; c++) {
      const [sx, sz] = corners[c];
      const vx = p.x + (N.x * sx * halfW + B.x * sz * halfT);
      const vy = p.y + (N.y * sx * halfW + B.y * sz * halfT);
      const vz = p.z + (N.z * sx * halfW + B.z * sz * halfT);
      positions.push(vx, vy, vz);
      uvs.push(c / 3, t * 3.0);
    }
  }

  for (let i = 0; i < segs; i++) {
    const b0 = i * 4;
    const b1 = (i + 1) * 4;
    for (let c = 0; c < 4; c++) {
      const next = (c + 1) % 4;
      indices.push(b0 + c, b1 + c, b0 + next);
      indices.push(b0 + next, b1 + c, b1 + next);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

function createFeatherVaneGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.quadraticCurveTo(0.022, 0.014, 0.026, 0.048);
  shape.lineTo(0.022, 0.072);
  shape.lineTo(0.025, 0.084);
  shape.quadraticCurveTo(0.012, 0.092, 0.003, 0.088);
  shape.lineTo(0, 0);
  const geo = new THREE.ShapeGeometry(shape, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = Math.sin((x / 0.028) * Math.PI) * 0.0032;
    pos.setXYZ(i, z, x, y);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

const _STR_DIR = new THREE.Vector3();
const _UP_AXIS = new THREE.Vector3(0, 1, 0);
function spanCordBetween(
  mesh: THREE.Mesh,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): void {
  _STR_DIR.set(bx - ax, by - ay, bz - az);
  const len = _STR_DIR.length();
  if (len < 1e-5) {
    mesh.visible = false;
    return;
  }
  mesh.visible = true;
  mesh.position.set((ax + bx) * 0.5, (ay + by) * 0.5, (az + bz) * 0.5);
  _STR_DIR.divideScalar(len);
  mesh.quaternion.setFromUnitVectors(_UP_AXIS, _STR_DIR);
  mesh.scale.set(1, len, 1);
}

interface MergedHandRig {
  armRoot: THREE.Group;
  sleeveMesh: THREE.Mesh;
  woolCuffMesh: THREE.Mesh;
  furBracerMesh: THREE.Mesh;
  deerCloakCuffMesh: THREE.Mesh;
  ponchoCuffMesh: THREE.Mesh;
  restGloveMesh: THREE.Mesh;
  restTipsMesh: THREE.Mesh;
  gripGloveMesh: THREE.Mesh;
  gripTipsMesh: THREE.Mesh;
  setGripping: (gripping: boolean, showTips?: boolean) => void;
}

// ============================================================================
// FirstPersonTools — Natural Alpine Expedition Hands & Merged Wilderness Tools
// ============================================================================

export class FirstPersonTools {
  public readonly group: THREE.Group;
  public readonly fpScene: THREE.Scene;

  private equipped: ToolSlot = 'hands';
  private equipBlend = 1.0;
  private bowDraw = 0.0;
  private smoothBowDraw = 0.0;
  private arrowCount = 4;
  private fireProximity = 0.0;
  private fireWarmthPulse = 0.0;
  private smoothFireProx = 0.0;
  private hiddenInReflection = false;
  private preReflectionVisible = false;
  private assetsInitialized = false;

  // Action animation timers (0..1 normalized progress)
  private swingTimer = 0;
  private swingVariant = 0;
  private impactKick = 0;
  private useTimer = 0;
  private placeTimer = 0;
  private torchIgnitePulse = 0;

  // Merged hand rigs (4 DC each!)
  private rightHand!: MergedHandRig;
  private leftHand!: MergedHandRig;

  // Merged tool rigs attached to hand sockets
  private axeRig = new THREE.Group();
  private bowRig = new THREE.Group();
  private bowUpperLimb: THREE.Mesh;
  private bowLowerLimb: THREE.Mesh;
  private bowStringUpperMesh: THREE.Mesh;
  private bowStringLowerMesh: THREE.Mesh;
  private bowNockBead: THREE.Mesh;
  private bowArrowGroup = new THREE.Group();

  private torchRig = new THREE.Group();
  private torchFlameGroup = new THREE.Group();
  private torchFlameOuter: THREE.Mesh;
  private torchFlameInner: THREE.Mesh;
  private torchEmberCore: THREE.Mesh;
  private torchEmberLight: THREE.PointLight;
  private torchSparks: THREE.Points;

  private canteenRig = new THREE.Group();

  // Visible worn clothing state (deer_cloak / fur_wrap / alpine_poncho)
  private wornClothing: { deer_cloak: boolean; fur_wrap: boolean; alpine_poncho: boolean } = {
    deer_cloak: false,
    fur_wrap: false,
    alpine_poncho: false,
  };

  // Dedicated Layer 1 lighting (ZERO world lighting pollution!)
  private fpKeyLight: THREE.DirectionalLight;
  private fpRimLight: THREE.PointLight;
  private fpHemiLight: THREE.HemisphereLight;
  private fpFireLight: THREE.PointLight;

  // Rich PBR materials (upgraded seamlessly to assets.tools + assets.wood in init(assets)!)
  private sleeveMat: THREE.MeshStandardMaterial;
  private woolCuffMat: THREE.MeshStandardMaterial;
  private gloveLeatherMat: THREE.MeshStandardMaterial;
  private furBracerMat: THREE.MeshStandardMaterial;
  private deerCloakMat: THREE.MeshStandardMaterial;
  private ponchoCuffMat: THREE.MeshStandardMaterial;
  private skinMat: THREE.MeshStandardMaterial;
  private woodHaftMat: THREE.MeshStandardMaterial;
  private arrowShaftMat: THREE.MeshStandardMaterial;
  private bowLaminateMat: THREE.MeshStandardMaterial;
  private charredWoodMat: THREE.MeshStandardMaterial;
  private flintBladeMat: THREE.MeshStandardMaterial;
  private ironAccentMat: THREE.MeshStandardMaterial;
  private rawhideLashingMat: THREE.MeshStandardMaterial;
  private hempCordMat: THREE.MeshStandardMaterial;
  private pitchClothMat: THREE.MeshStandardMaterial;

  // Owned fallback textures disposed once real PBR assets bind
  private ownedFallbackTextures: THREE.Texture[] = [];

  private flameUniforms: {
    uTime: { value: number };
    uWind: { value: number };
  };
  private torchSparkPositions: Float32Array;

  // Reusable scratch vectors/quaternions for exact 2-handed Archery IK (ZERO per-frame GC!)
  private readonly _upperNockLocal = new THREE.Vector3();
  private readonly _lowerNockLocal = new THREE.Vector3();
  private readonly _bowShelfLocal = new THREE.Vector3(0.028, 0.048, 0.010);
  private readonly _bowNockLocal = new THREE.Vector3();
  private readonly _bowAimDir = new THREE.Vector3();
  private readonly _nockWorldPos = new THREE.Vector3();
  private readonly _arrowShelfWorldPos = new THREE.Vector3();
  private readonly _arrowDirVec = new THREE.Vector3();
  private readonly _arrowUpOrtho = new THREE.Vector3();
  private readonly _arrowRightOrtho = new THREE.Vector3();
  private readonly _arrowBasisMat = new THREE.Matrix4();
  private readonly _rightTargetQuat = new THREE.Quaternion();
  private readonly _rightTargetEuler = new THREE.Euler();
  private readonly _rightPinchOffset = new THREE.Vector3();
  private readonly _rightIkWristPos = new THREE.Vector3();
  private readonly _bowArrowMatUp = new THREE.Vector3(0, 1, 0);
  private readonly _bowArrowMatRight = new THREE.Vector3(1, 0, 0);
  private readonly _bowArrowMatFwd = new THREE.Vector3(0, 0, 1);
  // Exact local socket between curled thumb & index/middle fingers on right hand
  private readonly _rightPinchLocal = new THREE.Vector3(-0.014, -0.018, -0.074);

  constructor() {
    this.fpScene = new THREE.Scene();
    this.fpScene.name = 'FirstPersonScene';

    this.group = new THREE.Group();
    this.group.name = 'FirstPersonTools';
    this.group.layers.set(FIRST_PERSON_LAYER);
    this.fpScene.add(this.group);

    // Build rich, dark, tactile alpine expedition PBR materials
    const woodTex = createHoneyWoodFallback();
    const flintTex = createKnappedFlintFallback();
    const coatCanvasTex = createAlpineClothFallback('#48554d', '#303933', false);
    const woolCuffTex = createAlpineClothFallback('#b2a48e', '#8c7f6a', true);
    const leatherTex = createDarkSaddleLeatherFallback();
    const skinTex = createWeatheredSkinTextures();
    this.ownedFallbackTextures.push(
      woodTex.albedo,
      woodTex.bump,
      flintTex,
      coatCanvasTex,
      woolCuffTex,
      leatherTex,
      skinTex.albedo,
      skinTex.bump
    );

    // 1. Dark waxed wool alpine expedition coat sleeve (deep spruce-charcoal wool, crisp readable weave!)
    this.sleeveMat = new THREE.MeshStandardMaterial({
      map: coatCanvasTex,
      color: new THREE.Color(0x9ca8a0),
      vertexColors: true,
      roughness: 0.91,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });

    // 2. Ribbed oatmeal wool storm cuff (high-contrast warm heather-oatmeal alpine knit)
    this.woolCuffMat = new THREE.MeshStandardMaterial({
      map: woolCuffTex,
      color: new THREE.Color(0xcfc4b0),
      vertexColors: true,
      roughness: 0.95,
      metalness: 0.0,
    });

    // 3. Oiled dark saddle-leather gloved hands (rich worn pebbled chestnut leather + crisp saddle stitching)
    this.gloveLeatherMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      color: new THREE.Color(0xd8c0aa),
      vertexColors: true,
      roughness: 0.76,
      metalness: 0.03,
    });

    // 3b. Worn clothing cuff materials (fur_wrap bracer, deer_cloak buckskin/shearling, alpine_poncho waxed oilskin)
    this.furBracerMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      color: new THREE.Color(0xf2dec8),
      vertexColors: true,
      roughness: 0.90,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    this.deerCloakMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      color: new THREE.Color(0xfaead2),
      vertexColors: true,
      roughness: 0.89,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    this.ponchoCuffMat = new THREE.MeshStandardMaterial({
      map: coatCanvasTex,
      color: new THREE.Color(0xc8d8cc),
      vertexColors: true,
      roughness: 0.54,
      metalness: 0.03,
      side: THREE.DoubleSide,
    });

    // 4. Weathered alpine expedition tan-olive skin (natural rugged tone + subtle knuckle bump — NEVER pink plastic!)
    this.skinMat = new THREE.MeshStandardMaterial({
      map: skinTex.albedo,
      bumpMap: skinTex.bump,
      bumpScale: 0.0045,
      color: new THREE.Color(0xb8947a),
      roughness: 0.85,
      metalness: 0.0,
    });

    // 5. Hand-carved hardwood haft & crisp honey-cedar hunting arrow shaft
    this.woodHaftMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.015,
      color: new THREE.Color(0xdcc09c),
      vertexColors: true,
      roughness: 0.74,
      metalness: 0.0,
    });
    this.arrowShaftMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.008,
      color: new THREE.Color(0xf0cfa0),
      vertexColors: true,
      roughness: 0.56,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    // 6. Laminated yew/ash recurve bow limbs (vertexColors separates horn nocks, leather grip & cord loops in 1 DC!)
    this.bowLaminateMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.008,
      color: new THREE.Color(0xd4ab7e),
      vertexColors: true,
      roughness: 0.58,
      metalness: 0.02,
    });

    // 7. Charred knotted pine torch wood
    this.charredWoodMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.016,
      color: new THREE.Color(0x8d725c),
      vertexColors: true,
      roughness: 0.92,
      metalness: 0.0,
    });

    // 8. Knapped dark alpine flint wedge blade (vertexColors brightens chipped pale bevel in 1 DC!)
    this.flintBladeMat = new THREE.MeshStandardMaterial({
      map: flintTex,
      color: new THREE.Color(0xd2dce8),
      vertexColors: true,
      roughness: 0.34,
      metalness: 0.14,
    });

    // 9. Forged bronze/iron hardware
    this.ironAccentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd0baa2),
      roughness: 0.42,
      metalness: 0.72,
    });

    // 10. Dark oiled rawhide / sinew lashing cord (deep weathered alpine hide contrast!)
    this.rawhideLashingMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x96724f),
      vertexColors: true,
      roughness: 0.86,
      metalness: 0.0,
    });

    // 11. Thick braided 3D hemp bowstring & cord
    this.hempCordMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe2d6be),
      roughness: 0.84,
      metalness: 0.0,
    });

    // 12. Pitch-resin soaked linen wrap on pine torch
    this.pitchClothMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x544032),
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
    });

    // Assemble ultra-lean merged right & left alpine expedition arms (4 DC each = 8 DC total!)
    this.rightHand = this.createMergedHandRig(true);
    this.leftHand = this.createMergedHandRig(false);
    this.group.add(this.rightHand.armRoot, this.leftHand.armRoot);

    // Build merged wilderness tools (2–5 DC each!)
    this.buildHandaxe();
    const bowParts = this.buildHuntingBow();
    this.bowUpperLimb = bowParts.upperLimb;
    this.bowLowerLimb = bowParts.lowerLimb;
    this.bowStringUpperMesh = bowParts.stringUpperMesh;
    this.bowStringLowerMesh = bowParts.stringLowerMesh;
    this.bowNockBead = bowParts.nockBead;

    const torchParts = this.buildPineResinTorch();
    this.torchFlameOuter = torchParts.flameOuter;
    this.torchFlameInner = torchParts.flameInner;
    this.torchEmberCore = torchParts.emberCore;
    this.torchEmberLight = torchParts.light;
    this.torchSparks = torchParts.sparks;
    this.torchSparkPositions = new Float32Array(
      this.torchSparks.geometry.attributes.position.array as Float32Array
    );
    this.flameUniforms = torchParts.flameUniforms;

    this.buildCanteen();

    // Attach tools to their respective hand sockets (bow in left hand; axe/torch/canteen in right!)
    this.rightHand.armRoot.add(this.axeRig, this.torchRig, this.canteenRig);
    this.leftHand.armRoot.add(this.bowRig);

    // Crisp, authentic human-scale first-person proportion
    this.rightHand.armRoot.scale.setScalar(0.84);
    this.leftHand.armRoot.scale.setScalar(0.84);

    // =========================================================================
    // Dedicated Layer 1 Lighting Rig inside fpScene (ZERO world light pollution!)
    // - Natural moonlit night dimming (NEVER glowing brighter than daytime!)
    // - Dedicated upward flickering amber campfire light when beside a campfire!
    // =========================================================================
    this.fpKeyLight = new THREE.DirectionalLight(0xfff2e2, 1.65);
    this.fpKeyLight.name = 'FirstPersonKeyLight';
    this.fpKeyLight.position.set(0.48, 0.92, 0.35);
    this.fpKeyLight.target.position.set(0.0, -0.26, -0.52);
    this.fpKeyLight.layers.set(FIRST_PERSON_LAYER);
    this.fpKeyLight.target.layers.set(FIRST_PERSON_LAYER);
    this.fpKeyLight.castShadow = false;

    this.fpRimLight = new THREE.PointLight(0xaecae8, 0.72, 2.4, 1.4);
    this.fpRimLight.name = 'FirstPersonRimLight';
    this.fpRimLight.position.set(-0.45, 0.25, -0.82);
    this.fpRimLight.layers.set(FIRST_PERSON_LAYER);
    this.fpRimLight.castShadow = false;

    this.fpHemiLight = new THREE.HemisphereLight(0xd8e8f8, 0x4e4034, 0.56);
    this.fpHemiLight.name = 'FirstPersonHemiLight';
    this.fpHemiLight.layers.set(FIRST_PERSON_LAYER);

    // Upward warm amber campfire firelight bathing gloves, sleeves & held tools from below!
    this.fpFireLight = new THREE.PointLight(0xff7d2e, 0.0, 2.8, 1.35);
    this.fpFireLight.name = 'FirstPersonCampfireLight';
    this.fpFireLight.position.set(0.0, -0.58, -0.76);
    this.fpFireLight.layers.set(FIRST_PERSON_LAYER);
    this.fpFireLight.castShadow = false;
    this.fpFireLight.visible = false;

    this.group.add(
      this.fpKeyLight,
      this.fpKeyLight.target,
      this.fpRimLight,
      this.fpHemiLight,
      this.fpFireLight
    );

    // Place every mesh/light in group on Layer 1 (torchEmberLight stays on 0+1 to light dark woods when held)
    markLayer1(this.group, false);
    this.torchEmberLight.layers.set(0);
    this.torchEmberLight.layers.enable(FIRST_PERSON_LAYER);

    this.applyToolVisibility('hands');
  }

  /**
   * Returns the dedicated lightweight THREE.Scene containing the merged FirstPersonTools group
   * and its Layer 1 lights so PostProcessPipeline renders first-person gear WITHOUT traversing the 3D world.
   */
  public createFirstPersonScene(): THREE.Scene {
    return this.fpScene;
  }

  public getFirstPersonScene(): THREE.Scene {
    return this.fpScene;
  }

  /**
   * Binds the real 512px PBR tool textures (`assets.tools.{leather, cloth, flint, iron}`)
   * and 1K Poly Haven wood PBR maps (`assets.wood`) onto all first-person hands & tools.
   */
  public init(assets: LoadedAssets): void {
    if (!assets) return;
    this.assetsInitialized = true;

    const applyPbr = (
      mat: THREE.MeshStandardMaterial,
      set: PbrTextureSet | undefined,
      tintHex: number,
      normalStrength = 1.0,
      useAo = true
    ) => {
      if (!set) return;
      mat.map = set.albedo;
      mat.normalMap = set.normal;
      mat.normalScale = new THREE.Vector2(normalStrength, normalStrength);
      mat.roughnessMap = set.roughness;
      if (useAo && set.ao) {
        mat.aoMap = set.ao;
        mat.aoMapIntensity = 1.0;
      } else {
        mat.aoMap = null;
      }
      mat.color.setHex(tintHex);
      mat.bumpMap = null;
      mat.needsUpdate = true;
    };

    // Dark waxed alpine wool coat sleeve -> deeper spruce-charcoal cloth PBR with rich weave contrast
    applyPbr(this.sleeveMat, assets.tools?.cloth, 0x5e6e64, 1.50, true);
    // Ribbed oatmeal wool storm cuff -> warm muted oatmeal knit with deep tactile knit normal contrast
    applyPbr(this.woolCuffMat, assets.tools?.cloth, 0xbcaa92, 1.68, true);
    // Dark oiled saddle-leather gloved hands -> rich burnished chestnut leather + deeper grain contrast
    applyPbr(this.gloveLeatherMat, assets.tools?.leather, 0xc49f84, 1.58, true);

    // Worn clothing cuff PBR materials (fur bracer, deerhide cloak cuff, waxed oilskin poncho cuff)
    if (assets.tools?.leather) {
      this.furBracerMat.map = assets.tools.leather.albedo;
      this.furBracerMat.normalMap = assets.tools.leather.normal;
      this.furBracerMat.normalScale = new THREE.Vector2(1.60, 1.60);
      this.furBracerMat.roughnessMap = assets.tools.leather.roughness;
      this.furBracerMat.aoMap = assets.tools.leather.ao ?? null;
      this.furBracerMat.color.setHex(0xe4cfb6);
      this.furBracerMat.needsUpdate = true;

      this.deerCloakMat.map = assets.tools.leather.albedo;
      this.deerCloakMat.normalMap = assets.tools.leather.normal;
      this.deerCloakMat.normalScale = new THREE.Vector2(1.45, 1.45);
      this.deerCloakMat.roughnessMap = assets.tools.leather.roughness;
      this.deerCloakMat.aoMap = assets.tools.leather.ao ?? null;
      this.deerCloakMat.color.setHex(0xf5e2c8);
      this.deerCloakMat.needsUpdate = true;
    }
    if (assets.tools?.cloth) {
      this.ponchoCuffMat.map = assets.tools.cloth.albedo;
      this.ponchoCuffMat.normalMap = assets.tools.cloth.normal;
      this.ponchoCuffMat.normalScale = new THREE.Vector2(1.40, 1.40);
      this.ponchoCuffMat.roughnessMap = assets.tools.cloth.roughness;
      this.ponchoCuffMat.aoMap = assets.tools.cloth.ao ?? null;
      this.ponchoCuffMat.color.setHex(0xa6bea8);
      this.ponchoCuffMat.roughness = 0.52;
      this.ponchoCuffMat.needsUpdate = true;
    }

    // Rawhide lashings -> deep smoked buckskin leather with bold grain normal contrast for close-up axe craft!
    if (assets.tools?.leather) {
      this.rawhideLashingMat.map = assets.tools.leather.albedo;
      this.rawhideLashingMat.normalMap = assets.tools.leather.normal;
      this.rawhideLashingMat.normalScale = new THREE.Vector2(1.58, 1.58);
      this.rawhideLashingMat.roughnessMap = assets.tools.leather.roughness;
      this.rawhideLashingMat.aoMap = assets.tools.leather.ao ?? null;
      this.rawhideLashingMat.color.setHex(0x9b7450);
      this.rawhideLashingMat.needsUpdate = true;
    }

    // Wooden handaxe haft & canteen collar -> genuine 1K Poly Haven rough_wood PBR
    applyPbr(this.woodHaftMat, assets.wood, 0xd2b48e, 1.32, true);
    // Honey-cedar hunting arrow shaft -> crisp bright birch-cedar PBR (stands out clearly against sky & meadow!)
    applyPbr(this.arrowShaftMat, assets.wood, 0xf0cfa0, 0.85, false);
    // Laminated recurve bow limbs -> warm hand-rubbed yew/ash over wood PBR
    applyPbr(this.bowLaminateMat, assets.wood, 0xd6ac7c, 1.15, true);
    // Charred pine torch staff -> dark weathered pine over wood PBR
    applyPbr(this.charredWoodMat, assets.wood, 0x846852, 1.35, true);
    // Knapped dark alpine flint blade -> 512px knapped flint PBR
    applyPbr(this.flintBladeMat, assets.tools?.flint, 0xd4deea, 1.55, true);
    // Forged iron buckle & bow grip pins -> 512px forged iron PBR
    applyPbr(this.ironAccentMat, assets.tools?.iron, 0xceb8a0, 0.85, true);

    if (assets.tools?.cloth) {
      this.pitchClothMat.normalMap = assets.tools.cloth.normal;
      this.pitchClothMat.normalScale = new THREE.Vector2(1.3, 1.3);
      this.pitchClothMat.color.setHex(0x4c382b);
      this.pitchClothMat.needsUpdate = true;
    }

    for (const tex of this.ownedFallbackTextures) {
      tex.dispose();
    }
    this.ownedFallbackTextures.length = 0;
    this.applyClothingMaterials();
  }

  /**
   * Updates visible first-person forearm & cuff clothing visuals when the player crafts & wears
   * `deer_cloak` (鹿皮披肩), `fur_wrap` (皮草护腕), or `alpine_poncho` (防雨斗篷).
   */
  public setClothingVisuals(clothing: Record<string, boolean>): void {
    if (!clothing) return;
    this.wornClothing.deer_cloak = Boolean(clothing.deer_cloak);
    this.wornClothing.fur_wrap = Boolean(clothing.fur_wrap);
    this.wornClothing.alpine_poncho = Boolean(clothing.alpine_poncho);
    this.applyClothingMaterials();
    this.applyClothingVisuals();
  }

  private applyClothingVisuals(): void {
    if (!this.rightHand || !this.leftHand) return;
    const showFur = this.wornClothing.fur_wrap;
    const showDeer = this.wornClothing.deer_cloak;
    const showPoncho = this.wornClothing.alpine_poncho;

    this.rightHand.furBracerMesh.visible = showFur;
    this.leftHand.furBracerMesh.visible = showFur;
    this.rightHand.deerCloakCuffMesh.visible = showDeer;
    this.leftHand.deerCloakCuffMesh.visible = showDeer;
    this.rightHand.ponchoCuffMesh.visible = showPoncho;
    this.leftHand.ponchoCuffMesh.visible = showPoncho;
  }

  private applyClothingMaterials(): void {
    const { deer_cloak, fur_wrap, alpine_poncho } = this.wornClothing;
    if (this.assetsInitialized) {
      if (alpine_poncho) {
        // Waxed dark pine-green oilskin rain poncho cuff sheen!
        this.sleeveMat.color.setHex(0x445e4c);
        this.sleeveMat.roughness = 0.54;
      } else if (deer_cloak) {
        // Warm tan-brown deerhide mantle sleeve!
        this.sleeveMat.color.setHex(0x8f6e50);
        this.sleeveMat.roughness = 0.87;
      } else if (fur_wrap) {
        // Deep warm umber alpine coat complementing plush fur bracer!
        this.sleeveMat.color.setHex(0x6e5847);
        this.sleeveMat.roughness = 0.88;
      } else {
        this.sleeveMat.color.setHex(0x5e6e64);
        this.sleeveMat.roughness = 0.91;
      }
    } else {
      if (alpine_poncho) {
        this.sleeveMat.color.setHex(0x7ca084);
        this.sleeveMat.roughness = 0.54;
      } else if (deer_cloak) {
        this.sleeveMat.color.setHex(0xc8a47c);
        this.sleeveMat.roughness = 0.87;
      } else if (fur_wrap) {
        this.sleeveMat.color.setHex(0xa8927e);
        this.sleeveMat.roughness = 0.88;
      } else {
        this.sleeveMat.color.setHex(0x9ca8a0);
        this.sleeveMat.roughness = 0.91;
      }
    }
    this.sleeveMat.needsUpdate = true;
  }

  private createMergedHandRig(isRight: boolean): MergedHandRig {
    const dir = isRight ? 1 : -1;
    const armRoot = new THREE.Group();

    const restGeos = buildMergedHandGeometries(dir, 0.42);
    const gripGeos = buildMergedHandGeometries(dir, 0.88);
    const clothingGeos = buildWornClothingCuffGeometries(dir);

    // 1. Dark waxed wool alpine coat sleeve + double-stitched storm cuff (1 DC)
    const sleeveMesh = new THREE.Mesh(restGeos.sleeveGeo, this.sleeveMat);
    // 2. Ribbed oatmeal wool inner storm cuff + high-contrast knit piping (1 DC)
    const woolCuffMesh = new THREE.Mesh(restGeos.woolCuffGeo, this.woolCuffMat);
    // 3. Visible worn clothing cuffs (hidden when unworn -> 0 extra DC!)
    const furBracerMesh = new THREE.Mesh(clothingGeos.furBracerGeo, this.furBracerMat);
    const deerCloakCuffMesh = new THREE.Mesh(clothingGeos.deerCloakGeo, this.deerCloakMat);
    const ponchoCuffMesh = new THREE.Mesh(clothingGeos.ponchoCuffGeo, this.ponchoCuffMat);
    furBracerMesh.visible = this.wornClothing.fur_wrap;
    deerCloakCuffMesh.visible = this.wornClothing.deer_cloak;
    ponchoCuffMesh.visible = this.wornClothing.alpine_poncho;
    // 4. Relaxed natural resting gloved hand (1 DC) + tucked weathered tips (1 DC)
    const restGloveMesh = new THREE.Mesh(restGeos.gloveGeo, this.gloveLeatherMat);
    const restTipsMesh = new THREE.Mesh(restGeos.tipsGeo, this.skinMat);
    // 5. Firm tool-grip gloved hand (1 DC) + gripping tips (1 DC)
    const gripGloveMesh = new THREE.Mesh(gripGeos.gloveGeo, this.gloveLeatherMat);
    const gripTipsMesh = new THREE.Mesh(gripGeos.tipsGeo, this.skinMat);

    gripGloveMesh.visible = false;
    gripTipsMesh.visible = false;

    armRoot.add(
      sleeveMesh,
      woolCuffMesh,
      furBracerMesh,
      deerCloakCuffMesh,
      ponchoCuffMesh,
      restGloveMesh,
      restTipsMesh,
      gripGloveMesh,
      gripTipsMesh
    );

    return {
      armRoot,
      sleeveMesh,
      woolCuffMesh,
      furBracerMesh,
      deerCloakCuffMesh,
      ponchoCuffMesh,
      restGloveMesh,
      restTipsMesh,
      gripGloveMesh,
      gripTipsMesh,
      setGripping: (gripping: boolean, showTips = true) => {
        restGloveMesh.visible = !gripping;
        restTipsMesh.visible = !gripping && showTips;
        gripGloveMesh.visible = gripping;
        gripTipsMesh.visible = gripping && showTips;
      },
    };
  }

  private applyToolVisibility(slot: ToolSlot): void {
    this.axeRig.visible = slot === 'axe';
    this.bowRig.visible = slot === 'bow';
    this.torchRig.visible = slot === 'torch';
    this.canteenRig.visible = slot === 'canteen';

    const isAxe = slot === 'axe';
    const isBow = slot === 'bow';
    const isTorch = slot === 'torch';
    const isCanteen = slot === 'canteen';

    // Left hand grips bow; right hand pinches bowstring when drawing (d > 0.06) or holds axe/torch/canteen
    const rightGripping = isAxe || isTorch || isCanteen || (isBow && this.smoothBowDraw > 0.06);
    const leftGripping = isBow;

    // Keep tips hidden on the lowered idle off-hand (tucked out of viewport) to save DC while looking 100% natural!
    this.rightHand.setGripping(rightGripping, !isBow || this.smoothBowDraw > 0.08);
    this.leftHand.setGripping(leftGripping, slot === 'hands' || isBow);

    const torchActive = slot === 'torch' && this.torchFlameGroup.visible;
    this.torchEmberLight.visible = torchActive;
  }

  /**
   * 1. Sculpted Knapped Flint & Hardwood Handaxe (3 merged Draw Calls!):
   * Ergonomic carved wooden haft, tight weathered dark-rawhide & sinew cross-lashings & bi-convex knapped flint blade.
   */
  private buildHandaxe(): void {
    const woodPieces: MergePieceSpec[] = [
      { geometry: createCarvedHaftGeometry(), color: new THREE.Color(1.0, 0.96, 0.90) },
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.030, 0.023, 0.096, 10)),
        matrix: makeTransformMatrix(0, 0.206, -0.058, -0.26, 0, 0),
        color: new THREE.Color(0.86, 0.80, 0.72),
      },
    ];
    const woodMesh = new THREE.Mesh(mergeTransformedGeometries(woodPieces, true), this.woodHaftMat);
    for (const p of woodPieces) p.geometry.dispose();
    this.axeRig.add(woodMesh);

    const makeHelicalGeo = (
      radius: number,
      wireRadius: number,
      height: number,
      turns: number,
      pitchSign: number,
      yCenter: number,
      zCenter: number,
      tiltX = 0
    ): THREE.BufferGeometry => {
      const pts: THREE.Vector3[] = [];
      const steps = Math.max(14, Math.round(turns * 8));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const ang = t * turns * Math.PI * 2 * pitchSign;
        const y = (t - 0.5) * height;
        pts.push(new THREE.Vector3(Math.cos(ang) * radius, y, Math.sin(ang) * radius));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const geo = ensureUv1(new THREE.TubeGeometry(curve, steps, wireRadius, 5, false));
      geo.applyMatrix4(makeTransformMatrix(0, yCenter, zCenter, tiltX, 0, 0));
      return geo;
    };

    // Tight weathered dark oiled rawhide grip binding, crisp criss-cross head lashings & dark leather keeper bands (1 merged DC!)
    const colRawhideDark = new THREE.Color(0.68, 0.56, 0.44);
    const colRawhideMid = new THREE.Color(1.04, 0.88, 0.70);
    const colSinewPale = new THREE.Color(1.38, 1.18, 0.92);
    const colKeeperDark = new THREE.Color(0.32, 0.23, 0.17);
    const lashingPieces: MergePieceSpec[] = [
      // Tight double-helix handle grip binding (crisp cord profile, zero chunky noodles!)
      { geometry: makeHelicalGeo(0.0202, 0.0024, 0.130, 7.0,  1, -0.025, 0.006, -0.18), color: colRawhideMid },
      { geometry: makeHelicalGeo(0.0208, 0.0018, 0.128, 6.5, -1, -0.025, 0.006, -0.18), color: colRawhideDark },
      // Tight criss-cross rawhide & sinew head-lashing cords securing the knapped flint blade
      { geometry: makeHelicalGeo(0.032, 0.0029, 0.096, 4.5,  1, 0.198, -0.056, -0.22), color: colRawhideMid },
      { geometry: makeHelicalGeo(0.033, 0.0028, 0.096, 4.2, -1, 0.198, -0.056, -0.22), color: colRawhideDark },
      { geometry: makeHelicalGeo(0.0345, 0.0017, 0.090, 3.5, 1, 0.198, -0.056, -0.22), color: colSinewPale },
    ];
    // Dark leather keeper bands + waxed tan contrast collars on lower haft & throat
    for (const ky of [-0.094, 0.038]) {
      lashingPieces.push({
        geometry: ensureUv1(new THREE.TorusGeometry(0.0205, 0.0034, 6, 12)),
        matrix: makeTransformMatrix(0, ky, ky < 0 ? 0.019 : -0.007, Math.PI * 0.5 - 0.18, 0, 0),
        color: colKeeperDark,
      });
      lashingPieces.push({
        geometry: ensureUv1(new THREE.TorusGeometry(0.0208, 0.0016, 4, 10)),
        matrix: makeTransformMatrix(0, ky + 0.005, ky < 0 ? 0.018 : -0.008, Math.PI * 0.5 - 0.18, 0, 0),
        color: colSinewPale,
      });
    }
    // Tight stacked throat lashing rings with alternating light/dark strand contrast
    for (let i = 0; i < 4; i++) {
      lashingPieces.push({
        geometry: ensureUv1(new THREE.TorusGeometry(0.0295 - i * 0.0012, 0.0026, 5, 12)),
        matrix: makeTransformMatrix(
          -0.004,
          0.160 + i * 0.013,
          -0.043 - i * 0.0025,
          Math.PI * 0.5 - 0.22,
          0,
          i % 2 === 0 ? 0.08 : -0.08
        ),
        color: i % 2 === 0 ? colRawhideMid : colRawhideDark,
      });
    }
    // Stitched dark leather end-cap pommel grip collar on lower haft
    lashingPieces.push({
      geometry: ensureUv1(new THREE.CylinderGeometry(0.021, 0.022, 0.034, 10)),
      matrix: makeTransformMatrix(0, -0.102, 0.022, -0.18, 0, 0),
      color: colKeeperDark,
    });
    const lashingMesh = new THREE.Mesh(mergeTransformedGeometries(lashingPieces, true), this.rawhideLashingMat);
    for (const p of lashingPieces) p.geometry.dispose();
    this.axeRig.add(lashingMesh);

    // Bi-convex knapped alpine flint wedge blade + crisp chipped pale cutting bevel (1 merged DC!)
    const bladeGeos = createKnappedFlintBladeGeometries();
    const bladeMat = makeTransformMatrix(-0.014, 0.204, -0.060, 0.08, Math.PI * 0.34, 0.14, 1.06, 1.02, 1.05);
    const flintPieces: MergePieceSpec[] = [
      { geometry: bladeGeos.body, matrix: bladeMat, color: new THREE.Color(0.68, 0.75, 0.86) },
      { geometry: bladeGeos.bevel, matrix: bladeMat, color: new THREE.Color(2.25, 2.34, 2.48) },
    ];
    const flintMesh = new THREE.Mesh(mergeTransformedGeometries(flintPieces, true), this.flintBladeMat);
    bladeGeos.body.dispose();
    bladeGeos.bevel.dispose();
    this.axeRig.add(flintMesh);

    this.axeRig.position.set(-0.006, -0.022, -0.064);
    this.axeRig.rotation.set(0.12, 0.10, -0.14);
  }

  /**
   * 2. Sculpted Recurve Hunting Bow (6 merged Draw Calls!):
   * Laminated recurve limbs flexing under draw tension, thick 3D braided hemp bowstring & crisp nocked flint arrow.
   */
  private buildHuntingBow(): {
    upperLimb: THREE.Mesh;
    lowerLimb: THREE.Mesh;
    stringUpperMesh: THREE.Mesh;
    stringLowerMesh: THREE.Mesh;
    nockBead: THREE.Mesh;
  } {
    // Riser + dark leather grip wrap + brass pins + visible horn arrow rest shelf (1 merged DC!)
    const riserProfile = [
      new THREE.Vector2(0.018, -0.115),
      new THREE.Vector2(0.025, -0.075),
      new THREE.Vector2(0.020, -0.025),
      new THREE.Vector2(0.023,  0.035),
      new THREE.Vector2(0.026,  0.078),
      new THREE.Vector2(0.017,  0.115),
    ];
    const riserGeo = new THREE.LatheGeometry(riserProfile, 10);
    riserGeo.scale(1.18, 1.0, 0.88);
    ensureUv1(riserGeo);

    const riserPieces: MergePieceSpec[] = [
      { geometry: riserGeo, color: new THREE.Color(1.08, 0.96, 0.84) },
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.026, 0.027, 0.150, 10)),
        matrix: makeTransformMatrix(0, 0, 0, 0, 0, 0, 1.20, 1.0, 0.92),
        color: new THREE.Color(0.42, 0.31, 0.24),
      },
      // Prominent horn/wood arrow rest shelf on the visible +X inner side of the bow riser
      {
        geometry: ensureUv1(new THREE.BoxGeometry(0.036, 0.010, 0.018)),
        matrix: makeTransformMatrix(0.024, 0.043, 0.008, 0, 0, -0.08),
        color: new THREE.Color(1.48, 1.28, 1.04),
      },
      {
        geometry: ensureUv1(new THREE.CapsuleGeometry(0.0055, 0.028, 3, 6)),
        matrix: makeTransformMatrix(0.028, 0.050, 0.012, Math.PI * 0.48, 0, 0),
        color: new THREE.Color(1.55, 1.32, 1.06),
      },
    ];
    for (const py of [-0.052, 0.052]) {
      riserPieces.push({
        geometry: ensureUv1(new THREE.SphereGeometry(0.0058, 6, 5)),
        matrix: makeTransformMatrix(0.028, py, 0),
        color: new THREE.Color(1.65, 1.38, 1.06),
      });
    }
    const riserMesh = new THREE.Mesh(mergeTransformedGeometries(riserPieces, true), this.bowLaminateMat);
    for (const p of riserPieces) p.geometry.dispose();
    this.bowRig.add(riserMesh);

    // Upper & Lower Sculpted Laminated Recurve Limbs + Carved Horn Nocks (1 merged DC each!)
    const buildLimbMerged = (signY: number): THREE.Mesh => {
      const limbGeo = createRecurveLimbGeometry(signY);
      const pieces: MergePieceSpec[] = [
        { geometry: limbGeo, color: new THREE.Color(1.08, 1.00, 0.90) },
        {
          geometry: ensureUv1(new THREE.CapsuleGeometry(0.012, 0.030, 3, 6)),
          matrix: makeTransformMatrix(0, signY * 0.495, 0.042, signY * 0.35, 0, 0),
          color: new THREE.Color(1.28, 1.10, 0.90),
        },
        {
          geometry: ensureUv1(new THREE.TorusGeometry(0.012, 0.0035, 4, 8)),
          matrix: makeTransformMatrix(0, signY * 0.492, 0.046, 0, 0, 0),
          color: new THREE.Color(1.40, 1.30, 1.12),
        },
      ];
      const merged = new THREE.Mesh(mergeTransformedGeometries(pieces, true), this.bowLaminateMat);
      for (const p of pieces) p.geometry.dispose();
      return merged;
    };

    const upperLimb = buildLimbMerged(1);
    upperLimb.position.set(0, 0.105, 0);
    const lowerLimb = buildLimbMerged(-1);
    lowerLimb.position.set(0, -0.105, 0);
    this.bowRig.add(upperLimb, lowerLimb);

    // Thick braided 3D hemp bowstring segments (2 DC — clearly visible taut cord!)
    const stringSegGeo = ensureUv1(new THREE.CylinderGeometry(0.0042, 0.0042, 1.0, 6));
    const stringUpperMesh = new THREE.Mesh(stringSegGeo, this.hempCordMat);
    const stringLowerMesh = new THREE.Mesh(stringSegGeo, this.hempCordMat);
    const nockBead = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.0062, 0.020, 3, 6)),
      this.rawhideLashingMat
    );
    this.bowRig.add(stringUpperMesh, stringLowerMesh, nockBead);

    // Crisp, Clearly Visible Hand-Crafted Cedar Hunting Arrow with Barred Goose-Feather Fletching & Knapped Flint Broadhead (2 merged DC!)
    // Shaft spans z in [-0.34 (broadhead tip) .. +0.30 (nock end)] -> total length 0.64m, sturdy 13mm cedar shaft!
    const arrowWoodPieces: MergePieceSpec[] = [
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.0066, 0.0054, 0.62, 8)),
        matrix: makeTransformMatrix(0, 0, -0.01, Math.PI * 0.5, 0, 0),
        color: new THREE.Color(1.18, 1.02, 0.80),
      },
      // Tapered nock end notch at rear (+Z = +0.305)
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.0074, 0.0060, 0.024, 8)),
        matrix: makeTransformMatrix(0, 0, 0.298, Math.PI * 0.5, 0, 0),
        color: new THREE.Color(1.35, 1.16, 0.92),
      },
      // Sinew arrowhead socket collar at front (-Z = -0.315)
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.0086, 0.0066, 0.032, 8)),
        matrix: makeTransformMatrix(0, 0, -0.315, Math.PI * 0.5, 0, 0),
        color: new THREE.Color(0.45, 0.32, 0.22),
      },
    ];
    // Warm red-ochre & sinew fletching binding wraps right ahead of the nock
    for (let i = 0; i < 4; i++) {
      arrowWoodPieces.push({
        geometry: ensureUv1(new THREE.TorusGeometry(0.0074, 0.0024, 5, 8)),
        matrix: makeTransformMatrix(0, 0, 0.278 - i * 0.010),
        color: new THREE.Color(1.45, 1.18, 0.88),
      });
    }
    // 3 distinct crisp barred goose-feather fletching vanes near nock (double-sided via arrowShaftMat!)
    const featherGeo = createFeatherVaneGeometry();
    const featherColors = [
      new THREE.Color(2.15, 2.04, 1.88), // cream quill
      new THREE.Color(1.65, 1.48, 1.24), // barred alpine grouse buff
      new THREE.Color(2.00, 1.90, 1.76), // cream vane
    ];
    for (let i = 0; i < 3; i++) {
      const ang = (i * Math.PI * 2) / 3 + 0.35;
      const fM = makeTransformMatrix(0, 0, 0, 0, 0, ang).multiply(makeTransformMatrix(0, 0.006, 0.195));
      arrowWoodPieces.push({ geometry: featherGeo, matrix: fM, color: featherColors[i] });
    }
    const arrowWoodMesh = new THREE.Mesh(mergeTransformedGeometries(arrowWoodPieces, true), this.arrowShaftMat);
    for (const p of arrowWoodPieces) p.geometry.dispose();

    // Prominent, unmistakable dark knapped flint broadhead + pale chipped razor edge protruding ahead of bow riser!
    const headGeos = createKnappedFlintBladeGeometries();
    const headMat = makeTransformMatrix(0, 0, -0.342, 0, Math.PI * 0.5, 0, 0.62, 0.78, 0.46);
    const arrowFlintMesh = new THREE.Mesh(
      mergeTransformedGeometries(
        [
          { geometry: headGeos.body, matrix: headMat, color: new THREE.Color(0.64, 0.72, 0.84) },
          { geometry: headGeos.bevel, matrix: headMat, color: new THREE.Color(2.25, 2.35, 2.50) },
        ],
        true
      ),
      this.flintBladeMat
    );
    headGeos.body.dispose();
    headGeos.bevel.dispose();

    this.bowArrowGroup.add(arrowWoodMesh, arrowFlintMesh);
    this.bowArrowGroup.position.set(0.026, 0.048, -0.15);
    this.bowArrowGroup.visible = false;
    this.bowRig.add(this.bowArrowGroup);

    this.bowRig.position.set(0.018, 0.015, -0.066);
    this.bowRig.rotation.set(0.04, 0.10, -0.04);

    spanCordBetween(stringUpperMesh, 0, 0.598, 0.046, 0.020, 0.048, 0.082);
    spanCordBetween(stringLowerMesh, 0, -0.598, 0.046, 0.020, 0.048, 0.082);
    nockBead.position.set(0.020, 0.048, 0.082);
    nockBead.visible = false;

    return { upperLimb, lowerLimb, stringUpperMesh, stringLowerMesh, nockBead };
  }

  /**
   * 3. Pine-Resin Torch (2 merged DC unlit, 6 DC lit!):
   * Crooked knotted pine staff, bound resin-soaked cloth crown, dancing volumetric flame, sparks & flickering light.
   */
  private buildPineResinTorch(): {
    flameOuter: THREE.Mesh;
    flameInner: THREE.Mesh;
    emberCore: THREE.Mesh;
    light: THREE.PointLight;
    sparks: THREE.Points;
    flameUniforms: { uTime: { value: number }; uWind: { value: number } };
  } {
    const staffCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.14, 0.02),
      new THREE.Vector3(0.008, 0.06, -0.015),
      new THREE.Vector3(-0.006, 0.25, -0.032),
      new THREE.Vector3(0.005, 0.44, -0.042),
    ]);
    const shaftGeo = ensureUv1(new THREE.TubeGeometry(staffCurve, 10, 0.020, 7, false));
    const woodPieces: MergePieceSpec[] = [
      { geometry: shaftGeo, color: new THREE.Color(1.0, 0.96, 0.90) },
      {
        geometry: ensureUv1(new THREE.SphereGeometry(0.024, 7, 5)),
        matrix: makeTransformMatrix(0.01, 0.12, -0.018, 0, 0, 0, 1.2, 0.75, 1.1),
        color: new THREE.Color(0.86, 0.80, 0.74),
      },
      {
        geometry: ensureUv1(new THREE.SphereGeometry(0.025, 7, 5)),
        matrix: makeTransformMatrix(0.01, 0.31, -0.038, 0, 0, 0, 1.2, 0.75, 1.1),
        color: new THREE.Color(0.84, 0.78, 0.72),
      },
    ];
    const shaftMesh = new THREE.Mesh(mergeTransformedGeometries(woodPieces, true), this.charredWoodMat);
    for (const p of woodPieces) p.geometry.dispose();
    this.torchRig.add(shaftMesh);

    // Leather grip + resin-soaked cloth crown + criss-cross hemp bindings (1 merged DC!)
    const crownPieces: MergePieceSpec[] = [
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.022, 0.023, 0.12, 8)),
        matrix: makeTransformMatrix(0.003, 0.02, -0.005),
        color: new THREE.Color(1.45, 1.15, 0.95),
      },
    ];
    const crownLayers = [
      { rTop: 0.036, rBot: 0.026, h: 0.085, y: 0.405 },
      { rTop: 0.048, rBot: 0.036, h: 0.090, y: 0.465 },
      { rTop: 0.042, rBot: 0.048, h: 0.072, y: 0.515 },
    ];
    for (const cl of crownLayers) {
      crownPieces.push({
        geometry: ensureUv1(new THREE.CylinderGeometry(cl.rTop, cl.rBot, cl.h, 8)),
        matrix: makeTransformMatrix(0, cl.y, -0.042),
        color: new THREE.Color(1.0, 0.94, 0.88),
      });
    }
    for (let i = 0; i < 4; i++) {
      crownPieces.push({
        geometry: ensureUv1(new THREE.TorusGeometry(0.035 + i * 0.0038, 0.0052, 4, 8)),
        matrix: makeTransformMatrix(0, 0.395 + i * 0.038, -0.042, Math.PI * 0.5 + (i % 2 === 0 ? 0.12 : -0.12), 0, i * 0.18),
        color: new THREE.Color(1.95, 1.78, 1.48),
      });
    }
    const crownMesh = new THREE.Mesh(mergeTransformedGeometries(crownPieces, true), this.pitchClothMat);
    for (const p of crownPieces) p.geometry.dispose();
    this.torchRig.add(crownMesh);

    // Glowing ember heart inside crown
    const emberCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.044, 8, 6),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.4, 1.15, 0.20) })
    );
    emberCore.scale.set(1.05, 1.35, 1.05);
    emberCore.position.set(0, 0.535, -0.042);

    const flameUniforms = {
      uTime: { value: 0 },
      uWind: { value: 0 },
    };

    const flameVert = /* glsl */ `
      varying vec2 vUv;
      uniform float uTime;
      uniform float uWind;
      void main() {
        vUv = uv;
        vec3 pos = position;
        float h = clamp((pos.y + 0.16) / 0.36, 0.0, 1.0);
        float bendX = (sin(uTime * 14.0 + pos.x * 18.0) * 0.024 + cos(uTime * 23.0 + pos.z * 15.0) * 0.016) * h;
        float bendZ = (cos(uTime * 16.0 + pos.z * 14.0) * 0.020) * h;
        pos.x += bendX + uWind * 0.028 * h * h;
        pos.z += bendZ;
        pos.y *= 0.92 + sin(uTime * 19.0 + h * 5.0) * 0.09;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
      }
    `;

    const makeFlameMat = (core: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: flameUniforms.uTime,
          uWind: flameUniforms.uWind,
          uCore: { value: core ? 1.0 : 0.0 },
        },
        vertexShader: flameVert,
        fragmentShader: /* glsl */ `
          varying vec2 vUv;
          uniform float uTime;
          uniform float uCore;
          float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float noise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                       mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
          }
          void main() {
            float y = vUv.y;
            float n = noise(vec2(vUv.x * 6.0, y * 5.5 - uTime * 4.8));
            float n2 = noise(vec2(vUv.x * 11.0 + 3.1, y * 9.0 - uTime * 7.2));
            float edge = sin(vUv.x * 3.1415926);
            float jagged = smoothstep(0.0, 0.28, y) * (1.0 - smoothstep(0.22, 1.0, y + (n - 0.5) * 0.28));
            float alpha = clamp(jagged * edge * (0.68 + 0.32 * n2), 0.0, 1.0);
            vec3 crimson = vec3(2.0, 0.30, 0.03);
            vec3 amber   = vec3(3.4, 1.25, 0.16);
            vec3 whiteG  = vec3(4.2, 3.0, 1.20);
            vec3 outerCol = mix(amber, crimson, smoothstep(0.32, 0.98, y));
            vec3 innerCol = mix(whiteG, amber, smoothstep(0.20, 0.85, y));
            vec3 col = mix(outerCol, innerCol, uCore);
            gl_FragColor = vec4(col, alpha * (0.78 + uCore * 0.22));
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        toneMapped: false,
      });

    const flameGeo = new THREE.ConeGeometry(0.074, 0.34, 8, 4, true);
    flameGeo.translate(0, 0.15, 0);
    const flameOuter = new THREE.Mesh(flameGeo, makeFlameMat(false));
    flameOuter.position.set(0, 0.54, -0.042);
    const flameInner = flameOuter; // Shared single flame draw call for <12 DC total!

    this.torchFlameGroup.add(flameOuter, emberCore);

    const sparkCount = 16;
    const sparkPos = new Float32Array(sparkCount * 3);
    for (let i = 0; i < sparkCount; i++) {
      sparkPos[i * 3] = (Math.random() - 0.5) * 0.07;
      sparkPos[i * 3 + 1] = 0.55 + Math.random() * 0.28;
      sparkPos[i * 3 + 2] = -0.042 + (Math.random() - 0.5) * 0.07;
    }
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
    const sparks = new THREE.Points(
      sparkGeo,
      new THREE.PointsMaterial({
        color: new THREE.Color(3.4, 1.55, 0.36),
        size: 0.015,
        transparent: true,
        opacity: 0.90,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );

    const light = new THREE.PointLight(0xff8d3a, 5.0, 22, 1.58);
    light.position.set(0, 0.64, -0.06);
    light.castShadow = false;

    this.torchRig.add(this.torchFlameGroup, sparks, light);
    this.torchRig.position.set(-0.010, -0.020, -0.065);
    this.torchRig.rotation.set(0.06, 0.0, -0.10);

    return { flameOuter, flameInner, emberCore, light, sparks, flameUniforms };
  }

  /**
   * 4. Crafted Expedition Canteen (2 merged Draw Calls!):
   * Stitched leather-wrapped alpine flask, wooden collar, carved cork stopper & braided harness strap.
   */
  private buildCanteen(): void {
    const flaskProfile = [
      new THREE.Vector2(0.0, -0.105),
      new THREE.Vector2(0.042, -0.098),
      new THREE.Vector2(0.072, -0.065),
      new THREE.Vector2(0.084, -0.010),
      new THREE.Vector2(0.076,  0.052),
      new THREE.Vector2(0.048,  0.092),
      new THREE.Vector2(0.024,  0.112),
    ];
    const flaskGeo = new THREE.LatheGeometry(flaskProfile, 14);
    flaskGeo.scale(1.16, 1.08, 0.58);
    ensureUv1(flaskGeo);

    const strapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.068,  0.025, 0.0),
      new THREE.Vector3(-0.075, -0.115, 0.01),
      new THREE.Vector3( 0.000, -0.155, 0.018),
      new THREE.Vector3( 0.075, -0.115, 0.01),
      new THREE.Vector3( 0.068,  0.025, 0.0),
    ]);

    const leatherPieces: MergePieceSpec[] = [
      { geometry: flaskGeo, color: new THREE.Color(0.96, 0.88, 0.80) },
      {
        geometry: ensureUv1(new THREE.TorusGeometry(0.080, 0.0055, 5, 16)),
        matrix: makeTransformMatrix(0, 0, 0, 0, 0, 0, 1.14, 1.18, 0.72),
        color: new THREE.Color(0.78, 0.70, 0.62),
      },
      {
        geometry: ensureUv1(new THREE.TorusGeometry(0.076, 0.0026, 4, 16)),
        matrix: makeTransformMatrix(0, 0, 0.004, 0, 0, 0, 1.14, 1.18, 0.74),
        color: new THREE.Color(1.75, 1.60, 1.40),
      },
      {
        geometry: ensureUv1(new THREE.TubeGeometry(strapCurve, 12, 0.0062, 5, false)),
        color: new THREE.Color(0.82, 0.74, 0.66),
      },
    ];
    const canteenLeatherMesh = new THREE.Mesh(mergeTransformedGeometries(leatherPieces, true), this.gloveLeatherMat);
    for (const p of leatherPieces) p.geometry.dispose();

    const trimPieces: MergePieceSpec[] = [
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.022, 0.029, 0.042, 10)),
        matrix: makeTransformMatrix(0, 0.118, 0),
        color: new THREE.Color(1.0, 0.94, 0.88),
      },
      {
        geometry: ensureUv1(new THREE.CylinderGeometry(0.022, 0.017, 0.036, 10)),
        matrix: makeTransformMatrix(0, 0.148, 0),
        color: new THREE.Color(1.55, 1.38, 1.12),
      },
      {
        geometry: ensureUv1(new THREE.TorusGeometry(0.083, 0.0068, 5, 14)),
        matrix: makeTransformMatrix(0, 0, 0, 0, 0, 0, 1.16, 1.18, 0.62),
        color: new THREE.Color(1.75, 1.62, 1.40),
      },
      {
        geometry: ensureUv1(new THREE.TorusGeometry(0.083, 0.0068, 5, 14)),
        matrix: makeTransformMatrix(0, 0, 0, 0, Math.PI * 0.5, 0, 0.62, 1.16, 1.16),
        color: new THREE.Color(1.45, 1.30, 1.10),
      },
    ];
    const canteenTrimMesh = new THREE.Mesh(mergeTransformedGeometries(trimPieces, true), this.woodHaftMat);
    for (const p of trimPieces) p.geometry.dispose();

    this.canteenRig.add(canteenLeatherMesh, canteenTrimMesh);
    this.canteenRig.position.set(-0.012, -0.005, -0.072);
    this.canteenRig.rotation.set(0.10, 0.16, 0.05);
  }

  public setEquipped(slot: ToolSlot): void {
    if (this.equipped === slot) {
      this.applyToolVisibility(slot);
      return;
    }
    this.equipped = slot;
    this.equipBlend = 0.0;
    this.applyToolVisibility(slot);
  }

  public getEquipped(): ToolSlot {
    return this.equipped;
  }

  public setBowDraw(amount: number): void {
    this.bowDraw = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0;
  }

  public setArrowCount(count: number): void {
    this.arrowCount = Math.max(0, Math.floor(count));
  }

  /**
   * Sets campfire proximity (0..1) and optional warmth flicker pulse (0..1) to drive
   * authentic upward flickering amber firelight on the leather gloves, sleeves & held tools!
   */
  public setFireProximity(proximity: number, warmthPulse = 0): void {
    this.fireProximity = Math.max(0, Math.min(1, proximity));
    this.fireWarmthPulse = Math.max(0, Math.min(1, warmthPulse));
  }

  public setHiddenInReflection(hidden: boolean): void {
    if (hidden === this.hiddenInReflection) return;
    if (hidden) {
      this.preReflectionVisible = this.group.visible;
      this.hiddenInReflection = true;
      this.group.visible = false;
    } else {
      this.hiddenInReflection = false;
      this.group.visible = this.preReflectionVisible;
    }
  }

  public triggerSwing(withImpact = false): void {
    this.swingTimer = 1.0;
    this.swingVariant = (this.swingVariant + 1) % 2;
    if (withImpact) {
      this.triggerImpact();
    }
  }

  public triggerImpact(): void {
    this.impactKick = 1.0;
  }

  public triggerUse(): void {
    this.useTimer = 1.0;
  }

  public triggerPlace(): void {
    this.placeTimer = 1.0;
  }

  /**
   * Dynamically calibrates dedicated Layer 1 lighting:
   * - Night without torch/campfire sits quietly in natural moonlight shadow (0.55 / 0.38 / 0.26 — NEVER glowing bright!)
   * - Beside a roaring campfire, an authentic flickering upward amber firelight bathes gloves, sleeves & tools!
   */
  private updateLayer1Lighting(
    dt: number,
    elapsed: number,
    atmo: AtmosphereState,
    torchLit: boolean,
    effectiveFireProx: number
  ): void {
    this.smoothFireProx += (effectiveFireProx - this.smoothFireProx) * Math.min(1, dt * 6.5);
    const fireFlicker =
      this.smoothFireProx > 0.015
        ? 0.84 +
          0.11 * Math.sin(elapsed * 14.3 + 0.4) +
          0.07 * Math.cos(elapsed * 23.7) +
          0.05 * Math.sin(elapsed * 7.1)
        : 1.0;
    const fireGlow = this.smoothFireProx * fireFlicker;

    if (atmo.isUnderwater) {
      this.fpKeyLight.color.setRGB(0.28, 0.68, 0.74);
      this.fpKeyLight.intensity = 1.05;
      this.fpRimLight.color.setRGB(0.40, 0.84, 0.92);
      this.fpRimLight.intensity = 0.78;
      this.fpHemiLight.color.setRGB(0.22, 0.56, 0.64);
      this.fpHemiLight.groundColor.setRGB(0.06, 0.18, 0.22);
      this.fpHemiLight.intensity = 0.58;
      this.fpFireLight.visible = false;
      this.fpFireLight.intensity = 0;
      return;
    }

    const sunCol = atmo.sunColor;
    const isStormRain = atmo.rainIntensity > 0.22 || atmo.weather === 'storm' || atmo.weather === 'rain';
    const rainDim = 1.0 - Math.min(0.38, atmo.rainIntensity * 0.32 + atmo.cloudCover * 0.16);

    if (atmo.isNight) {
      // Natural moonlit night: quiet cool moonlight shadow (NEVER brighter than daytime!)
      // Spec exact values when !torchLit && no campfire: fpKeyLight=0.55, fpRimLight=0.38, fpHemiLight=0.26
      const kr = THREE.MathUtils.lerp(0.46, 0.96, fireGlow * 0.72);
      const kg = THREE.MathUtils.lerp(0.62, 0.66, fireGlow * 0.72);
      const kb = THREE.MathUtils.lerp(0.94, 0.38, fireGlow * 0.72);
      this.fpKeyLight.color.setRGB(kr, kg, kb);
      const nightKeyBase = torchLit ? 0.62 : 0.55;
      this.fpKeyLight.intensity = nightKeyBase + fireGlow * 0.24;

      // Delicate silver-blue moonlight rim
      this.fpRimLight.color.setRGB(
        THREE.MathUtils.lerp(0.50, 0.95, fireGlow * 0.50),
        THREE.MathUtils.lerp(0.70, 0.64, fireGlow * 0.50),
        THREE.MathUtils.lerp(0.98, 0.36, fireGlow * 0.50)
      );
      this.fpRimLight.intensity = (torchLit ? 0.42 : 0.38) + fireGlow * 0.14;

      // Subtle nocturnal sky/ground hemisphere fill
      this.fpHemiLight.color.setRGB(
        THREE.MathUtils.lerp(0.24, 0.52, fireGlow * 0.65),
        THREE.MathUtils.lerp(0.34, 0.36, fireGlow * 0.65),
        THREE.MathUtils.lerp(0.54, 0.24, fireGlow * 0.65)
      );
      this.fpHemiLight.groundColor.setRGB(0.07 + fireGlow * 0.26, 0.08 + fireGlow * 0.12, 0.12 + fireGlow * 0.04);
      this.fpHemiLight.intensity = 0.26 + fireGlow * 0.18;
    } else {
      // Daytime / Dawn / Golden Hour / Storm Dusk: sculptural natural contrast (not washed out!)
      const coolStorm = isStormRain ? 1.0 : 0.0;
      const baseR = THREE.MathUtils.lerp(Math.min(1, 0.80 + sunCol[0] * 0.24), 0.72, coolStorm);
      const baseG = THREE.MathUtils.lerp(Math.min(1, 0.82 + sunCol[1] * 0.18), 0.82, coolStorm);
      const baseB = THREE.MathUtils.lerp(Math.min(1, 0.84 + sunCol[2] * 0.12), 0.96, coolStorm);

      this.fpKeyLight.color.setRGB(
        THREE.MathUtils.lerp(baseR, 1.0, fireGlow * 0.55),
        THREE.MathUtils.lerp(baseG, 0.68, fireGlow * 0.55),
        THREE.MathUtils.lerp(baseB, 0.38, fireGlow * 0.55)
      );
      this.fpKeyLight.intensity = (isStormRain ? 1.15 : 1.72) * rainDim + fireGlow * 0.22;

      this.fpRimLight.color.setRGB(
        THREE.MathUtils.lerp(0.68, 0.62, coolStorm),
        THREE.MathUtils.lerp(0.84, 0.78, coolStorm),
        1.0
      );
      this.fpRimLight.intensity = (isStormRain ? 0.64 : 0.76) * rainDim;

      this.fpHemiLight.color.setRGB(
        THREE.MathUtils.lerp(0.68, 0.56, coolStorm),
        THREE.MathUtils.lerp(0.80, 0.68, coolStorm),
        THREE.MathUtils.lerp(0.92, 0.82, coolStorm)
      );
      this.fpHemiLight.groundColor.setRGB(
        0.36 + fireGlow * 0.34,
        0.30 + fireGlow * 0.16,
        0.25 + fireGlow * 0.04
      );
      this.fpHemiLight.intensity = (isStormRain ? 0.44 : 0.58) * rainDim + fireGlow * 0.18;
    }

    // Dedicated upward flickering campfire amber light bathing gloves, sleeves & held tools from below!
    if (this.smoothFireProx > 0.015) {
      this.fpFireLight.visible = true;
      const pulseBoost = 1.0 + this.fireWarmthPulse * 0.24;
      const strength = (atmo.isNight ? 2.65 : 1.85) * fireGlow * pulseBoost;
      this.fpFireLight.intensity = strength;
      const hueShift = 0.5 + 0.5 * Math.sin(elapsed * 9.4);
      this.fpFireLight.color.setRGB(1.0, 0.44 + hueShift * 0.22, 0.12 + hueShift * 0.10);
      // Subtle dancing lateral flicker as campfire flames sway
      this.fpFireLight.position.x = Math.sin(elapsed * 6.8) * 0.06;
      this.fpFireLight.position.y = -0.58 + Math.cos(elapsed * 9.1) * 0.03;
    } else {
      this.fpFireLight.visible = false;
      this.fpFireLight.intensity = 0;
    }
  }

  public update(
    dt: number,
    elapsed: number,
    player: PlayerTransform,
    atmo: AtmosphereState,
    torchLit: boolean,
    fireProximity?: number,
    arrowCount?: number
  ): void {
    // Ensure camera has Layer 1 enabled whenever FirstPersonTools is attached to it
    if (this.group.parent && (this.group.parent as THREE.Camera).isCamera) {
      (this.group.parent as THREE.Camera).layers.enable(FIRST_PERSON_LAYER);
    }

    if (fireProximity !== undefined) {
      this.fireProximity = Math.max(0, Math.min(1, fireProximity));
    }
    if (arrowCount !== undefined) {
      this.arrowCount = Math.max(0, Math.floor(arrowCount));
    }

    const effectiveFireProx =
      fireProximity !== undefined
        ? this.fireProximity
        : Math.max(this.fireProximity, player.inShelter ? 0.15 : 0.0);

    // Smooth equip raise transition
    this.equipBlend = Math.min(1, this.equipBlend + dt * 5.0);
    const easeEquip = 1 - Math.pow(1 - this.equipBlend, 3);

    if (this.swingTimer > 0) this.swingTimer = Math.max(0, this.swingTimer - dt * 2.15);
    if (this.impactKick > 0) this.impactKick = Math.max(0, this.impactKick - dt * 6.5);
    if (this.useTimer > 0) this.useTimer = Math.max(0, this.useTimer - dt * 1.85);
    if (this.placeTimer > 0) this.placeTimer = Math.max(0, this.placeTimer - dt * 2.2);

    const bowDrawTarget = Number.isFinite(this.bowDraw) ? Math.max(0, Math.min(1, this.bowDraw)) : 0;
    const drawRate = bowDrawTarget > this.smoothBowDraw ? 18.5 : 11.0;
    this.smoothBowDraw += (bowDrawTarget - this.smoothBowDraw) * Math.min(1, dt * drawRate);
    if (bowDrawTarget >= 0.70 && this.smoothBowDraw < 0.90) {
      this.smoothBowDraw = THREE.MathUtils.lerp(this.smoothBowDraw, bowDrawTarget, Math.min(1, dt * 26.0));
    }
    if (!Number.isFinite(this.smoothBowDraw)) this.smoothBowDraw = 0;
    const bowDrawAmt = Math.max(0, Math.min(1, this.smoothBowDraw));

    // Natural breathing micro-sway & walk/sprint stride bob (steadied cleanly while drawing bow!)
    const speedNorm = Math.min(1, player.speed / 6.5);
    const bobAmp =
      player.grounded && player.speed > 0.15
        ? player.sprinting
          ? 1.35
          : player.crouching
            ? 0.36
            : 0.78
        : 0.0;
    const phase = player.bobPhase;
    const bowBobSteady = this.equipped === 'bow' ? THREE.MathUtils.lerp(1.0, 0.22, bowDrawAmt) : 1.0;
    const bobX = Math.cos(phase) * 0.0085 * bobAmp * bowBobSteady;
    const bobY = Math.abs(Math.sin(phase)) * -0.0095 * bobAmp * bowBobSteady;
    const breathX = Math.sin(elapsed * 1.32) * 0.0020 * (this.equipped === 'bow' ? 0.45 : 1.0);
    const breathY = Math.sin(elapsed * 1.84) * 0.0024 * (this.equipped === 'bow' ? 0.45 : 1.0);
    const landDip = Math.max(0, player.landingImpact) * 0.032 * bowBobSteady;
    const leanOffset = player.lean * 0.014 * bowBobSteady;

    const joltX = Math.sin(elapsed * 58.0) * this.impactKick * 0.005;
    const joltY = Math.cos(elapsed * 47.0) * this.impactKick * 0.004;

    if (!this.hiddenInReflection) {
      this.applyToolVisibility(this.equipped);
    }

    // =========================================================================
    // Natural Relaxed Alpine Expedition Resting Pose (KILL toast-fork hands!)
    // - Forearms lowered gracefully forward into bottom corners (at most 8–10% screen height)
    // - Pointing naturally forward (-Z) with subtle inward yaw (±0.09), palm pitched
    //   gently downward (-0.28) & rolled subtly inward (∓0.12)
    // - Dark waxed wool coat sleeves, ribbed oatmeal storm cuffs & stitched saddle-leather
    //   gloved backs of hands resting quietly at bottom corners — ZERO upright pale fingers!
    // =========================================================================
    let rX = 0.270;
    let rY = -0.290;
    let rZ = -0.455;
    let rRotX = -0.35;
    let rRotY = 0.13;
    let rRotZ = -0.14;

    let lX = -0.282;
    let lY = -0.302;
    let lZ = -0.460;
    let lRotX = -0.35;
    let lRotY = -0.13;
    let lRotZ = 0.14;
    let leftVisible = true;

    const equipDrop = (1 - easeEquip) * -0.14;

    if (player.swimming) {
      // Natural swimming breaststroke / treading water arm sweep
      const stroke = Math.sin(elapsed * 3.8);
      leftVisible = true;
      rX = 0.26 + stroke * 0.07;
      rY = -0.26 + Math.cos(elapsed * 3.8) * 0.05;
      rZ = -0.42 - stroke * 0.06;
      rRotX = -0.22 + stroke * 0.24;
      rRotY = 0.28;
      rRotZ = -0.18;

      lX = -0.26 - stroke * 0.07;
      lY = -0.26 - Math.cos(elapsed * 3.8) * 0.05;
      lZ = -0.42 + stroke * 0.06;
      lRotX = -0.22 - stroke * 0.24;
      lRotY = -0.28;
      lRotZ = 0.18;
    } else if (this.equipped === 'axe') {
      // Sculpted Flint Handaxe held solidly in lower-right foreground; left hand rests relaxed low in corner
      leftVisible = true;
      lX = -0.288;
      lY = -0.312;
      lZ = -0.460;
      lRotX = -0.35;
      lRotY = -0.13;
      lRotZ = 0.14;

      rX = 0.255;
      rY = -0.245;
      rZ = -0.435;
      rRotX = -0.02;
      rRotY = 0.16;
      rRotZ = -0.16;

      if (this.swingTimer > 0) {
        const t = 1 - this.swingTimer;
        const dirAlt = this.swingVariant === 0 ? 1.0 : -0.78;
        let swingCurve: number;
        if (t < 0.25) {
          const p = t / 0.25;
          swingCurve = -Math.sin(p * Math.PI * 0.5);
        } else if (t < 0.56) {
          const p = (t - 0.25) / 0.31;
          const easeStrike = 1 - Math.pow(1 - p, 2.4);
          swingCurve = -1.0 + easeStrike * 2.65;
        } else {
          const p = (t - 0.56) / 0.44;
          swingCurve = 1.65 * (1 - p) * (1 - p);
        }

        rX -= swingCurve * 0.20 * dirAlt;
        rY += Math.abs(swingCurve) * 0.095 - swingCurve * 0.11;
        rZ -= swingCurve * 0.15;
        rRotX -= swingCurve * 1.12;
        rRotY += swingCurve * 0.40 * dirAlt;
        rRotZ += swingCurve * 0.72 * dirAlt;
      }
    } else if (this.equipped === 'bow') {
      // =======================================================================
      // AUTHENTIC 2-HANDED ARCHERY IK & CRISP NOCKED ARROW (Wave 3 Surgical Fix!)
      // - Left hand holds recurve bow steady on left-center (x ≈ -0.22, y ≈ -0.16, z ≈ -0.52)
      // - Right gloved hand smoothly tracks the exact 3D arrow nock point as bowDrawAmount 0 -> 1
      //   drawing UP & INWARD toward the lower-right cheek/chest with pinched fingers on taut bowstring!
      // =======================================================================
      leftVisible = true;
      const d = bowDrawAmt;
      const aimT = THREE.MathUtils.smoothstep(d, 0.0, 1.0);

      lX = THREE.MathUtils.lerp(-0.255, -0.215, aimT);
      lY = THREE.MathUtils.lerp(-0.235, -0.155, aimT);
      lZ = THREE.MathUtils.lerp(-0.505, -0.530, aimT);
      lRotX = THREE.MathUtils.lerp(-0.06, -0.01, aimT);
      lRotY = THREE.MathUtils.lerp(-0.08, 0.34, aimT);
      lRotZ = THREE.MathUtils.lerp(0.06, 0.11, aimT);

      if (this.swingTimer > 0) {
        const twang = Math.sin((1 - this.swingTimer) * Math.PI * 2.8) * this.swingTimer;
        lZ += twang * 0.022;
        lRotX += twang * 0.075;
      }

      // Position left hand BEFORE evaluating bowRig world transform so nockWorldPos is 100% exact!
      const safeLX = Number.isFinite(lX) ? lX : -0.22;
      const safeLY = Number.isFinite(lY) ? lY : -0.16;
      const safeLZ = Number.isFinite(lZ) ? lZ : -0.52;
      this.leftHand.armRoot.visible = true;
      this.leftHand.armRoot.position.set(
        safeLX + breathX,
        Math.min(-0.04, safeLY + bobY + breathY + equipDrop - landDip),
        Math.min(-0.28, safeLZ)
      );
      this.leftHand.armRoot.rotation.set(lRotX, lRotY, lRotZ - bobX * 0.5);

      const flex = d * 0.25;
      this.bowRig.position.set(0.018, 0.015, -0.066);
      this.bowRig.rotation.set(0.04, THREE.MathUtils.lerp(0.10, 0.42, aimT), -0.04);
      this.bowUpperLimb.rotation.x = flex;
      this.bowLowerLimb.rotation.x = -flex;

      const upperTipY = 0.105 + 0.494 * Math.cos(flex) - 0.046 * Math.sin(flex);
      const upperTipZ = 0.494 * Math.sin(flex) + 0.046 * Math.cos(flex);
      const lowerTipY = -0.105 - 0.494 * Math.cos(flex) + 0.046 * Math.sin(flex);
      const lowerTipZ = 0.494 * Math.sin(flex) + 0.046 * Math.cos(flex);

      const nockX = 0.022 + d * 0.006;
      const nockY = 0.048 + d * 0.014;
      const nockZ = 0.082 + d * 0.345;

      spanCordBetween(this.bowStringUpperMesh, 0, upperTipY, upperTipZ, nockX, nockY, nockZ);
      spanCordBetween(this.bowStringLowerMesh, 0, lowerTipY, lowerTipZ, nockX, nockY, nockZ);

      const showArrow = this.arrowCount > 0 && d > 0.03;
      this.bowArrowGroup.visible = showArrow;
      this.bowNockBead.visible = showArrow;
      this.bowNockBead.position.set(nockX, nockY, nockZ);

      // Orient nocked cedar arrow along exact vector from bow arrow shelf -> bowstring nock
      this._bowShelfLocal.set(0.028, 0.048, 0.010);
      this._bowNockLocal.set(nockX, nockY, nockZ);
      this._bowAimDir.subVectors(this._bowShelfLocal, this._bowNockLocal);
      const arrowSpan = Math.max(0.06, this._bowAimDir.length());
      this._bowAimDir.divideScalar(arrowSpan);
      this.bowArrowGroup.position.set(nockX, nockY, nockZ).addScaledVector(this._bowAimDir, 0.296);
      this._bowArrowMatFwd.copy(this._bowAimDir).negate();
      this._bowArrowMatRight.crossVectors(this._bowArrowMatUp, this._bowArrowMatFwd);
      if (this._bowArrowMatRight.lengthSq() < 1e-5) this._bowArrowMatRight.set(1, 0, 0);
      this._bowArrowMatRight.normalize();
      this._arrowUpOrtho.crossVectors(this._bowArrowMatFwd, this._bowArrowMatRight).normalize();
      this._arrowBasisMat.makeBasis(this._bowArrowMatRight, this._arrowUpOrtho, this._bowArrowMatFwd);
      this.bowArrowGroup.quaternion.setFromRotationMatrix(this._arrowBasisMat);

      // Compute exact 3D camera-space bowstring nock point directly from bowRig world matrix
      this.leftHand.armRoot.updateMatrixWorld(true);
      this.bowRig.updateWorldMatrix(true, false);
      this._nockWorldPos.copy(this._bowNockLocal).applyMatrix4(this.bowRig.matrixWorld);

      // Smooth 2-handed Archery IK: right hand rises up & inward from resting pose to pinch taut bowstring & arrow nock!
      const drawEngage = THREE.MathUtils.smoothstep(d, 0.02, 0.20);
      const ikLock = THREE.MathUtils.smoothstep(d, 0.10, 0.28);

      const ikRotX = THREE.MathUtils.lerp(-0.35, 0.26, drawEngage);
      const ikRotY = THREE.MathUtils.lerp(0.13, 0.58, drawEngage);
      const ikRotZ = THREE.MathUtils.lerp(-0.14, -0.12, drawEngage);

      this._rightTargetEuler.set(ikRotX, ikRotY, ikRotZ);
      this._rightTargetQuat.setFromEuler(this._rightTargetEuler);
      this._rightPinchOffset.copy(this._rightPinchLocal).multiplyScalar(0.84).applyQuaternion(this._rightTargetQuat);
      this._rightIkWristPos.copy(this._nockWorldPos).sub(this._rightPinchOffset);

      // Spec-guided cheek/chest archery trajectory smoothly merging into exact 3D nock IK lock
      const archeryWristX = THREE.MathUtils.lerp(0.165, 0.090, d);
      const archeryWristY = THREE.MathUtils.lerp(-0.185, -0.078, d);
      const archeryWristZ = THREE.MathUtils.lerp(-0.440, -0.305, d);

      const riseX = THREE.MathUtils.lerp(0.270, archeryWristX, drawEngage);
      const riseY = THREE.MathUtils.lerp(-0.290, archeryWristY, drawEngage);
      const riseZ = THREE.MathUtils.lerp(-0.455, archeryWristZ, drawEngage);

      rX = THREE.MathUtils.lerp(riseX, this._rightIkWristPos.x, ikLock);
      rY = THREE.MathUtils.lerp(riseY, this._rightIkWristPos.y, ikLock);
      rZ = THREE.MathUtils.lerp(riseZ, this._rightIkWristPos.z, ikLock);
      rRotX = ikRotX;
      rRotY = ikRotY;
      rRotZ = ikRotZ;
    } else if (this.equipped === 'torch') {
      // Pine-Resin Torch held steadily in right foreground; left hand rests lowered in natural relaxed corner pose
      leftVisible = true;
      lX = -0.288;
      lY = -0.312;
      lZ = -0.460;
      lRotX = -0.35;
      lRotY = -0.13;
      lRotZ = 0.14;

      const holdUp = atmo.isNight ? 0.040 : -0.015;
      rX = 0.265;
      rY = -0.248 + holdUp;
      rZ = -0.445;
      rRotX = -0.04;
      rRotY = 0.14;
      rRotZ = -0.08;

      if (this.swingTimer > 0) {
        const t = 1 - this.swingTimer;
        const sweep = Math.sin(t * Math.PI);
        rX -= sweep * 0.14;
        rZ -= sweep * 0.10;
        rRotX -= sweep * 0.45;
      }

      const lit = torchLit && !atmo.isUnderwater;
      this.torchFlameGroup.visible = lit;
      this.torchSparks.visible = lit;
      this.torchEmberLight.visible = lit;

      if (lit) {
        this.torchIgnitePulse = Math.min(1, this.torchIgnitePulse + dt * 3.2);
        const windFlicker = 0.78 + atmo.windSpeed * 1.35 + atmo.rainIntensity * 0.45;
        this.flameUniforms.uTime.value = elapsed;
        this.flameUniforms.uWind.value = atmo.windSpeed;

        const gust =
          Math.sin(elapsed * 16.5) * 0.13 +
          Math.cos(elapsed * 27.8) * 0.09 +
          Math.sin(elapsed * 8.2) * 0.10;
        const flameScale = (0.84 + gust * 0.22) * (atmo.rainIntensity > 0.6 ? 0.70 : 0.90);
        this.torchFlameGroup.scale.set(0.84 - gust * 0.07, flameScale, 0.84 - gust * 0.07);
        this.torchFlameOuter.rotation.y = elapsed * 3.2;
        this.torchFlameInner.rotation.y = -elapsed * 4.6;
        const emberPulse = 1.0 + Math.sin(elapsed * 18.0) * 0.10;
        this.torchEmberCore.scale.set(1.05 * emberPulse, 1.35 * emberPulse, 1.05 * emberPulse);

        const nightBoost = atmo.isNight ? 1.65 : 0.92;
        this.torchEmberLight.intensity =
          (5.2 + gust * 1.45) * nightBoost * windFlicker * this.torchIgnitePulse;

        const posAttr = this.torchSparks.geometry.attributes.position as THREE.BufferAttribute;
        for (let i = 0; i < posAttr.count; i++) {
          let sy = posAttr.getY(i) + dt * (0.36 + (i % 3) * 0.13);
          let sx =
            posAttr.getX(i) +
            (atmo.windDirX * atmo.windSpeed * 0.28 + Math.sin(elapsed * 5.2 + i) * 0.045) * dt;
          let sz = posAttr.getZ(i) + atmo.windDirZ * atmo.windSpeed * 0.28 * dt;
          if (sy > 0.86) {
            sy = 0.54;
            sx = Math.sin(i * 3.9 + elapsed * 2.2) * 0.032;
            sz = -0.042 + Math.cos(i * 3.1 + elapsed * 2.0) * 0.032;
          }
          posAttr.setXYZ(i, sx, sy, sz);
        }
        posAttr.needsUpdate = true;
      } else {
        this.torchIgnitePulse = 0;
        this.torchEmberLight.intensity = 0;
      }
    } else if (this.equipped === 'canteen') {
      leftVisible = true;
      lX = -0.288;
      lY = -0.312;
      lZ = -0.460;
      lRotX = -0.35;
      lRotY = -0.13;
      lRotZ = 0.14;

      rX = 0.252;
      rY = -0.242;
      rZ = -0.435;
      rRotX = -0.06;
      rRotY = 0.18;
      rRotZ = -0.10;

      if (this.useTimer > 0) {
        const t = 1 - this.useTimer;
        const drinkArc = Math.sin(t * Math.PI);
        rX -= drinkArc * 0.20;
        rY += drinkArc * 0.17;
        rZ += drinkArc * 0.09;
        rRotX -= drinkArc * 0.78;
        rRotZ += drinkArc * 0.66;
      }
    } else {
      // =======================================================================
      // EMPTY-HANDED RELAXED NATURAL ALPINE RESTING POSE
      // Lowered gracefully forward into bottom corners (<=8–10% height), palms pitched
      // downward (-0.35) & rolled inward (∓0.14), dark waxed wool sleeves &
      // stitched leather glove backs clearly visible — ZERO upright toast-fork fingers!
      // =======================================================================
      leftVisible = true;
      rX = 0.270;
      rY = -0.290;
      rZ = -0.455;
      rRotX = -0.35;
      rRotY = 0.13;
      rRotZ = -0.14;

      lX = -0.282;
      lY = -0.302;
      lZ = -0.460;
      lRotX = -0.35;
      lRotY = -0.13;
      lRotZ = 0.14;

      // Campfire gentle warmth lift when standing right beside a fire
      if (this.smoothFireProx > 0.05) {
        const warmLift = this.smoothFireProx * 0.022;
        rY += warmLift;
        lY += warmLift;
        rRotX -= warmLift * 1.4;
        lRotX -= warmLift * 1.4;
      }

      if (this.swingTimer > 0) {
        const t = 1 - this.swingTimer;
        let punchCurve: number;
        if (t < 0.26) {
          punchCurve = -Math.sin((t / 0.26) * Math.PI * 0.5);
        } else if (t < 0.58) {
          const p = (t - 0.26) / 0.32;
          punchCurve = -1.0 + (1 - Math.pow(1 - p, 2.3)) * 2.45;
        } else {
          const p = (t - 0.58) / 0.42;
          punchCurve = 1.45 * (1 - p) * (1 - p);
        }
        rX -= punchCurve * 0.16;
        rY += Math.abs(punchCurve) * 0.15 - punchCurve * 0.05;
        rZ -= punchCurve * 0.20;
        rRotX -= punchCurve * 0.58;
        rRotY += punchCurve * 0.22;
      }

      if (this.useTimer > 0) {
        // Forage / gather reach smoothly lifts gloved right hand into lower view
        const reach = Math.sin((1 - this.useTimer) * Math.PI);
        rX -= reach * 0.14;
        rY += reach * 0.19;
        rZ -= reach * 0.16;
        rRotX += reach * 0.26;
        rRotY += reach * 0.16;
      }
    }

    if (this.placeTimer > 0) {
      leftVisible = true;
      const push = Math.sin((1 - this.placeTimer) * Math.PI);
      rX -= push * 0.13;
      rY += push * 0.20;
      rZ -= push * 0.15;
      lX += push * 0.13;
      lY += push * 0.20;
      lZ -= push * 0.15;
    }

    if (this.impactKick > 0) {
      rZ += this.impactKick * 0.036;
      rY -= this.impactKick * 0.022;
      rRotX -= this.impactKick * 0.24;
      rRotZ += this.impactKick * 0.14;
    }

    // Sprint tuck (lowered further during full sprint; suppressed when drawing bow!)
    const isBowDrawing = this.equipped === 'bow' && bowDrawAmt > 0.04;
    const sprintTuck = player.sprinting && !isBowDrawing ? speedNorm * 0.055 : 0;

    // Apply final arm transforms cleanly (with bow-draw IK clamp relief & full NaN safety!)
    const rMaxY = isBowDrawing ? -0.035 : -0.06;
    const rMaxZ = isBowDrawing ? -0.20 : -0.26;
    const safeRX = Number.isFinite(rX) ? rX : 0.27;
    const safeRY = Number.isFinite(rY) ? rY : -0.29;
    const safeRZ = Number.isFinite(rZ) ? rZ : -0.455;
    const safeRRX = Number.isFinite(rRotX) ? rRotX : -0.35;
    const safeRRY = Number.isFinite(rRotY) ? rRotY : 0.13;
    const safeRRZ = Number.isFinite(rRotZ) ? rRotZ : -0.14;

    this.rightHand.armRoot.position.set(
      safeRX + (isBowDrawing ? 0 : bobX) + breathX - (isBowDrawing ? 0 : leanOffset) + joltX,
      Math.min(rMaxY, safeRY + bobY + breathY + equipDrop - landDip - sprintTuck + joltY),
      Math.min(rMaxZ, safeRZ)
    );
    this.rightHand.armRoot.rotation.set(
      safeRRX + Math.sin(phase) * 0.022 * bobAmp * (isBowDrawing ? 0.15 : 1.0),
      safeRRY,
      safeRRZ - bobX * 1.2
    );

    this.leftHand.armRoot.visible = leftVisible;
    if (leftVisible && !isBowDrawing) {
      const lBobSign = -1;
      const safeLX = Number.isFinite(lX) ? lX : -0.28;
      const safeLY = Number.isFinite(lY) ? lY : -0.30;
      const safeLZ = Number.isFinite(lZ) ? lZ : -0.46;
      this.leftHand.armRoot.position.set(
        safeLX + bobX * lBobSign + breathX,
        Math.min(-0.06, safeLY + bobY + breathY + equipDrop - landDip - sprintTuck),
        Math.min(-0.28, safeLZ)
      );
      this.leftHand.armRoot.rotation.set(
        lRotX - Math.sin(phase) * 0.022 * bobAmp,
        lRotY,
        lRotZ - bobX * 1.2
      );
    }

    // Update dedicated Layer 1 lighting palette for time of day, weather & campfire proximity
    this.updateLayer1Lighting(dt, elapsed, atmo, torchLit, effectiveFireProx);
  }

  public dispose(): void {
    for (const tex of this.ownedFallbackTextures) {
      tex.dispose();
    }
    this.ownedFallbackTextures.length = 0;
    const disposedMats = new Set<THREE.Material>();
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
        obj.geometry?.dispose();
        if (Array.isArray(obj.material)) {
          for (const m of obj.material) disposedMats.add(m);
        } else if (obj.material) {
          disposedMats.add(obj.material);
        }
      }
    });
    for (const m of disposedMats) {
      m.dispose();
    }
  }
}
