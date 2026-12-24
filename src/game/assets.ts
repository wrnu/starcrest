import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BASES } from './config';
import type { Team } from './types';

export type ModelKey =
  | 'trooper'
  | 'weapon_discus'
  | 'weapon_chaingun'
  | 'weapon_grenade'
  | 'base_platform'
  | 'base_ramp'
  | 'base_tower'
  | 'repair_pad'
  | 'flag_pole'
  | 'alpine_pine'
  | 'alpine_rock';

const MODEL_KEYS: ModelKey[] = [
  'trooper',
  'weapon_discus',
  'weapon_chaingun',
  'weapon_grenade',
  'base_platform',
  'base_ramp',
  'base_tower',
  'repair_pad',
  'flag_pole',
  'alpine_pine',
  'alpine_rock',
];

export interface GameAssets {
  models: Record<ModelKey, THREE.Group>;
}

const TEAM_COLORS: Record<
  Team,
  {
    armor: number;
    accent: number;
    beacon: number;
    visor: number;
  }
> = {
  crimson_talon: {
    armor: BASES.crimson_talon.colorHex,
    accent: BASES.crimson_talon.accentHex,
    beacon: 0xff465a,
    visor: 0xff8066,
  },
  azure_spire: {
    armor: BASES.azure_spire.colorHex,
    accent: BASES.azure_spire.accentHex,
    beacon: 0x38d8ff,
    visor: 0x52f2ff,
  },
};

function createFallbackModel(key: ModelKey): THREE.Group {
  const g = new THREE.Group();
  g.name = `fallback_${key}`;
  const mat = new THREE.MeshStandardMaterial({
    color: 0x556470,
    roughness: 0.5,
    metalness: 0.4,
  });

  if (key === 'base_platform') {
    const m = new THREE.Mesh(new THREE.BoxGeometry(12, 4.4, 12), mat);
    m.position.y = 2.2;
    g.add(m);
  } else if (key === 'base_ramp') {
    const m = new THREE.Mesh(new THREE.BoxGeometry(7.5, 0.5, 11.8), mat);
    m.position.y = 2.2;
    g.add(m);
  } else if (key === 'base_tower') {
    const m = new THREE.Mesh(new THREE.BoxGeometry(5.5, 14, 5.5), mat);
    m.position.y = 7;
    g.add(m);
  } else if (key === 'trooper') {
    const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.35, 1.1, 4, 8), mat);
    body.position.y = 1.0;
    g.add(body);
  } else if (key === 'alpine_pine') {
    const cone = new THREE.Mesh(new THREE.ConeGeometry(2.4, 10, 7), mat);
    cone.position.y = 5;
    g.add(cone);
  } else if (key === 'alpine_rock') {
    const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(2.0, 0), mat);
    g.add(rock);
  } else {
    const box = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.8), mat);
    g.add(box);
  }
  return g;
}

function normalizeMaterial(mat: THREE.Material): void {
  if (mat instanceof THREE.MeshStandardMaterial) {
    mat.envMapIntensity = 1.0;
    mat.needsUpdate = true;
  }
}

export async function loadGameAssets(
  onProgress?: (percent: number) => void
): Promise<GameAssets> {
  const loader = new GLTFLoader();
  const base = import.meta.env.BASE_URL || '/';
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;

  let completed = 0;
  const total = MODEL_KEYS.length;
  onProgress?.(0);

  const models = {} as Record<ModelKey, THREE.Group>;

  await Promise.all(
    MODEL_KEYS.map(async (key) => {
      const url = `${normalizedBase}models/${key}.glb`;
      try {
        const gltf = await loader.loadAsync(url);
        const scene = gltf.scene;
        scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            if (Array.isArray(obj.material)) {
              obj.material.forEach(normalizeMaterial);
            } else if (obj.material) {
              normalizeMaterial(obj.material);
            }
          }
        });
        models[key] = scene;
      } catch (err) {
        console.warn(`[assets] Fallback used for ${url}:`, err);
        models[key] = createFallbackModel(key);
      } finally {
        completed++;
        onProgress?.(Math.round((completed / total) * 100));
      }
    })
  );

  return { models };
}

function tintTeamMaterial(mat: THREE.Material, team: Team): THREE.Material {
  const name = mat.name || '';
  if (
    name !== 'TeamArmor' &&
    name !== 'TeamAccent' &&
    name !== 'TeamBeacon' &&
    name !== 'VisorGlow'
  ) {
    return mat;
  }

  const palette = TEAM_COLORS[team];
  const cloned = mat.clone();
  if (cloned instanceof THREE.MeshStandardMaterial) {
    if (name === 'TeamArmor') {
      cloned.color.setHex(palette.armor);
      cloned.emissive.setHex(palette.armor);
      cloned.emissiveIntensity = 0.08;
    } else if (name === 'TeamAccent') {
      cloned.color.setHex(palette.accent);
      cloned.emissive.setHex(palette.accent);
      cloned.emissiveIntensity = 0.35;
    } else if (name === 'TeamBeacon') {
      cloned.color.setHex(palette.beacon);
      cloned.emissive.setHex(palette.beacon);
      cloned.emissiveIntensity = 2.6;
    } else if (name === 'VisorGlow') {
      cloned.color.setHex(palette.visor);
      cloned.emissive.setHex(palette.visor);
      cloned.emissiveIntensity = 2.2;
    }
    cloned.needsUpdate = true;
  }
  return cloned;
}

export function cloneTeamModel(
  source: THREE.Group,
  team: Team,
  castShadow = true,
  receiveShadow = true
): THREE.Group {
  const clone = source.clone(true);
  const matCache = new Map<THREE.Material, THREE.Material>();

  clone.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.castShadow = castShadow;
      obj.receiveShadow = receiveShadow;
      if (Array.isArray(obj.material)) {
        obj.material = obj.material.map((m) => {
          let cached = matCache.get(m);
          if (!cached) {
            cached = tintTeamMaterial(m, team);
            matCache.set(m, cached);
          }
          return cached;
        });
      } else if (obj.material) {
        let cached = matCache.get(obj.material);
        if (!cached) {
          cached = tintTeamMaterial(obj.material, team);
          matCache.set(obj.material, cached);
        }
        obj.material = cached;
      }
    }
  });

  return clone;
}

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

export function disposeGameAssets(assets: GameAssets): void {
  const disposedGeos = new Set<THREE.BufferGeometry>();
  const disposedMats = new Set<THREE.Material>();

  for (const key of MODEL_KEYS) {
    const root = assets.models[key];
    if (!root) continue;
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        if (obj.geometry && !disposedGeos.has(obj.geometry)) {
          disposedGeos.add(obj.geometry);
          obj.geometry.dispose();
        }
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        }
      }
    });
  }
}
