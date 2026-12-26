import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { read as readKtx } from 'ktx-parse';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applySharedPbrMaps, isDecorativeNoShadow } from '../assets';
import { normalizeGeometryForMerge } from '../world';

const MODELS_DIR = path.resolve(process.cwd(), 'public', 'models');

const SHARED_UV_MATERIALS = new Set([
  'BaseTrimSheet',
  'AlpineRockShared',
  'PineBark',
  'PineFoliage',
  'BrushedTitanium',
  'GunmetalBarrels',
  'GunmetalDrum',
  'CarbonUndersuit',
]);

const ENV_MODELS = [
  'alpine_pine.glb',
  'alpine_pine_lod1.glb',
  'alpine_rock_0.glb',
  'alpine_rock_1.glb',
  'alpine_rock_2.glb',
  'base_platform.glb',
  'base_ramp.glb',
  'base_tower.glb',
  'flag_pole.glb',
  'repair_pad.glb',
  'inventory_terminal.glb',
  'base_generator.glb',
  'base_turret.glb',
];

const HERO_MODELS = [
  'trooper.glb',
  'weapon_discus.glb',
  'weapon_chaingun.glb',
  'weapon_grenade.glb',
];

const V10_WEAPON_MODELS = [
  'weapon_laser.glb',
  'weapon_mortar.glb',
  'weapon_plasma.glb',
];

describe('GLB asset UV integrity & CSM shadow classification (STARCREST-011/012/014)', () => {
  it('retains TEXCOORD_0 on all 10 shared-texture environment GLBs and trooper_lod1.glb', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    for (const file of [...ENV_MODELS, ...V10_WEAPON_MODELS]) {
      const fullPath = path.join(MODELS_DIR, file);
      expect(fs.existsSync(fullPath), `missing ${file}`).toBe(true);
      const doc = await io.read(fullPath);

      let matchedSharedMat = 0;
      for (const mesh of doc.getRoot().listMeshes()) {
        for (const prim of mesh.listPrimitives()) {
          const matName = prim.getMaterial()?.getName() ?? '';
          if (SHARED_UV_MATERIALS.has(matName)) {
            matchedSharedMat++;
            expect(
              prim.getAttribute('TEXCOORD_0'),
              `${file} mesh "${mesh.getName()}" material "${matName}" must retain TEXCOORD_0`
            ).not.toBeNull();
          }
        }
      }
      expect(matchedSharedMat, `${file} should reference at least one shared UV material`).toBeGreaterThan(0);
    }

    // Verify trooper_lod1.glb keeps TEXCOORD_0 so shared LOD0 TeamArmor maps render properly
    const lod1Doc = await io.read(path.join(MODELS_DIR, 'trooper_lod1.glb'));
    let lod1ArmorPrims = 0;
    for (const mesh of lod1Doc.getRoot().listMeshes()) {
      for (const prim of mesh.listPrimitives()) {
        const matName = (prim.getMaterial()?.getName() ?? '').toLowerCase();
        if (matName.includes('teamarmor')) {
          lod1ArmorPrims++;
          expect(
            prim.getAttribute('TEXCOORD_0'),
            `trooper_lod1.glb mesh "${mesh.getName()}" must retain TEXCOORD_0`
          ).not.toBeNull();
        }
      }
    }
    expect(lod1ArmorPrims).toBeGreaterThan(0);

    // Verify v5 shared mechanical CC0 KTX2 textures exist for weapon barrels/drums/clamps & trooper hardware
    const texDir = path.resolve(process.cwd(), 'public', 'textures');
    for (const ktx of [
      'mech_steel_albedo.ktx2',
      'mech_steel_normal.ktx2',
      'mech_steel_orm.ktx2',
      'mech_rubber_albedo.ktx2',
      'mech_rubber_normal.ktx2',
      'mech_rubber_orm.ktx2',
      'mech_carbon_albedo.ktx2',
      'mech_carbon_normal.ktx2',
      'mech_carbon_orm.ktx2',
    ]) {
      expect(fs.existsSync(path.join(texDir, ktx)), `missing ${ktx}`).toBe(true);
    }

    // Verify hero GLBs keep valid image/ktx2 embedded textures and TEXCOORD_0 on all primitives
    for (const file of HERO_MODELS) {
      const doc = await io.read(path.join(MODELS_DIR, file));
      const textures = doc.getRoot().listTextures();
      expect(textures.length, `${file} should embed KTX2 textures`).toBeGreaterThan(0);
      for (const tex of textures) {
        expect(tex.getMimeType(), `${file} texture mimeType`).toBe('image/ktx2');
      }
      for (const mesh of doc.getRoot().listMeshes()) {
        for (const prim of mesh.listPrimitives()) {
          expect(
            prim.getAttribute('TEXCOORD_0'),
            `${file} mesh "${mesh.getName()}" must retain TEXCOORD_0`
          ).not.toBeNull();
        }
      }
    }
  });

  it('allows BaseTrimSheet & structural materials to cast CSM shadows while excluding decorative trims', () => {
    const mk = (name: string) => new THREE.MeshStandardMaterial({ name });

    // Structural meshes MUST cast shadows (isDecorativeNoShadow === false)
    expect(isDecorativeNoShadow(mk('BaseTrimSheet'))).toBe(false);
    expect(isDecorativeNoShadow(mk('TeamArmor'))).toBe(false);
    expect(isDecorativeNoShadow(mk('AlpineRockShared'))).toBe(false);
    expect(isDecorativeNoShadow(mk('PineBark'))).toBe(false);

    // Decorative glowing / trim strips stay excluded from shadows
    expect(isDecorativeNoShadow(mk('TeamTrim'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TeamBeacon'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TeamGlow'))).toBe(true);
    expect(isDecorativeNoShadow(mk('VisorGlow'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TeamAccent'))).toBe(true);
  });

  it('normalizes PineFoliage to alphaMode=MASK in GLBs and restores depthWrite=true for alphaTest materials', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    for (const file of ['alpine_pine.glb', 'alpine_pine_lod1.glb']) {
      const doc = await io.read(path.join(MODELS_DIR, file));
      const foliageMats = doc
        .getRoot()
        .listMaterials()
        .filter((m) => m.getName() === 'PineFoliage');
      expect(foliageMats.length, `${file} should define PineFoliage`).toBeGreaterThan(0);
      for (const mat of foliageMats) {
        expect(mat.getAlphaMode(), `${file} PineFoliage must use MASK, never BLEND`).toBe('MASK');
        expect(mat.getAlphaCutoff(), `${file} PineFoliage alphaCutoff`).toBeGreaterThan(0);
      }
    }

    // Even if a material arrives from GLTFLoader with BLEND defaults (transparent=true, depthWrite=false),
    // applySharedPbrMaps with alphaTest must re-enable depthWrite so terrain/sky cannot overwrite canopies.
    const blendMat = new THREE.MeshStandardMaterial({
      name: 'PineFoliage',
      transparent: true,
      depthWrite: false,
    });
    applySharedPbrMaps(blendMat, { albedo: null, normal: null, orm: null }, { alphaTest: 0.5, doubleSided: true });
    expect(blendMat.alphaTest).toBe(0.5);
    expect(blendMat.transparent).toBe(false);
    expect(blendMat.depthWrite).toBe(true);
    expect(blendMat.side).toBe(THREE.DoubleSide);
  });

  it('ships 2K base_trim/terrain_albedo KTX2, 19-node trooper rig, weapon/tower anchors, and stays <= 44 MiB', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    const texDir = path.resolve(process.cwd(), 'public', 'textures');
    const trimKtx = readKtx(new Uint8Array(fs.readFileSync(path.join(texDir, 'base_trim_albedo.ktx2'))));
    expect(trimKtx.pixelWidth).toBe(2048);
    expect(trimKtx.pixelHeight).toBe(2048);

    const terrainKtx = readKtx(new Uint8Array(fs.readFileSync(path.join(texDir, 'terrain_albedo.ktx2'))));
    expect(terrainKtx.pixelWidth).toBe(2048);
    expect(terrainKtx.pixelHeight).toBe(2048);
    expect(terrainKtx.layerCount).toBe(4);

    // Verify all 19+ articulated trooper rig nodes exist in trooper.glb
    const trooperDoc = await io.read(path.join(MODELS_DIR, 'trooper.glb'));
    const trooperNodes = new Set(trooperDoc.getRoot().listNodes().map((n) => n.getName()));
    for (const req of [
      'Hips', 'Spine', 'Chest', 'Neck', 'Head', 'HelmetVisor', 'CommsBeacon',
      'Jetpack', 'WingL', 'WingR', 'NozzleL', 'NozzleR',
      'ShoulderL', 'ElbowL', 'ShoulderR', 'ElbowR', 'WeaponMount',
      'HipL', 'KneeL', 'AnkleL', 'HipR', 'KneeR', 'AnkleR',
    ]) {
      expect(trooperNodes.has(req), `trooper.glb missing rig node ${req}`).toBe(true);
    }
    // Enforce single SkinnedMesh draw-call discipline (<= 8 primitives total, never 38 separate mesh nodes!)
    expect(trooperDoc.getRoot().listSkins().length).toBe(1);
    const trooperPrims = trooperDoc
      .getRoot()
      .listMeshes()
      .reduce((acc, m) => acc + m.listPrimitives().length, 0);
    expect(trooperPrims).toBeLessThanOrEqual(8);

    // Verify weapon & tower anchor empties survived optimization
    const discusDoc = await io.read(path.join(MODELS_DIR, 'weapon_discus.glb'));
    const discusNodes = new Set(discusDoc.getRoot().listNodes().map((n) => n.getName()));
    expect(discusNodes.has('SpinDisc')).toBe(true);
    expect(discusNodes.has('MuzzlePoint')).toBe(true);

    const cgDoc = await io.read(path.join(MODELS_DIR, 'weapon_chaingun.glb'));
    const cgNodes = new Set(cgDoc.getRoot().listNodes().map((n) => n.getName()));
    expect(cgNodes.has('BarrelCluster')).toBe(true);
    expect(cgNodes.has('MuzzlePoint')).toBe(true);
    expect(cgNodes.has('EjectPort')).toBe(true);
    expect(cgDoc.getRoot().listMaterials().some((m) => m.getName() === 'CarbonUndersuit')).toBe(true);

    const glDoc = await io.read(path.join(MODELS_DIR, 'weapon_grenade.glb'));
    const glNodes = new Set(glDoc.getRoot().listNodes().map((n) => n.getName()));
    expect(glNodes.has('AmmoDrum')).toBe(true);
    expect(glNodes.has('MuzzlePoint')).toBe(true);
    expect(glDoc.getRoot().listMaterials().some((m) => m.getName() === 'CarbonUndersuit')).toBe(true);

    const towerDoc = await io.read(path.join(MODELS_DIR, 'base_tower.glb'));
    const towerNodes = new Set(towerDoc.getRoot().listNodes().map((n) => n.getName()));
    expect(towerNodes.has('RadarDish')).toBe(true);
    expect(towerNodes.has('ExhaustVentL')).toBe(true);
    expect(towerNodes.has('ExhaustVentR')).toBe(true);

    // Enforce total tracked runtime payload <= 44.0 MiB
    const sumDir = (dir: string): number => {
      if (!fs.existsSync(dir)) return 0;
      let total = 0;
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        total += e.isDirectory() ? sumDir(full) : fs.statSync(full).size;
      }
      return total;
    };
    const pub = path.resolve(process.cwd(), 'public');
    const grandTotal =
      sumDir(path.join(pub, 'models')) +
      sumDir(path.join(pub, 'textures')) +
      sumDir(path.join(pub, 'env')) +
      sumDir(path.join(pub, 'audio'));
    expect(grandTotal).toBeLessThanOrEqual(44 * 1024 * 1024);
  });

  it('ships v9 SubD anatomical exo-trooper geometry, smooth 24-bone skinning, and material/size budgets (STARCREST-043/045)', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    const countTris = (doc: Awaited<ReturnType<typeof io.read>>): number => {
      let tris = 0;
      for (const mesh of doc.getRoot().listMeshes()) {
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
    };

    const trooperPath = path.join(MODELS_DIR, 'trooper.glb');
    const lod1Path = path.join(MODELS_DIR, 'trooper_lod1.glb');
    expect(fs.statSync(trooperPath).size).toBeLessThanOrEqual(1.8 * 1024 * 1024);
    expect(fs.statSync(lod1Path).size).toBeLessThanOrEqual(0.25 * 1024 * 1024);

    const trooperDoc = await io.read(trooperPath);
    const trooperTris = countTris(trooperDoc);
    expect(trooperTris).toBeGreaterThanOrEqual(10_000);
    expect(trooperTris).toBeLessThanOrEqual(22_000);

    expect(trooperDoc.getRoot().listSkins().length).toBe(1);
    const prims = trooperDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
    expect(prims.length).toBeLessThanOrEqual(6);
    for (const prim of prims) {
      expect(prim.getAttribute('JOINTS_0'), 'trooper.glb primitive missing JOINTS_0').not.toBeNull();
      expect(prim.getAttribute('WEIGHTS_0'), 'trooper.glb primitive missing WEIGHTS_0').not.toBeNull();
      expect(prim.getAttribute('TEXCOORD_0'), 'trooper.glb primitive missing TEXCOORD_0').not.toBeNull();
    }

    const matNames = new Set(trooperDoc.getRoot().listMaterials().map((m) => m.getName()));
    for (const reqMat of ['TeamArmor', 'CarbonUndersuit', 'BrushedTitanium', 'VisorGlow', 'CommsGlow']) {
      expect(matNames.has(reqMat), `trooper.glb missing material ${reqMat}`).toBe(true);
    }

    const lod1Doc = await io.read(lod1Path);
    const lod1Tris = countTris(lod1Doc);
    expect(lod1Tris).toBeGreaterThan(0);
    expect(lod1Tris).toBeLessThanOrEqual(2_800);

    const lod1Mats = new Set(lod1Doc.getRoot().listMaterials().map((m) => m.getName()));
    for (const reqLod1 of ['TeamArmor', 'CarbonUndersuit', 'BrushedTitanium', 'VisorGlow']) {
      expect(lod1Mats.has(reqLod1), `trooper_lod1.glb missing material ${reqLod1}`).toBe(true);
    }

    // Regression guard: TeamArmor shells must have strictly outward triangle winding on LOD0 & LOD1
    const checkTeamArmorOutward = (doc: Awaited<ReturnType<typeof io.read>>, label: string) => {
      let outArea = 0;
      let inArea = 0;
      const v0 = [0, 0, 0];
      const v1 = [0, 0, 0];
      const v2 = [0, 0, 0];
      for (const node of doc.getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh) continue;
        const m = node.getWorldMatrix();
        const xf = (p: number[], out: number[]) => {
          out[0] = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
          out[1] = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
          out[2] = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
        };
        for (const prim of mesh.listPrimitives()) {
          if (prim.getMaterial()?.getName() !== 'TeamArmor') continue;
          const pos = prim.getAttribute('POSITION');
          const idx = prim.getIndices();
          if (!pos || !idx) continue;
          const count = idx.getCount();
          const tmp = [0, 0, 0];
          for (let i = 0; i < count; i += 3) {
            pos.getElement(idx.getScalar(i), tmp); xf(tmp, v0);
            pos.getElement(idx.getScalar(i + 1), tmp); xf(tmp, v1);
            pos.getElement(idx.getScalar(i + 2), tmp); xf(tmp, v2);
            const cx = (v0[0] + v1[0] + v2[0]) / 3;
            const cy = (v0[1] + v1[1] + v2[1]) / 3;
            const cz = (v0[2] + v1[2] + v2[2]) / 3;
            // Skip closed jetpack pods & boot soles; audit helmet, chest, abs, thighs, knees, shins
            if (cz > 0.115 && cy >= 1.22 && cy <= 1.66) continue;
            if (cy < 0.13) continue;
            const e1x = v1[0] - v0[0], e1y = v1[1] - v0[1], e1z = v1[2] - v0[2];
            const e2x = v2[0] - v0[0], e2y = v2[1] - v0[1], e2z = v2[2] - v0[2];
            const nx = e1y * e2z - e1z * e2y;
            const ny = e1z * e2x - e1x * e2z;
            const nz = e1x * e2y - e1y * e2x;
            const nLen = Math.hypot(nx, ny, nz);
            if (nLen < 1e-8) continue;
            const area = 0.5 * nLen;
            // Anatomical radial reference in glTF +Y up, -Z forward space
            let rx = 0, ry = cy, rz = 0;
            if (cy > 1.64) { rx = 0; ry = 1.766; rz = -0.008; }
            else if (Math.abs(cx) > 0.195 && cy >= 0.90 && cy <= 1.56) { rx = cx < 0 ? -0.24 : 0.24; ry = cy; rz = 0.01; }
            else if (cy < 0.88) { rx = cx < 0 ? -0.112 : 0.112; ry = cy; rz = 0; }
            const dx = cx - rx, dy = cy - ry, dz = cz - rz;
            const dLen = Math.hypot(dx, dy, dz);
            if (dLen < 0.03) continue;
            const dot = (nx * dx + ny * dy + nz * dz) / (nLen * dLen);
            if (dot > 0.45) outArea += area;
            else if (dot < -0.45) inArea += area;
          }
        }
      }
      const ratio = outArea / Math.max(1e-8, outArea + inArea);
      expect(ratio, `${label} TeamArmor outward winding ratio`).toBeGreaterThanOrEqual(0.88);
    };

    checkTeamArmorOutward(trooperDoc, 'trooper.glb');
    checkTeamArmorOutward(lod1Doc, 'trooper_lod1.glb');
  });

  it('dequantizes KHR_mesh_quantization Int16/Uint16 geometry to Float32 BEFORE applyMatrix4 in normalizeGeometryForMerge (P0-R2-1)', () => {
    // Reproduces Meshopt/KHR quantized base GLBs (Int16 normalized positions/normals, Uint16 normalized UVs)
    const mkQuantizedQuad = () => {
      const geo = new THREE.BufferGeometry();
      const pos = new Int16Array([
        -32767, 0, -32767,
         32767, 0, -32767,
         32767, 0,  32767,
        -32767, 0,  32767,
      ]);
      const norm = new Int16Array([
        0, 32767, 0,
        0, 32767, 0,
        0, 32767, 0,
        0, 32767, 0,
      ]);
      const uv = new Uint16Array([
        0, 0,
        65535, 0,
        65535, 65535,
        0, 65535,
      ]);
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3, true));
      geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3, true));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2, true));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      return geo;
    };

    const srcGeo = mkQuantizedQuad();
    const crimsonBaseMatrix = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 18, 460),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 0.5),
      new THREE.Vector3(6, 6, 6)
    );
    const azureBaseMatrix = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 18, -460),
      new THREE.Quaternion(),
      new THREE.Vector3(6, 6, 6)
    );

    const crimsonNorm = normalizeGeometryForMerge(srcGeo, crimsonBaseMatrix);
    const azureNorm = normalizeGeometryForMerge(srcGeo, azureBaseMatrix);
    srcGeo.dispose();

    expect(crimsonNorm).not.toBeNull();
    expect(azureNorm).not.toBeNull();

    // Unnormalized Float32Array attributes preserved at world coordinates (never overflowed into [-1, 1])
    const cPos = crimsonNorm!.getAttribute('position');
    const cNorm = crimsonNorm!.getAttribute('normal');
    const cUv = crimsonNorm!.getAttribute('uv');
    expect(cPos.array).toBeInstanceOf(Float32Array);
    expect(cPos.normalized).toBe(false);
    expect(cNorm.array).toBeInstanceOf(Float32Array);
    expect(cNorm.normalized).toBe(false);
    expect(cUv.array).toBeInstanceOf(Float32Array);
    expect(cUv.normalized).toBe(false);

    expect(crimsonNorm!.boundingBox).not.toBeNull();
    expect(crimsonNorm!.boundingBox!.min.x).toBeCloseTo(-6, 2);
    expect(crimsonNorm!.boundingBox!.max.x).toBeCloseTo(6, 2);
    expect(crimsonNorm!.boundingBox!.min.y).toBeCloseTo(18, 2);
    expect(crimsonNorm!.boundingBox!.max.y).toBeCloseTo(18, 2);
    expect(crimsonNorm!.boundingBox!.min.z).toBeCloseTo(454, 2);
    expect(crimsonNorm!.boundingBox!.max.z).toBeCloseTo(466, 2);

    // Valid unit upward normals
    for (let i = 0; i < cNorm.count; i++) {
      expect(cNorm.getX(i)).toBeCloseTo(0, 3);
      expect(cNorm.getY(i)).toBeCloseTo(1, 3);
      expect(cNorm.getZ(i)).toBeCloseTo(0, 3);
    }

    // Merges cleanly with another transformed quantized geometry
    const merged = mergeGeometries([crimsonNorm!, azureNorm!], false);
    crimsonNorm!.dispose();
    azureNorm!.dispose();
    expect(merged).not.toBeNull();
    merged!.computeBoundingBox();
    expect(merged!.boundingBox!.min.z).toBeCloseTo(-466, 2);
    expect(merged!.boundingBox!.max.z).toBeCloseTo(466, 2);
    merged!.dispose();

    // Also synthesizes Float32 normals & UVs when omitted on quantized input
    const noNormGeo = new THREE.BufferGeometry();
    noNormGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Int16Array([0, 0, 0, 32767, 0, 0, 0, 0, 32767]), 3, true)
    );
    const outNoNorm = normalizeGeometryForMerge(
      noNormGeo,
      new THREE.Matrix4().makeTranslation(0, 18, 460)
    );
    noNormGeo.dispose();
    expect(outNoNorm).not.toBeNull();
    expect(outNoNorm!.getAttribute('position').getZ(0)).toBeCloseTo(460, 2);
    expect(outNoNorm!.getAttribute('normal').array).toBeInstanceOf(Float32Array);
    expect(Math.abs(outNoNorm!.getAttribute('normal').getY(0))).toBeCloseTo(1, 3);
    expect(outNoNorm!.getAttribute('uv').array).toBeInstanceOf(Float32Array);
    outNoNorm!.dispose();
  });
});
