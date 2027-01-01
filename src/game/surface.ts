import { DEFAULT_MAP, type MapDefinition } from './maps';
import { forEachNearbyCylinder } from './spatialGrid';
import type { SurfaceType, Vec3, WorldColliders } from './types';

const STRUCTURE_MARGIN_XZ = 0.45;
const STRUCTURE_MARGIN_Y = 0.45;

/**
 * Deterministic surface classification shared by 3D audio foley and ski/impact VFX.
 * Checks base AABB platforms/towers and ramps first, then falls back to map biome slope & altitude.
 */
export function getSurfaceType(
  pos: Vec3,
  colliders: WorldColliders,
  map: MapDefinition = DEFAULT_MAP
): SurfaceType {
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
      return b.surface ?? 'metal';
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
      const minRampY =
        r.thickness !== undefined && r.thickness > 0
          ? rampY - r.thickness - STRUCTURE_MARGIN_Y
          : rampY - STRUCTURE_MARGIN_Y - 0.35;
      if (pos.y >= minRampY && pos.y <= rampY + STRUCTURE_MARGIN_Y + 0.35) {
        return r.surface ?? 'metal';
      }
    }
  }

  // Solid cylinders (rocks, boulders, mesas, tree trunks -> rock; boundary beacons -> metal)
  let cylSurface: SurfaceType | null = null;
  forEachNearbyCylinder(colliders, pos.x, pos.z, STRUCTURE_MARGIN_XZ, (c) => {
    if (cylSurface !== null) return;
    if (pos.y < c.minY - STRUCTURE_MARGIN_Y || pos.y > c.maxY + STRUCTURE_MARGIN_Y) return;
    const dx = pos.x - c.x;
    const dz = pos.z - c.z;
    const maxR = c.radius + STRUCTURE_MARGIN_XZ;
    if (dx * dx + dz * dz <= maxR * maxR) {
      cylSurface = c.surface ?? 'rock';
    }
  });
  if (cylSurface !== null) return cylSurface;

  // Indoor Command & Generator Bunker concrete/metal floor apron for either base on active map
  const absZ = Math.abs(pos.z);
  const bunkerZMin = map.baseZ + 21.0;
  const bunkerZMax = map.baseZ + 43.0;
  if (
    Math.abs(pos.x) <= 18.0 &&
    absZ >= bunkerZMin &&
    absZ <= bunkerZMax &&
    pos.y >= map.basePlateauHeight - 0.5 &&
    pos.y <= map.basePlateauHeight + 0.8
  ) {
    return 'metal';
  }

  return map.getSurfaceType(pos.x, pos.z, pos.y);
}
