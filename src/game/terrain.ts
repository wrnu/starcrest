import { MAP } from './config';
import type { Vec3 } from './types';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic Mistfall Valley rolling alpine heightfield with symmetrical
 * Crimson Talon (z = +220) and Azure Spire (z = -220) base plateaus,
 * a central midfield ridge, and flanking high-speed ski bowls.
 */
export function getHeight(x: number, z: number): number {
  // Base symmetrical rolling ski hills (15-35 degree slopes)
  const h1 = 15.0 * Math.cos(x * 0.029) * Math.cos(z * 0.025);
  const h2 = 9.5 * Math.cos(x * 0.052 + 0.45) * Math.cos(z * 0.044);
  const h3 = 5.5 * Math.sin(x * 0.019) * Math.cos(z * 0.058);

  // Midfield ridge near (0, 0) for dramatic crest launches
  const midRidge = 17.0 * Math.exp(-(z * z) / 2800) * Math.exp(-(x * x) / 6400);

  // Flanking ski bowls around x = ±120, z = 0 for fast capper routes
  const absX = Math.abs(x);
  const flankBowl =
    -13.5 *
    Math.exp(-((absX - 122) * (absX - 122)) / 3800) *
    Math.exp(-(z * z) / 9500);

  // Mid-to-base descent slopes so players can immediately ski off their base hill
  const baseLeadValley =
    -7.5 *
    Math.exp(-((Math.abs(z) - 135) * (Math.abs(z) - 135)) / 1800) *
    Math.exp(-(x * x) / 14000);

  // Gentle outer bowl rim past 270m to naturally curve skiers back inbounds
  const distEdge = Math.max(Math.abs(x), Math.abs(z));
  const outerRim = 24.0 * smoothstep(265, 350, distEdge);

  let height = 8.0 + h1 + h2 + h3 + midRidge + flankBowl + baseLeadValley + outerRim;

  // Smoothstep-flatten symmetrical base plateaus at (0, +220) and (0, -220)
  const distSouth = Math.hypot(x, z - MAP.BASE_Z);
  const distNorth = Math.hypot(x, z + MAP.BASE_Z);
  const minBaseDist = Math.min(distSouth, distNorth);

  if (minBaseDist < MAP.BASE_BLEND_RADIUS) {
    const blend = smoothstep(MAP.BASE_FLAT_RADIUS, MAP.BASE_BLEND_RADIUS, minBaseDist);
    height = MAP.BASE_PLATEAU_HEIGHT * (1 - blend) + height * blend;
  }

  return height;
}

/**
 * Surface normal via central differences (eps = 0.5m), normalized.
 */
export function getNormal(x: number, z: number): Vec3 {
  const eps = 0.5;
  const dhdx = (getHeight(x + eps, z) - getHeight(x - eps, z)) / (2 * eps);
  const dhdz = (getHeight(x, z + eps) - getHeight(x, z - eps)) / (2 * eps);
  const nx = -dhdx;
  const ny = 1;
  const nz = -dhdz;
  const invLen = 1 / Math.hypot(nx, ny, nz);
  return { x: nx * invLen, y: ny * invLen, z: nz * invLen };
}
