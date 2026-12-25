import * as THREE from 'three';
import { BloomEffect } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { describe, expect, it } from 'vitest';
import {
  clampHdrTextureRadiance,
  createFilmicGradeEffect,
  createHdrSanitizeEffect,
  patchBloomEffect,
  patchN8AOPass,
  sanitizeBloomLuminanceShader,
  sanitizeN8AOFragmentShader,
} from '../postfxGuard';

describe('Post-FX NaN/Inf & HDR HalfFloat hardening (STARCREST-020)', () => {
  it('sanitizes N8AOPostPass internal AO, depth-downsample, and compositer shaders idempotently', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 1000);
    const pass = new N8AOPostPass(scene, camera, 640, 360);
    pass.configuration.halfRes = true;
    pass.configuration.transparencyAware = false;

    patchN8AOPass(pass);

    const internal = pass as unknown as {
      effectShaderQuad?: { material?: THREE.ShaderMaterial };
      depthDownsampleQuad?: { material?: THREE.ShaderMaterial };
      standardCompositerMaterial?: THREE.ShaderMaterial;
      configureAOPass: (depthType?: number, ortho?: boolean) => void;
    };

    const aoFrag = internal.effectShaderQuad?.material?.fragmentShader ?? '';
    const downsampleFrag = internal.depthDownsampleQuad?.material?.fragmentShader ?? '';
    const compFrag = internal.standardCompositerMaterial?.fragmentShader ?? '';

    expect(aoFrag.length).toBeGreaterThan(100);
    expect(downsampleFrag.length).toBeGreaterThan(100);
    expect(compFrag.length).toBeGreaterThan(100);

    // Zero unguarded normalize(cross(dpdx, dpdy)) in any pass
    expect(aoFrag).not.toMatch(/return\s+normalize\s*\(\s*cross\s*\(\s*dpdx\s*,\s*dpdy\s*\)\s*\)/);
    expect(downsampleFrag).not.toMatch(/return\s+normalize\s*\(\s*cross\s*\(\s*dpdx\s*,\s*dpdy\s*\)\s*\)/);
    expect(compFrag).not.toMatch(/return\s+normalize\s*\(\s*cross\s*\(\s*dpdx\s*,\s*dpdy\s*\)\s*\)/);

    // EffectShader guards both (0,+1,0) and (0,-1,0) normals
    expect(aoFrag).toContain('abs(dot(helperVec, normal)) > 0.99');
    expect(aoFrag).not.toMatch(/vec3\s+tangent\s*=\s*normalize\s*\(\s*cross\s*\(\s*helperVec\s*,\s*normal\s*\)\s*\)/);

    // EffectCompositer guards pow(texel.r, intensity) and final gl_FragColor
    expect(compFrag).not.toMatch(/float\s+finalAo\s*=\s*pow\s*\(\s*texel\.r\s*,\s*intensity\s*\)/);
    expect(compFrag).toContain('isnan(texel.r) || isinf(texel.r)');
    expect(compFrag).toContain('isnan(gl_FragColor.r) || isinf(gl_FragColor.r)');

    // Idempotent when called twice
    expect(sanitizeN8AOFragmentShader(compFrag)).toBe(compFrag);

    // Re-running internal configureAOPass still produces a sanitized shader via wrapper
    internal.configureAOPass(0, false);
    const rebuiltAoFrag = internal.effectShaderQuad?.material?.fragmentShader ?? '';
    expect(rebuiltAoFrag).toContain('abs(dot(helperVec, normal)) > 0.99');

    pass.dispose();
  });

  it('sanitizes BloomEffect luminanceMaterial and provides a finite-clamping HdrSanitizeEffect', () => {
    const bloom = new BloomEffect({ mipmapBlur: true, luminanceThreshold: 1.05 });
    patchBloomEffect(bloom);

    const lumFrag = (bloom.luminanceMaterial as unknown as THREE.ShaderMaterial).fragmentShader;
    expect(lumFrag).toContain('isnan(texel.r) || isinf(texel.r)');
    expect(sanitizeBloomLuminanceShader(lumFrag)).toBe(lumFrag);

    const sanitizeEffect = createHdrSanitizeEffect();
    expect(sanitizeEffect.getFragmentShader()).toContain('isnan(inputColor.r) || isinf(inputColor.r)');

    const filmicEffect = createFilmicGradeEffect();
    expect(filmicEffect.getFragmentShader()).toContain('isnan(inputColor.r) || isinf(inputColor.r)');
    expect(filmicEffect.getFragmentShader()).toContain('smoothstep(0.42, 1.85, r2)');
    filmicEffect.dispose();

    bloom.dispose();
    sanitizeEffect.dispose();
  });

  it('clamps HalfFloatType and FloatType HDR DataTextures to prevent RGBA16F overflow', () => {
    // HalfFloatType RGBA texture with 65504, NaN, -Infinity, and normal values
    const halfData = new Uint16Array([
      THREE.DataUtils.toHalfFloat(65504),
      THREE.DataUtils.toHalfFloat(12.5),
      0x7e00, // HalfFloat NaN
      THREE.DataUtils.toHalfFloat(1.0), // alpha (preserved)
      0xfc00, // HalfFloat -Inf
      THREE.DataUtils.toHalfFloat(1024),
      THREE.DataUtils.toHalfFloat(0.25),
      THREE.DataUtils.toHalfFloat(1.0),
    ]);
    const halfTex = new THREE.DataTexture(halfData, 2, 1, THREE.RGBAFormat, THREE.HalfFloatType);
    const halfClamped = clampHdrTextureRadiance(halfTex, 512);
    expect(halfClamped).toBe(4);
    expect(THREE.DataUtils.fromHalfFloat(halfData[0])).toBeCloseTo(512, 1);
    expect(THREE.DataUtils.fromHalfFloat(halfData[1])).toBeCloseTo(12.5, 2);
    expect(THREE.DataUtils.fromHalfFloat(halfData[2])).toBe(0);
    expect(THREE.DataUtils.fromHalfFloat(halfData[3])).toBeCloseTo(1.0, 2);
    expect(THREE.DataUtils.fromHalfFloat(halfData[4])).toBe(0);
    expect(THREE.DataUtils.fromHalfFloat(halfData[5])).toBeCloseTo(512, 1);
    expect(THREE.DataUtils.fromHalfFloat(halfData[6])).toBeCloseTo(0.25, 2);
    halfTex.dispose();

    // FloatType RGBA texture
    const floatData = new Float32Array([114688, Number.NaN, -3.5, 1.0, Number.POSITIVE_INFINITY, 42.0, 0.5, 1.0]);
    const floatTex = new THREE.DataTexture(floatData, 2, 1, THREE.RGBAFormat, THREE.FloatType);
    const floatClamped = clampHdrTextureRadiance(floatTex, 512);
    expect(floatClamped).toBe(4);
    expect(floatData[0]).toBe(512);
    expect(floatData[1]).toBe(0);
    expect(floatData[2]).toBe(0);
    expect(floatData[3]).toBe(1.0);
    expect(floatData[4]).toBe(0);
    expect(floatData[5]).toBe(42.0);
    expect(floatData[6]).toBe(0.5);
    floatTex.dispose();
  });
});
