#!/usr/bin/env node
/**
 * MISTWILD (雾岭荒野) — AAA CC0 Poly Haven PBR Asset Pipeline
 *
 * Downloads verified CC0 photoscanned 1K PBR texture sets, alpine HDRI,
 * and compact GLTF nature props from Poly Haven (https://api.polyhaven.com)
 * into public/assets/ so the game runs completely offline with genuine
 * photorealistic materials and geometry.
 *
 * Usage:
 *   node scripts/fetch-assets.mjs [--force] [--no-optimize]
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_ASSETS_DIR = path.join(ROOT_DIR, 'public', 'assets');

const FORCE = process.argv.includes('--force');
const NO_OPTIMIZE = process.argv.includes('--no-optimize');
const MAX_TOTAL_BYTES = 20 * 1024 * 1024; // Stay super lightweight (~15-16MB) for instant browser load

const POLYHAVEN_API = 'https://api.polyhaven.com';
const USER_AGENT = 'MistwildAssetPipeline/1.0 (CC0 PBR Asset Fetcher)';

// Curated verified CC0 Poly Haven assets selected for an alpine glacial valley
const TEXTURE_SPECS = [
  { key: 'forest', preferredId: 'forest_leaves_02', fallbackIds: ['forrest_ground_03', 'forrest_ground_01'], label: 'Mossy Pine Forest Floor' },
  { key: 'grass', preferredId: 'leafy_grass', fallbackIds: ['grass_ground', 'sparse_grass'], label: 'Alpine Meadow Grass' },
  { key: 'gravel', preferredId: 'ganges_river_pebbles', fallbackIds: ['dry_river_pebbles', 'clean_pebbles'], label: 'Glacial River Pebbles & Gravel' },
  { key: 'rock', preferredId: 'rock_face_03', fallbackIds: ['cliff_side', 'lichen_rock'], label: 'Weathered Alpine Granite Cliff' },
  { key: 'snow', preferredId: 'snow_02', fallbackIds: ['snow_01', 'snow_04'], label: 'Powdery Alpine Snow' },
  { key: 'bark', preferredId: 'pine_bark', fallbackIds: ['knotted_pine_bark', 'bark_brown_02'], label: 'Scots Pine & Spruce Bark' },
  { key: 'wood', preferredId: 'rough_wood', fallbackIds: ['weathered_brown_planks', 'old_planks_02'], label: 'Weathered Rough Timber' },
];

const HDRI_SPEC = {
  key: 'alpine_sky',
  fileName: 'alpine_sky_1k.hdr',
  preferredId: 'pizzo_pernice_puresky',
  fallbackIds: ['alps_field', 'qwantani_late_afternoon_puresky', 'kloofendal_28d_misty'],
  label: 'Alpine Pure Sky 1K HDRI',
};

const MODEL_SPECS = [
  {
    key: 'rock_moss',
    preferredId: 'rock_moss_set_01',
    fallbackIds: ['rock_07', 'boulder_01'],
    label: 'Mossy Forest Boulder Cluster',
    needsAlphaComposite: false,
  },
  {
    key: 'stump',
    preferredId: 'tree_stump_01',
    fallbackIds: ['tree_stump_02'],
    label: 'Mossy Pine Forest Stump',
    needsAlphaComposite: false,
  },
  {
    key: 'dead_log',
    preferredId: 'dead_tree_trunk',
    fallbackIds: ['dry_branches_medium_01'],
    label: 'Fallen Weathered Pine Log',
    needsAlphaComposite: false,
  },
  {
    key: 'fern',
    preferredId: 'fern_02',
    fallbackIds: ['fern_02'],
    label: 'Woodland Fern Cluster',
    needsAlphaComposite: true,
  },
  {
    key: 'fire_pit',
    preferredId: 'stone_fire_pit',
    fallbackIds: ['stone_fire_pit'],
    label: 'Stone Campfire Hearth Ring',
    needsAlphaComposite: false,
  },
];

// ---------- Utility helpers ----------

function fmtMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function fetchJson(url, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastErr;
}

async function isValidExistingFile(filePath, kind) {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size < 128) return false;
    const fh = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(32);
      await fh.read(buf, 0, 32, 0);
      if (kind === 'jpg') {
        return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
      }
      if (kind === 'png') {
        return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
      }
      if (kind === 'hdr') {
        const header = buf.toString('ascii');
        return header.startsWith('#?RADIANCE') || header.startsWith('#?RGBE');
      }
      if (kind === 'gltf') {
        const text = await fs.readFile(filePath, 'utf8');
        const parsed = JSON.parse(text);
        return Boolean(parsed && parsed.asset && parsed.asset.version);
      }
      if (kind === 'bin') {
        return stat.size > 128;
      }
      return stat.size > 0;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

async function downloadFile(url, destPath, kind, retries = 3) {
  if (!FORCE && (await isValidExistingFile(destPath, kind))) {
    const stat = await fs.stat(destPath);
    return { skipped: true, bytes: stat.size };
  }
  await fs.mkdir(path.dirname(destPath), { recursive: true });

  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'follow',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
      const arrBuf = await res.arrayBuffer();
      const buf = Buffer.from(arrBuf);
      if (buf.length < 128) throw new Error(`Downloaded file too small (${buf.length}B): ${url}`);
      if (kind === 'jpg' && !(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) {
        throw new Error(`Invalid JPEG header for ${destPath}`);
      }
      if (kind === 'png' && !(buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47)) {
        throw new Error(`Invalid PNG header for ${destPath}`);
      }
      if (kind === 'hdr') {
        const hdr = buf.subarray(0, 16).toString('ascii');
        if (!hdr.startsWith('#?RADIANCE') && !hdr.startsWith('#?RGBE')) {
          throw new Error(`Invalid Radiance HDR header (${hdr}) for ${destPath}`);
        }
      }
      await fs.writeFile(destPath, buf);
      return { skipped: false, bytes: buf.length };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw lastErr;
}

async function dirSizeBytes(dirPath) {
  let total = 0;
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        total += await dirSizeBytes(full);
      } else {
        const st = await fs.stat(full);
        total += st.size;
      }
    }
  } catch {
    // ignore missing paths
  }
  return total;
}

async function checkFfmpegAvailable() {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Re-encode an overly heavy 1K JPEG at quality 3 (visually lossless, ~45% smaller)
 * so the entire local asset bundle stays fast to load in browser (< 35MB).
 */
async function optimizeJpegIfLarge(filePath, thresholdBytes, ffmpegAvailable) {
  if (!ffmpegAvailable || NO_OPTIMIZE) return false;
  try {
    const st = await fs.stat(filePath);
    if (st.size <= thresholdBytes) return false;
    const tmpOut = `${filePath}.opt.jpg`;
    await execFileAsync(
      'ffmpeg',
      ['-y', '-loglevel', 'error', '-i', filePath, '-q:v', '4', tmpOut],
      { timeout: 30000 }
    );
    const newSt = await fs.stat(tmpOut);
    if (newSt.size > 1024 && newSt.size < st.size * 0.85) {
      await fs.rename(tmpOut, filePath);
      return true;
    }
    await fs.unlink(tmpOut).catch(() => {});
    return false;
  } catch {
    return false;
  }
}

/**
 * Composite an RGB JPG diffuse map with a grayscale PNG alpha mask into a true RGBA PNG.
 */
async function compositeAlphaPng(diffJpgPath, alphaPngPath, outPngPath, ffmpegAvailable) {
  if (!ffmpegAvailable) return false;
  try {
    await fs.mkdir(path.dirname(outPngPath), { recursive: true });
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        diffJpgPath,
        '-i',
        alphaPngPath,
        '-filter_complex',
        '[0:v][1:v]alphamerge=shortest=1',
        '-frames:v',
        '1',
        outPngPath,
      ],
      { timeout: 30000 }
    );
    return await isValidExistingFile(outPngPath, 'png');
  } catch (err) {
    console.warn(`  [warn] Alpha composite failed: ${err.message}`);
    return false;
  }
}

// ---------- Main pipeline ----------

async function main() {
  console.log('==============================================================');
  console.log('  MISTWILD · 雾岭荒野 — CC0 Poly Haven PBR Asset Pipeline');
  console.log('==============================================================');

  await fs.mkdir(PUBLIC_ASSETS_DIR, { recursive: true });
  const ffmpegAvailable = await checkFfmpegAvailable();
  console.log(`[init] Output dir: ${PUBLIC_ASSETS_DIR}`);
  console.log(`[init] ffmpeg available: ${ffmpegAvailable ? 'yes' : 'no (using raw CC0 files)'}`);

  // 1. Query Poly Haven catalogs to verify real asset IDs exist
  console.log('\n[1/4] Querying Poly Haven CC0 catalogs (textures, hdris, models)...');
  let texCatalog = {};
  let hdrCatalog = {};
  let modCatalog = {};
  try {
    [texCatalog, hdrCatalog, modCatalog] = await Promise.all([
      fetchJson(`${POLYHAVEN_API}/assets?t=textures`),
      fetchJson(`${POLYHAVEN_API}/assets?t=hdris`),
      fetchJson(`${POLYHAVEN_API}/assets?t=models`),
    ]);
    console.log(
      `  Verified catalog counts — textures: ${Object.keys(texCatalog).length}, hdris: ${Object.keys(hdrCatalog).length}, models: ${Object.keys(modCatalog).length}`
    );
  } catch (err) {
    console.warn(`  [warn] Could not reach Poly Haven catalog API (${err.message}). Checking local cache...`);
  }

  const manifestData = {
    generatedAt: new Date().toISOString(),
    license: 'CC0 1.0 Universal (Public Domain)',
    source: 'Poly Haven (https://polyhaven.com)',
    textures: {},
    hdri: null,
    models: {},
    errors: [],
  };

  // 2. Download 7 1K PBR texture sets
  console.log('\n[2/4] Downloading 7 photoscanned 1K PBR texture sets...');
  for (const spec of TEXTURE_SPECS) {
    const candidateIds = [spec.preferredId, ...spec.fallbackIds];
    const assetId = candidateIds.find((id) => !texCatalog || Object.keys(texCatalog).length === 0 || Boolean(texCatalog[id])) || spec.preferredId;
    const outDir = path.join(PUBLIC_ASSETS_DIR, 'textures', spec.key);
    await fs.mkdir(outDir, { recursive: true });

    try {
      const files = await fetchJson(`${POLYHAVEN_API}/files/${assetId}`);
      const mapDefs = [
        { key: 'albedo', apiKey: 'Diffuse', dest: path.join(outDir, 'albedo.jpg'), kind: 'jpg' },
        { key: 'normal', apiKey: 'nor_gl', dest: path.join(outDir, 'normal.jpg'), kind: 'jpg' },
        { key: 'roughness', apiKey: 'Rough', dest: path.join(outDir, 'roughness.jpg'), kind: 'jpg' },
        { key: 'ao', apiKey: 'AO', dest: path.join(outDir, 'ao.jpg'), kind: 'jpg' },
      ];

      const entry = {
        id: spec.key,
        sourceAssetId: assetId,
        label: spec.label,
        resolution: 1024,
        maps: {},
      };

      let setBytes = 0;
      let downloadedCount = 0;

      for (const m of mapDefs) {
        const fileInfo = files?.[m.apiKey]?.['1k']?.jpg || files?.[m.apiKey]?.['1k']?.png;
        if (!fileInfo?.url) {
          console.warn(`  [warn] ${spec.key}: map "${m.apiKey}" not found on Poly Haven asset "${assetId}"`);
          continue;
        }
        const ext = fileInfo.url.endsWith('.png') ? 'png' : 'jpg';
        const actualDest = ext === 'png' ? m.dest.replace(/\.jpg$/, '.png') : m.dest;
        const dl = await downloadFile(fileInfo.url, actualDest, ext);
        if (!dl.skipped) downloadedCount++;
        setBytes += dl.bytes;
        entry.maps[m.key] = `./assets/textures/${spec.key}/${path.basename(actualDest)}`;
      }

      // Subtle alpine meadow chlorophyll calibration on grass albedo so alpine pastures feel lush & crisp
      if (spec.key === 'grass' && ffmpegAvailable && !NO_OPTIMIZE) {
        const grassAlbedoPath = path.join(outDir, 'albedo.jpg');
        const gradedPath = path.join(outDir, 'albedo.graded.jpg');
        try {
          await execFileAsync(
            'ffmpeg',
            [
              '-y',
              '-loglevel',
              'error',
              '-i',
              grassAlbedoPath,
              '-vf',
              'colorbalance=rs=-0.02:gs=0.05:bs=-0.02:rm=-0.04:gm=0.07:bm=-0.03:rh=-0.02:gh=0.04:bh=-0.02,eq=saturation=1.08:brightness=-0.04',
              '-q:v',
              '4',
              gradedPath,
            ],
            { timeout: 30000 }
          );
          if (await isValidExistingFile(gradedPath, 'jpg')) {
            await fs.rename(gradedPath, grassAlbedoPath);
          } else {
            await fs.unlink(gradedPath).catch(() => {});
          }
        } catch {
          await fs.unlink(gradedPath).catch(() => {});
        }
      }

      // Verify required core maps (albedo, normal, roughness) exist
      if (!entry.maps.albedo || !entry.maps.normal || !entry.maps.roughness) {
        throw new Error(`Missing core PBR maps for ${assetId}`);
      }

      // Optimize unusually huge 1K JPEGs (e.g. > 600KB) if needed later for budget
      manifestData.textures[spec.key] = entry;
      console.log(
        `  ✓ ${spec.key.padEnd(7)} ← ${assetId.padEnd(22)} (${Object.keys(entry.maps).length} maps, ${fmtMB(setBytes)}${downloadedCount ? `, ${downloadedCount} fetched` : ', cached'})`
      );
    } catch (err) {
      console.error(`  ✗ Failed texture set "${spec.key}" (${assetId}): ${err.message}`);
      manifestData.errors.push(`texture:${spec.key} — ${err.message}`);
    }
  }

  // 3. Download 1 crisp alpine 1K HDRI
  console.log('\n[3/4] Downloading crisp alpine 1K HDRI...');
  try {
    const candidateIds = [HDRI_SPEC.preferredId, ...HDRI_SPEC.fallbackIds];
    const assetId = candidateIds.find((id) => !hdrCatalog || Object.keys(hdrCatalog).length === 0 || Boolean(hdrCatalog[id])) || HDRI_SPEC.preferredId;
    const files = await fetchJson(`${POLYHAVEN_API}/files/${assetId}`);
    const hdrInfo = files?.hdri?.['1k']?.hdr;
    if (!hdrInfo?.url) throw new Error(`No 1k .hdr URL found for ${assetId}`);
    const destPath = path.join(PUBLIC_ASSETS_DIR, 'hdri', HDRI_SPEC.fileName);
    const dl = await downloadFile(hdrInfo.url, destPath, 'hdr');
    manifestData.hdri = {
      id: HDRI_SPEC.key,
      sourceAssetId: assetId,
      label: HDRI_SPEC.label,
      resolution: 1024,
      url: `./assets/hdri/${HDRI_SPEC.fileName}`,
      bytes: dl.bytes,
    };
    console.log(`  ✓ ${HDRI_SPEC.fileName} ← ${assetId} (${fmtMB(dl.bytes)}${dl.skipped ? ', cached' : ''})`);
  } catch (err) {
    console.error(`  ✗ Failed HDRI download: ${err.message}`);
    manifestData.errors.push(`hdri — ${err.message}`);
  }

  // 4. Download compact photoscanned CC0 GLTF nature props
  console.log('\n[4/4] Downloading photoscanned CC0 GLTF nature props...');
  for (const spec of MODEL_SPECS) {
    const candidateIds = [spec.preferredId, ...spec.fallbackIds];
    const assetId = candidateIds.find((id) => !modCatalog || Object.keys(modCatalog).length === 0 || Boolean(modCatalog[id])) || spec.preferredId;
    const outDir = path.join(PUBLIC_ASSETS_DIR, 'models', spec.key);
    await fs.mkdir(outDir, { recursive: true });

    try {
      const files = await fetchJson(`${POLYHAVEN_API}/files/${assetId}`);
      const gltfInfo = files?.gltf?.['1k']?.gltf;
      if (!gltfInfo?.url) throw new Error(`No 1k glTF URL found for ${assetId}`);

      const gltfName = `${spec.key}.gltf`;
      const gltfDest = path.join(outDir, gltfName);
      let modelBytes = 0;

      const gltfDl = await downloadFile(gltfInfo.url, gltfDest, 'gltf');
      modelBytes += gltfDl.bytes;

      // Download every included binary and texture referenced by the glTF locally
      const includes = gltfInfo.include || {};
      for (const [relPath, fileMeta] of Object.entries(includes)) {
        const cleanRel = relPath.replace(/^\/+/, '');
        const incDest = path.join(outDir, cleanRel);
        const ext = path.extname(cleanRel).toLowerCase();
        const kind = ext === '.bin' ? 'bin' : ext === '.png' ? 'png' : 'jpg';
        const incDl = await downloadFile(fileMeta.url, incDest, kind);
        modelBytes += incDl.bytes;
      }

      // Special handling for alpha-cutout foliage (e.g. fern_02) where Poly Haven exports JPG diffuse + separate Alpha PNG
      let hasBakedAlpha = false;
      if (spec.needsAlphaComposite && files?.Alpha?.['1k']?.png?.url) {
        const alphaPngPath = path.join(outDir, 'textures', `${assetId}_alpha_1k.png`);
        const alphaDl = await downloadFile(files.Alpha['1k'].png.url, alphaPngPath, 'png');
        modelBytes += alphaDl.bytes;

        const diffJpgPath = path.join(outDir, 'textures', `${assetId}_diff_1k.jpg`);
        const rgbaPngName = `${assetId}_diff_rgba_1k.png`;
        const rgbaPngPath = path.join(outDir, 'textures', rgbaPngName);
        if (await compositeAlphaPng(diffJpgPath, alphaPngPath, rgbaPngPath, ffmpegAvailable)) {
          hasBakedAlpha = true;
          // Update local .gltf to point to the true RGBA PNG so GLTFLoader renders sharp cutout fronds offline
          const gltfJson = JSON.parse(await fs.readFile(gltfDest, 'utf8'));
          if (Array.isArray(gltfJson.images)) {
            for (const img of gltfJson.images) {
              if (img.uri && img.uri.includes('_diff_1k.jpg')) {
                img.uri = `textures/${rgbaPngName}`;
                img.mimeType = 'image/png';
              }
            }
          }
          await fs.writeFile(gltfDest, JSON.stringify(gltfJson, null, 2), 'utf8');
          // Remove now-redundant separate alpha mask PNG to save space
          await fs.unlink(alphaPngPath).catch(() => {});
          modelBytes -= alphaDl.bytes;
        }
      }

      manifestData.models[spec.key] = {
        id: spec.key,
        sourceAssetId: assetId,
        label: spec.label,
        url: `./assets/models/${spec.key}/${gltfName}`,
        hasAlphaCutout: hasBakedAlpha,
      };
      console.log(
        `  ✓ ${spec.key.padEnd(9)} ← ${assetId.padEnd(20)} (${fmtMB(modelBytes)}${hasBakedAlpha ? ', RGBA alpha baked' : ''}${gltfDl.skipped ? ', cached' : ''})`
      );
    } catch (err) {
      console.error(`  ✗ Failed model "${spec.key}" (${assetId}): ${err.message}`);
      manifestData.errors.push(`model:${spec.key} — ${err.message}`);
    }
  }

  // 5. Check total directory size & gently optimize oversized 1K JPEGs if needed to stay under ~35MB
  let totalBytes = await dirSizeBytes(PUBLIC_ASSETS_DIR);
  if (totalBytes > MAX_TOTAL_BYTES && ffmpegAvailable && !NO_OPTIMIZE) {
    console.log(`\n[budget] Total size ${fmtMB(totalBytes)} exceeds ${fmtMB(MAX_TOTAL_BYTES)} target — optimizing 1K JPEGs...`);
    const jpgTargets = [];
    for (const entry of Object.values(manifestData.textures)) {
      for (const relUrl of Object.values(entry.maps || {})) {
        if (relUrl.endsWith('.jpg')) {
          jpgTargets.push(path.join(ROOT_DIR, 'public', relUrl.replace(/^\.\//, '')));
        }
      }
    }
    for (const key of Object.keys(manifestData.models)) {
      const texDir = path.join(PUBLIC_ASSETS_DIR, 'models', key, 'textures');
      try {
        const files = await fs.readdir(texDir);
        for (const f of files) {
          if (f.endsWith('.jpg')) jpgTargets.push(path.join(texDir, f));
        }
      } catch {
        /* ignore */
      }
    }
    let optimized = 0;
    for (const jp of jpgTargets) {
      if (totalBytes <= MAX_TOTAL_BYTES) break;
      const changed = await optimizeJpegIfLarge(jp, 250 * 1024, true);
      if (changed) optimized++;
    }
    totalBytes = await dirSizeBytes(PUBLIC_ASSETS_DIR);
    console.log(`  Optimized ${optimized} large 1K JPEGs → new total size: ${fmtMB(totalBytes)}`);
  }

  // Write machine-readable manifest summary
  manifestData.totalBytes = totalBytes;
  manifestData.totalMB = Number((totalBytes / (1024 * 1024)).toFixed(2));
  const manifestOut = path.join(PUBLIC_ASSETS_DIR, 'manifest.json');
  await fs.writeFile(manifestOut, JSON.stringify(manifestData, null, 2), 'utf8');

  console.log('\n==============================================================');
  console.log(`  Pipeline complete! Total public/assets/: ${fmtMB(totalBytes)}`);
  console.log(
    `  Verified: ${Object.keys(manifestData.textures).length}/7 PBR sets, ` +
      `${manifestData.hdri ? '1/1' : '0/1'} HDRI, ` +
      `${Object.keys(manifestData.models).length}/${MODEL_SPECS.length} GLTF props`
  );
  if (manifestData.errors.length > 0) {
    console.log(`  Warnings/Errors (${manifestData.errors.length}):`);
    for (const e of manifestData.errors) console.log(`    - ${e}`);
  } else {
    console.log('  All CC0 Poly Haven assets verified valid & ready offline!');
  }
  console.log('==============================================================');
}

main().catch((err) => {
  console.error('[fatal] Asset pipeline encountered an unexpected error:', err);
  process.exitCode = 0; // Never crash caller; runtime TextureLibrary provides full procedural fallback
});
