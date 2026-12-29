import * as THREE from 'three';

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2D(ix, iy);
  const b = hash2D(ix + 1, iy);
  const c = hash2D(ix, iy + 1);
  const d = hash2D(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2D(x: number, y: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise2D(x * freq, y * freq) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return sum;
}

export const VFX_ATLAS_GRID = 4;
export const VFX_ATLAS_CELLS = 16;

/**
 * Generates a deterministic 1024x1024 4x4 (16-cell) Hollywood VFX sprite atlas (STARCREST-028):
 *   Cell 0:      Radial incandescent core flash
 *   Cell 1:      Horizontal cinematic anamorphic lens flare streak
 *   Cells 2..5:  4 distinct high-contrast multi-octave FBM billowing smoke / snow-cloud puffs
 *   Cells 6..9:  4 distinct roaring flame-tongue & plasma-arc fire puffs
 *   Cells 10..11: Velocity-stretched incandescent spark needle & blazing tracer streak
 *   Cells 12..13: Multi-fin jagged star muzzle flash & plasma rail-arc bolt
 *   Cells 14..15: Jagged tumbling shrapnel/rock debris silhouette & electric Voronoi shock spark
 */
export function createVfxAtlasTexture(): THREE.CanvasTexture {
  const size = 1024;
  const cellPx = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  const img = ctx.createImageData(size, size);
  const data = img.data;

  const setCellPixel = (cell: number, cx: number, cy: number, lum: number, alpha: number) => {
    const col = cell % 4;
    const row = Math.floor(cell / 4);
    const px = col * cellPx + cx;
    const py = row * cellPx + cy;
    const idx = (py * size + px) * 4;
    const c = Math.max(0, Math.min(255, Math.round(lum * 255)));
    const a = Math.max(0, Math.min(255, Math.round(alpha * 255)));
    data[idx] = c;
    data[idx + 1] = c;
    data[idx + 2] = c;
    data[idx + 3] = a;
  };

  for (let y = 0; y < cellPx; y++) {
    const ny = (y / (cellPx - 1)) * 2 - 1;
    for (let x = 0; x < cellPx; x++) {
      const nx = (x / (cellPx - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);
      const ang = Math.atan2(ny, nx);

      // Cell 0: Radial incandescent core flash
      {
        const fall = Math.max(0, 1 - r);
        const a = Math.pow(fall, 2.0);
        const lum = 0.72 + 0.28 * Math.pow(fall, 3.6);
        setCellPixel(0, x, y, lum, a);
      }

      // Cell 1: Horizontal cinematic anamorphic lens flare streak
      {
        const sx = Math.max(0, 1 - Math.abs(nx) * 1.02);
        const sy = Math.exp(-ny * ny * 38.0);
        const core = Math.exp(-r * r * 14.0);
        const a = Math.min(1, Math.pow(sx, 1.7) * sy * 0.95 + core * 0.85);
        const lum = Math.min(1, 0.72 + core * 0.28);
        setCellPixel(1, x, y, lum, a);
      }

      // Cells 2..5: 4 varied billowing FBM smoke / snow puffs (eliminates clone-stamp look!)
      for (let v = 0; v < 4; v++) {
        const ox = 3.7 + v * 9.3;
        const oy = 1.9 + v * 6.7;
        const n1 = fbm2D(nx * (2.6 + v * 0.25) + ox, ny * (2.6 + v * 0.25) + oy, 4);
        const n2 = fbm2D(nx * 5.8 + oy, ny * 5.8 + ox, 3);
        const lobe = 0.82 + 0.14 * Math.sin(ang * (3 + (v % 3)) + v * 1.7);
        const radial = Math.max(0, 1 - (r / lobe) * (0.84 + n1 * 0.36));
        const a = Math.pow(radial, 1.38) * (0.55 + 0.45 * n1);
        const lum = 0.56 + 0.32 * n1 + 0.12 * n2;
        setCellPixel(2 + v, x, y, lum, a);
      }

      // Cells 6..9: 4 roaring flame-tongue & plasma-arc fire puffs
      for (let v = 0; v < 4; v++) {
        const ox = 11.4 + v * 7.9;
        const oy = 5.2 + v * 8.1;
        const n1 = fbm2D(nx * 3.8 + ox, ny * 3.8 + oy, 4);
        const n2 = fbm2D(nx * 8.4 + oy, ny * 8.4 + ox, 3);
        const tongue = 0.84 + 0.22 * Math.sin(ang * (4 + v) + n1 * 4.5);
        const radial = Math.max(0, 1 - (r / tongue) * (0.76 + n1 * 0.42));
        const a = Math.pow(radial, 1.25) * (0.42 + 0.58 * n2);
        const lum = Math.min(1, 0.42 + 0.72 * radial * n2 + 0.35 * Math.pow(Math.max(0, 1 - r), 2.8));
        setCellPixel(6 + v, x, y, lum, a);
      }

      // Cell 10: Velocity-stretched incandescent spark needle (along local Y)
      {
        const dx = Math.abs(nx) * 3.8;
        const dy = Math.abs(ny);
        const core = Math.max(0, 1 - Math.hypot(dx, dy * 1.02));
        const a = Math.pow(core, 1.55);
        const lum = 0.80 + 0.20 * Math.pow(core, 2.5);
        setCellPixel(10, x, y, lum, a);
      }

      // Cell 11: Blazing tracer streak with hot tip
      {
        const dx = Math.abs(nx) * 5.2;
        const dy = Math.abs(ny + 0.15) * 0.92;
        const core = Math.max(0, 1 - Math.hypot(dx, dy));
        const a = Math.pow(core, 1.35);
        const lum = Math.min(1, 0.76 + 0.24 * Math.max(0, 1 - Math.hypot(nx * 3.0, (ny - 0.35) * 2.0)));
        setCellPixel(11, x, y, lum, a);
      }

      // Cell 12: Multi-fin jagged star muzzle flash
      {
        const spikes = Math.pow(Math.abs(Math.cos(ang * 4.0)), 3.2) * 0.58 + Math.pow(Math.abs(Math.sin(ang * 2.0 + 0.4)), 2.4) * 0.36;
        const jitter = fbm2D(nx * 6.0 + 2.2, ny * 6.0 + 9.1, 3) * 0.22;
        const starR = 0.28 + spikes * 0.65 + jitter;
        const fall = Math.max(0, 1 - r / Math.max(0.15, starR));
        const core = Math.exp(-r * r * 12.0);
        const a = Math.min(1, Math.pow(fall, 1.35) * 0.92 + core);
        const lum = Math.min(1, 0.65 + core * 0.35);
        setCellPixel(12, x, y, lum, a);
      }

      // Cell 13: Plasma rail-arc lightning bolt
      {
        const n = fbm2D(nx * 5.5 + 1.4, ny * 5.5 + 3.2, 4) - 0.5;
        const boltDist = Math.abs(nx + n * 0.55);
        const endFade = Math.max(0, 1 - Math.abs(ny) * 1.04);
        const bolt = Math.exp(-boltDist * boltDist * 65.0) * Math.pow(endFade, 0.65);
        const glow = Math.exp(-boltDist * boltDist * 9.0) * 0.45 * endFade;
        setCellPixel(13, x, y, Math.min(1, 0.7 + bolt * 0.3), Math.min(1, bolt + glow));
      }

      // Cell 14: Jagged tumbling shrapnel / rock debris chunk silhouette
      {
        const poly = 0.54 + 0.18 * Math.cos(ang * 5.0 + 0.9) + 0.14 * Math.sin(ang * 3.0 - 0.4);
        const edge = poly - r;
        const a = edge > 0 ? Math.min(1, edge * 14.0) : 0;
        const shade = 0.35 + 0.45 * fbm2D(nx * 5.0 + 4.1, ny * 5.0 + 7.2, 3);
        setCellPixel(14, x, y, shade, a);
      }

      // Cell 15: Crackling electric Voronoi-like shock spark
      {
        const n = fbm2D(nx * 7.5 + 8.3, ny * 7.5 + 2.7, 4);
        const ridge = Math.pow(Math.max(0, 1 - Math.abs(n * 2 - 1)), 3.0);
        const radial = Math.max(0, 1 - r);
        const a = Math.min(1, ridge * radial * 1.4 + Math.exp(-r * r * 16.0) * 0.7);
        setCellPixel(15, x, y, 0.85 + 0.15 * ridge, a);
      }
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates a 256x256 blast scorch crater decal texture:
 *   R = soot density, G = radial fracture crack mask (for glowing cooling embers!), B = rim dust, A = coverage
 */
export function createScorchDecalTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);
      const ang = Math.atan2(ny, nx);
      const rayNoise = fbm2D(Math.cos(ang) * 2.8 + 3.1, Math.sin(ang) * 2.8 + 8.4, 3);
      const grain = fbm2D(nx * 6.0 + 1.2, ny * 6.0 + 6.7, 4);
      const radial = Math.max(0, 1 - r * (0.84 + rayNoise * 0.42));
      const soot = Math.pow(radial, 1.55) * (0.62 + 0.38 * grain);

      // Sharp glowing magma/ionized fracture veins radiating from center
      const crackNoise = fbm2D(nx * 9.5 + 4.4, ny * 9.5 + 2.1, 4);
      const crackRidge = Math.pow(Math.max(0, 1 - Math.abs(crackNoise * 2.0 - 1.0)), 4.2);
      const centerGlow = Math.pow(Math.max(0, 1 - r * 1.35), 2.2);
      const crackMask = Math.min(1, (crackRidge * 0.92 + centerGlow * 0.48) * Math.max(0, 1 - r * 1.08));

      const rim = Math.exp(-Math.pow((r - 0.50) * 5.8, 2)) * 0.32 * grain;
      const idx = (y * size + x) * 4;
      data[idx] = Math.max(0, Math.min(255, Math.round(soot * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round(crackMask * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round(rim * 255)));
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(Math.min(1, soot * 1.18 + crackMask * 0.25) * 238)));
    }
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * GPU-instanced billboard / velocity-stretched particle ShaderMaterial (4x4 atlas).
 */
export function createGpuParticleMaterial(
  atlas: THREE.Texture,
  additive: boolean
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlas },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aCenter;
      attribute vec3 aVel;
      attribute vec4 aColor;
      attribute vec4 aParams; // x: size, y: rot, z: cellIndex (0..15), w: stretch

      varying vec2 vUv;
      varying vec4 vColor;

      void main() {
        float size = aParams.x;
        if (size <= 0.0001 || aColor.a <= 0.001) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          vUv = vec2(0.0);
          vColor = vec4(0.0);
          return;
        }

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 camFwd   = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);

        vec3 worldPos;
        float stretch = aParams.w;
        if (stretch > 0.01 && dot(aVel, aVel) > 0.04) {
          vec3 velDir = normalize(aVel);
          vec3 side = cross(camFwd, velDir);
          float sideLen = length(side);
          side = sideLen > 0.001 ? side / sideLen : camRight;
          float speedLen = min(5.4, length(aVel) * 0.068 * stretch);
          worldPos = aCenter
            + side * (position.x * size * 0.55)
            + velDir * (position.y * size * (0.9 + speedLen));
        } else {
          float c = cos(aParams.y);
          float s = sin(aParams.y);
          vec2 rp = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
          worldPos = aCenter + (camRight * rp.x + camUp * rp.y) * size;
        }

        float cell = clamp(floor(aParams.z + 0.5), 0.0, 15.0);
        float col = mod(cell, 4.0);
        float row = floor(cell * 0.25);
        vec2 uvBase = vec2(col * 0.25, (3.0 - row) * 0.25);
        vUv = uvBase + uv * 0.25;
        vColor = aColor;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      varying vec2 vUv;
      varying vec4 vColor;

      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        float alpha = tex.a * vColor.a;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(tex.rgb * vColor.rgb, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    toneMapped: false,
  });
}

/**
 * Hollywood Volumetric 3D Simplex-FBM Blackbody Pyroclastic Fireball Shader (STARCREST-028).
 * Replaces the hollow soap-bubble Fresnel dome with opaque rolling fire-inside-soot clouds:
 *   uMode < 0.5 (Grenade): 5500K white-gold -> 2600K orange -> 1200K crimson -> opaque charcoal soot
 *   uMode >= 0.5 (Discus): Blinding electric white-cyan core laced with Voronoi plasma arcs -> ionized storm vapor
 * Strictly NaN/Inf-safe (STARCREST-020 compliant).
 */
export function createPyroFireballMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uProgress: { value: 0 },
      uSeed: { value: 0 },
      uMode: { value: 0 }, // 0 = Grenade blackbody fire, 1 = Discus plasma-arc detonation
      uDispScale: { value: 0.30 },
    },
    vertexShader: /* glsl */ `
      uniform float uProgress;
      uniform float uSeed;
      uniform float uDispScale;

      varying vec3 vNormalW;
      varying vec3 vViewDirW;
      varying vec3 vNoisePos;
      varying float vDisp;

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      float noise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
        float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
        float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
        float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
        float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
        float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
        float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
        float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
        float nx00 = mix(n000, n100, f.x);
        float nx10 = mix(n010, n110, f.x);
        float nx01 = mix(n001, n101, f.x);
        float nx11 = mix(n011, n111, f.x);
        float nxy0 = mix(nx00, nx10, f.y);
        float nxy1 = mix(nx01, nx11, f.y);
        return mix(nxy0, nxy1, f.z);
      }

      float fbm3(vec3 p) {
        float v = 0.0;
        float a = 0.5;
        for (int i = 0; i < 3; i++) {
          v += a * noise3(p);
          p = p * 2.05 + vec3(1.7, 9.2, 4.3);
          a *= 0.5;
        }
        return v;
      }

      void main() {
        vec3 flow = vec3(uSeed * 2.3, -uProgress * 2.8, uSeed * 1.7);
        vec3 sampleP = position * 2.15 + flow;
        float f = fbm3(sampleP);
        // Cauliflower pyroclastic lobe billow
        float billow = (f - 0.35) * uDispScale * (0.65 + uProgress * 0.75);
        vec3 displaced = position + normal * billow;
        displaced.y += uProgress * 0.22;

        vNoisePos = position * 2.6 + flow * 1.2;
        vDisp = f;

        vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
        vec3 rawN = mat3(modelMatrix) * normal;
        float rawNLen = length(rawN);
        vNormalW = rawNLen > 1e-4 ? rawN / rawNLen : vec3(0.0, 1.0, 0.0);
        vec3 toCam = cameraPosition - worldPos.xyz;
        float toCamLen = length(toCam);
        vViewDirW = toCamLen > 1e-4 ? toCam / toCamLen : vec3(0.0, 1.0, 0.0);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uProgress;
      uniform float uSeed;
      uniform float uMode;

      varying vec3 vNormalW;
      varying vec3 vViewDirW;
      varying vec3 vNoisePos;
      varying float vDisp;

      float hash31(vec3 p) {
        p = fract(p * 0.1031);
        p += dot(p, p.yzx + 33.33);
        return fract((p.x + p.y) * p.z);
      }

      float noise3(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);
        float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
        float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
        float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
        float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
        float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
        float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
        float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
        float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
        float nx00 = mix(n000, n100, f.x);
        float nx10 = mix(n010, n110, f.x);
        float nx01 = mix(n001, n101, f.x);
        float nx11 = mix(n011, n111, f.x);
        float nxy0 = mix(nx00, nx10, f.y);
        float nxy1 = mix(nx01, nx11, f.y);
        return mix(nxy0, nxy1, f.z);
      }

      float fbm3(vec3 p) {
        float v = 0.62 * noise3(p);
        v += 0.38 * noise3(p * 2.12 + vec3(3.1, 7.4, 2.9));
        return v;
      }

      void main() {
        float t = clamp(uProgress, 0.0, 1.0);
        float nLen = length(vNormalW);
        vec3 nW = nLen > 1e-4 ? vNormalW / nLen : vec3(0.0, 1.0, 0.0);
        float vLen = length(vViewDirW);
        vec3 vW = vLen > 1e-4 ? vViewDirW / vLen : vec3(0.0, 1.0, 0.0);
        float ndv = clamp(abs(dot(nW, vW)), 0.0, 1.0);

        float turb = fbm3(vNoisePos * 1.45 + vec3(0.0, -t * 1.8, uSeed));
        float fine = noise3(vNoisePos * 3.6 - vec3(t * 2.2, 0.0, uSeed * 1.3));

        // Animated FBM erosion dissolve at end of life
        float erodeThresh = smoothstep(0.42, 0.98, t) * 0.88;
        float alpha = smoothstep(erodeThresh, erodeThresh + 0.24, turb * 0.72 + fine * 0.28);
        // Soft silhouette feather so fireball lobes blend organically with smoke sprites
        alpha *= smoothstep(0.04, 0.34, ndv);
        alpha *= (1.0 - smoothstep(0.84, 1.0, t));
        if (alpha < 0.02) discard;

        // Dramatic Hollywood pyroclastic heat gradient:
        // Outer raised cauliflower puffs (high vDisp / turb) cool rapidly into dense dark charcoal soot,
        // while deep turbulent crevices & early core burn roaring orange-gold!
        float timeCool = 1.0 - smoothstep(0.02, 0.74, t);
        float outerCrust = smoothstep(0.32, 0.72, vDisp * 0.55 + turb * 0.45);
        float deepCrevice = 1.0 - outerCrust;
        float heat = clamp(
          timeCool * 0.52 + deepCrevice * 0.62 + (fine - 0.52) * 0.44 - (1.0 - ndv) * 0.34,
          0.0,
          1.0
        );

        vec3 col;
        if (uMode < 0.5) {
          // Physical blackbody ramp: opaque charcoal soot -> deep magma crimson -> fiery orange -> 5500K white-gold core
          vec3 soot    = vec3(0.055, 0.052, 0.055);
          vec3 crimson = vec3(1.15, 0.14, 0.02);
          vec3 orange  = vec3(2.95, 0.78, 0.08);
          vec3 whiteG  = vec3(4.10, 2.95, 1.35);

          if (heat < 0.34) {
            col = mix(soot, crimson, smoothstep(0.14, 0.34, heat));
          } else if (heat < 0.64) {
            col = mix(crimson, orange, smoothstep(0.34, 0.64, heat));
          } else if (heat < 0.86) {
            col = mix(orange, whiteG, smoothstep(0.64, 0.86, heat));
          } else {
            col = whiteG * (1.0 + (heat - 0.86) * 0.9);
          }
          // Warm interior fire bounce on dark rolling smoke folds
          col += vec3(0.24, 0.07, 0.015) * timeCool * pow(max(0.0001, 1.0 - ndv), 2.2) * outerCrust;
        } else {
          // Arc Discus Plasma-Arc Detonation: dark ionized storm cloud laced with electric cyan/violet Voronoi lightning!
          float plasmaHeat = clamp(heat - 0.14, 0.0, 1.0);
          float arcRidge = pow(max(0.0001, 1.0 - abs(fine * 2.0 - 1.0)), 4.6);
          float arcRidge2 = pow(max(0.0001, 1.0 - abs(turb * 2.0 - 1.0)), 3.8);
          vec3 stormVapor = vec3(0.045, 0.075, 0.13);
          vec3 violetArc  = vec3(0.55, 0.28, 2.10);
          vec3 cyanPlasma = vec3(0.25, 2.35, 3.25);
          vec3 whiteCore  = vec3(1.85, 3.45, 4.20);

          if (plasmaHeat < 0.34) {
            col = mix(stormVapor, violetArc, smoothstep(0.12, 0.34, plasmaHeat));
          } else if (plasmaHeat < 0.68) {
            col = mix(violetArc, cyanPlasma, smoothstep(0.34, 0.68, plasmaHeat));
          } else {
            col = mix(cyanPlasma, whiteCore, smoothstep(0.68, 0.96, plasmaHeat));
          }
          col += vec3(0.65, 2.9, 4.1) * (arcRidge * 1.45 + arcRidge2 * 0.75) * (1.0 - t * 0.55);
        }

        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
    toneMapped: false,
  });
}

/**
 * Instanced Cooling-Ember Scorch Crater Decal Shader (STARCREST-028).
 * Reads per-instance attribute aDecalMeta: x = emberHeat (0..1), y = mode (0=fire, 1=plasma), z = opacity.
 */
export function createScorchDecalMaterial(scorchTex: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uScorchMap: { value: scorchTex },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aDecalMeta; // x: emberHeat (0..1), y: mode (0=fire, 1=plasma), z: opacity
      varying vec2 vUv;
      varying vec3 vMeta;

      void main() {
        vUv = uv;
        vMeta = aDecalMeta;
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uScorchMap;
      varying vec2 vUv;
      varying vec3 vMeta;

      void main() {
        vec4 s = texture2D(uScorchMap, vUv);
        float alpha = s.a * vMeta.z;
        if (alpha < 0.01) discard;

        // Dark radial soot base (never blooms)
        vec3 baseCol = vec3(0.045, 0.045, 0.052) + vec3(0.08, 0.08, 0.085) * s.b;

        // Glowing cooling-ember cracks (molten orange for Grenade, ionized cyan for Discus)
        float heat = clamp(vMeta.x, 0.0, 1.0);
        float crack = pow(max(0.0001, s.g), 1.35) * heat;
        vec3 emberFire = mix(vec3(1.3, 0.22, 0.03), vec3(3.2, 1.35, 0.25), heat);
        vec3 emberPlasma = mix(vec3(0.15, 0.75, 1.4), vec3(0.65, 2.4, 3.2), heat);
        vec3 emberCol = mix(emberFire, emberPlasma, step(0.5, vMeta.y));

        vec3 finalCol = baseCol + emberCol * crack * 1.45;
        gl_FragColor = vec4(finalCol, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Supersonic double-edged Mach shockwave ring shader.
 */
export function createShockwaveRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(1.6, 2.8, 3.4) },
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uProgress;
      uniform float uOpacity;
      varying vec2 vUv;

      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float outerEdge = mix(0.42, 0.94, uProgress);
        float primary = smoothstep(outerEdge - 0.14, outerEdge - 0.02, r) * (1.0 - smoothstep(outerEdge + 0.01, outerEdge + 0.07, r));
        float secondary = smoothstep(outerEdge - 0.30, outerEdge - 0.22, r) * (1.0 - smoothstep(outerEdge - 0.18, outerEdge - 0.12, r)) * 0.52;
        float band = primary + secondary;
        float alpha = band * uOpacity * pow(max(0.0001, 1.0 - uProgress), 1.15);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor * (1.0 + (1.0 - uProgress) * 0.75), alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Crisp 3D crossed-plane jagged star muzzle flash shader for viewmodel-space & 3rd-person weapons fire.
 */
export function createMuzzleStarMaterial(colorHex: number): THREE.ShaderMaterial {
  const c = new THREE.Color(colorHex);
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(c.r * 3.4, c.g * 3.4, c.b * 3.4) },
      uCoreColor: { value: new THREE.Color(3.6, 3.5, 3.2) },
      uIntensity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform vec3 uCoreColor;
      uniform float uIntensity;
      varying vec2 vUv;

      void main() {
        if (uIntensity <= 0.01) discard;
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float ang = r > 1e-4 ? atan(p.y, p.x) : 0.0;
        float spikes = pow(max(0.0001, abs(cos(ang * 4.0))), 3.0) * 0.55
                     + pow(max(0.0001, abs(sin(ang * 2.0))), 2.2) * 0.35;
        float starR = 0.24 + spikes * 0.72;
        float mask = clamp(1.0 - r / max(0.12, starR), 0.0, 1.0);
        float core = exp(-r * r * 14.0);
        float alpha = (pow(max(0.0001, mask), 1.45) * 0.85 + core) * uIntensity;
        if (alpha < 0.015) discard;
        vec3 col = mix(uColor, uCoreColor, clamp(core * 1.15, 0.0, 1.0));
        gl_FragColor = vec4(col * uIntensity, clamp(alpha, 0.0, 1.0));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Animated scrolling plasma jetpack exhaust cone shader (HDR cyan-white core).
 */
export function createJetpackFlameMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 1.0 },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uIntensity;
      varying vec2 vUv;

      void main() {
        float axial = clamp(vUv.y, 0.0, 1.0);
        if (axial <= 0.001) discard;
        float scroll = sin(axial * 18.0 + uTime * 34.0) * 0.5 + 0.5;
        float shimmer = sin(vUv.x * 12.566 + uTime * 22.0) * 0.15 + 0.85;
        float core = pow(max(0.0001, axial), 1.35);
        vec3 outerCol = vec3(0.28, 1.45, 2.55);
        vec3 innerCol = vec3(1.65, 2.65, 3.10);
        vec3 col = mix(outerCol, innerCol, smoothstep(0.45, 0.95, axial) * (0.7 + 0.3 * scroll));
        float alpha = core * shimmer * (0.65 + 0.35 * scroll) * uIntensity;
        if (alpha < 0.02) discard;
        gl_FragColor = vec4(col * uIntensity, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    toneMapped: false,
  });
}

/**
 * Dynamic camera-facing projectile ribbon trail shader.
 */
export function createRibbonMaterial(additive: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      attribute vec4 aColor;
      varying vec4 vColor;
      varying float vCross;
      void main() {
        vColor = aColor;
        vCross = uv.y;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec4 vColor;
      varying float vCross;
      void main() {
        float edge = clamp(1.0 - abs(vCross * 2.0 - 1.0), 0.0, 1.0);
        if (edge <= 0.001) discard;
        float soft = pow(max(0.0001, edge), 1.45);
        float alpha = vColor.a * soft;
        if (alpha < 0.008) discard;
        gl_FragColor = vec4(vColor.rgb, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    toneMapped: false,
  });
}

/**
 * World-wrapping GPU alpine snowfall ShaderMaterial (zero CPU per-flake loop).
 */
export function createSnowfallMaterial(atlas: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uAtlas: { value: atlas },
      uCameraPos: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uBoxSize: { value: new THREE.Vector3(60, 30, 60) },
      uOpacity: { value: 0.62 },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aSeedPos;
      attribute vec3 aParams; // x: size, y: fallSpeed, z: phase

      uniform vec3 uCameraPos;
      uniform float uTime;
      uniform vec3 uBoxSize;
      uniform float uOpacity;

      varying vec2 vUv;
      varying float vAlpha;

      void main() {
        vec3 halfBox = uBoxSize * 0.5;
        vec3 drift = vec3(
          uTime * 2.8 + sin(uTime * 0.75 + aParams.z) * 1.6,
          -uTime * aParams.y,
          uTime * 1.4 + cos(uTime * 0.65 + aParams.z * 1.3) * 1.4
        );
        vec3 rel = mod(aSeedPos + drift - uCameraPos + halfBox, uBoxSize) - halfBox;
        vec3 center = uCameraPos + rel;

        float dist = length(rel);
        float edgeFade = (1.0 - smoothstep(halfBox.x * 0.65, halfBox.x, abs(rel.x)))
                       * (1.0 - smoothstep(halfBox.z * 0.65, halfBox.z, abs(rel.z)))
                       * (1.0 - smoothstep(halfBox.y * 0.60, halfBox.y, abs(rel.y)))
                       * smoothstep(1.2, 3.8, dist);

        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp    = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        vec3 worldPos = center + (camRight * position.x + camUp * position.y) * aParams.x;

        // Cell 0 in 4x4 atlas = top-left (u: 0..0.25, v: 0.75..1.0)
        vUv = vec2(0.0, 0.75) + uv * 0.25;
        vAlpha = edgeFade * uOpacity;

        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uAtlas;
      varying vec2 vUv;
      varying float vAlpha;

      void main() {
        vec4 tex = texture2D(uAtlas, vUv);
        float a = tex.a * vAlpha;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vec3(0.84, 0.88, 0.92), a);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    toneMapped: false,
  });
}

/**
 * Generates a procedural 128x128 twin-rail ski-boot carve decal texture (0 disk bytes).
 *   R = groove depth/shade, G = subtle raised outer berm highlight, A = coverage
 */
export function createSkiTrackTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
  }

  const img = ctx.createImageData(size, size);
  const data = img.data;
  for (let y = 0; y < size; y++) {
    const ny = (y / (size - 1)) * 2 - 1;
    const lenMask = Math.max(0, 1 - Math.pow(Math.abs(ny), 2.6));
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const railL = Math.exp(-Math.pow((nx + 0.42) / 0.14, 2));
      const railR = Math.exp(-Math.pow((nx - 0.42) / 0.14, 2));
      const groove = Math.min(1, railL + railR);

      const rimL = Math.exp(-Math.pow((nx + 0.62) / 0.10, 2)) + Math.exp(-Math.pow((nx + 0.22) / 0.09, 2));
      const rimR = Math.exp(-Math.pow((nx - 0.62) / 0.10, 2)) + Math.exp(-Math.pow((nx - 0.22) / 0.09, 2));
      const rim = Math.min(1, (rimL + rimR) * 0.55);

      const grain = 0.84 + 0.16 * fbm2D(nx * 6.5 + 2.1, ny * 9.5 + 4.3, 2);
      const alpha = Math.min(1, (groove * 0.88 + rim * 0.34) * lenMask * grain);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round(groove * 255);
      data[idx + 1] = Math.round(rim * 255);
      data[idx + 2] = 0;
      data[idx + 3] = Math.round(alpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Single-DC Biome-Tinted Instanced Terrain Ski Carve Track Shader (STARCREST-113).
 * Reads per-instance attribute aTrackMeta: x = ageNorm (0..1), y = alphaScale, z = biomeIdx (0..3).
 */
export function createSkiTrackMaterial(trackTex: THREE.Texture): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTrackMap: { value: trackTex },
    },
    vertexShader: /* glsl */ `
      attribute vec3 aTrackMeta;
      varying vec2 vUv;
      varying vec3 vMeta;

      void main() {
        vUv = uv;
        vMeta = aTrackMeta;
        vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uTrackMap;
      varying vec2 vUv;
      varying vec3 vMeta;

      void main() {
        vec4 s = texture2D(uTrackMap, vUv);
        float alpha = s.a * vMeta.y;
        if (alpha < 0.01) discard;

        float bIdx = vMeta.z;
        vec3 baseCol = vec3(0.58, 0.72, 0.88);
        vec3 rimCol  = vec3(0.86, 0.93, 1.00);
        if (bIdx > 2.5) {
          baseCol = vec3(0.26, 0.18, 0.16);
          rimCol  = vec3(0.54, 0.30, 0.18);
        } else if (bIdx > 1.5) {
          baseCol = vec3(0.62, 0.34, 0.18);
          rimCol  = vec3(0.84, 0.56, 0.34);
        } else if (bIdx > 0.5) {
          baseCol = vec3(0.42, 0.45, 0.50);
          rimCol  = vec3(0.62, 0.65, 0.70);
        }

        vec3 col = mix(baseCol, rimCol, s.g * 0.45);
        gl_FragColor = vec4(col, alpha * 0.72);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    blending: THREE.NormalBlending,
    side: THREE.FrontSide,
  });
}
