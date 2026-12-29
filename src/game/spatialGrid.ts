import type { CylinderCollider, WorldColliders } from './types';

const CELL_SIZE = 32;
const INV_CELL_SIZE = 1 / CELL_SIZE;
const GRID_OFFSET = 2048;

interface CylinderSpatialGrid {
  cylRef: readonly CylinderCollider[];
  cylLen: number;
  version: number;
  cells: Map<number, number[]>;
  visitStamp: Int32Array;
  stamp: number;
  activeDepth: number;
}

const gridCache = new WeakMap<WorldColliders, CylinderSpatialGrid>();

function packCellKey(cx: number, cz: number): number {
  const ox = (cx + GRID_OFFSET) & 0xfff;
  const oz = (cz + GRID_OFFSET) & 0xfff;
  return (ox << 12) | oz;
}

function getCylinderGrid(colliders: WorldColliders): CylinderSpatialGrid | null {
  const cyls = colliders.cylinders;
  if (!cyls || cyls.length === 0) return null;

  const ver = colliders.version ?? 0;
  const cached = gridCache.get(colliders);
  if (
    cached &&
    cached.cylRef === cyls &&
    cached.cylLen === cyls.length &&
    cached.version === ver
  ) {
    return cached;
  }

  const cells = new Map<number, number[]>();
  for (let i = 0; i < cyls.length; i++) {
    const c = cyls[i];
    const minCx = Math.floor((c.x - c.radius) * INV_CELL_SIZE);
    const maxCx = Math.floor((c.x + c.radius) * INV_CELL_SIZE);
    const minCz = Math.floor((c.z - c.radius) * INV_CELL_SIZE);
    const maxCz = Math.floor((c.z + c.radius) * INV_CELL_SIZE);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const key = packCellKey(cx, cz);
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(i);
      }
    }
  }

  const grid: CylinderSpatialGrid = {
    cylRef: cyls,
    cylLen: cyls.length,
    version: ver,
    cells,
    visitStamp: new Int32Array(cyls.length),
    stamp: 0,
    activeDepth: 0,
  };
  gridCache.set(colliders, grid);
  return grid;
}

function nextGridStamp(grid: CylinderSpatialGrid): number {
  let s = grid.stamp + 1;
  if (s >= 1_000_000_000) {
    grid.visitStamp.fill(0);
    s = 1;
  }
  grid.stamp = s;
  return s;
}

/**
 * Visits every CylinderCollider whose spatial cell overlaps the square
 * [x - queryRadius, x + queryRadius] x [z - queryRadius, z + queryRadius]
 * at most once per call (zero allocations in the common non-reentrant path).
 */
export function forEachNearbyCylinder(
  colliders: WorldColliders,
  x: number,
  z: number,
  queryRadius: number,
  fn: (c: CylinderCollider) => void
): void {
  const grid = getCylinderGrid(colliders);
  if (!grid) return;

  const cyls = grid.cylRef;
  const cells = grid.cells;
  const minCx = Math.floor((x - queryRadius) * INV_CELL_SIZE);
  const maxCx = Math.floor((x + queryRadius) * INV_CELL_SIZE);
  const minCz = Math.floor((z - queryRadius) * INV_CELL_SIZE);
  const maxCz = Math.floor((z + queryRadius) * INV_CELL_SIZE);

  if (grid.activeDepth === 0) {
    const stamp = nextGridStamp(grid);
    const visitStamp = grid.visitStamp;
    grid.activeDepth = 1;
    try {
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const bucket = cells.get(packCellKey(cx, cz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const idx = bucket[i];
            if (visitStamp[idx] === stamp) continue;
            visitStamp[idx] = stamp;
            fn(cyls[idx]);
          }
        }
      }
    } finally {
      grid.activeDepth = 0;
    }
  } else {
    const seen = new Set<number>();
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = cells.get(packCellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const idx = bucket[i];
          if (seen.has(idx)) continue;
          seen.add(idx);
          fn(cyls[idx]);
        }
      }
    }
  }
}

/**
 * Visits every CylinderCollider in cells traversed by the 2D XZ segment (ax, az) -> (bx, bz)
 * using 4-connected Amanatides-Woo grid DDA, guaranteeing each candidate is visited at most once.
 */
export function forEachSegmentCylinder(
  colliders: WorldColliders,
  ax: number,
  az: number,
  bx: number,
  bz: number,
  fn: (c: CylinderCollider) => void
): void {
  const grid = getCylinderGrid(colliders);
  if (!grid) return;

  const cyls = grid.cylRef;
  const cells = grid.cells;
  const cax = Math.floor(ax * INV_CELL_SIZE);
  const caz = Math.floor(az * INV_CELL_SIZE);
  const cbx = Math.floor(bx * INV_CELL_SIZE);
  const cbz = Math.floor(bz * INV_CELL_SIZE);

  const reentrant = grid.activeDepth > 0;
  const seen = reentrant ? new Set<number>() : null;
  const stamp = reentrant ? 0 : nextGridStamp(grid);
  const visitStamp = grid.visitStamp;

  const visitCell = (cx: number, cz: number): void => {
    const bucket = cells.get(packCellKey(cx, cz));
    if (!bucket) return;
    if (seen) {
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        if (seen.has(idx)) continue;
        seen.add(idx);
        fn(cyls[idx]);
      }
    } else {
      for (let i = 0; i < bucket.length; i++) {
        const idx = bucket[i];
        if (visitStamp[idx] === stamp) continue;
        visitStamp[idx] = stamp;
        fn(cyls[idx]);
      }
    }
  };

  if (!reentrant) grid.activeDepth = 1;
  try {
    const span = Math.abs(cbx - cax) + Math.abs(cbz - caz);
    if (span <= 4) {
      const minCx = cax < cbx ? cax : cbx;
      const maxCx = cax > cbx ? cax : cbx;
      const minCz = caz < cbz ? caz : cbz;
      const maxCz = caz > cbz ? caz : cbz;
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          visitCell(cx, cz);
        }
      }
      return;
    }

    const dx = bx - ax;
    const dz = bz - az;
    const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
    const stepZ = dz > 0 ? 1 : dz < 0 ? -1 : 0;
    const tDeltaX = stepX !== 0 ? Math.abs(CELL_SIZE / dx) : Infinity;
    const tDeltaZ = stepZ !== 0 ? Math.abs(CELL_SIZE / dz) : Infinity;
    const nextBoundaryX = stepX > 0 ? (cax + 1) * CELL_SIZE : cax * CELL_SIZE;
    const nextBoundaryZ = stepZ > 0 ? (caz + 1) * CELL_SIZE : caz * CELL_SIZE;
    let tMaxX = stepX !== 0 ? (nextBoundaryX - ax) / dx : Infinity;
    let tMaxZ = stepZ !== 0 ? (nextBoundaryZ - az) / dz : Infinity;

    let cx = cax;
    let cz = caz;
    visitCell(cx, cz);

    const maxSteps = span + 4;
    for (let step = 0; step < maxSteps && (cx !== cbx || cz !== cbz); step++) {
      if (tMaxX < tMaxZ) {
        cx += stepX;
        tMaxX += tDeltaX;
      } else {
        cz += stepZ;
        tMaxZ += tDeltaZ;
      }
      visitCell(cx, cz);
    }
    if (cx !== cbx || cz !== cbz) {
      visitCell(cbx, cbz);
    }
  } finally {
    if (!reentrant) grid.activeDepth = 0;
  }
}
