import * as THREE from 'three';
import type { TerrainKtx2Set } from './assets';
import { MAP } from './config';

export interface PhotorealisticTerrainMaterial {
  material: THREE.MeshStandardMaterial;
  applyTerrainShader: (shader: THREE.WebGLProgramParametersWithUniforms) => void;
  setSunDirection: (dir: THREE.Vector3) => void;
  dispose: () => void;
}

function createFallbackArrayTexture(
  layerColors: Array<[number, number, number, number]>,
  isColor: boolean
): THREE.DataArrayTexture {
  const size = 4;
  const depth = layerColors.length;
  const data = new Uint8Array(size * size * depth * 4);
  for (let l = 0; l < depth; l++) {
    const [r, g, b, a] = layerColors[l];
    for (let i = 0; i < size * size; i++) {
      const idx = (l * size * size + i) * 4;
      data[idx] = r;
      data[idx + 1] = g;
      data[idx + 2] = b;
      data[idx + 3] = a;
    }
  }
  const tex = new THREE.DataArrayTexture(data, size, size, depth);
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Starcrest v3 Photorealistic Alpine Terrain Shader (STARCREST-013)
 *
 * Uses ONLY 3 WebGL2 sampler2DArray bindings (uAlbedoArray, uNormalArray, uORHArray)
 * across 4 CC0 photogrammetry biomes:
 *   Layer 0: snow_02            (Alpine Snow)
 *   Layer 1: cliff_side         (Striated Alpine Granite)
 *   Layer 2: forest_ground_04   (Sub-Alpine Meadow / Moss)
 *   Layer 3: brushed_concrete_03 (Weathered Base Concrete)
 *
 * Features:
 * - Stochastic 2-tap tile breakup (zero macro repetition across 960m valley)
 * - Height-based crevice splatting from uORHArray.b
 * - Early-out biome guards (if (w > 0.005))
 * - Sharpened triplanar projection ONLY on steep rock cliffs
 * - UDN/Whiteout world-space normal blending
 * - View-dependent crystalline snow micro-sparkles
 * - Cleanly chainable with Three.js 3-cascade CSM.setupMaterial()
 */
export function createPhotorealisticTerrainMaterial(
  terrainTextures: TerrainKtx2Set,
  maxAnisotropy: number
): PhotorealisticTerrainMaterial {
  const fallbacks: THREE.DataArrayTexture[] = [];

  const albedoTex =
    terrainTextures.albedo ??
    (() => {
      const t = createFallbackArrayTexture(
        [
          [228, 236, 245, 255],
          [102, 108, 114, 255],
          [74, 96, 68, 255],
          [134, 140, 146, 255],
        ],
        true
      );
      fallbacks.push(t);
      return t;
    })();

  const normalTex =
    terrainTextures.normal ??
    (() => {
      const t = createFallbackArrayTexture(
        [
          [128, 128, 255, 255],
          [128, 128, 255, 255],
          [128, 128, 255, 255],
          [128, 128, 255, 255],
        ],
        false
      );
      fallbacks.push(t);
      return t;
    })();

  const orhTex =
    terrainTextures.orh ??
    (() => {
      const t = createFallbackArrayTexture(
        [
          [245, 165, 145, 255],
          [215, 220, 130, 255],
          [220, 215, 115, 255],
          [235, 185, 128, 255],
        ],
        false
      );
      fallbacks.push(t);
      return t;
    })();

  albedoTex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  normalTex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  orhTex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));

  const sunDirUniform = { value: new THREE.Vector3(0.56, 0.41, 0.72).normalize() };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.03,
    envMapIntensity: 0.92,
  });

  const applyTerrainShader = (
    shader: THREE.WebGLProgramParametersWithUniforms
  ): void => {
    shader.uniforms.uAlbedoArray = { value: albedoTex };
    shader.uniforms.uNormalArray = { value: normalTex };
    shader.uniforms.uORHArray = { value: orhTex };
    shader.uniforms.uBaseZ = { value: MAP.BASE_Z };
    shader.uniforms.uBaseFlatRadius = { value: MAP.BASE_FLAT_RADIUS };
    shader.uniforms.uSunDir = sunDirUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 scWorldPos = modelMatrix * vec4(transformed, 1.0);
        vWorldPos = scWorldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWorldPos;
        varying vec3 vWorldNormal;

        uniform highp sampler2DArray uAlbedoArray;
        uniform highp sampler2DArray uNormalArray;
        uniform highp sampler2DArray uORHArray;
        uniform float uBaseZ;
        uniform float uBaseFlatRadius;
        uniform vec3 uSunDir;

        vec2 scHash22(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        // Fast 2-tap stochastic tile breakup (eliminates repeating grid artifacts across 960m)
        vec4 sampleStochasticArray(highp sampler2DArray arr, vec2 uv, vec2 duvdx, vec2 duvdy, float layer) {
          vec2 iuv = floor(uv);
          vec2 fuv = fract(uv);

          // Select primary cell + diagonal neighbor for smooth 2-tap stochastic blend
          vec2 offA = scHash22(iuv);
          vec2 cellB = iuv + step(vec2(0.5), fuv) * 2.0 - 1.0;
          vec2 offB = scHash22(cellB);

          vec2 edgeDist = abs(fuv - 0.5) * 2.0;
          float blend = smoothstep(0.42, 0.98, max(edgeDist.x, edgeDist.y)) * 0.45;

          vec4 sA = textureGrad(arr, vec3(uv + offA, layer), duvdx, duvdy);
          vec4 sB = textureGrad(arr, vec3(uv + offB, layer), duvdx, duvdy);
          return mix(sA, sB, blend);
        }

        // Sharpened triplanar projection for steep granite cliffs (layer 1 only)
        vec4 sampleTriplanarArray(highp sampler2DArray arr, vec3 wp, vec3 wn, float scale, float layer) {
          vec3 a = abs(wn);
          vec3 a2 = a * a;
          vec3 bw = a2 * a2;
          bw /= max(0.0001, bw.x + bw.y + bw.z);
          vec4 cx = texture(arr, vec3(wp.zy * scale, layer));
          vec4 cy = texture(arr, vec3(wp.xz * scale, layer));
          vec4 cz = texture(arr, vec3(wp.xy * scale, layer));
          return cx * bw.x + cy * bw.y + cz * bw.z;
        }

        vec3 sampleTriplanarRockNormalWorld(highp sampler2DArray arr, vec3 wp, vec3 wn, float scale) {
          vec3 a = abs(wn);
          vec3 a2 = a * a;
          vec3 bw = a2 * a2;
          bw /= max(0.0001, bw.x + bw.y + bw.z);

          vec3 nx = texture(arr, vec3(wp.zy * scale, 1.0)).xyz * 2.0 - 1.0;
          vec3 ny = texture(arr, vec3(wp.xz * scale, 1.0)).xyz * 2.0 - 1.0;
          vec3 nz = texture(arr, vec3(wp.xy * scale, 1.0)).xyz * 2.0 - 1.0;

          // UDN / Whiteout projection per triplanar axis
          vec3 wx = vec3(wn.x, nx.y + wn.y, nx.x + wn.z);
          vec3 wy = vec3(ny.x + wn.x, wn.y, ny.y + wn.z);
          vec3 wz = vec3(nz.x + wn.x, nz.y + wn.y, wn.z);
          vec3 rn = wx * bw.x + wy * bw.y + wz * bw.z;
          float rnLen = length(rn);
          return rnLen > 1e-4 ? rn / rnLen : wn;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        vec3 tWorldN = normalize(vWorldNormal);
        float tSlope = 1.0 - clamp(tWorldN.y, 0.0, 1.0);
        float tY = vWorldPos.y;
        vec2 tXZ = vWorldPos.xz;
        vec2 dXZdx = dFdx(tXZ);
        vec2 dXZdy = dFdy(tXZ);

        float macroBreakup = sin(tXZ.x * 0.029 + cos(tXZ.y * 0.025) * 1.45) * 3.4
                           + cos(tXZ.y * 0.041 - tXZ.x * 0.017) * 2.2;

        // Smoothstep weathered concrete around Crimson Talon & Azure Spire base plateaus
        float dSouth = length(tXZ - vec2(0.0, uBaseZ));
        float dNorth = length(tXZ - vec2(0.0, -uBaseZ));
        float dBase = min(dSouth, dNorth);
        float baseConc = 1.0 - smoothstep(uBaseFlatRadius - 4.0, uBaseFlatRadius + 9.0, dBase);

        // Coarse biome masks
        float baseRock = smoothstep(0.10, 0.28, tSlope + macroBreakup * 0.011);
        float snowLine = smoothstep(5.5, 20.0, tY + macroBreakup) * (1.0 - smoothstep(0.24, 0.44, tSlope));
        float valleySnow = smoothstep(0.02, 0.13, tSlope) * 0.34 * smoothstep(-4.0, 10.0, tY);
        float baseSnow = clamp(snowLine + valleySnow, 0.0, 1.0) * (1.0 - baseRock * 0.80);
        float baseMeadow = max(0.0, 1.0 - baseRock - baseSnow);

        float natScale = 1.0 - baseConc;
        baseRock *= natScale;
        baseSnow *= natScale;
        baseMeadow *= natScale;

        // Early-out ORH (AO, Roughness, Height) fetches for height-crevice blending
        vec3 orhSnow = vec3(0.95, 0.65, 0.55);
        vec3 orhRock = vec3(0.82, 0.85, 0.50);
        vec3 orhMeadow = vec3(0.84, 0.84, 0.45);
        vec3 orhConc = vec3(0.90, 0.72, 0.50);

        if (baseSnow > 0.005) {
          orhSnow = sampleStochasticArray(uORHArray, tXZ * 0.095, dXZdx * 0.095, dXZdy * 0.095, 0.0).rgb;
        }
        if (baseRock > 0.005) {
          orhRock = sampleTriplanarArray(uORHArray, vWorldPos, tWorldN, 0.085, 1.0).rgb;
        }
        if (baseMeadow > 0.005) {
          orhMeadow = sampleStochasticArray(uORHArray, tXZ * 0.11, dXZdx * 0.11, dXZdy * 0.11, 2.0).rgb;
        }
        if (baseConc > 0.005) {
          orhConc = texture(uORHArray, vec3(tXZ * 0.125, 3.0)).rgb;
        }

        // Height-based crevice splatting (snow settles into granite cracks & meadow dips)
        float hSnow = baseSnow > 0.005 ? baseSnow + (orhSnow.b - 0.45) * 0.36 * baseSnow : 0.0;
        float hRock = baseRock > 0.005 ? baseRock + (orhRock.b - 0.45) * 0.44 * baseRock : 0.0;
        float hMeadow = baseMeadow > 0.005 ? baseMeadow + (orhMeadow.b - 0.45) * 0.32 * baseMeadow : 0.0;
        float hConc = baseConc > 0.005 ? baseConc + (orhConc.b - 0.45) * 0.25 * baseConc : 0.0;

        float hMax = max(max(hSnow, hRock), max(hMeadow, hConc)) - 0.22;
        float wSnow = max(0.0, hSnow - hMax);
        float wRock = max(0.0, hRock - hMax);
        float wMeadow = max(0.0, hMeadow - hMax);
        float wConcrete = max(0.0, hConc - hMax);
        float wSum = max(0.0001, wSnow + wRock + wMeadow + wConcrete);
        wSnow /= wSum;
        wRock /= wSum;
        wMeadow /= wSum;
        wConcrete /= wSum;

        // Early-out Albedo fetches
        vec3 colSnow = vec3(0.0);
        vec3 colRock = vec3(0.0);
        vec3 colMeadow = vec3(0.0);
        vec3 colConcrete = vec3(0.0);

        if (wSnow > 0.005) {
          colSnow = sampleStochasticArray(uAlbedoArray, tXZ * 0.095, dXZdx * 0.095, dXZdy * 0.095, 0.0).rgb;
          // Crisp alpine snow albedo boost & cool ambient tint
          colSnow = mix(colSnow, colSnow * vec3(0.95, 0.98, 1.04), 0.35);
        }
        if (wRock > 0.005) {
          colRock = sampleTriplanarArray(uAlbedoArray, vWorldPos, tWorldN, 0.085, 1.0).rgb;
        }
        if (wMeadow > 0.005) {
          colMeadow = sampleStochasticArray(uAlbedoArray, tXZ * 0.11, dXZdx * 0.11, dXZdy * 0.11, 2.0).rgb;
        }
        if (wConcrete > 0.005) {
          colConcrete = texture(uAlbedoArray, vec3(tXZ * 0.125, 3.0)).rgb;
        }

        vec3 blendedAlbedo = colSnow * wSnow + colRock * wRock + colMeadow * wMeadow + colConcrete * wConcrete;
        float blendedAO = orhSnow.r * wSnow + orhRock.r * wRock + orhMeadow.r * wMeadow + orhConc.r * wConcrete;
        float macroShade = 0.92 + 0.09 * sin(tXZ.x * 0.017) * cos(tXZ.y * 0.017);
        diffuseColor.rgb *= blendedAlbedo * mix(0.62, 1.04, blendedAO) * macroShade;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float rBlend = orhSnow.g * wSnow + orhRock.g * wRock + orhMeadow.g * wMeadow + orhConc.g * wConcrete;
        roughnessFactor = clamp(rBlend, 0.28, 0.98);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec2 nHoriz = vec2(0.0);
        float horizWeight = 0.0;
        if (wSnow > 0.005) {
          vec2 ns = (sampleStochasticArray(uNormalArray, tXZ * 0.095, dXZdx * 0.095, dXZdy * 0.095, 0.0).xy * 2.0 - 1.0) * 0.72;
          nHoriz += ns * wSnow;
          horizWeight += wSnow;
        }
        if (wMeadow > 0.005) {
          vec2 nm = (sampleStochasticArray(uNormalArray, tXZ * 0.11, dXZdx * 0.11, dXZdy * 0.11, 2.0).xy * 2.0 - 1.0) * 0.82;
          nHoriz += nm * wMeadow;
          horizWeight += wMeadow;
        }
        if (wConcrete > 0.005) {
          vec2 nc = (texture(uNormalArray, vec3(tXZ * 0.125, 3.0)).xy * 2.0 - 1.0) * 0.90;
          nHoriz += nc * wConcrete;
          horizWeight += wConcrete;
        }

        vec3 rawTan = abs(tWorldN.z) < 0.999 ? vec3(tWorldN.y, -tWorldN.x, 0.0) : vec3(1.0, 0.0, 0.0);
        float rawTanLen = length(rawTan);
        vec3 tTan = rawTanLen > 1e-4 ? rawTan / rawTanLen : vec3(1.0, 0.0, 0.0);
        vec3 rawBitan = cross(tWorldN, tTan);
        float rawBitanLen = length(rawBitan);
        vec3 tBitan = rawBitanLen > 1e-4 ? rawBitan / rawBitanLen : vec3(0.0, 0.0, 1.0);
        vec3 rawPerturbed = tTan * nHoriz.x + tBitan * nHoriz.y + tWorldN;
        float rawPertLen = length(rawPerturbed);
        vec3 perturbedHorizN = rawPertLen > 1e-4 ? rawPerturbed / rawPertLen : tWorldN;

        vec3 finalWorldN = perturbedHorizN;
        if (wRock > 0.005) {
          vec3 rockWorldN = sampleTriplanarRockNormalWorld(uNormalArray, vWorldPos, tWorldN, 0.085);
          vec3 mixedN = mix(perturbedHorizN, rockWorldN, wRock);
          float mixedLen = length(mixedN);
          finalWorldN = mixedLen > 1e-4 ? mixedN / mixedLen : tWorldN;
        }

        vec3 viewN = (viewMatrix * vec4(finalWorldN, 0.0)).xyz;
        float viewNLen = length(viewN);
        normal = viewNLen > 1e-4 ? viewN / viewNLen : vec3(0.0, 0.0, 1.0);`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // Subtle view-dependent crystalline alpine snow micro-sparkles in direct sun
        if (wSnow > 0.30) {
          float camDist = length(cameraPosition - vWorldPos);
          float sparkleFade = 1.0 - smoothstep(14.0, 58.0, camDist);
          if (sparkleFade > 0.01) {
            vec2 spCell = floor(tXZ * 18.0);
            vec2 spHash = scHash22(spCell + floor(cameraPosition.xz * 0.25));
            vec3 rawMicro = finalWorldN + vec3(spHash.x - 0.5, 0.35, spHash.y - 0.5) * 0.65;
            float microLen = length(rawMicro);
            vec3 microN = microLen > 1e-4 ? rawMicro / microLen : finalWorldN;
            vec3 toCamW = cameraPosition - vWorldPos;
            float toCamWLen = length(toCamW);
            vec3 viewDirW = toCamWLen > 1e-4 ? toCamW / toCamWLen : vec3(0.0, 1.0, 0.0);
            vec3 rawHalf = uSunDir + viewDirW;
            float halfLen = length(rawHalf);
            vec3 halfVec = halfLen > 1e-4 ? rawHalf / halfLen : uSunDir;
            float glint = pow(max(0.0001, dot(microN, halfVec)), 48.0);
            float sunLit = smoothstep(0.15, 0.55, dot(finalWorldN, uSunDir));
            float sparkleMask = step(0.86, spHash.x * spHash.y + 0.12);
            totalEmissiveRadiance += vec3(0.85, 0.95, 1.05) * glint * sparkleMask * sunLit * sparkleFade * wSnow * 0.65;
          }
        }`
      );
  };

  material.onBeforeCompile = applyTerrainShader;
  material.customProgramCacheKey = () => 'starcrest-alpine-terrain-v3';

  return {
    material,
    applyTerrainShader,
    setSunDirection: (dir: THREE.Vector3) => {
      sunDirUniform.value.copy(dir).normalize();
    },
    dispose: () => {
      material.dispose();
      for (let i = 0; i < fallbacks.length; i++) {
        fallbacks[i].dispose();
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
