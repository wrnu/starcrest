import * as THREE from 'three';
import { MAP } from './config';

// ---------------------------------------------------------------------------
// Fast Deterministic Tileable Noise Primitives (512x512 Seamless PBR Maps)
// ---------------------------------------------------------------------------

function hash2D(ix: number, iy: number, period: number, seed: number): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (wx * 374761393 + wy * 668265263 + seed * 1442695041) | 0;
  h = ((h ^ (h >>> 13)) * 1274126177) | 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function tileValueNoise(u: number, v: number, period: number, seed: number): number {
  const x = u * period;
  const y = v * period;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = fade(x - x0);
  const fy = fade(y - y0);

  const v00 = hash2D(x0, y0, period, seed);
  const v10 = hash2D(x0 + 1, y0, period, seed);
  const v01 = hash2D(x0, y0 + 1, period, seed);
  const v11 = hash2D(x0 + 1, y0 + 1, period, seed);

  const nx0 = v00 + (v10 - v00) * fx;
  const nx1 = v01 + (v11 - v01) * fx;
  return nx0 + (nx1 - nx0) * fy;
}

function tileFbm(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileValueNoise(u, v, period, seed + o * 97);
    norm += amp;
    amp *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

function tileRidged(
  u: number,
  v: number,
  basePeriod: number,
  octaves: number,
  seed: number
): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let period = basePeriod;
  for (let o = 0; o < octaves; o++) {
    const n = tileValueNoise(u, v, period, seed + o * 131);
    const r = 1.0 - Math.abs(n * 2.0 - 1.0);
    sum += amp * r * r;
    norm += amp;
    amp *= 0.52;
    period *= 2;
  }
  return sum / norm;
}

interface BiomeTextureSet {
  albedo: THREE.DataTexture;
  normal: THREE.DataTexture;
  roughness: THREE.DataTexture;
}

function buildNormalFromHeight(
  heightField: Float32Array,
  size: number,
  strength: number
): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const hL = heightField[y * size + xm];
      const hR = heightField[y * size + xp];
      const hD = heightField[ym * size + x];
      const hU = heightField[yp * size + x];

      const dx = (hL - hR) * strength;
      const dy = (hD - hU) * strength;
      const dz = 1.0;
      const inv = 1.0 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      out[idx] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      out[idx + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      out[idx + 3] = 255;
    }
  }
  return out;
}

function wrapTexture(
  data: Uint8Array,
  size: number,
  isColor: boolean,
  anisotropy: number
): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = anisotropy;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function clampByte(v: number): number {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function generateSnowSet(size: number, anisotropy: number): BiomeTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Wind-sculpted alpine sastrugi ripples (anisotropic stretch)
      const ripple = tileFbm(u * 1.0, v * 0.5, 6, 4, 11);
      const drift = tileFbm(u + ripple * 0.08, v, 10, 3, 29);
      const crystal = hash2D(x, y, size, 47);

      const h = ripple * 0.58 + drift * 0.34 + crystal * 0.08;
      heights[y * size + x] = h;

      // Crisp bright alpine snow with cool blue shadows in troughs
      const shade = 0.87 + h * 0.13;
      const idx = (y * size + x) * 4;
      albedo[idx] = clampByte((224 + drift * 18) * shade);
      albedo[idx + 1] = clampByte((233 + drift * 16) * shade);
      albedo[idx + 2] = clampByte((244 + drift * 10) * shade);
      albedo[idx + 3] = 255;

      // Subtle micro-glint roughness (sparkly snow crust)
      const rVal = crystal > 0.965 ? 0.18 : 0.42 + (1 - h) * 0.24;
      const rb = clampByte(rVal * 255);
      rough[idx] = rb;
      rough[idx + 1] = rb;
      rough[idx + 2] = rb;
      rough[idx + 3] = 255;
    }
  }

  const normalData = buildNormalFromHeight(heights, size, 2.8);
  return {
    albedo: wrapTexture(albedo, size, true, anisotropy),
    normal: wrapTexture(normalData, size, false, anisotropy),
    roughness: wrapTexture(rough, size, false, anisotropy),
  };
}

function generateRockSet(size: number, anisotropy: number): BiomeTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      // Striated granite cliff strata + sharp crevice fractures
      const warp = tileFbm(u, v, 5, 3, 101) * 0.12;
      const strata = tileFbm(u * 0.5 + warp, v * 2.0 + warp, 8, 4, 113);
      const ridge = tileRidged(u, v, 10, 4, 137);
      const grain = tileValueNoise(u, v, 64, 151);

      const h = strata * 0.42 + ridge * 0.48 + grain * 0.10;
      heights[y * size + x] = h;

      const crevice = Math.pow(Math.max(0, ridge), 1.35);
      const base = 70 + crevice * 68 + strata * 26 + (grain - 0.5) * 14;
      const idx = (y * size + x) * 4;
      albedo[idx] = clampByte(base * 0.96);
      albedo[idx + 1] = clampByte(base * 0.99);
      albedo[idx + 2] = clampByte(base * 1.05);
      albedo[idx + 3] = 255;

      const rb = clampByte((0.72 + (1 - crevice) * 0.24) * 255);
      rough[idx] = rb;
      rough[idx + 1] = rb;
      rough[idx + 2] = rb;
      rough[idx + 3] = 255;
    }
  }

  const normalData = buildNormalFromHeight(heights, size, 6.2);
  return {
    albedo: wrapTexture(albedo, size, true, anisotropy),
    normal: wrapTexture(normalData, size, false, anisotropy),
    roughness: wrapTexture(rough, size, false, anisotropy),
  };
}

function generateMeadowSet(size: number, anisotropy: number): BiomeTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const macro = tileFbm(u, v, 6, 4, 211);
      const tuft = tileFbm(u, v, 24, 3, 227);
      const micro = hash2D(x, y, size, 241);

      const h = macro * 0.45 + tuft * 0.42 + micro * 0.13;
      heights[y * size + x] = h;

      // Natural sub-alpine moss, pine-needle turf & dark soil
      const soilMask = Math.max(0, Math.min(1, (0.44 - macro) * 3.0));
      const gR = 54 + tuft * 34 + micro * 8;
      const gG = 86 + tuft * 38 + micro * 8;
      const gB = 48 + tuft * 22 + micro * 6;
      const sR = 76 + micro * 12;
      const sG = 66 + micro * 10;
      const sB = 54 + micro * 8;

      const idx = (y * size + x) * 4;
      albedo[idx] = clampByte(gR * (1 - soilMask) + sR * soilMask);
      albedo[idx + 1] = clampByte(gG * (1 - soilMask) + sG * soilMask);
      albedo[idx + 2] = clampByte(gB * (1 - soilMask) + sB * soilMask);
      albedo[idx + 3] = 255;

      const rb = clampByte((0.78 + (1 - tuft) * 0.18) * 255);
      rough[idx] = rb;
      rough[idx + 1] = rb;
      rough[idx + 2] = rb;
      rough[idx + 3] = 255;
    }
  }

  const normalData = buildNormalFromHeight(heights, size, 3.8);
  return {
    albedo: wrapTexture(albedo, size, true, anisotropy),
    normal: wrapTexture(normalData, size, false, anisotropy),
    roughness: wrapTexture(rough, size, false, anisotropy),
  };
}

function generateConcreteSet(size: number, anisotropy: number): BiomeTextureSet {
  const albedo = new Uint8Array(size * size * 4);
  const rough = new Uint8Array(size * size * 4);
  const heights = new Float32Array(size * size);

  const panels = 4;
  const seamWidth = 0.012;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const pv = (v * panels) % 1;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const pu = (u * panels) % 1;

      const seam =
        pu < seamWidth || pu > 1 - seamWidth || pv < seamWidth || pv > 1 - seamWidth ? 1 : 0;
      const weather = tileFbm(u, v, 8, 4, 307);
      const grain = tileValueNoise(u, v, 64, 317);

      const h = (1 - seam * 0.65) * (0.55 + weather * 0.30 + grain * 0.15);
      heights[y * size + x] = h;

      const panelId = Math.floor(u * panels) * 7 + Math.floor(v * panels) * 13;
      const panelTint = ((panelId % 5) - 2) * 3.5;
      const base = (92 + weather * 26 + (grain - 0.5) * 12 + panelTint) * (seam ? 0.62 : 1.0);

      const idx = (y * size + x) * 4;
      albedo[idx] = clampByte(base * 0.94);
      albedo[idx + 1] = clampByte(base * 1.0);
      albedo[idx + 2] = clampByte(base * 1.07);
      albedo[idx + 3] = 255;

      const rb = clampByte((seam ? 0.94 : 0.68 + weather * 0.24) * 255);
      rough[idx] = rb;
      rough[idx + 1] = rb;
      rough[idx + 2] = rb;
      rough[idx + 3] = 255;
    }
  }

  const normalData = buildNormalFromHeight(heights, size, 4.2);
  return {
    albedo: wrapTexture(albedo, size, true, anisotropy),
    normal: wrapTexture(normalData, size, false, anisotropy),
    roughness: wrapTexture(rough, size, false, anisotropy),
  };
}

export interface PhotorealisticTerrainMaterial {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
}

/**
 * Dual-scale world-space multi-biome PBR splatted alpine terrain material.
 * Preserves full Three.js MeshStandardMaterial PBR lighting, PMREM HDR IBL,
 * directional PCFSoftShadowMap shadows, and exponential atmospheric fog.
 */
export function createPhotorealisticTerrainMaterial(
  maxAnisotropy = 8
): PhotorealisticTerrainMaterial {
  const size = 512;
  const aniso = Math.min(8, Math.max(1, maxAnisotropy));

  const snow = generateSnowSet(size, aniso);
  const rock = generateRockSet(size, aniso);
  const meadow = generateMeadowSet(size, aniso);
  const concrete = generateConcreteSet(size, aniso);

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1.0,
    metalness: 0.04,
    envMapIntensity: 0.85,
  });

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowAlbedo = { value: snow.albedo };
    shader.uniforms.uSnowNormal = { value: snow.normal };
    shader.uniforms.uSnowRough = { value: snow.roughness };

    shader.uniforms.uRockAlbedo = { value: rock.albedo };
    shader.uniforms.uRockNormal = { value: rock.normal };
    shader.uniforms.uRockRough = { value: rock.roughness };

    shader.uniforms.uMeadowAlbedo = { value: meadow.albedo };
    shader.uniforms.uMeadowNormal = { value: meadow.normal };
    shader.uniforms.uMeadowRough = { value: meadow.roughness };

    shader.uniforms.uConcreteAlbedo = { value: concrete.albedo };
    shader.uniforms.uConcreteNormal = { value: concrete.normal };
    shader.uniforms.uConcreteRough = { value: concrete.roughness };

    shader.uniforms.uBaseZ = { value: MAP.BASE_Z };
    shader.uniforms.uBaseFlatRadius = { value: MAP.BASE_FLAT_RADIUS };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uSnowAlbedo;
        uniform sampler2D uSnowNormal;
        uniform sampler2D uSnowRough;
        uniform sampler2D uRockAlbedo;
        uniform sampler2D uRockNormal;
        uniform sampler2D uRockRough;
        uniform sampler2D uMeadowAlbedo;
        uniform sampler2D uMeadowNormal;
        uniform sampler2D uMeadowRough;
        uniform sampler2D uConcreteAlbedo;
        uniform sampler2D uConcreteNormal;
        uniform sampler2D uConcreteRough;
        uniform float uBaseZ;
        uniform float uBaseFlatRadius;

        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;

        vec4 sampleDualTex(sampler2D tex, vec2 worldXZ, float nearScale, float farScale) {
          vec4 nearSample = texture2D(tex, worldXZ * nearScale);
          vec4 farSample = texture2D(tex, worldXZ * farScale + vec2(0.37, 0.19));
          return mix(nearSample, farSample, 0.36);
        }

        vec2 sampleDualNormXY(sampler2D tex, vec2 worldXZ, float nearScale, float farScale) {
          vec2 nNear = texture2D(tex, worldXZ * nearScale).xy * 2.0 - 1.0;
          vec2 nFar = texture2D(tex, worldXZ * farScale + vec2(0.37, 0.19)).xy * 2.0 - 1.0;
          return nNear * 0.72 + nFar * 0.42;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 tWorldN = normalize(vTerrainWorldNormal);
        vec2 tXZ = vTerrainWorldPos.xz;
        float tY = vTerrainWorldPos.y;
        float tSlope = clamp(1.0 - tWorldN.y, 0.0, 1.0);

        // Organic macro variation to eliminate any straight contour bands
        float macroBreakup = sin(tXZ.x * 0.031 + cos(tXZ.y * 0.027) * 1.4) * 3.2
                           + cos(tXZ.y * 0.043 - tXZ.x * 0.019) * 2.1;

        // Smoothstep concrete base plateau mask around Crimson Talon & Azure Spire pads
        float dSouth = length(tXZ - vec2(0.0, uBaseZ));
        float dNorth = length(tXZ - vec2(0.0, -uBaseZ));
        float dBase = min(dSouth, dNorth);
        float wConcrete = 1.0 - smoothstep(uBaseFlatRadius - 4.0, uBaseFlatRadius + 9.0, dBase);

        // Alpine Snow on mid-to-high slopes and bowl floors; Striated Granite on steep cliffs; Sub-Alpine Meadow in sheltered valleys
        float wRock = smoothstep(0.11, 0.27, tSlope + macroBreakup * 0.012);
        float snowLine = smoothstep(6.0, 21.0, tY + macroBreakup) * (1.0 - smoothstep(0.24, 0.42, tSlope));
        float valleySnow = smoothstep(0.02, 0.14, tSlope) * 0.32 * smoothstep(-4.0, 10.0, tY);
        float wSnow = clamp(snowLine + valleySnow, 0.0, 1.0) * (1.0 - wRock * 0.82);
        float wMeadow = max(0.0, 1.0 - wRock - wSnow);

        // Apply base concrete mask cleanly over natural biomes
        float naturalScale = 1.0 - wConcrete;
        wRock *= naturalScale;
        wSnow *= naturalScale;
        wMeadow *= naturalScale;
        float wSum = max(0.0001, wConcrete + wRock + wSnow + wMeadow);
        wConcrete /= wSum;
        wRock /= wSum;
        wSnow /= wSum;
        wMeadow /= wSum;

        // Dual-scale PBR albedo sampling (1/7.5m near detail + 1/42m macro variation)
        vec3 colSnow = sampleDualTex(uSnowAlbedo, tXZ, 0.135, 0.024).rgb;
        vec3 colRock = sampleDualTex(uRockAlbedo, tXZ, 0.125, 0.022).rgb;
        vec3 colMeadow = sampleDualTex(uMeadowAlbedo, tXZ, 0.14, 0.026).rgb;
        vec3 colConcrete = sampleDualTex(uConcreteAlbedo, tXZ, 0.12, 0.03).rgb;

        vec3 blendedAlbedo = colSnow * wSnow + colRock * wRock + colMeadow * wMeadow + colConcrete * wConcrete;
        // Subtle macro ambient occlusion modulation across rolling hills
        float macroShade = 0.93 + 0.09 * sin(tXZ.x * 0.018) * cos(tXZ.y * 0.018);
        diffuseColor.rgb *= blendedAlbedo * macroShade;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float rSnow = sampleDualTex(uSnowRough, tXZ, 0.135, 0.024).g;
        float rRock = sampleDualTex(uRockRough, tXZ, 0.125, 0.022).g;
        float rMeadow = sampleDualTex(uMeadowRough, tXZ, 0.14, 0.026).g;
        float rConcrete = sampleDualTex(uConcreteRough, tXZ, 0.12, 0.03).g;
        roughnessFactor = clamp(rSnow * wSnow + rRock * wRock + rMeadow * wMeadow + rConcrete * wConcrete, 0.22, 0.98);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec2 nSnow = sampleDualNormXY(uSnowNormal, tXZ, 0.135, 0.024) * 0.65;
        vec2 nRock = sampleDualNormXY(uRockNormal, tXZ, 0.125, 0.022) * 1.15;
        vec2 nMeadow = sampleDualNormXY(uMeadowNormal, tXZ, 0.14, 0.026) * 0.72;
        vec2 nConcrete = sampleDualNormXY(uConcreteNormal, tXZ, 0.12, 0.03) * 0.85;
        vec2 nBlend = nSnow * wSnow + nRock * wRock + nMeadow * wMeadow + nConcrete * wConcrete;

        vec3 tTan = normalize(vec3(tWorldN.y, -tWorldN.x, 0.0001));
        vec3 tBitan = normalize(cross(tWorldN, tTan));
        vec3 perturbedWorldN = normalize(tTan * nBlend.x + tBitan * nBlend.y + tWorldN);
        normal = normalize((viewMatrix * vec4(perturbedWorldN, 0.0)).xyz);`
      );
  };

  material.customProgramCacheKey = () => 'starcrest-alpine-terrain-v2';

  const allTextures = [
    snow.albedo,
    snow.normal,
    snow.roughness,
    rock.albedo,
    rock.normal,
    rock.roughness,
    meadow.albedo,
    meadow.normal,
    meadow.roughness,
    concrete.albedo,
    concrete.normal,
    concrete.roughness,
  ];

  return {
    material,
    dispose: () => {
      material.dispose();
      for (let i = 0; i < allTextures.length; i++) {
        allTextures[i].dispose();
      }
    },
  };
}

/**
 * Radial HDR glow texture for atmospheric sun halo & soft VFX flashes.
 */
export function createGlowSpriteTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(
      size / 2,
      size / 2,
      0,
      size / 2,
      size / 2,
      size / 2
    );
    grad.addColorStop(0.0, 'rgba(255, 252, 240, 1.0)');
    grad.addColorStop(0.22, 'rgba(255, 240, 210, 0.72)');
    grad.addColorStop(0.55, 'rgba(220, 236, 255, 0.18)');
    grad.addColorStop(1.0, 'rgba(220, 236, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
