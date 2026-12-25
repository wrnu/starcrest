import * as THREE from 'three';
import {
  createExplosionDomeMaterial,
  createGpuParticleMaterial,
  createRibbonMaterial,
  createScorchDecalTexture,
  createShockwaveRingMaterial,
  createSnowfallMaterial,
  createVfxAtlasTexture,
} from './vfxShaders';
import type {
  GraphicsQuality,
  ProjectileState,
  SurfaceType,
  Team,
  Vec3,
  WeaponId,
} from './types';

export interface VfxTelemetry {
  additiveParticles: number;
  alphaParticles: number;
  activeRibbons: number;
  activeDecals: number;
  activeExplosions: number;
  vfxDrawCalls: number;
  trauma: number;
}

/**
 * Pure ring-buffer allocator & lifetime tracker (unit-tested in vfx.test.ts).
 */
export class ParticleRingAllocator {
  readonly capacity: number;
  readonly active: Uint8Array;
  readonly age: Float32Array;
  readonly maxAge: Float32Array;
  private cursor = 0;
  private activeCount = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.active = new Uint8Array(capacity);
    this.age = new Float32Array(capacity);
    this.maxAge = new Float32Array(capacity);
  }

  allocate(lifetime: number): number {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    if (!this.active[idx]) {
      this.active[idx] = 1;
      this.activeCount++;
    }
    this.age[idx] = 0;
    this.maxAge[idx] = Math.max(0.02, lifetime);
    return idx;
  }

  step(dt: number, onExpire?: (idx: number) => void): void {
    for (let i = 0; i < this.capacity; i++) {
      if (!this.active[i]) continue;
      this.age[i] += dt;
      if (this.age[i] >= this.maxAge[i]) {
        this.active[i] = 0;
        this.activeCount = Math.max(0, this.activeCount - 1);
        onExpire?.(i);
      }
    }
  }

  get count(): number {
    return this.activeCount;
  }

  clear(): void {
    this.active.fill(0);
    this.age.fill(0);
    this.activeCount = 0;
    this.cursor = 0;
  }
}

/**
 * Pure fixed-length 3D point ring history for projectile ribbons (unit-tested in vfx.test.ts).
 */
export class RibbonRingHistory {
  readonly maxPoints: number;
  private readonly xs: Float32Array;
  private readonly ys: Float32Array;
  private readonly zs: Float32Array;
  private head = 0;
  private size = 0;

  constructor(maxPoints: number) {
    this.maxPoints = maxPoints;
    this.xs = new Float32Array(maxPoints);
    this.ys = new Float32Array(maxPoints);
    this.zs = new Float32Array(maxPoints);
  }

  push(x: number, y: number, z: number): void {
    this.xs[this.head] = x;
    this.ys[this.head] = y;
    this.zs[this.head] = z;
    this.head = (this.head + 1) % this.maxPoints;
    if (this.size < this.maxPoints) this.size++;
  }

  get length(): number {
    return this.size;
  }

  /** Gets point from oldest (0) to newest (length - 1). */
  getPoint(index: number, out: Vec3): Vec3 {
    const start = (this.head - this.size + this.maxPoints) % this.maxPoints;
    const slot = (start + index) % this.maxPoints;
    out.x = this.xs[slot];
    out.y = this.ys[slot];
    out.z = this.zs[slot];
    return out;
  }

  clear(): void {
    this.head = 0;
    this.size = 0;
  }
}

/**
 * Aligns a decal quad's local +Y normal to an arbitrary surface normal safely (including antiparallel -Y).
 */
/**
 * Safely normalizes an impact surface normal without corrupting horizontal wall normals
 * (where y === 0). Falls back to +Y only for zero/non-finite vectors.
 */
export function normalizeImpactNormal(normal: Vec3): Vec3 {
  const len = Math.hypot(normal.x, normal.y, normal.z);
  if (!Number.isFinite(len) || len < 1e-5) {
    return { x: 0, y: 1, z: 0 };
  }
  return { x: normal.x / len, y: normal.y / len, z: normal.z / len };
}

export function computeDecalQuaternion(normal: Vec3, twistRad = 0, out = new THREE.Quaternion()): THREE.Quaternion {
  const len = Math.hypot(normal.x, normal.y, normal.z);
  const nx = len > 1e-5 ? normal.x / len : 0;
  const ny = len > 1e-5 ? normal.y / len : 1;
  const nz = len > 1e-5 ? normal.z / len : 0;

  const up = new THREE.Vector3(0, 1, 0);
  const n = new THREE.Vector3(nx, ny, nz);
  if (ny < -0.999) {
    out.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
  } else {
    out.setFromUnitVectors(up, n);
  }
  if (twistRad !== 0) {
    const twist = new THREE.Quaternion().setFromAxisAngle(n, twistRad);
    out.premultiply(twist);
  }
  return out;
}

/**
 * Linear trauma decay with quadratic camera shake curve (unit-tested in vfx.test.ts).
 */
export function stepTraumaDecay(
  trauma: number,
  dt: number,
  decayRate = 1.85
): { trauma: number; shake: number } {
  const next = Math.max(0, Math.min(1, trauma - Math.max(0, dt) * decayRate));
  return { trauma: next, shake: next * next };
}

interface ParticleBatch {
  allocator: ParticleRingAllocator;
  mesh: THREE.Mesh;
  geo: THREE.InstancedBufferGeometry;
  mat: THREE.ShaderMaterial;
  centers: Float32Array;
  vels: Float32Array;
  colors: Float32Array;
  params: Float32Array; // size, rot, cell, stretch
  baseR: Float32Array;
  baseG: Float32Array;
  baseB: Float32Array;
  baseA: Float32Array;
  startSize: Float32Array;
  endSize: Float32Array;
  gravity: Float32Array;
  drag: Float32Array;
  rotSpeed: Float32Array;
  centerAttr: THREE.InstancedBufferAttribute;
  velAttr: THREE.InstancedBufferAttribute;
  colorAttr: THREE.InstancedBufferAttribute;
  paramAttr: THREE.InstancedBufferAttribute;
  dirty: boolean;
}

interface ExplosionSlot {
  domeMesh: THREE.Mesh;
  domeMat: THREE.ShaderMaterial;
  ringMesh: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  maxRadius: number;
}

interface ExplosionLightSlot {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  maxAge: number;
  peakIntensity: number;
}

interface ScorchDecalSlot {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: number;
}

interface RibbonBatch {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.ShaderMaterial;
  positions: Float32Array;
  colors: Float32Array;
  uvs: Float32Array;
  maxQuads: number;
  activeQuads: number;
}

interface PillarPulseSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
}

const MAX_ADDITIVE_PARTICLES = 700;
const MAX_ALPHA_PARTICLES = 500;
const MAX_EXPLOSION_SLOTS = 8;
const MAX_EXPLOSION_LIGHTS = 4;
const MAX_SCORCH_DECALS = 32;
const SNOW_COUNT_HIGH = 450;
const SNOW_COUNT_BALANCED = 200;

export class VfxSystem {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly atlas: THREE.CanvasTexture;
  private readonly scorchTex: THREE.CanvasTexture;

  private readonly additiveBatch: ParticleBatch;
  private readonly alphaBatch: ParticleBatch;

  private readonly domeGeo: THREE.SphereGeometry;
  private readonly ringGeo: THREE.PlaneGeometry;
  private readonly pillarGeo: THREE.CylinderGeometry;
  private readonly explosions: ExplosionSlot[] = [];
  private readonly explosionLights: ExplosionLightSlot[] = [];

  private readonly decalMesh: THREE.InstancedMesh;
  private readonly decals: ScorchDecalSlot[] = [];
  private decalCursor = 0;

  private readonly discusRibbon: RibbonBatch;
  private readonly grenadeRibbon: RibbonBatch;
  private readonly chaingunRibbon: RibbonBatch;
  private readonly projTrails = new Map<number, { weapon: WeaponId; history: RibbonRingHistory; lastPush: number }>();

  private readonly snowMesh: THREE.Mesh;
  private readonly snowGeo: THREE.InstancedBufferGeometry;
  private readonly snowMat: THREE.ShaderMaterial;

  // Objective flag energy pillar pulses (2 pooled)
  private readonly pillarPulses: PillarPulseSlot[] = [];

  // Shared decaying local player muzzle PointLight
  private readonly muzzleLight: THREE.PointLight;
  private muzzleLightAge = 0;
  private muzzleLightDur = 0.065;
  private muzzleLightPeak = 0;

  private quality: GraphicsQuality = 'high';
  private elapsed = 0;
  private trauma = 0;
  private activeRibbonTrails = 0;

  // Scratch vectors/matrices (zero hot-loop heap allocations)
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpP0: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpP1: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpCam = new THREE.Vector3();
  private readonly tmpSide = new THREE.Vector3();
  private readonly activeProjIds = new Set<number>();

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.atlas = createVfxAtlasTexture();
    this.scorchTex = createScorchDecalTexture();

    // 1 & 2. GPU-Instanced Particle Batches (2 draw calls total: additive HDR + alpha smoke/snow)
    this.additiveBatch = this.createParticleBatch(MAX_ADDITIVE_PARTICLES, true, 'VfxAdditiveParticles');
    this.alphaBatch = this.createParticleBatch(MAX_ALPHA_PARTICLES, false, 'VfxAlphaParticles');

    // 3. 8 Pooled Fresnel Explosion Domes + Ground Shockwave Rings
    this.domeGeo = new THREE.SphereGeometry(1, 20, 14);
    this.ringGeo = new THREE.PlaneGeometry(2, 2);
    this.ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_EXPLOSION_SLOTS; i++) {
      const domeMat = createExplosionDomeMaterial();
      const domeMesh = new THREE.Mesh(this.domeGeo, domeMat);
      domeMesh.visible = false;
      domeMesh.frustumCulled = false;
      this.scene.add(domeMesh);

      const ringMat = createShockwaveRingMaterial();
      const ringMesh = new THREE.Mesh(this.ringGeo, ringMat);
      ringMesh.visible = false;
      ringMesh.frustumCulled = false;
      this.scene.add(ringMesh);

      this.explosions.push({
        domeMesh,
        domeMat,
        ringMesh,
        ringMat,
        active: false,
        age: 0,
        maxAge: 0.4,
        maxRadius: 6,
      });
    }

    // 4 Pooled dynamic explosion PointLights
    for (let i = 0; i < MAX_EXPLOSION_LIGHTS; i++) {
      const light = new THREE.PointLight(0x52f2ff, 0, 38, 1.55);
      light.visible = false;
      this.scene.add(light);
      this.explosionLights.push({
        light,
        active: false,
        age: 0,
        maxAge: 0.35,
        peakIntensity: 42,
      });
    }

    // Local muzzle flash light
    this.muzzleLight = new THREE.PointLight(0x7beeff, 0, 14, 1.7);
    this.muzzleLight.visible = false;
    this.scene.add(this.muzzleLight);

    // 4. 32-Slot Instanced Surface Scorch Decals (1 draw call)
    const decalGeo = new THREE.PlaneGeometry(1, 1);
    decalGeo.rotateX(-Math.PI / 2);
    const decalMat = new THREE.MeshBasicMaterial({
      map: this.scorchTex,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      toneMapped: true,
    });
    this.decalMesh = new THREE.InstancedMesh(decalGeo, decalMat, MAX_SCORCH_DECALS);
    this.decalMesh.frustumCulled = false;
    this.decalMesh.name = 'VfxScorchDecals';
    this.decalMesh.count = 0;
    for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
      this.decals.push({
        active: false,
        age: 0,
        maxAge: 14,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        scale: 0,
      });
      this.tmpMat4.makeScale(0, 0, 0);
      this.decalMesh.setMatrixAt(i, this.tmpMat4);
      this.decalMesh.setColorAt(i, this.tmpColor.setRGB(1, 1, 1));
    }
    this.decalMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.decalMesh);

    // 5. Dynamic Camera-Facing Projectile Ribbons (<= 3 draw calls, hidden when empty)
    this.discusRibbon = this.createRibbonBatch(360, true, 'VfxDiscusRibbons');
    this.grenadeRibbon = this.createRibbonBatch(240, false, 'VfxGrenadeRibbons');
    this.chaingunRibbon = this.createRibbonBatch(180, true, 'VfxChaingunRibbons');

    // 6. World-Wrapping GPU Alpine Snowfall (1 draw call, zero CPU per-flake loop)
    this.snowGeo = new THREE.InstancedBufferGeometry();
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    this.snowGeo.index = baseQuad.index;
    this.snowGeo.attributes.position = baseQuad.attributes.position;
    this.snowGeo.attributes.uv = baseQuad.attributes.uv;

    const seedPos = new Float32Array(SNOW_COUNT_HIGH * 3);
    const snowParams = new Float32Array(SNOW_COUNT_HIGH * 3);
    let seed = 918273;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < SNOW_COUNT_HIGH; i++) {
      seedPos[i * 3] = (rand() - 0.5) * 60;
      seedPos[i * 3 + 1] = (rand() - 0.5) * 30;
      seedPos[i * 3 + 2] = (rand() - 0.5) * 60;
      snowParams[i * 3] = 0.08 + rand() * 0.14;
      snowParams[i * 3 + 1] = 2.4 + rand() * 2.8;
      snowParams[i * 3 + 2] = rand() * Math.PI * 2;
    }
    this.snowGeo.setAttribute('aSeedPos', new THREE.InstancedBufferAttribute(seedPos, 3));
    this.snowGeo.setAttribute('aParams', new THREE.InstancedBufferAttribute(snowParams, 3));
    this.snowGeo.instanceCount = SNOW_COUNT_HIGH;

    this.snowMat = createSnowfallMaterial(this.atlas);
    this.snowMesh = new THREE.Mesh(this.snowGeo, this.snowMat);
    this.snowMesh.frustumCulled = false;
    this.snowMesh.name = 'VfxAlpineSnowfall';
    this.scene.add(this.snowMesh);

    // Objective vertical flag pillar pulse slots
    this.pillarGeo = new THREE.CylinderGeometry(1.1, 2.2, 75, 16, 1, true);
    this.pillarGeo.translate(0, 37.5, 0);
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(2.2, 0.8, 0.6),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false,
      });
      const mesh = new THREE.Mesh(this.pillarGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.pillarPulses.push({ mesh, mat, active: false, age: 0, maxAge: 1.1 });
    }
  }

  private createParticleBatch(capacity: number, additive: boolean, name: string): ParticleBatch {
    const geo = new THREE.InstancedBufferGeometry();
    const baseQuad = new THREE.PlaneGeometry(1, 1);
    geo.index = baseQuad.index;
    geo.attributes.position = baseQuad.attributes.position;
    geo.attributes.uv = baseQuad.attributes.uv;

    const centers = new Float32Array(capacity * 3);
    const vels = new Float32Array(capacity * 3);
    const colors = new Float32Array(capacity * 4);
    const params = new Float32Array(capacity * 4);

    const centerAttr = new THREE.InstancedBufferAttribute(centers, 3);
    const velAttr = new THREE.InstancedBufferAttribute(vels, 3);
    const colorAttr = new THREE.InstancedBufferAttribute(colors, 4);
    const paramAttr = new THREE.InstancedBufferAttribute(params, 4);
    centerAttr.setUsage(THREE.DynamicDrawUsage);
    velAttr.setUsage(THREE.DynamicDrawUsage);
    colorAttr.setUsage(THREE.DynamicDrawUsage);
    paramAttr.setUsage(THREE.DynamicDrawUsage);

    geo.setAttribute('aCenter', centerAttr);
    geo.setAttribute('aVel', velAttr);
    geo.setAttribute('aColor', colorAttr);
    geo.setAttribute('aParams', paramAttr);
    geo.instanceCount = capacity;

    const mat = createGpuParticleMaterial(this.atlas, additive);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.name = name;
    this.scene.add(mesh);

    return {
      allocator: new ParticleRingAllocator(capacity),
      mesh,
      geo,
      mat,
      centers,
      vels,
      colors,
      params,
      baseR: new Float32Array(capacity),
      baseG: new Float32Array(capacity),
      baseB: new Float32Array(capacity),
      baseA: new Float32Array(capacity),
      startSize: new Float32Array(capacity),
      endSize: new Float32Array(capacity),
      gravity: new Float32Array(capacity),
      drag: new Float32Array(capacity),
      rotSpeed: new Float32Array(capacity),
      centerAttr,
      velAttr,
      colorAttr,
      paramAttr,
      dirty: true,
    };
  }

  private createRibbonBatch(maxQuads: number, additive: boolean, name: string): RibbonBatch {
    const vertsPerQuad = 6;
    const totalVerts = maxQuads * vertsPerQuad;
    const positions = new Float32Array(totalVerts * 3);
    const colors = new Float32Array(totalVerts * 4);
    const uvs = new Float32Array(totalVerts * 2);

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 4);
    const uvAttr = new THREE.BufferAttribute(uvs, 2);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    uvAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aColor', colAttr);
    geo.setAttribute('uv', uvAttr);
    geo.setDrawRange(0, 0);

    const mat = createRibbonMaterial(additive);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.name = name;
    this.scene.add(mesh);

    return { mesh, geo, mat, positions, colors, uvs, maxQuads, activeQuads: 0 };
  }

  setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    this.snowGeo.instanceCount = quality === 'high' ? SNOW_COUNT_HIGH : SNOW_COUNT_BALANCED;
  }

  addTrauma(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;
    this.trauma = Math.min(1, this.trauma + amount);
  }

  getTrauma(): number {
    return this.trauma;
  }

  private burstScale(): number {
    return this.quality === 'high' ? 1.0 : 0.6;
  }

  private emitParticle(
    batch: ParticleBatch,
    opts: {
      x: number;
      y: number;
      z: number;
      vx: number;
      vy: number;
      vz: number;
      r: number;
      g: number;
      b: number;
      a: number;
      startSize: number;
      endSize: number;
      lifetime: number;
      cell: 0 | 1 | 2 | 3;
      gravity?: number;
      drag?: number;
      stretch?: number;
      rotSpeed?: number;
    }
  ): void {
    const idx = batch.allocator.allocate(opts.lifetime);
    const i3 = idx * 3;
    const i4 = idx * 4;
    batch.centers[i3] = opts.x;
    batch.centers[i3 + 1] = opts.y;
    batch.centers[i3 + 2] = opts.z;
    batch.vels[i3] = opts.vx;
    batch.vels[i3 + 1] = opts.vy;
    batch.vels[i3 + 2] = opts.vz;

    batch.baseR[idx] = opts.r;
    batch.baseG[idx] = opts.g;
    batch.baseB[idx] = opts.b;
    batch.baseA[idx] = opts.a;
    batch.colors[i4] = opts.r;
    batch.colors[i4 + 1] = opts.g;
    batch.colors[i4 + 2] = opts.b;
    batch.colors[i4 + 3] = opts.a;

    batch.startSize[idx] = opts.startSize;
    batch.endSize[idx] = opts.endSize;
    batch.gravity[idx] = opts.gravity ?? -14;
    batch.drag[idx] = opts.drag ?? 1.2;
    batch.rotSpeed[idx] = opts.rotSpeed ?? 0;

    batch.params[i4] = opts.startSize;
    batch.params[i4 + 1] = Math.random() * Math.PI * 2;
    batch.params[i4 + 2] = opts.cell;
    batch.params[i4 + 3] = opts.stretch ?? 0;
    batch.dirty = true;
  }

  /**
   * Multi-stage weapon explosion & bullet impact VFX:
   *  - Arc Discus: cyan-white Fresnel plasma dome, shockwave ring, 28 stretched HDR sparks, 8 dark wisps, scorch decal, PointLight
   *  - Grenade: orange-amber turbulent fireball, shockwave ring, 36 fiery shrapnel, 12 rising smoke puffs, 10 surface chunks, scorch decal, PointLight
   *  - Chaingun: tight surface-aware spark/ricochet or snow powder burst
   */
  spawnExplosion(
    pos: Vec3,
    normal: Vec3,
    radius: number,
    weapon: WeaponId,
    surface: SurfaceType = 'snow'
  ): void {
    const scale = this.burstScale();
    const n = normalizeImpactNormal(normal);
    const nx = n.x;
    const ny = n.y;
    const nz = n.z;

    if (weapon === 'chaingun' || radius <= 0.1) {
      const count = Math.max(3, Math.round(7 * scale));
      if (surface === 'metal' || surface === 'rock') {
        for (let i = 0; i < count; i++) {
          const spd = 7 + Math.random() * 14;
          const th = Math.random() * Math.PI * 2;
          this.emitParticle(this.additiveBatch, {
            x: pos.x + nx * 0.08,
            y: pos.y + ny * 0.08,
            z: pos.z + nz * 0.08,
            vx: nx * spd * 0.5 + Math.cos(th) * spd * 0.7,
            vy: ny * spd * 0.6 + Math.random() * 6,
            vz: nz * spd * 0.5 + Math.sin(th) * spd * 0.7,
            r: 2.6,
            g: 1.85,
            b: 0.55,
            a: 0.95,
            startSize: 0.28,
            endSize: 0.06,
            lifetime: 0.18 + Math.random() * 0.18,
            cell: 3,
            gravity: -18,
            drag: 2.0,
            stretch: 1.5,
          });
        }
      } else {
        // Snow/grass powder puff (strictly <= 0.88 luminance so it never blooms)
        for (let i = 0; i < count; i++) {
          const spd = 2.5 + Math.random() * 5.5;
          const th = Math.random() * Math.PI * 2;
          this.emitParticle(this.alphaBatch, {
            x: pos.x + nx * 0.08,
            y: pos.y + ny * 0.08,
            z: pos.z + nz * 0.08,
            vx: nx * spd * 0.4 + Math.cos(th) * spd * 0.5,
            vy: ny * spd * 0.7 + 2.0 + Math.random() * 3,
            vz: nz * spd * 0.4 + Math.sin(th) * spd * 0.5,
            r: 0.84,
            g: 0.87,
            b: 0.90,
            a: 0.62,
            startSize: 0.45,
            endSize: 1.15,
            lifetime: 0.35 + Math.random() * 0.25,
            cell: 1,
            gravity: -6.5,
            drag: 2.8,
            rotSpeed: (Math.random() - 0.5) * 3,
          });
        }
      }
      return;
    }

    const isGrenade = weapon === 'grenade';

    // 1. Fresnel explosion dome + expanding ground shockwave ring
    for (let i = 0; i < this.explosions.length; i++) {
      const slot = this.explosions[i];
      if (slot.active) continue;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = isGrenade ? 0.48 : 0.36;
      slot.maxRadius = Math.max(3.2, radius * 0.72);
      slot.domeMesh.position.set(pos.x, pos.y + 0.15, pos.z);
      slot.domeMesh.scale.setScalar(0.5);
      slot.domeMesh.visible = true;

      if (isGrenade) {
        slot.domeMat.uniforms.uColorCore.value.setRGB(3.1, 2.2, 0.95);
        slot.domeMat.uniforms.uColorEdge.value.setRGB(2.6, 0.72, 0.14);
        slot.ringMat.uniforms.uColor.value.setRGB(2.5, 1.15, 0.28);
      } else {
        slot.domeMat.uniforms.uColorCore.value.setRGB(1.7, 2.8, 3.2);
        slot.domeMat.uniforms.uColorEdge.value.setRGB(0.32, 1.95, 2.7);
        slot.ringMat.uniforms.uColor.value.setRGB(0.65, 2.4, 3.0);
      }

      slot.ringMesh.position.set(pos.x + nx * 0.12, pos.y + ny * 0.12, pos.z + nz * 0.12);
      computeDecalQuaternion(n, 0, slot.ringMesh.quaternion);
      slot.ringMesh.scale.setScalar(0.8);
      slot.ringMesh.visible = true;
      break;
    }

    // 2. Pooled dynamic PointLight flash
    for (let i = 0; i < this.explosionLights.length; i++) {
      const l = this.explosionLights[i];
      if (l.active) continue;
      l.active = true;
      l.age = 0;
      l.maxAge = isGrenade ? 0.44 : 0.32;
      l.peakIntensity = isGrenade ? 55 : 44;
      l.light.color.setHex(isGrenade ? 0xff8a2b : 0x52f2ff);
      l.light.intensity = l.peakIntensity;
      l.light.position.set(pos.x + nx * 0.9, pos.y + ny * 0.9 + 0.4, pos.z + nz * 0.9);
      l.light.visible = true;
      break;
    }

    // 3. Surface Scorch Decal aligned to impact normal
    this.spawnScorchDecal(pos, n, isGrenade ? 4.4 : 3.4);

    // 4. Velocity-stretched HDR sparks / shrapnel
    const sparkCount = Math.round((isGrenade ? 36 : 28) * scale);
    for (let i = 0; i < sparkCount; i++) {
      const th = Math.random() * Math.PI * 2;
      const elev = Math.random() * 1.15 - 0.05;
      const spd = (isGrenade ? 12 : 10) + Math.random() * (isGrenade ? 24 : 20);
      this.emitParticle(this.additiveBatch, {
        x: pos.x + nx * 0.15,
        y: pos.y + ny * 0.15,
        z: pos.z + nz * 0.15,
        vx: Math.cos(th) * Math.cos(elev) * spd + nx * 3,
        vy: Math.sin(elev) * spd + ny * 4 + 3.5,
        vz: Math.sin(th) * Math.cos(elev) * spd + nz * 3,
        r: isGrenade ? 3.0 : 0.65,
        g: isGrenade ? 1.45 : 2.45,
        b: isGrenade ? 0.32 : 3.0,
        a: 0.96,
        startSize: isGrenade ? 0.48 : 0.42,
        endSize: 0.1,
        lifetime: 0.28 + Math.random() * 0.34,
        cell: 3,
        gravity: -22,
        drag: 1.4,
        stretch: 1.75,
      });
    }

    // 5. Inner turbulent fireball / plasma core puffs
    const firePuffs = Math.round((isGrenade ? 10 : 8) * scale);
    for (let i = 0; i < firePuffs; i++) {
      const th = Math.random() * Math.PI * 2;
      const spd = 2.5 + Math.random() * 6.5;
      this.emitParticle(this.additiveBatch, {
        x: pos.x + (Math.random() - 0.5) * 0.9,
        y: pos.y + 0.3 + Math.random() * 0.7,
        z: pos.z + (Math.random() - 0.5) * 0.9,
        vx: Math.cos(th) * spd,
        vy: 2.5 + Math.random() * 6.0,
        vz: Math.sin(th) * spd,
        r: isGrenade ? 2.8 : 0.6,
        g: isGrenade ? 1.25 : 2.1,
        b: isGrenade ? 0.24 : 2.8,
        a: 0.85,
        startSize: isGrenade ? 1.5 : 1.2,
        endSize: isGrenade ? 3.6 : 2.8,
        lifetime: 0.24 + Math.random() * 0.2,
        cell: 2,
        gravity: 2.5,
        drag: 2.6,
        rotSpeed: (Math.random() - 0.5) * 4,
      });
    }

    // 6. Rising billowing smoke / ionized wisps (luminance <= 0.65 so they never bloom)
    const smokeCount = Math.round((isGrenade ? 12 : 8) * scale);
    for (let i = 0; i < smokeCount; i++) {
      const th = Math.random() * Math.PI * 2;
      const spd = 2.2 + Math.random() * 5.2;
      this.emitParticle(this.alphaBatch, {
        x: pos.x + (Math.random() - 0.5) * 1.1,
        y: pos.y + 0.4 + Math.random() * 0.8,
        z: pos.z + (Math.random() - 0.5) * 1.1,
        vx: Math.cos(th) * spd,
        vy: (isGrenade ? 4.5 : 2.8) + Math.random() * 4.5,
        vz: Math.sin(th) * spd,
        r: isGrenade ? 0.26 : 0.32,
        g: isGrenade ? 0.25 : 0.42,
        b: isGrenade ? 0.25 : 0.50,
        a: isGrenade ? 0.64 : 0.42,
        startSize: isGrenade ? 1.6 : 1.1,
        endSize: isGrenade ? 5.2 : 3.2,
        lifetime: (isGrenade ? 0.85 : 0.55) + Math.random() * 0.45,
        cell: 1,
        gravity: 1.6,
        drag: 2.2,
        rotSpeed: (Math.random() - 0.5) * 2.2,
      });
    }

    // 7. Surface debris / snow chunks on grenade blast
    if (isGrenade) {
      const debrisCount = Math.round(10 * scale);
      const isSnow = surface === 'snow';
      for (let i = 0; i < debrisCount; i++) {
        const th = Math.random() * Math.PI * 2;
        const spd = 6 + Math.random() * 11;
        this.emitParticle(this.alphaBatch, {
          x: pos.x,
          y: pos.y + 0.3,
          z: pos.z,
          vx: Math.cos(th) * spd,
          vy: 7 + Math.random() * 10,
          vz: Math.sin(th) * spd,
          r: isSnow ? 0.84 : 0.35,
          g: isSnow ? 0.87 : 0.34,
          b: isSnow ? 0.90 : 0.33,
          a: isSnow ? 0.72 : 0.78,
          startSize: isSnow ? 0.65 : 0.35,
          endSize: isSnow ? 1.35 : 0.28,
          lifetime: 0.6 + Math.random() * 0.35,
          cell: 1,
          gravity: -18,
          drag: 0.9,
          rotSpeed: (Math.random() - 0.5) * 5,
        });
      }
    }
  }

  spawnScorchDecal(pos: Vec3, normal: Vec3, scale = 3.6): void {
    const slot = this.decals[this.decalCursor];
    this.decalCursor = (this.decalCursor + 1) % MAX_SCORCH_DECALS;
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 14.0;
    const len = Math.hypot(normal.x, normal.y, normal.z) || 1;
    slot.pos.set(
      pos.x + (normal.x / len) * 0.06,
      pos.y + (normal.y / len) * 0.06,
      pos.z + (normal.z / len) * 0.06
    );
    computeDecalQuaternion(normal, Math.random() * Math.PI * 2, slot.quat);
    slot.scale = scale;
  }

  /**
   * Muzzle flash star particles + local decaying muzzle PointLight + Chaingun brass shell ejection.
   */
  spawnMuzzleFlash(
    muzzleWorldPos: Vec3,
    forwardDir: Vec3,
    weapon: WeaponId,
    isLocal: boolean,
    ejectPos?: Vec3,
    rightDir?: Vec3
  ): void {
    const isDiscus = weapon === 'discus';
    const isGrenade = weapon === 'grenade';
    const r = isDiscus ? 0.75 : isGrenade ? 2.7 : 2.9;
    const g = isDiscus ? 2.55 : isGrenade ? 1.55 : 2.1;
    const b = isDiscus ? 3.1 : isGrenade ? 0.45 : 0.65;

    // Core glow flash
    this.emitParticle(this.additiveBatch, {
      x: muzzleWorldPos.x,
      y: muzzleWorldPos.y,
      z: muzzleWorldPos.z,
      vx: forwardDir.x * 2,
      vy: forwardDir.y * 2,
      vz: forwardDir.z * 2,
      r,
      g,
      b,
      a: 0.95,
      startSize: isLocal ? (isDiscus ? 0.42 : 0.34) : 0.58,
      endSize: 0.06,
      lifetime: 0.065,
      cell: 0,
      gravity: 0,
      drag: 4,
    });

    // Crisp crossed flash streaks
    for (let i = 0; i < 3; i++) {
      this.emitParticle(this.additiveBatch, {
        x: muzzleWorldPos.x + forwardDir.x * 0.08,
        y: muzzleWorldPos.y + forwardDir.y * 0.08,
        z: muzzleWorldPos.z + forwardDir.z * 0.08,
        vx: forwardDir.x * (6 + Math.random() * 8) + (Math.random() - 0.5) * 4,
        vy: forwardDir.y * (6 + Math.random() * 8) + (Math.random() - 0.5) * 4,
        vz: forwardDir.z * (6 + Math.random() * 8) + (Math.random() - 0.5) * 4,
        r,
        g,
        b,
        a: 0.9,
        startSize: isLocal ? 0.22 : 0.32,
        endSize: 0.04,
        lifetime: 0.07,
        cell: 3,
        gravity: 0,
        drag: 3,
        stretch: 1.4,
      });
    }

    if (isLocal) {
      this.muzzleLight.color.setHex(isDiscus ? 0x52f2ff : isGrenade ? 0xff9a38 : 0xffcf60);
      this.muzzleLight.position.set(muzzleWorldPos.x, muzzleWorldPos.y, muzzleWorldPos.z);
      this.muzzleLightPeak = isDiscus ? 14 : isGrenade ? 15 : 10;
      this.muzzleLight.intensity = this.muzzleLightPeak;
      this.muzzleLight.visible = true;
      this.muzzleLightAge = 0;
      this.muzzleLightDur = 0.065;

      // Eject spinning golden brass shell casing from Chaingun breech
      if (weapon === 'chaingun' && ejectPos && rightDir) {
        this.emitParticle(this.additiveBatch, {
          x: ejectPos.x,
          y: ejectPos.y,
          z: ejectPos.z,
          vx: rightDir.x * (2.6 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.6,
          vy: 1.4 + Math.random() * 1.1,
          vz: rightDir.z * (2.6 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.6,
          r: 1.35,
          g: 1.05,
          b: 0.35,
          a: 0.95,
          startSize: 0.065,
          endSize: 0.05,
          lifetime: 0.42,
          cell: 3,
          gravity: -14,
          drag: 0.4,
          stretch: 0.5,
        });
      }
    }
  }

  /** Surface-aware ski carve rooster-tail spray behind skiing troopers. */
  spawnSkiSpray(pos: Vec3, vel: Vec3, surface: SurfaceType, carveIntensity: number): void {
    const speed = Math.hypot(vel.x, vel.z);
    if (speed < 12) return;
    const inv = 1 / speed;
    const bx = -vel.x * inv;
    const bz = -vel.z * inv;
    const boost = 1 + Math.min(1.5, Math.abs(carveIntensity) * 1.2);

    if (surface === 'metal') {
      // Bright orange-white steel friction sparks on base ramps!
      const count = Math.max(1, Math.round(2 * boost * this.burstScale()));
      for (let i = 0; i < count; i++) {
        this.emitParticle(this.additiveBatch, {
          x: pos.x + (Math.random() - 0.5) * 0.45,
          y: pos.y + 0.12,
          z: pos.z + (Math.random() - 0.5) * 0.45,
          vx: bx * (4 + Math.random() * 7) + (Math.random() - 0.5) * 3,
          vy: 1.8 + Math.random() * 3.8,
          vz: bz * (4 + Math.random() * 7) + (Math.random() - 0.5) * 3,
          r: 2.8,
          g: 1.75,
          b: 0.55,
          a: 0.92,
          startSize: 0.18,
          endSize: 0.04,
          lifetime: 0.22 + Math.random() * 0.16,
          cell: 3,
          gravity: -16,
          drag: 1.5,
          stretch: 1.4,
        });
      }
      return;
    }

    const isSnow = surface === 'snow';
    const puffs = Math.max(1, Math.round((isSnow ? 2 : 1) * boost * this.burstScale()));
    for (let i = 0; i < puffs; i++) {
      this.emitParticle(this.alphaBatch, {
        x: pos.x + (Math.random() - 0.5) * 0.55,
        y: pos.y + 0.14,
        z: pos.z + (Math.random() - 0.5) * 0.55,
        vx: vel.x * 0.22 + bx * (2 + Math.random() * 3.5) + (Math.random() - 0.5) * 2.4,
        vy: 1.2 + Math.random() * 2.4 * boost,
        vz: vel.z * 0.22 + bz * (2 + Math.random() * 3.5) + (Math.random() - 0.5) * 2.4,
        r: isSnow ? 0.86 : 0.58,
        g: isSnow ? 0.89 : 0.60,
        b: isSnow ? 0.92 : 0.56,
        a: isSnow ? 0.56 : 0.42,
        startSize: 0.36,
        endSize: 1.25 + boost * 0.3,
        lifetime: 0.34 + Math.random() * 0.24,
        cell: 1,
        gravity: -4.5,
        drag: 2.4,
        rotSpeed: (Math.random() - 0.5) * 2.6,
      });
    }
  }

  /** Periodic glowing cyan plasma embers dropped behind jetting troopers. */
  spawnJetEmber(pos: Vec3, vel: Vec3): void {
    this.emitParticle(this.additiveBatch, {
      x: pos.x + (Math.random() - 0.5) * 0.3,
      y: pos.y + 0.95,
      z: pos.z + (Math.random() - 0.5) * 0.3,
      vx: vel.x * 0.15 + (Math.random() - 0.5) * 1.8,
      vy: -3.5 - Math.random() * 2.5,
      vz: vel.z * 0.15 + (Math.random() - 0.5) * 1.8,
      r: 0.55,
      g: 2.25,
      b: 2.95,
      a: 0.88,
      startSize: 0.24,
      endSize: 0.05,
      lifetime: 0.24 + Math.random() * 0.16,
      cell: 0,
      gravity: -2,
      drag: 2.0,
    });
  }

  /** Rising emerald-cyan healing motes on active Repair Pads. */
  spawnRepairMote(pos: Vec3): void {
    const th = Math.random() * Math.PI * 2;
    const rad = Math.random() * 2.1;
    this.emitParticle(this.additiveBatch, {
      x: pos.x + Math.cos(th) * rad,
      y: pos.y + 0.25,
      z: pos.z + Math.sin(th) * rad,
      vx: (Math.random() - 0.5) * 0.6,
      vy: 2.2 + Math.random() * 1.8,
      vz: (Math.random() - 0.5) * 0.6,
      r: 0.45,
      g: 2.35,
      b: 1.35,
      a: 0.9,
      startSize: 0.24,
      endSize: 0.06,
      lifetime: 0.75 + Math.random() * 0.35,
      cell: 0,
      gravity: 0.6,
      drag: 0.8,
    });
  }

  /** Vertical team-colored HDR energy pillar pulse + expanding ring on Flag Grab / Capture / Return. */
  spawnFlagBurst(pos: Vec3, team: Team): void {
    const isCrimson = team === 'crimson_talon';
    const r = isCrimson ? 2.8 : 0.45;
    const g = isCrimson ? 0.55 : 1.75;
    const b = isCrimson ? 0.65 : 3.0;

    for (let i = 0; i < this.pillarPulses.length; i++) {
      const slot = this.pillarPulses[i];
      if (!slot.active || i === this.pillarPulses.length - 1) {
        slot.active = true;
        slot.age = 0;
        slot.maxAge = 1.05;
        slot.mat.color.setRGB(r, g, b);
        slot.mat.opacity = 0.72;
        slot.mesh.position.set(pos.x, pos.y, pos.z);
        slot.mesh.scale.set(1, 1, 1);
        slot.mesh.visible = true;
        break;
      }
    }

    const sparks = Math.round(18 * this.burstScale());
    for (let i = 0; i < sparks; i++) {
      const th = (i / sparks) * Math.PI * 2;
      const spd = 6 + Math.random() * 8;
      this.emitParticle(this.additiveBatch, {
        x: pos.x,
        y: pos.y + 1.4,
        z: pos.z,
        vx: Math.cos(th) * spd,
        vy: 5 + Math.random() * 9,
        vz: Math.sin(th) * spd,
        r,
        g,
        b,
        a: 0.95,
        startSize: 0.42,
        endSize: 0.08,
        lifetime: 0.6 + Math.random() * 0.35,
        cell: 0,
        gravity: -4,
        drag: 1.5,
      });
    }
  }

  /** Syncs dynamic camera-facing projectile ribbon trails (discus cyan, grenade smoke, chaingun amber). */
  syncProjectileRibbons(projectiles: readonly ProjectileState[]): void {
    const activeIds = this.activeProjIds;
    activeIds.clear();
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.active) continue;
      activeIds.add(p.id);
      let entry = this.projTrails.get(p.id);
      if (!entry) {
        const maxPts = p.weapon === 'discus' ? 14 : p.weapon === 'grenade' ? 12 : 4;
        entry = { weapon: p.weapon, history: new RibbonRingHistory(maxPts), lastPush: -1 };
        entry.history.push(p.prevPos.x, p.prevPos.y, p.prevPos.z);
        this.projTrails.set(p.id, entry);
      }
      entry.history.push(p.pos.x, p.pos.y, p.pos.z);
    }

    for (const id of this.projTrails.keys()) {
      if (!activeIds.has(id)) {
        this.projTrails.delete(id);
      }
    }

    this.discusRibbon.activeQuads = 0;
    this.grenadeRibbon.activeQuads = 0;
    this.chaingunRibbon.activeQuads = 0;
    this.activeRibbonTrails = 0;

    this.tmpCam.copy(this.camera.position);

    for (const entry of this.projTrails.values()) {
      const len = entry.history.length;
      if (len < 2) continue;
      this.activeRibbonTrails++;

      const batch =
        entry.weapon === 'discus'
          ? this.discusRibbon
          : entry.weapon === 'grenade'
            ? this.grenadeRibbon
            : this.chaingunRibbon;

      const baseWidth = entry.weapon === 'discus' ? 0.36 : entry.weapon === 'grenade' ? 0.24 : 0.085;
      const cr = entry.weapon === 'discus' ? 0.45 : entry.weapon === 'grenade' ? 0.72 : 2.8;
      const cg = entry.weapon === 'discus' ? 2.25 : entry.weapon === 'grenade' ? 0.74 : 1.95;
      const cb = entry.weapon === 'discus' ? 2.95 : entry.weapon === 'grenade' ? 0.78 : 0.55;
      const baseA = entry.weapon === 'grenade' ? 0.38 : 0.88;

      for (let s = 0; s < len - 1; s++) {
        if (batch.activeQuads >= batch.maxQuads) break;
        entry.history.getPoint(s, this.tmpP0);
        entry.history.getPoint(s + 1, this.tmpP1);

        const t0 = s / (len - 1);
        const t1 = (s + 1) / (len - 1);
        const w0 = baseWidth * t0;
        const w1 = baseWidth * t1;
        const a0 = baseA * t0 * t0;
        const a1 = baseA * t1 * t1;

        this.tmpDir.set(
          this.tmpP1.x - this.tmpP0.x,
          this.tmpP1.y - this.tmpP0.y,
          this.tmpP1.z - this.tmpP0.z
        );
        if (this.tmpDir.lengthSq() < 1e-6) continue;

        this.tmpSide
          .set(
            this.tmpCam.x - this.tmpP1.x,
            this.tmpCam.y - this.tmpP1.y,
            this.tmpCam.z - this.tmpP1.z
          )
          .cross(this.tmpDir);
        if (this.tmpSide.lengthSq() < 1e-6) {
          this.tmpSide.set(0, 1, 0);
        } else {
          this.tmpSide.normalize();
        }

        const q = batch.activeQuads++;
        const vOff = q * 6;
        const sx = this.tmpSide.x;
        const sy = this.tmpSide.y;
        const sz = this.tmpSide.z;

        const ax = this.tmpP0.x - sx * w0, ay = this.tmpP0.y - sy * w0, az = this.tmpP0.z - sz * w0;
        const bx = this.tmpP0.x + sx * w0, by = this.tmpP0.y + sy * w0, bz = this.tmpP0.z + sz * w0;
        const cx = this.tmpP1.x - sx * w1, cy = this.tmpP1.y - sy * w1, cz = this.tmpP1.z - sz * w1;
        const dx = this.tmpP1.x + sx * w1, dy = this.tmpP1.y + sy * w1, dz = this.tmpP1.z + sz * w1;

        const writeV = (vi: number, x: number, y: number, z: number, u: number, v: number, a: number) => {
          const p3 = vi * 3;
          const c4 = vi * 4;
          const u2 = vi * 2;
          batch.positions[p3] = x;
          batch.positions[p3 + 1] = y;
          batch.positions[p3 + 2] = z;
          batch.colors[c4] = cr;
          batch.colors[c4 + 1] = cg;
          batch.colors[c4 + 2] = cb;
          batch.colors[c4 + 3] = a;
          batch.uvs[u2] = u;
          batch.uvs[u2 + 1] = v;
        };

        writeV(vOff + 0, ax, ay, az, t0, 0, a0);
        writeV(vOff + 1, bx, by, bz, t0, 1, a0);
        writeV(vOff + 2, cx, cy, cz, t1, 0, a1);
        writeV(vOff + 3, bx, by, bz, t0, 1, a0);
        writeV(vOff + 4, dx, dy, dz, t1, 1, a1);
        writeV(vOff + 5, cx, cy, cz, t1, 0, a1);
      }
    }

    this.commitRibbonBatch(this.discusRibbon);
    this.commitRibbonBatch(this.grenadeRibbon);
    this.commitRibbonBatch(this.chaingunRibbon);
  }

  private commitRibbonBatch(batch: RibbonBatch): void {
    const vertCount = batch.activeQuads * 6;
    batch.mesh.visible = vertCount > 0;
    batch.geo.setDrawRange(0, vertCount);
    if (vertCount > 0) {
      (batch.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      (batch.geo.attributes.aColor as THREE.BufferAttribute).needsUpdate = true;
      (batch.geo.attributes.uv as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  private updateParticleBatch(batch: ParticleBatch, dt: number): void {
    const cap = batch.allocator.capacity;
    let hadActive = false;

    batch.allocator.step(dt, (idx) => {
      batch.params[idx * 4] = 0;
      batch.colors[idx * 4 + 3] = 0;
      batch.dirty = true;
    });

    for (let i = 0; i < cap; i++) {
      if (!batch.allocator.active[i]) continue;
      hadActive = true;
      const i3 = i * 3;
      const i4 = i * 4;
      const t = Math.min(1, batch.allocator.age[i] / batch.allocator.maxAge[i]);
      const damp = Math.max(0, 1 - batch.drag[i] * dt);

      batch.vels[i3] *= damp;
      batch.vels[i3 + 1] = batch.vels[i3 + 1] * damp + batch.gravity[i] * dt;
      batch.vels[i3 + 2] *= damp;

      batch.centers[i3] += batch.vels[i3] * dt;
      batch.centers[i3 + 1] += batch.vels[i3 + 1] * dt;
      batch.centers[i3 + 2] += batch.vels[i3 + 2] * dt;

      const sz = batch.startSize[i] + (batch.endSize[i] - batch.startSize[i]) * t;
      batch.params[i4] = sz;
      batch.params[i4 + 1] += batch.rotSpeed[i] * dt;

      const fade = t < 0.12 ? t / 0.12 : 1 - (t - 0.12) / 0.88;
      batch.colors[i4 + 3] = batch.baseA[i] * Math.max(0, fade * fade);
    }

    batch.mesh.visible = hadActive || batch.allocator.count > 0;
    if (hadActive || batch.dirty) {
      batch.centerAttr.needsUpdate = true;
      batch.velAttr.needsUpdate = true;
      batch.colorAttr.needsUpdate = true;
      batch.paramAttr.needsUpdate = true;
      batch.dirty = false;
    }
  }

  update(dt: number): void {
    this.elapsed += dt;

    // Trauma decay
    const tRes = stepTraumaDecay(this.trauma, dt, 1.85);
    this.trauma = tRes.trauma;

    // GPU Particle batches
    this.updateParticleBatch(this.additiveBatch, dt);
    this.updateParticleBatch(this.alphaBatch, dt);

    // Fresnel explosion domes & shockwave rings
    for (let i = 0; i < this.explosions.length; i++) {
      const slot = this.explosions[i];
      if (!slot.active) continue;
      slot.age += dt;
      const t = slot.age / slot.maxAge;
      if (t >= 1) {
        slot.active = false;
        slot.domeMesh.visible = false;
        slot.ringMesh.visible = false;
        continue;
      }
      const easeOut = 1 - Math.pow(1 - t, 3);
      slot.domeMesh.scale.setScalar(0.5 + easeOut * slot.maxRadius);
      slot.domeMat.uniforms.uProgress.value = t;
      slot.domeMat.uniforms.uOpacity.value = 1 - t;

      slot.ringMesh.scale.setScalar(0.8 + easeOut * slot.maxRadius * 2.15);
      slot.ringMat.uniforms.uProgress.value = t;
      slot.ringMat.uniforms.uOpacity.value = 1 - t * 0.85;
    }

    // Dynamic explosion PointLights
    for (let i = 0; i < this.explosionLights.length; i++) {
      const l = this.explosionLights[i];
      if (!l.active) continue;
      l.age += dt;
      const t = l.age / l.maxAge;
      if (t >= 1) {
        l.active = false;
        l.light.intensity = 0;
        l.light.visible = false;
        continue;
      }
      l.light.intensity = l.peakIntensity * (1 - t) * (1 - t);
    }

    // Local muzzle light decay
    if (this.muzzleLight.visible) {
      this.muzzleLightAge += dt;
      const t = this.muzzleLightAge / this.muzzleLightDur;
      if (t >= 1) {
        this.muzzleLight.visible = false;
        this.muzzleLight.intensity = 0;
      } else {
        this.muzzleLight.intensity = this.muzzleLightPeak * (1 - t);
      }
    }

    // Surface Scorch Decals (fade out cleanly over final 3 seconds of 14s lifetime)
    let activeDecals = 0;
    for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
      const d = this.decals[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.maxAge) {
        d.active = false;
        continue;
      }
      const fade = d.age > d.maxAge - 3.0 ? Math.max(0, (d.maxAge - d.age) / 3.0) : 1.0;
      const sc = d.scale * fade;
      this.tmpScale.set(sc, sc, sc);
      this.tmpMat4.compose(d.pos, d.quat, this.tmpScale);
      this.decalMesh.setMatrixAt(activeDecals, this.tmpMat4);
      this.decalMesh.setColorAt(activeDecals, this.tmpColor.setRGB(1, 1, 1));
      activeDecals++;
    }
    this.decalMesh.count = activeDecals;
    this.decalMesh.visible = activeDecals > 0;
    if (activeDecals > 0) {
      this.decalMesh.instanceMatrix.needsUpdate = true;
      if (this.decalMesh.instanceColor) {
        this.decalMesh.instanceColor.needsUpdate = true;
      }
    }

    // Objective vertical flag pillar pulses
    for (let i = 0; i < this.pillarPulses.length; i++) {
      const p = this.pillarPulses[i];
      if (!p.active) continue;
      p.age += dt;
      const t = p.age / p.maxAge;
      if (t >= 1) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      const s = 1 + t * 2.2;
      p.mesh.scale.set(s, 1, s);
      p.mat.opacity = 0.72 * (1 - t) * (1 - t);
    }

    // World-wrapping GPU snowfall uniform update (zero CPU loop!)
    this.snowMat.uniforms.uCameraPos.value.copy(this.camera.position);
    this.snowMat.uniforms.uTime.value = this.elapsed;
  }

  getTelemetry(): VfxTelemetry {
    let activeExplosions = 0;
    for (let i = 0; i < this.explosions.length; i++) {
      if (this.explosions[i].active) activeExplosions++;
    }
    let activePillars = 0;
    for (let i = 0; i < this.pillarPulses.length; i++) {
      if (this.pillarPulses[i].active) activePillars++;
    }
    let vfxDrawCalls = 0;
    if (this.additiveBatch.mesh.visible) vfxDrawCalls++;
    if (this.alphaBatch.mesh.visible) vfxDrawCalls++;
    if (this.decalMesh.visible) vfxDrawCalls++;
    if (this.discusRibbon.mesh.visible) vfxDrawCalls++;
    if (this.grenadeRibbon.mesh.visible) vfxDrawCalls++;
    if (this.chaingunRibbon.mesh.visible) vfxDrawCalls++;
    if (this.snowMesh.visible) vfxDrawCalls++;
    vfxDrawCalls += activeExplosions * 2 + activePillars;

    return {
      additiveParticles: this.additiveBatch.allocator.count,
      alphaParticles: this.alphaBatch.allocator.count,
      activeRibbons: this.activeRibbonTrails,
      activeDecals: this.decalMesh.count,
      activeExplosions,
      vfxDrawCalls,
      trauma: Math.round(this.trauma * 1000) / 1000,
    };
  }

  clearAll(): void {
    this.additiveBatch.allocator.clear();
    this.additiveBatch.params.fill(0);
    this.additiveBatch.dirty = true;
    this.alphaBatch.allocator.clear();
    this.alphaBatch.params.fill(0);
    this.alphaBatch.dirty = true;
    for (const s of this.explosions) {
      s.active = false;
      s.domeMesh.visible = false;
      s.ringMesh.visible = false;
    }
    for (const l of this.explosionLights) {
      l.active = false;
      l.light.visible = false;
    }
    this.muzzleLight.visible = false;
    this.muzzleLight.intensity = 0;
    for (const p of this.pillarPulses) {
      p.active = false;
      p.mesh.visible = false;
    }
    for (const d of this.decals) d.active = false;
    this.decalMesh.count = 0;
    this.decalMesh.visible = false;
    this.projTrails.clear();
    this.discusRibbon.activeQuads = 0;
    this.grenadeRibbon.activeQuads = 0;
    this.chaingunRibbon.activeQuads = 0;
    this.commitRibbonBatch(this.discusRibbon);
    this.commitRibbonBatch(this.grenadeRibbon);
    this.commitRibbonBatch(this.chaingunRibbon);
    this.trauma = 0;
  }

  dispose(): void {
    this.atlas.dispose();
    this.scorchTex.dispose();
    this.additiveBatch.geo.dispose();
    this.additiveBatch.mat.dispose();
    this.alphaBatch.geo.dispose();
    this.alphaBatch.mat.dispose();
    this.domeGeo.dispose();
    this.ringGeo.dispose();
    this.pillarGeo.dispose();
    for (const s of this.explosions) {
      s.domeMat.dispose();
      s.ringMat.dispose();
    }
    this.decalMesh.geometry.dispose();
    (this.decalMesh.material as THREE.Material).dispose();
    this.discusRibbon.geo.dispose();
    this.discusRibbon.mat.dispose();
    this.grenadeRibbon.geo.dispose();
    this.grenadeRibbon.mat.dispose();
    this.chaingunRibbon.geo.dispose();
    this.chaingunRibbon.mat.dispose();
    this.snowGeo.dispose();
    this.snowMat.dispose();
    for (const p of this.pillarPulses) p.mat.dispose();
  }
}
