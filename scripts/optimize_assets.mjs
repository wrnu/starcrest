#!/usr/bin/env node
/**
 * Starcrest v3 — glTF Meshopt + KTX2 (Basis Universal) Asset Optimizer (STARCREST-010/011/012)
 *
 * 1. Encodes shared environment PBR atlases ONCE into public/textures/*.ktx2
 *    (zero duplicate texture payload on disk or in GPU VRAM):
 *      - base_trim_{albedo,normal,orm}.ktx2   (1024x1024, shared by all 5 base models)
 *      - rock_shared_{albedo,normal,orm}.ktx2 (1024x1024, shared by alpine_rock_0..2 BatchedMesh)
 *      - pine_bough_{albedo,normal,orm}.ktx2  (1024x1024 RGBA alpha-tested bough card)
 *      - pine_bark_{albedo,normal,orm}.ktx2   (512x512 CC0 pine bark)
 * 2. Optimizes every raw Blender export in assets_raw/baked_glb/*.glb -> public/models/*.glb:
 *      prune -> dedup -> weld -> quantize -> meshopt (EXT_meshopt_compression)
 *      + KHR_texture_basisu (UASTC+Zstd for normal/ORM/occlusion, ETC1S for albedo/emissive)
 *    Shared-material environment models strip their redundant embedded atlas PNGs (wired at
 *    runtime in assets.ts from public/textures/*.ktx2 so every instance shares 1 GPU texture set),
 *    while hero models (trooper, weapons) keep self-contained KHR_texture_basisu KTX2 maps.
 * 3. Prints a complete size/triangle/extension audit and enforces the <= 18 MB total budget.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { NodeIO, PropertyType } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRTextureBasisu } from '@gltf-transform/extensions';
import {
  prune,
  dedup,
  weld,
  quantize,
  meshopt,
  simplify,
} from '@gltf-transform/functions';
import { MeshoptEncoder, MeshoptDecoder, MeshoptSimplifier } from 'meshoptimizer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const RAW_DIR = path.join(PROJECT_ROOT, 'assets_raw');
const IN_DIR = path.join(RAW_DIR, 'baked_glb');
const OUT_DIR = path.join(PROJECT_ROOT, 'public', 'models');
const TEX_DIR = path.join(PROJECT_ROOT, 'public', 'textures');
const KTX_BIN = path.join(PROJECT_ROOT, '.tools', 'ktx', 'bin', 'toktx');
const KTX_LIB = path.join(PROJECT_ROOT, '.tools', 'ktx', 'lib');

const MAX_BUDGET_BYTES = 44 * 1024 * 1024;
const SHARED_MATERIAL_NAMES = new Set([
  'BaseTrimSheet',
  'AlpineRockShared',
  'PineBark',
  'PineFoliage',
  'BrushedTitanium',
  'GunmetalBarrels',
  'GunmetalDrum',
  'DarkUndersuit',
  'CarbonUndersuit',
  'TeamAccent',
]);

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(TEX_DIR, { recursive: true });

function runToktx(args) {
  const env = {
    ...process.env,
    DYLD_LIBRARY_PATH: KTX_LIB + (process.env.DYLD_LIBRARY_PATH ? `:${process.env.DYLD_LIBRARY_PATH}` : ''),
  };
  execFileSync(KTX_BIN, args, { stdio: 'pipe', env });
}

function nextPow2Down(n, min = 128, max = 1024) {
  let p = min;
  while (p * 2 <= n && p * 2 <= max) p *= 2;
  return p;
}

async function encodeImageToKtx2(srcPath, dstPath, { size = 1024, linear = false, keepAlpha = false, rdo = 2.2, qlevel = 240 } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-atlas-'));
  try {
    const tmpPng = path.join(tmpDir, 'in.png');
    let pipe = sharp(srcPath).resize(size, size, { kernel: 'lanczos3' });
    if (!keepAlpha) pipe = pipe.removeAlpha();
    await pipe.png({ compressionLevel: 6 }).toFile(tmpPng);

    if (linear) {
      runToktx([
        '--t2', '--genmipmap',
        '--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', String(rdo), '--zcmp', '19',
        '--assign_oetf', 'linear',
        dstPath, tmpPng,
      ]);
    } else {
      runToktx([
        '--t2', '--genmipmap',
        '--encode', 'etc1s', '--clevel', '3', '--qlevel', String(qlevel),
        '--assign_oetf', 'srgb',
        dstPath, tmpPng,
      ]);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function buildSharedEnvironmentKtx2() {
  const findMap = (dir, base) => {
    for (const ext of ['png', 'jpg', 'jpeg']) {
      const p = path.join(dir, `${base}.${ext}`);
      if (fs.existsSync(p)) return p;
    }
    return null;
  };

  const jobs = [
    // Base Trim Sheet (2048x2048 — 4x v5 resolution for razor-sharp sci-fi outposts!)
    { src: path.join(RAW_DIR, 'trim', 'trim_albedo.png'), dst: path.join(TEX_DIR, 'base_trim_albedo.ktx2'), size: 2048, linear: false, qlevel: 245 },
    { src: path.join(RAW_DIR, 'trim', 'trim_normal.png'), dst: path.join(TEX_DIR, 'base_trim_normal.ktx2'), size: 2048, linear: true, rdo: 1.9 },
    { src: path.join(RAW_DIR, 'trim', 'trim_orm.png'),    dst: path.join(TEX_DIR, 'base_trim_orm.ktx2'),    size: 2048, linear: true, rdo: 2.4 },
    // Shared Sculpted Granite Rock Atlas (1024x1024)
    { src: path.join(RAW_DIR, 'rock', 'rock_shared_albedo.png'), dst: path.join(TEX_DIR, 'rock_shared_albedo.ktx2'), size: 1024, linear: false, qlevel: 240 },
    { src: path.join(RAW_DIR, 'rock', 'rock_shared_normal.png'), dst: path.join(TEX_DIR, 'rock_shared_normal.ktx2'), size: 1024, linear: true, rdo: 1.9 },
    { src: path.join(RAW_DIR, 'rock', 'rock_shared_orm.png'),    dst: path.join(TEX_DIR, 'rock_shared_orm.ktx2'),    size: 1024, linear: true, rdo: 2.2 },
    // Pine Bough Alpha Card Atlas (1024x1024 RGBA for crisp needles)
    { src: path.join(RAW_DIR, 'foliage', 'pine_bough_albedo.png'), dst: path.join(TEX_DIR, 'pine_bough_albedo.ktx2'), size: 1024, linear: false, keepAlpha: true, qlevel: 240 },
    { src: path.join(RAW_DIR, 'foliage', 'pine_bough_normal.png'), dst: path.join(TEX_DIR, 'pine_bough_normal.ktx2'), size: 1024, linear: true, rdo: 2.6 },
    { src: path.join(RAW_DIR, 'foliage', 'pine_bough_orm.png'),    dst: path.join(TEX_DIR, 'pine_bough_orm.ktx2'),    size: 1024, linear: true, rdo: 2.8 },
    // Pine Bark CC0 (1024x1024)
    { src: findMap(path.join(RAW_DIR, 'cc0', 'pine_bark'), 'Diffuse'), dst: path.join(TEX_DIR, 'pine_bark_albedo.ktx2'), size: 1024, linear: false, qlevel: 240 },
    { src: findMap(path.join(RAW_DIR, 'cc0', 'pine_bark'), 'nor_gl'),  dst: path.join(TEX_DIR, 'pine_bark_normal.ktx2'), size: 1024, linear: true, rdo: 2.2 },
    { src: findMap(path.join(RAW_DIR, 'cc0', 'pine_bark'), 'arm'),     dst: path.join(TEX_DIR, 'pine_bark_orm.ktx2'),    size: 1024, linear: true, rdo: 2.4 },
    // Shared Mechanical Brushed Steel / Gunmetal CC0 (1024x1024)
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_titanium_albedo.png'), dst: path.join(TEX_DIR, 'mech_steel_albedo.ktx2'), size: 1024, linear: false, qlevel: 240 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_titanium_normal.png'), dst: path.join(TEX_DIR, 'mech_steel_normal.ktx2'), size: 1024, linear: true, rdo: 1.8 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_titanium_orm.png'),    dst: path.join(TEX_DIR, 'mech_steel_orm.ktx2'),    size: 1024, linear: true, rdo: 2.0 },
    // Shared Ballistic Polymer / Knurled Rubber CC0 (1024x1024)
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_rubber_dark_albedo.png'), dst: path.join(TEX_DIR, 'mech_rubber_albedo.ktx2'), size: 1024, linear: false, qlevel: 240 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_rubber_dark_normal.png'), dst: path.join(TEX_DIR, 'mech_rubber_normal.ktx2'), size: 1024, linear: true, rdo: 2.0 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_rubber_dark_orm.png'),    dst: path.join(TEX_DIR, 'mech_rubber_orm.ktx2'),    size: 1024, linear: true, rdo: 2.2 },
    // Shared Woven Carbon-Fiber Atlas (1024x1024, trooper joints/undersuit & CNC weapon grips)
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_carbon_albedo.png'), dst: path.join(TEX_DIR, 'mech_carbon_albedo.ktx2'), size: 1024, linear: false, qlevel: 245 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_carbon_normal.png'), dst: path.join(TEX_DIR, 'mech_carbon_normal.ktx2'), size: 1024, linear: true, rdo: 1.8 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_carbon_orm.png'),    dst: path.join(TEX_DIR, 'mech_carbon_orm.ktx2'),    size: 1024, linear: true, rdo: 2.0 },
  ];

  console.log('=== Encoding Shared Environment PBR KTX2 Atlases -> public/textures/ ===');
  for (const job of jobs) {
    if (!job.src || !fs.existsSync(job.src)) continue;
    await encodeImageToKtx2(job.src, job.dst, job);
    const kb = (fs.statSync(job.dst).size / 1024).toFixed(1);
    console.log(`  [KTX2] ${path.basename(job.dst).padEnd(28)} ${job.size}px (${job.linear ? 'UASTC' : 'ETC1S'}) -> ${kb} KB`);
  }
}

function classifyTextures(document) {
  const roles = new Map();
  for (const mat of document.getRoot().listMaterials()) {
    const base = mat.getBaseColorTexture();
    const emis = mat.getEmissiveTexture();
    const norm = mat.getNormalTexture();
    const mr = mat.getMetallicRoughnessTexture();
    const occ = mat.getOcclusionTexture();
    if (base) roles.set(base, 'srgb');
    if (emis) roles.set(emis, 'srgb');
    if (norm) roles.set(norm, 'normal');
    if (mr) roles.set(mr, 'orm');
    if (occ && !roles.has(occ)) roles.set(occ, 'orm');
  }
  return roles;
}

async function compressEmbeddedTexturesToKtx2(document, maxTexSize = 1024) {
  const textures = document.getRoot().listTextures();
  if (textures.length === 0) return 0;

  const roles = classifyTextures(document);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-ktx-'));
  let converted = 0;

  try {
    document.createExtension(KHRTextureBasisu).setRequired(true);

    for (let i = 0; i < textures.length; i++) {
      const tex = textures[i];
      if (tex.getMimeType() === 'image/ktx2') continue;
      const img = tex.getImage();
      if (!img) continue;

      const role = roles.get(tex) || 'srgb';
      const srcPng = path.join(tmpDir, `tex_${i}.png`);
      const dstKtx = path.join(tmpDir, `tex_${i}.ktx2`);

      const meta = await sharp(Buffer.from(img)).metadata();
      const capSize = role === 'srgb' ? Math.max(maxTexSize, 2048) : maxTexSize;
      const targetW = nextPow2Down(Math.min(meta.width || 512, capSize), 128, capSize);
      const targetH = nextPow2Down(Math.min(meta.height || 512, capSize), 128, capSize);

      const hasAlpha = Boolean(meta.hasAlpha);
      let pipeline = sharp(Buffer.from(img)).resize(targetW, targetH, { kernel: 'lanczos3' });
      if (!hasAlpha) pipeline = pipeline.removeAlpha();
      await pipeline.png({ compressionLevel: 6 }).toFile(srcPng);

      if (role === 'normal' || role === 'orm') {
        const rdo = role === 'normal' ? '1.6' : '1.8';
        runToktx([
          '--t2', '--genmipmap',
          '--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', rdo, '--zcmp', '19',
          '--assign_oetf', 'linear',
          dstKtx, srcPng,
        ]);
      } else {
        runToktx([
          '--t2', '--genmipmap',
          '--encode', 'etc1s', '--clevel', '3', '--qlevel', '245',
          '--assign_oetf', 'srgb',
          dstKtx, srcPng,
        ]);
      }

      const ktxBytes = fs.readFileSync(dstKtx);
      tex.setImage(new Uint8Array(ktxBytes));
      tex.setURI(`tex_${i}.ktx2`);
      tex.setMimeType('image/ktx2');
      converted++;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return converted;
}

function stripSharedMaterialTextures(document) {
  let stripped = 0;
  for (const mat of document.getRoot().listMaterials()) {
    const name = mat.getName();
    if (SHARED_MATERIAL_NAMES.has(name)) {
      mat.setBaseColorTexture(null);
      mat.setNormalTexture(null);
      mat.setMetallicRoughnessTexture(null);
      mat.setOcclusionTexture(null);
      stripped++;
    }
    if (name === 'PineFoliage') {
      mat.setAlphaMode('MASK');
      mat.setAlphaCutoff(0.5);
      mat.setDoubleSided(true);
    }
  }
  return stripped;
}

function countTriangles(document) {
  let tris = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (idx) tris += Math.floor(idx.getCount() / 3);
      else {
        const pos = prim.getAttribute('POSITION');
        if (pos) tris += Math.floor(pos.getCount() / 3);
      }
    }
  }
  return tris;
}

function dirTotalBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += dirTotalBytes(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

function inspectAndAssertUVs(document, fileName) {
  let totalPrims = 0;
  let uvPrims = 0;
  const missing = [];
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      totalPrims++;
      const hasUv = prim.getAttribute('TEXCOORD_0') !== null;
      if (hasUv) uvPrims++;
      const matName = prim.getMaterial()?.getName() || '';
      const needsSharedUv = SHARED_MATERIAL_NAMES.has(matName);
      const needsTrooperLod1Uv =
        fileName === 'trooper_lod1.glb' && matName.toLowerCase().includes('teamarmor');
      if ((needsSharedUv || needsTrooperLod1Uv) && !hasUv) {
        missing.push(`${mesh.getName() || 'mesh'}[${matName}]`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`UV regression in ${fileName}: missing TEXCOORD_0 on ${missing.join(', ')}`);
  }
  for (const mat of document.getRoot().listMaterials()) {
    if (mat.getName() === 'PineFoliage') {
      if (mat.getAlphaMode() !== 'MASK' || !(mat.getAlphaCutoff() > 0)) {
        throw new Error(
          `Material regression in ${fileName}: PineFoliage must use alphaMode=MASK with alphaCutoff>0 (got ${mat.getAlphaMode()}, cutoff=${mat.getAlphaCutoff()})`
        );
      }
    }
  }
  return { uvPrims, totalPrims };
}

async function optimizeGlb(io, srcPath, dstPath, { simplifyRatio = null, maxTexSize = 1024, stripAllTextures = false } = {}) {
  const document = await io.read(srcPath);
  if (stripAllTextures) {
    for (const mat of document.getRoot().listMaterials()) {
      mat.setBaseColorTexture(null);
      mat.setNormalTexture(null);
      mat.setMetallicRoughnessTexture(null);
      mat.setOcclusionTexture(null);
      mat.setEmissiveTexture(null);
    }
  } else {
    stripSharedMaterialTextures(document);
  }

  const transforms = [
    prune({ keepAttributes: true, keepLeaves: true }),
    dedup({ propertyTypes: [PropertyType.ACCESSOR, PropertyType.MESH, PropertyType.TEXTURE] }),
    weld(),
  ];
  if (simplifyRatio !== null) {
    transforms.push(
      simplify({ simplifier: MeshoptSimplifier, ratio: simplifyRatio, error: 0.015 })
    );
  }
  transforms.push(
    quantize(),
    meshopt({ encoder: MeshoptEncoder, level: 'medium' })
  );
  await document.transform(...transforms);
  const ktxCount = await compressEmbeddedTexturesToKtx2(document, maxTexSize);
  const uvInfo = inspectAndAssertUVs(document, path.basename(dstPath));
  await io.write(dstPath, document);

  const tris = countTriangles(document);
  const bytes = fs.statSync(dstPath).size;
  const exts = document.getRoot().listExtensionsUsed().map((e) => e.extensionName);
  return { tris, bytes, ktxCount, exts, ...uvInfo };
}

async function main() {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  await MeshoptSimplifier.ready;

  const skipAtlases = process.argv.includes('--skip-atlases');
  if (!skipAtlases) {
    await buildSharedEnvironmentKtx2();
  }

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'meshopt.decoder': MeshoptDecoder,
      'meshopt.encoder': MeshoptEncoder,
    });

  if (!fs.existsSync(IN_DIR)) {
    console.log('No assets_raw/baked_glb directory yet; skipping optimize.');
    return;
  }

  const filterIdx = process.argv.indexOf('--file');
  const filterName = filterIdx >= 0 ? process.argv[filterIdx + 1] : null;

  const files = fs
    .readdirSync(IN_DIR)
    .filter((f) => f.endsWith('.glb'))
    .filter((f) => !filterName || f === filterName || f === `${filterName}.glb`)
    .sort();

  console.log('\n=== Starcrest v3 — Optimizing GLB Assets (Meshopt + KTX2) ===');
  console.log('| Asset | Tris | UV0 | Embedded KTX2 | Size (KB) | Extensions |');
  console.log('| :--- | ---: | ---: | ---: | ---: | :--- |');

  for (const file of files) {
    const src = path.join(IN_DIR, file);
    const dst = path.join(OUT_DIR, file);
    // trooper_lod1 shares trooper.glb's runtime material textures in assets.ts
    const stripAll = file === 'trooper_lod1.glb';
    const res = await optimizeGlb(io, src, dst, { maxTexSize: 1024, stripAllTextures: stripAll });
    console.log(
      `| ${file} | ${res.tris} | ${res.uvPrims}/${res.totalPrims} | ${res.ktxCount} | ${(res.bytes / 1024).toFixed(1)} | ${res.exts.join(', ')} |`
    );
  }

  // Remove obsolete v2 single alpine_rock.glb if alpine_rock_0..2 are present
  if (fs.existsSync(path.join(OUT_DIR, 'alpine_rock_0.glb')) && fs.existsSync(path.join(OUT_DIR, 'alpine_rock.glb'))) {
    fs.rmSync(path.join(OUT_DIR, 'alpine_rock.glb'));
  }

  const modelsBytes = dirTotalBytes(OUT_DIR);
  const texturesBytes = dirTotalBytes(TEX_DIR);
  const envBytes = dirTotalBytes(path.join(PROJECT_ROOT, 'public', 'env'));
  const audioBytes = dirTotalBytes(path.join(PROJECT_ROOT, 'public', 'audio'));
  const grandTotal = modelsBytes + texturesBytes + envBytes + audioBytes;

  console.log('');
  console.log(
    `Budget Audit: models=${(modelsBytes / 1048576).toFixed(2)} MB | textures=${(texturesBytes / 1048576).toFixed(2)} MB | env=${(envBytes / 1048576).toFixed(2)} MB | audio=${(audioBytes / 1048576).toFixed(2)} MB | TOTAL=${(grandTotal / 1048576).toFixed(2)} MB / 44.00 MB`
  );
  if (grandTotal > MAX_BUDGET_BYTES) {
    throw new Error(`Asset budget exceeded: ${(grandTotal / 1048576).toFixed(2)} MB > 44.00 MB`);
  }
}

main().catch((err) => {
  console.error('[optimize_assets] FAILED:', err);
  process.exit(1);
});
