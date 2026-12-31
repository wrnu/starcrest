import * as THREE from 'three';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import type { GraphicsQuality, MapBiome, ProjectileState, SurfaceType, Team, Vec3, WeaponId } from './types';
import {
  createGpuParticleMaterial,
  createPyroFireballMaterial,
  createRibbonMaterial,
  createScorchDecalMaterial,
  createScorchDecalTexture,
  createSkiTrackMaterial,
  createSkiTrackTexture,
  createShockwaveRingMaterial,
  createSnowfallMaterial,
  createVfxAtlasTexture,
} from './vfxShaders';

const MAX_ADDITIVE_PARTICLES = 900;
const MAX_ALPHA_PARTICLES = 760;
const MAX_EXPLOSION_SLOTS = 5;
const LOBES_PER_EXPLOSION = 2;
const MAX_BEAMS = 12;
const MAX_EXPLOSION_LIGHTS = 2;
const MAX_SCORCH_DECALS = 32;
const MAX_SKI_TRACKS = 96;
const SKI_TRACK_LIFETIME_SEC = 7.0;
const MAX_SHELL_CASINGS = 24;
const SNOW_COUNT_HIGH = 900;
const SNOW_COUNT_BALANCED = 450;

export interface VfxTelemetry {
  activeParticles: number;
  activeAdditiveParticles: number;
  activeAlphaParticles: number;
  activeExplosions: number;
  activeDecals: number;
  activeSkiTracks: number;
  activeRibbonTrails: number;
  snowFlakeCount: number;
  trauma: number;
}

/**
 * Pure, unit-testable fixed-capacity ring allocator for GPU-instanced particles.
 */
export class ParticleRingAllocator {
  readonly capacity: number;
  readonly alive: Uint8Array;
  readonly age: Float32Array;
  readonly maxAge: Float32Array;
  private cursor = 0;
  private activeCount = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.alive = new Uint8Array(capacity);
    this.age = new Float32Array(capacity);
    this.maxAge = new Float32Array(capacity);
  }

  allocate(lifetime: number): number {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % this.capacity;
    if (this.alive[idx] === 0) {
      this.alive[idx] = 1;
      this.activeCount++;
    }
    this.age[idx] = 0;
    this.maxAge[idx] = Math.max(0.02, lifetime);
    return idx;
  }

  step(dt: number, onExpire?: (idx: number) => void): void {
    for (let i = 0; i < this.capacity; i++) {
      if (this.alive[i] === 0) continue;
      const nextAge = this.age[i] + dt;
      if (nextAge >= this.maxAge[i]) {
        this.alive[i] = 0;
        this.age[i] = 0;
        this.activeCount = Math.max(0, this.activeCount - 1);
        onExpire?.(i);
      } else {
        this.age[i] = nextAge;
      }
    }
  }

  clear(): void {
    this.alive.fill(0);
    this.age.fill(0);
    this.activeCount = 0;
    this.cursor = 0;
  }

  get count(): number {
    return this.activeCount;
  }
}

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

const UP_VEC = new THREE.Vector3(0, 1, 0);
const TMP_NORMAL = new THREE.Vector3();
const TMP_TWIST_Q = new THREE.Quaternion();
const TMP_AXIS_X = new THREE.Vector3(1, 0, 0);

export function normalizeImpactNormal(normal: Vec3): Vec3 {
  const len = Math.hypot(normal.x, normal.y, normal.z);
  if (!Number.isFinite(len) || len < 1e-4) {
    return { x: 0, y: 1, z: 0 };
  }
  return { x: normal.x / len, y: normal.y / len, z: normal.z / len };
}

export function computeDecalQuaternion(normal: Vec3, twistRad = 0, out = new THREE.Quaternion()): THREE.Quaternion {
  const n = normalizeImpactNormal(normal);
  TMP_NORMAL.set(n.x, n.y, n.z);
  const dot = UP_VEC.dot(TMP_NORMAL);
  if (dot < -0.9995) {
    out.setFromAxisAngle(TMP_AXIS_X, Math.PI);
  } else {
    out.setFromUnitVectors(UP_VEC, TMP_NORMAL);
  }
  if (twistRad !== 0) {
    TMP_TWIST_Q.setFromAxisAngle(TMP_NORMAL, twistRad);
    out.premultiply(TMP_TWIST_Q);
  }
  return out;
}

export function stepTraumaDecay(
  currentTrauma: number,
  dt: number,
  decayPerSec = 1.85
): { trauma: number; shake: number } {
  const next = Math.max(0, Math.min(1, currentTrauma - Math.max(0, dt) * decayPerSec));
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
  params: Float32Array;
  startSize: Float32Array;
  endSize: Float32Array;
  gravity: Float32Array;
  drag: Float32Array;
  rotSpeed: Float32Array;
  baseAlpha: Float32Array;
  startR: Float32Array;
  startG: Float32Array;
  startB: Float32Array;
  endR: Float32Array;
  endG: Float32Array;
  endB: Float32Array;
  bounce: Uint8Array;
  centerAttr: THREE.InstancedBufferAttribute;
  velAttr: THREE.InstancedBufferAttribute;
  colorAttr: THREE.InstancedBufferAttribute;
  paramAttr: THREE.InstancedBufferAttribute;
}

interface FireballLobe {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  offsetX: number;
  offsetY: number;
  offsetZ: number;
  riseSpeed: number;
  delay: number;
  scaleMul: number;
}

interface ExplosionSlot {
  lobes: FireballLobe[];
  ringMesh: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
  originX: number;
  originY: number;
  originZ: number;
  active: boolean;
  age: number;
  maxAge: number;
  maxRadius: number;
  isGrenade: boolean;
}

interface ExplosionLightSlot {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  maxAge: number;
  peakIntensity: number;
  seed: number;
}

interface ScorchDecalSlot {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  scale: number;
  mode: number; // 0 = fire/orange embers, 1 = plasma/cyan embers
}

interface SkiTrackSlot {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  biomeIdx: number;
}

interface ShellCasingSlot {
  active: boolean;
  age: number;
  maxAge: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  rot: THREE.Euler;
  rotVel: THREE.Vector3;
}

interface PillarPulseSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
}

interface RibbonBatch {
  mesh: THREE.Mesh;
  geo: THREE.BufferGeometry;
  mat: THREE.ShaderMaterial;
  positions: Float32Array;
  colors: Float32Array;
  posAttr: THREE.BufferAttribute;
  colAttr: THREE.BufferAttribute;
  maxQuads: number;
  quadCursor: number;
}

export class VfxSystem {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly atlas: THREE.CanvasTexture;
  private readonly scorchTex: THREE.CanvasTexture;
  private readonly skiTrackTex: THREE.CanvasTexture;

  private readonly additiveBatch: ParticleBatch;
  private readonly alphaBatch: ParticleBatch;

  private readonly fireballGeo: THREE.IcosahedronGeometry;
  private readonly ringGeo: THREE.PlaneGeometry;
  private readonly pillarGeo: THREE.CylinderGeometry;
  private readonly beamGeo: THREE.CylinderGeometry;
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly beamInst: THREE.InstancedMesh;
  private readonly beams: Array<{
    active: boolean;
    age: number;
    maxAge: number;
    baseRadius: number;
    length: number;
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    color: THREE.Color;
  }> = [];
  private readonly tmpBeamColor = new THREE.Color();
  private readonly tmpBeamStart = new THREE.Vector3();
  private readonly tmpBeamEnd = new THREE.Vector3();
  private readonly tmpBeamDir = new THREE.Vector3();
  private readonly tmpBeamUp = new THREE.Vector3(0, 1, 0);
  private readonly explosions: ExplosionSlot[] = [];
  private readonly explosionLights: ExplosionLightSlot[] = [];

  private readonly decalMesh: THREE.InstancedMesh;
  private readonly decalMat: THREE.ShaderMaterial;
  private readonly decalMetaAttr: THREE.InstancedBufferAttribute;
  private readonly decalMetaArr: Float32Array;
  private readonly decals: ScorchDecalSlot[] = [];
  private decalCursor = 0;

  private readonly skiTrackMesh: THREE.InstancedMesh;
  private readonly skiTrackMat: THREE.ShaderMaterial;
  private readonly skiTrackMetaAttr: THREE.InstancedBufferAttribute;
  private readonly skiTrackMetaArr: Float32Array;
  private readonly skiTracks: SkiTrackSlot[] = [];
  private skiTrackCursor = 0;
  private readonly tmpTrackFwd = new THREE.Vector3();
  private readonly tmpTrackRight = new THREE.Vector3();
  private readonly tmpTrackUp = new THREE.Vector3();
  private readonly tmpTrackBasis = new THREE.Matrix4();

  // Pooled 3D spinning brass shell casings for Chaingun
  private readonly shellMesh: THREE.InstancedMesh;
  private readonly shellGeo: THREE.CylinderGeometry;
  private readonly shellMat: THREE.MeshStandardMaterial;
  private readonly shells: ShellCasingSlot[] = [];
  private shellCursor = 0;

  private readonly discusRibbon: RibbonBatch;
  private readonly grenadeRibbon: RibbonBatch;
  private readonly chaingunRibbon: RibbonBatch;
  private readonly projTrails = new Map<number, { weapon: WeaponId; history: RibbonRingHistory; lastPush: number }>();

  private readonly snowMesh: THREE.Mesh;
  private readonly snowGeo: THREE.InstancedBufferGeometry;
  private readonly snowMat: THREE.ShaderMaterial;

  private readonly pillarPulses: PillarPulseSlot[] = [];

  private readonly muzzleLight: THREE.PointLight;
  private muzzleLightAge = 0;
  private muzzleLightDur = 0.065;
  private muzzleLightPeak = 0;

  private quality: GraphicsQuality = 'high';
  private map: MapDefinition = DEFAULT_MAP;
  private activeBiome: MapBiome = 'alpine';

  setBiome(biome: MapBiome): void {
    this.activeBiome = biome;
    this.snowMesh.visible = biome === 'alpine';
    this.clearSkiTracks();
  }

  clearSkiTracks(): void {
    for (let i = 0; i < this.skiTracks.length; i++) {
      this.skiTracks[i].active = false;
    }
    if (this.skiTrackMesh) {
      this.skiTrackMesh.count = 0;
      this.skiTrackMesh.visible = false;
    }
  }

  setMap(map: MapDefinition): void {
    this.map = map;
    this.setBiome(map.theme.biome);
  }
  private elapsed = 0;
  private trauma = 0;
  private activeRibbonTrails = 0;
  private calderaEmberAccum = 0;
  private calderaSteamAccum = 0;

  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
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
    this.skiTrackTex = createSkiTrackTexture();

    // 1 & 2. GPU-Instanced Particle Batches (2 draw calls total)
    this.additiveBatch = this.createParticleBatch(MAX_ADDITIVE_PARTICLES, true, 'VfxAdditiveParticles');
    this.alphaBatch = this.createParticleBatch(MAX_ALPHA_PARTICLES, false, 'VfxAlphaParticles');

    // 3. 8 Pooled Multi-Lobe 3D Simplex-FBM Blackbody Fireballs + Supersonic Mach Shockwave Rings
    this.fireballGeo = new THREE.IcosahedronGeometry(1, 3);
    this.ringGeo = new THREE.PlaneGeometry(2, 2);
    this.ringGeo.rotateX(-Math.PI / 2);

    const lobeConfigs = [
      { ox: 0.0, oy: 0.28, oz: 0.0, rise: 1.75, delay: 0.0, scaleMul: 1.06 },
      { ox: 0.34, oy: 0.82, oz: -0.24, rise: 3.05, delay: 0.04, scaleMul: 0.86 },
    ];

    for (let i = 0; i < MAX_EXPLOSION_SLOTS; i++) {
      const lobes: FireballLobe[] = [];
      for (let l = 0; l < LOBES_PER_EXPLOSION; l++) {
        const cfg = lobeConfigs[l];
        const mat = createPyroFireballMaterial();
        mat.uniforms.uSeed.value = i * 5.7 + l * 2.3;
        const mesh = new THREE.Mesh(this.fireballGeo, mat);
        mesh.visible = false;
        mesh.frustumCulled = true;
        this.scene.add(mesh);
        lobes.push({
          mesh,
          mat,
          offsetX: cfg.ox,
          offsetY: cfg.oy,
          offsetZ: cfg.oz,
          riseSpeed: cfg.rise,
          delay: cfg.delay,
          scaleMul: cfg.scaleMul,
        });
      }

      const ringMat = createShockwaveRingMaterial();
      const ringMesh = new THREE.Mesh(this.ringGeo, ringMat);
      ringMesh.visible = false;
      ringMesh.frustumCulled = true;
      this.scene.add(ringMesh);

      this.explosions.push({
        lobes,
        ringMesh,
        ringMat,
        originX: 0,
        originY: 0,
        originZ: 0,
        active: false,
        age: 0,
        maxAge: 0.85,
        maxRadius: 6,
        isGrenade: true,
      });
    }

    // 4 Pooled high-intensity dynamic explosion PointLights (up to 115 intensity, 44m range!)
    for (let i = 0; i < MAX_EXPLOSION_LIGHTS; i++) {
      const light = new THREE.PointLight(0xff8c2a, 0, 44, 1.5);
      light.visible = false;
      this.scene.add(light);
      this.explosionLights.push({
        light,
        active: false,
        age: 0,
        maxAge: 0.55,
        peakIntensity: 115,
        seed: i * 3.1,
      });
    }

    this.muzzleLight = new THREE.PointLight(0x7beeff, 0, 16, 1.6);
    this.muzzleLight.visible = false;
    this.scene.add(this.muzzleLight);

    // 4. 32-Slot Instanced Cooling-Ember Surface Scorch Decals (1 draw call)
    const decalGeo = new THREE.PlaneGeometry(1, 1);
    decalGeo.rotateX(-Math.PI / 2);
    this.decalMetaArr = new Float32Array(MAX_SCORCH_DECALS * 3);
    this.decalMetaAttr = new THREE.InstancedBufferAttribute(this.decalMetaArr, 3);
    this.decalMetaAttr.setUsage(THREE.DynamicDrawUsage);
    decalGeo.setAttribute('aDecalMeta', this.decalMetaAttr);

    this.decalMat = createScorchDecalMaterial(this.scorchTex);
    this.decalMesh = new THREE.InstancedMesh(decalGeo, this.decalMat, MAX_SCORCH_DECALS);
    this.decalMesh.frustumCulled = false;
    this.decalMesh.name = 'VfxScorchDecals';
    this.decalMesh.count = 0;
    for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
      this.decals.push({
        active: false,
        age: 0,
        maxAge: 16,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        scale: 0,
        mode: 0,
      });
      this.tmpMat4.makeScale(0, 0, 0);
      this.decalMesh.setMatrixAt(i, this.tmpMat4);
    }
    this.decalMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.decalMesh);

    // 4b. 96-Slot Biome-Tinted Instanced Terrain Ski Carve Tracks (1 DC when active, 0 when empty)
    const skiGeo = new THREE.PlaneGeometry(0.85, 2.3);
    skiGeo.rotateX(-Math.PI / 2);
    this.skiTrackMetaArr = new Float32Array(MAX_SKI_TRACKS * 3);
    this.skiTrackMetaAttr = new THREE.InstancedBufferAttribute(this.skiTrackMetaArr, 3);
    this.skiTrackMetaAttr.setUsage(THREE.DynamicDrawUsage);
    skiGeo.setAttribute('aTrackMeta', this.skiTrackMetaAttr);

    this.skiTrackMat = createSkiTrackMaterial(this.skiTrackTex);
    this.skiTrackMesh = new THREE.InstancedMesh(skiGeo, this.skiTrackMat, MAX_SKI_TRACKS);
    this.skiTrackMesh.frustumCulled = false;
    this.skiTrackMesh.name = 'VfxSkiTrackDecals';
    this.skiTrackMesh.count = 0;
    this.skiTrackMesh.visible = false;
    for (let i = 0; i < MAX_SKI_TRACKS; i++) {
      this.skiTracks.push({
        active: false,
        age: 0,
        maxAge: SKI_TRACK_LIFETIME_SEC,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        biomeIdx: 0,
      });
      this.tmpMat4.makeScale(0, 0, 0);
      this.skiTrackMesh.setMatrixAt(i, this.tmpMat4);
    }
    this.skiTrackMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.skiTrackMesh);

    // 5. Pooled 3D Spinning Metallic Brass Shell Casings (1 draw call, 24 casings)
    this.shellGeo = new THREE.CylinderGeometry(0.011, 0.012, 0.058, 8);
    this.shellMat = new THREE.MeshStandardMaterial({
      color: 0xe6b94c,
      emissive: new THREE.Color(0.45, 0.28, 0.06),
      emissiveIntensity: 0.45,
      metalness: 0.92,
      roughness: 0.22,
    });
    this.shellMesh = new THREE.InstancedMesh(this.shellGeo, this.shellMat, MAX_SHELL_CASINGS);
    this.shellMesh.frustumCulled = false;
    this.shellMesh.name = 'VfxBrassShells';
    this.shellMesh.count = 0;
    this.shellMesh.visible = false;
    for (let i = 0; i < MAX_SHELL_CASINGS; i++) {
      this.shells.push({
        active: false,
        age: 0,
        maxAge: 1.15,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        rot: new THREE.Euler(),
        rotVel: new THREE.Vector3(),
      });
      this.tmpMat4.makeScale(0, 0, 0);
      this.shellMesh.setMatrixAt(i, this.tmpMat4);
    }
    this.shellMesh.instanceMatrix.needsUpdate = true;
    this.scene.add(this.shellMesh);

    // 6. Dynamic Camera-Facing Projectile Ribbons (<= 3 draw calls)
    this.discusRibbon = this.createRibbonBatch(420, true, 'VfxDiscusRibbons');
    this.grenadeRibbon = this.createRibbonBatch(280, false, 'VfxGrenadeRibbons');
    this.chaingunRibbon = this.createRibbonBatch(220, true, 'VfxChaingunRibbons');

    // 7. World-Wrapping GPU Alpine Snowfall (1 draw call)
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

    // GPU-instanced Rail Laser & Repair beams (<= 1 draw call for all simultaneous beams)
    this.beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.beamInst = new THREE.InstancedMesh(this.beamGeo, this.beamMat, MAX_BEAMS);
    this.beamInst.count = 0;
    this.beamInst.visible = false;
    this.beamInst.frustumCulled = false;
    this.beamInst.castShadow = false;
    this.beamInst.receiveShadow = false;
    this.beamInst.name = 'VfxInstancedBeams';
    this.scene.add(this.beamInst);
    for (let i = 0; i < MAX_BEAMS; i++) {
      this.beams.push({
        active: false,
        age: 0,
        maxAge: 0.22,
        baseRadius: 0.08,
        length: 1,
        pos: new THREE.Vector3(),
        quat: new THREE.Quaternion(),
        color: new THREE.Color(0x52f2ff),
      });
    }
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
    mesh.renderOrder = additive ? 12 : 10;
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
      startSize: new Float32Array(capacity),
      endSize: new Float32Array(capacity),
      gravity: new Float32Array(capacity),
      drag: new Float32Array(capacity),
      rotSpeed: new Float32Array(capacity),
      baseAlpha: new Float32Array(capacity),
      startR: new Float32Array(capacity),
      startG: new Float32Array(capacity),
      startB: new Float32Array(capacity),
      endR: new Float32Array(capacity),
      endG: new Float32Array(capacity),
      endB: new Float32Array(capacity),
      bounce: new Uint8Array(capacity),
      centerAttr,
      velAttr,
      colorAttr,
      paramAttr,
    };
  }

  private createRibbonBatch(maxQuads: number, additive: boolean, name: string): RibbonBatch {
    const verts = maxQuads * 4;
    const positions = new Float32Array(verts * 3);
    const colors = new Float32Array(verts * 4);
    const uvs = new Float32Array(verts * 2);
    const indices = new Uint16Array(maxQuads * 6);

    for (let q = 0; q < maxQuads; q++) {
      const v0 = q * 4;
      uvs[(v0 + 0) * 2] = 0; uvs[(v0 + 0) * 2 + 1] = 0;
      uvs[(v0 + 1) * 2] = 0; uvs[(v0 + 1) * 2 + 1] = 1;
      uvs[(v0 + 2) * 2] = 1; uvs[(v0 + 2) * 2 + 1] = 0;
      uvs[(v0 + 3) * 2] = 1; uvs[(v0 + 3) * 2 + 1] = 1;

      const idx = q * 6;
      indices[idx + 0] = v0 + 0;
      indices[idx + 1] = v0 + 1;
      indices[idx + 2] = v0 + 2;
      indices[idx + 3] = v0 + 2;
      indices[idx + 4] = v0 + 1;
      indices[idx + 5] = v0 + 3;
    }

    const geo = new THREE.BufferGeometry();
    const posAttr = new THREE.BufferAttribute(positions, 3);
    const colAttr = new THREE.BufferAttribute(colors, 4);
    posAttr.setUsage(THREE.DynamicDrawUsage);
    colAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('aColor', colAttr);
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.setDrawRange(0, 0);

    const mat = createRibbonMaterial(additive);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.visible = false;
    mesh.name = name;
    mesh.renderOrder = additive ? 11 : 9;
    this.scene.add(mesh);

    return { mesh, geo, mat, positions, colors, posAttr, colAttr, maxQuads, quadCursor: 0 };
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
    return this.quality === 'high' ? 1.0 : 0.68;
  }

  private emitParticle(
    batch: ParticleBatch,
    opts: {
      x: number; y: number; z: number;
      vx: number; vy: number; vz: number;
      r: number; g: number; b: number; a: number;
      endR?: number; endG?: number; endB?: number;
      startSize: number; endSize: number;
      lifetime: number;
      cell: number;
      gravity?: number;
      drag?: number;
      rot?: number;
      rotSpeed?: number;
      stretch?: number;
      bounce?: boolean;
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
    batch.colors[i4] = opts.r;
    batch.colors[i4 + 1] = opts.g;
    batch.colors[i4 + 2] = opts.b;
    batch.colors[i4 + 3] = opts.a;
    batch.params[i4] = opts.startSize;
    batch.params[i4 + 1] = opts.rot ?? Math.random() * Math.PI * 2;
    batch.params[i4 + 2] = opts.cell;
    batch.params[i4 + 3] = opts.stretch ?? 0;

    batch.startSize[idx] = opts.startSize;
    batch.endSize[idx] = opts.endSize;
    batch.gravity[idx] = opts.gravity ?? 0;
    batch.drag[idx] = opts.drag ?? 0;
    batch.rotSpeed[idx] = opts.rotSpeed ?? 0;
    batch.baseAlpha[idx] = opts.a;
    batch.startR[idx] = opts.r;
    batch.startG[idx] = opts.g;
    batch.startB[idx] = opts.b;
    batch.endR[idx] = opts.endR ?? opts.r;
    batch.endG[idx] = opts.endG ?? opts.g;
    batch.endB[idx] = opts.endB ?? opts.b;
    batch.bounce[idx] = opts.bounce ? 1 : 0;
  }

  /**
   * 7-Stage Hollywood Cinema Detonation & Bullet Impact System (STARCREST-028):
   *   - Stage 1: Blinding HDR core flash + horizontal anamorphic lens streak + flickering 115-intensity PointLight
   *   - Stage 2: 3 staggered overlapping 3D Simplex-FBM blackbody pyroclastic fireball lobes (zero soap bubbles!)
   *   - Stage 3: Supersonic double-edge Mach shockwave ring + radial ground snow/dust blast skirt
   *   - Stage 4: Internally fire-lit rising billowing smoke column (cooling to opaque dark soot)
   *   - Stage 5: 55-75 terrain-bouncing molten sparks + tumbling dark shrapnel debris chunks
   *   - Stage 6: Glowing cooling-ember scorch crater decal cooling over 5.5s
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
    if (surface === 'snow' && this.activeBiome !== 'alpine') {
      surface = 'rock';
    }
    const nx = n.x;
    const ny = n.y;
    const nz = n.z;

    if (weapon === 'chaingun' || radius <= 0.1) {
      const count = Math.max(4, Math.round(9 * scale));
      if (surface === 'metal' || surface === 'rock') {
        // Blazing metallic ricochet spark shower + tiny impact flash
        this.emitParticle(this.additiveBatch, {
          x: pos.x + nx * 0.06,
          y: pos.y + ny * 0.06,
          z: pos.z + nz * 0.06,
          vx: 0, vy: 0, vz: 0,
          r: 3.4, g: 2.4, b: 1.0, a: 0.95,
          startSize: 0.42, endSize: 0.05,
          lifetime: 0.075, cell: 12,
        });
        for (let i = 0; i < count; i++) {
          const spd = 8 + Math.random() * 16;
          const th = Math.random() * Math.PI * 2;
          this.emitParticle(this.additiveBatch, {
            x: pos.x + nx * 0.08,
            y: pos.y + ny * 0.08,
            z: pos.z + nz * 0.08,
            vx: nx * spd * 0.55 + Math.cos(th) * spd * 0.72,
            vy: ny * spd * 0.65 + Math.random() * 6.5,
            vz: nz * spd * 0.55 + Math.sin(th) * spd * 0.72,
            r: 3.2, g: 2.0, b: 0.55, a: 0.96,
            startSize: 0.30, endSize: 0.06,
            lifetime: 0.22 + Math.random() * 0.24,
            cell: 10, gravity: -20, drag: 1.6, stretch: 1.65, bounce: true,
          });
        }
      } else {
        // Crisp snow/meadow impact geyser
        for (let i = 0; i < count; i++) {
          const spd = 2.8 + Math.random() * 6.5;
          const th = Math.random() * Math.PI * 2;
          this.emitParticle(this.alphaBatch, {
            x: pos.x + nx * 0.08,
            y: pos.y + ny * 0.08,
            z: pos.z + nz * 0.08,
            vx: nx * spd * 0.4 + Math.cos(th) * spd * 0.5,
            vy: ny * spd * 0.8 + 2.8 + Math.random() * 4.0,
            vz: nz * spd * 0.4 + Math.sin(th) * spd * 0.5,
            r: 0.84, g: 0.87, b: 0.91, a: 0.68,
            startSize: 0.48, endSize: 1.35,
            lifetime: 0.38 + Math.random() * 0.28,
            cell: 2 + (i % 4), gravity: -7.5, drag: 2.5,
            rotSpeed: (Math.random() - 0.5) * 3.5,
          });
        }
      }
      return;
    }

    const isGrenade = weapon === 'grenade';

    // Stage 1a: Blinding HDR core flash + horizontal cinema anamorphic lens flare streak
    this.emitParticle(this.additiveBatch, {
      x: pos.x + nx * 0.35,
      y: pos.y + ny * 0.35 + 0.5,
      z: pos.z + nz * 0.35,
      vx: 0, vy: 0.5, vz: 0,
      r: isGrenade ? 4.4 : 2.2,
      g: isGrenade ? 3.5 : 3.9,
      b: isGrenade ? 1.8 : 4.6,
      a: 1.0,
      startSize: isGrenade ? 5.6 : 4.4,
      endSize: isGrenade ? 9.5 : 7.2,
      lifetime: 0.095,
      cell: 0,
    });
    this.emitParticle(this.additiveBatch, {
      x: pos.x + nx * 0.35,
      y: pos.y + ny * 0.35 + 0.6,
      z: pos.z + nz * 0.35,
      vx: 0, vy: 0, vz: 0,
      r: isGrenade ? 3.8 : 1.5,
      g: isGrenade ? 2.4 : 3.6,
      b: isGrenade ? 0.9 : 4.4,
      a: 0.92,
      startSize: isGrenade ? 11.5 : 9.5,
      endSize: isGrenade ? 16.0 : 13.0,
      lifetime: 0.11,
      cell: 1,
      rot: 0,
    });

    // Stage 1b: Pooled high-intensity flickering dynamic PointLight
    for (let i = 0; i < this.explosionLights.length; i++) {
      const l = this.explosionLights[i];
      if (l.active) continue;
      l.active = true;
      l.age = 0;
      l.maxAge = isGrenade ? 0.62 : 0.44;
      l.peakIntensity = isGrenade ? 115 : 92;
      l.light.color.setHex(isGrenade ? 0xff8c2a : 0x4ef4ff);
      l.light.intensity = l.peakIntensity;
      l.light.position.set(pos.x + nx * 1.1, pos.y + ny * 1.1 + 0.8, pos.z + nz * 1.1);
      l.light.visible = true;
      break;
    }

    // Stage 2: 3 Staggered Overlapping 3D Simplex-FBM Blackbody Fireball Lobes + Mach Shockwave Ring
    for (let i = 0; i < this.explosions.length; i++) {
      const slot = this.explosions[i];
      if (slot.active) continue;
      slot.active = true;
      slot.age = 0;
      slot.maxAge = isGrenade ? 0.88 : 0.62;
      slot.maxRadius = Math.max(3.4, radius * (isGrenade ? 0.56 : 0.46));
      slot.originX = pos.x;
      slot.originY = pos.y + 0.35;
      slot.originZ = pos.z;
      slot.isGrenade = isGrenade;

      for (let l = 0; l < slot.lobes.length; l++) {
        const lobe = slot.lobes[l];
        lobe.mat.uniforms.uMode.value = isGrenade ? 0.0 : 1.0;
        lobe.mat.uniforms.uProgress.value = 0.0;
        lobe.mat.uniforms.uDispScale.value = isGrenade ? 0.52 : 0.38;
        lobe.mesh.position.set(
          slot.originX + lobe.offsetX * slot.maxRadius * 0.45,
          slot.originY + lobe.offsetY,
          slot.originZ + lobe.offsetZ * slot.maxRadius * 0.45
        );
        lobe.mesh.scale.setScalar(0.35);
        lobe.mesh.rotation.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
        lobe.mesh.visible = true;
      }

      if (isGrenade) {
        slot.ringMat.uniforms.uColor.value.setRGB(3.2, 1.45, 0.32);
      } else {
        slot.ringMat.uniforms.uColor.value.setRGB(0.75, 2.8, 3.6);
      }
      slot.ringMesh.position.set(pos.x + nx * 0.14, pos.y + ny * 0.14, pos.z + nz * 0.14);
      computeDecalQuaternion(n, 0, slot.ringMesh.quaternion);
      slot.ringMesh.scale.setScalar(0.9);
      slot.ringMesh.visible = true;
      break;
    }

    // Stage 3: Radial ground-hugging snow / alpine dust blast skirt (14-18 clouds whipping outward!)
    const skirtCount = Math.round((isGrenade ? 18 : 14) * scale);
    for (let i = 0; i < skirtCount; i++) {
      const th = (i / skirtCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      const spd = (isGrenade ? 11 : 9) + Math.random() * 9;
      this.emitParticle(this.alphaBatch, {
        x: pos.x + Math.cos(th) * 0.8,
        y: pos.y + 0.35,
        z: pos.z + Math.sin(th) * 0.8,
        vx: Math.cos(th) * spd,
        vy: 1.2 + Math.random() * 2.2,
        vz: Math.sin(th) * spd,
        r: surface === 'snow' ? 0.84 : 0.46,
        g: surface === 'snow' ? 0.88 : 0.45,
        b: surface === 'snow' ? 0.92 : 0.44,
        a: 0.68,
        startSize: isGrenade ? 1.8 : 1.35,
        endSize: isGrenade ? 4.8 : 3.6,
        lifetime: 0.65 + Math.random() * 0.45,
        cell: 2 + (i % 4),
        gravity: -1.2,
        drag: 3.1,
        rotSpeed: (Math.random() - 0.5) * 2.6,
      });
    }

    // Stage 4a: Roaring inner flame-tongue / plasma-arc bursts (cells 6..9 / 15)
    const firePuffs = Math.round((isGrenade ? 16 : 14) * scale);
    for (let i = 0; i < firePuffs; i++) {
      const th = Math.random() * Math.PI * 2;
      const spd = 2.8 + Math.random() * 7.5;
      this.emitParticle(this.additiveBatch, {
        x: pos.x + (Math.random() - 0.5) * 1.4,
        y: pos.y + 0.4 + Math.random() * 1.1,
        z: pos.z + (Math.random() - 0.5) * 1.4,
        vx: Math.cos(th) * spd,
        vy: 3.2 + Math.random() * 7.5,
        vz: Math.sin(th) * spd,
        r: isGrenade ? 3.4 : 0.75,
        g: isGrenade ? 1.55 : 2.7,
        b: isGrenade ? 0.25 : 3.6,
        endR: isGrenade ? 1.1 : 0.35,
        endG: isGrenade ? 0.22 : 1.1,
        endB: isGrenade ? 0.05 : 2.4,
        a: 0.88,
        startSize: isGrenade ? 1.8 : 1.5,
        endSize: isGrenade ? 4.6 : 3.6,
        lifetime: 0.26 + Math.random() * 0.26,
        cell: isGrenade ? 6 + (i % 4) : (i % 2 === 0 ? 15 : 6 + (i % 4)),
        gravity: 2.8,
        drag: 2.4,
        rotSpeed: (Math.random() - 0.5) * 4.5,
      });
    }

    // Stage 4b: Internally Fire-Lit Billowing Smoke Column (24-32 clouds transitioning to dark rolling soot!)
    const smokeCount = Math.round((isGrenade ? 22 : 16) * scale);
    for (let i = 0; i < smokeCount; i++) {
      const th = Math.random() * Math.PI * 2;
      const spd = 1.6 + Math.random() * 5.8;
      this.emitParticle(this.alphaBatch, {
        x: pos.x + (Math.random() - 0.5) * 1.6,
        y: pos.y + 0.5 + Math.random() * 1.4,
        z: pos.z + (Math.random() - 0.5) * 1.6,
        vx: Math.cos(th) * spd,
        vy: (isGrenade ? 5.2 : 3.4) + Math.random() * 5.5,
        vz: Math.sin(th) * spd,
        // Warm fiery/cyan internal underglow early -> cools into dense dark smoke (<= 0.35 lum, never blooms!)
        r: isGrenade ? 0.62 : 0.20,
        g: isGrenade ? 0.26 : 0.48,
        b: isGrenade ? 0.09 : 0.66,
        endR: isGrenade ? 0.14 : 0.18,
        endG: isGrenade ? 0.14 : 0.24,
        endB: isGrenade ? 0.15 : 0.30,
        a: isGrenade ? 0.84 : 0.64,
        startSize: isGrenade ? 1.9 : 1.35,
        endSize: isGrenade ? 5.6 : 3.9,
        lifetime: (isGrenade ? 1.35 : 0.85) + Math.random() * 0.65,
        cell: 2 + (i % 4),
        gravity: 1.4,
        drag: 1.95,
        rotSpeed: (Math.random() - 0.5) * 2.0,
      });
    }

    // Stage 5a: 55-75 Terrain-Bouncing Molten Shrapnel & Sparks (physically bounce off getHeight!)
    const sparkCount = Math.round((isGrenade ? 72 : 56) * scale);
    for (let i = 0; i < sparkCount; i++) {
      const th = Math.random() * Math.PI * 2;
      const elev = Math.random() * 1.25 - 0.05;
      const spd = (isGrenade ? 14 : 12) + Math.random() * (isGrenade ? 28 : 24);
      this.emitParticle(this.additiveBatch, {
        x: pos.x + nx * 0.2,
        y: pos.y + ny * 0.2 + 0.2,
        z: pos.z + nz * 0.2,
        vx: Math.cos(th) * Math.cos(elev) * spd + nx * 3.5,
        vy: Math.sin(elev) * spd + ny * 5 + 4.5,
        vz: Math.sin(th) * Math.cos(elev) * spd + nz * 3.5,
        r: isGrenade ? 3.5 : 0.75,
        g: isGrenade ? 1.75 : 2.85,
        b: isGrenade ? 0.35 : 3.6,
        endR: isGrenade ? 1.8 : 0.35,
        endG: isGrenade ? 0.45 : 1.4,
        endB: isGrenade ? 0.08 : 2.6,
        a: 0.98,
        startSize: isGrenade ? 0.54 : 0.46,
        endSize: 0.10,
        lifetime: 0.48 + Math.random() * 0.62,
        cell: 10,
        gravity: -24,
        drag: 0.95,
        stretch: 1.9,
        bounce: true,
      });
    }

    // Stage 5b: Tumbling Jagged Shrapnel / Rock Debris Chunks (cell 14, bounce off terrain!)
    const debrisCount = Math.round((isGrenade ? 18 : 10) * scale);
    for (let i = 0; i < debrisCount; i++) {
      const th = Math.random() * Math.PI * 2;
      const spd = 7 + Math.random() * 14;
      this.emitParticle(this.alphaBatch, {
        x: pos.x,
        y: pos.y + 0.35,
        z: pos.z,
        vx: Math.cos(th) * spd,
        vy: 8 + Math.random() * 12,
        vz: Math.sin(th) * spd,
        r: 0.16,
        g: 0.16,
        b: 0.18,
        a: 0.92,
        startSize: 0.34 + Math.random() * 0.28,
        endSize: 0.24,
        lifetime: 0.85 + Math.random() * 0.55,
        cell: 14,
        gravity: -22,
        drag: 0.5,
        rotSpeed: (Math.random() - 0.5) * 9.0,
        bounce: true,
      });
    }

    // Stage 6: Glowing Cooling-Ember Scorch Crater Decal
    this.spawnScorchDecal(pos, n, isGrenade ? 5.2 : 3.9, isGrenade ? 0 : 1);
  }

  spawnSkiTrack(pos: Vec3, normal: Vec3, vel: Vec3): void {
    const horizSpd = Math.hypot(vel.x, vel.z);
    if (horizSpd < 1.0) return;
    const slot = this.skiTracks[this.skiTrackCursor];
    this.skiTrackCursor = (this.skiTrackCursor + 1) % MAX_SKI_TRACKS;

    const n = normalizeImpactNormal(normal);
    this.tmpTrackUp.set(n.x, n.y, n.z).normalize();
    this.tmpTrackFwd.set(vel.x, 0, vel.z).normalize();
    const dotUp = this.tmpTrackFwd.dot(this.tmpTrackUp);
    this.tmpTrackFwd.addScaledVector(this.tmpTrackUp, -dotUp);
    if (this.tmpTrackFwd.lengthSq() < 1e-4) {
      this.tmpTrackFwd.set(0, 0, -1);
    } else {
      this.tmpTrackFwd.normalize();
    }
    this.tmpTrackRight.crossVectors(this.tmpTrackUp, this.tmpTrackFwd).normalize();
    this.tmpTrackFwd.crossVectors(this.tmpTrackRight, this.tmpTrackUp).normalize();
    this.tmpTrackBasis.makeBasis(this.tmpTrackRight, this.tmpTrackUp, this.tmpTrackFwd);

    slot.active = true;
    slot.age = 0;
    slot.maxAge = SKI_TRACK_LIFETIME_SEC;
    slot.pos.set(pos.x + n.x * 0.04, pos.y + n.y * 0.04, pos.z + n.z * 0.04);
    slot.quat.setFromRotationMatrix(this.tmpTrackBasis);
    slot.biomeIdx =
      this.activeBiome === 'caldera'
        ? 3
        : this.activeBiome === 'mesa'
          ? 2
          : this.activeBiome === 'canyon'
            ? 1
            : 0;
  }

  spawnScorchDecal(pos: Vec3, normal: Vec3, scale = 3.8, mode = 0): void {
    const slot = this.decals[this.decalCursor];
    this.decalCursor = (this.decalCursor + 1) % MAX_SCORCH_DECALS;
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 16.0;
    slot.mode = mode;
    const len = Math.hypot(normal.x, normal.y, normal.z) || 1;
    slot.pos.set(
      pos.x + (normal.x / len) * 0.06,
      pos.y + (normal.y / len) * 0.06,
      pos.z + (normal.z / len) * 0.06
    );
    computeDecalQuaternion(normal, Math.random() * Math.PI * 2, slot.quat);
    slot.scale = scale;
  }

  /** Spawns a spinning physical 3D metallic brass shell casing from Chaingun breech. */
  spawnShellCasing(ejectPos: Vec3, rightDir: Vec3, forwardDir: Vec3): void {
    const slot = this.shells[this.shellCursor];
    this.shellCursor = (this.shellCursor + 1) % MAX_SHELL_CASINGS;
    slot.active = true;
    slot.age = 0;
    slot.maxAge = 1.15;
    slot.pos.set(ejectPos.x, ejectPos.y, ejectPos.z);
    const rSpd = 2.6 + Math.random() * 1.6;
    const fSpd = 0.4 + (Math.random() - 0.5) * 1.1;
    slot.vel.set(
      rightDir.x * rSpd + forwardDir.x * fSpd,
      1.6 + Math.random() * 1.2,
      rightDir.z * rSpd + forwardDir.z * fSpd
    );
    slot.rot.set(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28);
    slot.rotVel.set(
      (Math.random() - 0.5) * 24,
      (Math.random() - 0.5) * 24,
      (Math.random() - 0.5) * 24
    );
  }

  /** Thin rising heat-smoke wisp from overheating Chaingun barrels or muzzle. */
  spawnBarrelHeatWisp(pos: Vec3): void {
    this.emitParticle(this.alphaBatch, {
      x: pos.x + (Math.random() - 0.5) * 0.06,
      y: pos.y + 0.02,
      z: pos.z + (Math.random() - 0.5) * 0.06,
      vx: (Math.random() - 0.5) * 0.35,
      vy: 0.7 + Math.random() * 0.45,
      vz: (Math.random() - 0.5) * 0.35,
      r: 0.72, g: 0.76, b: 0.80, a: 0.24,
      startSize: 0.14, endSize: 0.52,
      lifetime: 0.55 + Math.random() * 0.25,
      cell: 2 + Math.floor(Math.random() * 4),
      gravity: 0.35, drag: 1.4,
      rotSpeed: (Math.random() - 0.5) * 1.8,
    });
  }

  /** Ambient watchtower cryo-steam exhaust wisp (STARCREST-029). */
  spawnSteamWisp(pos: Vec3): void {
    this.emitParticle(this.alphaBatch, {
      x: pos.x + (Math.random() - 0.5) * 0.25,
      y: pos.y,
      z: pos.z + (Math.random() - 0.5) * 0.25,
      vx: 0.8 + (Math.random() - 0.5) * 0.4,
      vy: 1.6 + Math.random() * 1.1,
      vz: 0.5 + (Math.random() - 0.5) * 0.4,
      r: 0.82, g: 0.87, b: 0.92, a: 0.30,
      startSize: 0.65, endSize: 2.35,
      lifetime: 1.7 + Math.random() * 0.7,
      cell: 2 + Math.floor(Math.random() * 4),
      gravity: 0.35, drag: 0.9,
      rotSpeed: (Math.random() - 0.5) * 1.1,
    });
  }

  /**
   * World-space muzzle light, muzzle smoke wisp, sparks, and 3rd-person muzzle star flash.
   * (1st-person viewmodel 3D star muzzle flash is rendered in viewmodelScene for 100% barrel alignment!)
   */
  spawnBeam(
    from: Vec3,
    to: Vec3,
    colorHex: number,
    radius = 0.075,
    duration = 0.24
  ): void {
    let slot = this.beams.find((b) => !b.active);
    if (!slot) slot = this.beams[0];
    this.tmpBeamStart.set(from.x, from.y, from.z);
    this.tmpBeamEnd.set(to.x, to.y, to.z);
    this.tmpBeamDir.subVectors(this.tmpBeamEnd, this.tmpBeamStart);
    const len = this.tmpBeamDir.length();
    if (len < 0.05) return;

    slot.active = true;
    slot.age = 0;
    slot.maxAge = duration;
    slot.baseRadius = radius;
    slot.length = len;
    slot.color.setHex(colorHex);
    slot.pos.addVectors(this.tmpBeamStart, this.tmpBeamEnd).multiplyScalar(0.5);
    this.tmpBeamDir.divideScalar(len);
    slot.quat.setFromUnitVectors(this.tmpBeamUp, this.tmpBeamDir);
  }

  spawnLaserBeam(from: Vec3, to: Vec3, team: Team): void {
    const col = team === 'crimson_talon' ? 0xff7a4d : 0x52f6ff;
    this.spawnBeam(from, to, col, 0.065, 0.26);
    // Impact spark flash at beam endpoint
    this.emitParticle(this.additiveBatch, {
      x: to.x, y: to.y, z: to.z,
      vx: 0, vy: 1.5, vz: 0,
      r: team === 'crimson_talon' ? 3.4 : 0.9,
      g: team === 'crimson_talon' ? 1.5 : 3.1,
      b: team === 'crimson_talon' ? 0.6 : 3.6,
      a: 0.95,
      startSize: 0.95, endSize: 0.1,
      lifetime: 0.16, cell: 12,
    });
  }

  spawnRepairBeam(from: Vec3, to: Vec3): void {
    this.spawnBeam(from, to, 0x38ff8c, 0.09, 0.08);
    this.emitParticle(this.additiveBatch, {
      x: to.x, y: to.y, z: to.z,
      vx: (Math.random() - 0.5) * 2.5,
      vy: 1.5 + Math.random() * 2.0,
      vz: (Math.random() - 0.5) * 2.5,
      r: 0.4, g: 3.0, b: 1.5, a: 0.85,
      startSize: 0.35, endSize: 0.06,
      lifetime: 0.22, cell: 12,
    });
  }

  spawnElfBeam(from: Vec3, to: Vec3, team: Team): void {
    const col = team === 'crimson_talon' ? 0xd462ff : 0x5ef0ff;
    this.spawnBeam(from, to, col, 0.11, 0.11);
    for (let i = 0; i < 3; i++) {
      this.emitParticle(this.additiveBatch, {
        x: to.x, y: to.y, z: to.z,
        vx: (Math.random() - 0.5) * 6.5,
        vy: (Math.random() - 0.3) * 5.0,
        vz: (Math.random() - 0.5) * 6.5,
        r: 1.6, g: 2.2, b: 4.0, a: 0.9,
        startSize: 0.42, endSize: 0.05,
        lifetime: 0.16, cell: 12,
      });
    }
  }

  spawnTargeterBeam(from: Vec3, to: Vec3, team: Team): void {
    const col = team === 'crimson_talon' ? 0xffaa44 : 0x44ff99;
    this.spawnBeam(from, to, col, 0.032, 0.12);
    this.emitParticle(this.additiveBatch, {
      x: to.x, y: to.y, z: to.z,
      vx: 0, vy: 0.5, vz: 0,
      r: 0.8, g: 3.5, b: 1.4, a: 0.9,
      startSize: 0.7, endSize: 0.12,
      lifetime: 0.14, cell: 12,
    });
  }

  spawnBlasterRicochet(pos: Vec3, normal: Vec3 = { x: 0, y: 1, z: 0 }): void {
    for (let i = 0; i < 6; i++) {
      this.emitParticle(this.additiveBatch, {
        x: pos.x, y: pos.y, z: pos.z,
        vx: normal.x * 5 + (Math.random() - 0.5) * 8,
        vy: normal.y * 5 + (Math.random() - 0.5) * 8,
        vz: normal.z * 5 + (Math.random() - 0.5) * 8,
        r: 4.0, g: 0.8, b: 1.9, a: 0.95,
        startSize: 0.36, endSize: 0.04,
        lifetime: 0.18, cell: 12,
      });
    }
  }

  spawnMuzzleFlash(
    muzzleWorldPos: Vec3,
    forwardDir: Vec3,
    weapon: WeaponId,
    isLocal: boolean,
    ejectPos?: Vec3,
    rightDir?: Vec3
  ): void {
    const isDiscus = weapon === 'discus' || weapon === 'laser';
    const isMortar = weapon === 'mortar';
    const isGrenade = weapon === 'grenade' || weapon === 'plasma';
    const r = isMortar ? 0.55 : isDiscus ? 0.75 : isGrenade ? 3.0 : 3.2;
    const g = isMortar ? 3.2 : isDiscus ? 2.85 : isGrenade ? 1.65 : 2.25;
    const b = isMortar ? 1.15 : isDiscus ? 3.6 : isGrenade ? 0.42 : 0.62;

    if (!isLocal) {
      // Crisp jagged star flash on 3rd-person firing bots
      this.emitParticle(this.additiveBatch, {
        x: muzzleWorldPos.x,
        y: muzzleWorldPos.y,
        z: muzzleWorldPos.z,
        vx: forwardDir.x * 2,
        vy: forwardDir.y * 2,
        vz: forwardDir.z * 2,
        r, g, b, a: 0.96,
        startSize: isDiscus ? 0.85 : isGrenade ? 0.95 : 0.72,
        endSize: 0.12,
        lifetime: 0.068,
        cell: 12,
        drag: 4,
      });
    }

    // Crisp velocity-stretched muzzle sparks / plasma rail wisps
    const sparkN = isLocal ? 4 : 3;
    for (let i = 0; i < sparkN; i++) {
      this.emitParticle(this.additiveBatch, {
        x: muzzleWorldPos.x + forwardDir.x * 0.10,
        y: muzzleWorldPos.y + forwardDir.y * 0.10,
        z: muzzleWorldPos.z + forwardDir.z * 0.10,
        vx: forwardDir.x * (9 + Math.random() * 12) + (Math.random() - 0.5) * 4.5,
        vy: forwardDir.y * (9 + Math.random() * 12) + (Math.random() - 0.5) * 4.5,
        vz: forwardDir.z * (9 + Math.random() * 12) + (Math.random() - 0.5) * 4.5,
        r, g, b, a: 0.92,
        startSize: isLocal ? 0.18 : 0.28,
        endSize: 0.04,
        lifetime: 0.085,
        cell: isDiscus ? 13 : 10,
        drag: 3,
        stretch: 1.5,
      });
    }

    // Subtle curling propellant smoke puff for Grenade & Chaingun
    if (isGrenade || (!isDiscus && Math.random() < 0.45)) {
      this.emitParticle(this.alphaBatch, {
        x: muzzleWorldPos.x + forwardDir.x * 0.14,
        y: muzzleWorldPos.y + forwardDir.y * 0.14,
        z: muzzleWorldPos.z + forwardDir.z * 0.14,
        vx: forwardDir.x * (isGrenade ? 3.2 : 1.8) + (Math.random() - 0.5) * 0.8,
        vy: forwardDir.y * 2.0 + 0.65,
        vz: forwardDir.z * (isGrenade ? 3.2 : 1.8) + (Math.random() - 0.5) * 0.8,
        r: 0.68, g: 0.70, b: 0.74, a: isGrenade ? 0.42 : 0.22,
        startSize: isGrenade ? 0.34 : 0.18,
        endSize: isGrenade ? 1.25 : 0.58,
        lifetime: isGrenade ? 0.65 : 0.38,
        cell: 2 + Math.floor(Math.random() * 4),
        gravity: 0.5, drag: 2.8,
        rotSpeed: (Math.random() - 0.5) * 2.5,
      });
    }

    if (isLocal) {
      this.muzzleLight.color.setHex(isDiscus ? 0x52f2ff : isGrenade ? 0xff9a38 : 0xffcf60);
      this.muzzleLight.position.set(muzzleWorldPos.x, muzzleWorldPos.y, muzzleWorldPos.z);
      this.muzzleLightPeak = isDiscus ? 18 : isGrenade ? 22 : 14;
      this.muzzleLight.intensity = this.muzzleLightPeak;
      this.muzzleLight.visible = true;
      this.muzzleLightAge = 0;
      this.muzzleLightDur = 0.068;

      // Eject physical 3D spinning metallic brass shell casing from Chaingun breech!
      if (weapon === 'chaingun' && ejectPos && rightDir) {
        this.spawnShellCasing(ejectPos, rightDir, forwardDir);
      }
    }
  }

  /** Surface-aware ski carve rooster-tail spray behind skiing troopers. */
  spawnLandingDust(pos: Vec3, impactSpeed: number, surface: SurfaceType = 'snow'): void {
    if (surface === 'snow' && this.activeBiome !== 'alpine') {
      surface = 'rock';
    }
    const count = Math.min(8, Math.max(3, Math.round(impactSpeed * 0.45 * this.burstScale())));
    const isDust = surface === 'rock' || surface === 'metal' || this.activeBiome !== 'alpine';
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.6;
      const spd = 1.8 + Math.random() * Math.min(6.0, impactSpeed * 0.32);
      this.emitParticle(this.alphaBatch, {
        x: pos.x + Math.cos(ang) * 0.35,
        y: pos.y + 0.14,
        z: pos.z + Math.sin(ang) * 0.35,
        vx: Math.cos(ang) * spd,
        vy: 1.2 + Math.random() * 2.2,
        vz: Math.sin(ang) * spd,
        r: isDust ? 0.78 : 0.88,
        g: isDust ? 0.68 : 0.91,
        b: isDust ? 0.56 : 0.96,
        a: 0.52,
        startSize: 0.38,
        endSize: 1.35,
        lifetime: 0.45 + Math.random() * 0.28,
        cell: 4,
        gravity: -3.5,
        drag: 2.8,
        stretch: 0,
      });
    }
  }

  spawnSkiSpray(pos: Vec3, vel: Vec3, surface: SurfaceType, carveIntensity: number): void {
    if (surface === 'snow' && this.activeBiome !== 'alpine') {
      surface = 'rock';
    }
    const speed = Math.hypot(vel.x, vel.z);
    if (speed < 12) return;
    const inv = 1 / speed;
    const backX = -vel.x * inv;
    const backZ = -vel.z * inv;
    const rightX = -backZ;
    const rightZ = backX;
    const count = Math.max(1, Math.round((2 + Math.min(2, carveIntensity * 2)) * this.burstScale()));

    for (let i = 0; i < count; i++) {
      const side = (Math.random() - 0.5) * 1.4;
      if (surface === 'metal' || surface === 'rock') {
        this.emitParticle(this.additiveBatch, {
          x: pos.x + rightX * side * 0.45,
          y: pos.y + 0.12,
          z: pos.z + rightZ * side * 0.45,
          vx: backX * (5 + Math.random() * 5) + rightX * side * 3,
          vy: 1.5 + Math.random() * 2.5,
          vz: backZ * (5 + Math.random() * 5) + rightZ * side * 3,
          r: 2.6, g: 1.7, b: 0.45, a: 0.9,
          startSize: 0.24, endSize: 0.05,
          lifetime: 0.22 + Math.random() * 0.14,
          cell: 10, gravity: -16, drag: 1.5, stretch: 1.4,
        });
      } else {
        const isGrass = surface === 'grass';
        const isMesa = this.activeBiome === 'mesa';
        const isCanyon = this.activeBiome === 'canyon';
        const isCaldera = this.activeBiome === 'caldera';
        this.emitParticle(this.alphaBatch, {
          x: pos.x + rightX * side * 0.5,
          y: pos.y + 0.22,
          z: pos.z + rightZ * side * 0.5,
          vx: backX * (3.5 + Math.random() * 4) + rightX * side * 2.5,
          vy: 1.2 + Math.random() * 2.2,
          vz: backZ * (3.5 + Math.random() * 4) + rightZ * side * 2.5,
          r: isCaldera ? 0.34 : isMesa ? 0.78 : isCanyon ? 0.46 : isGrass ? 0.55 : 0.85,
          g: isCaldera ? 0.26 : isMesa ? 0.52 : isCanyon ? 0.50 : isGrass ? 0.62 : 0.88,
          b: isCaldera ? 0.24 : isMesa ? 0.30 : isCanyon ? 0.48 : isGrass ? 0.52 : 0.92,
          a: 0.56,
          startSize: 0.42,
          endSize: 1.35 + carveIntensity * 0.45,
          lifetime: 0.42 + Math.random() * 0.25,
          cell: 2 + (i % 4),
          gravity: -2.2, drag: 2.4,
          rotSpeed: (Math.random() - 0.5) * 3,
        });
      }
    }
  }

  spawnJetEmber(pos: Vec3, vel: Vec3): void {
    this.emitParticle(this.additiveBatch, {
      x: pos.x + (Math.random() - 0.5) * 0.35,
      y: pos.y + 0.95,
      z: pos.z + (Math.random() - 0.5) * 0.35,
      vx: vel.x * 0.18 + (Math.random() - 0.5) * 2.2,
      vy: -5.5 - Math.random() * 3.5,
      vz: vel.z * 0.18 + (Math.random() - 0.5) * 2.2,
      r: 0.65, g: 2.35, b: 3.1, a: 0.9,
      startSize: 0.30, endSize: 0.06,
      lifetime: 0.24 + Math.random() * 0.16,
      cell: 10, gravity: -4, drag: 2.0, stretch: 1.3,
    });
  }

  spawnRepairMote(pos: Vec3, radiusScale = 1.0): void {
    const th = Math.random() * Math.PI * 2;
    const rad = (0.6 + Math.random() * 2.4) * radiusScale;
    this.emitParticle(this.additiveBatch, {
      x: pos.x + Math.cos(th) * rad,
      y: pos.y + 0.35,
      z: pos.z + Math.sin(th) * rad,
      vx: -Math.sin(th) * 1.1,
      vy: 2.2 + Math.random() * 1.6,
      vz: Math.cos(th) * 1.1,
      r: 0.32, g: 2.45, b: 1.25, a: 0.88,
      startSize: 0.26, endSize: 0.08,
      lifetime: 0.85 + Math.random() * 0.4,
      cell: 0, gravity: 0.4, drag: 0.6,
    });
  }

  spawnFlagBurst(pos: Vec3, team: Team): void {
    const isCrimson = team === 'crimson_talon';
    const r = isCrimson ? 2.7 : 0.45;
    const g = isCrimson ? 0.65 : 2.15;
    const b = isCrimson ? 0.42 : 2.9;

    for (let i = 0; i < this.pillarPulses.length; i++) {
      const slot = this.pillarPulses[i];
      if (!slot.active || i === this.pillarPulses.length - 1) {
        slot.active = true;
        slot.age = 0;
        slot.maxAge = 1.15;
        slot.mesh.position.set(pos.x, pos.y, pos.z);
        slot.mesh.scale.set(1, 1, 1);
        slot.mat.color.setRGB(r, g, b);
        slot.mat.opacity = 0.72;
        slot.mesh.visible = true;
        break;
      }
    }

    const count = Math.round(34 * this.burstScale());
    for (let i = 0; i < count; i++) {
      const th = (i / count) * Math.PI * 2;
      const spd = 4 + Math.random() * 11;
      this.emitParticle(this.additiveBatch, {
        x: pos.x, y: pos.y + 1.5, z: pos.z,
        vx: Math.cos(th) * spd,
        vy: 5 + Math.random() * 12,
        vz: Math.sin(th) * spd,
        r, g, b, a: 0.95,
        startSize: 0.46, endSize: 0.08,
        lifetime: 0.55 + Math.random() * 0.4,
        cell: 10, gravity: -8, drag: 1.1, stretch: 1.35,
      });
    }
  }

  syncProjectileRibbons(projectiles: readonly ProjectileState[]): void {
    this.activeProjIds.clear();
    this.discusRibbon.quadCursor = 0;
    this.grenadeRibbon.quadCursor = 0;
    this.chaingunRibbon.quadCursor = 0;

    const camPos = this.camera.position;

    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.active) continue;
      this.activeProjIds.add(p.id);

      let entry = this.projTrails.get(p.id);
      if (!entry) {
        const cap =
          p.weapon === 'discus'
            ? 16
            : p.weapon === 'grenade' || p.weapon === 'mortar'
              ? 14
              : p.weapon === 'plasma'
                ? 10
                : 5;
        entry = { weapon: p.weapon, history: new RibbonRingHistory(cap), lastPush: -1 };
        entry.history.push(p.prevPos.x, p.prevPos.y, p.prevPos.z);
        entry.history.push(p.pos.x, p.pos.y, p.pos.z);
        this.projTrails.set(p.id, entry);
      } else {
        const interval = p.weapon === 'chaingun' ? 0.008 : p.weapon === 'plasma' ? 0.012 : 0.015;
        if (this.elapsed - entry.lastPush >= interval) {
          entry.history.push(p.pos.x, p.pos.y, p.pos.z);
          entry.lastPush = this.elapsed;
        }
      }

      const len = entry.history.length;
      if (len < 2) continue;

      const batch =
        p.weapon === 'discus' || p.weapon === 'mortar' || p.weapon === 'plasma'
          ? this.discusRibbon
          : p.weapon === 'grenade'
            ? this.grenadeRibbon
            : this.chaingunRibbon;

      let halfWidthBase = 0.095;
      let rCol = 3.2;
      let gCol = 2.25;
      let bCol = 0.75;
      let aMax = 0.88;
      if (p.weapon === 'discus') {
        halfWidthBase = 0.40;
        rCol = 0.62;
        gCol = 2.85;
        bCol = 3.55;
        aMax = 0.94;
      } else if (p.weapon === 'mortar') {
        halfWidthBase = 0.38;
        rCol = 0.45;
        gCol = 3.10;
        bCol = 1.05;
        aMax = 0.90;
      } else if (p.weapon === 'plasma') {
        halfWidthBase = 0.24;
        rCol = 3.30;
        gCol = 1.55;
        bCol = 0.35;
        aMax = 0.92;
      } else if (p.weapon === 'grenade') {
        halfWidthBase = 0.34;
        rCol = 0.72;
        gCol = 0.74;
        bCol = 0.78;
        aMax = 0.44;
      }

      for (let s = 0; s < len - 1; s++) {
        if (batch.quadCursor >= batch.maxQuads) break;
        entry.history.getPoint(s, this.tmpP0);
        entry.history.getPoint(s + 1, this.tmpP1);

        this.tmpDir.set(
          this.tmpP1.x - this.tmpP0.x,
          this.tmpP1.y - this.tmpP0.y,
          this.tmpP1.z - this.tmpP0.z
        );
        if (this.tmpDir.lengthSq() < 1e-6) continue;
        this.tmpDir.normalize();

        this.tmpCam.set(
          camPos.x - this.tmpP1.x,
          camPos.y - this.tmpP1.y,
          camPos.z - this.tmpP1.z
        );
        this.tmpSide.crossVectors(this.tmpDir, this.tmpCam);
        if (this.tmpSide.lengthSq() < 1e-6) continue;
        this.tmpSide.normalize();

        const f0 = s / (len - 1);
        const f1 = (s + 1) / (len - 1);
        const w0 = halfWidthBase * (0.14 + 0.86 * f0);
        const w1 = halfWidthBase * (0.14 + 0.86 * f1);
        const a0 = aMax * f0 * f0;
        const a1 = aMax * f1 * f1;

        const q = batch.quadCursor++;
        const vBase = q * 4;
        const pArr = batch.positions;
        const cArr = batch.colors;

        pArr[(vBase + 0) * 3]     = this.tmpP0.x - this.tmpSide.x * w0;
        pArr[(vBase + 0) * 3 + 1] = this.tmpP0.y - this.tmpSide.y * w0;
        pArr[(vBase + 0) * 3 + 2] = this.tmpP0.z - this.tmpSide.z * w0;

        pArr[(vBase + 1) * 3]     = this.tmpP0.x + this.tmpSide.x * w0;
        pArr[(vBase + 1) * 3 + 1] = this.tmpP0.y + this.tmpSide.y * w0;
        pArr[(vBase + 1) * 3 + 2] = this.tmpP0.z + this.tmpSide.z * w0;

        pArr[(vBase + 2) * 3]     = this.tmpP1.x - this.tmpSide.x * w1;
        pArr[(vBase + 2) * 3 + 1] = this.tmpP1.y - this.tmpSide.y * w1;
        pArr[(vBase + 2) * 3 + 2] = this.tmpP1.z - this.tmpSide.z * w1;

        pArr[(vBase + 3) * 3]     = this.tmpP1.x + this.tmpSide.x * w1;
        pArr[(vBase + 3) * 3 + 1] = this.tmpP1.y + this.tmpSide.y * w1;
        pArr[(vBase + 3) * 3 + 2] = this.tmpP1.z + this.tmpSide.z * w1;

        for (let k = 0; k < 4; k++) {
          const a = k < 2 ? a0 : a1;
          cArr[(vBase + k) * 4]     = rCol;
          cArr[(vBase + k) * 4 + 1] = gCol;
          cArr[(vBase + k) * 4 + 2] = bCol;
          cArr[(vBase + k) * 4 + 3] = a;
        }
      }
    }

    for (const id of this.projTrails.keys()) {
      if (!this.activeProjIds.has(id)) {
        this.projTrails.delete(id);
      }
    }
    this.activeRibbonTrails = this.projTrails.size;

    this.commitRibbonBatch(this.discusRibbon);
    this.commitRibbonBatch(this.grenadeRibbon);
    this.commitRibbonBatch(this.chaingunRibbon);
  }

  private commitRibbonBatch(batch: RibbonBatch): void {
    const hasQuads = batch.quadCursor > 0;
    batch.mesh.visible = hasQuads;
    batch.geo.setDrawRange(0, batch.quadCursor * 6);
    if (hasQuads) {
      batch.posAttr.needsUpdate = true;
      batch.colAttr.needsUpdate = true;
    }
  }

  private updateParticleBatch(batch: ParticleBatch, dt: number): void {
    const alloc = batch.allocator;
    alloc.step(dt, (expiredIdx) => {
      batch.params[expiredIdx * 4] = 0;
      batch.colors[expiredIdx * 4 + 3] = 0;
    });

    const cap = alloc.capacity;
    let dirty = false;
    for (let i = 0; i < cap; i++) {
      if (alloc.alive[i] === 0) continue;
      dirty = true;
      const i3 = i * 3;
      const i4 = i * 4;
      const t = alloc.age[i] / alloc.maxAge[i];

      const dragFactor = Math.max(0, 1 - batch.drag[i] * dt);
      batch.vels[i3] *= dragFactor;
      batch.vels[i3 + 1] = batch.vels[i3 + 1] * dragFactor + batch.gravity[i] * dt;
      batch.vels[i3 + 2] *= dragFactor;

      let nx = batch.centers[i3] + batch.vels[i3] * dt;
      let ny = batch.centers[i3 + 1] + batch.vels[i3 + 1] * dt;
      let nz = batch.centers[i3 + 2] + batch.vels[i3 + 2] * dt;

      // Physical terrain bounce for molten sparks & shrapnel debris!
      if (batch.bounce[i] === 1 && batch.vels[i3 + 1] < 0) {
        const groundY = this.map.getHeight(nx, nz) + 0.08;
        if (ny < groundY) {
          ny = groundY;
          batch.vels[i3 + 1] = -batch.vels[i3 + 1] * 0.42;
          batch.vels[i3] *= 0.68;
          batch.vels[i3 + 2] *= 0.68;
        }
      }

      batch.centers[i3] = nx;
      batch.centers[i3 + 1] = ny;
      batch.centers[i3 + 2] = nz;

      batch.params[i4] = batch.startSize[i] + (batch.endSize[i] - batch.startSize[i]) * t;
      batch.params[i4 + 1] += batch.rotSpeed[i] * dt;

      // Smooth color cooling (e.g. fire-lit orange smoke cooling into dark soot!)
      const cT = Math.min(1, t * 2.1);
      batch.colors[i4] = batch.startR[i] + (batch.endR[i] - batch.startR[i]) * cT;
      batch.colors[i4 + 1] = batch.startG[i] + (batch.endG[i] - batch.startG[i]) * cT;
      batch.colors[i4 + 2] = batch.startB[i] + (batch.endB[i] - batch.startB[i]) * cT;

      const fade = t < 0.14 ? t / 0.14 : Math.max(0, 1 - (t - 0.14) / 0.86);
      batch.colors[i4 + 3] = batch.baseAlpha[i] * fade;
    }

    batch.mesh.visible = alloc.count > 0;
    if (dirty || alloc.count === 0) {
      batch.centerAttr.needsUpdate = true;
      batch.velAttr.needsUpdate = true;
      batch.colorAttr.needsUpdate = true;
      batch.paramAttr.needsUpdate = true;
    }
  }

  update(dt: number): void {
    this.elapsed += dt;

    const tRes = stepTraumaDecay(this.trauma, dt, 1.85);
    this.trauma = tRes.trauma;

    this.updateParticleBatch(this.additiveBatch, dt);
    this.updateParticleBatch(this.alphaBatch, dt);

    // Multi-lobe pyroclastic fireballs & Mach shockwave rings
    for (let i = 0; i < this.explosions.length; i++) {
      const slot = this.explosions[i];
      if (!slot.active) continue;
      slot.age += dt;
      const t = slot.age / slot.maxAge;
      if (t >= 1) {
        slot.active = false;
        for (let l = 0; l < slot.lobes.length; l++) {
          slot.lobes[l].mesh.visible = false;
        }
        slot.ringMesh.visible = false;
        continue;
      }

      for (let l = 0; l < slot.lobes.length; l++) {
        const lobe = slot.lobes[l];
        const lt = Math.max(0, Math.min(1, (slot.age - lobe.delay) / Math.max(0.15, slot.maxAge - lobe.delay)));
        const lEase = 1 - Math.pow(1 - lt, 3);
        const rad = (0.45 + lEase * slot.maxRadius) * lobe.scaleMul;
        lobe.mesh.scale.setScalar(rad);
        lobe.mesh.position.set(
          slot.originX + lobe.offsetX * slot.maxRadius * (0.28 + lEase * 0.42),
          slot.originY + lobe.offsetY + lEase * lobe.riseSpeed * (slot.isGrenade ? 1.15 : 0.65),
          slot.originZ + lobe.offsetZ * slot.maxRadius * (0.28 + lEase * 0.42)
        );
        lobe.mat.uniforms.uProgress.value = lt;
      }

      const ringT = Math.min(1, t * 1.65);
      slot.ringMesh.visible = ringT < 1;
      if (ringT < 1) {
        const ringEase = 1 - Math.pow(1 - ringT, 2.6);
        slot.ringMesh.scale.setScalar(0.9 + ringEase * slot.maxRadius * 3.1);
        slot.ringMat.uniforms.uProgress.value = ringT;
        slot.ringMat.uniforms.uOpacity.value = 1 - ringT * 0.85;
      }
    }

    // Flickering organic explosion PointLights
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
      const flicker = 0.84 + 0.16 * Math.sin(this.elapsed * 48.0 + l.seed);
      l.light.intensity = l.peakIntensity * (1 - t) * (1 - t) * flicker;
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

    // Cooling-Ember Surface Scorch Decals (embers cool 1.0 -> 0.0 over 5.5s, soot fades over final 3s)
    let activeDecals = 0;
    for (let i = 0; i < MAX_SCORCH_DECALS; i++) {
      const d = this.decals[i];
      if (!d.active) continue;
      d.age += dt;
      if (d.age >= d.maxAge) {
        d.active = false;
        continue;
      }
      const opacity = d.age > d.maxAge - 3.0 ? Math.max(0, (d.maxAge - d.age) / 3.0) : 0.92;
      const emberHeat = Math.max(0, 1.0 - d.age / 5.5);
      this.tmpScale.set(d.scale, d.scale, d.scale);
      this.tmpMat4.compose(d.pos, d.quat, this.tmpScale);
      this.decalMesh.setMatrixAt(activeDecals, this.tmpMat4);
      this.decalMetaArr[activeDecals * 3] = emberHeat * emberHeat;
      this.decalMetaArr[activeDecals * 3 + 1] = d.mode;
      this.decalMetaArr[activeDecals * 3 + 2] = opacity;
      activeDecals++;
    }
    this.decalMesh.count = activeDecals;
    this.decalMesh.visible = activeDecals > 0;
    if (activeDecals > 0) {
      this.decalMesh.instanceMatrix.needsUpdate = true;
      this.decalMetaAttr.needsUpdate = true;
    }

    // Biome-Tinted Terrain Ski Carve Tracks (7.0s lifetime, smooth fade over final 2.5s)
    let activeSkiTracks = 0;
    for (let i = 0; i < MAX_SKI_TRACKS; i++) {
      const tr = this.skiTracks[i];
      if (!tr.active) continue;
      tr.age += dt;
      if (tr.age >= tr.maxAge) {
        tr.active = false;
        continue;
      }
      const rem = tr.maxAge - tr.age;
      const alphaScale = rem < 2.5 ? Math.max(0, rem / 2.5) : 1.0;
      this.tmpScale.set(1, 1, 1);
      this.tmpMat4.compose(tr.pos, tr.quat, this.tmpScale);
      this.skiTrackMesh.setMatrixAt(activeSkiTracks, this.tmpMat4);
      this.skiTrackMetaArr[activeSkiTracks * 3] = tr.age / tr.maxAge;
      this.skiTrackMetaArr[activeSkiTracks * 3 + 1] = alphaScale;
      this.skiTrackMetaArr[activeSkiTracks * 3 + 2] = tr.biomeIdx;
      activeSkiTracks++;
    }
    this.skiTrackMesh.count = activeSkiTracks;
    this.skiTrackMesh.visible = activeSkiTracks > 0;
    if (activeSkiTracks > 0) {
      this.skiTrackMesh.instanceMatrix.needsUpdate = true;
      this.skiTrackMetaAttr.needsUpdate = true;
    }

    // 3D Spinning Metallic Brass Shell Casings
    let activeShells = 0;
    for (let i = 0; i < MAX_SHELL_CASINGS; i++) {
      const sh = this.shells[i];
      if (!sh.active) continue;
      sh.age += dt;
      if (sh.age >= sh.maxAge) {
        sh.active = false;
        continue;
      }
      sh.vel.y -= 16.5 * dt;
      sh.pos.x += sh.vel.x * dt;
      sh.pos.y += sh.vel.y * dt;
      sh.pos.z += sh.vel.z * dt;
      const gy = this.map.getHeight(sh.pos.x, sh.pos.z) + 0.03;
      if (sh.pos.y < gy && sh.vel.y < 0) {
        sh.pos.y = gy;
        sh.vel.y = -sh.vel.y * 0.35;
        sh.vel.x *= 0.6;
        sh.vel.z *= 0.6;
        sh.rotVel.multiplyScalar(0.5);
      }
      sh.rot.x += sh.rotVel.x * dt;
      sh.rot.y += sh.rotVel.y * dt;
      sh.rot.z += sh.rotVel.z * dt;
      this.tmpQuat.setFromEuler(sh.rot);
      this.tmpScale.setScalar(1.0);
      this.tmpMat4.compose(sh.pos, this.tmpQuat, this.tmpScale);
      this.shellMesh.setMatrixAt(activeShells, this.tmpMat4);
      activeShells++;
    }
    this.shellMesh.count = activeShells;
    this.shellMesh.visible = activeShells > 0;
    if (activeShells > 0) {
      this.shellMesh.instanceMatrix.needsUpdate = true;
    }

    // Decay & pack active Rail Laser / Repair beams into 1 InstancedMesh draw call
    let activeBeams = 0;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      if (!b.active) continue;
      b.age += dt;
      if (b.age >= b.maxAge) {
        b.active = false;
        continue;
      }
      const fade = Math.max(0, 1 - b.age / b.maxAge);
      const r = b.baseRadius * (0.45 + 0.55 * fade);
      this.tmpScale.set(r, b.length, r);
      this.tmpMat4.compose(b.pos, b.quat, this.tmpScale);
      this.beamInst.setMatrixAt(activeBeams, this.tmpMat4);
      this.tmpBeamColor.copy(b.color).multiplyScalar(fade * 1.45);
      this.beamInst.setColorAt(activeBeams, this.tmpBeamColor);
      activeBeams++;
    }
    this.beamInst.count = activeBeams;
    this.beamInst.visible = activeBeams > 0;
    if (activeBeams > 0) {
      this.beamInst.instanceMatrix.needsUpdate = true;
      if (this.beamInst.instanceColor) this.beamInst.instanceColor.needsUpdate = true;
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
      p.mat.opacity = (1 - t) * 0.72;
    }

    // Starfall Caldera ambient rising volcanic embers & geothermal steam wisps (0 extra DC!)
    if (this.activeBiome === 'caldera') {
      this.calderaEmberAccum += dt;
      if (this.calderaEmberAccum >= 0.08) {
        this.calderaEmberAccum = 0;
        const cam = this.camera.position;
        const emberCount = this.quality === 'balanced' ? 1 : 2;
        for (let e = 0; e < emberCount; e++) {
          const ex = cam.x + (Math.random() - 0.5) * 68;
          const ez = cam.z + (Math.random() - 0.5) * 68;
          const gy = this.map.getHeight(ex, ez);
          const ey = Math.max(gy + 0.6, cam.y - 12 + Math.random() * 20);
          this.emitParticle(this.additiveBatch, {
            x: ex,
            y: ey,
            z: ez,
            vx: (Math.random() - 0.5) * 1.4,
            vy: 1.4 + Math.random() * 2.1,
            vz: (Math.random() - 0.5) * 1.4,
            r: 2.8,
            g: 1.05 + Math.random() * 0.55,
            b: 0.18,
            a: 0.85,
            startSize: 0.16 + Math.random() * 0.14,
            endSize: 0.04,
            lifetime: 1.8 + Math.random() * 1.4,
            cell: 10,
            gravity: 1.6,
            drag: 0.35,
            stretch: 0.6,
          });
        }
      }
      this.calderaSteamAccum += dt;
      if (this.calderaSteamAccum >= 0.55) {
        this.calderaSteamAccum = 0;
        const ang = Math.random() * Math.PI * 2;
        const rad = 32 + Math.random() * 155;
        const sx = Math.cos(ang) * rad;
        const sz = Math.sin(ang) * rad;
        const sy = this.map.getHeight(sx, sz);
        if (sy < 11.5) {
          this.spawnSteamWisp({ x: sx, y: sy + 0.4, z: sz });
        }
      }
    }

    this.snowMat.uniforms.uCameraPos.value.copy(this.camera.position);
    this.snowMat.uniforms.uTime.value = this.elapsed;
  }

  getTelemetry(): VfxTelemetry {
    let activeExplosions = 0;
    for (let i = 0; i < this.explosions.length; i++) {
      if (this.explosions[i].active) activeExplosions++;
    }
    let activeDecals = 0;
    for (let i = 0; i < this.decals.length; i++) {
      if (this.decals[i].active) activeDecals++;
    }
    let activeSkiTracks = 0;
    for (let i = 0; i < this.skiTracks.length; i++) {
      if (this.skiTracks[i].active) activeSkiTracks++;
    }
    const addCount = this.additiveBatch.allocator.count;
    const alphaCount = this.alphaBatch.allocator.count;
    return {
      activeParticles: addCount + alphaCount,
      activeAdditiveParticles: addCount,
      activeAlphaParticles: alphaCount,
      activeExplosions,
      activeDecals,
      activeSkiTracks,
      activeRibbonTrails: this.activeRibbonTrails,
      snowFlakeCount: this.snowMesh.visible ? this.snowGeo.instanceCount : 0,
      trauma: Math.round(this.trauma * 1000) / 1000,
    };
  }

  clearAll(): void {
    this.additiveBatch.allocator.clear();
    this.alphaBatch.allocator.clear();
    this.additiveBatch.params.fill(0);
    this.additiveBatch.colors.fill(0);
    this.additiveBatch.paramAttr.needsUpdate = true;
    this.additiveBatch.colorAttr.needsUpdate = true;
    this.alphaBatch.params.fill(0);
    this.alphaBatch.colors.fill(0);
    this.alphaBatch.paramAttr.needsUpdate = true;
    this.alphaBatch.colorAttr.needsUpdate = true;
    this.additiveBatch.mesh.visible = false;
    this.alphaBatch.mesh.visible = false;
    this.muzzleLight.visible = false;
    this.muzzleLight.intensity = 0;
    this.muzzleLightAge = 0;
    for (const s of this.explosions) {
      s.active = false;
      for (const l of s.lobes) l.mesh.visible = false;
      s.ringMesh.visible = false;
    }
    for (const l of this.explosionLights) {
      l.active = false;
      l.light.intensity = 0;
      l.light.visible = false;
    }
    for (const d of this.decals) d.active = false;
    this.decalMesh.count = 0;
    this.decalMesh.visible = false;
    this.clearSkiTracks();
    for (const sh of this.shells) sh.active = false;
    this.shellMesh.count = 0;
    this.shellMesh.visible = false;
    for (const p of this.pillarPulses) {
      p.active = false;
      p.mesh.visible = false;
    }
    for (const b of this.beams) {
      b.active = false;
    }
    this.beamInst.count = 0;
    this.beamInst.visible = false;
    this.projTrails.clear();
    this.activeRibbonTrails = 0;
    this.discusRibbon.mesh.visible = false;
    this.grenadeRibbon.mesh.visible = false;
    this.chaingunRibbon.mesh.visible = false;
    this.trauma = 0;
  }

  dispose(): void {
    this.atlas.dispose();
    this.scorchTex.dispose();
    this.skiTrackTex.dispose();
    this.additiveBatch.geo.dispose();
    this.additiveBatch.mat.dispose();
    this.alphaBatch.geo.dispose();
    this.alphaBatch.mat.dispose();
    this.fireballGeo.dispose();
    this.ringGeo.dispose();
    this.pillarGeo.dispose();
    this.beamGeo.dispose();
    this.beamMat.dispose();
    for (const s of this.explosions) {
      for (const l of s.lobes) l.mat.dispose();
      s.ringMat.dispose();
    }
    for (const p of this.pillarPulses) p.mat.dispose();
    this.decalMesh.geometry.dispose();
    this.decalMat.dispose();
    this.skiTrackMesh.geometry.dispose();
    this.skiTrackMat.dispose();
    this.shellGeo.dispose();
    this.shellMat.dispose();
    this.discusRibbon.geo.dispose();
    this.discusRibbon.mat.dispose();
    this.grenadeRibbon.geo.dispose();
    this.grenadeRibbon.mat.dispose();
    this.chaingunRibbon.geo.dispose();
    this.chaingunRibbon.mat.dispose();
    this.snowGeo.dispose();
    this.snowMat.dispose();
  }
}
