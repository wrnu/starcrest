#!/usr/bin/env node
/**
 * Starcrest v3 — glTF Meshopt + KTX2 (Basis Universal) Asset Optimizer (STARCREST-010)
 *
 * Optimizes raw Blender exports in assets_raw/baked_glb/*.glb -> public/models/*.glb:
 *   prune -> dedup -> weld -> quantize -> meshopt (EXT_meshopt_compression)
 *   + KHR_texture_basisu (UASTC+Zstd for normal/ORM/occlusion, ETC1S for albedo/emissive)
 *
 * Also generates simplified LOD1 variants if not already exported by Blender,
 * prints a full size/triangle/texture audit table, and verifies the <= 18 MB budget.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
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
const IN_DIR = path.join(PROJECT_ROOT, 'assets_raw', 'baked_glb');
const OUT_DIR = path.join(PROJECT_ROOT, 'public', 'models');
const KTX_BIN = path.join(PROJECT_ROOT, '.tools', 'ktx', 'bin', 'toktx');
const KTX_LIB = path.join(PROJECT_ROOT, '.tools', 'ktx', 'lib');

const MAX_BUDGET_BYTES = 18 * 1024 * 1024;

fs.mkdirSync(OUT_DIR, { recursive: true });

function runToktx(args) {
  const env = {
    ...process.env,
    DYLD_LIBRARY_PATH: KTX_LIB + (process.env.DYLD_LIBRARY_PATH ? `:${process.env.DYLD_LIBRARY_PATH}` : ''),
  };
  execFileSync(KTX_BIN, args, { stdio: 'pipe', env });
}

function nextPow2Down(n, min = 128, max = 2048) {
  let p = min;
  while (p * 2 <= n && p * 2 <= max) p *= 2;
  return p;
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
    // Linear data maps override if ever shared
    if (norm) roles.set(norm, 'linear');
    if (mr) roles.set(mr, 'linear');
    if (occ) roles.set(occ, 'linear');
  }
  return roles;
}

async function compressTexturesToKtx2(document, maxTexSize = 1024) {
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
      const targetW = nextPow2Down(Math.min(meta.width || 512, maxTexSize));
      const targetH = nextPow2Down(Math.min(meta.height || 512, maxTexSize));

      const hasAlpha = Boolean(meta.hasAlpha);
      let pipeline = sharp(Buffer.from(img)).resize(targetW, targetH, { kernel: 'lanczos3' });
      if (!hasAlpha) {
        pipeline = pipeline.removeAlpha();
      }
      await pipeline.png({ compressionLevel: 6 }).toFile(srcPng);

      if (role === 'linear') {
        runToktx([
          '--t2', '--genmipmap',
          '--encode', 'uastc', '--uastc_quality', '2', '--uastc_rdo_l', '1.8', '--zcmp', '19',
          '--assign_oetf', 'linear',
          dstKtx, srcPng,
        ]);
      } else {
        runToktx([
          '--t2', '--genmipmap',
          '--encode', 'etc1s', '--clevel', '3', '--qlevel', '192',
          '--assign_oetf', 'srgb',
          dstKtx, srcPng,
        ]);
      }

      const ktxBytes = fs.readFileSync(dstKtx);
      tex.setImage(new Uint8Array(ktxBytes));
      tex.setMimeType('image/ktx2');
      tex.setURI((tex.getURI() || `tex_${i}`).replace(/\.\w+$/, '.ktx2'));
      converted++;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  return converted;
}

function countTriangles(document) {
  let tris = 0;
  for (const mesh of document.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices();
      if (idx) {
        tris += Math.floor(idx.getCount() / 3);
      } else {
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

async function optimizeGlb(io, srcPath, dstPath, { simplifyRatio = null, maxTexSize = 1024 } = {}) {
  const document = await io.read(srcPath);
  const transforms = [prune(), dedup(), weld()];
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
  const ktxCount = await compressTexturesToKtx2(document, maxTexSize);
  await io.write(dstPath, document);

  const tris = countTriangles(document);
  const bytes = fs.statSync(dstPath).size;
  const exts = document.getRoot().listExtensionsUsed().map((e) => e.extensionName);
  return { tris, bytes, ktxCount, exts };
}

async function main() {
  await MeshoptEncoder.ready;
  await MeshoptDecoder.ready;
  await MeshoptSimplifier.ready;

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

  if (files.length === 0) {
    console.log('No .glb files found in assets_raw/baked_glb/.');
    return;
  }

  console.log('=== Starcrest v3 — Optimizing GLB Assets (Meshopt + KTX2) ===');
  console.log('| Asset | Tris | KTX2 Maps | Size (KB) | Extensions |');
  console.log('| :--- | ---: | ---: | ---: | :--- |');

  for (const file of files) {
    const src = path.join(IN_DIR, file);
    const dst = path.join(OUT_DIR, file);
    const maxTexSize = file.startsWith('base_') || file === 'repair_pad.glb' || file === 'flag_pole.glb' ? 1024 : 1024;
    const res = await optimizeGlb(io, src, dst, { maxTexSize });
    console.log(
      `| ${file} | ${res.tris} | ${res.ktxCount} | ${(res.bytes / 1024).toFixed(1)} | ${res.exts.join(', ')} |`
    );

    // Emit simplified LOD1 automatically if Blender did not export an explicit *_lod1.glb
    if ((file === 'trooper.glb' || file === 'alpine_pine.glb') && !files.includes(file.replace('.glb', '_lod1.glb'))) {
      const lodFile = file.replace('.glb', '_lod1.glb');
      const lodDst = path.join(OUT_DIR, lodFile);
      const lodRes = await optimizeGlb(io, src, lodDst, { simplifyRatio: 0.38, maxTexSize: 512 });
      console.log(
        `| ${lodFile} (auto-LOD) | ${lodRes.tris} | ${lodRes.ktxCount} | ${(lodRes.bytes / 1024).toFixed(1)} | ${lodRes.exts.join(', ')} |`
      );
    }
  }

  const modelsBytes = dirTotalBytes(OUT_DIR);
  const texturesBytes = dirTotalBytes(path.join(PROJECT_ROOT, 'public', 'textures'));
  const envBytes = dirTotalBytes(path.join(PROJECT_ROOT, 'public', 'env'));
  const grandTotal = modelsBytes + texturesBytes + envBytes;

  console.log('');
  console.log(
    `Budget Audit: models=${(modelsBytes / 1048576).toFixed(2)} MB | textures=${(texturesBytes / 1048576).toFixed(2)} MB | env=${(envBytes / 1048576).toFixed(2)} MB | TOTAL=${(grandTotal / 1048576).toFixed(2)} MB / 18.00 MB`
  );
  if (grandTotal > MAX_BUDGET_BYTES) {
    throw new Error(`Asset budget exceeded: ${(grandTotal / 1048576).toFixed(2)} MB > 18.00 MB`);
  }
}

main().catch((err) => {
  console.error('[optimize_assets] FAILED:', err);
  process.exit(1);
});
