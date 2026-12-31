#!/usr/bin/env node
/**
 * Starcrest v12B — Self-Contained glTF Meshopt + KTX2 (Basis Universal) Asset Optimizer
 *
 * Uses installed `ktx2-encoder` (Node WASM Basis Universal) by default when `.tools/ktx/bin/toktx`
 * is not present — zero external binary downloads and zero `.tools/` clutter left behind!
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { encodeToKTX2 } from 'ktx2-encoder';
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
const HAS_TOKTX = fs.existsSync(KTX_BIN);

const MAX_BUDGET_BYTES = 45 * 1024 * 1024;
const SHARED_MATERIAL_NAMES = new Set([
  'BaseTrimSheet',
  'BaseConcrete',
  'BaseDeck',
  'DarkStructuralSteel',
  'TeamArmor',
  'AlpineRockShared',
  'PineBark',
  'PineFoliage',
  'ArmorTrim',
  'TrooperLod1Atlas',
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

async function sharpImageDecoder(buffer) {
  const { data, info } = await sharp(Buffer.from(buffer))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
  };
}

function nextPow2Down(n, min = 128, max = 1024) {
  let p = min;
  while (p * 2 <= n && p * 2 <= max) p *= 2;
  return p;
}

async function encodePngBufferToKtx2(
  pngBuffer,
  { linear = false, rdo = 2.2, qlevel = 240, isNormal = false } = {}
) {
  if (HAS_TOKTX) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-ktx-'));
    try {
      const srcPng = path.join(tmpDir, 'in.png');
      const dstKtx = path.join(tmpDir, 'out.ktx2');
      fs.writeFileSync(srcPng, pngBuffer);
      if (linear) {
        runToktx([
          '--t2', '--genmipmap',
          '--encode', 'uastc', '--uastc_quality', '1', '--uastc_rdo_l', String(rdo), '--zcmp', '18',
          '--assign_oetf', 'linear',
          dstKtx, srcPng,
        ]);
      } else {
        runToktx([
          '--t2', '--genmipmap',
          '--encode', 'etc1s', '--clevel', '3', '--qlevel', String(qlevel),
          '--assign_oetf', 'srgb',
          dstKtx, srcPng,
        ]);
      }
      return new Uint8Array(fs.readFileSync(dstKtx));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return await encodeToKTX2(new Uint8Array(pngBuffer), {
    isKTX2File: true,
    generateMipmap: true,
    isUASTC: linear,
    needSupercompression: linear,
    enableRDO: linear,
    rdoQualityLevel: rdo,
    uastcLDRQualityLevel: 1,
    qualityLevel: qlevel,
    compressionLevel: 3,
    isNormalMap: false, // keep full 3-channel XYZ normal compatible with standard glTF normalMap shader
    isPerceptual: !linear,
    isSetKTX2SRGBTransferFunc: !linear,
    imageDecoder: sharpImageDecoder,
  });
}

async function encodeImageToKtx2(srcPath, dstPath, { size = 1024, linear = false, keepAlpha = false, rdo = 2.2, qlevel = 240, isNormal = false } = {}) {
  let pipe = sharp(srcPath).resize(size, size, { kernel: 'lanczos3' });
  if (!keepAlpha) pipe = pipe.removeAlpha();
  const pngBuffer = await pipe.png({ compressionLevel: 6 }).toBuffer();
  const ktxBytes = await encodePngBufferToKtx2(pngBuffer, { linear, rdo, qlevel, isNormal });
  fs.writeFileSync(dstPath, ktxBytes);
}

async function buildSharedEnvironmentKtx2(atlasFilter = null) {
  const findMap = (dir, base) => {
    for (const ext of ['png', 'jpg', 'jpeg']) {
      const p = path.join(dir, `${base}.${ext}`);
      if (fs.existsSync(p)) return p;
    }
    return null;
  };

  const jobs = [
    // Base Cast Architectural Concrete (1024x1024 — strictly matte CC0 Poly Haven concrete_wall_008)
    { src: path.join(RAW_DIR, 'concrete', 'base_concrete_albedo.png'), dst: path.join(TEX_DIR, 'base_concrete_albedo.ktx2'), size: 1024, linear: false, qlevel: 235 },
    { src: path.join(RAW_DIR, 'concrete', 'base_concrete_normal.png'), dst: path.join(TEX_DIR, 'base_concrete_normal.ktx2'), size: 1024, linear: true, rdo: 3.6, isNormal: true },
    { src: path.join(RAW_DIR, 'concrete', 'base_concrete_orm.png'),    dst: path.join(TEX_DIR, 'base_concrete_orm.ktx2'),    size: 1024, linear: true, rdo: 4.0 },
    // Base Seamless Aerospace Deck Plating (1024x1024 — 1:1 world-tiled floors, roofs, ramps & pads)
    { src: path.join(RAW_DIR, 'deck', 'base_deck_albedo.png'), dst: path.join(TEX_DIR, 'base_deck_albedo.ktx2'), size: 1024, linear: false, qlevel: 230 },
    { src: path.join(RAW_DIR, 'deck', 'base_deck_normal.png'), dst: path.join(TEX_DIR, 'base_deck_normal.ktx2'), size: 1024, linear: true, rdo: 5.2, isNormal: true },
    { src: path.join(RAW_DIR, 'deck', 'base_deck_orm.png'),    dst: path.join(TEX_DIR, 'base_deck_orm.ktx2'),    size: 512,  linear: true, rdo: 4.5 },
    // Base Trim Sheet (2048x2048 — 6 matte-satin military sci-fi architectural bands)
    { src: path.join(RAW_DIR, 'trim', 'trim_albedo.png'), dst: path.join(TEX_DIR, 'base_trim_albedo.ktx2'), size: 2048, linear: false, qlevel: 225 },
    { src: path.join(RAW_DIR, 'trim', 'trim_normal.png'), dst: path.join(TEX_DIR, 'base_trim_normal.ktx2'), size: 1024, linear: true, rdo: 4.8, isNormal: true },
    { src: path.join(RAW_DIR, 'trim', 'trim_orm.png'),    dst: path.join(TEX_DIR, 'base_trim_orm.ktx2'),    size: 1024, linear: true, rdo: 7.5 },
    // Shared Sculpted Granite Rock Atlas (1024x1024)
    { src: path.join(RAW_DIR, 'rock', 'rock_shared_albedo.png'), dst: path.join(TEX_DIR, 'rock_shared_albedo.ktx2'), size: 1024, linear: false, qlevel: 225 },
    { src: path.join(RAW_DIR, 'rock', 'rock_shared_normal.png'), dst: path.join(TEX_DIR, 'rock_shared_normal.ktx2'), size: 1024, linear: true, rdo: 5.8, isNormal: true },
    { src: path.join(RAW_DIR, 'rock', 'rock_shared_orm.png'),    dst: path.join(TEX_DIR, 'rock_shared_orm.ktx2'),    size: 512,  linear: true, rdo: 3.6 },
    // Pine Bough Alpha Card Atlas (1024x1024 RGBA)
    { src: path.join(RAW_DIR, 'foliage', 'pine_bough_albedo.png'), dst: path.join(TEX_DIR, 'pine_bough_albedo.ktx2'), size: 1024, linear: false, keepAlpha: true, qlevel: 240 },
    { src: path.join(RAW_DIR, 'foliage', 'pine_bough_normal.png'), dst: path.join(TEX_DIR, 'pine_bough_normal.ktx2'), size: 1024, linear: true, rdo: 2.6, isNormal: true },
    { src: path.join(RAW_DIR, 'foliage', 'pine_bough_orm.png'),    dst: path.join(TEX_DIR, 'pine_bough_orm.ktx2'),    size: 1024, linear: true, rdo: 2.8 },
    // Pine Bark (512x512 — prefers Meshy-7 baked foliage/pine_bark_*.png, falls back to CC0)
    { src: findMap(path.join(RAW_DIR, 'foliage'), 'pine_bark_albedo') || findMap(path.join(RAW_DIR, 'cc0', 'pine_bark'), 'Diffuse'), dst: path.join(TEX_DIR, 'pine_bark_albedo.ktx2'), size: 512, linear: false, qlevel: 225 },
    { src: findMap(path.join(RAW_DIR, 'foliage'), 'pine_bark_normal') || findMap(path.join(RAW_DIR, 'cc0', 'pine_bark'), 'nor_gl'),  dst: path.join(TEX_DIR, 'pine_bark_normal.ktx2'), size: 512, linear: true, rdo: 3.4, isNormal: true },
    { src: findMap(path.join(RAW_DIR, 'foliage'), 'pine_bark_orm')    || findMap(path.join(RAW_DIR, 'cc0', 'pine_bark'), 'arm'),     dst: path.join(TEX_DIR, 'pine_bark_orm.ktx2'),    size: 512, linear: true, rdo: 3.8 },
    // Shared Mechanical Weathered Steel / Painted Armor Detail (512x512 seamless)
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_titanium_albedo.png'), dst: path.join(TEX_DIR, 'mech_steel_albedo.ktx2'), size: 512, linear: false, qlevel: 235 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_titanium_normal.png'), dst: path.join(TEX_DIR, 'mech_steel_normal.ktx2'), size: 512, linear: true, rdo: 2.6, isNormal: true },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_titanium_orm.png'),    dst: path.join(TEX_DIR, 'mech_steel_orm.ktx2'),    size: 512, linear: true, rdo: 3.0 },
    // Shared Stippled Matte Rubber Grip (512x512 seamless)
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_rubber_dark_albedo.png'), dst: path.join(TEX_DIR, 'mech_rubber_albedo.ktx2'), size: 512, linear: false, qlevel: 230 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_rubber_dark_normal.png'), dst: path.join(TEX_DIR, 'mech_rubber_normal.ktx2'), size: 512, linear: true, rdo: 2.8, isNormal: true },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_rubber_dark_orm.png'),    dst: path.join(TEX_DIR, 'mech_rubber_orm.ktx2'),    size: 512, linear: true, rdo: 3.2 },
    // Shared High-Relief Woven Ballistic Kevlar / Hex-Weave (512x512 seamless)
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_carbon_albedo.png'), dst: path.join(TEX_DIR, 'mech_carbon_albedo.ktx2'), size: 512, linear: false, qlevel: 240 },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_carbon_normal.png'), dst: path.join(TEX_DIR, 'mech_carbon_normal.ktx2'), size: 512, linear: true, rdo: 2.2, isNormal: true },
    { src: path.join(RAW_DIR, 'hero_bakes', 'submesh_pbr', 'sub_carbon_orm.png'),    dst: path.join(TEX_DIR, 'mech_carbon_orm.ktx2'),    size: 512, linear: true, rdo: 2.6 },
  ];

  console.log(`=== Encoding Shared Environment PBR KTX2 Atlases -> public/textures/ (${HAS_TOKTX ? 'toktx' : 'ktx2-encoder'}) ===`);
  for (const job of jobs) {
    if (atlasFilter) {
      const base = path.basename(job.dst);
      if (!atlasFilter.some((prefix) => base.startsWith(prefix))) continue;
    }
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

async function compressEmbeddedTexturesToKtx2(document, maxTexSize = 1024, maxNormalSize = 1024, maxOrmSize = 512, normalRdo = 3.4, ormRdo = 4.2, qlevel = 210) {
  const textures = document.getRoot().listTextures();
  if (textures.length === 0) return 0;

  const roles = classifyTextures(document);
  let converted = 0;

  document.createExtension(KHRTextureBasisu).setRequired(true);

  for (let i = 0; i < textures.length; i++) {
    const tex = textures[i];
    if (tex.getMimeType() === 'image/ktx2') continue;
    const img = tex.getImage();
    if (!img) continue;

    const role = roles.get(tex) || 'srgb';
    const meta = await sharp(Buffer.from(img)).metadata();
    const capSize = role === 'orm' ? Math.min(maxTexSize, maxOrmSize) : (role === 'normal' ? Math.min(maxNormalSize, maxTexSize) : maxTexSize);
    const targetW = nextPow2Down(Math.min(meta.width || 512, capSize), 128, capSize);
    const targetH = nextPow2Down(Math.min(meta.height || 512, capSize), 128, capSize);

    const hasAlpha = Boolean(meta.hasAlpha);
    let pipeline = sharp(Buffer.from(img)).resize(targetW, targetH, { kernel: 'lanczos3' });
    if (role === 'orm') pipeline = pipeline.median(3);
    if (!hasAlpha) pipeline = pipeline.removeAlpha();
    const pngBuffer = await pipeline.png({ compressionLevel: 6 }).toBuffer();

    const linear = role === 'normal' || role === 'orm';
    const rdo = role === 'normal' ? normalRdo : ormRdo;
    const ktxBytes = await encodePngBufferToKtx2(pngBuffer, {
      linear,
      rdo,
      qlevel,
      isNormal: role === 'normal',
    });

    tex.setImage(ktxBytes);
    tex.setURI(`tex_${i}.ktx2`);
    tex.setMimeType('image/ktx2');
    converted++;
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
  const isTrooperLod1 = fileName.startsWith('trooper') && fileName.endsWith('_lod1.glb');
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      totalPrims++;
      const hasUv = prim.getAttribute('TEXCOORD_0') !== null;
      if (hasUv) uvPrims++;
      const matName = prim.getMaterial()?.getName() || '';
      const lower = matName.toLowerCase();
      const needsSharedUv = SHARED_MATERIAL_NAMES.has(matName);
      const needsTrooperLod1Uv =
        isTrooperLod1 &&
        (lower.includes('trooperlod1atlas') || lower.includes('teamarmor') || lower.includes('armorprimary') || lower.includes('armorfaction'));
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
          `Material regression in ${fileName}: PineFoliage must use alphaMode=MASK with alphaCutoff>0`
        );
      }
    }
  }
  return { uvPrims, totalPrims };
}

async function optimizeGlb(io, srcPath, dstPath, { simplifyRatio = null, maxTexSize = 1024, maxNormalSize = 1024, maxOrmSize = 512, normalRdo = 3.4, ormRdo = 4.2, qlevel = 210, stripAllTextures = false } = {}) {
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
  const ktxCount = await compressEmbeddedTexturesToKtx2(document, maxTexSize, maxNormalSize, maxOrmSize, normalRdo, ormRdo, qlevel);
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
  const atlasIdx = process.argv.indexOf('--atlases');
  const atlasRaw = atlasIdx >= 0 ? process.argv[atlasIdx + 1] : null;
  const atlasFilter = atlasRaw ? atlasRaw.split(',').map((x) => x.trim()).filter(Boolean) : null;
  if (!skipAtlases) {
    await buildSharedEnvironmentKtx2(atlasFilter);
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
  const filterRaw = filterIdx >= 0 ? process.argv[filterIdx + 1] : null;
  const filterSet = filterRaw ? new Set(filterRaw.split(',').flatMap((x) => [x, `${x}.glb`])) : null;

  const files = fs
    .readdirSync(IN_DIR)
    .filter((f) => f.endsWith('.glb'))
    .filter((f) => !filterSet || filterSet.has(f))
    .sort();

  console.log('\n=== Starcrest v12B — Optimizing GLB Assets (Meshopt + KTX2) ===');
  console.log('| Asset | Tris | UV0 | Embedded KTX2 | Size (KB) | Extensions |');
  console.log('| :--- | ---: | ---: | ---: | ---: | :--- |');

  for (const file of files) {
    const src = path.join(IN_DIR, file);
    const dst = path.join(OUT_DIR, file);
    // trooper*_lod1 shares its matching LOD0 runtime material textures in assets.ts
    // tactical_mine / tactical_beacon bind shared mechSteel + untextured TacticalAccent
    const isTacticalSmall = file === 'tactical_mine.glb' || file === 'tactical_beacon.glb';
    const stripAll = (file.startsWith('trooper') && file.endsWith('_lod1.glb')) || isTacticalSmall;
    const isVehicle = file.startsWith('vehicle_') && file !== 'vehicle_pad.glb';
    const isViewmodelArms = file === 'viewmodel_arms.glb';
    const isTacticalDeployable = ['deployable_turret.glb', 'deployable_inv.glb', 'deployable_sensor.glb', 'deployable_crate.glb'].includes(file);
    const isHeroBaseProp = ['base_generator.glb', 'base_turret.glb', 'inventory_terminal.glb', 'repair_pad.glb', 'flag_pole.glb'].includes(file);
    const isBaseHeroArch = ['base_bunker.glb', 'base_tower.glb', 'vehicle_pad.glb', 'outpost_switch.glb'].includes(file);
    const isMeshyTrooper = file.startsWith('trooper_') && !stripAll;
    const isMeshyWeapon = file.startsWith('weapon_');
    const res = await optimizeGlb(io, src, dst, {
      simplifyRatio: isTacticalSmall ? null : (file === 'deployable_inv.glb' ? 0.56 : (isViewmodelArms ? 0.62 : (isTacticalDeployable || isVehicle ? 0.72 : (file === 'base_generator.glb' ? 0.56 : (isHeroBaseProp ? 0.68 : (isMeshyWeapon ? 0.78 : null)))))),
      maxTexSize: (isTacticalDeployable || isHeroBaseProp || isBaseHeroArch) ? 512 : 1024,
      maxNormalSize: isTacticalDeployable ? 256 : 512,
      maxOrmSize: (isTacticalDeployable || isMeshyWeapon || isViewmodelArms || isHeroBaseProp || isBaseHeroArch) ? 256 : 512,
      normalRdo: file === 'base_generator.glb' ? 18.0 : (isViewmodelArms ? 16.5 : (file === 'deployable_crate.glb' ? 15.0 : ((isTacticalDeployable || isHeroBaseProp || isBaseHeroArch) ? 13.5 : (isMeshyWeapon ? 14.5 : ((isVehicle || isMeshyTrooper) ? 11.5 : 6.5))))),
      ormRdo: isViewmodelArms ? 11.0 : ((isTacticalDeployable || isHeroBaseProp || isBaseHeroArch || isMeshyWeapon || isVehicle || isMeshyTrooper) ? 9.0 : 8.5),
      qlevel: isMeshyTrooper ? 215 : (isBaseHeroArch ? 155 : (isHeroBaseProp ? 145 : (isViewmodelArms ? 118 : (file === 'deployable_crate.glb' ? 125 : (isTacticalDeployable ? 140 : (isMeshyWeapon ? 120 : (isVehicle ? 145 : 195))))))),
      stripAllTextures: stripAll,
    });
    console.log(
      `| ${file} | ${res.tris} | ${res.uvPrims}/${res.totalPrims} | ${res.ktxCount} | ${(res.bytes / 1024).toFixed(1)} | ${res.exts.join(', ')} |`
    );
  }

  const modelsBytes = dirTotalBytes(OUT_DIR);
  const texturesBytes = dirTotalBytes(TEX_DIR);
  const envBytes = dirTotalBytes(path.join(PROJECT_ROOT, 'public', 'env'));
  const audioBytes = dirTotalBytes(path.join(PROJECT_ROOT, 'public', 'audio'));
  const grandTotal = modelsBytes + texturesBytes + envBytes + audioBytes;

  console.log('');
  console.log(
    `Budget Audit: models=${(modelsBytes / 1048576).toFixed(2)} MB | textures=${(texturesBytes / 1048576).toFixed(2)} MB | env=${(envBytes / 1048576).toFixed(2)} MB | audio=${(audioBytes / 1048576).toFixed(2)} MB | TOTAL=${(grandTotal / 1048576).toFixed(2)} MB / 45.00 MB`
  );
  if (!process.argv.includes('--no-budget-check') && grandTotal > MAX_BUDGET_BYTES) {
    throw new Error(`Asset budget exceeded: ${(grandTotal / 1048576).toFixed(2)} MB > 45.00 MB`);
  }
}

main().catch((err) => {
  console.error('[optimize_assets] FAILED:', err);
  process.exit(1);
});
