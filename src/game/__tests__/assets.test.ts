import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { read as readKtx } from 'ktx-parse';
import { applySharedPbrMaps, isDecorativeNoShadow } from '../assets';

const MODELS_DIR = path.resolve(process.cwd(), 'public', 'models');

const SHARED_UV_MATERIALS = new Set([
  'BaseTrimSheet',
  'AlpineRockShared',
  'PineBark',
  'PineFoliage',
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
];

const HERO_MODELS = [
  'trooper.glb',
  'weapon_discus.glb',
  'weapon_chaingun.glb',
  'weapon_grenade.glb',
];

describe('GLB asset UV integrity & CSM shadow classification (STARCREST-011/012/014)', () => {
  it('retains TEXCOORD_0 on all 10 shared-texture environment GLBs and trooper_lod1.glb', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    for (const file of ENV_MODELS) {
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
  });
});
