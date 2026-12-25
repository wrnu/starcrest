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

/**
 * Generates a deterministic 512x512 2x2 soft VFX sprite atlas:
 *   Cell 0 (0,0 top-left):     Radial smooth glow orb (sparks, plasma embers, muzzle core)
 *   Cell 1 (1,0 top-right):    Multi-octave FBM soft smoke puff (smoke, snow spray)
 *   Cell 2 (0,1 bottom-left):  Turbulent plasma / fireball puff (explosion inner fire)
 *   Cell 3 (1,1 bottom-right): Tapered luminous needle streak (velocity-stretched sparks)
 */
export function createVfxAtlasTexture(): THREE.CanvasTexture {
  const size = 512;
  const half = 256;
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

  const setPixel = (px: number, py: number, lum: number, alpha: number) => {
    const idx = (py * size + px) * 4;
    const c = Math.max(0, Math.min(255, Math.round(lum * 255)));
    const a = Math.max(0, Math.min(255, Math.round(alpha * 255)));
    data[idx] = c;
    data[idx + 1] = c;
    data[idx + 2] = c;
    data[idx + 3] = a;
  };

  for (let y = 0; y < half; y++) {
    const ny = (y / (half - 1)) * 2 - 1;
    for (let x = 0; x < half; x++) {
      const nx = (x / (half - 1)) * 2 - 1;
      const r = Math.hypot(nx, ny);

      // Cell 0 (top-left): Smooth radial glow orb
      {
        const fall = Math.max(0, 1 - r);
        const a = Math.pow(fall, 2.2);
        const lum = 0.72 + 0.28 * Math.pow(fall, 3.5);
        setPixel(x, y, lum, a);
      }

      // Cell 1 (top-right): Soft billowing FBM smoke / snow puff
      {
        const n = fbm2D(nx * 2.8 + 4.3, ny * 2.8 + 1.9, 4);
        const radial = Math.max(0, 1 - r * (0.86 + n * 0.34));
        const a = Math.pow(radial, 1.55) * (0.58 + 0.42 * n);
        const lum = 0.72 + 0.28 * n;
        setPixel(x + half, y, lum, a);
      }

      // Cell 2 (bottom-left): High-contrast turbulent fireball / plasma puff
      {
        const n1 = fbm2D(nx * 3.8 + 11.2, ny * 3.8 + 7.4, 4);
        const n2 = fbm2D(nx * 7.2 + 2.1, ny * 7.2 + 5.6, 3);
        const radial = Math.max(0, 1 - r * (0.78 + n1 * 0.42));
        const a = Math.pow(radial, 1.35) * (0.45 + 0.55 * n2);
        const lum = Math.min(1, 0.45 + 0.75 * radial * n2 + 0.3 * Math.pow(Math.max(0, 1 - r), 3));
        setPixel(x, y + half, lum, a);
      }

      // Cell 3 (bottom-right): Tapered luminous needle streak (aligned along local Y)
      {
        const dx = Math.abs(nx) * 3.4;
        const dy = Math.abs(ny);
        const core = Math.max(0, 1 - Math.hypot(dx, dy * 1.02));
        const a = Math.pow(core, 1.65);
        const lum = 0.78 + 0.22 * Math.pow(core, 2.8);
        setPixel(x + half, y + half, lum, a);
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
 * Generates a 256x256 blast scorch crater decal texture (strictly dark albedo so it never blooms).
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
      const rayNoise = fbm2D(Math.cos(ang) * 2.5 + 3.1, Math.sin(ang) * 2.5 + 8.4, 3);
      const grain = fbm2D(nx * 5.0 + 1.2, ny * 5.0 + 6.7, 4);
      const radial = Math.max(0, 1 - r * (0.85 + rayNoise * 0.42));
      const soot = Math.pow(radial, 1.75) * (0.65 + 0.35 * grain);
      const rim = Math.exp(-Math.pow((r - 0.48) * 6.0, 2)) * 0.25 * grain;
      const idx = (y * size + x) * 4;
      const shade = Math.round((0.06 + rim * 0.18) * 255);
      data[idx] = shade;
      data[idx + 1] = shade;
      data[idx + 2] = Math.round((0.07 + rim * 0.18) * 255);
      data[idx + 3] = Math.max(0, Math.min(255, Math.round(Math.min(1, soot * 1.15) * 230)));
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
 * GPU-instanced billboard / velocity-stretched particle ShaderMaterial.
 * Supports both additive HDR (blooms > 1.05) and normal alpha smoke/snow (<= 0.9, never blooms).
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
      attribute vec4 aParams; // x: size, y: rot, z: cellIndex (0..3), w: stretch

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
          float speedLen = min(4.8, length(aVel) * 0.065 * stretch);
          worldPos = aCenter
            + side * (position.x * size * 0.55)
            + velDir * (position.y * size * (0.9 + speedLen));
        } else {
          float c = cos(aParams.y);
          float s = sin(aParams.y);
          vec2 rp = vec2(position.x * c - position.y * s, position.x * s + position.y * c);
          worldPos = aCenter + (camRight * rp.x + camUp * rp.y) * size;
        }

        float cell = floor(aParams.z + 0.5);
        float col = mod(cell, 2.0);
        float row = floor(cell * 0.5);
        vec2 uvBase = vec2(col * 0.5, (1.0 - row) * 0.5);
        vUv = uvBase + uv * 0.5;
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
 * Custom Fresnel-edged turbulent HDR explosion dome shader.
 */
export function createExplosionDomeMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColorCore: { value: new THREE.Color(1.8, 2.8, 3.2) },
      uColorEdge: { value: new THREE.Color(0.35, 1.85, 2.5) },
      uProgress: { value: 0 },
      uOpacity: { value: 0 },
    },
    vertexShader: /* glsl */ `
      uniform float uProgress;
      varying vec3 vNormalW;
      varying vec3 vViewDirW;
      varying vec3 vLocalPos;

      void main() {
        vLocalPos = position;
        float wobble = sin(position.x * 7.0 + uProgress * 14.0)
                     * cos(position.y * 6.0 - uProgress * 11.0)
                     * sin(position.z * 7.5 + uProgress * 9.0);
        vec3 displaced = position * (1.0 + wobble * 0.09 * (1.0 - uProgress * 0.4));
        vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
        vec3 rawNormalW = mat3(modelMatrix) * normal;
        float rawNormalLen = length(rawNormalW);
        vNormalW = rawNormalLen > 1e-4 ? rawNormalW / rawNormalLen : vec3(0.0, 1.0, 0.0);
        vec3 toCam = cameraPosition - worldPos.xyz;
        float toCamLen = length(toCam);
        vViewDirW = toCamLen > 1e-4 ? toCam / toCamLen : vec3(0.0, 1.0, 0.0);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColorCore;
      uniform vec3 uColorEdge;
      uniform float uProgress;
      uniform float uOpacity;
      varying vec3 vNormalW;
      varying vec3 vViewDirW;
      varying vec3 vLocalPos;

      void main() {
        float nLen = length(vNormalW);
        vec3 nW = nLen > 1e-4 ? vNormalW / nLen : vec3(0.0, 1.0, 0.0);
        float vLen = length(vViewDirW);
        vec3 vW = vLen > 1e-4 ? vViewDirW / vLen : vec3(0.0, 1.0, 0.0);
        float ndv = clamp(abs(dot(nW, vW)), 0.0, 1.0);
        float fresnel = pow(max(0.0001, 1.0 - ndv), 2.1);
        float turb = 0.5 + 0.5 * sin(vLocalPos.x * 11.0 + uProgress * 18.0) * cos(vLocalPos.y * 10.0 - uProgress * 14.0);
        vec3 col = mix(uColorCore, uColorEdge, clamp(fresnel * 0.85 + uProgress * 0.55, 0.0, 1.0));
        col *= (0.85 + 0.35 * turb);
        float alpha = uOpacity * (0.28 + 0.72 * fresnel) * (1.0 - smoothstep(0.55, 1.0, uProgress));
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(col, alpha);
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
 * Expanding ground-aligned HDR shockwave ring shader.
 */
export function createShockwaveRingMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(1.4, 2.6, 3.1) },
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
        float inner = mix(0.35, 0.76, uProgress);
        float band = smoothstep(inner - 0.16, inner + 0.06, r) * (1.0 - smoothstep(0.86, 1.0, r));
        float alpha = band * uOpacity * (1.0 - uProgress);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor * (1.0 + (1.0 - uProgress) * 0.5), alpha);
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
 * Wraps flakes seamlessly inside a 60x30x60m box around uCameraPos in the vertex shader.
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

        vUv = vec2(0.0, 0.5) + uv * 0.5;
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
