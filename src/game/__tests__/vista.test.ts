import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyAerialPerspectiveFog,
  buildSeamlessAlpineVistaGeometry,
  createAtmosphereUniforms,
} from '../atmosphere';
import { MAP } from '../config';
import {
  createMicroDetailTexture,
  enhanceMetalPbrMaterial,
  injectAlpineSurfaceShader,
} from '../materials';
import { getHeight, getNormal } from '../terrain';

describe('Seamless Alpine Vista Skirt & Atmospheric Scattering (STARCREST-021/022/023)', () => {
  it('stitches ring 0 vertex-for-vertex onto MistfallTerrain perimeter with 0.000m gap and zero interior overlap', () => {
    const geo = buildSeamlessAlpineVistaGeometry();
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const sideSegs = MAP.TERRAIN_SEGMENTS;
    const perimSegs = sideSegs * 4;
    const stride = perimSegs + 1;
    const rings = 28;

    expect(pos.count).toBe((rings + 1) * stride);

    // 1. Ring 0 must match MistfallTerrain's exact square boundary (x, z in [-350, +350]),
    //    exact height getHeight(x, z), and exact normal getNormal(x, z)
    let maxHeightDelta = 0;
    let minNormalDot = 1;
    for (let s = 0; s <= perimSegs; s++) {
      const x = pos.getX(s);
      const y = pos.getY(s);
      const z = pos.getZ(s);

      expect(Math.max(Math.abs(x), Math.abs(z))).toBeCloseTo(MAP.HALF_SIZE, 4);
      const expectedY = getHeight(x, z);
      maxHeightDelta = Math.max(maxHeightDelta, Math.abs(y - expectedY));

      const expectedN = getNormal(x, z);
      const dot =
        norm.getX(s) * expectedN.x +
        norm.getY(s) * expectedN.y +
        norm.getZ(s) * expectedN.z;
      minNormalDot = Math.min(minNormalDot, dot);
    }
    expect(maxHeightDelta).toBeLessThan(1e-4);
    expect(minNormalDot).toBeGreaterThan(0.9999);

    // Closing seam vertex s = perimSegs must match s = 0 exactly
    expect(pos.getX(perimSegs)).toBeCloseTo(pos.getX(0), 5);
    expect(pos.getY(perimSegs)).toBeCloseTo(pos.getY(0), 5);
    expect(pos.getZ(perimSegs)).toBeCloseTo(pos.getZ(0), 5);

    // 2. Every outer ring vertex (r >= 1) must stay strictly outside playable square [-350, +350]
    let maxPeakY = -Infinity;
    let avgNormalY = 0;
    let outerCount = 0;

    for (let r = 1; r <= rings; r++) {
      for (let s = 0; s <= perimSegs; s++) {
        const idx = r * stride + s;
        const x = pos.getX(idx);
        const y = pos.getY(idx);
        const z = pos.getZ(idx);

        expect(Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)).toBe(true);
        expect(Math.max(Math.abs(x), Math.abs(z))).toBeGreaterThan(MAP.HALF_SIZE);
        if (y > maxPeakY) maxPeakY = y;

        const ny = norm.getY(idx);
        expect(Number.isFinite(ny)).toBe(true);
        avgNormalY += ny;
        outerCount++;
      }
    }

    // Alpine massifs rise dramatically (> 110m) and normals point upward overall
    expect(maxPeakY).toBeGreaterThan(110);
    expect(avgNormalY / outerCount).toBeGreaterThan(0.5);

    // 3. Outermost horizon drop skirt sits at circular r = 1550m and descends to y = -45m
    for (let s = 0; s <= perimSegs; s++) {
      const idx = rings * stride + s;
      const rDist = Math.hypot(pos.getX(idx), pos.getZ(idx));
      expect(rDist).toBeCloseTo(1550, 1);
      expect(pos.getY(idx)).toBeCloseTo(-45, 2);
    }

    geo.dispose();
  });

  it('injects NaN-safe height-exponential Rayleigh/Mie aerial perspective fog idempotently', () => {
    const uniforms = createAtmosphereUniforms(new THREE.Vector3(0.5, 0.4, 0.7));
    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\nvoid main() {\n#include <project_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <fog_fragment>\n}',
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    applyAerialPerspectiveFog(mockShader, uniforms);
    expect(mockShader.vertexShader).toContain('varying vec3 vAtmoWorldPos;');
    expect(mockShader.vertexShader).toContain('USE_BATCHING');
    expect(mockShader.vertexShader).toContain('USE_INSTANCING');
    expect(mockShader.fragmentShader).toContain('pow(max(0.0001, sunDot), 6.0)');
    expect(mockShader.fragmentShader).toContain('uAtmoFadeEnd');

    // Idempotent second call leaves shader unchanged
    const fragOnce = mockShader.fragmentShader;
    applyAerialPerspectiveFog(mockShader, uniforms);
    expect(mockShader.fragmentShader).toBe(fragOnce);
  });

  it('creates finite tileable RNM micro-detail texture and composes metal & top-down snow shader hooks', () => {
    const detailTex = createMicroDetailTexture(16);
    expect(detailTex.image.width).toBe(256);
    expect(detailTex.image.height).toBe(256);
    expect(detailTex.colorSpace).toBe(THREE.NoColorSpace);
    expect(detailTex.wrapS).toBe(THREE.RepeatWrapping);

    const mat = new THREE.MeshStandardMaterial({ name: 'BaseTrimSheet' });
    enhanceMetalPbrMaterial(mat, detailTex, { scale: 9.0 });
    injectAlpineSurfaceShader(mat, { snowMin: 0.62, snowMax: 0.88 });

    const mockShader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: '#include <common>\nvoid main() {\n#include <project_vertex>\n}',
      fragmentShader:
        '#include <common>\nvoid main() {\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>\n#include <normal_fragment_maps>\n}',
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    mat.onBeforeCompile(mockShader, {} as THREE.WebGLRenderer);
    expect(mockShader.fragmentShader).toContain('uScDetailMap');
    expect(mockShader.fragmentShader).toContain('scRnmN');
    expect(mockShader.fragmentShader).toContain('scTopSnow');
    expect(mockShader.vertexShader).toContain('vScSurfWorldNormal');

    mat.dispose();
    detailTex.dispose();
  });
});
