#!/usr/bin/env node
/**
 * Starcrest v3 — Terrain 4-Layer KTX2 Texture Array Builder (STARCREST-010)
 *
 * Resizes the 4 CC0 terrain biomes (snow_02, cliff_side, forest_ground_04,
 * brushed_concrete_03) to 1024x1024, packs linear ORH (R=AO, G=Roughness,
 * B=Height/Displacement), and encodes 3 true 4-layer KTX2 texture arrays:
 *   - public/textures/terrain_albedo.ktx2 (ETC1S, sRGB, mipmapped)
 *   - public/textures/terrain_normal.ktx2 (UASTC + Zstd, linear, mipmapped)
 *   - public/textures/terrain_orh.ktx2    (UASTC + Zstd, linear, mipmapped)
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { read as readKtx } from 'ktx-parse';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CC0_DIR = path.join(PROJECT_ROOT, 'assets_raw', 'cc0');
const STAGE_DIR = path.join(PROJECT_ROOT, 'assets_raw', 'terrain_stage');
const OUT_DIR = path.join(PROJECT_ROOT, 'public', 'textures');
const KTX_BIN = path.join(PROJECT_ROOT, '.tools', 'ktx', 'bin', 'toktx');
const KTX_LIB = path.join(PROJECT_ROOT, '.tools', 'ktx', 'lib');

const ALBEDO_SIZE = 2048;
const DATA_SIZE = 1024;
const BIOMES = [
  'snow_02',
  'dark_rock_02',
  'aerial_grass_rock',
  'brushed_concrete_03',
];

fs.mkdirSync(STAGE_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

function findMap(biomeDir, baseName) {
  for (const ext of ['png', 'jpg', 'jpeg']) {
    const p = path.join(biomeDir, `${baseName}.${ext}`);
    if (fs.existsSync(p)) return p;
  }
  throw new Error(`Missing map ${baseName} in ${biomeDir}`);
}

function ensureToktx() {
  if (fs.existsSync(KTX_BIN)) return KTX_BIN;
  const toolsDir = path.join(PROJECT_ROOT, '.tools', 'ktx');
  const pkgPath = path.join(PROJECT_ROOT, '.tools', 'ktx.pkg');
  const expandedDir = path.join(PROJECT_ROOT, '.tools', 'ktx_expanded');
  fs.mkdirSync(toolsDir, { recursive: true });
  console.log('Downloading KTX-Software v4.4.2 (arm64, zero-sudo)...');
  execFileSync('curl', [
    '-fsSL', '-o', pkgPath,
    'https://github.com/KhronosGroup/KTX-Software/releases/download/v4.4.2/KTX-Software-4.4.2-Darwin-arm64.pkg',
  ], { stdio: 'inherit' });
  fs.rmSync(expandedDir, { recursive: true, force: true });
  execFileSync('pkgutil', ['--expand-full', pkgPath, expandedDir], { stdio: 'inherit' });
  fs.mkdirSync(path.join(toolsDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(toolsDir, 'lib'), { recursive: true });
  execFileSync('bash', ['-c', `
    find "${expandedDir}" -type f \\( -name toktx -o -name ktx -o -name ktxinfo -o -name ktxsc \\) -exec cp -f {} "${toolsDir}/bin/" \\;
    find "${expandedDir}" \\( -type f -o -type l \\) -name "libktx*.dylib" -exec cp -a {} "${toolsDir}/lib/" \\;
    chmod +x "${toolsDir}/bin/"*
  `], { stdio: 'inherit' });
  fs.rmSync(pkgPath, { force: true });
  fs.rmSync(expandedDir, { recursive: true, force: true });
  return KTX_BIN;
}

function runToktx(args) {
  const bin = ensureToktx();
  const env = {
    ...process.env,
    DYLD_LIBRARY_PATH: KTX_LIB + (process.env.DYLD_LIBRARY_PATH ? `:${process.env.DYLD_LIBRARY_PATH}` : ''),
  };
  execFileSync(bin, args, { stdio: 'inherit', env });
}

async function prepareBiomeLayers() {
  const albedoFiles = [];
  const normalFiles = [];
  const orhFiles = [];

  for (let i = 0; i < BIOMES.length; i++) {
    const id = BIOMES[i];
    const dir = path.join(CC0_DIR, id);
    const diffPath = findMap(dir, 'Diffuse');
    const norPath = findMap(dir, 'nor_gl');
    const armPath = findMap(dir, 'arm');
    const dispPath = findMap(dir, 'Displacement');

    const albedoOut = path.join(STAGE_DIR, `layer_${i}_${id}_albedo.png`);
    const normalOut = path.join(STAGE_DIR, `layer_${i}_${id}_normal.png`);
    const orhOut = path.join(STAGE_DIR, `layer_${i}_${id}_orh.png`);

    // 1. Albedo (1024x1024 RGB sRGB)
    if (id === 'snow_02' || id === 'dark_rock_02' || id === 'aerial_grass_rock') {
      const rawBuf = await sharp(diffPath)
        .resize(ALBEDO_SIZE, ALBEDO_SIZE, { kernel: 'lanczos3' })
        .removeAlpha()
        .raw()
        .toBuffer();
      for (let p = 0; p < rawBuf.length; p += 3) {
        const sr = rawBuf[p] / 255;
        const sg = rawBuf[p + 1] / 255;
        const sb = rawBuf[p + 2] / 255;
        let lr = sr <= 0.04045 ? sr / 12.92 : Math.pow((sr + 0.055) / 1.055, 2.4);
        let lg = sg <= 0.04045 ? sg / 12.92 : Math.pow((sg + 0.055) / 1.055, 2.4);
        let lb = sb <= 0.04045 ? sb / 12.92 : Math.pow((sb + 0.055) / 1.055, 2.4);
        if (id === 'snow_02') {
          // Crisp sunlit alpine snow (~215 sRGB mean, preserving micro-ripples)
          lr = Math.min(0.96, lr * 1.42 + 0.16);
          lg = Math.min(0.97, lg * 1.46 + 0.17);
          lb = Math.min(0.99, lb * 1.54 + 0.19);
        } else if (id === 'dark_rock_02') {
          // Cool fractured alpine slate-granite (desaturate warm brown cast + lift dark cliffs cleanly)
          const lum = 0.299 * lr + 0.587 * lg + 0.114 * lb;
          lr = Math.min(0.85, (lum + (lr - lum) * 0.28) * 1.95 + 0.012);
          lg = Math.min(0.85, (lum + (lg - lum) * 0.28) * 2.10 + 0.014);
          lb = Math.min(0.88, (lum + (lb - lum) * 0.28) * 2.35 + 0.018);
        } else if (id === 'aerial_grass_rock') {
          // Shift dry yellow-olive meadow toward rich cool mossy sub-alpine tundra + granite scree
          lr = Math.min(0.85, lr * 0.72);
          lg = Math.min(0.85, lg * 0.94);
          lb = Math.min(0.85, lb * 1.38 + 0.006);
        }
        const vals = [lr, lg, lb];
        for (let c = 0; c < 3; c++) {
          const v = Math.max(0, vals[c]);
          const outSrgb = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
          rawBuf[p + c] = Math.max(0, Math.min(255, Math.round(outSrgb * 255)));
        }
      }
      await sharp(rawBuf, { raw: { width: ALBEDO_SIZE, height: ALBEDO_SIZE, channels: 3 } })
        .png({ compressionLevel: 6 })
        .toFile(albedoOut);
    } else {
      await sharp(diffPath)
        .resize(ALBEDO_SIZE, ALBEDO_SIZE, { kernel: 'lanczos3' })
        .removeAlpha()
        .png({ compressionLevel: 6 })
        .toFile(albedoOut);
    }

    // 2. OpenGL Normal (1024x1024 RGB linear)
    await sharp(norPath)
      .resize(DATA_SIZE, DATA_SIZE, { kernel: 'lanczos3' })
      .removeAlpha()
      .png({ compressionLevel: 6 })
      .toFile(normalOut);

    // 3. Packed ORH: R = AO (arm.r), G = Roughness (arm.g), B = Height (disp.r)
    const armBuf = await sharp(armPath)
      .resize(DATA_SIZE, DATA_SIZE, { kernel: 'lanczos3' })
      .removeAlpha()
      .raw()
      .toBuffer();

    const dispBuf = await sharp(dispPath)
      .resize(DATA_SIZE, DATA_SIZE, { kernel: 'lanczos3' })
      .grayscale()
      .raw()
      .toBuffer();

    const orhRaw = Buffer.allocUnsafe(DATA_SIZE * DATA_SIZE * 3);
    for (let p = 0; p < DATA_SIZE * DATA_SIZE; p++) {
      const ao = armBuf[p * 3];
      const rough = armBuf[p * 3 + 1];
      const height = dispBuf[p];
      orhRaw[p * 3] = ao;
      orhRaw[p * 3 + 1] = rough;
      orhRaw[p * 3 + 2] = height;
    }

    await sharp(orhRaw, { raw: { width: DATA_SIZE, height: DATA_SIZE, channels: 3 } })
      .png({ compressionLevel: 6 })
      .toFile(orhOut);

    albedoFiles.push(albedoOut);
    normalFiles.push(normalOut);
    orhFiles.push(orhOut);
    console.log(`  [STAGE] Layer ${i} (${id}): ${ALBEDO_SIZE}x${ALBEDO_SIZE} albedo, ${DATA_SIZE}x${DATA_SIZE} nor_gl/ORH packed`);
  }

  return { albedoFiles, normalFiles, orhFiles };
}

function validateArrayKtx2(filePath, expectedLayers, expectedSize) {
  const buf = fs.readFileSync(filePath);
  const ktx = readKtx(new Uint8Array(buf));
  if (ktx.layerCount !== expectedLayers) {
    throw new Error(`${filePath}: expected ${expectedLayers} layers, got ${ktx.layerCount}`);
  }
  if (ktx.pixelWidth !== expectedSize || ktx.pixelHeight !== expectedSize) {
    throw new Error(`${filePath}: unexpected size ${ktx.pixelWidth}x${ktx.pixelHeight}`);
  }
  const mb = (buf.length / (1024 * 1024)).toFixed(2);
  console.log(
    `  [VERIFY] ${path.basename(filePath)}: ${ktx.pixelWidth}x${ktx.pixelHeight} x ${ktx.layerCount} layers, ${ktx.levels.length} mips, ${mb} MB`
  );
}

async function main() {
  console.log('=== Starcrest v3 — Building 4-Layer Terrain KTX2 Arrays ===');
  const { albedoFiles, normalFiles, orhFiles } = await prepareBiomeLayers();

  const albedoKtx = path.join(OUT_DIR, 'terrain_albedo.ktx2');
  const normalKtx = path.join(OUT_DIR, 'terrain_normal.ktx2');
  const orhKtx = path.join(OUT_DIR, 'terrain_orh.ktx2');

  console.log('Encoding terrain_albedo.ktx2 (ETC1S, sRGB, 4 layers, mipmaps)...');
  runToktx([
    '--t2', '--layers', '4', '--genmipmap',
    '--encode', 'etc1s', '--clevel', '3', '--qlevel', '245',
    '--assign_oetf', 'srgb',
    albedoKtx,
    ...albedoFiles,
  ]);

  console.log('Encoding terrain_normal.ktx2 (UASTC + Zstd 18, linear, 4 layers, mipmaps)...');
  runToktx([
    '--t2', '--layers', '4', '--genmipmap',
    '--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', '1.8', '--zcmp', '19',
    '--assign_oetf', 'linear',
    normalKtx,
    ...normalFiles,
  ]);

  console.log('Encoding terrain_orh.ktx2 (UASTC + Zstd 18, linear, 4 layers, mipmaps)...');
  runToktx([
    '--t2', '--layers', '4', '--genmipmap',
    '--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', '2.6', '--zcmp', '19',
    '--assign_oetf', 'linear',
    orhKtx,
    ...orhFiles,
  ]);

  validateArrayKtx2(albedoKtx, 4, ALBEDO_SIZE);
  validateArrayKtx2(normalKtx, 4, DATA_SIZE);
  validateArrayKtx2(orhKtx, 4, DATA_SIZE);
  console.log('=== Terrain KTX2 texture arrays ready! ===');
}

main().catch((err) => {
  console.error('[build_terrain_ktx2] FAILED:', err);
  process.exit(1);
});
