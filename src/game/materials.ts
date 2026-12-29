import * as THREE from 'three';
import type { TerrainKtx2Set } from './assets';
import { applyAerialPerspectiveFog, type AtmosphereUniforms } from './atmosphere';
import { DEFAULT_MAP, type MapDefinition } from './maps';

export interface PhotorealisticTerrainMaterial {
  material: THREE.MeshStandardMaterial;
  applyTerrainShader: (shader: THREE.WebGLProgramParametersWithUniforms) => void;
  setSunDirection: (dir: THREE.Vector3) => void;
  setMapTheme: (map: MapDefinition) => void;
  dispose: () => void;
}

export interface MetalMicroDetailOptions {
  scale?: number;
  normalStrength?: number;
  roughVariation?: number;
  specularAA?: number;
}

export interface AlpineSurfaceOptions {
  snowMin?: number;
  snowMax?: number;
  snowStrength?: number;
  snowRoughness?: number;
  weatheringStrength?: number;
  frostHeight?: number;
  snowGainUniform?: { value: number };
  rockTintUniform?: { value: THREE.Vector3 };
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
 * Generates a tileable 256x256 linear brushed-metal + fine-grain normal/roughness
 * detail DataTexture (~256 KB VRAM, zero extra download) for AAA close-up weapon,
 * trooper, and base trim micro-detail via Reoriented Normal Mapping (RNM).
 *   R, G = tangent-space brushed/micro-grain normal X/Y (centered at 128)
 *   B    = signed micro-roughness variation (centered at 128)
 */
export function createMicroDetailTexture(maxAnisotropy = 8): THREE.DataTexture {
  const size = 256;
  const height = new Float32Array(size * size);

  // Deterministic tileable hash using periodic wrapping
  const tileHash = (x: number, y: number, periodX: number, periodY: number, seed: number): number => {
    const wx = ((x % periodX) + periodX) % periodX;
    const wy = ((y % periodY) + periodY) % periodY;
    let h = Math.imul(wx + 374761393, 668265263) ^ Math.imul(wy + 1274126177, 2246822519) ^ seed;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };

  // Build tileable brushed anisotropic streaks + fine machined micro-grain heightfield
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Anisotropic horizontal brush streaks (stretch along U, fine along V)
      const bx0 = Math.floor(x / 8);
      const bx1 = (bx0 + 1) % (size / 8);
      const bfx = (x % 8) / 8;
      const bsx = bfx * bfx * (3 - 2 * bfx);
      const brushA = tileHash(bx0, y, size / 8, size, 101);
      const brushB = tileHash(bx1, y, size / 8, size, 101);
      const brush = brushA * (1 - bsx) + brushB * bsx;

      // Secondary finer brush streaks
      const bx2 = Math.floor(x / 4);
      const bx3 = (bx2 + 1) % (size / 4);
      const bfx2 = (x % 4) / 4;
      const brush2 =
        tileHash(bx2, y, size / 4, size, 313) * (1 - bfx2) +
        tileHash(bx3, y, size / 4, size, 313) * bfx2;

      // Isotropic machined grain
      const grain = tileHash(x, y, size, size, 733);

      // Subtle periodic micro-scratches
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const wave = 0.5 + 0.5 * Math.sin(v * 6.0 + Math.sin(u * 2.0) * 0.45);

      height[y * size + x] = brush * 0.42 + brush2 * 0.28 + grain * 0.22 + wave * 0.08;
    }
  }

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;

      const hL = height[y * size + xm];
      const hR = height[y * size + xp];
      const hD = height[ym * size + x];
      const hU = height[yp * size + x];

      const dx = (hL - hR) * 1.35;
      const dy = (hD - hU) * 1.85;
      const invLen = 1.0 / Math.hypot(dx, dy, 1.0);
      const nx = dx * invLen;
      const ny = dy * invLen;

      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(height[y * size + x] * 255)));
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = Math.min(16, Math.max(1, maxAnisotropy));
  tex.needsUpdate = true;
  return tex;
}

const METAL_DETAIL_MARKER = '// [starcrest-rnm-microdetail-v5]';
const ALPINE_SNOW_MARKER = '// [starcrest-alpine-snow-v5]';

function chainOnBeforeCompile(
  mat: THREE.Material,
  cacheTag: string,
  hook: (shader: THREE.WebGLProgramParametersWithUniforms) => void
): void {
  const prevCompile = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey?.bind(mat);
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(mat, shader, renderer);
    hook(shader);
  };
  mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|${cacheTag}`;
  mat.needsUpdate = true;
}

/**
 * Enhances hard-surface PBR materials (weapons, trooper armor, base trim) with:
 * - Reoriented Normal Mapping (RNM) brushed-metal & micro-grain detail
 * - Tokuyoshi Geometric Specular Anti-Aliasing (screen-space normal derivative roughness broadening)
 * Strictly NaN/Inf-safe (STARCREST-020 compliant) and composable with CSM & Aerial Fog.
 */
export function enhanceMetalPbrMaterial(
  mat: THREE.MeshStandardMaterial,
  detailTex: THREE.DataTexture,
  options: MetalMicroDetailOptions = {}
): void {
  if ((mat.userData as Record<string, unknown>).__scMetalDetailApplied) return;
  (mat.userData as Record<string, unknown>).__scMetalDetailApplied = true;

  const scale = options.scale ?? 8.0;
  const normalStrength = options.normalStrength ?? 0.34;
  const roughVariation = options.roughVariation ?? 0.08;
  const specularAA = options.specularAA ?? 0.28;

  chainOnBeforeCompile(mat, `metal-rnm-${scale.toFixed(1)}`, (shader) => {
    if (shader.fragmentShader.includes(METAL_DETAIL_MARKER)) return;

    shader.uniforms.uScDetailMap = { value: detailTex };
    shader.uniforms.uScDetailScale = { value: scale };
    shader.uniforms.uScDetailStrength = { value: normalStrength };
    shader.uniforms.uScDetailRoughVar = { value: roughVariation };
    shader.uniforms.uScSpecAA = { value: specularAA };

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${METAL_DETAIL_MARKER}
        uniform sampler2D uScDetailMap;
        uniform float uScDetailScale;
        uniform float uScDetailStrength;
        uniform float uScDetailRoughVar;
        uniform float uScSpecAA;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        #ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 scDetailRoughSample = texture2D(uScDetailMap, vNormalMapUv * uScDetailScale).rgb;
          roughnessFactor = clamp(roughnessFactor + (scDetailRoughSample.b - 0.5) * uScDetailRoughVar, 0.05, 0.98);
        #endif
        // Tokuyoshi Geometric Specular AA: widen roughness smoothly across sub-pixel normal curvature
        vec3 scDndu = dFdx(vNormal);
        vec3 scDndv = dFdy(vNormal);
        float scNormalVar = clamp(max(dot(scDndu, scDndu), dot(scDndv, scDndv)), 0.0, 1.0);
        float scKernelRoughSq = min(2.0 * scNormalVar * uScSpecAA, 0.18);
        roughnessFactor = clamp(sqrt(clamp(roughnessFactor * roughnessFactor + scKernelRoughSq, 0.0004, 1.0)), 0.05, 0.98);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          mapN.xy *= normalScale;
          vec3 scDetSample = texture2D( uScDetailMap, vNormalMapUv * uScDetailScale ).rgb;
          vec3 scDetN = vec3((scDetSample.xy * 2.0 - 1.0) * uScDetailStrength, 1.0);
          float scDetLen = length(scDetN);
          scDetN = scDetLen > 1e-4 ? scDetN / scDetLen : vec3(0.0, 0.0, 1.0);
          float scMapLen = length(mapN);
          vec3 scBaseN = scMapLen > 1e-4 ? mapN / scMapLen : vec3(0.0, 0.0, 1.0);
          // Reoriented Normal Mapping (RNM)
          vec3 scRnmT = vec3(scBaseN.xy, scBaseN.z + 1.0);
          vec3 scRnmU = vec3(-scDetN.xy, scDetN.z);
          vec3 scRnmN = scRnmT * dot(scRnmT, scRnmU) - scRnmU * scRnmT.z;
          vec3 scWorldPert = tbn * scRnmN;
          float scWorldPertLen = length(scWorldPert);
          normal = scWorldPertLen > 1e-4 ? scWorldPert / scWorldPertLen : normal;
        #else
          #include <normal_fragment_maps>
        #endif`
      );
  });
}

/**
 * Injects world-space top-down alpine snow/frost accumulation onto boulders (BatchedMesh)
 * and outpost architecture (BaseTrimSheet) so props anchor organically into Mistfall Valley.
 * Handles Mesh, InstancedMesh, and BatchedMesh; strictly NaN-safe and CSM-compatible.
 */
export function injectAlpineSurfaceShader(
  mat: THREE.MeshStandardMaterial,
  options: AlpineSurfaceOptions = {}
): void {
  if ((mat.userData as Record<string, unknown>).__scAlpineSnowApplied) return;
  (mat.userData as Record<string, unknown>).__scAlpineSnowApplied = true;

  const snowMin = options.snowMin ?? 0.62;
  const snowMax = options.snowMax ?? 0.88;
  const snowStrength = options.snowStrength ?? 0.88;
  const snowRoughness = options.snowRoughness ?? 0.58;
  const weatheringStrength = options.weatheringStrength ?? 0.24;
  const frostHeight = options.frostHeight ?? 1.4;
  const snowGainUniform = options.snowGainUniform ?? { value: 1.0 };
  const rockTintUniform = options.rockTintUniform ?? { value: new THREE.Vector3(1, 1, 1) };

  chainOnBeforeCompile(mat, `alpine-snow-v7-${snowMin.toFixed(2)}-${snowStrength.toFixed(2)}`, (shader) => {
    if (shader.fragmentShader.includes(ALPINE_SNOW_MARKER)) return;

    shader.uniforms.uScSnowMin = { value: snowMin };
    shader.uniforms.uScSnowMax = { value: snowMax };
    shader.uniforms.uScSnowStrength = { value: snowStrength };
    shader.uniforms.uScSnowRough = { value: snowRoughness };
    shader.uniforms.uScWeatherStrength = { value: weatheringStrength };
    shader.uniforms.uScFrostHeight = { value: frostHeight };
    shader.uniforms.uScBiomeSnowGain = snowGainUniform;
    shader.uniforms.uScBiomeRockTint = rockTintUniform;

    if (!shader.vertexShader.includes('varying vec3 vScSurfWorldPos;')) {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vScSurfWorldPos;
          varying vec3 vScSurfWorldNormal;`
        )
        .replace(
          '#include <project_vertex>',
          `vec4 scSurfWp = vec4( transformed, 1.0 );
          vec3 scSurfWn = objectNormal;
          #ifdef USE_BATCHING
            scSurfWp = batchingMatrix * scSurfWp;
            scSurfWn = mat3( batchingMatrix ) * scSurfWn;
          #endif
          #ifdef USE_INSTANCING
            scSurfWp = instanceMatrix * scSurfWp;
            scSurfWn = mat3( instanceMatrix ) * scSurfWn;
          #endif
          scSurfWp = modelMatrix * scSurfWp;
          scSurfWn = mat3( modelMatrix ) * scSurfWn;
          float scSurfWnLen = length( scSurfWn );
          vScSurfWorldNormal = scSurfWnLen > 1e-4 ? scSurfWn / scSurfWnLen : vec3( 0.0, 1.0, 0.0 );
          vScSurfWorldPos = scSurfWp.xyz;
          #include <project_vertex>`
        );
    }

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        ${ALPINE_SNOW_MARKER}
        varying vec3 vScSurfWorldPos;
        varying vec3 vScSurfWorldNormal;
        uniform float uScSnowMin;
        uniform float uScSnowMax;
        uniform float uScSnowStrength;
        uniform float uScSnowRough;
        uniform float uScWeatherStrength;
        uniform float uScFrostHeight;
        uniform float uScBiomeSnowGain;
        uniform vec3 uScBiomeRockTint;
        float scSurfSnowNoise(vec2 p) {
          return sin(p.x * 0.42 + cos(p.y * 0.37) * 1.3) * 0.55
               + cos(p.y * 0.91 - p.x * 0.63) * 0.45;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float scSurfNLen = length(vScSurfWorldNormal);
        vec3 scSurfN = scSurfNLen > 1e-4 ? vScSurfWorldNormal / scSurfNLen : vec3(0.0, 1.0, 0.0);
        float scSnowN = scSurfSnowNoise(vScSurfWorldPos.xz) * 0.12;
        float scTopSnow = smoothstep(uScSnowMin, uScSnowMax, scSurfN.y + scSnowN) * uScSnowStrength;
        // Close-range vertical alpine meltwater/grime weathering streaks on vertical walls
        float scWallMask = 1.0 - smoothstep(0.18, 0.55, abs(scSurfN.y));
        float scStreakPhase = sin((vScSurfWorldPos.x + vScSurfWorldPos.z) * 1.95) * 0.5 + 0.5;
        float scStreakFine = sin((vScSurfWorldPos.x - vScSurfWorldPos.z) * 5.2 + vScSurfWorldPos.y * 0.35) * 0.5 + 0.5;
        float scStreak = smoothstep(0.58, 0.96, scStreakPhase * 0.65 + scStreakFine * 0.35) * scWallMask * uScWeatherStrength;
        diffuseColor.rgb *= uScBiomeRockTint * (1.0 - scStreak * 0.32);
        // Subtle lower-base wind-blown frost dusting near alpine plinth ledges (scaled by biome snow gain)
        float scFrostBand = (1.0 - smoothstep(0.0, max(0.2, uScFrostHeight), abs(fract(vScSurfWorldPos.y * 0.08) * 12.5))) * 0.22 * scWallMask;
        float scSnowTotal = clamp((scTopSnow + scFrostBand) * uScBiomeSnowGain, 0.0, 0.95);
        vec3 scSnowAlbedo = vec3(0.84, 0.90, 0.97);
        diffuseColor.rgb = mix(diffuseColor.rgb, scSnowAlbedo, scSnowTotal);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, uScSnowRough, scSnowTotal);
        roughnessFactor = clamp(roughnessFactor + scStreak * 0.16, 0.06, 0.98);`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
        metalnessFactor = mix(metalnessFactor, 0.0, scSnowTotal);`
      );
  });
}

/**
 * Starcrest v5 AAA Photorealistic Alpine Terrain & Seamless Vista Shader (STARCREST-021/023)
 *
 * Uses ONLY 3 WebGL2 sampler2DArray bindings (uAlbedoArray, uNormalArray, uORHArray)
 * across 4 1024x1024 CC0 photogrammetry alpine biomes:
 *   Layer 0: snow_02             (Crisp Sunlit Alpine Snow)
 *   Layer 1: dark_rock_02        (Fractured Slate-Grey Alpine Granite)
 *   Layer 2: aerial_grass_rock   (Mossy Sub-Alpine Rocky Tundra)
 *   Layer 3: brushed_concrete_03 (Weathered Outpost Concrete Apron)
 *
 * Features:
 * - Dual-frequency distance-blended tiling (near 0.145 / far 0.034 over 18m..95m)
 * - 2-tap stochastic tile breakup + multi-octave world-space macro tonal variation
 * - Height-based crevice splatting + sharpened triplanar granite cliff projection
 * - Glacial-blue shadow snow subsurface tint + sunlit crystalline micro-sparkles
 * - Tactical outpost concrete expansion joints, painted apron border & edge snowdrifts
 * - Tokuyoshi geometric specular anti-aliasing
 * - Physical Rayleigh/Mie height-exponential aerial perspective fog
 * - Cleanly shared by both MistfallTerrain and AlpineVistaSkirt (zero seam!)
 */
export function createPhotorealisticTerrainMaterial(
  terrainTextures: TerrainKtx2Set,
  maxAnisotropy: number,
  atmoUniforms?: AtmosphereUniforms,
  microDetailTex?: THREE.DataTexture,
  initialMap: MapDefinition = DEFAULT_MAP
): PhotorealisticTerrainMaterial {
  const fallbacks: THREE.Texture[] = [];

  const albedoTex =
    terrainTextures.albedo ??
    (() => {
      const t = createFallbackArrayTexture(
        [
          [222, 228, 238, 255],
          [84, 88, 94, 255],
          [74, 92, 62, 255],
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

  const aniso = Math.min(8, Math.max(1, maxAnisotropy));
  albedoTex.anisotropy = aniso;
  normalTex.anisotropy = aniso;
  orhTex.anisotropy = aniso;

  const detailFallbackTex =
    microDetailTex ??
    (() => {
      const t = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1, THREE.RGBAFormat);
      t.colorSpace = THREE.NoColorSpace;
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      fallbacks.push(t);
      return t;
    })();

  const sunDirUniform = { value: new THREE.Vector3(...initialMap.theme.sunDir).normalize() };
  const baseZUniform = { value: initialMap.baseZ };
  const baseFlatRadiusUniform = { value: initialMap.baseFlatRadius };
  const tintSnowUniform = { value: new THREE.Vector3(...initialMap.theme.terrainTintSnow) };
  const tintRockUniform = { value: new THREE.Vector3(...initialMap.theme.terrainTintRock) };
  const tintGrassUniform = { value: new THREE.Vector3(...initialMap.theme.terrainTintGrass) };
  const snowWeightUniform = { value: initialMap.theme.biome === 'alpine' ? 1.0 : 0.0 };
  const sparkleGainUniform = { value: initialMap.theme.biome === 'alpine' ? 1.0 : 0.0 };
  const calderaGlowUniform = { value: initialMap.theme.biome === 'caldera' ? 1.0 : 0.0 };

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.9,
    metalness: 0.02,
    envMapIntensity: 0.98,
  });

  const applyTerrainShader = (
    shader: THREE.WebGLProgramParametersWithUniforms
  ): void => {
    shader.uniforms.uAlbedoArray = { value: albedoTex };
    shader.uniforms.uNormalArray = { value: normalTex };
    shader.uniforms.uORHArray = { value: orhTex };
    shader.uniforms.uBaseZ = baseZUniform;
    shader.uniforms.uBaseFlatRadius = baseFlatRadiusUniform;
    shader.uniforms.uSunDir = sunDirUniform;
    shader.uniforms.uTintSnow = tintSnowUniform;
    shader.uniforms.uTintRock = tintRockUniform;
    shader.uniforms.uTintGrass = tintGrassUniform;
    shader.uniforms.uBiomeSnowWeight = snowWeightUniform;
    shader.uniforms.uSparkleGain = sparkleGainUniform;
    shader.uniforms.uBiomeCalderaGlow = calderaGlowUniform;
    shader.uniforms.uTerrainDetailTex = { value: detailFallbackTex };
    shader.uniforms.uHasDetailTex = { value: microDetailTex ? 1.0 : 0.0 };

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
        vec3 scRawWn = mat3(modelMatrix) * objectNormal;
        float scRawWnLen = length(scRawWn);
        vWorldNormal = scRawWnLen > 1e-4 ? scRawWn / scRawWnLen : vec3(0.0, 1.0, 0.0);`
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
        uniform vec3 uTintSnow;
        uniform vec3 uTintRock;
        uniform vec3 uTintGrass;
        uniform float uBiomeSnowWeight;
        uniform float uSparkleGain;
        uniform float uBiomeCalderaGlow;
        uniform sampler2D uTerrainDetailTex;
        uniform float uHasDetailTex;

        vec2 scHash22(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.xx + p3.yz) * p3.zy);
        }

        // Fast 2-tap stochastic tile breakup (eliminates repeating grid artifacts across 1550m vista)
        vec4 sampleStochasticArray(highp sampler2DArray arr, vec2 uv, vec2 duvdx, vec2 duvdy, float layer) {
          vec2 iuv = floor(uv);
          vec2 fuv = fract(uv);

          vec2 offA = scHash22(iuv);
          vec2 cellB = iuv + step(vec2(0.5), fuv) * 2.0 - 1.0;
          vec2 offB = scHash22(cellB);

          vec2 edgeDist = abs(fuv - 0.5) * 2.0;
          float blend = smoothstep(0.42, 0.98, max(edgeDist.x, edgeDist.y)) * 0.45;

          vec4 sA = textureGrad(arr, vec3(uv + offA, layer), duvdx, duvdy);
          vec4 sB = textureGrad(arr, vec3(uv + offB, layer), duvdx, duvdy);
          return mix(sA, sB, blend);
        }

        // Dual-frequency distance-blended sampling (crisp close up, zero macro tiling far away, max 2 taps!)
        vec4 sampleDualFreqArray(highp sampler2DArray arr, vec2 xz, vec2 dXZdx, vec2 dXZdy, float nearS, float farS, float distBlend, float layer) {
          if (distBlend <= 0.02) {
            return sampleStochasticArray(arr, xz * nearS, dXZdx * nearS, dXZdy * nearS, layer);
          }
          if (distBlend >= 0.98) {
            return sampleStochasticArray(arr, xz * farS, dXZdx * farS, dXZdy * farS, layer);
          }
          vec4 sNear = textureGrad(arr, vec3(xz * nearS, layer), dXZdx * nearS, dXZdy * nearS);
          vec4 sFar = textureGrad(arr, vec3(xz * farS, layer), dXZdx * farS, dXZdy * farS);
          return mix(sNear, sFar, distBlend);
        }

        // Fast 1-tap dual-scale sample for ORH/normal maps where tile-breakup isn't needed
        vec4 sampleSingleScaledArray(highp sampler2DArray arr, vec2 xz, vec2 dXZdx, vec2 dXZdy, float nearS, float farS, float distBlend, float layer) {
          float s = mix(nearS, farS, distBlend);
          return textureGrad(arr, vec3(xz * s, layer), dXZdx * s, dXZdy * s);
        }

        // Branch-safe 2-tap stochastic plane sample (derivatives hoisted outside all branches!)
        vec4 sampleTriplanarStochPlane(highp sampler2DArray arr, vec2 planeUv, vec2 dx, vec2 dy, float layer) {
          vec2 iuv = floor(planeUv);
          vec2 fuv = fract(planeUv);
          vec2 offA = scHash22(iuv);
          vec2 cellB = iuv + step(vec2(0.5), fuv) * 2.0 - 1.0;
          vec2 offB = scHash22(cellB);
          vec2 ed = abs(fuv - 0.5) * 2.0;
          float bl = smoothstep(0.38, 0.96, max(ed.x, ed.y)) * 0.48;
          return mix(
            textureGrad(arr, vec3(planeUv + offA, layer), dx, dy),
            textureGrad(arr, vec3(planeUv + offB, layer), dx, dy),
            bl
          );
        }

        vec3 computeTriplanarWeights(vec3 wn) {
          vec3 a = abs(wn);
          vec3 a2 = a * a;
          vec3 bw = a2 * a2;
          bw /= max(0.0001, bw.x + bw.y + bw.z);
          // Prune weak < 0.12 planes and renormalize to cut 3-plane rock fetches dramatically
          bw *= step(vec3(0.12), bw);
          bw /= max(0.0001, bw.x + bw.y + bw.z);
          return bw;
        }

        // Fast 1-tap triplanar for rock ORH (no stochastic tile breakup needed for roughness/AO/height)
        vec4 sampleTriplanarFastArray(highp sampler2DArray arr, vec3 wp, vec3 dWPdx, vec3 dWPdy, vec3 wn, float nearScale, float farScale, float distBlend, float layer) {
          vec3 bw = computeTriplanarWeights(wn);
          float s = mix(nearScale, farScale, distBlend);
          vec4 res = vec4(0.0);
          if (bw.x > 0.01) res += textureGrad(arr, vec3(wp.zy * s, layer), dWPdx.zy * s, dWPdy.zy * s) * bw.x;
          if (bw.y > 0.01) res += textureGrad(arr, vec3(wp.xz * s, layer), dWPdx.xz * s, dWPdy.xz * s) * bw.y;
          if (bw.z > 0.01) res += textureGrad(arr, vec3(wp.xy * s, layer), dWPdx.xy * s, dWPdy.xy * s) * bw.z;
          return res;
        }

        // Anti-tiled rock albedo: 2-tap stochastic breakup on dominant plane (< 240m), 1-tap elsewhere
        vec4 sampleTriplanarArray(highp sampler2DArray arr, vec3 wp, vec3 dWPdx, vec3 dWPdy, vec3 wn, float nearScale, float farScale, float distBlend, float camDist, float layer) {
          vec3 bw = computeTriplanarWeights(wn);
          float s = mix(nearScale, farScale, distBlend);
          bool useStoch = camDist < 240.0;
          bool domX = bw.x >= bw.y && bw.x >= bw.z;
          bool domY = !domX && bw.y >= bw.z;
          bool domZ = !domX && !domY;
          vec4 res = vec4(0.0);
          if (bw.x > 0.01) {
            res += (useStoch && domX
              ? sampleTriplanarStochPlane(arr, wp.zy * s, dWPdx.zy * s, dWPdy.zy * s, layer)
              : textureGrad(arr, vec3(wp.zy * s, layer), dWPdx.zy * s, dWPdy.zy * s)) * bw.x;
          }
          if (bw.y > 0.01) {
            res += (useStoch && domY
              ? sampleTriplanarStochPlane(arr, wp.xz * s, dWPdx.xz * s, dWPdy.xz * s, layer)
              : textureGrad(arr, vec3(wp.xz * s, layer), dWPdx.xz * s, dWPdy.xz * s)) * bw.y;
          }
          if (bw.z > 0.01) {
            res += (useStoch && domZ
              ? sampleTriplanarStochPlane(arr, wp.xy * s, dWPdx.xy * s, dWPdy.xy * s, layer)
              : textureGrad(arr, vec3(wp.xy * s, layer), dWPdx.xy * s, dWPdy.xy * s)) * bw.z;
          }
          return res;
        }

        vec3 sampleTriplanarRockNormalWorld(highp sampler2DArray arr, vec3 wp, vec3 dWPdx, vec3 dWPdy, vec3 wn, float nearScale, float farScale, float distBlend, float camDist) {
          vec3 bw = computeTriplanarWeights(wn);
          float s = mix(nearScale, farScale, distBlend);
          bool useStoch = camDist < 160.0;
          bool domX = bw.x >= bw.y && bw.x >= bw.z;
          bool domY = !domX && bw.y >= bw.z;
          bool domZ = !domX && !domY;

          vec3 nx = vec3(0.0, 0.0, 1.0);
          vec3 ny = vec3(0.0, 0.0, 1.0);
          vec3 nz = vec3(0.0, 0.0, 1.0);
          if (bw.x > 0.01) {
            nx = (useStoch && domX
              ? sampleTriplanarStochPlane(arr, wp.zy * s, dWPdx.zy * s, dWPdy.zy * s, 1.0)
              : textureGrad(arr, vec3(wp.zy * s, 1.0), dWPdx.zy * s, dWPdy.zy * s)).xyz * 2.0 - 1.0;
          }
          if (bw.y > 0.01) {
            ny = (useStoch && domY
              ? sampleTriplanarStochPlane(arr, wp.xz * s, dWPdx.xz * s, dWPdy.xz * s, 1.0)
              : textureGrad(arr, vec3(wp.xz * s, 1.0), dWPdx.xz * s, dWPdy.xz * s)).xyz * 2.0 - 1.0;
          }
          if (bw.z > 0.01) {
            nz = (useStoch && domZ
              ? sampleTriplanarStochPlane(arr, wp.xy * s, dWPdx.xy * s, dWPdy.xy * s, 1.0)
              : textureGrad(arr, vec3(wp.xy * s, 1.0), dWPdx.xy * s, dWPdy.xy * s)).xyz * 2.0 - 1.0;
          }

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
        float tWnLen = length(vWorldNormal);
        vec3 tWorldN = tWnLen > 1e-4 ? vWorldNormal / tWnLen : vec3(0.0, 1.0, 0.0);
        float tSlope = 1.0 - clamp(tWorldN.y, 0.0, 1.0);
        float tY = vWorldPos.y;
        vec2 tXZ = vWorldPos.xz;
        vec3 dWPdx = dFdx(vWorldPos);
        vec3 dWPdy = dFdy(vWorldPos);
        vec2 dXZdx = dWPdx.xz;
        vec2 dXZdy = dWPdy.xz;
        float tCamDist = length(cameraPosition - vWorldPos);
        float tDistBlend = smoothstep(18.0, 95.0, tCamDist);

        // Multi-octave world-space wind-drift & geological macro variation
        float windDrift = sin(tXZ.x * 0.022 + cos(tXZ.y * 0.019) * 1.55) * 3.8
                        + cos(tXZ.y * 0.036 - tXZ.x * 0.015) * 2.4
                        + sin((tXZ.x + tXZ.y) * 0.008) * 3.2;

        // Tactical outpost concrete apron around Crimson Talon & Azure Spire base plateaus
        float dSouth = length(tXZ - vec2(0.0, uBaseZ));
        float dNorth = length(tXZ - vec2(0.0, -uBaseZ));
        float dBase = min(dSouth, dNorth);
        float apronDriftNoise = sin(tXZ.x * 0.14 + cos(tXZ.y * 0.12) * 1.4) * 2.6;
        float baseConc = 1.0 - smoothstep(uBaseFlatRadius - 3.5, uBaseFlatRadius + 7.5 + apronDriftNoise, dBase);

        // Biome-aware surface distribution (snow strictly restricted to alpine Mistfall Valley):
        // - Fractured cliff rock on steep slopes, plus elevated basalt monoliths & red-rock mesas on non-snow maps
        float nonSnowElevRock = (1.0 - uBiomeSnowWeight) * smoothstep(20.0, 56.0, tY + windDrift * 1.45) * 0.78;
        float baseRock = clamp(smoothstep(0.11, 0.34, tSlope + windDrift * 0.011) + nonSnowElevRock, 0.0, 1.0);
        // - Wind-swept alpine snow ONLY when uBiomeSnowWeight > 0 (Mistfall Valley)
        float snowElev = smoothstep(1.5, 11.5, tY + windDrift * 0.95) * (1.0 - smoothstep(0.14, 0.32, tSlope));
        float mountainSnow = smoothstep(42.0, 110.0, tY + windDrift * 2.2) * (1.0 - smoothstep(0.32, 0.56, tSlope));
        float baseSnow = clamp(max(snowElev, mountainSnow), 0.0, 1.0) * (1.0 - baseRock * 0.78) * uBiomeSnowWeight;
        // - Valley floor / canyon moss / ochre desert sand in lower basins
        float baseMeadow = max(0.0, 1.0 - baseRock - baseSnow);

        float natScale = 1.0 - baseConc;
        baseRock *= natScale;
        baseSnow *= natScale;
        baseMeadow *= natScale;

        // Early-out ORH fetches (dual-frequency for snow & meadow; distance-adapted triplanar for granite)
        vec3 orhSnow = vec3(0.95, 0.58, 0.55);
        vec3 orhRock = vec3(0.82, 0.85, 0.50);
        vec3 orhMeadow = vec3(0.84, 0.84, 0.45);
        vec3 orhConc = vec3(0.90, 0.72, 0.50);
        
        if (baseSnow > 0.005) {
          orhSnow = sampleSingleScaledArray(uORHArray, tXZ, dXZdx, dXZdy, 0.145, 0.034, tDistBlend, 0.0).rgb;
        }
        if (baseRock > 0.005) {
          orhRock = sampleTriplanarFastArray(uORHArray, vWorldPos, dWPdx, dWPdy, tWorldN, 0.115, 0.028, tDistBlend, 1.0).rgb;
        }
        if (baseMeadow > 0.005) {
          orhMeadow = sampleSingleScaledArray(uORHArray, tXZ, dXZdx, dXZdy, 0.15, 0.038, tDistBlend, 2.0).rgb;
        }
        if (baseConc > 0.005) {
          orhConc = textureGrad(uORHArray, vec3(tXZ * 0.15, 3.0), dXZdx * 0.15, dXZdy * 0.15).rgb;
        }

        // Height-based crevice splatting (snow settles cleanly into granite fractures & meadow dips)
        float hSnow = baseSnow > 0.005 ? baseSnow + (orhSnow.b - 0.42) * 0.38 * baseSnow : 0.0;
        float hRock = baseRock > 0.005 ? baseRock + (orhRock.b - 0.45) * 0.46 * baseRock : 0.0;
        float hMeadow = baseMeadow > 0.005 ? baseMeadow + (orhMeadow.b - 0.45) * 0.32 * baseMeadow : 0.0;
        float hConc = baseConc > 0.005 ? baseConc + (orhConc.b - 0.45) * 0.25 * baseConc : 0.0;

        float hMax = max(max(hSnow, hRock), max(hMeadow, hConc)) - 0.25;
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
          colSnow = sampleDualFreqArray(uAlbedoArray, tXZ, dXZdx, dXZdy, 0.145, 0.034, tDistBlend, 0.0).rgb;
          float shadowFacing = 1.0 - smoothstep(-0.08, 0.48, dot(tWorldN, uSunDir));
          colSnow = mix(colSnow, colSnow * vec3(0.76, 0.88, 1.06), shadowFacing * 0.65 * uSparkleGain);
          colSnow *= uTintSnow;
        }
        if (wRock > 0.005) {
          colRock = sampleTriplanarArray(uAlbedoArray, vWorldPos, dWPdx, dWPdy, tWorldN, 0.115, 0.028, tDistBlend, tCamDist, 1.0).rgb * uTintRock;
          // Geological sedimentary strata bands on non-snow canyon monoliths & sandstone mesas
          if (uBiomeSnowWeight < 0.5) {
            // Crisp multi-frequency geological sedimentary cliff strata for Skybridge basalt & Sunscorch sandstone mesas
            float strataWarp = windDrift * 0.28 + sin(tXZ.x * 0.015 - tXZ.y * 0.012) * 1.4;
            float bandBroad = sin(tY * 0.46 + strataWarp);
            float bandFine = cos(tY * 1.38 - strataWarp * 0.5);
            float ledgeStep = smoothstep(-0.35, 0.55, bandBroad);
            float strata = 0.78 + 0.28 * ledgeStep + 0.09 * bandFine;
            colRock *= strata;
            // Subtle warm ochre/terracotta mineral banding on Sunscorch mesas vs cool slate bands in Skybridge
            colRock *= mix(vec3(0.94, 0.96, 1.02), vec3(1.08, 0.96, 0.86), clamp(ledgeStep * (1.0 - uBiomeSnowWeight), 0.0, 1.0));
          }
        }
        if (wMeadow > 0.005) {
          colMeadow = sampleDualFreqArray(uAlbedoArray, tXZ, dXZdx, dXZdy, 0.15, 0.038, tDistBlend, 2.0).rgb * uTintGrass;
        }
        if (wConcrete > 0.005) {
          colConcrete = textureGrad(uAlbedoArray, vec3(tXZ * 0.16, 3.0), dXZdx * 0.16, dXZdy * 0.16).rgb;
          vec2 baseCenter = dSouth < dNorth ? vec2(0.0, uBaseZ) : vec2(0.0, -uBaseZ);
          vec2 relBase = tXZ - baseCenter;
          // 6m modular brutalist tactical concrete slab joints + recessed drainage seams + secondary 3m bevel score
          vec2 slabGrid6 = abs(fract(relBase / 6.0) - 0.5);
          float jointMajor = smoothstep(0.478, 0.498, max(slabGrid6.x, slabGrid6.y));
          vec2 slabGrid3 = abs(fract(relBase / 3.0) - 0.5);
          float jointMinor = smoothstep(0.488, 0.499, max(slabGrid3.x, slabGrid3.y));
          // Subtle per-slab concrete pour tonal variation (eliminates flat parking-lot uniformity!)
          vec2 slabCell = floor(relBase / 6.0);
          float slabShade = 0.90 + 0.16 * fract(sin(dot(slabCell, vec2(127.1, 311.7))) * 43758.5453);
          colConcrete *= slabShade * (1.0 - jointMajor * 0.44 - jointMinor * 0.16);
          // Multi-ring tactical landing-pad markings (outer amber hazard band + inner ring)
          float outerRing = smoothstep(uBaseFlatRadius - 2.9, uBaseFlatRadius - 2.4, dBase)
                          * (1.0 - smoothstep(uBaseFlatRadius - 1.1, uBaseFlatRadius - 0.6, dBase));
          float baseAng = dBase > 1e-4 ? atan(relBase.y, relBase.x) : 0.0;
          float hazDash = step(0.35, fract((baseAng * 18.0) / 6.2831853));
          colConcrete = mix(colConcrete, mix(vec3(0.14, 0.15, 0.17), vec3(0.82, 0.62, 0.16), hazDash), outerRing * 0.62);
          float innerRing = smoothstep(14.6, 15.0, dBase) * (1.0 - smoothstep(15.6, 16.0, dBase));
          vec3 teamPadCol = dSouth < dNorth ? vec3(0.76, 0.20, 0.16) : vec3(0.16, 0.54, 0.88);
          colConcrete = mix(colConcrete, teamPadCol, innerRing * 0.52);
          // Subtle radial landing-zone guide chevrons along N/S/E/W approaches
          float axisLane = (1.0 - smoothstep(1.2, 1.8, min(abs(relBase.x), abs(relBase.y))))
                         * smoothstep(10.5, 11.5, dBase) * (1.0 - smoothstep(uBaseFlatRadius - 4.0, uBaseFlatRadius - 3.0, dBase));
          float laneDash = step(0.48, fract(dBase * 0.45));
          colConcrete = mix(colConcrete, teamPadCol * 0.9 + vec3(0.12), axisLane * laneDash * 0.40);
          // Weathered boot/ski skid streaks + drifted alpine snow rim
          float skidNoise = sin(relBase.x * 1.4 + sin(relBase.y * 0.6)) * cos(relBase.y * 1.1);
          colConcrete *= (0.94 + 0.06 * skidNoise);
          // Strong organic snow / basalt / desert sand drift incursion around outer base apron perimeter
          float driftDetail = sin(relBase.x * 0.38 + cos(relBase.y * 0.31) * 1.6) * 2.2;
          float rimDrift = smoothstep(uBaseFlatRadius - 8.5, uBaseFlatRadius + 2.5, dBase + apronDriftNoise * 1.8 + driftDetail);
          vec3 rimCol = mix(vec3(0.46, 0.42, 0.36) * uTintGrass, vec3(0.84, 0.90, 0.97) * uTintSnow, uBiomeSnowWeight);
          colConcrete = mix(colConcrete, rimCol, rimDrift * 0.78);
        }

        vec3 blendedAlbedo = colSnow * wSnow + colRock * wRock + colMeadow * wMeadow + colConcrete * wConcrete;
        float blendedAO = orhSnow.r * wSnow + orhRock.r * wRock + orhMeadow.r * wMeadow + orhConc.r * wConcrete;
        // Multi-octave world-space macro tonal variation (breaks up distant valley & mountain slopes)
        float macroLow = sin(tXZ.x * 0.008 + cos(tXZ.y * 0.007) * 1.6) * 0.055
                       + cos(tXZ.y * 0.021 - tXZ.x * 0.014) * 0.045;
        float macroShade = 0.96 + macroLow;
        diffuseColor.rgb *= blendedAlbedo * mix(0.60, 1.05, blendedAO) * macroShade;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float rBlend = orhSnow.g * wSnow + orhRock.g * wRock + orhMeadow.g * wMeadow + orhConc.g * wConcrete;
        // Keep alpine snow softly sheen-lit (0.48..0.68) while desert sandstone, rock & meadow stay natural matte
        float rCalib = mix(rBlend, clamp(rBlend * 0.86, 0.46, 0.72), wSnow * uSparkleGain);
        // Tokuyoshi geometric specular AA on terrain normals
        vec3 scTerrDdx = dFdx(vWorldNormal);
        vec3 scTerrDdy = dFdy(vWorldNormal);
        float scTerrVar = clamp(max(dot(scTerrDdx, scTerrDdx), dot(scTerrDdy, scTerrDdy)), 0.0, 1.0);
        roughnessFactor = clamp(sqrt(clamp(rCalib * rCalib + min(scTerrVar * 0.35, 0.14), 0.08, 0.96)), 0.28, 0.98);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec2 nHoriz = vec2(0.0);
        if (wSnow > 0.005) {
          vec2 ns = (sampleSingleScaledArray(uNormalArray, tXZ, dXZdx, dXZdy, 0.145, 0.034, tDistBlend, 0.0).xy * 2.0 - 1.0) * 0.78;
          nHoriz += ns * wSnow;
        }
        if (wMeadow > 0.005) {
          vec2 nm = (sampleSingleScaledArray(uNormalArray, tXZ, dXZdx, dXZdy, 0.15, 0.038, tDistBlend, 2.0).xy * 2.0 - 1.0) * 0.88;
          nHoriz += nm * wMeadow;
        }
        if (wConcrete > 0.005) {
          vec2 nc = (textureGrad(uNormalArray, vec3(tXZ * 0.15, 3.0), dXZdx * 0.15, dXZdy * 0.15).xy * 2.0 - 1.0) * 0.92;
          nHoriz += nc * wConcrete;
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
          vec3 rockWorldN = sampleTriplanarRockNormalWorld(uNormalArray, vWorldPos, dWPdx, dWPdy, tWorldN, 0.115, 0.028, tDistBlend, tCamDist);
          vec3 mixedN = mix(perturbedHorizN, rockWorldN, wRock);
          float mixedLen = length(mixedN);
          finalWorldN = mixedLen > 1e-4 ? mixedN / mixedLen : tWorldN;
        }

        // Close-range world-space micro-detail normal (< 45m): crisp snow sastrugi, granite grit & tarmac aggregate
        if (uHasDetailTex > 0.5) {
          float microFade = 1.0 - smoothstep(10.0, 45.0, tCamDist);
          if (microFade > 0.01) {
            float detScale = wSnow > 0.4 ? 1.45 : 2.15;
            vec2 detUv = tXZ * detScale;
            vec2 detN = (textureGrad(uTerrainDetailTex, detUv, dXZdx * detScale, dXZdy * detScale).xy * 2.0 - 1.0) * (0.28 * microFade);
            vec3 microPert = finalWorldN + tTan * detN.x + tBitan * detN.y;
            float mpLen = length(microPert);
            finalWorldN = mpLen > 1e-4 ? microPert / mpLen : finalWorldN;
          }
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
          float sparkleFade = 1.0 - smoothstep(14.0, 62.0, tCamDist);
          if (sparkleFade > 0.01) {
            vec2 spCell = floor(tXZ * 20.0);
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
            totalEmissiveRadiance += vec3(0.88, 0.96, 1.08) * glint * sparkleMask * sunLit * sparkleFade * wSnow * 0.72 * uSparkleGain;
          }
        }
        // Zero-DC glowing magma fissure veins in Starfall Caldera deep crater floor
        if (uBiomeCalderaGlow > 0.5) {
          float calderaRad = length(tXZ);
          float calderaFloor = smoothstep(10.5, 4.2, tY) * smoothstep(235.0, 95.0, calderaRad) * smoothstep(14.0, 26.0, calderaRad);
          if (calderaFloor > 0.002) {
            // 2-octave non-orthogonal domain warp eliminates panoramic periodicity for organic lava veins
            vec2 w1 = vec2(
              sin(tXZ.y * 0.038 + cos(tXZ.x * 0.027 + 0.7) * 1.9),
              cos(tXZ.x * 0.034 - sin(tXZ.y * 0.029 - 0.5) * 1.9)
            ) * 11.5;
            vec2 p1 = tXZ + w1;
            vec2 w2 = vec2(
              sin(p1.y * 0.092 - p1.x * 0.041 + 1.4),
              cos(p1.x * 0.087 + p1.y * 0.047 - 0.9)
            ) * 4.2;
            vec2 mP = (p1 + w2) * 0.072;
            vec2 mQ = vec2(mP.x * 0.82 - mP.y * 0.57, mP.x * 0.57 + mP.y * 0.82) * 1.38 + vec2(2.3, -1.7);
            float veinA = 1.0 - abs(sin(mP.x + sin(mP.y * 0.9) * 0.65));
            float veinB = 1.0 - abs(sin(mQ.x + cos(mQ.y * 1.1) * 0.60));
            float crustMask = smoothstep(0.18, 0.78, 0.5 + 0.5 * sin(p1.x * 0.024 + cos(p1.y * 0.021) * 1.6));
            float crackA = pow(max(0.0001, veinA), 14.0);
            float crackB = pow(max(0.0001, veinB), 18.0) * (0.45 + 0.55 * crustMask);
            float crack = clamp(crackA * 1.05 + crackB * 0.85, 0.0, 1.65);
            float emberHalo = pow(max(0.0001, max(veinA, veinB)), 5.0) * (0.18 + 0.14 * crustMask);
            vec3 magmaCol = vec3(2.55, 0.66, 0.09) * crack + vec3(1.18, 0.24, 0.03) * emberHalo;
            totalEmissiveRadiance += magmaCol * calderaFloor * uBiomeCalderaGlow;
          }
        }`
      );

    if (atmoUniforms) {
      applyAerialPerspectiveFog(shader, atmoUniforms);
    }
  };

  material.onBeforeCompile = applyTerrainShader;
  material.customProgramCacheKey = () =>
    atmoUniforms ? 'starcrest-alpine-terrain-v8-atmo' : 'starcrest-alpine-terrain-v8';

  return {
    material,
    applyTerrainShader,
    setSunDirection: (dir: THREE.Vector3) => {
      sunDirUniform.value.copy(dir).normalize();
    },
    setMapTheme: (map: MapDefinition) => {
      baseZUniform.value = map.baseZ;
      baseFlatRadiusUniform.value = map.baseFlatRadius;
      sunDirUniform.value.set(...map.theme.sunDir).normalize();
      tintSnowUniform.value.set(...map.theme.terrainTintSnow);
      tintRockUniform.value.set(...map.theme.terrainTintRock);
      tintGrassUniform.value.set(...map.theme.terrainTintGrass);
      const isAlpine = map.theme.biome === 'alpine';
      snowWeightUniform.value = isAlpine ? 1.0 : 0.0;
      sparkleGainUniform.value = isAlpine ? 1.0 : 0.0;
      calderaGlowUniform.value = map.theme.biome === 'caldera' ? 1.0 : 0.0;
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
