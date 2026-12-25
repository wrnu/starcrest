#!/usr/bin/env node
/**
 * Starcrest v3 — CC0 Photogrammetry & Alpine HDRI Fetcher (STARCREST-010)
 *
 * Fetches verified CC0 assets from Poly Haven API into assets_raw/cc0/
 * (gitignored), copies the alpine HDRI into public/env/, and generates
 * ASSETS_ATTRIBUTION.md.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(PROJECT_ROOT, 'assets_raw', 'cc0');
const PUBLIC_ENV_DIR = path.join(PROJECT_ROOT, 'public', 'env');
const FORCE = process.argv.includes('--force');

fs.mkdirSync(RAW_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_ENV_DIR, { recursive: true });

const HDRI_SPEC = {
  id: 'alps_field',
  fallbackId: 'bergen',
  resolution: '2k',
  outName: 'alps_field_2k.hdr',
};

const TEXTURE_SPECS = [
  { id: 'snow_02', role: 'Terrain Biome 0 — Alpine Snow', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'dark_rock_02', role: 'Terrain Biome 1 — Fractured Alpine Granite Cliff & Sculpted Rocks', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'aerial_grass_rock', role: 'Terrain Biome 2 — Sub-Alpine Mossy Rocky Meadow', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'brushed_concrete_03', role: 'Terrain Biome 3 — Base Concrete Apron & Trim Sheet', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'pine_bark', role: 'Alpine Pine Trunk Bark', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm'] },
  { id: 'metal_plate_02', role: 'Machined Brushed Steel / Gunmetal (Weapons, Trooper Hardware, Base Trim)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'blue_metal_plate', role: 'Scratched Anodized Alloy Sheet (Weapon Receivers, Trooper Armor, Base Trim)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'rubber_tiles', role: 'Matte Tactical Polymer / Knurled Grip & Ballistic Undersuit', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
];

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StarcrestAssetPipeline/3.0 (CC0 game asset fetcher)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, destPath) {
  if (!FORCE && fs.existsSync(destPath) && fs.statSync(destPath).size > 1024) {
    return false;
  }
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StarcrestAssetPipeline/3.0 (CC0 game asset fetcher)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, buf);
  return true;
}

function pickFormat(resObj, preferPng) {
  if (!resObj) return null;
  if (preferPng && resObj.png?.url) return { ext: 'png', url: resObj.png.url };
  if (resObj.jpg?.url) return { ext: 'jpg', url: resObj.jpg.url };
  if (resObj.png?.url) return { ext: 'png', url: resObj.png.url };
  if (resObj.exr?.url) return { ext: 'exr', url: resObj.exr.url };
  return null;
}

async function main() {
  console.log('=== Starcrest v3 — Fetching Poly Haven CC0 Assets ===');
  const attributions = [];

  // 1. Alpine HDRI
  let hdriId = HDRI_SPEC.id;
  let hdriFiles;
  try {
    hdriFiles = await fetchJson(`https://api.polyhaven.com/files/${hdriId}`);
  } catch {
    hdriId = HDRI_SPEC.fallbackId;
    hdriFiles = await fetchJson(`https://api.polyhaven.com/files/${hdriId}`);
  }
  const hdriInfo = await fetchJson(`https://api.polyhaven.com/info/${hdriId}`).catch(() => ({}));
  const hdrUrl =
    hdriFiles?.hdri?.[HDRI_SPEC.resolution]?.hdr?.url ||
    hdriFiles?.hdri?.['2k']?.hdr?.url ||
    hdriFiles?.hdri?.['1k']?.hdr?.url;
  if (!hdrUrl) throw new Error(`No .hdr URL found for Poly Haven asset "${hdriId}"`);

  const rawHdrPath = path.join(RAW_DIR, 'env', HDRI_SPEC.outName);
  const publicHdrPath = path.join(PUBLIC_ENV_DIR, HDRI_SPEC.outName);
  const downloadedHdr = await downloadFile(hdrUrl, rawHdrPath);
  fs.copyFileSync(rawHdrPath, publicHdrPath);
  const hdrKB = (fs.statSync(publicHdrPath).size / 1024).toFixed(1);
  console.log(`  [HDRI] ${hdriId} (${HDRI_SPEC.resolution}) -> public/env/${HDRI_SPEC.outName} (${hdrKB} KB) ${downloadedHdr ? '[downloaded]' : '[cached]'}`);

  attributions.push({
    id: hdriId,
    name: hdriInfo.name || hdriId,
    role: 'Alpine Sky & PMREM IBL Environment (2K HDR)',
    authors: Object.keys(hdriInfo.authors || {}).join(', ') || 'Poly Haven',
    url: `https://polyhaven.com/a/${hdriId}`,
  });

  // 2. PBR Textures
  for (const spec of TEXTURE_SPECS) {
    const files = await fetchJson(`https://api.polyhaven.com/files/${spec.id}`);
    const info = await fetchJson(`https://api.polyhaven.com/info/${spec.id}`).catch(() => ({}));
    const assetDir = path.join(RAW_DIR, spec.id);
    fs.mkdirSync(assetDir, { recursive: true });

    const manifest = { id: spec.id, resolution: spec.resolution, maps: {} };

    for (const mapKey of spec.maps) {
      // Poly Haven uses 'Diffuse' (or 'diff') and 'Displacement' (or 'disp')
      const entry =
        files[mapKey] ||
        (mapKey === 'Diffuse' ? files.diff : null) ||
        (mapKey === 'Displacement' ? files.disp : null);
      if (!entry) {
        console.warn(`  [WARN] ${spec.id}: map "${mapKey}" not available`);
        continue;
      }
      const resEntry = entry[spec.resolution] || entry['2k'] || entry['1k'];
      const preferPng = mapKey !== 'Diffuse';
      const picked = pickFormat(resEntry, preferPng);
      if (!picked) {
        console.warn(`  [WARN] ${spec.id}: no usable format for "${mapKey}"`);
        continue;
      }
      const outFile = path.join(assetDir, `${mapKey}.${picked.ext}`);
      const didDownload = await downloadFile(picked.url, outFile);
      manifest.maps[mapKey] = path.basename(outFile);
      const kb = (fs.statSync(outFile).size / 1024).toFixed(0);
      console.log(`  [TEX] ${spec.id}/${mapKey}.${picked.ext} (${kb} KB) ${didDownload ? '[downloaded]' : '[cached]'}`);
    }

    fs.writeFileSync(path.join(assetDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    attributions.push({
      id: spec.id,
      name: info.name || spec.id,
      role: spec.role,
      authors: Object.keys(info.authors || {}).join(', ') || 'Poly Haven',
      url: `https://polyhaven.com/a/${spec.id}`,
    });
  }

  // 3. Write ASSETS_ATTRIBUTION.md
  const lines = [
    '# Starcrest Assets Attribution',
    '',
    'All third-party surface textures and sky environments used in Starcrest v5 are sourced under the **CC0 1.0 Universal (Public Domain Dedication)** license from [Poly Haven](https://polyhaven.com/).',
    'All 3D characters, weapons, outpost structures, and gameplay geometry are original Starcrest creations.',
    '',
    '| Asset ID | Title | Usage in Starcrest v5 | Authors | License | Source |',
    '| :--- | :--- | :--- | :--- | :--- | :--- |',
    ...attributions.map(
      (a) => `| \`${a.id}\` | ${a.name} | ${a.role} | ${a.authors} | CC0 1.0 | [Poly Haven](${a.url}) |`
    ),
    '',
    '## Runtime Decoders',
    '- **Basis Universal KTX2 Transcoder** (`public/decoders/basis/`): Apache-2.0, bundled from `three@0.172.0`.',
    '- **Meshoptimizer Decoder** (`public/decoders/meshopt_decoder.module.js`): MIT, bundled from `three@0.172.0`.',
    '',
  ];
  fs.writeFileSync(path.join(PROJECT_ROOT, 'ASSETS_ATTRIBUTION.md'), lines.join('\n'));
  console.log('Wrote ASSETS_ATTRIBUTION.md');
}

main().catch((err) => {
  console.error('[fetch_cc0_assets] FAILED:', err);
  process.exit(1);
});
