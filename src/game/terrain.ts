import { MAPS } from './maps';
import type { Vec3 } from './types';

/**
 * Deterministic 1400m x 1400m Mistfall Valley rolling alpine heightfield.
 * Delegates directly to MAPS.mistfall_valley so all legacy callers stay 100% compatible.
 */
export function getHeight(x: number, z: number): number {
  return MAPS.mistfall_valley.getHeight(x, z);
}

/**
 * Surface normal via central differences (eps = 0.5m), normalized.
 */
export function getNormal(x: number, z: number): Vec3 {
  return MAPS.mistfall_valley.getNormal(x, z);
}
