import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeDecalQuaternion,
  normalizeImpactNormal,
  ParticleRingAllocator,
  RibbonRingHistory,
  stepTraumaDecay,
} from '../vfx';

describe('GPU VFX ring buffers, decal normal alignment & trauma shake (STARCREST-017/018)', () => {
  it('allocates particles in ring order, overwrites oldest at capacity, and expires cleanly', () => {
    const alloc = new ParticleRingAllocator(4);
    expect(alloc.count).toBe(0);

    const a = alloc.allocate(0.5);
    const b = alloc.allocate(1.0);
    const c = alloc.allocate(0.2);
    const d = alloc.allocate(0.8);
    expect([a, b, c, d]).toEqual([0, 1, 2, 3]);
    expect(alloc.count).toBe(4);

    // Next allocation wraps to slot 0 without exceeding capacity
    const e = alloc.allocate(0.6);
    expect(e).toBe(0);
    expect(alloc.count).toBe(4);

    // Step 0.3s -> slot 2 (0.2s) expires
    const expired: number[] = [];
    alloc.step(0.3, (idx) => expired.push(idx));
    expect(expired).toEqual([2]);
    expect(alloc.count).toBe(3);

    // Step another 1.0s -> remaining expire
    alloc.step(1.0);
    expect(alloc.count).toBe(0);
  });

  it('maintains ordered fixed-length 3D point history for projectile ribbons', () => {
    const hist = new RibbonRingHistory(3);
    hist.push(1, 2, 3);
    hist.push(4, 5, 6);
    hist.push(7, 8, 9);
    hist.push(10, 11, 12); // evicts (1,2,3)

    expect(hist.length).toBe(3);
    const p = { x: 0, y: 0, z: 0 };
    expect(hist.getPoint(0, p)).toEqual({ x: 4, y: 5, z: 6 });
    expect(hist.getPoint(1, p)).toEqual({ x: 7, y: 8, z: 9 });
    expect(hist.getPoint(2, p)).toEqual({ x: 10, y: 11, z: 12 });
  });

  it('aligns decal quaternion local +Y axis to arbitrary & antiparallel surface normals', () => {
    const up = new THREE.Vector3(0, 1, 0);

    // Sloped wall normal
    const slopeN = new THREE.Vector3(0.6, 0.8, 0).normalize();
    const qSlope = computeDecalQuaternion(slopeN, 0.7);
    const rotated = up.clone().applyQuaternion(qSlope);
    expect(rotated.x).toBeCloseTo(slopeN.x, 4);
    expect(rotated.y).toBeCloseTo(slopeN.y, 4);
    expect(rotated.z).toBeCloseTo(slopeN.z, 4);

    // Antiparallel ceiling normal (0, -1, 0) must not produce NaN
    const qCeil = computeDecalQuaternion({ x: 0, y: -1, z: 0 }, 0);
    const ceilRot = up.clone().applyQuaternion(qCeil);
    expect(Number.isFinite(ceilRot.x)).toBe(true);
    expect(ceilRot.y).toBeCloseTo(-1, 4);
  });

  it('decays trauma linearly to zero and produces bounded quadratic camera shake', () => {
    const r1 = stepTraumaDecay(0.8, 0.1, 1.85);
    expect(r1.trauma).toBeCloseTo(0.615, 4);
    expect(r1.shake).toBeCloseTo(0.615 * 0.615, 4);

    // Clamps cleanly at 0
    const r2 = stepTraumaDecay(0.2, 1.0, 1.85);
    expect(r2.trauma).toBe(0);
    expect(r2.shake).toBe(0);

    // Clamps cleanly at 1
    const r3 = stepTraumaDecay(1.8, 0, 1.85);
    expect(r3.trauma).toBe(1);
    expect(r3.shake).toBe(1);
  });

  it('preserves horizontal vertical-wall normals (y === 0) without corrupting y to 1', () => {
    const eastWall = normalizeImpactNormal({ x: 1, y: 0, z: 0 });
    expect(eastWall).toEqual({ x: 1, y: 0, z: 0 });

    const southWall = normalizeImpactNormal({ x: 0, y: 0, z: -1 });
    expect(southWall).toEqual({ x: 0, y: 0, z: -1 });

    const unnormalizedWall = normalizeImpactNormal({ x: 3, y: 0, z: 4 });
    expect(unnormalizedWall.x).toBeCloseTo(0.6, 5);
    expect(unnormalizedWall.y).toBe(0);
    expect(unnormalizedWall.z).toBeCloseTo(0.8, 5);

    // Zero/degenerate vector falls back to +Y
    expect(normalizeImpactNormal({ x: 0, y: 0, z: 0 })).toEqual({ x: 0, y: 1, z: 0 });
  });
});
