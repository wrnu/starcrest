import * as THREE from 'three';
import { DEFAULT_MAP, type MapDefinition, type MapVisualTheme } from './maps';

export interface AtmosphereUniforms {
  uAtmoSunDir: { value: THREE.Vector3 };
  uAtmoHorizonColor: { value: THREE.Color };
  uAtmoZenithColor: { value: THREE.Color };
  uAtmoSunScatterColor: { value: THREE.Color };
  uAtmoHeightFalloff: { value: number };
  uAtmoDensity: { value: number };
  uAtmoFadeStart: { value: number };
  uAtmoFadeEnd: { value: number };
  uAtmoBaseY: { value: number };
}

const ATMO_MARKER = '// [starcrest-aerial-perspective-v5]';

export function createAtmosphereUniforms(
  sunDir: THREE.Vector3,
  theme?: MapVisualTheme
): AtmosphereUniforms {
  return {
    uAtmoSunDir: { value: sunDir.clone().normalize() },
    uAtmoHorizonColor: { value: new THREE.Color(theme ? theme.skyHorizonHex : 0xb8cfe6) },
    uAtmoZenithColor: { value: new THREE.Color(theme ? theme.skyTopHex : 0x6f9fd4) },
    uAtmoSunScatterColor: { value: new THREE.Color(theme ? theme.sunColorHex : 0xffe2ba) },
    uAtmoHeightFalloff: { value: 0.018 },
    uAtmoDensity: { value: 0.00042 },
    uAtmoFadeStart: { value: theme ? theme.fogNear : 1250.0 },
    uAtmoFadeEnd: { value: theme ? theme.fogFar : 2450.0 },
    uAtmoBaseY: { value: 6.0 },
  };
}

export function applyThemeToAtmosphereUniforms(
  uniforms: AtmosphereUniforms,
  sunDir: THREE.Vector3,
  theme: MapVisualTheme
): void {
  uniforms.uAtmoSunDir.value.copy(sunDir).normalize();
  uniforms.uAtmoHorizonColor.value.setHex(theme.skyHorizonHex);
  uniforms.uAtmoZenithColor.value.setHex(theme.skyTopHex);
  uniforms.uAtmoSunScatterColor.value.setHex(theme.sunColorHex);
  uniforms.uAtmoFadeStart.value = theme.fogNear;
  uniforms.uAtmoFadeEnd.value = theme.fogFar;
  uniforms.uAtmoDensity.value =
    theme.biome === 'mesa'
      ? 0.00032
      : theme.biome === 'canyon'
        ? 0.00048
        : theme.biome === 'caldera'
          ? 0.00046
          : 0.00042;
}

/**
 * Injects physically motivated height-exponential Rayleigh/Mie aerial perspective fog
 * into any Three.js MeshStandardMaterial / MeshPhysicalMaterial shader.
 * Handles regular meshes, InstancedMesh, and BatchedMesh cleanly, and is strictly
 * NaN/Inf-safe (STARCREST-020 compliant) and idempotent.
 */
export function applyAerialPerspectiveFog(
  shader: THREE.WebGLProgramParametersWithUniforms,
  uniforms: AtmosphereUniforms
): void {
  if (shader.fragmentShader.includes(ATMO_MARKER)) {
    return;
  }

  shader.uniforms.uAtmoSunDir = uniforms.uAtmoSunDir;
  shader.uniforms.uAtmoHorizonColor = uniforms.uAtmoHorizonColor;
  shader.uniforms.uAtmoZenithColor = uniforms.uAtmoZenithColor;
  shader.uniforms.uAtmoSunScatterColor = uniforms.uAtmoSunScatterColor;
  shader.uniforms.uAtmoHeightFalloff = uniforms.uAtmoHeightFalloff;
  shader.uniforms.uAtmoDensity = uniforms.uAtmoDensity;
  shader.uniforms.uAtmoFadeStart = uniforms.uAtmoFadeStart;
  shader.uniforms.uAtmoFadeEnd = uniforms.uAtmoFadeEnd;
  shader.uniforms.uAtmoBaseY = uniforms.uAtmoBaseY;

  if (!shader.vertexShader.includes('varying vec3 vAtmoWorldPos;')) {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vAtmoWorldPos;`
      )
      .replace(
        '#include <project_vertex>',
        `vec4 scAtmoWp = vec4( transformed, 1.0 );
        #ifdef USE_BATCHING
          scAtmoWp = batchingMatrix * scAtmoWp;
        #endif
        #ifdef USE_INSTANCING
          scAtmoWp = instanceMatrix * scAtmoWp;
        #endif
        scAtmoWp = modelMatrix * scAtmoWp;
        vAtmoWorldPos = scAtmoWp.xyz;
        #include <project_vertex>`
      );
  }

  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      ${ATMO_MARKER}
      varying vec3 vAtmoWorldPos;
      uniform vec3 uAtmoSunDir;
      uniform vec3 uAtmoHorizonColor;
      uniform vec3 uAtmoZenithColor;
      uniform vec3 uAtmoSunScatterColor;
      uniform float uAtmoHeightFalloff;
      uniform float uAtmoDensity;
      uniform float uAtmoFadeStart;
      uniform float uAtmoFadeEnd;
      uniform float uAtmoBaseY;`
    )
    .replace(
      '#include <fog_fragment>',
      `#ifdef USE_FOG
        vec3 atmoToFrag = vAtmoWorldPos - cameraPosition;
        float atmoDist = length(atmoToFrag);
        vec3 atmoViewDir = atmoDist > 1e-4 ? atmoToFrag / atmoDist : vec3(0.0, 0.0, -1.0);

        // Height-exponential optical depth (thicker mist in valley floor y < 25m, crisp air on peaks)
        float atmoAvgY = mix(cameraPosition.y, vAtmoWorldPos.y, 0.55);
        float heightScale = clamp(exp(-max(0.0, atmoAvgY - uAtmoBaseY) * uAtmoHeightFalloff), 0.15, 1.0);
        float opticalDepth = clamp(atmoDist * uAtmoDensity * heightScale, 0.0, 12.0);
        float baseFog = 1.0 - exp(-opticalDepth);

        // Smooth horizon-dissolve curve so distant vista skirt melts seamlessly into alps_field_2k.hdr
        float horizonDissolve = smoothstep(uAtmoFadeStart, uAtmoFadeEnd, atmoDist);
        float fogFactor = clamp(max(baseFog, horizonDissolve), 0.0, 1.0);

        // Rayleigh horizon-to-zenith scatter + Mie forward sun-aligned warm scattering
        float elevT = clamp(atmoViewDir.y * 2.1 + 0.08, 0.0, 1.0);
        vec3 scatterBase = mix(uAtmoHorizonColor, uAtmoZenithColor, elevT * 0.46);
        float sunDot = clamp(dot(atmoViewDir, uAtmoSunDir), 0.0, 1.0);
        float sunAmt = sunDot <= 0.0001 ? 0.0 : pow(max(0.0001, sunDot), 6.0);
        vec3 fogCol = mix(scatterBase, uAtmoSunScatterColor, sunAmt * 0.42);

        gl_FragColor.rgb = mix(gl_FragColor.rgb, fogCol, fogFactor);
      #endif`
    );
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2D(ix: number, iz: number): number {
  const s = Math.sin(ix * 127.1 + iz * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);

  const a = hash2D(ix, iz);
  const b = hash2D(ix + 1, iz);
  const c = hash2D(ix, iz + 1);
  const d = hash2D(ix + 1, iz + 1);

  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

/**
 * 5-octave domain-warped ridged multifractal alpine relief for realistic jagged
 * granite massifs and broad glacial valleys (zero uniform spiky cones).
 */
function sampleAlpineRidgedFbm(x: number, z: number): number {
  const warpX = (valueNoise2D(x * 0.0014 + 3.1, z * 0.0014 - 1.7) - 0.5) * 260;
  const warpZ = (valueNoise2D(x * 0.0014 - 5.4, z * 0.0014 + 4.2) - 0.5) * 260;
  let px = (x + warpX) * 0.0021;
  let pz = (z + warpZ) * 0.0021;

  let sum = 0;
  let amp = 0.52;
  let weight = 1.0;

  for (let oct = 0; oct < 5; oct++) {
    const n = valueNoise2D(px, pz) * 2 - 1;
    let ridge = 1.0 - Math.abs(n);
    ridge = ridge * ridge * weight;
    weight = Math.max(0.25, Math.min(1.0, ridge * 1.65));
    sum += ridge * amp;

    // Slight domain rotation per octave prevents axis-aligned ridges
    const nx = px * 1.68 - pz * 1.18 + 11.7;
    const nz = px * 1.18 + pz * 1.68 - 7.3;
    px = nx;
    pz = nz;
    amp *= 0.48;
  }

  return Math.max(0, Math.min(1.35, sum));
}

export interface SeamlessAlpineVistaConfig {
  halfSize?: number;
  sideSegments?: number;
  rings?: number;
  outerRadius?: number;
}

/**
 * Pure testable geometry builder for the watertight surrounding Alpine Vista Skirt.
 *
 * - Ring 0 stitches EXACT vertex-for-vertex onto MistfallTerrain's 256-segment square
 *   perimeter (x, z in [-350, +350], y = getHeight(x, z), normal = getNormal(x, z)):
 *   0.000m gap, 0.000m seam, zero z-fighting along all 4 sides and all 4 corners.
 * - Rings 1..28 smoothly morph from the square boundary to circular outerRadius = 1550m,
 *   sculpting 5-octave domain-warped ridged multifractal alpine massifs (110m-330m tall),
 *   and descending behind the peak crest to y = -45m at the horizon drop skirt so players
 *   jetpacking at y = 120m never see underneath the world.
 */
export function buildSeamlessAlpineVistaGeometry(
  cfg: SeamlessAlpineVistaConfig = {},
  map: MapDefinition = DEFAULT_MAP
): THREE.BufferGeometry {
  const half = cfg.halfSize ?? map.halfSize;
  const size = half * 2;
  const sideSegs = cfg.sideSegments ?? map.terrainSegments;
  const rings = cfg.rings ?? 28;
  const outerR = cfg.outerRadius ?? 2600;

  const perimSegs = sideSegs * 4;
  const stride = perimSegs + 1;
  const vertCount = (rings + 1) * stride;

  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices: number[] = [];

  // Exact square perimeter vertices matching PlaneGeometry(MAP.SIZE, MAP.SIZE, 256, 256)
  // Clockwise viewed from +Y: North (+X) -> East (+Z) -> South (-X) -> West (-Z)
  const perimX = new Float64Array(stride);
  const perimZ = new Float64Array(stride);
  const perimY = new Float64Array(stride);
  const perimR = new Float64Array(stride);
  const perimCos = new Float64Array(stride);
  const perimSin = new Float64Array(stride);

  for (let s = 0; s <= perimSegs; s++) {
    const wrapped = s % perimSegs;
    const edge = Math.floor(wrapped / sideSegs);
    const k = wrapped - edge * sideSegs;
    const t = k / sideSegs;

    let sx: number;
    let sz: number;
    if (edge === 0) {
      sx = -half + t * size;
      sz = -half;
    } else if (edge === 1) {
      sx = half;
      sz = -half + t * size;
    } else if (edge === 2) {
      sx = half - t * size;
      sz = half;
    } else {
      sx = -half;
      sz = half - t * size;
    }

    perimX[s] = sx;
    perimZ[s] = sz;
    perimY[s] = map.getHeight(sx, sz);
    const sqR = Math.hypot(sx, sz);
    perimR[s] = sqR;
    perimCos[s] = sx / sqR;
    perimSin[s] = sz / sqR;
  }

  let ptr = 0;
  for (let r = 0; r <= rings; r++) {
    const rt = r / rings;
    // Non-linear radial spacing: tighter rings near the playable boundary for crisp stitching
    const distT = rt * rt * 0.45 + rt * 0.55;
    const morph = smoothstep(0.0, 0.55, rt);

    // Mountain massif relief envelope: rises softly from rt > 0.04, peaks across mid-far vista,
    // and drops cleanly into below-horizon skirt past rt > 0.88
    const riseEnv = Math.pow(smoothstep(0.02, 0.45, rt), 1.35);
    const farCrestTaper = 1.0 - smoothstep(0.76, 0.91, rt);
    const reliefEnv = riseEnv * farCrestTaper;
    const dropSkirt = smoothstep(0.88, 1.0, rt);

    for (let s = 0; s <= perimSegs; s++) {
      let x: number;
      let z: number;
      let y: number;

      if (r === 0) {
        x = perimX[s];
        z = perimZ[s];
        y = perimY[s];
      } else {
        const sqR = perimR[s];
        const rLinear = sqR + (outerR - sqR) * distT;
        const rUniform = half + (outerR - half) * distT;
        const rBlended = rLinear * (1 - morph) + Math.max(sqR, rUniform) * morph;
        const rFinal = Math.min(outerR, Math.max(sqR + rt * 10, rBlended));

        x = perimCos[s] * rFinal;
        z = perimSin[s] * rFinal;

        const edgeY = perimY[s];
        // Broad asymmetric glacial valleys & massif height variation around the compass
        const theta = Math.atan2(z, x);
        const massifBand =
          0.72 +
          0.34 * Math.sin(theta * 3.0 + 0.55) +
          0.22 * Math.cos(theta * 5.0 - 1.15);
        const ridged = sampleAlpineRidgedFbm(x, z);
        const mountainHeight = (115 + ridged * 225) * massifBand;

        // Gentle continuation of outer bowl slope near the boundary before massifs rise
        const foothillsBase = edgeY * (1 - smoothstep(0.0, 0.32, rt)) + 16.0 * smoothstep(0.0, 0.32, rt);
        const rawY = foothillsBase + reliefEnv * mountainHeight;
        y = rawY * (1 - dropSkirt) + -45.0 * dropSkirt;
      }

      positions[ptr * 3] = x;
      positions[ptr * 3 + 1] = y;
      positions[ptr * 3 + 2] = z;

      uvs[ptr * 2] = x / size + 0.5;
      uvs[ptr * 2 + 1] = z / size + 0.5;
      ptr++;
    }
  }

  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < perimSegs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      // (b - a) x (c - a) points +Y (upward) along clockwise perimeter
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Stitch ring-0 vertex normals to exact MistfallTerrain getNormal(x, z) so there is zero lighting crease at +-350m
  const normAttr = geo.attributes.normal as THREE.BufferAttribute;
  for (let s = 0; s <= perimSegs; s++) {
    const n = map.getNormal(perimX[s], perimZ[s]);
    normAttr.setXYZ(s, n.x, n.y, n.z);
  }
  normAttr.needsUpdate = true;
  geo.computeBoundingSphere();
  geo.computeBoundingBox();

  return geo;
}
