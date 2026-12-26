import { MAP } from './config';
import type { Vec3 } from './types';

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Deterministic 1400m x 1400m Mistfall Valley rolling alpine heightfield with
 * symmetrical Crimson Talon (z = +460) and Azure Spire (z = -460) base plateaus,
 * a twin-shoulder central ridge cradling a neutral midfield relay saddle at (0, 0),
 * wide 180-260m flanking ski bowls, and a high outer alpine bowl rim.
 */
export function getHeight(x: number, z: number): number {
  // Broad symmetrical rolling classic ski hills
  const h1 = 24.0 * Math.cos(x * 0.015) * Math.cos(z * 0.013);
  const h2 = 13.0 * Math.cos(x * 0.028 + 0.45) * Math.cos(z * 0.023);
  const h3 = 7.0 * Math.sin(x * 0.010) * Math.cos(z * 0.031);

  const absX = Math.abs(x);
  const absZ = Math.abs(z);

  // Twin-shoulder central ridge flanking x = ±115, z = 0 (framing the midfield relay saddle)
  const midRidge =
    26.0 *
    Math.exp(-(z * z) / 10500) *
    Math.exp(-((absX - 115) * (absX - 115)) / 5600);

  // Broad skiable Gaussian saddle dip around (0, 0) so the midfield relay sits smoothly in a valley pass
  const midSaddleDip =
    -30.0 *
    Math.exp(-(x * x) / 7600) *
    Math.exp(-(z * z) / 10500);

  // Wide high-speed flanking ski bowls around |x| = 240, z = 0 (-22m sweeping half-pipes)
  const flankBowl =
    -22.0 *
    Math.exp(-((absX - 240) * (absX - 240)) / 12800) *
    Math.exp(-(z * z) / 36000);

  // Base launch valleys around |z| = 305 so players immediately gain 65-95 m/s launching off base
  const baseLeadValley =
    -18.0 *
    Math.exp(-((absZ - 305) * (absZ - 305)) / 10500) *
    Math.exp(-(x * x) / 68000);

  // Smoothly rising outer mountain bowl rim from 560m to 700m
  const distEdge = Math.max(absX, absZ);
  const outerRim = 42.0 * smoothstep(560, MAP.HALF_SIZE, distEdge);

  let height = 12.0 + h1 + h2 + h3 + midRidge + midSaddleDip + flankBowl + baseLeadValley + outerRim;

  // Smoothstep-flatten neutral Midfield Relay Saddle at (0, 0)
  const distMid = Math.hypot(x, z);
  if (distMid < MAP.MIDFIELD_BLEND_RADIUS) {
    const midBlend = smoothstep(MAP.MIDFIELD_FLAT_RADIUS, MAP.MIDFIELD_BLEND_RADIUS, distMid);
    height = MAP.MIDFIELD_SADDLE_HEIGHT * (1 - midBlend) + height * midBlend;
  }

  // Smoothstep-flatten symmetrical base plateaus at (0, +460) and (0, -460)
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
