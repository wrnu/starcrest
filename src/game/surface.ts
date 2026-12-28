import { getHeight, getNormal } from './terrain';
import type { SurfaceType, Vec3, WorldColliders } from './types';

const STRUCTURE_MARGIN_XZ = 0.45;
const STRUCTURE_MARGIN_Y = 0.45;
const ROCK_NORMAL_Y_THRESHOLD = 0.78;
const SNOW_ELEVATION_THRESHOLD = 10.5;

/**
 * Deterministic surface classification shared by 3D audio foley and ski/impact VFX.
 * Checks base AABB platforms/towers and ramps first, then falls back to terrain slope & altitude.
 */
export function getSurfaceType(pos: Vec3, colliders: WorldColliders): SurfaceType {
  for (let i = 0; i < colliders.boxes.length; i++) {
    const b = colliders.boxes[i];
    if (b.teamGate) continue;
    if (
      pos.x >= b.minX - STRUCTURE_MARGIN_XZ &&
      pos.x <= b.maxX + STRUCTURE_MARGIN_XZ &&
      pos.z >= b.minZ - STRUCTURE_MARGIN_XZ &&
      pos.z <= b.maxZ + STRUCTURE_MARGIN_XZ &&
      pos.y >= b.minY - STRUCTURE_MARGIN_Y &&
      pos.y <= b.maxY + STRUCTURE_MARGIN_Y
    ) {
      return 'metal';
    }
  }

  for (let i = 0; i < colliders.ramps.length; i++) {
    const r = colliders.ramps[i];
    if (
      pos.x >= r.minX - STRUCTURE_MARGIN_XZ &&
      pos.x <= r.maxX + STRUCTURE_MARGIN_XZ &&
      pos.z >= r.minZ - STRUCTURE_MARGIN_XZ &&
      pos.z <= r.maxZ + STRUCTURE_MARGIN_XZ
    ) {
      const t =
        r.axis === 'z'
          ? Math.max(0, Math.min(1, (pos.z - r.minZ) / Math.max(1e-5, r.maxZ - r.minZ)))
          : Math.max(0, Math.min(1, (pos.x - r.minX) / Math.max(1e-5, r.maxX - r.minX)));
      const rampY = r.yStart + (r.yEnd - r.yStart) * t;
      if (Math.abs(pos.y - rampY) <= STRUCTURE_MARGIN_Y + 0.35) {
        return 'metal';
      }
    }
  }

  // Indoor Command & Generator Bunker concrete/metal floor apron (both bases symmetrical across z = 0)
  const absZ = Math.abs(pos.z);
  if (Math.abs(pos.x) <= 18.0 && absZ >= 481.0 && absZ <= 503.0 && pos.y >= 17.5 && pos.y <= 18.8) {
    return 'metal';
  }

  const normal = getNormal(pos.x, pos.z);
  if (normal.y < ROCK_NORMAL_Y_THRESHOLD) {
    return 'rock';
  }
  const terrainY = getHeight(pos.x, pos.z);
  if (terrainY > SNOW_ELEVATION_THRESHOLD) {
    return 'snow';
  }
  return 'grass';
}
