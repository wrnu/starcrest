#!/usr/bin/env node
/**
 * Starcrest v16.1 (STARCREST-106) — CC0 Photogrammetry & 3× Per-Biome 1K HDRI Fetcher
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

const HDRI_SPECS = [
  {
    biome: 'alpine',
    id: 'alps_field',
    fallbackId: 'bergen',
    resolution: '1k',
    outName: 'mistfall_alpine_1k.hdr',
    role: 'Mistfall Valley Alpine Sky & PMREM IBL Environment (1K HDR)',
  },
  {
    biome: 'canyon',
    id: 'kloppenheim_02_puresky',
    fallbackId: 'evening_road_01_puresky',
    resolution: '1k',
    outName: 'skybridge_twilight_1k.hdr',
    role: 'Skybridge Canyon Twilight Sky & PMREM IBL Environment (1K HDR)',
  },
  {
    biome: 'mesa',
    id: 'syferfontein_1d_clear_puresky',
    fallbackId: 'sandsloot',
    resolution: '1k',
    outName: 'sunscorch_desert_1k.hdr',
    role: 'Sunscorch Basin Desert Sky & PMREM IBL Environment (1K HDR)',
  },
];

const TEXTURE_SPECS = [
  { id: 'snow_02', role: 'Terrain Biome 0 — Alpine Snow', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'dark_rock_02', role: 'Terrain Biome 1 — Fractured Alpine Granite Cliff & Sculpted Rocks', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'aerial_grass_rock', role: 'Terrain Biome 2 — Sub-Alpine Mossy Rocky Meadow', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'brushed_concrete_03', role: 'Terrain Biome 3 — Base Concrete Apron & Matte Architectural Trim', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'concrete_wall_008', role: 'Architectural Brutalist Cast Concrete (Base Plinths, Buttresses, Skybridge Piers)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'painted_metal_shutter', role: 'Weathered Painted Military Armor & Composite Cladding (Bases, Vehicles, Troopers)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'rusty_metal_02', role: 'Weathered Industrial Steel Grime & Exhaust Soot Micro-Detail (Props, Vehicles)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'denim_fabric', role: 'Woven Ballistic Kevlar / Tactical Undersuit & Glove Micro-Weave', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'pine_bark', role: 'Alpine Pine Trunk Bark', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm'] },
  { id: 'metal_plate_02', role: 'Machined Brushed Steel / Gunmetal (Weapons, Trooper Hardware, Base Trim)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'blue_metal_plate', role: 'Scratched Anodized Alloy Sheet (Weapon Receivers, Trooper Armor, Vehicles)', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
  { id: 'rubber_tiles', role: 'Matte Tactical Polymer / Anti-Slip Decking & Stippled Grip Rubber', resolution: '2k', maps: ['Diffuse', 'nor_gl', 'arm', 'Displacement'] },
];

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StarcrestAssetPipeline/16.1 (CC0 game asset fetcher)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, destPath) {
  if (!FORCE && fs.existsSync(destPath) && fs.statSync(destPath).size > 1024) {
    return false;
  }
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StarcrestAssetPipeline/16.1 (CC0 game asset fetcher)' },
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
  console.log('=== Starcrest v16.1 — Fetching 3 Per-Biome Poly Haven CC0 1K HDRIs & Photogrammetry Textures ===');
  const attributions = [];

  const legacyHdr = path.join(PUBLIC_ENV_DIR, 'alps_field_2k.hdr');
  if (fs.existsSync(legacyHdr)) {
    fs.rmSync(legacyHdr);
    console.log('  [CLEAN] Removed legacy public/env/alps_field_2k.hdr');
  }

  for (const spec of HDRI_SPECS) {
    let hdriId = spec.id;
    let hdriFiles;
    try {
      hdriFiles = await fetchJson(`https://api.polyhaven.com/files/${hdriId}`);
    } catch {
      hdriId = spec.fallbackId;
      hdriFiles = await fetchJson(`https://api.polyhaven.com/files/${hdriId}`);
    }
    const hdriInfo = await fetchJson(`https://api.polyhaven.com/info/${hdriId}`).catch(() => ({}));
    const hdrUrl =
      hdriFiles?.hdri?.[spec.resolution]?.hdr?.url ||
      hdriFiles?.hdri?.['1k']?.hdr?.url ||
      hdriFiles?.hdri?.['2k']?.hdr?.url;
    if (!hdrUrl) throw new Error(`No .hdr URL found for Poly Haven asset "${hdriId}"`);

    const rawHdrPath = path.join(RAW_DIR, 'env', spec.outName);
    const publicHdrPath = path.join(PUBLIC_ENV_DIR, spec.outName);
    const downloadedHdr = await downloadFile(hdrUrl, rawHdrPath);
    fs.copyFileSync(rawHdrPath, publicHdrPath);
    const hdrKB = (fs.statSync(publicHdrPath).size / 1024).toFixed(1);
    console.log(`  [HDRI:${spec.biome}] ${hdriId} (${spec.resolution}) -> public/env/${spec.outName} (${hdrKB} KB) ${downloadedHdr ? '[downloaded]' : '[cached]'}`);

    attributions.push({
      id: hdriId,
      name: hdriInfo.name || hdriId,
      role: spec.role,
      authors: Object.keys(hdriInfo.authors || {}).join(', ') || 'Poly Haven',
      url: `https://polyhaven.com/a/${hdriId}`,
    });
  }

  for (const spec of TEXTURE_SPECS) {
    const files = await fetchJson(`https://api.polyhaven.com/files/${spec.id}`);
    const info = await fetchJson(`https://api.polyhaven.com/info/${spec.id}`).catch(() => ({}));
    const assetDir = path.join(RAW_DIR, spec.id);
    fs.mkdirSync(assetDir, { recursive: true });
    const manifest = { id: spec.id, resolution: spec.resolution, maps: {} };

    for (const mapKey of spec.maps) {
      const entry =
        files[mapKey] ||
        (mapKey === 'Diffuse' ? files.diff : null) ||
        (mapKey === 'Displacement' ? files.disp : null);
      if (!entry) continue;
      const resEntry = entry[spec.resolution] || entry['2k'] || entry['1k'];
      const preferPng = mapKey !== 'Diffuse';
      const picked = pickFormat(resEntry, preferPng);
      if (!picked) continue;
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

  const lines = [
    '# Starcrest Assets Attribution',
    '',
    'All third-party surface textures and per-biome sky environments used in Starcrest v16.1 are sourced under the **CC0 1.0 Universal (Public Domain Dedication)** license from [Poly Haven](https://polyhaven.com/).',
    'All 3D characters, weapons, vehicles, outpost structures, and gameplay geometry are original Starcrest creations.',
    '',
    '| Asset ID | Title | Usage in Starcrest v16.1 | Authors | License | Source |',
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
