import * as THREE from 'three';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clampHdrTextureRadiance } from './postfxGuard';
import type { MapBiome, Team } from './types';

export type ModelKey =
  | 'trooper_light'
  | 'trooper_light_lod1'
  | 'trooper_medium'
  | 'trooper_medium_lod1'
  | 'trooper_heavy'
  | 'trooper_heavy_lod1'
  | 'weapon_discus'
  | 'weapon_chaingun'
  | 'weapon_grenade'
  | 'weapon_laser'
  | 'weapon_mortar'
  | 'weapon_plasma'
  | 'weapon_elf'
  | 'weapon_blaster'
  | 'weapon_targeter'
  | 'viewmodel_arms'
  | 'vehicle_shrike'
  | 'vehicle_valkyrie'
  | 'vehicle_goliath'
  | 'inventory_terminal'
  | 'base_generator'
  | 'base_turret'
  | 'base_platform'
  | 'base_ramp'
  | 'base_tower'
  | 'base_bunker'
  | 'midfield_outpost'
  | 'outpost_switch'
  | 'vehicle_pad'
  | 'repair_pad'
  | 'flag_pole'
  | 'alpine_pine'
  | 'alpine_pine_lod1'
  | 'alpine_rock_0'
  | 'alpine_rock_1'
  | 'alpine_rock_2'
  | 'deployable_turret'
  | 'deployable_inv'
  | 'deployable_sensor'
  | 'deployable_crate'
  | 'tactical_mine'
  | 'tactical_beacon';

export interface TerrainKtx2Set {
  albedo: THREE.CompressedArrayTexture | null;
  normal: THREE.CompressedArrayTexture | null;
  orh: THREE.CompressedArrayTexture | null;
}

export interface PbrKtx2Set {
  albedo: THREE.CompressedTexture | null;
  normal: THREE.CompressedTexture | null;
  orm: THREE.CompressedTexture | null;
}

export interface SharedEnvTextures {
  baseTrim: PbrKtx2Set;
  baseConcrete: PbrKtx2Set;
  baseDeck: PbrKtx2Set;
  rockShared: PbrKtx2Set;
  pineBough: PbrKtx2Set;
  pineBark: PbrKtx2Set;
  mechSteel: PbrKtx2Set;
  mechRubber: PbrKtx2Set;
  mechCarbon: PbrKtx2Set;
}

export interface GameAssets {
  models: Record<ModelKey, THREE.Group>;
  envHdr: THREE.DataTexture | null;
  envHdrByBiome: Record<MapBiome, THREE.DataTexture | null>;
  terrainTextures: TerrainKtx2Set;
  sharedTextures: SharedEnvTextures;
  ktx2Loaded: boolean;
  hdrLoaded: boolean;
  ktx2Loader: KTX2Loader;
}

const MODEL_KEYS: ModelKey[] = [
  'trooper_light',
  'trooper_light_lod1',
  'trooper_medium',
  'trooper_medium_lod1',
  'trooper_heavy',
  'trooper_heavy_lod1',
  'weapon_discus',
  'weapon_chaingun',
  'weapon_grenade',
  'weapon_laser',
  'weapon_mortar',
  'weapon_plasma',
  'weapon_elf',
  'weapon_blaster',
  'weapon_targeter',
  'viewmodel_arms',
  'vehicle_shrike',
  'vehicle_valkyrie',
  'vehicle_goliath',
  'inventory_terminal',
  'base_generator',
  'base_turret',
  'base_platform',
  'base_ramp',
  'base_tower',
  'base_bunker',
  'midfield_outpost',
  'outpost_switch',
  'vehicle_pad',
  'repair_pad',
  'flag_pole',
  'alpine_pine',
  'alpine_pine_lod1',
  'alpine_rock_0',
  'alpine_rock_1',
  'alpine_rock_2',
  'deployable_turret',
  'deployable_inv',
  'deployable_sensor',
  'deployable_crate',
  'tactical_mine',
  'tactical_beacon',
];

const TEAM_PALETTE: Record<
  Team,
  {
    armorPrimaryHex: number;
    armorFactionHex: number;
    armorTrimHex: number;
    armorHex: number;
    bakedArmorTint: number;
    accentHex: number;
    glowHex: number;
    visorHex: number;
    commsHex: number;
  }
> = {
  crimson_talon: {
    armorPrimaryHex: 0x3e4652, // Obsidian-Charcoal Aerospace Composite
    armorFactionHex: 0xd0262e, // Weathered Blood-Crimson war-paint plates
    armorTrimHex: 0xd49e42, // Burnished Bronze-Gold tactical trim (#cc963c calibrated for PBR)
    armorHex: 0x9e342c,
    bakedArmorTint: 0xa8382e,
    accentHex: 0xd94b3b,
    glowHex: 0xff623c,
    visorHex: 0xffa828, // Polarized Molten Gold-Amber combat visor
    commsHex: 0xff5a36,
  },
  azure_spire: {
    armorPrimaryHex: 0xe4ecf4, // Arctic Ceramic-White composite
    armorFactionHex: 0x1b6ed6, // Cobalt-Sapphire war-paint plates
    armorTrimHex: 0x2cb8d8, // Anodized Glacier-Teal tactical trim (#26a6c9 calibrated for PBR)
    armorHex: 0x4c6e8e,
    bakedArmorTint: 0x566f86,
    accentHex: 0x3b8ed4,
    glowHex: 0x4ef0d0,
    visorHex: 0x4cf0ff, // Polarized Electric Ice-Cyan combat visor
    commsHex: 0x46e8ff,
  },
};

// Shared per-team material cache: guarantees zero redundant shader compiles or clones
const teamMaterialCache = new WeakMap<
  THREE.Material,
  Partial<Record<Team, THREE.Material>>
>();
const createdTeamMaterials = new Set<THREE.MeshStandardMaterial>();
const lod1AtlasTexCache: Partial<
  Record<Team, { map: THREE.DataTexture; ormMap: THREE.DataTexture; emissiveMap: THREE.DataTexture }>
> = {};

function getOrCreateLod1AtlasMaps(team: Team): {
  map: THREE.DataTexture;
  ormMap: THREE.DataTexture;
  emissiveMap: THREE.DataTexture;
} {
  const existing = lod1AtlasTexCache[team];
  if (existing) return existing;

  const palette = TEAM_PALETTE[team];
  const W = 128;
  const H = 16;
  const alb = new Uint8Array(W * H * 4);
  const orm = new Uint8Array(W * H * 4);
  const emi = new Uint8Array(W * H * 4);

  const hexRgb = (hex: number): [number, number, number] => [
    (hex >> 16) & 255,
    (hex >> 8) & 255,
    hex & 255,
  ];
  // 5 horizontal U bands matching build_trooper.py LOD1 atlas UV layout:
  // [0.0..0.2] ArmorPrimary | [0.2..0.4] ArmorFaction | [0.4..0.6] ArmorTrim
  // [0.6..0.8] CarbonUndersuit | [0.8..1.0] VisorGlow (emissive)
  const bands: Array<{
    rgb: [number, number, number];
    rough: number;
    metal: number;
    emissive: boolean;
  }> = [
    { rgb: hexRgb(palette.armorPrimaryHex), rough: 0.38, metal: 0.34, emissive: false },
    { rgb: hexRgb(palette.armorFactionHex), rough: 0.36, metal: 0.30, emissive: false },
    { rgb: hexRgb(palette.armorTrimHex), rough: 0.28, metal: 0.80, emissive: false },
    { rgb: [34, 38, 45], rough: 0.80, metal: 0.14, emissive: false },
    { rgb: hexRgb(palette.visorHex), rough: 0.06, metal: 0.65, emissive: true },
  ];

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const bIdx = Math.min(4, Math.floor(u * 5));
      const b = bands[bIdx];
      // Subtle deterministic micro-panel variation so distant LOD1 plates never look plastic
      const grain = b.emissive ? 1.0 : 0.94 + (((x * 13 + y * 29) & 15) / 15) * 0.12;
      const idx = (y * W + x) * 4;
      alb[idx] = Math.min(255, Math.round(b.rgb[0] * grain));
      alb[idx + 1] = Math.min(255, Math.round(b.rgb[1] * grain));
      alb[idx + 2] = Math.min(255, Math.round(b.rgb[2] * grain));
      alb[idx + 3] = 255;

      orm[idx] = 230;
      orm[idx + 1] = Math.round(b.rough * 255);
      orm[idx + 2] = Math.round(b.metal * 255);
      orm[idx + 3] = 255;

      if (b.emissive) {
        emi[idx] = b.rgb[0];
        emi[idx + 1] = b.rgb[1];
        emi[idx + 2] = b.rgb[2];
        emi[idx + 3] = 255;
      } else {
        emi[idx] = 0;
        emi[idx + 1] = 0;
        emi[idx + 2] = 0;
        emi[idx + 3] = 255;
      }
    }
  }

  const mkTex = (data: Uint8Array, srgb: boolean): THREE.DataTexture => {
    const tex = new THREE.DataTexture(data, W, H, THREE.RGBAFormat);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  };

  const bundle = {
    map: mkTex(alb, true),
    ormMap: mkTex(orm, false),
    emissiveMap: mkTex(emi, true),
  };
  lod1AtlasTexCache[team] = bundle;
  return bundle;
}

export function createFallbackModel(key: ModelKey): THREE.Group {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: 0x6f7c8a,
    roughness: 0.6,
    metalness: 0.25,
  });

  if (key.startsWith('trooper_')) {
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.72, 0.36), mat);
    torso.name = 'Torso';
    torso.position.y = 1.2;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), mat);
    head.name = 'Head';
    head.position.y = 0.56;
    torso.add(head);
    group.add(torso);
  } else if (key.startsWith('alpine_rock')) {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1.5, 1), mat);
    rock.name = 'AlpineRock';
    group.add(rock);
  } else if (key === 'vehicle_pad') {
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(5.65, 5.95, 0.16, 8), mat);
    deck.name = 'VehiclePadDeck';
    deck.position.y = 0.08;
    const glowMat = new THREE.MeshStandardMaterial({
      name: 'VehiclePadGlow',
      color: 0xff5a6e,
      emissive: 0xff5a6e,
      emissiveIntensity: 2.2,
      roughness: 0.2,
      metalness: 0.1,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(4.4, 0.24, 6, 8), glowMat);
    ring.name = 'VehiclePadGlowMesh';
    ring.rotation.x = Math.PI * 0.5;
    ring.position.y = 0.18;
    const kiosk = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.35, 0.68), mat);
    kiosk.name = 'VehiclePadKiosk';
    kiosk.position.set(-5.1, 0.81, 0);
    group.add(deck, ring, kiosk);
  } else if (key === 'outpost_switch') {
    const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.62, 1.48, 8), mat);
    pylon.name = 'OutpostSwitchPylon';
    pylon.position.y = 0.74;
    const glowMat = new THREE.MeshStandardMaterial({
      name: 'SwitchGlow',
      color: 0x98f5ff,
      emissive: 0x98f5ff,
      emissiveIntensity: 2.6,
      roughness: 0.15,
      metalness: 0.18,
    });
    const crystal = new THREE.Mesh(new THREE.IcosahedronGeometry(0.4, 1), glowMat);
    crystal.name = 'SwitchCrystal';
    crystal.position.y = 1.84;
    group.add(pylon, crystal);
  } else if (key.startsWith('vehicle_')) {
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.2, 1.0, 4.8), mat);
    hull.name = 'VehicleFallbackHull';
    group.add(hull);
  } else if (key.startsWith('alpine_pine')) {
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.28, 3.0, 6), mat);
    trunk.position.y = 1.5;
    const crown = new THREE.Mesh(new THREE.ConeGeometry(2.1, 7.2, 8), mat);
    crown.position.y = 5.4;
    group.add(trunk, crown);
  } else if (key === 'deployable_turret') {
    const chassisMat = new THREE.MeshStandardMaterial({
      name: 'TacticalChassis',
      color: 0xffffff,
      roughness: 0.48,
      metalness: 0.80,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      name: 'TacticalAccent',
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.50,
    });
    const baseGrp = new THREE.Group();
    baseGrp.name = 'DeployTurretBase';
    const baseMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.54, 1.15, 8), chassisMat);
    baseMesh.position.y = 0.575;
    baseGrp.add(baseMesh);
    const headGrp = new THREE.Group();
    headGrp.name = 'DeployTurretHead';
    const headCore = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.38, 0.86), chassisMat);
    const headBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 1.15, 8), accentMat);
    headBarrel.rotation.x = Math.PI * 0.5;
    headBarrel.position.set(0, 0.02, -0.68);
    headGrp.add(headCore, headBarrel);
    group.add(baseGrp, headGrp);
  } else if (key === 'deployable_inv') {
    const chassisMat = new THREE.MeshStandardMaterial({
      name: 'TacticalChassis',
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.76,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      name: 'TacticalAccent',
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.35,
    });
    const pad = new THREE.Mesh(new THREE.CylinderGeometry(1.40, 1.45, 0.18, 8), chassisMat);
    pad.position.y = 0.09;
    const back = new THREE.Mesh(new THREE.BoxGeometry(1.45, 2.20, 0.36), chassisMat);
    back.position.set(0, 1.20, 0.78);
    const arch = new THREE.Mesh(new THREE.BoxGeometry(1.80, 0.18, 0.30), accentMat);
    arch.position.set(0, 2.22, 0.40);
    group.add(pad, back, arch);
  } else if (key === 'deployable_sensor') {
    const chassisMat = new THREE.MeshStandardMaterial({
      name: 'TacticalChassis',
      color: 0xffffff,
      roughness: 0.44,
      metalness: 0.80,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      name: 'TacticalAccent',
      color: 0xffffff,
      roughness: 0.30,
      metalness: 0.45,
    });
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.36, 1.55, 6), chassisMat);
    mast.position.y = 0.775;
    const dish = new THREE.Mesh(new THREE.ConeGeometry(0.48, 0.36, 10), accentMat);
    dish.rotation.x = Math.PI * 0.65;
    dish.position.set(0, 1.78, 0);
    group.add(mast, dish);
  } else if (key === 'deployable_crate') {
    const chassisMat = new THREE.MeshStandardMaterial({
      name: 'TacticalChassis',
      color: 0xffffff,
      roughness: 0.44,
      metalness: 0.68,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      name: 'TacticalAccent',
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.40,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.56, 0.62), chassisMat);
    body.position.y = 0.28;
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.10, 0.64), accentMat);
    stripe.position.y = 0.46;
    group.add(body, stripe);
  } else if (key === 'tactical_mine') {
    const chassisMat = new THREE.MeshStandardMaterial({
      name: 'DarkStructuralSteel',
      color: 0x323a44,
      roughness: 0.46,
      metalness: 0.78,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      name: 'TacticalAccent',
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.25,
    });
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.48, 0.18, 8), chassisMat);
    disc.position.y = 0.09;
    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.035, 6, 12), accentMat);
    halo.rotation.x = Math.PI * 0.5;
    halo.position.y = 0.19;
    group.add(disc, halo);
  } else if (key === 'tactical_beacon') {
    const chassisMat = new THREE.MeshStandardMaterial({
      name: 'DarkStructuralSteel',
      color: 0x323a44,
      roughness: 0.46,
      metalness: 0.78,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      name: 'TacticalAccent',
      color: 0xffffff,
      roughness: 0.24,
      metalness: 0.25,
    });
    const pylon = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.24, 1.32, 8), chassisMat);
    pylon.position.y = 0.66;
    const crown = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.035, 6, 12), accentMat);
    crown.rotation.x = Math.PI * 0.5;
    crown.position.y = 1.44;
    group.add(pylon, crown);
  } else {
    group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
  }

  return group;
}

function configureKtx2Texture<T extends THREE.Texture>(
  tex: T,
  isColor: boolean,
  maxAnisotropy: number
): T {
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = Math.min(16, Math.max(1, maxAnisotropy));
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export function applySharedPbrMaps(
  mat: THREE.MeshStandardMaterial,
  maps: PbrKtx2Set,
  options: {
    alphaTest?: number;
    doubleSided?: boolean;
    normalScale?: number;
    metalness?: number;
    roughness?: number;
    aoIntensity?: number;
  } = {}
): void {
  if (maps.albedo) {
    mat.map = maps.albedo;
    mat.color.setHex(0xffffff);
  }
  if (maps.normal) {
    mat.normalMap = maps.normal;
    const ns = options.normalScale ?? 1.0;
    mat.normalScale.set(ns, ns);
  }
  if (maps.orm) {
    mat.aoMap = maps.orm;
    mat.aoMapIntensity = options.aoIntensity ?? 1.0;
    mat.roughnessMap = maps.orm;
    mat.metalnessMap = maps.orm;
    mat.roughness = options.roughness ?? 1.0;
    mat.metalness = options.metalness ?? 1.0;
  }
  if (options.alphaTest !== undefined) {
    mat.alphaTest = options.alphaTest;
    mat.transparent = false;
    mat.depthWrite = true;
  }
  if (options.doubleSided) {
    mat.side = THREE.DoubleSide;
  }
  mat.needsUpdate = true;
}

function bindSharedEnvironmentMaterials(
  root: THREE.Object3D,
  shared: SharedEnvTextures
): void {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      const name = (m.name || '').toLowerCase();

      if (name.includes('basetrimsheet')) {
        applySharedPbrMaps(m, shared.baseTrim, {
          normalScale: 1.0,
          roughness: 1.0,
          metalness: 1.0,
          aoIntensity: 0.92,
        });
      } else if (name.includes('baseconcrete')) {
        applySharedPbrMaps(m, shared.baseConcrete, {
          normalScale: 1.05,
          roughness: 1.0,
          metalness: 1.0,
          aoIntensity: 0.95,
        });
      } else if (name.includes('basedeck')) {
        applySharedPbrMaps(m, shared.baseDeck, {
          normalScale: 1.0,
          roughness: 1.0,
          metalness: 1.0,
          aoIntensity: 0.95,
        });
      } else if (name.includes('darkstructuralsteel')) {
        applySharedPbrMaps(m, shared.mechSteel, {
          normalScale: 0.95,
          roughness: 0.95,
          metalness: 0.72,
          aoIntensity: 0.95,
        });
        m.color.setHex(0x323a44);
      } else if (name.includes('teamarmor') && !m.normalMap) {
        if (shared.mechSteel.normal) {
          m.normalMap = shared.mechSteel.normal;
          m.normalScale.set(0.75, 0.75);
        }
        if (shared.mechSteel.orm) {
          m.aoMap = shared.mechSteel.orm;
          m.aoMapIntensity = 0.85;
          m.roughnessMap = shared.mechSteel.orm;
        }
        m.roughness = 0.56;
        m.metalness = 0.22;
        m.needsUpdate = true;
      } else if (name.includes('alpinerockshared')) {
        applySharedPbrMaps(m, shared.rockShared, {
          normalScale: 1.15,
          roughness: 1.0,
          metalness: 1.0,
          aoIntensity: 1.0,
        });
      } else if (name.includes('pinefoliage')) {
        applySharedPbrMaps(m, shared.pineBough, {
          alphaTest: 0.5,
          doubleSided: true,
          normalScale: 0.85,
          roughness: 1.0,
          metalness: 0.0,
          aoIntensity: 0.85,
        });
      } else if (name.includes('pinebark')) {
        applySharedPbrMaps(m, shared.pineBark, {
          normalScale: 1.05,
          roughness: 1.0,
          metalness: 0.0,
          aoIntensity: 0.9,
        });
      } else if (name.includes('armortrim')) {
        applySharedPbrMaps(m, shared.mechSteel, {
          normalScale: 0.9,
          roughness: 0.30,
          metalness: 0.82,
          aoIntensity: 0.95,
        });
        m.color.setHex(0xd4dce6);
      } else if (name.includes('brushedtitanium')) {
        applySharedPbrMaps(m, shared.mechSteel, {
          normalScale: 0.85,
          roughness: 0.34,
          metalness: 0.9,
          aoIntensity: 0.9,
        });
        m.color.setHex(0xd4dce6);
      } else if (name.includes('gunmetalbarrels') || name.includes('gunmetaldrum')) {
        applySharedPbrMaps(m, shared.mechSteel, {
          normalScale: 1.0,
          roughness: 0.95,
          metalness: 1.0,
          aoIntensity: 0.95,
        });
        m.color.setHex(0x6c7480);
      } else if (name.includes('carbonundersuit') || name.includes('darkundersuit')) {
        applySharedPbrMaps(m, shared.mechCarbon, {
          normalScale: 1.15,
          roughness: 0.88,
          metalness: 0.08,
          aoIntensity: 1.0,
        });
        m.color.setHex(0x2c323a);
      } else if (name.includes('vehiclecanopy')) {
        m.color.setHex(0x091c2e);
        m.transparent = true;
        m.opacity = 0.72;
        m.roughness = 0.05;
        m.metalness = 0.32;
        m.envMapIntensity = 2.2;
        m.depthWrite = false;
        if ('clearcoat' in m) {
          (m as THREE.MeshPhysicalMaterial).clearcoat = 1.0;
          (m as THREE.MeshPhysicalMaterial).clearcoatRoughness = 0.04;
        }
        m.needsUpdate = true;
      } else if (name.includes('opticglass')) {
        m.transparent = true;
        m.opacity = 0.62;
        m.roughness = 0.04;
        m.metalness = 0.35;
        m.side = THREE.DoubleSide;
        m.depthWrite = false;
        m.needsUpdate = true;

      } else if (name.includes('tacticalchassis')) {
        // Preserve embedded KTX2 PBR maps on Meshy/kitbash tactical deployables
        m.color.setHex(0xffffff);
        m.envMapIntensity = Math.max(1.15, m.envMapIntensity || 1.15);
        m.needsUpdate = true;
      } else if (name.includes('tacticalaccent')) {
        // Preserve embedded KTX2 maps when present; give crisp defaults when untextured (mine/beacon)
        m.color.setHex(0xffffff);
        if (!m.normalMap && !m.roughnessMap) {
          m.roughness = 0.26;
          m.metalness = 0.28;
        }
        m.envMapIntensity = Math.max(1.25, m.envMapIntensity || 1.25);
        m.needsUpdate = true;
      } else if (name.includes('teamaccent')) {
        applySharedPbrMaps(m, shared.mechSteel, {
          normalScale: 0.85,
          roughness: 0.9,
          metalness: 0.85,
          aoIntensity: 0.85,
        });
      } else if ((name.includes('armorprimary') || name.includes('armorfaction')) && !m.normalMap) {
        if (shared.mechSteel.normal) {
          m.normalMap = shared.mechSteel.normal;
          m.normalScale.set(0.55, 0.55);
        }
        if (shared.mechSteel.orm) {
          m.aoMap = shared.mechSteel.orm;
          m.aoMapIntensity = 0.85;
          m.roughnessMap = shared.mechSteel.orm;
          m.roughness = 0.72;
        }
        m.needsUpdate = true;
      }
    }
  });
}

/**
 * Shares baked textures from LOD0 hero trooper onto LOD1 meshes with matching
 * material names so LOD1 pays zero additional texture VRAM.
 */
function shareTrooperLodMaterials(
  lod0: THREE.Group,
  lod1: THREE.Group
): void {
  const byName = new Map<string, THREE.MeshStandardMaterial>();
  lod0.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (m instanceof THREE.MeshStandardMaterial && m.name) {
        byName.set(m.name, m);
      }
    }
  });

  lod1.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((m) =>
        m instanceof THREE.MeshStandardMaterial && m.name && byName.has(m.name)
          ? byName.get(m.name)!
          : m
      );
    } else if (
      obj.material instanceof THREE.MeshStandardMaterial &&
      obj.material.name &&
      byName.has(obj.material.name)
    ) {
      obj.material = byName.get(obj.material.name)!;
    }
  });
}

function getOrCreateTeamMaterial(
  srcMat: THREE.Material,
  team: Team
): THREE.Material {
  const name = (srcMat.name || '').toLowerCase();
  const isTeamSensitive =
    name.includes('armorprimary') ||
    name.includes('armorfaction') ||
    name.includes('armortrim') ||
    name.includes('trooperlod1atlas') ||
    name.includes('teamarmor') ||
    name.includes('teamaccent') ||
    name.includes('teamtrim') ||
    name.includes('teamglow') ||
    name.includes('teambeacon') ||
    name.includes('visorglow') ||
    name.includes('commsglow');

  if (!isTeamSensitive || !(srcMat instanceof THREE.MeshStandardMaterial)) {
    return srcMat;
  }

  let entry = teamMaterialCache.get(srcMat);
  if (!entry) {
    entry = {};
    teamMaterialCache.set(srcMat, entry);
  }
  const cached = entry[team];
  if (cached) return cached;

  const palette = TEAM_PALETTE[team];
  const mat = srcMat.clone();

  if (name.includes('commsglow')) {
    mat.color.setHex(palette.commsHex);
    mat.emissive.setHex(palette.commsHex);
    mat.emissiveIntensity = 1.75;
    mat.roughness = 0.14;
  } else if (name.includes('teamglow') || name.includes('teambeacon')) {
    mat.color.setHex(palette.glowHex);
    mat.emissive.setHex(palette.glowHex);
    mat.emissiveIntensity = Math.max(1.75, mat.emissiveIntensity || 1.85);
    mat.roughness = 0.2;
  } else if (name.includes('visorglow')) {
    // Polarized reflective ballistic mirror visor — reflects biome sky & sun cleanly!
    mat.color.setHex(palette.visorHex);
    mat.emissive.setHex(palette.visorHex);
    mat.emissiveIntensity = 1.35;
    mat.roughness = 0.06;
    mat.metalness = 0.78;
    mat.envMapIntensity = 2.35;
  } else if (name.includes('trooperlod1atlas')) {
    const atlas = getOrCreateLod1AtlasMaps(team);
    mat.color.setHex(0xffffff);
    mat.map = atlas.map;
    mat.roughnessMap = atlas.ormMap;
    mat.metalnessMap = atlas.ormMap;
    mat.aoMap = null;
    mat.normalMap = null;
    mat.roughness = 1.0;
    mat.metalness = 1.0;
    mat.emissive.setHex(0xffffff);
    mat.emissiveMap = atlas.emissiveMap;
    mat.emissiveIntensity = 1.85;
    mat.envMapIntensity = 1.25;
  } else if (name.includes('armortrim')) {
    mat.color.setHex(palette.armorTrimHex);
    mat.roughness = 0.28;
    mat.metalness = 0.80;
    mat.envMapIntensity = 1.45;
  } else if (name.includes('armorprimary')) {
    mat.color.setHex(palette.armorPrimaryHex);
    if (mat.aoMap) mat.aoMapIntensity = 1.0;
    if (mat.normalMap) mat.normalScale.set(1.35, 1.35);
    mat.envMapIntensity = 1.25;
  } else if (name.includes('armorfaction')) {
    mat.color.setHex(palette.armorFactionHex);
    if (mat.aoMap) mat.aoMapIntensity = 1.0;
    if (mat.normalMap) mat.normalScale.set(1.35, 1.35);
    mat.envMapIntensity = 1.25;
  } else if (name.includes('teamaccent') || name.includes('teamtrim')) {
    mat.color.setHex(palette.accentHex);
    if (!mat.roughnessMap) mat.roughness = 0.34;
    if (!mat.metalnessMap) mat.metalness = 0.55;
  } else if (name.includes('teamarmor')) {
    // Preserve baked satin-composite albedo detail for base architecture trims
    mat.color.setHex(mat.map ? palette.bakedArmorTint : palette.armorHex);
    if (mat.aoMap) mat.aoMapIntensity = 0.85;
  }

  mat.needsUpdate = true;
  entry[team] = mat;
  createdTeamMaterials.add(mat);
  return mat;
}

/**
 * Loads all Meshopt+KTX2 glTF models, 2K alpine HDRI, 4-layer KTX2 terrain arrays,
 * and shared environment KTX2 texture sets in parallel using the single shared renderer.
 */
export async function loadGameAssets(
  renderer: THREE.WebGLRenderer,
  onProgress?: (percent: number) => void
): Promise<GameAssets> {
  const baseUrl = import.meta.env.BASE_URL ?? '/';
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const maxAniso = renderer.capabilities.getMaxAnisotropy();

  const ktx2Loader = new KTX2Loader();
  ktx2Loader.setTranscoderPath(`${normalizedBase}decoders/basis/`);
  ktx2Loader.detectSupport(renderer);

  const gltfLoader = new GLTFLoader();
  gltfLoader.setKTX2Loader(ktx2Loader);
  gltfLoader.setMeshoptDecoder(MeshoptDecoder);

  const rgbeLoader = new RGBELoader();
  rgbeLoader.setDataType(THREE.HalfFloatType);

  const sharedSpecs = [
    ['baseTrim', 'albedo', 'textures/base_trim_albedo.ktx2', true],
    ['baseTrim', 'normal', 'textures/base_trim_normal.ktx2', false],
    ['baseTrim', 'orm', 'textures/base_trim_orm.ktx2', false],
    ['baseConcrete', 'albedo', 'textures/base_concrete_albedo.ktx2', true],
    ['baseConcrete', 'normal', 'textures/base_concrete_normal.ktx2', false],
    ['baseConcrete', 'orm', 'textures/base_concrete_orm.ktx2', false],
    ['baseDeck', 'albedo', 'textures/base_deck_albedo.ktx2', true],
    ['baseDeck', 'normal', 'textures/base_deck_normal.ktx2', false],
    ['baseDeck', 'orm', 'textures/base_deck_orm.ktx2', false],
    ['rockShared', 'albedo', 'textures/rock_shared_albedo.ktx2', true],
    ['rockShared', 'normal', 'textures/rock_shared_normal.ktx2', false],
    ['rockShared', 'orm', 'textures/rock_shared_orm.ktx2', false],
    ['pineBough', 'albedo', 'textures/pine_bough_albedo.ktx2', true],
    ['pineBough', 'normal', 'textures/pine_bough_normal.ktx2', false],
    ['pineBough', 'orm', 'textures/pine_bough_orm.ktx2', false],
    ['pineBark', 'albedo', 'textures/pine_bark_albedo.ktx2', true],
    ['pineBark', 'normal', 'textures/pine_bark_normal.ktx2', false],
    ['pineBark', 'orm', 'textures/pine_bark_orm.ktx2', false],
    ['mechSteel', 'albedo', 'textures/mech_steel_albedo.ktx2', true],
    ['mechSteel', 'normal', 'textures/mech_steel_normal.ktx2', false],
    ['mechSteel', 'orm', 'textures/mech_steel_orm.ktx2', false],
    ['mechRubber', 'albedo', 'textures/mech_rubber_albedo.ktx2', true],
    ['mechRubber', 'normal', 'textures/mech_rubber_normal.ktx2', false],
    ['mechRubber', 'orm', 'textures/mech_rubber_orm.ktx2', false],
    ['mechCarbon', 'albedo', 'textures/mech_carbon_albedo.ktx2', true],
    ['mechCarbon', 'normal', 'textures/mech_carbon_normal.ktx2', false],
    ['mechCarbon', 'orm', 'textures/mech_carbon_orm.ktx2', false],
  ] as const;

  const terrainSpecs = [
    ['albedo', 'textures/terrain_albedo.ktx2', true],
    ['normal', 'textures/terrain_normal.ktx2', false],
    ['orh', 'textures/terrain_orh.ktx2', false],
  ] as const;

  const hdrSpecs: ReadonlyArray<readonly [MapBiome, string]> = [
    ['alpine', 'env/mistfall_alpine_1k.hdr'],
    ['canyon', 'env/skybridge_twilight_1k.hdr'],
    ['mesa', 'env/sunscorch_desert_1k.hdr'],
  ];
  const totalItems = MODEL_KEYS.length + sharedSpecs.length + terrainSpecs.length + hdrSpecs.length;
  let completed = 0;
  const tickProgress = (): void => {
    completed++;
    onProgress?.(Math.min(100, Math.round((completed / totalItems) * 100)));
  };

  const models = {} as Record<ModelKey, THREE.Group>;
  const terrainTextures: TerrainKtx2Set = {
    albedo: null,
    normal: null,
    orh: null,
  };
  const sharedTextures: SharedEnvTextures = {
    baseTrim: { albedo: null, normal: null, orm: null },
    baseConcrete: { albedo: null, normal: null, orm: null },
    baseDeck: { albedo: null, normal: null, orm: null },
    rockShared: { albedo: null, normal: null, orm: null },
    pineBough: { albedo: null, normal: null, orm: null },
    pineBark: { albedo: null, normal: null, orm: null },
    mechSteel: { albedo: null, normal: null, orm: null },
    mechRubber: { albedo: null, normal: null, orm: null },
    mechCarbon: { albedo: null, normal: null, orm: null },
  };
  const envHdrByBiome: Record<MapBiome, THREE.DataTexture | null> = {
    alpine: null,
    canyon: null,
    mesa: null,
    caldera: null,
  };
  let envHdr: THREE.DataTexture | null = null;
  let ktx2OkCount = 0;
  const missingTrooperLod1 = new Set<string>();

  const tasks: Promise<void>[] = [];

  // 1. Load 3 dedicated per-biome CC0 1K Poly Haven HDRIs (Mistfall, Skybridge, Sunscorch)
  for (const [biome, relPath] of hdrSpecs) {
    tasks.push(
      rgbeLoader
        .loadAsync(`${normalizedBase}${relPath}`)
        .then((tex) => {
          clampHdrTextureRadiance(tex, 512);
          tex.mapping = THREE.EquirectangularReflectionMapping;
          envHdrByBiome[biome] = tex;
          if (biome === 'alpine') envHdr = tex;
        })
        .catch((err) => {
          console.warn(`[Starcrest] Failed to load ${relPath}, using Sky fallback:`, err);
        })
        .finally(tickProgress)
    );
  }

  // 2. Load 4-Layer Terrain KTX2 Texture Arrays
  for (const [slot, relPath, isColor] of terrainSpecs) {
    tasks.push(
      ktx2Loader
        .loadAsync(`${normalizedBase}${relPath}`)
        .then((tex) => {
          configureKtx2Texture(tex, isColor, maxAniso);
          terrainTextures[slot] = tex as unknown as THREE.CompressedArrayTexture;
          ktx2OkCount++;
        })
        .catch((err) => {
          console.warn(`[Starcrest] Failed to load ${relPath}:`, err);
        })
        .finally(tickProgress)
    );
  }

  // 3. Load Shared Environment KTX2 Atlases
  for (const [groupName, slot, relPath, isColor] of sharedSpecs) {
    tasks.push(
      ktx2Loader
        .loadAsync(`${normalizedBase}${relPath}`)
        .then((tex) => {
          configureKtx2Texture(tex, isColor, maxAniso);
          sharedTextures[groupName][slot] = tex;
          ktx2OkCount++;
        })
        .catch((err) => {
          console.warn(`[Starcrest] Failed to load ${relPath}:`, err);
        })
        .finally(tickProgress)
    );
  }

  // 4. Load all 15 glTF Models
  for (const key of MODEL_KEYS) {
    const url = `${normalizedBase}models/${key}.glb`;
    tasks.push(
      gltfLoader
        .loadAsync(url)
        .then((gltf) => {
          const root = gltf.scene;
          root.name = key;
          root.traverse((obj) => {
            if (obj instanceof THREE.Mesh) {
              obj.castShadow = true;
              obj.receiveShadow = true;
              const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
              for (const m of mats) {
                if (m instanceof THREE.MeshStandardMaterial) {
                  m.envMapIntensity = Math.max(1.0, m.envMapIntensity || 1.15);
                  const texAniso = Math.min(8, Math.max(1, maxAniso));
                  if (m.map) m.map.anisotropy = texAniso;
                  if (m.normalMap) m.normalMap.anisotropy = texAniso;
                  if (m.roughnessMap) m.roughnessMap.anisotropy = texAniso;
                  if (m.metalnessMap) m.metalnessMap.anisotropy = texAniso;
                  if (m.aoMap) m.aoMap.anisotropy = texAniso;
                }
              }
            }
          });
          models[key] = root;
        })
        .catch((err) => {
          if (key.endsWith('_lod1') && key.startsWith('trooper_')) {
            missingTrooperLod1.add(key);
          } else {
            console.warn(`[Starcrest] Failed to load ${url}, using fallback:`, err);
          }
          models[key] = createFallbackModel(key);
        })
        .finally(tickProgress)
    );
  }

  await Promise.all(tasks);

  // Bind shared KTX2 maps once across all environment & base models
  for (const key of MODEL_KEYS) {
    bindSharedEnvironmentMaterials(models[key], sharedTextures);
  }

  // Share each class's LOD0 textures onto its LOD1 (0 extra VRAM!)
  for (const cls of ['light', 'medium', 'heavy'] as const) {
    const lod0Key = `trooper_${cls}` as ModelKey;
    const lod1Key = `trooper_${cls}_lod1` as ModelKey;
    if (missingTrooperLod1.has(lod1Key)) {
      models[lod1Key] = models[lod0Key].clone(true);
    } else {
      shareTrooperLodMaterials(models[lod0Key], models[lod1Key]);
    }
  }

  return {
    models,
    envHdr: envHdr ?? envHdrByBiome.canyon ?? envHdrByBiome.mesa,
    envHdrByBiome,
    terrainTextures,
    sharedTextures,
    ktx2Loaded: ktx2OkCount === sharedSpecs.length + terrainSpecs.length,
    hdrLoaded: envHdr !== null,
    ktx2Loader,
  };
}

/**
 * Clones a loaded glTF scene graph while sharing geometry & GPU materials.
 */
export function cloneAssetScene(
  source: THREE.Group,
  castShadow = true,
  receiveShadow = true
): THREE.Group {
  const clone = source.clone(true);
  clone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = castShadow;
      obj.receiveShadow = receiveShadow;
    }
  });
  return clone;
}

/**
 * Clones a loaded model and binds cached faction-colored PBR materials.
 */
export function isDecorativeNoShadow(mat: THREE.Material | THREE.Material[]): boolean {
  const arr = Array.isArray(mat) ? mat : [mat];
  if (arr.length !== 1) return false;
  const n = (arr[0]?.name || '').toLowerCase();
  return (
    n.includes('glow') ||
    n.includes('beacon') ||
    n.includes('visor') ||
    n.includes('accent') ||
    n.includes('teamtrim') ||
    n.includes('plasma') ||
    n.includes('opticglass') ||
    n.includes('vehiclecanopy') ||
    n.includes('commandglow') ||
    n.includes('commsglow') ||
    n.includes('lasercyan') ||
    n.includes('mortaremerald') ||
    n.includes('plasmaamber') ||
    n.includes('elfviolet') ||
    n.includes('blasterruby') ||
    n.includes('targeteremerald') ||
    n.includes('statusglow') ||
    n.includes('coreglow') ||
    n.includes('sensorglow') ||
    n.includes('interiorlight') ||
    n.includes('warmfloodlight')
  );
}

export function cloneTeamModel(
  source: THREE.Group,
  team: Team,
  castShadow = true,
  receiveShadow = true
): THREE.Group {
  const clone = SkeletonUtils.clone(source) as THREE.Group;
  clone.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    obj.castShadow = castShadow && !isDecorativeNoShadow(obj.material);
    obj.receiveShadow = receiveShadow;

    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map((m) => getOrCreateTeamMaterial(m, team));
    } else if (obj.material) {
      obj.material = getOrCreateTeamMaterial(obj.material, team);
    }
  });
  return clone;
}

/**
 * Disposes all GPU geometries, materials, KTX2/HDR textures, and transcoder workers.
 */
export function disposeGameAssets(assets: GameAssets): void {
  const seenGeo = new Set<THREE.BufferGeometry>();
  const seenMat = new Set<THREE.Material>();
  const seenTex = new Set<THREE.Texture>();

  const disposeTex = (t: THREE.Texture | null | undefined): void => {
    if (t && !seenTex.has(t)) {
      seenTex.add(t);
      t.dispose();
    }
  };

  disposeTex(assets.envHdr);
  if (assets.envHdrByBiome) {
    disposeTex(assets.envHdrByBiome.alpine);
    disposeTex(assets.envHdrByBiome.canyon);
    disposeTex(assets.envHdrByBiome.mesa);
    disposeTex(assets.envHdrByBiome.caldera);
  }
  disposeTex(assets.terrainTextures.albedo);
  disposeTex(assets.terrainTextures.normal);
  disposeTex(assets.terrainTextures.orh);

  for (const set of Object.values(assets.sharedTextures)) {
    disposeTex(set.albedo);
    disposeTex(set.normal);
    disposeTex(set.orm);
  }

  for (const key of MODEL_KEYS) {
    const root = assets.models[key];
    if (!root) continue;
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (obj.geometry && !seenGeo.has(obj.geometry)) {
        seenGeo.add(obj.geometry);
        obj.geometry.dispose();
      }
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m || seenMat.has(m)) continue;
        seenMat.add(m);
        if (m instanceof THREE.MeshStandardMaterial) {
          disposeTex(m.map);
          disposeTex(m.normalMap);
          disposeTex(m.roughnessMap);
          disposeTex(m.metalnessMap);
          disposeTex(m.aoMap);
          disposeTex(m.emissiveMap);
        }
        m.dispose();
      }
    });
  }

  for (const mat of createdTeamMaterials) {
    if (!seenMat.has(mat)) {
      seenMat.add(mat);
      mat.dispose();
    }
  }
  createdTeamMaterials.clear();
  for (const team of ['crimson_talon', 'azure_spire'] as const) {
    const atlas = lod1AtlasTexCache[team];
    if (atlas) {
      disposeTex(atlas.map);
      disposeTex(atlas.ormMap);
      disposeTex(atlas.emissiveMap);
      delete lod1AtlasTexCache[team];
    }
  }

  assets.ktx2Loader.dispose();
}
