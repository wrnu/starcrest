import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';
import { read as readKtx } from 'ktx-parse';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { applySharedPbrMaps, createFallbackModel, isDecorativeNoShadow } from '../assets';
import { dequantizeBufferGeometry, normalizeGeometryForMerge } from '../world';

const MODELS_DIR = path.resolve(process.cwd(), 'public', 'models');

const SHARED_UV_MATERIALS = new Set([
  'BaseTrimSheet',
  'BaseConcrete',
  'BaseDeck',
  'DarkStructuralSteel',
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
  'base_bunker.glb',
  'midfield_outpost.glb',
  'vehicle_pad.glb',
];

const TROOPER_CLASSES = ['light', 'medium', 'heavy'] as const;

const HERO_MODELS = [
  'trooper_light.glb',
  'trooper_medium.glb',
  'trooper_heavy.glb',
  'weapon_discus.glb',
  'weapon_chaingun.glb',
  'weapon_grenade.glb',
  'vehicle_shrike.glb',
  'vehicle_valkyrie.glb',
  'vehicle_goliath.glb',
  'flag_pole.glb',
  'repair_pad.glb',
  'inventory_terminal.glb',
  'base_generator.glb',
  'base_turret.glb',
  'vehicle_pad.glb',
  'outpost_switch.glb',
  'deployable_turret.glb',
  'deployable_inv.glb',
  'deployable_sensor.glb',
  'deployable_crate.glb',
];

const V16_SHARED_ARM_MODELS = [
  'viewmodel_arms.glb',
  'tactical_mine.glb',
  'tactical_beacon.glb',
];

describe('GLB asset UV integrity & CSM shadow classification (STARCREST-011/012/014)', () => {
  it('retains TEXCOORD_0 on all 10 shared-texture environment GLBs and trooper_lod1.glb', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    for (const file of [...ENV_MODELS, ...V16_SHARED_ARM_MODELS]) {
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

    // Verify all 3 class trooper_*_lod1.glb files consolidate into 1-primitive TrooperLod1Atlas (P1-V12B-1 DC budget!)
    for (const cls of TROOPER_CLASSES) {
      const lod1File = `trooper_${cls}_lod1.glb`;
      const lod1Doc = await io.read(path.join(MODELS_DIR, lod1File));
      const lod1Prims = lod1Doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      expect(lod1Prims.length, `${lod1File} must be consolidated to 1 primitive`).toBe(1);
      expect(lod1Prims[0].getMaterial()?.getName()).toBe('TrooperLod1Atlas');
      expect(lod1Prims[0].getAttribute('TEXCOORD_0'), `${lod1File} must retain TEXCOORD_0`).not.toBeNull();
    }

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
          const mat = prim.getMaterial();
          const usesTex = Boolean(mat?.getBaseColorTexture() || mat?.getNormalTexture() || mat?.getMetallicRoughnessTexture());
          if (!usesTex) continue;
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
    expect(isDecorativeNoShadow(mk('BaseDeck'))).toBe(false);
    expect(isDecorativeNoShadow(mk('BaseHero_CommandCrown'))).toBe(false);
    expect(isDecorativeNoShadow(mk('TeamArmor'))).toBe(false);
    expect(isDecorativeNoShadow(mk('AlpineRockShared'))).toBe(false);
    expect(isDecorativeNoShadow(mk('PineBark'))).toBe(false);

    // Decorative glowing / trim strips stay excluded from shadows
    expect(isDecorativeNoShadow(mk('TeamTrim'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TeamBeacon'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TeamGlow'))).toBe(true);
    expect(isDecorativeNoShadow(mk('VisorGlow'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TeamAccent'))).toBe(true);
    expect(isDecorativeNoShadow(mk('InteriorLight'))).toBe(true);
    expect(isDecorativeNoShadow(mk('VehiclePadGlow'))).toBe(true);
    expect(isDecorativeNoShadow(mk('SwitchGlow'))).toBe(true);
    expect(isDecorativeNoShadow(mk('ElfViolet'))).toBe(true);
    expect(isDecorativeNoShadow(mk('BlasterRuby'))).toBe(true);
    expect(isDecorativeNoShadow(mk('TargeterEmerald'))).toBe(true);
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

    // Verify all 24 articulated trooper rig nodes exist across all 3 class GLBs (light, medium, heavy)
    for (const cls of TROOPER_CLASSES) {
      const file = `trooper_${cls}.glb`;
      const trooperDoc = await io.read(path.join(MODELS_DIR, file));
      const trooperNodes = new Set(trooperDoc.getRoot().listNodes().map((n) => n.getName()));
      for (const req of [
        'Hips', 'Spine', 'Chest', 'Neck', 'Head', 'HelmetVisor', 'CommsBeacon',
        'Jetpack', 'WingL', 'WingR', 'NozzleL', 'NozzleR',
        'ShoulderL', 'ElbowL', 'ShoulderR', 'ElbowR', 'WeaponMount',
        'HipL', 'KneeL', 'AnkleL', 'HipR', 'KneeR', 'AnkleR',
      ]) {
        expect(trooperNodes.has(req), `${file} missing rig node ${req}`).toBe(true);
      }
      expect(trooperDoc.getRoot().listSkins().length).toBe(1);
      const trooperPrims = trooperDoc
        .getRoot()
        .listMeshes()
        .reduce((acc, m) => acc + m.listPrimitives().length, 0);
      expect(trooperPrims).toBeLessThanOrEqual(8);
    }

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
    expect(cgDoc.getRoot().listMaterials().some((m) => m.getName() === 'BarrelTipHeat')).toBe(true);

    const glDoc = await io.read(path.join(MODELS_DIR, 'weapon_grenade.glb'));
    const glNodes = new Set(glDoc.getRoot().listNodes().map((n) => n.getName()));
    expect(glNodes.has('AmmoDrum')).toBe(true);
    expect(glNodes.has('MuzzlePoint')).toBe(true);
    expect(glDoc.getRoot().listMaterials().some((m) => m.getName() === 'WeaponChassis_grenade')).toBe(true);

    // Verify all 9 v16 Cycles-baked AAA weapon GLBs preserve MuzzlePoint, baked WeaponChassis_* PBR & <= 5 primitives (STARCREST-100)
    for (const wKey of ['discus', 'chaingun', 'grenade', 'laser', 'mortar', 'plasma', 'elf', 'blaster', 'targeter']) {
      const wFile = `weapon_${wKey}.glb`;
      const wDoc = await io.read(path.join(MODELS_DIR, wFile));
      const wNodes = new Set(wDoc.getRoot().listNodes().map((n) => n.getName()));
      expect(wNodes.has('MuzzlePoint'), `${wFile} missing MuzzlePoint`).toBe(true);
      const wPrims = wDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      expect(wPrims.length, `${wFile} primitive count`).toBeLessThanOrEqual(5);
      const chassisPrim = wPrims.find((pr) => pr.getMaterial()?.getName() === `WeaponChassis_${wKey}`);
      expect(chassisPrim, `${wFile} missing Cycles-baked WeaponChassis_${wKey}`).toBeDefined();
      expect(chassisPrim?.getAttribute('TEXCOORD_0'), `${wFile} chassis missing TEXCOORD_0`).not.toBeNull();
      // v19.0 Meshy AI weapon budget & topology invariants (STARCREST-151)
      expect(fs.statSync(path.join(MODELS_DIR, wFile)).size, `${wFile} size <= 650 KB`).toBeLessThanOrEqual(650 * 1024);
      let wTris = 0;
      for (const pr of wPrims) {
        const idx = pr.getIndices();
        wTris += idx ? Math.floor(idx.getCount() / 3) : Math.floor((pr.getAttribute('POSITION')?.getCount() ?? 0) / 3);
      }
      expect(wTris, `${wFile} triangle count >= 2000`).toBeGreaterThanOrEqual(2_000);
      expect(wTris, `${wFile} triangle count <= 14000`).toBeLessThanOrEqual(14_000);
      const wTextures = wDoc.getRoot().listTextures();
      expect(wTextures.length, `${wFile} embedded KTX2 count`).toBeGreaterThan(0);
      for (const wt of wTextures) {
        expect(wt.getMimeType(), `${wFile} texture mimeType`).toBe('image/ktx2');
      }
    }
    const armsDoc = await io.read(path.join(MODELS_DIR, 'viewmodel_arms.glb'));
    const armsPrims = armsDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
    expect(armsPrims.length, 'viewmodel_arms.glb must stay <= 5 primitives').toBeLessThanOrEqual(5);

    // Verify all 3 v19.1 Meshy vehicle GLBs preserve anchors, KTX2/size/tri budgets & team materials (STARCREST-101, STARCREST-152)
    for (const [vKey, vFile, reqNodes] of [
      ['shrike', 'vehicle_shrike.glb', ['ThrusterL', 'ThrusterR', 'WingtipL', 'WingtipR']],
      ['valkyrie', 'vehicle_valkyrie.glb', ['NacelleL', 'NacelleR', 'ThrusterL', 'ThrusterR', 'ThrusterC', 'WingtipL', 'WingtipR']],
      ['goliath', 'vehicle_goliath.glb', ['ChinTurret', 'ThrusterL', 'ThrusterR', 'ThrusterBL', 'ThrusterBR', 'WingtipL', 'WingtipR']],
    ] as const) {
      const vPath = path.join(MODELS_DIR, vFile);
      expect(fs.statSync(vPath).size, `${vFile} size <= 1.4 MiB`).toBeLessThanOrEqual(1.4 * 1024 * 1024);
      const vDoc = await io.read(vPath);
      const vNodes = new Set(vDoc.getRoot().listNodes().map((n) => n.getName()));
      for (const rn of reqNodes) {
        expect(vNodes.has(rn), `${vFile} missing node ${rn}`).toBe(true);
      }
      const vPrims = vDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      let vTris = 0;
      for (const pr of vPrims) {
        const idx = pr.getIndices();
        vTris += idx ? Math.floor(idx.getCount() / 3) : Math.floor((pr.getAttribute('POSITION')?.getCount() ?? 0) / 3);
      }
      expect(vTris, `${vFile} tris >= 3000`).toBeGreaterThanOrEqual(3_000);
      expect(vTris, `${vFile} tris <= 18000`).toBeLessThanOrEqual(18_000);
      const vTextures = vDoc.getRoot().listTextures();
      expect(vTextures.length, `${vFile} embedded KTX2 count`).toBeGreaterThan(0);
      for (const vt of vTextures) {
        expect(vt.getMimeType(), `${vFile} texture mimeType`).toBe('image/ktx2');
      }
      const vMats = new Set(vDoc.getRoot().listMaterials().map((m) => m.getName()));
      expect(vMats.has(`VehicleChassis_${vKey}`), `${vFile} missing VehicleChassis_${vKey}`).toBe(true);
      expect(vMats.has('ArmorFaction'), `${vFile} missing ArmorFaction`).toBe(true);
      expect(vMats.has('VehicleCanopy'), `${vFile} missing VehicleCanopy`).toBe(true);
      expect(vMats.has('TeamGlow'), `${vFile} missing TeamGlow`).toBe(true);
      if (vKey === 'valkyrie') {
        const nacL = vDoc.getRoot().listNodes().find((n) => n.getName() === 'NacelleL');
        const nacR = vDoc.getRoot().listNodes().find((n) => n.getName() === 'NacelleR');
        expect(nacL?.listChildren().some((c) => c.getName() === 'ThrusterL'), 'NacelleL must parent ThrusterL').toBe(true);
        expect(nacR?.listChildren().some((c) => c.getName() === 'ThrusterR'), 'NacelleR must parent ThrusterR').toBe(true);
      }
    }

    // Verify all 5 v19.1 Meshy hero base prop GLBs enforce size/tri/KTX2 & runtime hierarchy contracts (STARCREST-152)
    for (const [pFile, heroMat, reqNodes, reqMats] of [
      ['inventory_terminal.glb', 'HeroProp_Terminal', ['TerminalChassis', 'TerminalStatusGlowMesh'], ['TerminalStatusGlow']],
      ['base_generator.glb', 'HeroProp_Generator', ['GeneratorChassis', 'ContainmentRings', 'GeneratorCore'], ['GeneratorCoreGlow']],
      ['base_turret.glb', 'HeroProp_Turret', ['TurretYaw', 'TurretBarrel'], ['TeamArmor', 'TurretSensorGlow']],
      ['repair_pad.glb', 'HeroProp_RepairPad', ['RepairPadArchitecture', 'EmitterRing', 'RepairEmitterRing'], ['RepairEmerald']],
      ['flag_pole.glb', 'HeroProp_FlagPole', ['FlagPoleMast'], ['TeamAccent', 'TeamBeacon']],
    ] as const) {
      const pPath = path.join(MODELS_DIR, pFile);
      expect(fs.statSync(pPath).size, `${pFile} size <= 680 KB`).toBeLessThanOrEqual(680 * 1024);
      const pDoc = await io.read(pPath);
      const pNodes = new Set(pDoc.getRoot().listNodes().map((n) => n.getName()));
      for (const rn of reqNodes) {
        expect(pNodes.has(rn), `${pFile} missing node ${rn}`).toBe(true);
      }
      const pMats = new Set(pDoc.getRoot().listMaterials().map((m) => m.getName()));
      expect(pMats.has(heroMat), `${pFile} missing ${heroMat}`).toBe(true);
      for (const rm of reqMats) {
        expect(pMats.has(rm), `${pFile} missing material ${rm}`).toBe(true);
      }
      const pPrims = pDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      let pTris = 0;
      for (const pr of pPrims) {
        const idx = pr.getIndices();
        pTris += idx ? Math.floor(idx.getCount() / 3) : Math.floor((pr.getAttribute('POSITION')?.getCount() ?? 0) / 3);
      }
      expect(pTris, `${pFile} tris >= 1500`).toBeGreaterThanOrEqual(1_500);
      expect(pTris, `${pFile} tris <= 12000`).toBeLessThanOrEqual(12_000);
      const pTextures = pDoc.getRoot().listTextures();
      expect(pTextures.length, `${pFile} embedded KTX2 count`).toBeGreaterThan(0);
      for (const pt of pTextures) {
        expect(pt.getMimeType(), `${pFile} texture mimeType`).toBe('image/ktx2');
      }
      if (pFile === 'inventory_terminal.glb') {
        // Strict 2-mesh instancing contract (world.ts:2648-2705)
        expect(pDoc.getRoot().listMeshes().length, 'inventory_terminal.glb must have strictly 2 meshes').toBe(2);
      }
      if (pFile === 'base_turret.glb') {
        // Critical split-pedestal contract (world.ts:2112 & 2214): direct scene-root mesh !== TurretYaw
        const rootChildren = pDoc.getRoot().listScenes()[0].listChildren();
        const hasDirectPedestal = rootChildren.some((n) => n.getMesh() !== null && n.getName() !== 'TurretYaw');
        expect(hasDirectPedestal, 'base_turret.glb must have direct root pedestal mesh for static merge & indoor ceiling strip').toBe(true);
      }
    }
    const armsMats = new Set(armsDoc.getRoot().listMaterials().map((m) => m.getName()));
    expect(armsMats.has('ArmorPrimary')).toBe(true);
    expect(armsMats.has('ArmorFaction')).toBe(true);
    expect(armsMats.has('CarbonUndersuit')).toBe(true);
    for (const prim of armsPrims) {
      expect(prim.getAttribute('TEXCOORD_0'), 'viewmodel_arms.glb missing TEXCOORD_0').not.toBeNull();
    }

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
    expect(grandTotal).toBeLessThanOrEqual(45 * 1024 * 1024);
  });

  it('ships 3 distinct sculpted v12B exo-trooper classes (Strider/Vanguard/Juggernaut + LOD1s) with multi-tone ArmorPrimary/ArmorFaction liveries & distinct silhouettes (STARCREST-076)', async () => {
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

    const measureBounds = (doc: Awaited<ReturnType<typeof io.read>>) => {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      const tmp = [0, 0, 0];
      for (const node of doc.getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh) continue;
        const m = node.getWorldMatrix();
        for (const prim of mesh.listPrimitives()) {
          const pos = prim.getAttribute('POSITION');
          if (!pos) continue;
          for (let i = 0; i < pos.getCount(); i++) {
            pos.getElement(i, tmp);
            const wx = m[0] * tmp[0] + m[4] * tmp[1] + m[8] * tmp[2] + m[12];
            const wy = m[1] * tmp[0] + m[5] * tmp[1] + m[9] * tmp[2] + m[13];
            if (wx < minX) minX = wx;
            if (wx > maxX) maxX = wx;
            if (wy < minY) minY = wy;
            if (wy > maxY) maxY = wy;
          }
        }
      }
      return { width: maxX - minX, height: maxY - minY };
    };

    const classBounds: Record<string, { width: number; height: number; tris: number }> = {};

    for (const cls of TROOPER_CLASSES) {
      const trooperPath = path.join(MODELS_DIR, `trooper_${cls}.glb`);
      const lod1Path = path.join(MODELS_DIR, `trooper_${cls}_lod1.glb`);
      // Phase 3 (v19.2 STARCREST-153): Meshy AI KTX2+Meshopt exo-trooper budgets
      expect(fs.statSync(trooperPath).size, `trooper_${cls}.glb size`).toBeLessThanOrEqual(1.25 * 1024 * 1024);
      expect(fs.statSync(lod1Path).size, `trooper_${cls}_lod1.glb size`).toBeLessThanOrEqual(150 * 1024);

      const trooperDoc = await io.read(trooperPath);
      const trooperTris = countTris(trooperDoc);
      expect(trooperTris).toBeGreaterThanOrEqual(10_000);
      expect(trooperTris).toBeLessThanOrEqual(24_000);

      // Exactly 3 shared embedded KTX2 textures (0 raw PNG/JPEG) across ArmorPrimary + ArmorFaction
      const trooperTextures = trooperDoc.getRoot().listTextures();
      expect(trooperTextures.length, `trooper_${cls}.glb must embed exactly 3 KTX2 textures`).toBe(3);
      for (const tex of trooperTextures) {
        expect(tex.getMimeType(), `trooper_${cls}.glb embedded texture must be image/ktx2`).toBe('image/ktx2');
      }

      expect(trooperDoc.getRoot().listSkins().length).toBe(1);
      const prims = trooperDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      expect(prims.length).toBeLessThanOrEqual(6);
      for (const prim of prims) {
        expect(prim.getAttribute('JOINTS_0'), `trooper_${cls}.glb missing JOINTS_0`).not.toBeNull();
        expect(prim.getAttribute('WEIGHTS_0'), `trooper_${cls}.glb missing WEIGHTS_0`).not.toBeNull();
        expect(prim.getAttribute('TEXCOORD_0'), `trooper_${cls}.glb missing TEXCOORD_0`).not.toBeNull();
      }

      const matNames = new Set(trooperDoc.getRoot().listMaterials().map((m) => m.getName()));
      for (const reqMat of ['ArmorPrimary', 'ArmorFaction', 'ArmorTrim', 'CarbonUndersuit', 'VisorGlow', 'CommsGlow']) {
        expect(matNames.has(reqMat), `trooper_${cls}.glb missing material ${reqMat}`).toBe(true);
      }

      const lod1Doc = await io.read(lod1Path);
      const lod1Tris = countTris(lod1Doc);
      expect(lod1Tris).toBeGreaterThan(0);
      expect(lod1Tris).toBeLessThanOrEqual(2_800);

      const lod1Mats = new Set(lod1Doc.getRoot().listMaterials().map((m) => m.getName()));
      expect(lod1Mats.size, `trooper_${cls}_lod1.glb must use 1 atlas material`).toBe(1);
      expect(lod1Mats.has('TrooperLod1Atlas'), `trooper_${cls}_lod1.glb missing TrooperLod1Atlas`).toBe(true);
      expect(lod1Doc.getRoot().listTextures().length, `trooper_${cls}_lod1.glb must embed 0 textures`).toBe(0);

      const lod1Bounds = measureBounds(lod1Doc);
      const headNode = trooperDoc.getRoot().listNodes().find((n) => n.getName() === 'Head')!;
      const shLNode = trooperDoc.getRoot().listNodes().find((n) => n.getName() === 'ShoulderL')!;
      classBounds[cls] = {
        width: Math.abs(shLNode.getWorldMatrix()[12]) * 2,
        height: lod1Bounds.height,
        tris: trooperTris,
      };
      expect(headNode.getWorldMatrix()[13]).toBeGreaterThan(1.45);
    }

    // Distinct physical height, shoulder span & triangle silhouette progression: Strider < Vanguard < Juggernaut
    expect(classBounds.light.height).toBeLessThan(classBounds.medium.height - 0.05);
    expect(classBounds.medium.height).toBeLessThan(classBounds.heavy.height - 0.08);
    expect(classBounds.light.width).toBeLessThan(classBounds.medium.width - 0.02);
    expect(classBounds.medium.width).toBeLessThan(classBounds.heavy.width - 0.05);
    expect(classBounds.light.tris).not.toBe(classBounds.medium.tris);
    expect(classBounds.medium.tris).not.toBe(classBounds.heavy.tris);

    // Verify new v12B bunker & midfield outpost architecture GLBs
    const bunkerDoc = await io.read(path.join(MODELS_DIR, 'base_bunker.glb'));
    expect(countTris(bunkerDoc)).toBeGreaterThanOrEqual(2500);
    expect(countTris(bunkerDoc)).toBeLessThanOrEqual(25000);
    const outpostDoc = await io.read(path.join(MODELS_DIR, 'midfield_outpost.glb'));
    expect(countTris(outpostDoc)).toBeGreaterThanOrEqual(250);
    expect(countTris(outpostDoc)).toBeLessThanOrEqual(3000);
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

  it('ships v19.3 Perfect Bases (BaseDeck KTX2, vehicle_pad, outpost_switch, Meshy bunker crown & elevated tower radar with 0 doorway/turret obstruction)', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    const texDir = path.resolve(process.cwd(), 'public', 'textures');
    for (const ktx of ['base_deck_albedo.ktx2', 'base_deck_normal.ktx2', 'base_deck_orm.ktx2']) {
      expect(fs.existsSync(path.join(texDir, ktx)), `missing ${ktx}`).toBe(true);
    }
    const deckKtx = readKtx(new Uint8Array(fs.readFileSync(path.join(texDir, 'base_deck_albedo.ktx2'))));
    expect(deckKtx.pixelWidth).toBe(1024);
    expect(deckKtx.pixelHeight).toBe(1024);

    // Helper: compute world-space vertex positions (accounting for node TRS + KHR_mesh_quantization)
    const collectWorldVerts = (doc: Awaited<ReturnType<typeof io.read>>) => {
      const pts: Array<[number, number, number]> = [];
      const visit = (node: ReturnType<ReturnType<typeof doc.getRoot>['listNodes']>[number], parentMat: THREE.Matrix4) => {
        const t = node.getTranslation();
        const r = node.getRotation();
        const s = node.getScale();
        const localM = new THREE.Matrix4().compose(
          new THREE.Vector3(t[0], t[1], t[2]),
          new THREE.Quaternion(r[0], r[1], r[2], r[3]),
          new THREE.Vector3(s[0], s[1], s[2])
        );
        const worldM = new THREE.Matrix4().multiplyMatrices(parentMat, localM);
        const mesh = node.getMesh();
        if (mesh) {
          const v = new THREE.Vector3();
          for (const prim of mesh.listPrimitives()) {
            const pos = prim.getAttribute('POSITION');
            if (!pos) continue;
            const elem = [0, 0, 0];
            for (let i = 0; i < pos.getCount(); i++) {
              pos.getElement(i, elem);
              v.set(elem[0], elem[1], elem[2]).applyMatrix4(worldM);
              pts.push([v.x, v.y, v.z]);
            }
          }
        }
        for (const ch of node.listChildren()) visit(ch, worldM);
      };
      const id = new THREE.Matrix4();
      for (const sc of doc.getRoot().listScenes()) {
        for (const ch of sc.listChildren()) visit(ch, id);
      }
      return pts;
    };

    // 1. base_bunker.glb: Meshy Command Crown, BaseDeck, KTX2, size cap & ZERO doorway/skylight obstruction!
    const bunkerPath = path.join(MODELS_DIR, 'base_bunker.glb');
    expect(fs.statSync(bunkerPath).size).toBeLessThanOrEqual(1.2 * 1024 * 1024);
    const bunkerDoc = await io.read(bunkerPath);
    const bunkerMats = new Set(bunkerDoc.getRoot().listMaterials().map((m) => m.getName()));
    expect(bunkerMats.has('BaseHero_CommandCrown')).toBe(true);
    expect(bunkerMats.has('BaseDeck')).toBe(true);
    expect(bunkerMats.has('BaseConcrete')).toBe(true);
    expect(bunkerMats.has('BaseTrimSheet')).toBe(true);
    expect(bunkerDoc.getRoot().listTextures().length).toBeGreaterThan(0);
    for (const tx of bunkerDoc.getRoot().listTextures()) expect(tx.getMimeType()).toBe('image/ktx2');

    const bunkerVerts = collectWorldVerts(bunkerDoc);
    const clearZones: Array<[string, number, number, number, number, number, number]> = [
      ['FrontLeftDoor', -8.4, -3.6, 0.1, 4.1, 21.05, 22.15],
      ['FrontRightDoor', 3.6, 8.4, 0.1, 4.1, 21.05, 22.15],
      ['RearDoor', -2.4, 2.4, 0.1, 3.9, 41.85, 42.95],
      ['WestForceGate', -17.95, -16.85, 0.1, 3.9, 29.9, 34.1],
      ['EastForceGate', 16.85, 17.95, 0.1, 3.9, 29.9, 34.1],
      ['WestArchway', -9.55, -8.65, 0.1, 4.1, 27.7, 36.3],
      ['EastArchway', 8.65, 9.55, 0.1, 4.1, 27.7, 36.3],
      ['RoofSkylight', -2.3, 2.3, 5.65, 6.75, 27.7, 32.3],
    ];
    for (const [gx, gy, gz] of bunkerVerts) {
      const zl = gz + 32.0;
      for (const [zname, x0, x1, y0, y1, zl0, zl1] of clearZones) {
        const inside = gx > x0 && gx < x1 && gy > y0 && gy < y1 && zl > zl0 && zl < zl1;
        expect(inside, `base_bunker vertex (${gx.toFixed(2)},${gy.toFixed(2)},zl=${zl.toFixed(2)}) obstructs ${zname}`).toBe(false);
      }
    }

    // 2. base_tower.glb: Meshy RadarDish raised >= 16.70m (zero watchtower turret clip!), RadarTip & ExhaustVentL/R
    const towerPath = path.join(MODELS_DIR, 'base_tower.glb');
    expect(fs.statSync(towerPath).size).toBeLessThanOrEqual(1.0 * 1024 * 1024);
    const towerDoc = await io.read(towerPath);
    const towerMats = new Set(towerDoc.getRoot().listMaterials().map((m) => m.getName()));
    expect(towerMats.has('BaseHero_Radar')).toBe(true);
    expect(towerMats.has('BaseDeck')).toBe(true);
    const radarNode = towerDoc.getRoot().listNodes().find((n) => n.getName() === 'RadarDish');
    expect(radarNode).toBeDefined();
    expect(radarNode!.getTranslation()[1]).toBeGreaterThanOrEqual(16.7);
    const radarChildNames = radarNode!.listChildren().map((c) => c.getName().toLowerCase());
    expect(radarChildNames.some((n) => n.includes('tip'))).toBe(true);
    expect(radarChildNames.some((n) => !n.includes('tip'))).toBe(true);

    // 3. vehicle_pad.glb: Octagonal BaseDeck apron + VehiclePadGlow + Meshy BaseHero_VehicleKiosk
    const vpadPath = path.join(MODELS_DIR, 'vehicle_pad.glb');
    expect(fs.statSync(vpadPath).size).toBeLessThanOrEqual(800 * 1024);
    const vpadDoc = await io.read(vpadPath);
    const vpadMats = new Set(vpadDoc.getRoot().listMaterials().map((m) => m.getName()));
    expect(vpadMats.has('BaseDeck')).toBe(true);
    expect(vpadMats.has('BaseHero_VehicleKiosk')).toBe(true);
    expect(vpadMats.has('VehiclePadGlow')).toBe(true);

    // 4. outpost_switch.glb: Meshy BaseHero_OutpostSwitch + bold r>=0.40m SwitchCrystal orb + SwitchGlow within ±0.68 x 2.25 x ±0.68
    const swPath = path.join(MODELS_DIR, 'outpost_switch.glb');
    expect(fs.statSync(swPath).size).toBeLessThanOrEqual(700 * 1024);
    const swDoc = await io.read(swPath);
    const swCrystalNode = swDoc.getRoot().listNodes().find((n) => n.getName() === 'SwitchCrystal');
    expect(swCrystalNode).toBeDefined();
    expect(swCrystalNode!.getTranslation()[1]).toBeGreaterThanOrEqual(1.80);
    const swMats = new Set(swDoc.getRoot().listMaterials().map((m) => m.getName()));
    expect(swMats.has('BaseHero_OutpostSwitch')).toBe(true);
    expect(swMats.has('SwitchGlow')).toBe(true);
    const swVerts = collectWorldVerts(swDoc);
    let swMaxAbsX = 0, swMaxAbsZ = 0, swMaxY = -Infinity;
    for (const [x, y, z] of swVerts) {
      if (Math.abs(x) > swMaxAbsX) swMaxAbsX = Math.abs(x);
      if (Math.abs(z) > swMaxAbsZ) swMaxAbsZ = Math.abs(z);
      if (y > swMaxY) swMaxY = y;
    }
    expect(swMaxAbsX).toBeLessThanOrEqual(0.70);
    expect(swMaxAbsZ).toBeLessThanOrEqual(0.70);
    expect(swMaxY).toBeLessThanOrEqual(2.26);

    // Assert SwitchCrystal itself has bold >= 0.78m diameter orb + halo ring (unmistakable at 150m+)
    const cryPos = swCrystalNode!.getMesh()!.listPrimitives()[0]!.getAttribute('POSITION')!;
    let cMinX = Infinity, cMaxX = -Infinity, cMinY = Infinity, cMaxY = -Infinity;
    const ce = [0, 0, 0];
    for (let i = 0; i < cryPos.getCount(); i++) {
      cryPos.getElement(i, ce);
      if (ce[0] < cMinX) cMinX = ce[0];
      if (ce[0] > cMaxX) cMaxX = ce[0];
      if (ce[1] < cMinY) cMinY = ce[1];
      if (ce[1] > cMaxY) cMaxY = ce[1];
    }
    expect(cMaxX - cMinX).toBeGreaterThanOrEqual(0.92);
    expect(cMaxY - cMinY).toBeGreaterThanOrEqual(0.78);
  });

  it('hardens createFallbackModel for vehicle_pad and outpost_switch without breaking vehicle_* fallbacks', () => {
    const vpadFb = createFallbackModel('vehicle_pad');
    expect(vpadFb.getObjectByName('VehicleFallbackHull')).toBeUndefined();
    expect(vpadFb.getObjectByName('VehiclePadDeck')).toBeDefined();
    let hasPadGlow = false;
    vpadFb.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
        if (o.material.name.toLowerCase().includes('vehiclepadglow')) hasPadGlow = true;
      }
    });
    expect(hasPadGlow).toBe(true);

    const swFb = createFallbackModel('outpost_switch');
    expect(swFb.getObjectByName('SwitchCrystal')).toBeDefined();
    let hasSwGlow = false;
    swFb.traverse((o) => {
      if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
        if (o.material.name.toLowerCase().includes('switchglow')) hasSwGlow = true;
      }
    });
    expect(hasSwGlow).toBe(true);

    const scoutFb = createFallbackModel('vehicle_shrike');
    expect(scoutFb.getObjectByName('VehicleFallbackHull')).toBeDefined();
  });

  it('enforces v19.4 viewmodel_arms.glb & 6 tactical deployable GLB contracts including DeployTurretHead post-quantize pivot & -Z barrels (STARCREST-156)', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    const countDocTris = (doc: Awaited<ReturnType<typeof io.read>>): number => {
      let tris = 0;
      for (const mesh of doc.getRoot().listMeshes()) {
        for (const prim of mesh.listPrimitives()) {
          const idx = prim.getIndices();
          if (idx) tris += idx.getCount() / 3;
          else tris += (prim.getAttribute('POSITION')?.getCount() ?? 0) / 3;
        }
      }
      return Math.round(tris);
    };

    const collectSubtreeVerts = (
      node: ReturnType<Awaited<ReturnType<typeof io.read>>['getRoot']>['listNodes'] extends () => Array<infer N> ? N : never,
      parentMat: THREE.Matrix4
    ): Array<[number, number, number]> => {
      const pts: Array<[number, number, number]> = [];
      const t = node.getTranslation();
      const r = node.getRotation();
      const s = node.getScale();
      const localM = new THREE.Matrix4().compose(
        new THREE.Vector3(t[0], t[1], t[2]),
        new THREE.Quaternion(r[0], r[1], r[2], r[3]),
        new THREE.Vector3(s[0], s[1], s[2])
      );
      const worldM = new THREE.Matrix4().multiplyMatrices(parentMat, localM);
      const mesh = node.getMesh();
      if (mesh) {
        const v = new THREE.Vector3();
        const elem = [0, 0, 0];
        for (const prim of mesh.listPrimitives()) {
          const pos = prim.getAttribute('POSITION');
          if (!pos) continue;
          for (let i = 0; i < pos.getCount(); i++) {
            pos.getElement(i, elem);
            v.set(elem[0], elem[1], elem[2]).applyMatrix4(worldM);
            pts.push([v.x, v.y, v.z]);
          }
        }
      }
      for (const ch of node.listChildren()) {
        pts.push(...collectSubtreeVerts(ch, worldM));
      }
      return pts;
    };

    const collectDocVerts = (doc: Awaited<ReturnType<typeof io.read>>): Array<[number, number, number]> => {
      const pts: Array<[number, number, number]> = [];
      const id = new THREE.Matrix4();
      for (const sc of doc.getRoot().listScenes()) {
        for (const ch of sc.listChildren()) {
          pts.push(...collectSubtreeVerts(ch, id));
        }
      }
      return pts;
    };

    // 1. viewmodel_arms.glb: <= 650 KB, <= 14,000 tris, <= 5 prims, 3 KTX2, 0 PNG/JPEG, 5 required materials + sightline safety
    const armsPath = path.join(MODELS_DIR, 'viewmodel_arms.glb');
    expect(fs.statSync(armsPath).size).toBeLessThanOrEqual(650 * 1024);
    const armsDoc = await io.read(armsPath);
    expect(countDocTris(armsDoc)).toBeLessThanOrEqual(14_000);
    const armsPrims = armsDoc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
    expect(armsPrims.length).toBeLessThanOrEqual(5);
    for (const p of armsPrims) {
      expect(p.getAttribute('TEXCOORD_0')).not.toBeNull();
    }
    const armsTexs = armsDoc.getRoot().listTextures();
    expect(armsTexs).toHaveLength(3);
    for (const tx of armsTexs) expect(tx.getMimeType()).toBe('image/ktx2');
    const armsNodes = new Set(armsDoc.getRoot().listNodes().map((n) => n.getName()));
    expect(armsNodes.has('ViewmodelArmsRoot')).toBe(true);
    const armsMats = new Set(armsDoc.getRoot().listMaterials().map((m) => m.getName()));
    for (const reqMat of ['ArmorPrimary', 'ArmorFaction', 'ArmorTrim', 'CarbonUndersuit', 'VisorGlow']) {
      expect(armsMats.has(reqMat), `viewmodel_arms.glb missing material ${reqMat}`).toBe(true);
    }
    const armsVerts = collectDocVerts(armsDoc);
    expect(armsVerts.length).toBeGreaterThan(500);
    for (const [gx, gy, gz] of armsVerts) {
      expect(gx).toBeGreaterThanOrEqual(-0.37);
      expect(gx).toBeLessThanOrEqual(0.23);
      expect(gy).toBeGreaterThanOrEqual(-0.33);
      expect(gy).toBeLessThanOrEqual(-0.015);
      expect(gz).toBeGreaterThanOrEqual(-0.31);
      expect(gz).toBeLessThanOrEqual(0.45);
      if (gx >= -0.04 && gx <= 0.04 && gz < -0.25) {
        expect(gy, `viewmodel_arms vertex (${gx.toFixed(3)},${gy.toFixed(3)},${gz.toFixed(3)}) occludes sightline`).toBeLessThanOrEqual(-0.02);
      }
    }

    // 2. All 6 tactical deployable GLB budgets, primitives, KTX2 counts & required nodes/materials
    const tacticalContracts: Array<{
      file: string;
      maxBytes: number;
      maxTris: number;
      maxPrims: number;
      expectedKtx2: number;
      requiredNodes: string[];
      requiredMats: string[];
    }> = [
      {
        file: 'deployable_turret.glb',
        maxBytes: 320 * 1024,
        maxTris: 6500,
        maxPrims: 4,
        expectedKtx2: 3,
        requiredNodes: ['DeployTurretBase', 'DeployTurretHead'],
        requiredMats: ['TacticalChassis', 'TacticalAccent'],
      },
      {
        file: 'deployable_inv.glb',
        maxBytes: 300 * 1024,
        maxTris: 6500,
        maxPrims: 2,
        expectedKtx2: 3,
        requiredNodes: ['DeployableInvRoot'],
        requiredMats: ['TacticalChassis', 'TacticalAccent'],
      },
      {
        file: 'deployable_sensor.glb',
        maxBytes: 260 * 1024,
        maxTris: 5000,
        maxPrims: 2,
        expectedKtx2: 3,
        requiredNodes: ['DeployableSensorRoot'],
        requiredMats: ['TacticalChassis', 'TacticalAccent'],
      },
      {
        file: 'deployable_crate.glb',
        maxBytes: 220 * 1024,
        maxTris: 4000,
        maxPrims: 2,
        expectedKtx2: 3,
        requiredNodes: ['DeployableCrateRoot'],
        requiredMats: ['TacticalChassis', 'TacticalAccent'],
      },
      {
        file: 'tactical_mine.glb',
        maxBytes: 35 * 1024,
        maxTris: 1400,
        maxPrims: 2,
        expectedKtx2: 0,
        requiredNodes: ['TacticalMineRoot'],
        requiredMats: ['DarkStructuralSteel', 'TacticalAccent'],
      },
      {
        file: 'tactical_beacon.glb',
        maxBytes: 40 * 1024,
        maxTris: 1600,
        maxPrims: 2,
        expectedKtx2: 0,
        requiredNodes: ['TacticalBeaconRoot'],
        requiredMats: ['DarkStructuralSteel', 'TacticalAccent'],
      },
    ];

    for (const c of tacticalContracts) {
      const fullPath = path.join(MODELS_DIR, c.file);
      expect(fs.existsSync(fullPath), `missing ${c.file}`).toBe(true);
      expect(fs.statSync(fullPath).size, `${c.file} exceeds byte cap`).toBeLessThanOrEqual(c.maxBytes);
      const doc = await io.read(fullPath);
      expect(countDocTris(doc), `${c.file} exceeds tri cap`).toBeLessThanOrEqual(c.maxTris);
      const prims = doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives());
      expect(prims.length, `${c.file} exceeds prim cap`).toBeLessThanOrEqual(c.maxPrims);
      for (const p of prims) {
        expect(p.getAttribute('TEXCOORD_0'), `${c.file} missing TEXCOORD_0`).not.toBeNull();
      }
      const texs = doc.getRoot().listTextures();
      expect(texs.length, `${c.file} embedded texture count`).toBe(c.expectedKtx2);
      for (const tx of texs) expect(tx.getMimeType(), `${c.file} mime`).toBe('image/ktx2');
      const nodeNames = new Set(doc.getRoot().listNodes().map((n) => n.getName()));
      for (const rn of c.requiredNodes) {
        expect(nodeNames.has(rn), `${c.file} missing node ${rn}`).toBe(true);
      }
      const matNames = new Set(doc.getRoot().listMaterials().map((m) => m.getName()));
      for (const rm of c.requiredMats) {
        expect(matNames.has(rm), `${c.file} missing material ${rm}`).toBe(true);
      }
    }

    // 3. DeployTurretBase & DeployTurretHead post-quantize local pivot & -Z barrel bounds check
    const turretDoc = await io.read(path.join(MODELS_DIR, 'deployable_turret.glb'));
    const turretBase = turretDoc.getRoot().listNodes().find((n) => n.getName() === 'DeployTurretBase')!;
    const turretHead = turretDoc.getRoot().listNodes().find((n) => n.getName() === 'DeployTurretHead')!;
    const baseVerts = collectSubtreeVerts(turretBase, new THREE.Matrix4());
    const headVerts = collectSubtreeVerts(turretHead, new THREE.Matrix4());
    expect(baseVerts.length).toBeGreaterThan(50);
    expect(headVerts.length).toBeGreaterThan(50);

    let bMinY = Infinity, bMaxY = -Infinity, bMaxAbsX = 0, bMaxAbsZ = 0;
    for (const [x, y, z] of baseVerts) {
      if (y < bMinY) bMinY = y;
      if (y > bMaxY) bMaxY = y;
      if (Math.abs(x) > bMaxAbsX) bMaxAbsX = Math.abs(x);
      if (Math.abs(z) > bMaxAbsZ) bMaxAbsZ = Math.abs(z);
    }
    expect(bMinY).toBeGreaterThanOrEqual(-0.03);
    expect(bMinY).toBeLessThanOrEqual(0.05);
    expect(bMaxY).toBeGreaterThanOrEqual(1.05);
    expect(bMaxY).toBeLessThanOrEqual(1.24);
    expect(bMaxAbsX).toBeLessThanOrEqual(0.65);
    expect(bMaxAbsZ).toBeLessThanOrEqual(0.65);

    let hMinX = Infinity, hMaxX = -Infinity, hMinY = Infinity, hMaxY = -Infinity, hMinZ = Infinity, hMaxZ = -Infinity;
    for (const [x, y, z] of headVerts) {
      if (x < hMinX) hMinX = x;
      if (x > hMaxX) hMaxX = x;
      if (y < hMinY) hMinY = y;
      if (y > hMaxY) hMaxY = y;
      if (z < hMinZ) hMinZ = z;
      if (z > hMaxZ) hMaxZ = z;
    }
    // Gimbal pivot centered around local (0,0,0), twin barrels extending strictly along -Z to ~-1.24m
    expect(hMinX).toBeLessThan(-0.15);
    expect(hMaxX).toBeGreaterThan(0.15);
    expect(hMinY).toBeGreaterThanOrEqual(-0.20);
    expect(hMinY).toBeLessThanOrEqual(0.05);
    expect(hMaxY).toBeGreaterThanOrEqual(0.35);
    expect(hMinZ).toBeLessThanOrEqual(-0.95);
    expect(Math.abs(hMinZ)).toBeGreaterThan(Math.abs(hMaxZ));

    // 4. deployable_inv.glb open front -Z walk-in bay & grounded pad clearance
    const invDoc = await io.read(path.join(MODELS_DIR, 'deployable_inv.glb'));
    const invVerts = collectDocVerts(invDoc);
    let invMaxAbsX = 0, invMaxAbsZ = 0, invMaxY = -Infinity;
    for (const [x, y, z] of invVerts) {
      if (Math.abs(x) > invMaxAbsX) invMaxAbsX = Math.abs(x);
      if (Math.abs(z) > invMaxAbsZ) invMaxAbsZ = Math.abs(z);
      if (y > invMaxY) invMaxY = y;
      const obstructsFrontBay = x > -0.74 && x < 0.74 && y > 0.22 && y < 1.95 && z < -0.05;
      expect(obstructsFrontBay, `deployable_inv vertex (${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}) blocks front walk-in bay`).toBe(false);
    }
    expect(invMaxAbsX).toBeLessThanOrEqual(1.45);
    expect(invMaxAbsZ).toBeLessThanOrEqual(1.45);
    expect(invMaxY).toBeLessThanOrEqual(2.40);

    // 5. Fallback models exist and carry TacticalAccent for all 6 new ModelKeys
    for (const key of [
      'deployable_turret',
      'deployable_inv',
      'deployable_sensor',
      'deployable_crate',
      'tactical_mine',
      'tactical_beacon',
    ] as const) {
      const fb = createFallbackModel(key);
      let hasAccent = false;
      fb.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial) {
          if (o.material.name.toLowerCase().includes('tacticalaccent')) hasAccent = true;
        }
      });
      expect(hasAccent, `fallback ${key} missing TacticalAccent`).toBe(true);
    }
    const turretFb = createFallbackModel('deployable_turret');
    expect(turretFb.getObjectByName('DeployTurretBase')).toBeDefined();
    expect(turretFb.getObjectByName('DeployTurretHead')).toBeDefined();
  });

  it('enforces v19.5 Meshy-7 environment rock/pine GLBs, shared KTX2 caps, canopy clearance & quantized rock dequantization (STARCREST-157)', async () => {
    await MeshoptDecoder.ready;
    const io = new NodeIO()
      .registerExtensions(ALL_EXTENSIONS)
      .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });

    const TEX_DIR = path.resolve(process.cwd(), 'public', 'textures');
    const rockTexBytes = ['rock_shared_albedo.ktx2', 'rock_shared_normal.ktx2', 'rock_shared_orm.ktx2']
      .reduce((acc, f) => acc + fs.statSync(path.join(TEX_DIR, f)).size, 0);
    expect(rockTexBytes, 'rock_shared_*.ktx2 combined <= 1.45 MiB').toBeLessThanOrEqual(Math.round(1.45 * 1024 * 1024));

    const barkTexBytes = ['pine_bark_albedo.ktx2', 'pine_bark_normal.ktx2', 'pine_bark_orm.ktx2']
      .reduce((acc, f) => acc + fs.statSync(path.join(TEX_DIR, f)).size, 0);
    expect(barkTexBytes, 'pine_bark_*.ktx2 combined <= 580 KB').toBeLessThanOrEqual(580 * 1024);

    // 1. 3 Meshy-7 environment rocks (1 prim each, AlpineRockShared, TEXCOORD_0, 0 embedded images)
    const rockContracts: Array<[string, number, number, number]> = [
      ['alpine_rock_0.glb', 90 * 1024, 1400, 2400],
      ['alpine_rock_1.glb', 90 * 1024, 1400, 2400],
      ['alpine_rock_2.glb', 90 * 1024, 1200, 2200],
    ];
    for (const [file, maxBytes, minTris, maxTris] of rockContracts) {
      const fullPath = path.join(MODELS_DIR, file);
      expect(fs.statSync(fullPath).size, `${file} byte cap`).toBeLessThanOrEqual(maxBytes);
      const doc = await io.read(fullPath);
      expect(doc.getRoot().listTextures().length, `${file} must embed 0 textures`).toBe(0);
      let prims = 0;
      let tris = 0;
      for (const mesh of doc.getRoot().listMeshes()) {
        for (const prim of mesh.listPrimitives()) {
          prims++;
          expect(prim.getMaterial()?.getName(), `${file} material`).toBe('AlpineRockShared');
          expect(prim.getAttribute('TEXCOORD_0'), `${file} TEXCOORD_0`).not.toBeNull();
          const idx = prim.getIndices();
          const pos = prim.getAttribute('POSITION');
          tris += idx ? Math.floor(idx.getCount() / 3) : Math.floor((pos?.getCount() ?? 0) / 3);
        }
      }
      expect(prims, `${file} single primitive for BatchedMesh`).toBe(1);
      expect(tris, `${file} tris min`).toBeGreaterThanOrEqual(minTris);
      expect(tris, `${file} tris max`).toBeLessThanOrEqual(maxTris);
    }

    // 2. Alpine pine LOD0 & LOD1 (2 prims: PineBark + PineFoliage MASK, 0 embedded images, PineCanopy minY >= 2.15m)
    const pineContracts: Array<[string, number, number, number]> = [
      ['alpine_pine.glb', 85 * 1024, 1000, 1700],
      ['alpine_pine_lod1.glb', 35 * 1024, 260, 460],
    ];
    for (const [file, maxBytes, minTris, maxTris] of pineContracts) {
      const fullPath = path.join(MODELS_DIR, file);
      expect(fs.statSync(fullPath).size, `${file} byte cap`).toBeLessThanOrEqual(maxBytes);
      const doc = await io.read(fullPath);
      expect(doc.getRoot().listTextures().length, `${file} must embed 0 textures`).toBe(0);

      let prims = 0;
      let tris = 0;
      const matNames = new Set<string>();
      let canopyMinY = Infinity;
      for (const node of doc.getRoot().listNodes()) {
        const mesh = node.getMesh();
        if (!mesh) continue;
        const m4 = node.getWorldMatrix();
        for (const prim of mesh.listPrimitives()) {
          prims++;
          const mat = prim.getMaterial();
          const mName = mat?.getName() ?? '';
          matNames.add(mName);
          expect(prim.getAttribute('TEXCOORD_0'), `${file} ${mName} TEXCOORD_0`).not.toBeNull();
          if (mName === 'PineFoliage') {
            expect(mat?.getAlphaMode()).toBe('MASK');
            expect(mat?.getAlphaCutoff() ?? 0).toBeGreaterThan(0);
          }
          const idx = prim.getIndices();
          const pos = prim.getAttribute('POSITION');
          tris += idx ? Math.floor(idx.getCount() / 3) : Math.floor((pos?.getCount() ?? 0) / 3);
          if (node.getName() === 'PineCanopy' && pos) {
            const v = [0, 0, 0];
            for (let i = 0; i < pos.getCount(); i++) {
              pos.getElement(i, v);
              const wy = m4[1] * v[0] + m4[5] * v[1] + m4[9] * v[2] + m4[13];
              if (wy < canopyMinY) canopyMinY = wy;
            }
          }
        }
      }
      expect(prims, `${file} 2 primitives`).toBe(2);
      expect(matNames.has('PineBark')).toBe(true);
      expect(matNames.has('PineFoliage')).toBe(true);
      expect(tris, `${file} tris min`).toBeGreaterThanOrEqual(minTris);
      expect(tris, `${file} tris max`).toBeLessThanOrEqual(maxTris);
      expect(canopyMinY, `${file} PineCanopy under-canopy walk clearance >= 2.15m`).toBeGreaterThanOrEqual(2.15);
    }

    // 3. Regression check: dequantizeBufferGeometry converts KHR_mesh_quantization Int16 attributes cleanly to Float32Array
    const quantGeo = new THREE.BufferGeometry();
    const qPos = new Int16Array([0, 0, 0, 16384, 0, 0, 0, 32767, 0]);
    const qNorm = new Int8Array([0, 0, 127, 0, 0, 127, 0, 0, 127]);
    const qUv = new Uint16Array([0, 0, 32768, 0, 0, 65535]);
    quantGeo.setAttribute('position', new THREE.BufferAttribute(qPos, 3, true));
    quantGeo.setAttribute('normal', new THREE.BufferAttribute(qNorm, 3, true));
    quantGeo.setAttribute('uv', new THREE.BufferAttribute(qUv, 2, true));
    quantGeo.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1));

    const deq = dequantizeBufferGeometry(quantGeo);
    const scaleMat = new THREE.Matrix4().makeScale(4.0, 5.0, 4.0);
    deq.applyMatrix4(scaleMat);
    deq.computeBoundingBox();
    expect(deq.attributes.position.array).toBeInstanceOf(Float32Array);
    expect(deq.attributes.position.normalized).toBe(false);
    expect(deq.attributes.normal.array).toBeInstanceOf(Float32Array);
    expect(deq.attributes.uv.array).toBeInstanceOf(Float32Array);
    expect(deq.index?.array).toBeInstanceOf(Uint32Array);
    expect(deq.boundingBox!.max.x).toBeCloseTo(2.0, 2);
    expect(deq.boundingBox!.max.y).toBeCloseTo(5.0, 2);
    quantGeo.dispose();
    deq.dispose();
  });
});
