/**
 * MISTWILD Wave 1 Asset Optimizer
 * 1. Re-fetches curated authentic alpine Poly Haven PBR textures (pine forest floor, cool granite cliff, clean white snow, alpine river pebbles) and color-calibrates lush alpine meadow grass.
 * 2. Decimates heavy photoscanned GLTF models (dead_log 101k->2.4k, rock_moss 63k->2.6k, stump 41k->1.6k, fern 6.2k->600, fire_pit 3.9k->1.1k) using meshoptimizer MeshoptSimplifier while preserving normals, UVs, and GLTF validity.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { MeshoptSimplifier } from 'meshoptimizer';

const UA = 'MISTWILD-AssetFetcher/2.0 (https://github.com/mistwild)';
const ROOT = process.cwd();

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  return buf.length;
}

async function fetchPolyHavenPbr(assetId, targetDir) {
  console.log(`Fetching Poly Haven PBR: ${assetId} -> ${targetDir}`);
  const files = await fetchJson(`https://api.polyhaven.com/files/${assetId}`);
  const map = [
    ['albedo', ['Diffuse', 'diff', 'Color', 'color']],
    ['normal', ['nor_gl', 'Normal', 'nor']],
    ['roughness', ['rough', 'Rough', 'Roughness']],
    ['ao', ['AO', 'ao']],
  ];
  for (const [outName, keys] of map) {
    let foundUrl = null;
    for (const k of keys) {
      if (files[k]) {
        const res1k = files[k]['1k'] || files[k]['2k'] || Object.values(files[k])[0];
        if (res1k) {
          const jpg = res1k.jpg || res1k.png || Object.values(res1k)[0];
          if (jpg?.url) {
            foundUrl = jpg.url;
            break;
          }
        }
      }
    }
    if (foundUrl) {
      const ext = foundUrl.endsWith('.png') ? 'png' : 'jpg';
      const dest = path.join(ROOT, targetDir, `${outName}.${ext}`);
      const sz = await downloadFile(foundUrl, dest);
      console.log(`  ${outName}.${ext}: ${(sz / 1024).toFixed(1)} KB`);
      if (ext === 'png' && outName === 'albedo') {
        const jpgDest = path.join(ROOT, targetDir, `${outName}.jpg`);
        execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', dest, '-q:v', '3', jpgDest]);
        fs.unlinkSync(dest);
      }
    } else {
      console.warn(`  Missing map ${outName} for ${assetId}`);
    }
  }
}

function calibrateAlpineGrass(albedoPath) {
  // Enhance leafy_grass photographic blade texture into vibrant, natural alpine meadow green (Swiss/Italian Dolomites grass)
  const tmp = albedoPath + '.tmp.jpg';
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', albedoPath,
    '-vf',
    "colorbalance=rs=-0.10:gs=0.12:bs=-0.06:rm=-0.14:gm=0.18:bm=-0.08:rh=-0.08:gh=0.12:bh=-0.04,eq=saturation=1.55:brightness=0.05:contrast=1.08",
    '-q:v', '2', tmp,
  ]);
  fs.renameSync(tmp, albedoPath);
  console.log('  Calibrated alpine meadow grass albedo to natural lush emerald-olive green');
}

async function upgradeTextures() {
  await fetchPolyHavenPbr('forrest_ground_03', 'public/assets/textures/forest');
  await fetchPolyHavenPbr('river_small_rocks', 'public/assets/textures/gravel');
  await fetchPolyHavenPbr('rock_face_04', 'public/assets/textures/rock');
  await fetchPolyHavenPbr('snow_02', 'public/assets/textures/snow');
  // Enhance existing leafy_grass albedo into lush natural alpine green meadow
  calibrateAlpineGrass(path.join(ROOT, 'public/assets/textures/grass/albedo.jpg'));
  // Also slightly cool-tint rock_face_04 and brighten snow_02 to pure pristine white snow
  const rockAlbedo = path.join(ROOT, 'public/assets/textures/rock/albedo.jpg');
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', rockAlbedo,
    '-vf', 'colorbalance=rs=-0.04:gs=0.00:bs=0.05:rm=-0.05:gm=0.00:bm=0.08:rh=-0.03:gh=0.01:bh=0.06,eq=brightness=0.06:contrast=1.12:saturation=0.85',
    '-q:v', '2', rockAlbedo + '.tmp.jpg',
  ]);
  fs.renameSync(rockAlbedo + '.tmp.jpg', rockAlbedo);

  const snowAlbedo = path.join(ROOT, 'public/assets/textures/snow/albedo.jpg');
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-i', snowAlbedo,
    '-vf', 'eq=brightness=0.14:contrast=1.22:saturation=0.15,colorbalance=rs=-0.02:bs=0.04:rm=-0.02:bm=0.05',
    '-q:v', '2', snowAlbedo + '.tmp.jpg',
  ]);
  fs.renameSync(snowAlbedo + '.tmp.jpg', snowAlbedo);
  console.log('Upgraded alpine textures successfully!');
}

const COMPONENT_TYPES = {
  5120: { array: Int8Array, bytes: 1 },
  5121: { array: Uint8Array, bytes: 1 },
  5122: { array: Int16Array, bytes: 2 },
  5123: { array: Uint16Array, bytes: 2 },
  5125: { array: Uint32Array, bytes: 4 },
  5126: { array: Float32Array, bytes: 4 },
};

const TYPE_COUNTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readAccessorData(gltf, binBuf, accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const comp = COMPONENT_TYPES[acc.componentType];
  const numComp = TYPE_COUNTS[acc.type];
  const count = acc.count;
  const byteOffset = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || comp.bytes * numComp;
  const out = new comp.array(count * numComp);
  const dv = new DataView(binBuf.buffer, binBuf.byteOffset, binBuf.byteLength);
  const readFn = {
    5120: 'getInt8', 5121: 'getUint8', 5122: 'getInt16',
    5123: 'getUint16', 5125: 'getUint32', 5126: 'getFloat32',
  }[acc.componentType];
  for (let i = 0; i < count; i++) {
    const base = byteOffset + i * stride;
    for (let c = 0; c < numComp; c++) {
      out[i * numComp + c] = dv[readFn](base + c * comp.bytes, true);
    }
  }
  return out;
}

function decimateGltfModel(modelName, targetTris) {
  const dir = path.join(ROOT, 'public/assets/models', modelName);
  const gltfPath = path.join(dir, `${modelName}.gltf`);
  const gltf = JSON.parse(fs.readFileSync(gltfPath, 'utf8'));
  const binUri = gltf.buffers[0].uri;
  const binPath = path.join(dir, binUri);
  const binBuf = fs.readFileSync(binPath);

  let totalBefore = 0;
  let totalAfter = 0;

  // Build a fresh compact binary buffer for the decimated model
  const chunks = [];
  let curOffset = 0;
  const newBufferViews = [];
  const newAccessors = [];

  function appendChunk(typedArr, target) {
    const pad = (4 - (curOffset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      curOffset += pad;
    }
    const raw = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const bvIdx = newBufferViews.length;
    newBufferViews.push({
      buffer: 0,
      byteOffset: curOffset,
      byteLength: raw.byteLength,
      target,
    });
    chunks.push(raw);
    curOffset += raw.byteLength;
    return bvIdx;
  }

  for (const mesh of gltf.meshes || []) {
    for (const prim of mesh.primitives) {
      if (prim.mode !== undefined && prim.mode !== 4) continue;
      const posAccIdx = prim.attributes.POSITION;
      const normAccIdx = prim.attributes.NORMAL;
      const uvAccIdx = prim.attributes.TEXCOORD_0;
      const idxAccIdx = prim.indices;
      if (posAccIdx === undefined || idxAccIdx === undefined) continue;

      const posArr = readAccessorData(gltf, binBuf, posAccIdx);
      const normArr = normAccIdx !== undefined ? readAccessorData(gltf, binBuf, normAccIdx) : null;
      const uvArr = uvAccIdx !== undefined ? readAccessorData(gltf, binBuf, uvAccIdx) : null;
      const rawIdx = readAccessorData(gltf, binBuf, idxAccIdx);
      const indices = new Uint32Array(rawIdx);
      const vertCount = posArr.length / 3;
      const triCount = indices.length / 3;
      totalBefore += triCount;

      const perPrimTarget = Math.max(180, Math.round(targetTris / Math.max(1, gltf.meshes.length)));
      let newIndices = indices;
      if (triCount > perPrimTarget) {
        const targetIndexCount = perPrimTarget * 3;
        const [simplified] = MeshoptSimplifier.simplifySloppy(
          indices,
          posArr,
          3,
          null,
          targetIndexCount,
          0.05
        );
        newIndices = new Uint32Array(simplified);
      }
      totalAfter += newIndices.length / 3;

      // Compact unused vertices so GPU vertex cache is blazing fast
      const remap = new Int32Array(vertCount).fill(-1);
      const compactPos = [];
      const compactNorm = [];
      const compactUv = [];
      const compactIdx = new Uint32Array(newIndices.length);
      let nextV = 0;
      for (let i = 0; i < newIndices.length; i++) {
        const oldV = newIndices[i];
        let nv = remap[oldV];
        if (nv === -1) {
          nv = nextV++;
          remap[oldV] = nv;
          compactPos.push(posArr[oldV * 3], posArr[oldV * 3 + 1], posArr[oldV * 3 + 2]);
          if (normArr) compactNorm.push(normArr[oldV * 3], normArr[oldV * 3 + 1], normArr[oldV * 3 + 2]);
          if (uvArr) compactUv.push(uvArr[oldV * 2], uvArr[oldV * 2 + 1]);
        }
        compactIdx[i] = nv;
      }

      const fPos = new Float32Array(compactPos);
      const min = [Infinity, Infinity, Infinity];
      const max = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < fPos.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          if (fPos[i + k] < min[k]) min[k] = fPos[i + k];
          if (fPos[i + k] > max[k]) max[k] = fPos[i + k];
        }
      }
      const posBv = appendChunk(fPos, 34962);
      const newPosAcc = newAccessors.length;
      newAccessors.push({ bufferView: posBv, componentType: 5126, count: nextV, type: 'VEC3', min, max });
      prim.attributes.POSITION = newPosAcc;

      if (normArr) {
        const fNorm = new Float32Array(compactNorm);
        const normBv = appendChunk(fNorm, 34962);
        const newNormAcc = newAccessors.length;
        newAccessors.push({ bufferView: normBv, componentType: 5126, count: nextV, type: 'VEC3' });
        prim.attributes.NORMAL = newNormAcc;
      }
      if (uvArr) {
        const fUv = new Float32Array(compactUv);
        const uvBv = appendChunk(fUv, 34962);
        const newUvAcc = newAccessors.length;
        newAccessors.push({ bufferView: uvBv, componentType: 5126, count: nextV, type: 'VEC2' });
        prim.attributes.TEXCOORD_0 = newUvAcc;
      }
      const idxBv = appendChunk(compactIdx, 34963);
      const newIdxAcc = newAccessors.length;
      newAccessors.push({ bufferView: idxBv, componentType: 5125, count: compactIdx.length, type: 'SCALAR' });
      prim.indices = newIdxAcc;
    }
  }

  const finalBin = Buffer.concat(chunks);
  gltf.buffers = [{ byteLength: finalBin.length, uri: binUri }];
  gltf.bufferViews = newBufferViews;
  gltf.accessors = newAccessors;
  fs.writeFileSync(binPath, finalBin);
  fs.writeFileSync(gltfPath, JSON.stringify(gltf));
  console.log(`Decimated ${modelName}: ${totalBefore} -> ${totalAfter} tris (${((1 - totalAfter / totalBefore) * 100).toFixed(1)}% reduction, bin ${(finalBin.length / 1024).toFixed(1)} KB)`);
}

await MeshoptSimplifier.ready;
await upgradeTextures();
decimateGltfModel('dead_log', 2400);
decimateGltfModel('rock_moss', 2400);
decimateGltfModel('stump', 1600);
decimateGltfModel('fern', 520);
decimateGltfModel('fire_pit', 1100);
console.log('ALL ASSET OPTIMIZATIONS COMPLETE!');
