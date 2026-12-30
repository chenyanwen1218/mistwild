import * as THREE from 'three';
import type { LoadedAssets, PbrTextureSet } from '../assets/TextureLibrary';
import {
  AtmosphereState,
  PlayerTransform,
  ToolSlot,
} from '../types/game';

export const FIRST_PERSON_LAYER = 1;

// ============================================================================
// Geometry & Texture Helpers (Zero NaN, Proper UVs & uv1 for aoMap)
// ============================================================================

function ensureUv1(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!geometry.getAttribute('uv')) return geometry;
  if (!geometry.getAttribute('uv1')) {
    geometry.setAttribute('uv1', geometry.getAttribute('uv'));
  }
  return geometry;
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

// Warm bright natural saddle-leather fallback (NO dark black-brown mud!)
function createWarmLeatherFallback(): THREE.CanvasTexture {
  const size = 256;
  let seed = 6137;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  return createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = '#b48764';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 720; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const r = 1.5 + rand() * 4.5;
        ctx.fillStyle =
          rand() > 0.5 ? 'rgba(135,92,60,0.22)' : 'rgba(222,186,150,0.20)';
        ctx.fillRect(x, y, r, r);
      }
    },
    true
  );
}

// Rugged alpine expedition wool/waxed canvas cloth fallback
function createAlpineClothFallback(baseHex: string, weaveHex: string): THREE.CanvasTexture {
  const size = 256;
  return createProceduralTexture(
    size,
    (ctx) => {
      ctx.fillStyle = baseHex;
      ctx.fillRect(0, 0, size, size);
      for (let y = 0; y < size; y += 4) {
        ctx.fillStyle = y % 8 === 0 ? weaveHex : 'rgba(255,255,255,0.05)';
        ctx.fillRect(0, y, size, 2);
      }
      for (let x = 0; x < size; x += 4) {
        ctx.fillStyle = x % 8 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(45,38,28,0.10)';
        ctx.fillRect(x, 0, 2, size);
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
      ctx.fillStyle = '#b88a5e';
      ctx.fillRect(0, 0, size, size);
      for (let y = 0; y < size; y++) {
        const wave = Math.sin(y * 0.14) * 8 + Math.sin(y * 0.045) * 13;
        const shade = 0.84 + Math.sin((y + wave) * 0.25) * 0.14 + (rand() - 0.5) * 0.1;
        const r = Math.min(255, Math.floor(192 * shade));
        const g = Math.min(255, Math.floor(144 * shade));
        const b = Math.min(255, Math.floor(98 * shade));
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
        ctx.fillStyle = `rgb(${v},${v},${v})`;
        ctx.fillRect(0, y, size, 2);
      }
    },
    false
  );

  return { albedo, bump };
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
      ctx.fillStyle = '#5e6874';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 65; i++) {
        const cx = rand() * size;
        const cy = rand() * size;
        const r = 14 + rand() * 36;
        const tone = 72 + Math.floor(rand() * 54);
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
        ctx.strokeStyle = `rgba(195,208,222,${0.22 + rand() * 0.22})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    },
    true
  );
}

/**
 * Sculpted anatomical palm & back-of-hand BufferGeometry (super-ellipsoidal tapered shape
 * with wrist transition, metacarpal knuckle arch, cupped palm & thenar thumb muscle pad).
 */
function createSculptedPalmGeometry(dir: number): THREE.BufferGeometry {
  const geo = new THREE.SphereGeometry(1, 20, 14);
  const pos = geo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < pos.count; i++) {
    // Unit sphere coordinates: sx in [-1,1], sy in [-1,1], sz in [-1,1]
    const sx = pos.getX(i);
    const sy = pos.getY(i);
    const sz = pos.getZ(i);

    // Map sz in [-1, 1] -> wrist (+Z, sz=+1) to knuckles (-Z, sz=-1)
    const tWristToKnuckle = (1.0 - sz) * 0.5; // 0 at wrist, 1 at knuckles

    // Natural hand width: slender wrist (0.031) widening across metacarpals (0.043) then gently rounding
    const widthProfile =
      0.031 +
      Math.sin(Math.pow(tWristToKnuckle, 0.72) * Math.PI * 0.85) * 0.015 -
      Math.pow(tWristToKnuckle, 3) * 0.006;
    // Natural hand thickness: slim wrist (0.024), fuller arched back-of-hand & cupped palm (0.030)
    const thickProfile =
      0.021 +
      Math.sin(tWristToKnuckle * Math.PI) * 0.009;

    let x = sx * widthProfile;
    let y = sy * thickProfile;
    let z = -0.024 + sz * 0.056; // spans z in [-0.080, +0.032]

    // Cup palm slightly underneath (sy < 0) and gently arch dorsal knuckles (sy > 0)
    if (sy < 0) {
      y += (-sy) * 0.0045 * Math.sin(tWristToKnuckle * Math.PI);
    } else {
      // Subtle knuckle ridge fullness across distal metacarpals
      const knuckleBulge = Math.exp(-Math.pow((tWristToKnuckle - 0.80) * 3.8, 2));
      y += knuckleBulge * 0.0045 * (1.0 - sx * sx * 0.45);
    }

    // Thenar muscle pad bulge on inner-thumb side (sx * (-dir) > 0)
    const thumbSide = -sx * dir;
    const thenar = Math.max(0, thumbSide) * Math.exp(-Math.pow((tWristToKnuckle - 0.34) * 3.2, 2));
    x -= dir * thenar * 0.009;
    y -= thenar * 0.003;

    // Gentle natural lateral curve across knuckles (pinky side slightly recessed vs index/middle)
    const pinkySide = sx * dir;
    z += pinkySide * 0.007 * Math.pow(tWristToKnuckle, 1.4);

    pos.setXYZ(i, x, y, z);
  }

  pos.needsUpdate = true;
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

/**
 * Contoured alpine expedition coat sleeve (swept organic forearm tube with subtle fabric folds).
 */
function createSculptedSleeveGeometry(dir: number): THREE.BufferGeometry {
  const radialSegs = 18;
  const lengthSegs = 14;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iy = 0; iy <= lengthSegs; iy++) {
    const v = iy / lengthSegs; // 0 at elbow/back (z=+0.34), 1 at wrist (z=+0.03)
    const z = THREE.MathUtils.lerp(0.34, 0.035, v);
    // Natural forearm silhouette tapering toward wrist + soft wool fabric gathers
    const baseR = THREE.MathUtils.lerp(0.072, 0.047, Math.pow(v, 0.82));
    // Subtle organic cloth ripples / folds near wrist bend
    const fold =
      Math.sin(v * Math.PI * 5.2) * 0.0028 * (1.0 - v * 0.45) +
      Math.cos(v * Math.PI * 2.1) * 0.0022;

    // Arm curves gently down & outward toward bottom screen corner
    const centerX = dir * (0.015 + (1.0 - v) * 0.068);
    const centerY = -0.015 - (1.0 - v) * 0.072;

    for (let ix = 0; ix <= radialSegs; ix++) {
      const u = ix / radialSegs;
      const ang = u * Math.PI * 2;
      // Slightly elliptical cross-section (broader across forearm than deep)
      const rx = baseR * 1.07 + fold;
      const ry = baseR * 0.92 + fold;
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
 * Ergonomic tapered hand-carved wooden haft (ash/hickory) for the flint handaxe.
 */
function createCarvedHaftGeometry(): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, -0.155, 0.036), // Rounded butt pommel
    new THREE.Vector3(0.002, -0.065, 0.014), // Lower grip belly
    new THREE.Vector3(-0.002, 0.035, -0.006), // Slender ergonomic grip waist
    new THREE.Vector3(0, 0.135, -0.034), // Upper neck flare
    new THREE.Vector3(0, 0.225, -0.062), // Carved head eye
  ]);

  const tubularSegs = 22;
  const radialSegs = 10;
  const frames = curve.computeFrenetFrames(tubularSegs, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= tubularSegs; i++) {
    const t = i / tubularSegs;
    const p = curve.getPointAt(t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    // Natural ergonomic contour: swelled pommel -> slender waist -> sturdy head eye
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
      // Slight hand-carved organic irregularity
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
 * Includes separate geometry for the sharp pale chipped cutting bevel!
 */
function createKnappedFlintBladeGeometries(): {
  body: THREE.BufferGeometry;
  bevel: THREE.BufferGeometry;
} {
  // Profile outline in local XY (x: 0=haft socket -> +0.145=sharp cutting edge, y: -0.065..+0.068 height)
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

    // 4 concentric rings per face (front +Z and back -Z) + sharp perimeter seam -> authentic knapped flake ridge!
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
        // Subtle organic conchoidal flake undulation
        const flake = 1.0 + Math.sin(i * 2.1 + r * 1.7) * 0.09;
        const x = cx + (px - cx) * rs.s * scaleInner;
        const y = cy + (py - cy) * rs.s * scaleInner;
        const xNorm = THREE.MathUtils.clamp((x + 0.02) / 0.17, 0, 1);
        const z = rs.zSign * thickFn(xNorm) * rs.tMult * flake;
        positions.push(x, y, z);
        uvs.push((x + 0.03) * 5.2, (y + 0.07) * 6.5);
      }
    }

    // Center front & back hub vertices
    const hubFrontIdx = positions.length / 3;
    positions.push(cx, cy, thickFn(0.45) * 1.04);
    uvs.push((cx + 0.03) * 5.2, (cy + 0.07) * 6.5);

    const hubBackIdx = positions.length / 3;
    positions.push(cx, cy, -thickFn(0.45) * 1.04);
    uvs.push((cx + 0.03) * 5.2, (cy + 0.07) * 6.5);

    const indices: number[] = [];
    // Front fan (hub -> ring 0)
    for (let i = 0; i < n; i++) {
      const next = (i + 1) % n;
      indices.push(hubFrontIdx, next, i);
    }
    // Connect consecutive rings
    for (let r = 0; r < ringSpecs.length - 1; r++) {
      const baseA = r * n;
      const baseB = (r + 1) * n;
      for (let i = 0; i < n; i++) {
        const next = (i + 1) % n;
        const a0 = baseA + i;
        const a1 = baseA + next;
        const b0 = baseB + i;
        const b1 = baseB + next;
        indices.push(a0, a1, b0);
        indices.push(a1, b1, b0);
      }
    }
    // Back fan (ring 6 -> hub)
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

  // Main flint body tapers sharply toward the cutting edge (xNorm -> 1)
  const body = buildBiConvexStone(
    outerPts,
    (xNorm) => THREE.MathUtils.lerp(0.022, 0.005, Math.pow(xNorm, 1.45)),
    0.94
  );

  // Crisp pale chipped cutting edge crescent bevel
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
 * Sculpted flat-tapered laminated recurve bow limb BufferGeometry.
 */
function createRecurveLimbGeometry(signY: number): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0, signY * 0.14, -0.018),
    new THREE.Vector3(0, signY * 0.30, -0.048),
    new THREE.Vector3(0, signY * 0.44, -0.018),
    new THREE.Vector3(0, signY * 0.50,  0.036), // Classic graceful recurve forward flick!
  ]);

  const segs = 18;
  const frames = curve.computeFrenetFrames(segs, false);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Rectangular laminated cross-section (wider across X, thin laminated Z thickness)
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
    // Laminated limb width tapers smoothly toward recurve horn nock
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

/**
 * Curved aerodynamic goose-feather arrow fletching vane.
 */
function createFeatherVaneGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.quadraticCurveTo(0.014, 0.012, 0.018, 0.045);
  shape.lineTo(0.015, 0.068);
  shape.lineTo(0.017, 0.080);
  shape.quadraticCurveTo(0.009, 0.088, 0.002, 0.085);
  shape.lineTo(0, 0);
  const geo = new THREE.ShapeGeometry(shape, 8);
  // Gentle aerodynamic arch along vane width
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = Math.sin((x / 0.02) * Math.PI) * 0.0025;
    // Reorient so shaft runs along Z, feather radiates along Y
    pos.setXYZ(i, z, x, y);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  ensureUv1(geo);
  return geo;
}

/**
 * Updates a 3D braided cord cylinder mesh to span cleanly between two 3D points in parent space.
 */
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

// ============================================================================
// Articulated Finger Structure
// ============================================================================

interface ArticulatedFinger {
  root: THREE.Group;
  midJoint: THREE.Group;
  tipJoint: THREE.Group;
  baseCurlX: number;
  baseSpreadZ: number;
  isThumb: boolean;
}

// ============================================================================
// FirstPersonTools — Alyx-Grade Expedition Hands & Sculpted Wilderness Tools
// ============================================================================

export class FirstPersonTools {
  public readonly group: THREE.Group;

  private equipped: ToolSlot = 'hands';
  private equipBlend = 1.0;
  private bowDraw = 0.0;
  private smoothBowDraw = 0.0;
  private arrowCount = 4;
  private fireProximity = 0.0;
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
  private handCurlR = 0.25;
  private handCurlL = 0.25;

  // Articulated root rigs
  private rightArmRig = new THREE.Group();
  private leftArmRig = new THREE.Group();
  private rightHandModel = new THREE.Group();
  private leftHandModel = new THREE.Group();

  // Sculpted fingers for natural resting vs gripping pose transitions
  private rightFingers: ArticulatedFinger[] = [];
  private leftFingers: ArticulatedFinger[] = [];

  // Individual tool models attached to hand sockets
  private axeRig = new THREE.Group();
  private bowRig = new THREE.Group();
  private bowUpperLimb: THREE.Mesh;
  private bowLowerLimb: THREE.Mesh;
  private bowUpperNock: THREE.Mesh;
  private bowLowerNock: THREE.Mesh;
  private bowStringUpperMesh: THREE.Mesh;
  private bowStringLowerMesh: THREE.Mesh;
  private bowNockBead: THREE.Mesh;
  private bowArrowGroup = new THREE.Group();

  private torchRig = new THREE.Group();
  private torchFlameGroup = new THREE.Group();
  private torchFlameOuter: THREE.Mesh;
  private torchFlameInner: THREE.Mesh;
  private torchFlameSide: THREE.Mesh;
  private torchEmberCore: THREE.Mesh;
  private torchEmberLight: THREE.PointLight;
  private torchSparks: THREE.Points;

  private canteenRig = new THREE.Group();

  // Dedicated Layer 1 lighting (ZERO world lighting pollution!)
  private fpKeyLight: THREE.DirectionalLight;
  private fpRimLight: THREE.PointLight;
  private fpHemiLight: THREE.HemisphereLight;

  // Rich PBR materials (upgraded seamlessly to assets.tools + assets.wood in init(assets)!)
  private sleeveMat: THREE.MeshStandardMaterial;
  private woolCuffMat: THREE.MeshStandardMaterial;
  private gloveLeatherMat: THREE.MeshStandardMaterial;
  private knuckleGuardMat: THREE.MeshStandardMaterial;
  private stitchMat: THREE.MeshStandardMaterial;
  private skinMat: THREE.MeshStandardMaterial;
  private woodHaftMat: THREE.MeshStandardMaterial;
  private bowLaminateMat: THREE.MeshStandardMaterial;
  private charredWoodMat: THREE.MeshStandardMaterial;
  private flintBladeMat: THREE.MeshStandardMaterial;
  private flintBevelMat: THREE.MeshStandardMaterial;
  private ironAccentMat: THREE.MeshStandardMaterial;
  private rawhideLashingMat: THREE.MeshStandardMaterial;
  private hempCordMat: THREE.MeshStandardMaterial;
  private hornNockMat: THREE.MeshStandardMaterial;
  private fletchingMat: THREE.MeshStandardMaterial;
  private corkMat: THREE.MeshStandardMaterial;
  private pitchClothMat: THREE.MeshStandardMaterial;

  // Fallback textures owned by FirstPersonTools (disposed when real PBR assets arrive)
  private ownedFallbackTextures: THREE.Texture[] = [];

  private flameUniforms: {
    uTime: { value: number };
    uWind: { value: number };
  };
  private torchSparkPositions: Float32Array;

  // Reusable scratch vectors (ZERO per-frame GC)
  private readonly _upperNockLocal = new THREE.Vector3();
  private readonly _lowerNockLocal = new THREE.Vector3();

  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'FirstPersonTools';
    this.group.layers.set(FIRST_PERSON_LAYER);

    // Build bright, warm, natural alpine PBR materials (NO dark double-multiplication bug!)
    const woodTex = createHoneyWoodFallback();
    const flintTex = createKnappedFlintFallback();
    const coatCanvasTex = createAlpineClothFallback('#6e7868', '#596354');
    const woolCuffTex = createAlpineClothFallback('#c8bfb0', '#b1a796');
    const leatherTex = createWarmLeatherFallback();
    this.ownedFallbackTextures.push(
      woodTex.albedo,
      woodTex.bump,
      flintTex,
      coatCanvasTex,
      woolCuffTex,
      leatherTex
    );

    // 1. Expedition coat sleeve — warm alpine waxed wool/canvas (DoubleSide so turned cuff lip never clips)
    this.sleeveMat = new THREE.MeshStandardMaterial({
      map: coatCanvasTex,
      color: new THREE.Color(0xe4e6de), // Bright warm tint over PBR cloth!
      roughness: 0.94,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    // 2. Ribbed wool inner storm cuff — natural oatmeal-cream expedition knit
    this.woolCuffMat = new THREE.MeshStandardMaterial({
      map: woolCuffTex,
      color: new THREE.Color(0xeae3d6),
      roughness: 0.96,
      metalness: 0.0,
    });

    // 3. Sculpted gloved hand leather — bright natural warm cognac-tan over real PBR leather!
    this.gloveLeatherMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      color: new THREE.Color(0xd8c2aa), // Spec tint — fixes black double-mult bug!
      roughness: 0.78,
      metalness: 0.02,
    });

    // 4. Burnished saddle leather knuckle guard, wrist cinch & straps
    this.knuckleGuardMat = new THREE.MeshStandardMaterial({
      map: leatherTex,
      color: new THREE.Color(0xc29a72), // Spec tint — rich natural warm saddle leather!
      roughness: 0.68,
      metalness: 0.03,
    });

    // 5. Waxed linen saddle stitching & cuff piping
    this.stitchMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd9d2c5), // Spec tint — crisp warm linen stitch!
      roughness: 0.90,
      metalness: 0.0,
    });

    // 6. Exposed weathered alpine fingertips (fingerless expedition gloves)
    this.skinMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd9b296),
      roughness: 0.72,
      metalness: 0.0,
    });

    // 7. Hand-carved hardwood haft & arrow cedar shaft
    this.woodHaftMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.012,
      color: new THREE.Color(0xe4c8a4),
      roughness: 0.76,
      metalness: 0.0,
    });

    // 8. Laminated yew/ash recurve bow limbs (hand-rubbed beeswax sheen)
    this.bowLaminateMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.008,
      color: new THREE.Color(0xdcb284),
      roughness: 0.56,
      metalness: 0.02,
    });

    // 9. Charred knotted pine torch wood
    this.charredWoodMat = new THREE.MeshStandardMaterial({
      map: woodTex.albedo,
      bumpMap: woodTex.bump,
      bumpScale: 0.016,
      color: new THREE.Color(0x9a7d66),
      roughness: 0.92,
      metalness: 0.0,
    });

    // 10. Knapped dark alpine flint wedge blade (cool glossy-slate sheen)
    this.flintBladeMat = new THREE.MeshStandardMaterial({
      map: flintTex,
      color: new THREE.Color(0xd4dce6),
      roughness: 0.34,
      metalness: 0.14,
    });

    // 11. Sharp pale chipped flint cutting bevel (catches crisp edge gleam!)
    this.flintBevelMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xaab6c4),
      roughness: 0.20,
      metalness: 0.18,
    });

    // 12. Forged bronze/iron buckle & rivet hardware
    this.ironAccentMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd8c2aa),
      roughness: 0.42,
      metalness: 0.72,
    });

    // 13. Braided rawhide / sinew lashing cord
    this.rawhideLashingMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xd6bc96),
      roughness: 0.86,
      metalness: 0.0,
    });

    // 14. Thick braided 3D hemp bowstring & canteen harness cord
    this.hempCordMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe2d8c2),
      roughness: 0.88,
      metalness: 0.0,
    });

    // 15. Carved mountain-goat horn bow nocks
    this.hornNockMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xc8a88a),
      roughness: 0.38,
      metalness: 0.06,
    });

    // 16. Alpine goose-feather arrow fletching
    this.fletchingMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xe4dfd2),
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });

    // 17. Natural carved cork stopper on canteen
    this.corkMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0xcfa97c),
      roughness: 0.94,
      metalness: 0.0,
    });

    // 18. Pitch-resin soaked linen wrap on pine torch
    this.pitchClothMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x5c4636),
      roughness: 0.95,
      metalness: 0.0,
    });

    // Assemble anatomically sculpted right & left alpine expedition sleeves + gloved hands
    this.buildExpeditionArm(this.rightHandModel, true, this.rightFingers);
    this.buildExpeditionArm(this.leftHandModel, false, this.leftFingers);
    this.rightArmRig.add(this.rightHandModel);
    this.leftArmRig.add(this.leftHandModel);
    this.group.add(this.rightArmRig, this.leftArmRig);

    // 1. Sculpted Knapped Flint Handaxe
    this.buildHandaxe();

    // 2. Sculpted Recurve Hunting Bow + thick 3D braided hemp bowstring + realistic arrow
    const bowParts = this.buildHuntingBow();
    this.bowUpperLimb = bowParts.upperLimb;
    this.bowLowerLimb = bowParts.lowerLimb;
    this.bowUpperNock = bowParts.upperNock;
    this.bowLowerNock = bowParts.lowerNock;
    this.bowStringUpperMesh = bowParts.stringUpperMesh;
    this.bowStringLowerMesh = bowParts.stringLowerMesh;
    this.bowNockBead = bowParts.nockBead;

    // 3. Charred Pine-Resin Torch + volumetric GLSL flame + embers + flickering PointLight
    const torchParts = this.buildPineResinTorch();
    this.torchFlameOuter = torchParts.flameOuter;
    this.torchFlameInner = torchParts.flameInner;
    this.torchFlameSide = torchParts.flameSide;
    this.torchEmberCore = torchParts.emberCore;
    this.torchEmberLight = torchParts.light;
    this.torchSparks = torchParts.sparks;
    this.torchSparkPositions = new Float32Array(
      this.torchSparks.geometry.attributes.position.array as Float32Array
    );
    this.flameUniforms = torchParts.flameUniforms;

    // 4. Stitched Leather-Wrapped Expedition Canteen
    this.buildCanteen();

    // Attach tools to their respective hand sockets (bow in left hand; axe/torch/canteen in right!)
    this.rightHandModel.add(this.axeRig, this.torchRig, this.canteenRig);
    this.leftHandModel.add(this.bowRig);

    // Crisp, authentic human-scale first-person proportion (never giant toy fists!)
    this.rightArmRig.scale.setScalar(0.84);
    this.leftArmRig.scale.setScalar(0.84);

    // =========================================================================
    // Dedicated Layer 1 Lighting (ZERO world lighting pollution!)
    // Attached strictly on Layer 1; PostProcessPipeline renders Layer 0 (world)
    // and Layer 1 (first-person tools) separately so these lights NEVER touch
    // world terrain, trees, grass, or night lighting!
    // =========================================================================
    this.fpKeyLight = new THREE.DirectionalLight(0xfff2e2, 1.85);
    this.fpKeyLight.name = 'FirstPersonKeyLight';
    this.fpKeyLight.position.set(0.48, 0.92, 0.35);
    this.fpKeyLight.target.position.set(0.0, -0.26, -0.52);
    this.fpKeyLight.layers.set(FIRST_PERSON_LAYER);
    this.fpKeyLight.target.layers.set(FIRST_PERSON_LAYER);
    this.fpKeyLight.castShadow = false;

    this.fpRimLight = new THREE.PointLight(0xaecae8, 0.85, 2.4, 1.4);
    this.fpRimLight.name = 'FirstPersonRimLight';
    this.fpRimLight.position.set(-0.45, 0.25, -0.82);
    this.fpRimLight.layers.set(FIRST_PERSON_LAYER);
    this.fpRimLight.castShadow = false;

    this.fpHemiLight = new THREE.HemisphereLight(0xd8e8f8, 0x7a624e, 0.78);
    this.fpHemiLight.name = 'FirstPersonHemiLight';
    this.fpHemiLight.layers.set(FIRST_PERSON_LAYER);

    this.group.add(
      this.fpKeyLight,
      this.fpKeyLight.target,
      this.fpRimLight,
      this.fpHemiLight
    );

    // Place every mesh/light in group on Layer 1 (except torchEmberLight which also lights dark woods on Layer 0 when lit!)
    markLayer1(this.group, false);
    this.torchEmberLight.layers.set(0);
    this.torchEmberLight.layers.enable(FIRST_PERSON_LAYER);

    this.applyToolVisibility('hands');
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
        mat.aoMapIntensity = 0.85;
      } else {
        mat.aoMap = null;
      }
      // Bright warm natural tint over genuine PBR albedo (NEVER dark double-multiplication!)
      mat.color.setHex(tintHex);
      mat.bumpMap = null;
      mat.needsUpdate = true;
    };

    // Coat sleeve -> rugged alpine waxed wool/canvas PBR
    applyPbr(this.sleeveMat, assets.tools?.cloth, 0xe2e5dc, 0.92, true);
    // Ribbed wool cuff -> warm bright natural oatmeal-cream wool PBR
    applyPbr(this.woolCuffMat, assets.tools?.cloth, 0xe8e0d2, 1.15, true);
    // Gloved hands -> bright warm natural cognac-tan over genuine 512px leather PBR!
    applyPbr(this.gloveLeatherMat, assets.tools?.leather, 0xe8d3bc, 1.05, true);
    // Stitched knuckle guard & wrist strap -> warm burnished saddle leather PBR!
    applyPbr(this.knuckleGuardMat, assets.tools?.leather, 0xc69d74, 1.25, true);
    // Rawhide lashings -> pale natural buckskin over leather normal/roughness
    if (assets.tools?.leather) {
      this.rawhideLashingMat.normalMap = assets.tools.leather.normal;
      this.rawhideLashingMat.normalScale = new THREE.Vector2(0.9, 0.9);
      this.rawhideLashingMat.roughnessMap = assets.tools.leather.roughness;
      this.rawhideLashingMat.color.setHex(0xd9c29c);
      this.rawhideLashingMat.needsUpdate = true;
    }
    // Wooden handaxe haft & arrow shaft -> genuine 1K Poly Haven rough_wood PBR!
    applyPbr(this.woodHaftMat, assets.wood, 0xe6cca8, 1.15, true);
    // Laminated recurve bow limbs -> warm polished yew/ash over wood PBR!
    applyPbr(this.bowLaminateMat, assets.wood, 0xdcb282, 0.95, true);
    // Charred pine torch staff -> weathered dark pine over wood PBR
    applyPbr(this.charredWoodMat, assets.wood, 0x967a64, 1.35, true);
    // Knapped dark alpine flint blade -> 512px knapped flint PBR!
    applyPbr(this.flintBladeMat, assets.tools?.flint, 0xd8e0ea, 1.45, true);
    // Sharp pale chipped cutting bevel -> crisp flint normal/roughness + pale chipped sheen
    if (assets.tools?.flint) {
      this.flintBevelMat.normalMap = assets.tools.flint.normal;
      this.flintBevelMat.normalScale = new THREE.Vector2(1.1, 1.1);
      this.flintBevelMat.roughnessMap = assets.tools.flint.roughness;
      this.flintBevelMat.color.setHex(0xb4c0ce);
      this.flintBevelMat.needsUpdate = true;
      this.hornNockMat.normalMap = assets.tools.flint.normal;
      this.hornNockMat.normalScale = new THREE.Vector2(0.55, 0.55);
      this.hornNockMat.needsUpdate = true;
    }
    // Forged wrist buckle & rivets -> 512px forged iron PBR!
    applyPbr(this.ironAccentMat, assets.tools?.iron, 0xdcc8b0, 0.85, true);
    // Bark cork stopper -> wood normal/roughness with pale warm cork tint
    if (assets.wood) {
      this.corkMat.normalMap = assets.wood.normal;
      this.corkMat.normalScale = new THREE.Vector2(1.2, 1.2);
      this.corkMat.roughnessMap = assets.wood.roughness;
      this.corkMat.color.setHex(0xd4ae80);
      this.corkMat.needsUpdate = true;
    }
    // Resin-soaked torch cloth head -> cloth PBR darkened by pine tar
    if (assets.tools?.cloth) {
      this.pitchClothMat.normalMap = assets.tools.cloth.normal;
      this.pitchClothMat.normalScale = new THREE.Vector2(1.3, 1.3);
      this.pitchClothMat.color.setHex(0x4f3b2d);
      this.pitchClothMat.needsUpdate = true;
    }

    // Dispose temporary fallback canvas textures cleanly now that real 512px/1K PBR is bound
    for (const tex of this.ownedFallbackTextures) {
      tex.dispose();
    }
    this.ownedFallbackTextures.length = 0;
  }

  private applyToolVisibility(slot: ToolSlot): void {
    this.axeRig.visible = slot === 'axe';
    this.bowRig.visible = slot === 'bow';
    this.torchRig.visible = slot === 'torch';
    this.canteenRig.visible = slot === 'canteen';
    const torchActive = slot === 'torch' && this.torchFlameGroup.visible;
    this.torchEmberLight.visible = torchActive;
  }

  /**
   * Builds an anatomically sculpted alpine expedition arm & leather-gloved hand:
   * - Contoured wool/canvas coat sleeve with turned-back cuff & saddle stitching
   * - Ribbed knit wool inner storm cuff + leather wrist strap with forged buckle
   * - Smooth sculpted anatomical palm, stitched contoured knuckle guard,
   *   4 articulated curved fingers + opposing thumb (ZERO blocky LEGO boxes!)
   */
  private buildExpeditionArm(
    target: THREE.Group,
    isRight: boolean,
    fingersOut: ArticulatedFinger[]
  ): void {
    const dir = isRight ? 1 : -1;

    // 1. Contoured expedition wool/canvas coat sleeve
    const sleeveGeo = createSculptedSleeveGeometry(dir);
    const sleeve = new THREE.Mesh(sleeveGeo, this.sleeveMat);
    target.add(sleeve);

    // Turned-back storm cuff collar around wrist transition
    const stormCuffMat = this.sleeveMat;
    const stormCuff = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.054, 0.062, 0.068, 18, 1, true)),
      stormCuffMat
    );
    stormCuff.position.set(dir * 0.012, -0.008, 0.052);
    stormCuff.rotation.x = Math.PI * 0.46;
    stormCuff.rotation.z = dir * 0.22;
    target.add(stormCuff);

    // Waxed linen cuff piping trim
    const cuffTrim = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.053, 0.0042, 8, 20)),
      this.stitchMat
    );
    cuffTrim.position.set(dir * 0.007, -0.001, 0.022);
    cuffTrim.rotation.set(0.14, 0, dir * 0.22);
    target.add(cuffTrim);

    // 2. Ribbed oatmeal-cream wool inner storm cuff
    const woolCuff = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.044, 0.049, 0.056, 18)),
      this.woolCuffMat
    );
    woolCuff.position.set(dir * 0.003, -0.002, 0.026);
    woolCuff.rotation.x = Math.PI * 0.46;
    woolCuff.rotation.z = dir * 0.16;
    target.add(woolCuff);

    // 3. Leather wrist cinch strap & forged bronze/iron buckle
    const wristStrap = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.041, 0.043, 0.024, 18)),
      this.knuckleGuardMat
    );
    wristStrap.position.set(0, 0.0, 0.002);
    wristStrap.rotation.x = Math.PI * 0.48;
    target.add(wristStrap);

    const buckleFrame = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.012, 0.0032, 6, 12)),
      this.ironAccentMat
    );
    buckleFrame.scale.set(1.35, 0.92, 0.75);
    buckleFrame.position.set(dir * 0.040, 0.006, 0.002);
    buckleFrame.rotation.y = Math.PI * 0.5;
    target.add(buckleFrame);

    // 4. Anatomically sculpted leather-gloved palm (smooth, organic, ZERO BoxGeometry!)
    const palmGeo = createSculptedPalmGeometry(dir);
    const palm = new THREE.Mesh(palmGeo, this.gloveLeatherMat);
    target.add(palm);

    // 5. Contoured stitched saddle-leather knuckle guard arching over dorsal metacarpals
    const guardGeo = new THREE.SphereGeometry(1, 16, 10);
    const gPos = guardGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < gPos.count; i++) {
      const sx = gPos.getX(i);
      const sy = gPos.getY(i);
      const sz = gPos.getZ(i);
      // Fit snugly atop dorsal hand contour
      const dome = Math.max(0, sy) * 0.0085;
      gPos.setXYZ(i, sx * 0.037, dome, -0.044 + sz * 0.034);
    }
    gPos.needsUpdate = true;
    guardGeo.computeVertexNormals();
    ensureUv1(guardGeo);
    const knuckleGuard = new THREE.Mesh(guardGeo, this.knuckleGuardMat);
    target.add(knuckleGuard);

    // Delicate waxed linen saddle-stitch accents along dorsal glove seam & knuckle guard rim
    for (let i = 0; i < 6; i++) {
      const st = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.0018, 0.0055, 3, 5),
        this.stitchMat
      );
      st.rotation.x = Math.PI * 0.5;
      st.position.set((-0.028 + i * 0.0112), 0.0235, -0.068);
      target.add(st);
    }

    // 6. Four anatomically proportioned, naturally curved articulated fingers
    // Order from thumb-side (index) to outer edge (pinky)
    const fingerSpecs = [
      { x: -dir * 0.0275, y:  0.002, z: -0.076, lenScale: 1.00, rad: 0.0096, spread: -dir * 0.04 },
      { x: -dir * 0.0092, y:  0.003, z: -0.080, lenScale: 1.10, rad: 0.0099, spread: -dir * 0.01 },
      { x:  dir * 0.0095, y:  0.001, z: -0.077, lenScale: 1.02, rad: 0.0093, spread:  dir * 0.02 },
      { x:  dir * 0.0265, y: -0.003, z: -0.070, lenScale: 0.82, rad: 0.0083, spread:  dir * 0.06 },
    ];

    for (let i = 0; i < fingerSpecs.length; i++) {
      const spec = fingerSpecs[i];
      const l1 = 0.031 * spec.lenScale;
      const l2 = 0.022 * spec.lenScale;
      const l3 = 0.017 * spec.lenScale;

      const fingerRoot = new THREE.Group();
      fingerRoot.position.set(spec.x, spec.y, spec.z);
      fingerRoot.rotation.z = spec.spread;

      // Knuckle bridge dome
      const knuckle = new THREE.Mesh(
        ensureUv1(new THREE.SphereGeometry(spec.rad * 1.08, 10, 8)),
        this.knuckleGuardMat
      );
      knuckle.scale.set(1.0, 0.92, 1.05);
      fingerRoot.add(knuckle);

      // Proximal gloved phalanx (curves forward -Z and subtly downward)
      const prox = new THREE.Mesh(
        ensureUv1(new THREE.CapsuleGeometry(spec.rad * 0.98, l1 * 0.72, 5, 10)),
        this.gloveLeatherMat
      );
      prox.rotation.x = Math.PI * 0.5;
      prox.position.set(0, 0, -l1 * 0.52);
      fingerRoot.add(prox);

      // Middle joint
      const midJoint = new THREE.Group();
      midJoint.position.set(0, -0.002, -l1 * 0.96);

      const midKnuckle = new THREE.Mesh(
        ensureUv1(new THREE.SphereGeometry(spec.rad * 0.94, 8, 8)),
        this.knuckleGuardMat
      );
      midJoint.add(midKnuckle);

      // Middle phalanx — leather finger sheath ending at half-finger expedition hem!
      const midGloved = new THREE.Mesh(
        ensureUv1(new THREE.CapsuleGeometry(spec.rad * 0.91, l2 * 0.48, 4, 9)),
        this.gloveLeatherMat
      );
      midGloved.rotation.x = Math.PI * 0.5;
      midGloved.position.set(0, 0, -l2 * 0.34);
      midJoint.add(midGloved);

      // Leather finger hem ring (distinct tactile alpine half-finger cuff!)
      const hemRing = new THREE.Mesh(
        ensureUv1(new THREE.TorusGeometry(spec.rad * 0.86, 0.0024, 6, 10)),
        this.knuckleGuardMat
      );
      hemRing.position.set(0, 0, -l2 * 0.62);
      midJoint.add(hemRing);

      // Distal joint (exposed weathered warm alpine fingertip!)
      const tipJoint = new THREE.Group();
      tipJoint.position.set(0, 0, -l2 * 0.64);
      const tipMesh = new THREE.Mesh(
        ensureUv1(new THREE.CapsuleGeometry(spec.rad * 0.80, l3 * 0.68, 5, 10)),
        this.skinMat
      );
      tipMesh.rotation.x = Math.PI * 0.48;
      tipMesh.position.set(0, -0.001, -l3 * 0.42);
      tipJoint.add(tipMesh);

      midJoint.add(tipJoint);
      fingerRoot.add(midJoint);
      target.add(fingerRoot);

      fingersOut.push({
        root: fingerRoot,
        midJoint,
        tipJoint,
        baseCurlX: 0.20 + i * 0.04,
        baseSpreadZ: spec.spread,
        isThumb: false,
      });
    }

    // 7. Opposing Articulated Thumb (angled naturally inward & slightly downward to oppose fingers!)
    const thumbRoot = new THREE.Group();
    thumbRoot.position.set(-dir * 0.034, 0.002, -0.034);
    thumbRoot.rotation.set(0.34, dir * 0.52, dir * 0.36);

    const thumbBase = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.0122, 0.024, 5, 10)),
      this.gloveLeatherMat
    );
    thumbBase.rotation.x = Math.PI * 0.45;
    thumbBase.position.set(0, -0.003, -0.018);
    thumbRoot.add(thumbBase);

    const thumbMid = new THREE.Group();
    thumbMid.position.set(0, -0.008, -0.036);
    const thumbHem = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.0094, 0.0024, 6, 10)),
      this.knuckleGuardMat
    );
    thumbMid.add(thumbHem);

    const thumbTipJoint = new THREE.Group();
    thumbTipJoint.position.set(0, -0.003, -0.006);
    const thumbTip = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.0084, 0.017, 5, 10)),
      this.skinMat
    );
    thumbTip.rotation.x = Math.PI * 0.44;
    thumbTip.position.set(0, -0.002, -0.012);
    thumbTipJoint.add(thumbTip);

    thumbMid.add(thumbTipJoint);
    thumbRoot.add(thumbMid);
    target.add(thumbRoot);

    fingersOut.push({
      root: thumbRoot,
      midJoint: thumbMid,
      tipJoint: thumbTipJoint,
      baseCurlX: 0.28,
      baseSpreadZ: dir * 0.36,
      isThumb: true,
    });

    this.updateFingerPose(fingersOut, 0.22);
  }

  private updateFingerPose(fingers: ArticulatedFinger[], grip: number): void {
    const g = THREE.MathUtils.clamp(grip, 0, 1);
    for (let i = 0; i < fingers.length; i++) {
      const f = fingers[i];
      if (f.isThumb) {
        // Opposing thumb tucks gently inward over grip or relaxes naturally at rest
        f.root.rotation.x = 0.30 + g * 0.38;
        f.root.rotation.z = f.baseSpreadZ * (1.0 - g * 0.38);
        f.midJoint.rotation.x = 0.16 + g * 0.42;
        f.tipJoint.rotation.x = 0.14 + g * 0.36;
      } else {
        // Natural gentle curl at rest (g ~ 0.18) -> snug tool grip (g ~ 0.78)
        f.root.rotation.x = f.baseCurlX + g * 0.62;
        f.midJoint.rotation.x = 0.22 + g * 0.92;
        f.tipJoint.rotation.x = 0.16 + g * 0.72;
      }
    }
  }

  /**
   * 1. Sculpted Knapped Flint & Hardwood Handaxe:
   * Ergonomic curved carved wooden haft, intricate criss-cross braided rawhide lashings,
   * bi-convex knapped dark flint wedge blade with sharp pale chipped cutting bevel & edge gleam!
   */
  private buildHandaxe(): void {
    // Ergonomic hand-carved tapered hardwood haft
    const haftGeo = createCarvedHaftGeometry();
    const haft = new THREE.Mesh(haftGeo, this.woodHaftMat);
    this.axeRig.add(haft);

    // Sculpted wooden wedge socket collar at head eye
    const headSocket = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.028, 0.022, 0.088, 10)),
      this.woodHaftMat
    );
    headSocket.position.set(0, 0.205, -0.056);
    headSocket.rotation.x = -0.26;
    this.axeRig.add(headSocket);

    // Intricate helical braided rawhide grip wrap along lower haft
    const makeHelicalLashing = (
      radius: number,
      wireRadius: number,
      height: number,
      turns: number,
      pitchSign: number,
      yCenter: number,
      zCenter: number,
      tiltX = 0
    ): THREE.Mesh => {
      const pts: THREE.Vector3[] = [];
      const steps = Math.max(16, Math.round(turns * 12));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const ang = t * turns * Math.PI * 2 * pitchSign;
        const y = (t - 0.5) * height;
        pts.push(new THREE.Vector3(Math.cos(ang) * radius, y, Math.sin(ang) * radius));
      }
      const curve = new THREE.CatmullRomCurve3(pts);
      const mesh = new THREE.Mesh(
        ensureUv1(new THREE.TubeGeometry(curve, steps, wireRadius, 6, false)),
        this.rawhideLashingMat
      );
      mesh.position.set(0, yCenter, zCenter);
      mesh.rotation.x = tiltX;
      return mesh;
    };

    // Braided handle grip wrap
    this.axeRig.add(makeHelicalLashing(0.0205, 0.0036, 0.125, 6.5, 1, -0.025, 0.006, -0.18));
    // Upper & lower leather grip keeper rings
    for (const ky of [-0.090, 0.042]) {
      const keeper = new THREE.Mesh(
        ensureUv1(new THREE.TorusGeometry(0.0205, 0.0042, 6, 12)),
        this.knuckleGuardMat
      );
      keeper.rotation.x = Math.PI * 0.5 - 0.18;
      keeper.position.set(0, ky, ky < 0 ? 0.019 : -0.007);
      this.axeRig.add(keeper);
    }

    // Bi-convex knapped alpine flint wedge blade + pale chipped cutting edge bevel!
    const bladeGeos = createKnappedFlintBladeGeometries();
    const bladePivot = new THREE.Group();
    bladePivot.position.set(-0.018, 0.202, -0.062);
    bladePivot.rotation.set(0.06, Math.PI * 0.5, 0.14);
    const flintBody = new THREE.Mesh(bladeGeos.body, this.flintBladeMat);
    const flintBevel = new THREE.Mesh(bladeGeos.bevel, this.flintBevelMat);
    bladePivot.add(flintBody, flintBevel);
    this.axeRig.add(bladePivot);

    // Intricate criss-cross X-pattern rawhide head lashings securing flint tightly into carved wood eye
    this.axeRig.add(makeHelicalLashing(0.033, 0.0048, 0.092, 3.2,  1, 0.196, -0.055, -0.22));
    this.axeRig.add(makeHelicalLashing(0.034, 0.0048, 0.092, 3.2, -1, 0.196, -0.055, -0.22));
    // Tight horizontal sinew binding bands around socket throat
    for (let i = 0; i < 3; i++) {
      const throatBand = new THREE.Mesh(
        ensureUv1(new THREE.TorusGeometry(0.031 - i * 0.0015, 0.0044, 6, 14)),
        this.rawhideLashingMat
      );
      throatBand.rotation.set(Math.PI * 0.5 - 0.22, 0, i % 2 === 0 ? 0.08 : -0.08);
      throatBand.position.set(-0.005, 0.162 + i * 0.016, -0.044 - i * 0.004);
      this.axeRig.add(throatBand);
    }

    this.axeRig.position.set(-0.008, -0.015, -0.068);
    this.axeRig.rotation.set(0.12, 0.10, -0.16);
  }

  /**
   * 2. Sculpted Recurve Hunting Bow:
   * Graceful curved laminated wooden limbs with carved horn nocks,
   * thick braided 3D hemp bowstring (NOT invisible 1px line!) stretching cleanly with bow draw,
   * and realistic wooden arrow with curved goose-feather fletching & knapped flint broadhead!
   */
  private buildHuntingBow(): {
    upperLimb: THREE.Mesh;
    lowerLimb: THREE.Mesh;
    upperNock: THREE.Mesh;
    lowerNock: THREE.Mesh;
    stringUpperMesh: THREE.Mesh;
    stringLowerMesh: THREE.Mesh;
    nockBead: THREE.Mesh;
  } {
    // Sculpted ergonomic wooden riser with leather-wrapped grip
    const riserProfile = [
      new THREE.Vector2(0.018, -0.115),
      new THREE.Vector2(0.024, -0.075),
      new THREE.Vector2(0.020, -0.025),
      new THREE.Vector2(0.022,  0.035),
      new THREE.Vector2(0.025,  0.078),
      new THREE.Vector2(0.017,  0.115),
    ];
    const riserGeo = new THREE.LatheGeometry(riserProfile, 12);
    riserGeo.scale(1.15, 1.0, 0.86);
    ensureUv1(riserGeo);
    const riser = new THREE.Mesh(riserGeo, this.bowLaminateMat);
    this.bowRig.add(riser);

    // Spiral leather grip wrap around central riser
    const gripWrap = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.025, 0.026, 0.145, 12)),
      this.gloveLeatherMat
    );
    gripWrap.scale.set(1.18, 1.0, 0.92);
    this.bowRig.add(gripWrap);

    // Brass grip pins & sculpted arrow rest ledge
    for (const py of [-0.052, 0.052]) {
      const pin = new THREE.Mesh(
        ensureUv1(new THREE.SphereGeometry(0.0055, 8, 6)),
        this.ironAccentMat
      );
      pin.position.set(0.027, py, 0);
      this.bowRig.add(pin);
    }
    const arrowRest = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.006, 0.036, 4, 8)),
      this.hornNockMat
    );
    arrowRest.rotation.x = Math.PI * 0.45;
    arrowRest.position.set(0.022, 0.036, 0.012);
    this.bowRig.add(arrowRest);

    // Upper & Lower Sculpted Laminated Recurve Limbs + Carved Horn Nocks
    const upperLimb = new THREE.Mesh(createRecurveLimbGeometry(1), this.bowLaminateMat);
    upperLimb.position.set(0, 0.105, 0);
    const lowerLimb = new THREE.Mesh(createRecurveLimbGeometry(-1), this.bowLaminateMat);
    lowerLimb.position.set(0, -0.105, 0);

    // Laminated darker backing accent strip along limb back
    const upperNock = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.011, 0.028, 4, 8)),
      this.hornNockMat
    );
    upperNock.rotation.x = 0.35;
    upperNock.position.set(0, 0.495, 0.042);
    upperLimb.add(upperNock);

    const lowerNock = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.011, 0.028, 4, 8)),
      this.hornNockMat
    );
    lowerNock.rotation.x = -0.35;
    lowerNock.position.set(0, -0.495, 0.042);
    lowerLimb.add(lowerNock);

    // Woven hemp string loop collars at horn nocks
    for (const [limb, signY] of [
      [upperLimb, 1],
      [lowerLimb, -1],
    ] as const) {
      const loop = new THREE.Mesh(
        ensureUv1(new THREE.TorusGeometry(0.011, 0.0032, 6, 10)),
        this.hempCordMat
      );
      loop.position.set(0, signY * 0.492, 0.046);
      limb.add(loop);
    }

    this.bowRig.add(upperLimb, lowerLimb);

    // THICK BRAIDED 3D HEMP BOWSTRING (NOT invisible 1px Line!)
    const stringSegGeo = ensureUv1(new THREE.CylinderGeometry(0.0034, 0.0034, 1.0, 8));
    const stringUpperMesh = new THREE.Mesh(stringSegGeo, this.hempCordMat);
    const stringLowerMesh = new THREE.Mesh(stringSegGeo, this.hempCordMat);
    const nockBead = new THREE.Mesh(
      ensureUv1(new THREE.CapsuleGeometry(0.0052, 0.016, 4, 8)),
      this.knuckleGuardMat
    );
    this.bowRig.add(stringUpperMesh, stringLowerMesh, nockBead);

    // Realistic Wooden Hunting Arrow with Curved Goose-Feather Fletching & Knapped Flint Broadhead
    const shaft = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.0046, 0.0042, 0.56, 8)),
      this.woodHaftMat
    );
    shaft.rotation.x = Math.PI * 0.5;

    // Nock tail cap
    const tailNock = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.0062, 0.0048, 0.022, 8)),
      this.hornNockMat
    );
    tailNock.rotation.x = Math.PI * 0.5;
    tailNock.position.z = 0.285;

    // Knapped Flint Broadhead Arrowhead + pale chipped cutting edges + sinew binding
    const headGeos = createKnappedFlintBladeGeometries();
    const arrowHeadGroup = new THREE.Group();
    arrowHeadGroup.position.set(0, 0, -0.295);
    arrowHeadGroup.scale.set(0.42, 0.58, 0.36);
    arrowHeadGroup.rotation.y = Math.PI * 0.5; // Pointing forward along -Z!
    arrowHeadGroup.add(
      new THREE.Mesh(headGeos.body, this.flintBladeMat),
      new THREE.Mesh(headGeos.bevel, this.flintBevelMat)
    );

    // Sinew thread wraps securing flint broadhead to wooden arrow shaft
    for (let i = 0; i < 3; i++) {
      const bind = new THREE.Mesh(
        ensureUv1(new THREE.TorusGeometry(0.0058, 0.0021, 5, 10)),
        this.rawhideLashingMat
      );
      bind.position.z = -0.262 - i * 0.007;
      this.bowArrowGroup.add(bind);
    }

    // Three curved aerodynamic goose-feather fletchings arranged 120° around rear shaft
    const featherGeo = createFeatherVaneGeometry();
    for (let i = 0; i < 3; i++) {
      const ang = (i * Math.PI * 2) / 3;
      const fGroup = new THREE.Group();
      fGroup.rotation.z = ang;
      const vane = new THREE.Mesh(featherGeo, this.fletchingMat);
      vane.position.set(0, 0.005, 0.165);
      fGroup.add(vane);
      this.bowArrowGroup.add(fGroup);
    }

    this.bowArrowGroup.add(shaft, tailNock, arrowHeadGroup);
    this.bowArrowGroup.position.set(0.016, 0.042, -0.18);
    this.bowArrowGroup.visible = false;
    this.bowRig.add(this.bowArrowGroup);

    this.bowRig.position.set(0.012, 0.015, -0.065);
    this.bowRig.rotation.set(0.05, -0.12, 0.07);

    // Initialize resting 3D bowstring spans cleanly
    spanCordBetween(stringUpperMesh, 0, 0.598, 0.046, 0, 0.042, 0.072);
    spanCordBetween(stringLowerMesh, 0, -0.598, 0.046, 0, 0.042, 0.072);
    nockBead.position.set(0, 0.042, 0.072);

    return {
      upperLimb,
      lowerLimb,
      upperNock,
      lowerNock,
      stringUpperMesh,
      stringLowerMesh,
      nockBead,
    };
  }

  /**
   * 3. Pine-Resin Torch:
   * Charred knotted pine staff, resin-soaked bound cloth crown with glowing ember cracks,
   * dynamic volumetric multi-tongue GLSL torch flame, rising embers & warm flickering PointLight!
   */
  private buildPineResinTorch(): {
    flameOuter: THREE.Mesh;
    flameInner: THREE.Mesh;
    flameSide: THREE.Mesh;
    emberCore: THREE.Mesh;
    light: THREE.PointLight;
    sparks: THREE.Points;
    flameUniforms: { uTime: { value: number }; uWind: { value: number } };
  } {
    // Organic crooked knotted pine staff
    const staffCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.14, 0.02),
      new THREE.Vector3(0.008, 0.06, -0.015),
      new THREE.Vector3(-0.006, 0.25, -0.032),
      new THREE.Vector3(0.005, 0.44, -0.042),
    ]);
    const shaft = new THREE.Mesh(
      ensureUv1(new THREE.TubeGeometry(staffCurve, 14, 0.020, 9, false)),
      this.charredWoodMat
    );
    // Sculpted natural wood burl/knot bulges along pine staff
    for (const [ky, kz, kr] of [
      [0.12, -0.018, 0.024],
      [0.31, -0.038, 0.025],
    ]) {
      const knot = new THREE.Mesh(
        ensureUv1(new THREE.SphereGeometry(kr, 8, 6)),
        this.charredWoodMat
      );
      knot.position.set(0.01, ky, kz);
      knot.scale.set(1.2, 0.75, 1.1);
      this.torchRig.add(knot);
    }

    // Lower leather hand grip wrap
    const grip = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.022, 0.023, 0.12, 10)),
      this.gloveLeatherMat
    );
    grip.position.set(0.003, 0.02, -0.005);
    this.torchRig.add(grip);

    // Bulbous resin-soaked wrapped cloth torch crown (3 staggered swollen wrap tiers)
    const crownLayers = [
      { rTop: 0.036, rBot: 0.026, h: 0.085, y: 0.405 },
      { rTop: 0.048, rBot: 0.036, h: 0.090, y: 0.465 },
      { rTop: 0.042, rBot: 0.048, h: 0.072, y: 0.515 },
    ];
    for (const cl of crownLayers) {
      const tier = new THREE.Mesh(
        ensureUv1(new THREE.CylinderGeometry(cl.rTop, cl.rBot, cl.h, 10)),
        this.pitchClothMat
      );
      tier.position.set(0, cl.y, -0.042);
      this.torchRig.add(tier);
    }

    // Criss-cross hemp rope binding securing resin-soaked cloth crown
    for (let i = 0; i < 5; i++) {
      const band = new THREE.Mesh(
        ensureUv1(new THREE.TorusGeometry(0.034 + i * 0.0035, 0.0055, 6, 12)),
        this.hempCordMat
      );
      band.rotation.set(Math.PI * 0.5 + (i % 2 === 0 ? 0.12 : -0.12), 0, i * 0.18);
      band.position.set(0, 0.39 + i * 0.032, -0.042);
      this.torchRig.add(band);
    }

    // Glowing charred resin ember heart inside crown
    const emberCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.046, 10, 8),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 1.25, 0.22) })
    );
    emberCore.scale.set(1.05, 1.35, 1.05);
    emberCore.position.set(0, 0.535, -0.042);

    // Dynamic Volumetric Multi-Layer GLSL Torch Flame (3 dancing tongues with turbulent flame noise!)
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
            vec3 crimson = vec3(2.2, 0.32, 0.03);
            vec3 amber   = vec3(3.8, 1.35, 0.18);
            vec3 whiteG  = vec3(4.6, 3.3, 1.35);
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

    const flameGeo = new THREE.ConeGeometry(0.072, 0.34, 10, 5, true);
    flameGeo.translate(0, 0.15, 0);
    const flameOuter = new THREE.Mesh(flameGeo, makeFlameMat(false));
    flameOuter.position.set(0, 0.54, -0.042);
    const flameInner = new THREE.Mesh(flameGeo, makeFlameMat(true));
    flameInner.scale.set(0.56, 0.76, 0.56);
    flameInner.position.set(0, 0.53, -0.042);
    const flameSide = new THREE.Mesh(flameGeo, makeFlameMat(false));
    flameSide.scale.set(0.64, 0.84, 0.64);
    flameSide.position.set(0.012, 0.53, -0.036);
    this.torchFlameGroup.add(flameOuter, flameInner, flameSide, emberCore);

    // Rising glowing ember sparks
    const sparkCount = 22;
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
        color: new THREE.Color(3.8, 1.85, 0.42),
        size: 0.019,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );

    // Warm flickering PointLight illuminating dark woods (NO castShadow for 60 FPS!)
    const light = new THREE.PointLight(0xff8d3a, 5.4, 24, 1.58);
    light.position.set(0, 0.64, -0.06);
    light.castShadow = false;

    this.torchRig.add(shaft, this.torchFlameGroup, sparks, light);
    this.torchRig.position.set(-0.012, -0.025, -0.065);
    this.torchRig.rotation.set(0.06, 0.0, -0.10);

    return { flameOuter, flameInner, flameSide, emberCore, light, sparks, flameUniforms };
  }

  /**
   * 4. Crafted Expedition Canteen:
   * Stitched leather-wrapped oval alpine flask, turned wooden collar, carved bark cork stopper & braided strap!
   */
  private buildCanteen(): void {
    // Sculpted flattened-oval alpine flask profile
    const flaskProfile = [
      new THREE.Vector2(0.0, -0.105),
      new THREE.Vector2(0.042, -0.098),
      new THREE.Vector2(0.072, -0.065),
      new THREE.Vector2(0.084, -0.010),
      new THREE.Vector2(0.076,  0.052),
      new THREE.Vector2(0.048,  0.092),
      new THREE.Vector2(0.024,  0.112),
    ];
    const flaskGeo = new THREE.LatheGeometry(flaskProfile, 18);
    flaskGeo.scale(1.16, 1.08, 0.58);
    ensureUv1(flaskGeo);
    const body = new THREE.Mesh(flaskGeo, this.knuckleGuardMat);
    this.canteenRig.add(body);

    // Raised stitched perimeter leather welt seam
    const weltSeam = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.080, 0.0055, 6, 22)),
      this.gloveLeatherMat
    );
    weltSeam.scale.set(1.14, 1.18, 0.72);
    this.canteenRig.add(weltSeam);

    // Waxed linen saddle-stitch detail along front seam
    const stitchRing = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.076, 0.0024, 5, 22)),
      this.stitchMat
    );
    stitchRing.scale.set(1.14, 1.18, 0.74);
    stitchRing.position.z = 0.004;
    this.canteenRig.add(stitchRing);

    // Turned hardwood neck collar & carved natural bark cork stopper
    const neckCollar = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.022, 0.029, 0.042, 12)),
      this.woodHaftMat
    );
    neckCollar.position.set(0, 0.118, 0);
    const corkStopper = new THREE.Mesh(
      ensureUv1(new THREE.CylinderGeometry(0.022, 0.017, 0.036, 12)),
      this.corkMat
    );
    corkStopper.position.set(0, 0.148, 0);
    this.canteenRig.add(neckCollar, corkStopper);

    // Braided hemp harness straps criss-crossing & curving cleanly underneath
    const strapV = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.083, 0.0068, 7, 20)),
      this.hempCordMat
    );
    strapV.scale.set(1.16, 1.18, 0.62);
    const strapH = new THREE.Mesh(
      ensureUv1(new THREE.TorusGeometry(0.083, 0.0068, 7, 20)),
      this.rawhideLashingMat
    );
    strapH.rotation.y = Math.PI * 0.5;
    strapH.scale.set(0.62, 1.16, 1.16);
    this.canteenRig.add(strapV, strapH);

    // Hanging braided leather shoulder strap loop curving gracefully below
    const strapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.068,  0.025, 0.0),
      new THREE.Vector3(-0.075, -0.115, 0.01),
      new THREE.Vector3( 0.000, -0.155, 0.018),
      new THREE.Vector3( 0.075, -0.115, 0.01),
      new THREE.Vector3( 0.068,  0.025, 0.0),
    ]);
    const shoulderLoop = new THREE.Mesh(
      ensureUv1(new THREE.TubeGeometry(strapCurve, 18, 0.0062, 6, false)),
      this.knuckleGuardMat
    );
    this.canteenRig.add(shoulderLoop);

    this.canteenRig.position.set(-0.015, -0.005, -0.075);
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
    this.bowDraw = Math.max(0, Math.min(1, amount));
  }

  public setArrowCount(count: number): void {
    this.arrowCount = Math.max(0, Math.floor(count));
  }

  public setFireProximity(intensity: number): void {
    this.fireProximity = Math.max(0, Math.min(1, intensity));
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

  /**
   * Triggers full weighted air-swing arc (anticipation -> rapid downstroke -> muscle recovery),
   * even when swinging empty-handed or at open air!
   */
  public triggerSwing(withImpact = false): void {
    this.swingTimer = 1.0;
    this.swingVariant = (this.swingVariant + 1) % 2;
    if (withImpact) {
      this.triggerImpact();
    }
  }

  /**
   * Crisp physical hit recoil kick when axe/tool strikes wood, stone, or target!
   */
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
   * Dynamically calibrates dedicated Layer 1 key, rim & fill lighting to match
   * time of day, weather & warm campfire glow — keeping gloved hands & tools
   * sculpted and naturally lit with ZERO world lighting pollution!
   */
  private updateLayer1Lighting(
    elapsed: number,
    atmo: AtmosphereState,
    torchLit: boolean,
    effectiveFireProx: number
  ): void {
    const fireFlicker =
      effectiveFireProx > 0.02
        ? 0.88 + 0.12 * Math.sin(elapsed * 13.7) * Math.cos(elapsed * 8.3)
        : 1.0;

    if (atmo.isUnderwater) {
      this.fpKeyLight.color.setRGB(0.32, 0.72, 0.76);
      this.fpKeyLight.intensity = 1.65;
      this.fpRimLight.color.setRGB(0.45, 0.88, 0.95);
      this.fpRimLight.intensity = 1.25;
      this.fpHemiLight.color.setRGB(0.26, 0.62, 0.68);
      this.fpHemiLight.groundColor.setRGB(0.08, 0.22, 0.26);
      this.fpHemiLight.intensity = 1.05;
      return;
    }

    const sunCol = atmo.sunColor;
    const rainDim = 1.0 - Math.min(0.30, atmo.rainIntensity * 0.30 + atmo.cloudCover * 0.14);

    if (atmo.isNight) {
      // Moonlit starry night: cool silver-blue key + crisp pale alpine rim so hands/tools
      // look genuinely nocturnal & sculpted (NEVER pitch black, NEVER glowing bright white!)
      const f = effectiveFireProx * fireFlicker;
      // Cool moonlight key warmed organically by nearby campfire!
      const kr = THREE.MathUtils.lerp(0.52, 1.00, f);
      const kg = THREE.MathUtils.lerp(0.68, 0.68, f);
      const kb = THREE.MathUtils.lerp(1.00, 0.42, f);
      this.fpKeyLight.color.setRGB(kr, kg, kb);
      this.fpKeyLight.intensity = THREE.MathUtils.lerp(2.25, 2.55, f);

      // Crisp silver-blue rim edge separating leather & flint cleanly from midnight forest
      this.fpRimLight.color.setRGB(
        THREE.MathUtils.lerp(0.58, 1.0, f * 0.75),
        THREE.MathUtils.lerp(0.78, 0.65, f * 0.75),
        THREE.MathUtils.lerp(1.00, 0.36, f * 0.75)
      );
      this.fpRimLight.intensity = torchLit ? 1.65 : THREE.MathUtils.lerp(1.55, 1.85, f);

      this.fpHemiLight.color.setRGB(
        THREE.MathUtils.lerp(0.32, 0.72, f * 0.7),
        THREE.MathUtils.lerp(0.42, 0.48, f * 0.7),
        THREE.MathUtils.lerp(0.65, 0.30, f * 0.7)
      );
      this.fpHemiLight.groundColor.setRGB(0.16 + f * 0.22, 0.14 + f * 0.11, 0.18 + f * 0.04);
      this.fpHemiLight.intensity = THREE.MathUtils.lerp(1.25, 1.30, f);
    } else {
      // Daytime / Dawn / Golden Hour / Rainy Dusk: crisp warm key + cool sky-blue rim
      const f = effectiveFireProx * fireFlicker * 0.65;
      this.fpKeyLight.color.setRGB(
        THREE.MathUtils.lerp(Math.min(1, 0.86 + sunCol[0] * 0.22), 1.0, f),
        THREE.MathUtils.lerp(Math.min(1, 0.86 + sunCol[1] * 0.18), 0.72, f),
        THREE.MathUtils.lerp(Math.min(1, 0.84 + sunCol[2] * 0.14), 0.46, f)
      );
      this.fpKeyLight.intensity = 2.45 * rainDim + f * 0.45;

      this.fpRimLight.color.setRGB(0.74, 0.88, 1.0);
      this.fpRimLight.intensity = 1.35 * rainDim;

      this.fpHemiLight.color.setRGB(0.76, 0.88, 1.0);
      this.fpHemiLight.groundColor.setRGB(0.52, 0.43, 0.34);
      this.fpHemiLight.intensity = 1.05 * rainDim + f * 0.25;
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

    // Infer gentle campfire warmth cue even before GameEngine passes explicit fireProximity
    const warmthInferredFire =
      fireProximity !== undefined
        ? this.fireProximity
        : Math.max(
            this.fireProximity,
            player.inShelter ? 0.25 : 0.0
          );
    const effectiveFireProx = Math.max(warmthInferredFire, this.fireProximity);

    // Smooth equip raise transition
    this.equipBlend = Math.min(1, this.equipBlend + dt * 5.0);
    const easeEquip = 1 - Math.pow(1 - this.equipBlend, 3);

    // Advance action curves (responsive, weighty, crisp!)
    if (this.swingTimer > 0) this.swingTimer = Math.max(0, this.swingTimer - dt * 2.15);
    if (this.impactKick > 0) this.impactKick = Math.max(0, this.impactKick - dt * 6.5);
    if (this.useTimer > 0) this.useTimer = Math.max(0, this.useTimer - dt * 1.85);
    if (this.placeTimer > 0) this.placeTimer = Math.max(0, this.placeTimer - dt * 2.2);

    this.smoothBowDraw += (this.bowDraw - this.smoothBowDraw) * Math.min(1, dt * 12.5);

    // Natural breathing micro-sway & walk/sprint stride bob synced to PhysicsController bobPhase
    const speedNorm = Math.min(1, player.speed / 6.5);
    const bobAmp =
      player.grounded && player.speed > 0.15
        ? player.sprinting
          ? 1.45
          : player.crouching
            ? 0.40
            : 0.88
        : 0.0;
    const phase = player.bobPhase;
    const bobX = Math.cos(phase) * 0.0095 * bobAmp;
    const bobY = Math.abs(Math.sin(phase)) * -0.011 * bobAmp;
    const breathX = Math.sin(elapsed * 1.38) * 0.0026;
    const breathY = Math.sin(elapsed * 1.95) * 0.0032;
    const landDip = Math.max(0, player.landingImpact) * 0.038;
    const leanOffset = player.lean * 0.016;

    // Subtle impact vibration
    const joltX = Math.sin(elapsed * 58.0) * this.impactKick * 0.006;
    const joltY = Math.cos(elapsed * 47.0) * this.impactKick * 0.005;

    // Enforce strict single-tool visibility (skip if hidden for planar reflection)
    if (!this.hiddenInReflection) {
      this.applyToolVisibility(this.equipped);
    }

    // =========================================================================
    // Natural Resting Framing (Firewatch / The Long Dark aesthetic!)
    // Empty-handed gloved hands rest gracefully lower & subtly inward at the
    // very bottom edge of the frame (y ~ -0.35) — NEVER two brown blocks ruining vistas!
    // =========================================================================
    let rX = 0.215;
    let rY = -0.355;
    let rZ = -0.445;
    let rRotX = 0.24;
    let rRotY = -0.34;
    let rRotZ = 0.08;

    let lX = -0.235;
    let lY = -0.372;
    let lZ = -0.450;
    let lRotX = 0.24;
    let lRotY = 0.34;
    let lRotZ = -0.08;
    let leftVisible = true;

    // Natural resting finger curl (relaxed gloved hand!)
    let targetGripR = 0.16;
    let targetGripL = 0.14;

    const equipDrop = (1 - easeEquip) * -0.18;

    if (this.equipped === 'axe') {
      // Sculpted Flint Handaxe held naturally in lower-right foreground, clear of crosshair & lake view
      leftVisible = true;
      lX = -0.24;
      lY = -0.375;
      lZ = -0.45;
      lRotX = 0.25;
      lRotY = 0.32;
      lRotZ = -0.08;

      rX = 0.255;
      rY = -0.275;
      rZ = -0.455;
      rRotX = 0.16;
      rRotY = -0.22;
      rRotZ = -0.14;
      targetGripR = 0.82;

      // Full weighted anticipation -> rapid downstroke -> muscle recovery arc (ALWAYS plays, even at air!)
      if (this.swingTimer > 0) {
        const t = 1 - this.swingTimer; // 0 -> 1
        const dirAlt = this.swingVariant === 0 ? 1.0 : -0.78;
        let swingCurve: number;
        if (t < 0.25) {
          // Weighted wind-up anticipation cocking back & up
          const p = t / 0.25;
          swingCurve = -Math.sin(p * Math.PI * 0.5);
        } else if (t < 0.56) {
          // Explosive forceful downstroke chop forward & down-left
          const p = (t - 0.25) / 0.31;
          const easeStrike = 1 - Math.pow(1 - p, 2.4);
          swingCurve = -1.0 + easeStrike * 2.65;
        } else {
          // Weighty muscle recovery settling back to guard
          const p = (t - 0.56) / 0.44;
          swingCurve = 1.65 * (1 - p) * (1 - p);
        }

        rX -= swingCurve * 0.20 * dirAlt;
        rY += Math.abs(swingCurve) * 0.088 - swingCurve * 0.12;
        rZ -= swingCurve * 0.15;
        rRotX -= swingCurve * 1.18;
        rRotY += swingCurve * 0.42 * dirAlt;
        rRotZ += swingCurve * 0.74 * dirAlt;
      }
    } else if (this.equipped === 'bow') {
      // Left hand grips recurve bow riser; right hand rests low then rises to pinch 3D hemp bowstring!
      leftVisible = true;
      const d = this.smoothBowDraw;

      lX = -0.265 + d * 0.155;
      lY = -0.215 + d * 0.105;
      lZ = -0.545 + d * 0.045;
      lRotX = 0.03 - d * 0.04;
      lRotY = 0.22 - d * 0.20;
      lRotZ = 0.05;
      targetGripL = 0.84;

      // Right hand gracefully tucked when not drawing, rises cleanly to bowstring nock as draw builds!
      rX = THREE.MathUtils.lerp(0.21, 0.14, d) - d * 0.19;
      rY = THREE.MathUtils.lerp(-0.345, -0.175, d);
      rZ = THREE.MathUtils.lerp(-0.44, -0.36, d) + d * 0.09;
      rRotX = THREE.MathUtils.lerp(0.22, 0.05, d);
      rRotY = THREE.MathUtils.lerp(-0.32, -0.45, d) - d * 0.28;
      rRotZ = THREE.MathUtils.lerp(0.06, 0.16, d);
      targetGripR = THREE.MathUtils.lerp(0.16, 0.72, d);

      // Crisp bow release twang recoil
      if (this.swingTimer > 0) {
        const twang = Math.sin((1 - this.swingTimer) * Math.PI * 2.8) * this.swingTimer;
        lZ += twang * 0.026;
        lRotX += twang * 0.085;
        rZ += this.swingTimer * 0.042;
      }

      // Physically flex laminated recurve bow limbs inward under draw tension!
      const flex = d * 0.22;
      this.bowUpperLimb.rotation.x = flex;
      this.bowLowerLimb.rotation.x = -flex;

      // Compute exact 3D limb tip positions inside bowRig local coordinates
      const upperTipY = 0.105 + 0.494 * Math.cos(flex) - 0.046 * Math.sin(flex);
      const upperTipZ = 0.494 * Math.sin(flex) + 0.046 * Math.cos(flex);
      const lowerTipY = -0.105 - 0.494 * Math.cos(flex) + 0.046 * Math.sin(flex);
      const lowerTipZ = 0.494 * Math.sin(flex) + 0.046 * Math.cos(flex);

      const nockY = 0.042;
      const nockZ = 0.072 + d * 0.225;

      // Stretch THICK 3D braided hemp bowstring segments dynamically every frame (ZERO GC!)
      spanCordBetween(this.bowStringUpperMesh, 0, upperTipY, upperTipZ, 0, nockY, nockZ);
      spanCordBetween(this.bowStringLowerMesh, 0, lowerTipY, lowerTipZ, 0, nockY, nockZ);
      this.bowNockBead.position.set(0, nockY, nockZ);

      // Realistic wooden arrow nocked cleanly on string — HIDE when arrowCount <= 0!
      const showArrow = this.arrowCount > 0 && d > 0.04;
      this.bowArrowGroup.visible = showArrow;
      if (showArrow) {
        this.bowArrowGroup.position.set(0.014, nockY, nockZ - 0.275);
      }
    } else if (this.equipped === 'torch') {
      // Pine-Resin Torch held steadily in right foreground; left hand rests gracefully at bottom edge
      leftVisible = true;
      lX = -0.235;
      lY = -0.365;
      lZ = -0.45;
      lRotX = 0.24;
      lRotY = 0.30;
      lRotZ = -0.08;

      const holdUp = atmo.isNight ? 0.045 : -0.015;
      rX = 0.265;
      rY = -0.285 + holdUp;
      rZ = -0.465;
      rRotX = 0.05;
      rRotY = -0.16;
      rRotZ = -0.08;
      targetGripR = 0.84;

      // Full swing/shove arc if clicking with torch equipped too
      if (this.swingTimer > 0) {
        const t = 1 - this.swingTimer;
        const sweep = Math.sin(t * Math.PI);
        rX -= sweep * 0.14;
        rZ -= sweep * 0.10;
        rRotX -= sweep * 0.45;
      }

      // Animate dynamic volumetric GLSL pine-resin flame, rising embers & warm flickering PointLight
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
        this.torchFlameSide.rotation.y = elapsed * 2.1 + 1.4;
        const emberPulse = 1.0 + Math.sin(elapsed * 18.0) * 0.10;
        this.torchEmberCore.scale.set(1.05 * emberPulse, 1.35 * emberPulse, 1.05 * emberPulse);

        // Dynamic warm flickering PointLight illuminating dark woods & gloved hand!
        const nightBoost = atmo.isNight ? 1.75 : 0.95;
        this.torchEmberLight.intensity =
          (5.6 + gust * 1.65) * nightBoost * windFlicker * this.torchIgnitePulse;

        // Animate rising glowing ember sparks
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
      // Crafted leather-wrapped canteen held naturally in lower right
      leftVisible = true;
      lX = -0.235;
      lY = -0.365;
      lZ = -0.45;
      lRotX = 0.24;
      lRotY = 0.30;
      lRotZ = -0.08;

      rX = 0.245;
      rY = -0.265;
      rZ = -0.44;
      rRotX = 0.12;
      rRotY = -0.22;
      rRotZ = 0.08;
      targetGripR = 0.78;

      // Smooth lift-and-tilt drinking arc during triggerUse()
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
      // Natural resting bare expedition gloved hands — gracefully low & subtly inward at frame edge!
      // NEVER two brown LEGO blocks ruining landscape photography!
      leftVisible = true;
      rX = 0.215;
      rY = -0.352;
      rZ = -0.445;
      rRotX = 0.24;
      rRotY = -0.34;
      rRotZ = 0.08;

      lX = -0.235;
      lY = -0.368;
      lZ = -0.450;
      lRotX = 0.24;
      lRotY = 0.34;
      lRotZ = -0.08;
      targetGripR = 0.16;
      targetGripL = 0.14;

      // Full weighted air-swing arc even when swinging empty-handed!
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
        rY += Math.abs(punchCurve) * 0.13 - punchCurve * 0.06;
        rZ -= punchCurve * 0.20;
        rRotX -= punchCurve * 0.62;
        rRotY += punchCurve * 0.25;
        targetGripR = Math.max(targetGripR, Math.abs(punchCurve) * 0.65);
      }

      // Forage / gather / interact reach animation (right gloved hand reaches smoothly into view)
      if (this.useTimer > 0) {
        const reach = Math.sin((1 - this.useTimer) * Math.PI);
        rX -= reach * 0.14;
        rY += reach * 0.16;
        rZ -= reach * 0.18;
        rRotX -= reach * 0.36;
        rRotY += reach * 0.18;
        targetGripR = Math.max(targetGripR, reach * 0.42);
      }
    }

    // Structure placement reach (both gloved hands push timber/stones forward naturally!)
    if (this.placeTimer > 0) {
      leftVisible = true;
      const push = Math.sin((1 - this.placeTimer) * Math.PI);
      rX -= push * 0.13;
      rY += push * 0.18;
      rZ -= push * 0.15;
      lX += push * 0.13;
      lY += push * 0.18;
      lZ -= push * 0.15;
    }

    // Crisp damped impact recoil kick when striking wood/stone/target
    if (this.impactKick > 0) {
      rZ += this.impactKick * 0.038;
      rY -= this.impactKick * 0.024;
      rRotX -= this.impactKick * 0.26;
      rRotZ += this.impactKick * 0.16;
    }

    // Sprint tuck (tucks hands slightly lower out of vista during full sprint!)
    const sprintTuck = player.sprinting ? speedNorm * 0.075 : 0;

    // Smooth anatomical finger curl transition
    this.handCurlR += (targetGripR - this.handCurlR) * Math.min(1, dt * 10.0);
    this.handCurlL += (targetGripL - this.handCurlL) * Math.min(1, dt * 10.0);
    this.updateFingerPose(this.rightFingers, this.handCurlR);
    this.updateFingerPose(this.leftFingers, this.handCurlL);

    // Apply final arm transforms cleanly
    this.rightArmRig.position.set(
      rX + bobX + breathX - leanOffset + joltX,
      Math.min(-0.06, rY + bobY + breathY + equipDrop - landDip - sprintTuck + joltY),
      Math.min(-0.26, rZ)
    );
    this.rightArmRig.rotation.set(
      rRotX + Math.sin(phase) * 0.028 * bobAmp,
      rRotY,
      rRotZ - bobX * 1.35
    );

    this.leftArmRig.visible = leftVisible;
    if (leftVisible) {
      const lBobSign = -1;
      this.leftArmRig.position.set(
        lX + bobX * lBobSign + breathX,
        Math.min(-0.06, lY + bobY + breathY + equipDrop - landDip - sprintTuck),
        Math.min(-0.28, lZ)
      );
      this.leftArmRig.rotation.set(
        lRotX - Math.sin(phase) * 0.028 * bobAmp,
        lRotY,
        lRotZ - bobX * 1.35
      );
    }

    // Update dedicated Layer 1 lighting palette cleanly for current time of day, weather & campfire proximity
    this.updateLayer1Lighting(elapsed, atmo, torchLit, effectiveFireProx);
  }

  public dispose(): void {
    for (const tex of this.ownedFallbackTextures) {
      tex.dispose();
    }
    this.ownedFallbackTextures.length = 0;
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
        obj.geometry?.dispose();
      }
    });
  }
}
