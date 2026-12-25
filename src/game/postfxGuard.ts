import * as THREE from 'three';
import { BlendFunction, Effect, type BloomEffect } from 'postprocessing';
import type { N8AOPostPass } from 'n8ao';

const N8AO_SANITIZE_MARKER = '// [starcrest-nan-guard]';
const BLOOM_SANITIZE_MARKER = '// [starcrest-bloom-nan-guard]';

const HDR_SANITIZE_EFFECT_FRAGMENT = /* glsl */ `
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  bvec3 badRgb = bvec3(
    isnan(inputColor.r) || isinf(inputColor.r),
    isnan(inputColor.g) || isinf(inputColor.g),
    isnan(inputColor.b) || isinf(inputColor.b)
  );
  vec3 safeRgb = mix(clamp(inputColor.rgb, vec3(0.0), vec3(65000.0)), vec3(0.0), badRgb);
  float safeA = (isnan(inputColor.a) || isinf(inputColor.a)) ? 1.0 : clamp(inputColor.a, 0.0, 1.0);
  outputColor = vec4(safeRgb, safeA);
}
`;

/**
 * Hardens N8AOPostPass GLSL fragment shaders against degenerate depth normals,
 * anti-parallel helperVec cross products, negative/NaN pow() bases, and non-finite outputs
 * that would otherwise poison downstream HalfFloat Bloom mipmap pyramids.
 * Idempotent: safe to run multiple times on the same shader string.
 */
export function sanitizeN8AOFragmentShader(src: string): string {
  if (src.includes(N8AO_SANITIZE_MARKER)) {
    return src;
  }

  let out = src;

  // 1. Guard computeNormal() cross(dpdx, dpdy) against zero-length / degenerate depth edges
  out = out.replace(
    /return\s+normalize\s*\(\s*cross\s*\(\s*dpdx\s*,\s*dpdy\s*\)\s*\)\s*;/g,
    'vec3 _scCross = cross(dpdx, dpdy); float _scLenSq = dot(_scCross, _scCross); return _scLenSq > 1e-12 ? _scCross * inversesqrt(_scLenSq) : vec3(0.0, 0.0, 1.0);'
  );

  // 2. Guard EffectShader TBN construction for normals near (0, -1, 0) as well as (0, +1, 0)
  out = out.replace(
    /if\s*\(\s*dot\s*\(\s*helperVec\s*,\s*normal\s*\)\s*>\s*0\.99\s*\)/g,
    'if (abs(dot(helperVec, normal)) > 0.99)'
  );
  out = out.replace(
    /vec3\s+tangent\s*=\s*normalize\s*\(\s*cross\s*\(\s*helperVec\s*,\s*normal\s*\)\s*\)\s*;/g,
    'vec3 _scTan = cross(helperVec, normal); float _scTanSq = dot(_scTan, _scTan); vec3 tangent = _scTanSq > 1e-12 ? _scTan * inversesqrt(_scTanSq) : vec3(1.0, 0.0, 0.0);'
  );

  // 3. Guard EffectCompositer pow(texel.r, intensity) against NaN/Inf/negative/zero bases
  out = out.replace(
    /float\s+finalAo\s*=\s*pow\s*\(\s*texel\.r\s*,\s*intensity\s*\)\s*;/g,
    'float _scAoIn = (isnan(texel.r) || isinf(texel.r)) ? 1.0 : clamp(texel.r, 0.0, 1.0); float finalAo = _scAoIn <= 0.0 ? 0.0 : pow(_scAoIn, intensity);'
  );

  // 4. Guard EffectCompositer final gl_FragColor before dithering/output
  if (out.includes('#include <dithering_fragment>')) {
    out = out.replace(
      '#include <dithering_fragment>',
      `${N8AO_SANITIZE_MARKER}
        gl_FragColor = vec4(
          mix(
            clamp(gl_FragColor.rgb, vec3(0.0), vec3(65000.0)),
            vec3(0.0),
            bvec3(
              isnan(gl_FragColor.r) || isinf(gl_FragColor.r),
              isnan(gl_FragColor.g) || isinf(gl_FragColor.g),
              isnan(gl_FragColor.b) || isinf(gl_FragColor.b)
            )
          ),
          (isnan(gl_FragColor.a) || isinf(gl_FragColor.a)) ? 1.0 : clamp(gl_FragColor.a, 0.0, 1.0)
        );
        #include <dithering_fragment>`
    );
  } else {
    out = `${N8AO_SANITIZE_MARKER}\n${out}`;
  }

  return out;
}

interface N8AOInternalPass {
  autoDetectTransparency?: boolean;
  effectShaderQuad?: { material?: THREE.ShaderMaterial | null } | null;
  depthDownsampleQuad?: { material?: THREE.ShaderMaterial | null } | null;
  effectCompositerQuad?: { material?: THREE.ShaderMaterial | null } | null;
  standardCompositerMaterial?: THREE.ShaderMaterial | null;
  neuralCompositerMaterial?: THREE.ShaderMaterial | null;
  configureAOPass?: (...args: unknown[]) => unknown;
  configureEffectCompositer?: (...args: unknown[]) => unknown;
  configureDepthDownsample?: (...args: unknown[]) => unknown;
  __starcrestPatched?: boolean;
}

function sanitizeShaderMaterial(mat: THREE.ShaderMaterial | null | undefined): void {
  if (!mat || typeof mat.fragmentShader !== 'string') return;
  const sanitized = sanitizeN8AOFragmentShader(mat.fragmentShader);
  if (sanitized !== mat.fragmentShader) {
    mat.fragmentShader = sanitized;
    mat.needsUpdate = true;
  }
}

function sanitizeAllN8AOMaterials(internal: N8AOInternalPass): void {
  sanitizeShaderMaterial(internal.effectShaderQuad?.material);
  sanitizeShaderMaterial(internal.depthDownsampleQuad?.material);
  sanitizeShaderMaterial(internal.effectCompositerQuad?.material);
  sanitizeShaderMaterial(internal.standardCompositerMaterial);
  sanitizeShaderMaterial(internal.neuralCompositerMaterial);
}

/**
 * Patches an N8AOPostPass instance (and wraps its internal shader rebuild hooks)
 * so all AO, depth-downsample, and compositer shaders stay NaN-safe even across
 * runtime reconfigurations.
 */
export function patchN8AOPass(pass: N8AOPostPass): void {
  const internal = pass as unknown as N8AOInternalPass;
  sanitizeAllN8AOMaterials(internal);

  if (internal.__starcrestPatched) return;
  internal.__starcrestPatched = true;

  const wrapHook = (
    key: 'configureAOPass' | 'configureEffectCompositer' | 'configureDepthDownsample'
  ): void => {
    const orig = internal[key];
    if (typeof orig !== 'function') return;
    internal[key] = (...args: unknown[]) => {
      const res = orig.apply(internal, args);
      sanitizeAllN8AOMaterials(internal);
      return res;
    };
  };

  wrapHook('configureAOPass');
  wrapHook('configureEffectCompositer');
  wrapHook('configureDepthDownsample');
}

/**
 * Hardens pmndrs/postprocessing BloomEffect's LuminanceMaterial so a stray NaN/Inf
 * pixel can never enter the 8-level mipmapBlur pyramid (protects both HIGH and BALANCED modes).
 */
export function sanitizeBloomLuminanceShader(src: string): string {
  if (src.includes(BLOOM_SANITIZE_MARKER)) {
    return src;
  }
  return src.replace(
    /vec4\s+texel\s*=\s*texture2D\s*\(\s*inputBuffer\s*,\s*vUv\s*\)\s*;/,
    `vec4 texel = texture2D(inputBuffer, vUv);
${BLOOM_SANITIZE_MARKER}
texel = vec4(
  mix(
    clamp(texel.rgb, vec3(0.0), vec3(65000.0)),
    vec3(0.0),
    bvec3(
      isnan(texel.r) || isinf(texel.r),
      isnan(texel.g) || isinf(texel.g),
      isnan(texel.b) || isinf(texel.b)
    )
  ),
  (isnan(texel.a) || isinf(texel.a)) ? 1.0 : clamp(texel.a, 0.0, 1.0)
);`
  );
}

/**
 * Applies NaN/Inf sanitization to a BloomEffect's internal luminance extraction material.
 */
export function patchBloomEffect(bloom: BloomEffect): void {
  const mat = bloom.luminanceMaterial as unknown as THREE.ShaderMaterial | undefined;
  if (!mat || typeof mat.fragmentShader !== 'string') return;
  const sanitized = sanitizeBloomLuminanceShader(mat.fragmentShader);
  if (sanitized !== mat.fragmentShader) {
    mat.fragmentShader = sanitized;
    mat.needsUpdate = true;
  }
}

/**
 * Lightweight zero-extra-pass Effect placed before BloomEffect & ToneMappingEffect
 * in EffectPass to strip any non-finite HDR color channels before compositing and AgX tonemapping.
 */
export function createHdrSanitizeEffect(): Effect {
  return new Effect('HdrSanitizeEffect', HDR_SANITIZE_EFFECT_FRAGMENT, {
    blendFunction: BlendFunction.SRC,
  });
}

/**
 * Clamps HDR DataTexture texels (HalfFloatType or FloatType) to [0, maxRadiance]
 * and zeroes non-finite values so extreme sun pixels (e.g. 65504.0) cannot overflow
 * RGBA16F HalfFloat render targets to +Infinity when multiplied by exposure/intensity.
 * Returns the number of clamped/sanitized channels.
 */

const FILMIC_GRADE_EFFECT_FRAGMENT = /* glsl */ `
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  bvec3 badRgb = bvec3(
    isnan(inputColor.r) || isinf(inputColor.r),
    isnan(inputColor.g) || isinf(inputColor.g),
    isnan(inputColor.b) || isinf(inputColor.b)
  );
  vec3 c = mix(clamp(inputColor.rgb, vec3(0.0), vec3(1.0)), vec3(0.0), badRgb);

  // Subtle 0.06 filmic S-curve micro-contrast
  vec3 sCurve = c * c * (3.0 - 2.0 * c);
  c = mix(c, sCurve, 0.06);

  // Subtle alpine split-tone (crisp glacial cool shadows, golden sunlight highlights)
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 coolShadow = c * vec3(0.97, 0.99, 1.03);
  vec3 warmHi = c * vec3(1.02, 1.005, 0.98);
  c = mix(coolShadow, warmHi, smoothstep(0.18, 0.82, lum));

  // Subtle 0.18 cinematic edge vignette
  vec2 centered = uv * 2.0 - 1.0;
  float r2 = dot(centered, centered);
  float vig = 1.0 - smoothstep(0.42, 1.85, r2) * 0.18;
  c = clamp(c * vig, vec3(0.0), vec3(1.0));

  float safeA = (isnan(inputColor.a) || isinf(inputColor.a)) ? 1.0 : clamp(inputColor.a, 0.0, 1.0);
  outputColor = vec4(c, safeA);
}
`;

/**
 * Zero-extra-pass filmic micro-contrast, alpine split-tone, and subtle edge vignette
 * placed after ToneMappingEffect(AGX) inside the same single EffectPass (STARCREST-024).
 */
export function createFilmicGradeEffect(): Effect {
  return new Effect('FilmicGradeEffect', FILMIC_GRADE_EFFECT_FRAGMENT, {
    blendFunction: BlendFunction.SRC,
  });
}

export function clampHdrTextureRadiance(
  tex: THREE.DataTexture,
  maxRadiance = 512
): number {
  const data = tex.image?.data;
  if (!data) return 0;

  let clampedCount = 0;

  if (tex.type === THREE.HalfFloatType && data instanceof Uint16Array) {
    const maxHalf = THREE.DataUtils.toHalfFloat(maxRadiance);
    const zeroHalf = THREE.DataUtils.toHalfFloat(0);
    for (let i = 0; i < data.length; i++) {
      // Preserve alpha channel on RGBA textures
      if (tex.format === THREE.RGBAFormat && (i & 3) === 3) continue;
      const v = THREE.DataUtils.fromHalfFloat(data[i]);
      if (!Number.isFinite(v) || v < 0) {
        data[i] = zeroHalf;
        clampedCount++;
      } else if (v > maxRadiance) {
        data[i] = maxHalf;
        clampedCount++;
      }
    }
    if (clampedCount > 0) {
      tex.needsUpdate = true;
    }
    return clampedCount;
  }

  if (data instanceof Float32Array) {
    for (let i = 0; i < data.length; i++) {
      if (tex.format === THREE.RGBAFormat && (i & 3) === 3) continue;
      const v = data[i];
      if (!Number.isFinite(v) || v < 0) {
        data[i] = 0;
        clampedCount++;
      } else if (v > maxRadiance) {
        data[i] = maxRadiance;
        clampedCount++;
      }
    }
    if (clampedCount > 0) {
      tex.needsUpdate = true;
    }
  }

  return clampedCount;
}
