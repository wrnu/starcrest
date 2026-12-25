import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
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
});
