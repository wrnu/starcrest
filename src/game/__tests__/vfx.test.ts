import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  computeDecalQuaternion,
  normalizeImpactNormal,
  ParticleRingAllocator,
  RibbonRingHistory,
  stepTraumaDecay,
} from '../vfx';
import {
  createJetpackFlameMaterial,
  createMuzzleStarMaterial,
  createPyroFireballMaterial,
  createRibbonMaterial,
  createScorchDecalMaterial,
  createShockwaveRingMaterial,
  VFX_ATLAS_CELLS,
  VFX_ATLAS_GRID,
} from '../vfxShaders';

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

  it('guards every custom GLSL pow() base against negative/zero inputs to prevent HalfFloat Bloom NaN blackouts (STARCREST-020)', () => {
    const dummyTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const materials = [
      { name: 'createJetpackFlameMaterial', mat: createJetpackFlameMaterial() },
      { name: 'createPyroFireballMaterial', mat: createPyroFireballMaterial() },
      { name: 'createScorchDecalMaterial', mat: createScorchDecalMaterial(dummyTex) },
      { name: 'createShockwaveRingMaterial', mat: createShockwaveRingMaterial() },
      { name: 'createMuzzleStarMaterial', mat: createMuzzleStarMaterial(0xffb83d) },
      { name: 'createRibbonMaterial(true)', mat: createRibbonMaterial(true) },
      { name: 'createRibbonMaterial(false)', mat: createRibbonMaterial(false) },
    ];

    for (const { name, mat } of materials) {
      const glsl = `${mat.vertexShader}\n${mat.fragmentShader}`;
      const powMatches = [...glsl.matchAll(/\bpow\s*\(([^,]+),/g)];
      expect(powMatches.length, `${name} should contain pow() calls to validate`).toBeGreaterThan(0);
      for (const m of powMatches) {
        const baseExpr = m[1].trim();
        expect(
          /^(max|clamp)\s*\(/.test(baseExpr),
          `${name} has unguarded pow() base: pow(${baseExpr}, ...)`
        ).toBe(true);
        // Must strictly avoid pow(0.0, y) undefined edge case under GLSL ES 3.00 §8.2
        expect(
          baseExpr,
          `${name} must clamp pow() base strictly above zero`
        ).not.toMatch(/max\s*\(\s*0\.0\s*,|max\s*\([^,]+,\s*0\.0\s*\)/);
      }
      mat.dispose();
    }

    // Verify jetpack flame clamps MSAA-extrapolated vUv.y before pow()
    const flame = createJetpackFlameMaterial();
    expect(flame.fragmentShader).toContain('clamp(vUv.y, 0.0, 1.0)');
    flame.dispose();

    // Verify v6 4x4 VFX atlas bounds & pyroclastic fireball replaces soap-bubble dome cleanly
    expect(VFX_ATLAS_GRID).toBe(4);
    expect(VFX_ATLAS_CELLS).toBe(16);
    const pyro = createPyroFireballMaterial();
    expect(pyro.blending).toBe(THREE.NormalBlending);
    expect(pyro.vertexShader).not.toContain('normalize(cameraPosition - worldPos.xyz)');
    expect(pyro.fragmentShader).toContain('clamp(abs(dot(');
    pyro.dispose();
    dummyTex.dispose();

    // Verify terrain shader in materials.ts has no unguarded GLSL pow() or anti-solar normalize()
    const materialsSrc = readFileSync(resolve(__dirname, '../materials.ts'), 'utf8');
    expect(materialsSrc).not.toContain('pow(abs(wn)');
    expect(materialsSrc).not.toContain('normalize(uSunDir + viewDirW)');
    expect(materialsSrc).not.toContain('pow(max(dot(microN, halfVec), 0.0)');
    // Verify every GLSL atan(y, x) call in vfxShaders.ts & materials.ts is guarded against (0, 0) NaN UB
    const vfxShadersSrc = readFileSync(resolve(__dirname, '../vfxShaders.ts'), 'utf8');
    expect(vfxShadersSrc).toContain('r > 1e-4 ? atan(p.y, p.x) : 0.0');
    expect(vfxShadersSrc).not.toContain('float ang = atan(p.y, p.x)');
    expect(materialsSrc).toContain('dBase > 1e-4 ? atan(relBase.y, relBase.x) : 0.0');
    expect(materialsSrc).not.toContain('fract((atan(relBase.y, relBase.x)');
    // Verify triplanar stochastic plane helper uses hoisted uniform-control-flow derivatives (no dFdx inside branches)
    expect(materialsSrc).not.toContain('vec2 dx = dFdx(planeUv)');
    expect(materialsSrc).toContain('vec3 dWPdx = dFdx(vWorldPos)');

    // Verify v5 atmosphere & postfx shaders also guard every GLSL pow() base strictly above zero
    const atmoSrc = readFileSync(resolve(__dirname, '../atmosphere.ts'), 'utf8');
    expect(atmoSrc).toContain('pow(max(0.0001, sunDot), 6.0)');
    expect(atmoSrc).not.toContain('pow(clamp(dot(');
  });

  it('zeros GPU particle buffers and turns off muzzleLight in VfxSystem.clearAll()', () => {
    const vfxSrc = readFileSync(resolve(__dirname, '../vfx.ts'), 'utf8');
    expect(vfxSrc).toContain('this.additiveBatch.params.fill(0)');
    expect(vfxSrc).toContain('this.alphaBatch.params.fill(0)');
    expect(vfxSrc).toContain('this.muzzleLight.visible = false');
    expect(vfxSrc).toContain('this.beamInst.visible = false');
  });

  it('batches laser/repair beams into one decaying InstancedMesh and enables explosion frustum culling', () => {
    const vfxSrc = readFileSync(resolve(__dirname, '../vfx.ts'), 'utf8');
    expect(vfxSrc).toContain('this.beamInst = new THREE.InstancedMesh');
    expect(vfxSrc).toContain('this.beamInst.count = activeBeams');
    expect(vfxSrc).toContain('mesh.frustumCulled = true');
    expect(vfxSrc).toContain('ringMesh.frustumCulled = true');
  });
});
