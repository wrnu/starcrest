import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  RenderPass,
  ToneMappingEffect,
  ToneMappingMode,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import {
  cloneAssetScene,
  cloneTeamModel,
  disposeGameAssets,
  type GameAssets,
  type ModelKey,
} from './assets';
import { ARMOR_CLASSES, BASE_GEOMETRY } from './config';
import { DEFAULT_MAP, type MapDefinition } from './maps';
import { getMapScenery } from './scenery';
import { MODE_META } from './modes';
import type { GhostSample } from './timeTrialGhost';
import type { BaseSystemsState } from './baseSystems';
import type { AudioTelemetry } from './audio';
import type { TelemetrySessionReport } from './telemetry';
import type { VoiceLoadedStats } from './voice';
import {
  applyAerialPerspectiveFog,
  applyThemeToAtmosphereUniforms,
  buildSeamlessAlpineVistaGeometry,
  createAtmosphereUniforms,
  type AtmosphereUniforms,
} from './atmosphere';
import {
  createGlowSpriteTexture,
  createMicroDetailTexture,
  createPhotorealisticTerrainMaterial,
  enhanceMetalPbrMaterial,
  injectAlpineSurfaceShader,
  type PhotorealisticTerrainMaterial,
} from './materials';
import {
  createFilmicGradeEffect,
  createHdrSanitizeEffect,
  patchBloomEffect,
  patchN8AOPass,
} from './postfxGuard';

export { buildSeamlessAlpineVistaGeometry };
import { getSurfaceType } from './surface';

import { TacticalObjectsRenderer } from './tacticalVisuals';
import { VfxSystem, type VfxTelemetry } from './vfx';
import { createJetpackFlameMaterial, createMuzzleStarMaterial } from './vfxShaders';
import {
  bindTrooperRig,
  createTrooperAnimState,
  triggerTrooperCelebrate,
  triggerTrooperHitFlinch,
  triggerTrooperRecoil,
  updateTrooperAnimation,
  type TrooperAnimState,
  type TrooperRigNodes,
} from './trooperAnim';
import type {
  ActorState,
  MapBiome,
  ArmorClassId,
  BeaconState,
  DeployableState,
  DroppedPackState,
  FlagState,
  GameModeId,
  MineState,
  ModeRuntimeState,
  PaintedTargetState,
  GraphicsQuality,
  ProjectileState,
  SurfaceType,
  Team,
  TurretKind,
  Vec3,
  VehicleKind,
  WeaponId,
  WorldColliders,
} from './types';
import type { VehicleState } from './vehicles';

export interface RenderStats {
  calls: number;
  triangles: number;
  textures: number;
  geometries: number;
  quality: GraphicsQuality;
  csmCascades: number;
  n8aoEnabled: boolean;
  ktx2Loaded: boolean;
  hdrLoaded: boolean;
}

export type TestFxKind = 'discus_blast' | 'grenade_blast' | 'skyshot' | 'damage_left' | 'voice_comm' | 'chaingun_fire';

export interface CameraFxOffsets {
  roll: number;
  shakePitch: number;
  shakeYaw: number;
  shakeRoll: number;
  dipY: number;
}

export interface NetDebugTelemetry {
  netMode: 'offline' | 'multiplayer';
  netState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  roomCode: string;
  pingMs: number;
  botBackfill: boolean;
  humanCount: number;
  ackSeq: number;
  interpDelayMs: number;
  reconcileErrorM: number;
}

export interface StarcrestDebugApi {
  getRenderStats: () => RenderStats;
  setShowcaseCamera: (
    pos: [number, number, number],
    lookAt: [number, number, number]
  ) => void;
  clearShowcaseCamera: () => void;
  readonly audio: AudioTelemetry | null;
  getAudioTelemetry: () => AudioTelemetry | null;
  readonly vfx: VfxTelemetry;
  readonly netMode: 'offline' | 'multiplayer';
  readonly netState: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  readonly roomCode: string;
  readonly pingMs: number;
  readonly botBackfill: boolean;
  readonly humanCount: number;
  readonly ackSeq: number;
  readonly interpDelayMs: number;
  readonly reconcileErrorM: number;
  triggerTestFx: (kind: TestFxKind) => void;
  getTelemetry: () => TelemetrySessionReport | null;
  getVoiceStats: () => VoiceLoadedStats | null;
}

declare global {
  interface Window {
    __STARCREST_DEBUG__?: StarcrestDebugApi;
  }
}

function createSeamlessAlpineVista(material: THREE.Material, map: MapDefinition): THREE.Mesh {
  const geo = buildSeamlessAlpineVistaGeometry({}, map);
  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.name = 'AlpineVistaSkirt';
  return mesh;
}

function createTerrainMesh(material: THREE.Material, map: MapDefinition): THREE.Mesh {
  const segs = map.terrainSegments;
  const geo = new THREE.PlaneGeometry(map.size, map.size, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    posAttr.setY(i, map.getHeight(x, z));
  }
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = 'MistfallTerrain';
  return mesh;
}

interface ActorVisual {
  team: Team;
  renderedArmorClass: ArmorClassId;
  group: THREE.Group;
  lod0Root: THREE.Group;
  rig: TrooperRigNodes;
  anim: TrooperAnimState;
  flameGeo: THREE.BufferGeometry;
  flameL: THREE.Mesh;
  flameR: THREE.Mesh;
  flameMat: THREE.ShaderMaterial;
  weaponMount: THREE.Group;
  weapons: Record<WeaponId, THREE.Group>;
  shieldMesh: THREE.Mesh;
  shieldMat: THREE.MeshBasicMaterial;
  jammerMesh: THREE.Mesh;
  jammerMat: THREE.MeshBasicMaterial;
  muzzleFlash: THREE.Group;
  muzzleGeo: THREE.BufferGeometry;
  muzzleMat: THREE.ShaderMaterial;
  muzzleTimer: number;
  jetEmberAccum: number;
  skiSprayAccum: number;
}

interface FlagVisual {
  group: THREE.Group;
  cloth: THREE.Mesh;
  clothBasePos: Float32Array;
  lastPos: THREE.Vector3;
}



interface ViewmodelMuzzleFx {
  group: THREE.Group;
  mat: THREE.ShaderMaterial;
  timer: number;
  duration: number;
}

interface ViewmodelRig {
  discus: THREE.Group;
  chaingun: THREE.Group;
  grenade: THREE.Group;
  laser: THREE.Group;
  mortar: THREE.Group;
  plasma: THREE.Group;
  elf: THREE.Group;
  blaster: THREE.Group;
  targeter: THREE.Group;
  spinDisc: THREE.Object3D | null;
  barrelCluster: THREE.Object3D | null;
  ammoDrum: THREE.Object3D | null;
  barrelHeatMat: THREE.MeshStandardMaterial | null;
  ejectPort: THREE.Object3D | null;
  muzzleFx: Record<WeaponId, ViewmodelMuzzleFx>;
  discusArcs: THREE.Group | null;
  discusArcMat: THREE.ShaderMaterial | null;
  armsRoot: THREE.Group;
  armsByTeam: Record<Team, THREE.Group>;
}

export const TROOPER_LOD1_DIST_SQ = 72 * 72;
export const MAX_NEARBY_BOT_LOD0 = 6;

/**
 * Converts a (possibly indexed, interleaved, or KHR_mesh_quantization normalized Int16/Uint16)
 * BufferGeometry into a non-indexed, unnormalized Float32Array geometry (`position`, `normal`, `uv`)
 * BEFORE applying `worldMatrix`. Converting to Float32Array first prevents quantized integer
 * attributes from overflowing/clamping into [-1, 1] when transformed into world coordinates
 * (e.g. bases at z = ±460m).
 */
export function normalizeGeometryForMerge(
  sourceGeo: THREE.BufferGeometry,
  worldMatrix: THREE.Matrix4
): THREE.BufferGeometry | null {
  const raw = sourceGeo.index ? sourceGeo.toNonIndexed() : sourceGeo.clone();
  const posAttr = raw.getAttribute('position');
  if (!posAttr) {
    raw.dispose();
    return null;
  }

  const toF32 = (
    attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    itemSize: number
  ): THREE.BufferAttribute => {
    const out = new Float32Array(attr.count * itemSize);
    for (let i = 0; i < attr.count; i++) {
      out[i * itemSize] = attr.getX(i);
      if (itemSize >= 2) out[i * itemSize + 1] = attr.getY(i);
      if (itemSize >= 3) out[i * itemSize + 2] = attr.getZ(i);
    }
    return new THREE.BufferAttribute(out, itemSize);
  };

  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', toF32(posAttr, 3));

  const normAttr = raw.getAttribute('normal');
  if (normAttr) {
    clean.setAttribute('normal', toF32(normAttr, 3));
  }

  const uvAttr = raw.getAttribute('uv');
  if (uvAttr) {
    clean.setAttribute('uv', toF32(uvAttr, 2));
  } else {
    clean.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posAttr.count * 2), 2));
  }
  raw.dispose();

  clean.applyMatrix4(worldMatrix);
  if (!normAttr) {
    clean.computeVertexNormals();
  }
  clean.computeBoundingBox();
  clean.computeBoundingSphere();
  return clean;
}

/**
 * Converts a (possibly KHR_mesh_quantization normalized Int16/Int8/Uint16) BufferGeometry
 * into an indexed Float32Array geometry with uniform attribute layout (position, normal, uv)
 * BEFORE applying transforms or feeding into THREE.BatchedMesh.
 */
export function dequantizeBufferGeometry(
  sourceGeo: THREE.BufferGeometry
): THREE.BufferGeometry {
  const posAttr = sourceGeo.getAttribute('position');
  if (!posAttr) {
    return sourceGeo.clone();
  }

  const toF32 = (
    attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
    itemSize: number
  ): THREE.BufferAttribute => {
    const out = new Float32Array(attr.count * itemSize);
    for (let i = 0; i < attr.count; i++) {
      out[i * itemSize] = attr.getX(i);
      if (itemSize >= 2) out[i * itemSize + 1] = attr.getY(i);
      if (itemSize >= 3) out[i * itemSize + 2] = attr.getZ(i);
    }
    return new THREE.BufferAttribute(out, itemSize);
  };

  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', toF32(posAttr, 3));

  const normAttr = sourceGeo.getAttribute('normal');
  if (normAttr) {
    clean.setAttribute('normal', toF32(normAttr, 3));
  }

  const uvAttr = sourceGeo.getAttribute('uv');
  if (uvAttr) {
    clean.setAttribute('uv', toF32(uvAttr, 2));
  } else {
    clean.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(posAttr.count * 2), 2));
  }

  // Uniform Uint32Array index buffer across variants so BatchedMesh accepts all rock variants cleanly
  if (sourceGeo.index) {
    const srcIdx = sourceGeo.index;
    const idxOut = new Uint32Array(srcIdx.count);
    for (let i = 0; i < srcIdx.count; i++) {
      idxOut[i] = srcIdx.getX(i);
    }
    clean.setIndex(new THREE.BufferAttribute(idxOut, 1));
  } else {
    const idxOut = new Uint32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) {
      idxOut[i] = i;
    }
    clean.setIndex(new THREE.BufferAttribute(idxOut, 1));
  }

  if (!normAttr) {
    clean.computeVertexNormals();
  }
  clean.computeBoundingBox();
  clean.computeBoundingSphere();
  return clean;
}

/**
 * Projects seamless world-space planar box UVs (in meters / tileMeters) onto a non-indexed
 * BufferGeometry using each triangle's dominant normal axis, eliminating box-UV stretching.
 */
export function applyWorldBoxUVs(geo: THREE.BufferGeometry, tileMeters: number): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  if (!pos || !norm) return;
  const invTile = 1.0 / Math.max(1e-3, tileMeters);
  const uvArr = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const anx = Math.abs(norm.getX(i));
    const any = Math.abs(norm.getY(i));
    const anz = Math.abs(norm.getZ(i));
    if (any >= anx && any >= anz) {
      uvArr[i * 2] = x * invTile;
      uvArr[i * 2 + 1] = z * invTile;
    } else if (anx >= anz) {
      uvArr[i * 2] = z * invTile;
      uvArr[i * 2 + 1] = y * invTile;
    } else {
      uvArr[i * 2] = x * invTile;
      uvArr[i * 2 + 1] = y * invTile;
    }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
}

interface VehicleVisual {
  id: number;
  kind: VehicleKind;
  team: Team;
  group: THREE.Group;
  thrusterAnchors: THREE.Object3D[];
  thrusterInstanced: THREE.InstancedMesh;
  thrusterGeo: THREE.BufferGeometry;
  thrusterMat: THREE.MeshBasicMaterial;
  nacelleL: THREE.Object3D | null;
  nacelleR: THREE.Object3D | null;
  wingtipL: THREE.Object3D | null;
  wingtipR: THREE.Object3D | null;
  contrailAccum: number;
}

export class GameWorld {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  colliders: WorldColliders;
  staticColliderBoxCount = 0;
  currentMap: MapDefinition = DEFAULT_MAP;
  readonly vfx: VfxSystem;

  private readonly assets: GameAssets;
  private readonly terrainMaterialBundle: PhotorealisticTerrainMaterial;
  private readonly atmoUniforms: AtmosphereUniforms;
  private readonly microDetailTex: THREE.DataTexture;
  private readonly glowSpriteTex: THREE.CanvasTexture;
  private readonly sunDir = new THREE.Vector3();
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private readonly envRTByBiome: Partial<Record<MapBiome, THREE.WebGLRenderTarget>> = {};
  private vmSwayYaw = 0;
  private vmSwayPitch = 0;
  private vmCarveRoll = 0;
  private vmInspectTimer = 0;
  private readonly vmInspectDuration = 3.2;

  // Dedicated 62-deg FOV First-Person Viewmodel Scene & Dynamic Muzzle Lighting
  private readonly viewmodelScene: THREE.Scene;
  private readonly viewmodelCamera: THREE.PerspectiveCamera;
  private readonly viewmodelRenderPass: RenderPass;
  private readonly muzzleLight: THREE.PointLight;
  private muzzleLightIntensity = 0;

  // 3-Cascade Shadow Maps & World Shader Registration
  private readonly csm: CSM;
  private readonly csmRegisteredMats = new WeakSet<THREE.Material>();

  // Post-Processing: pmndrs/postprocessing + Half-Res N8AO + Viewmodel Pass + Bloom + AgX + FilmicGrade
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly n8aoPass: N8AOPostPass;
  private readonly hdrSanitizeEffect: Effect;
  private readonly bloomEffect: BloomEffect;
  private readonly toneMappingEffect: ToneMappingEffect;
  private readonly filmicGradeEffect: Effect;
  private readonly effectPass: EffectPass;
  private quality: GraphicsQuality = 'high';

  // Telemetry & showcase camera state
  private lastSceneCalls = 0;
  private lastSceneTriangles = 0;
  private showcaseCameraActive = false;

  // Camera dynamic FOV & ski-carve roll state
  private baseFov = 90;
  private zoomLevel: 1 | 2.5 | 5 = 1;
  private currentFov = 90;
  private currentRoll = 0;
  private landingDipY = 0;
  private landingDipVel = 0;
  private shakeClock = 0;
  private debugAudioGetter: (() => AudioTelemetry) | null = null;
  private debugNetGetter: (() => NetDebugTelemetry) | null = null;
  private debugTriggerFx: ((kind: TestFxKind) => void) | null = null;
  private debugTelemetryGetter: (() => TelemetrySessionReport) | null = null;
  private debugVoiceGetter: (() => VoiceLoadedStats) | null = null;
  private readonly activeActorIds = new Set<string>();

  // First-person hero weapon viewmodels
  private readonly viewmodelRoot = new THREE.Group();
  private readonly viewRig: ViewmodelRig;
  private lastWeapon: WeaponId = 'discus';
  private viewRecoil = 0;
  private weaponSwitchRaise = 0;
  private barrelSpinAngle = 0;
  private drumTargetAngle = 0;
  private drumCurrentAngle = 0;
  private discSpinBoost = 0;
  private chaingunHeat = 0;
  private barrelSmokeAccum = 0;
  private readonly exhaustVents: THREE.Vector3[] = [];
  private steamAccum = 0;

  // Actor, flag, base animated parts
  private readonly actorVisuals = new Map<string, ActorVisual>();
  private readonly vehicleVisuals = new Map<number, VehicleVisual>();
  private readonly vehiclePadGlows: Partial<Record<Team, { mesh: THREE.Object3D; mat: THREE.MeshStandardMaterial }>> = {};
  private readonly repairPadVisuals: Partial<
    Record<Team, { root: THREE.Object3D; emitterRing: THREE.Object3D | null; glowMats: THREE.MeshStandardMaterial[] }>
  > = {};
  private outpostSwitchVisual: { group: THREE.Group; crystal: THREE.Object3D; mat: THREE.MeshStandardMaterial } | null = null;
  private outpostTurretVisual: {
    id: string;
    root: THREE.Object3D;
    yawNode: THREE.Object3D | null;
    barrelNode: THREE.Object3D | null;
    sensorMats: THREE.MeshStandardMaterial[];
    teamAccentMats: THREE.MeshStandardMaterial[];
  } | null = null;
  private readonly flagVisuals: Record<Team, FlagVisual>;
  private radarDishInst: THREE.InstancedMesh | null = null;
  private readonly radarTipInstByTeam: Partial<Record<Team, THREE.InstancedMesh>> = {};
  private readonly radarDishSlots: Array<{
    team: Team;
    teamSlotIdx: number;
    pos: THREE.Vector3;
    baseQuat: THREE.Quaternion;
    scale: THREE.Vector3;
    yaw: number;
    speed: number;
    dishLocal: THREE.Matrix4;
    tipLocal: THREE.Matrix4;
  }> = [];
  private readonly beaconBeams: THREE.Mesh[] = [];
  private terminalStatusInst: THREE.InstancedMesh | null = null;
  private readonly terminalStatusEntries: Array<{ team: Team | 'neutral'; index: number }> = [];
  private readonly tmpTermColor = new THREE.Color();
  private readonly forceFieldVisuals: Partial<
    Record<Team, { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; opacity: number }>
  > = {};
  private readonly generatorVisuals: Partial<
    Record<
      Team,
      {
        root: THREE.Object3D;
        rings: THREE.Object3D | null;
        coreMats: THREE.MeshStandardMaterial[];
        pos: Vec3;
      }
    >
  > = {};
  private readonly turretVisuals: Partial<
    Record<
      Team,
      Array<{
        id: string;
        root: THREE.Object3D;
        yawNode: THREE.Object3D | null;
        barrelNode: THREE.Object3D | null;
        sensorMats: THREE.MeshStandardMaterial[];
      }>
    >
  > = {};
  private readonly extraDisposables: Array<{ dispose(): void }> = [];
  private readonly mapRoot = new THREE.Group();
  private readonly mapOwnedDisposables: Array<{ dispose(): void }> = [];
  private hemiLight!: THREE.HemisphereLight;
  private rimLight!: THREE.DirectionalLight;
  private sunSprite: THREE.Sprite | null = null;
  private biomeSkyDome: THREE.Mesh | null = null;
  private biomeSkyMat: THREE.ShaderMaterial | null = null;
  private readonly biomeSurfaceUniforms = {
    uScBiomeSnowGain: { value: 1.0 },
    uScBiomeRockTint: { value: new THREE.Vector3(1, 1, 1) },
  };
  private baseTrimMaterialRef: THREE.Material | null = null;
  private baseConcreteMaterialRef: THREE.Material | null = null;
  private baseDeckMaterialRef: THREE.Material | null = null;
  private cpPylonInst: THREE.InstancedMesh | null = null;
  private cpRingInst: THREE.InstancedMesh | null = null;
  private skiGateInst: THREE.InstancedMesh | null = null;
  private ghostMesh: THREE.Mesh | null = null;
  private ghostMat: THREE.MeshBasicMaterial | null = null;
  private ghostWakeAccum = 0;
  private ghostLastPos = new THREE.Vector3();
  private ghostHasLastPos = false;
  private nextGateChevronMesh: THREE.Mesh | null = null;
  private nextGateChevronTime = 0;
  private readonly tmpObjColor = new THREE.Color();
  private thirdPersonWeaponTemplates: Record<WeaponId, THREE.Group> | null = null;

  // GPU-instanced projectile pools (<= 6 draw calls total regardless of firefight density)
  private discusRingInst!: THREE.InstancedMesh;
  private discusCoreInst!: THREE.InstancedMesh;
  private chaingunInst!: THREE.InstancedMesh;
  private grenadeInst!: THREE.InstancedMesh;
  private mortarInst!: THREE.InstancedMesh;
  private plasmaInst!: THREE.InstancedMesh;
  private blasterInst!: THREE.InstancedMesh;
  private tacticalVisuals!: TacticalObjectsRenderer;
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpLookMat = new THREE.Matrix4();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpLod1Final = new THREE.Matrix4();
  private readonly tmpVehInvMat = new THREE.Matrix4();
  private readonly tmpVehScaleMat = new THREE.Matrix4();
  private readonly tmpVehInstMat = new THREE.Matrix4();
  private readonly tmpBankQuat = new THREE.Quaternion();
  private readonly tmpPitchQuat = new THREE.Quaternion();
  private readonly tmpXAxis = new THREE.Vector3(1, 0, 0);
  private readonly tmpZAxis = new THREE.Vector3(0, 0, 1);
  private readonly tmpCamDir = new THREE.Vector3();
  private readonly lod0SlotIdx = new Int32Array(8);
  private readonly lod0SlotScore = new Float64Array(8);

  // GPU-instanced per-class Trooper LOD1 batches (visible only when class/team has distant actors!)
  private readonly lod1SharedMeshes: Record<ArmorClassId, Array<{ inst: THREE.InstancedMesh; localMat: THREE.Matrix4 }>> = {
    light: [],
    medium: [],
    heavy: [],
  };
  private readonly lod1TeamMeshes: Record<
    ArmorClassId,
    Record<Team, Array<{ inst: THREE.InstancedMesh; localMat: THREE.Matrix4 }>>
  > = {
    light: { crimson_talon: [], azure_spire: [] },
    medium: { crimson_talon: [], azure_spire: [] },
    heavy: { crimson_talon: [], azure_spire: [] },
  };

  private readonly tmpMuzzlePos = new THREE.Vector3();
  private readonly tmpEjectPos = new THREE.Vector3();
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();

  // Reusable scratch objects (zero hot-loop allocations)
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpProj = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpEuler = new THREE.Euler();

  /**
   * Creates the single shared WebGL2 renderer used for both KTX2 support
   * detection during bootstrap and runtime rendering.
   */
  static createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false, // MSAA 4x handled by EffectComposer HalfFloat target
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
    });
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    // CRITICAL: ToneMappingEffect(AGX) performs the single tone-mapping pass
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.toneMappingExposure = 1.0;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    return renderer;
  }

  constructor(renderer: THREE.WebGLRenderer, assets: GameAssets) {
    this.renderer = renderer;
    this.assets = assets;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0xc4d8ea, 0.00055);
    this.colliders = this.currentMap.createColliders();
    this.staticColliderBoxCount = this.colliders.boxes.length;
    this.mapRoot.name = 'MapRoot';
    this.scene.add(this.mapRoot);

    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(90, w / h, 0.12, 3600);

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.microDetailTex = createMicroDetailTexture(maxAniso);
    this.glowSpriteTex = createGlowSpriteTexture();

    // Real 2K Alpine HDRI + PMREM IBL (with Preetham Sky fallback)
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.setupAtmosphereAndSky();
    this.atmoUniforms = createAtmosphereUniforms(this.sunDir);

    // Cool glacial alpine hemisphere bounce fill (HDRI IBL provides primary specular & sky irradiance)
    const hemi = new THREE.HemisphereLight(0x9ad0ff, 0x36485c, 0.55);
    this.hemiLight = hemi;
    this.scene.add(hemi);

    // 3-Cascade Shadow Maps (CSM) — crisper golden-morning alpine sun (22 deg elev, 38 deg azim)
    this.csm = new CSM({
      maxFar: 320,
      cascades: 3,
      mode: 'practical',
      parent: this.scene,
      shadowMapSize: 1536,
      lightDirection: this.sunDir.clone().negate(),
      lightIntensity: 3.05,
      lightNear: 1,
      lightFar: 950,
      lightMargin: 160,
      camera: this.camera,
    });
    this.csm.fade = true;
    this.csm.updateFrustums();
    for (let i = 0; i < this.csm.lights.length; i++) {
      const light = this.csm.lights[i];
      light.color.setHex(0xfff1dc);
      light.shadow.bias = -0.00022;
      light.shadow.normalBias = 0.04;
    }

    // Subtle cool alpine bounce rim light
    const rim = new THREE.DirectionalLight(0x7cc8ff, 0.42);
    rim.position.set(-190, 95, -160);
    this.rimLight = rim;
    this.scene.add(rim);

    // 256x256 3-Binding 1K sampler2DArray PBR Terrain + Seamless Alpine Vista Skirt (shared shader!)
    this.terrainMaterialBundle = createPhotorealisticTerrainMaterial(
      this.assets.terrainTextures,
      maxAniso,
      this.atmoUniforms,
      this.microDetailTex,
      this.currentMap
    );
    this.terrainMaterialBundle.setSunDirection(this.sunDir);
    this.registerTerrainMaterialWithCsm(this.terrainMaterialBundle);
    this.buildBiomeSkyDome();
    this.buildTimeTrialHelpers();
    this.buildMapContent(this.currentMap);

    // CTF Flags (machined lance + vertex-waving cloth)
    this.flagVisuals = {
      crimson_talon: this.createFlagVisual('crimson_talon'),
      azure_spire: this.createFlagVisual('azure_spire'),
    };

    // Dedicated 62-deg FOV First-Person Viewmodel Scene (zero 90-deg distortion, zero wall clip, dynamic muzzle reflections)
    this.viewmodelScene = new THREE.Scene();
    this.viewmodelScene.environment = this.scene.environment;
    this.viewmodelScene.environmentIntensity = 1.25;
    this.viewmodelScene.environmentRotation.copy(this.scene.environmentRotation);

    const vmSun = new THREE.DirectionalLight(0xfff1dc, 2.95);
    vmSun.position.copy(this.sunDir).multiplyScalar(24);
    const vmHemi = new THREE.HemisphereLight(0x9ad0ff, 0x36485c, 0.62);
    const vmRim = new THREE.DirectionalLight(0x7cc8ff, 0.48);
    vmRim.position.set(-12, 6, -10);
    this.viewmodelScene.add(vmSun, vmHemi, vmRim);

    this.viewmodelCamera = new THREE.PerspectiveCamera(62, w / h, 0.03, 12);
    this.muzzleLight = new THREE.PointLight(0x4eeeff, 0, 3.2, 2.0);
    this.muzzleLight.position.set(0.22, -0.14, -0.82);
    this.viewmodelCamera.add(this.muzzleLight);

    this.viewRig = this.buildWeaponViewmodels();
    this.viewmodelRoot.position.set(0.24, -0.22, -0.48);
    this.viewmodelCamera.add(this.viewmodelRoot);
    this.viewmodelScene.add(this.viewmodelCamera);
    this.scene.add(this.camera);

    // Initialize GPU-instanced VFX engine & pooled projectile meshes
    this.vfx = new VfxSystem(this.scene, this.camera);
    this.vfx.setMap(this.currentMap);
    this.tacticalVisuals = new TacticalObjectsRenderer(this.scene, this.assets.sharedTextures, this.assets.models);
    this.initPools();

    // Post-Processing: HalfFloat MSAA4 -> N8AOPostPass -> Viewmodel Pass (depth-clear only) -> HdrSanitize + Bloom + AgX + FilmicGrade
    // Retina DPR 2 already supersamples 4x pixels; 2x MSAA HalfFloat halves resolve bandwidth with identical crispness
    const initialMsaa = (window.devicePixelRatio || 1) > 1.5 ? 0 : 2;
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: initialMsaa,
    });

    this.renderPass = new RenderPass(this.scene, this.camera);
    // Capture exact main-camera render call/triangle counts right after RenderPass
    const origRenderPassRender = this.renderPass.render.bind(this.renderPass);
    this.renderPass.render = (r, inputBuffer, outputBuffer, deltaTime, stencilTest) => {
      origRenderPassRender(r, inputBuffer, outputBuffer, deltaTime, stencilTest);
      this.lastSceneCalls = r.info.render.calls;
      this.lastSceneTriangles = r.info.render.triangles;
    };

    this.n8aoPass = new N8AOPostPass(this.scene, this.camera, w, h);
    this.n8aoPass.configuration.halfRes = true;
    this.n8aoPass.configuration.aoRadius = 1.4;
    this.n8aoPass.configuration.intensity = 1.55;
    this.n8aoPass.configuration.distanceFalloff = 0.85;
    this.n8aoPass.configuration.aoSamples = 8;
    this.n8aoPass.configuration.denoiseSamples = 4;
    this.n8aoPass.configuration.denoiseRadius = 8;
    this.n8aoPass.configuration.denoiseIterations = 1;
    this.n8aoPass.configuration.gammaCorrection = false;
    // Prevent 2x redundant full-scene re-renders per frame from autoDetectTransparency & duplicate RenderPass
    this.n8aoPass.configuration.transparencyAware = false;
    (this.n8aoPass as unknown as { autoDetectTransparency?: boolean }).autoDetectTransparency = false;
    patchN8AOPass(this.n8aoPass);



    this.viewmodelRenderPass = new RenderPass(this.viewmodelScene, this.viewmodelCamera);
    this.viewmodelRenderPass.clearPass.setClearFlags(false, true, false);
    this.viewmodelRenderPass.clearPass.enabled = true;
    this.viewmodelRenderPass.skipShadowMapUpdate = true;
    this.viewmodelRenderPass.ignoreBackground = true;

    this.hdrSanitizeEffect = createHdrSanitizeEffect();
    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.05,
      intensity: 0.34,
      radius: 0.55,
    });
    patchBloomEffect(this.bloomEffect);
    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.AGX,
    });
    this.filmicGradeEffect = createFilmicGradeEffect();
    this.effectPass = new EffectPass(
      this.camera,
      this.hdrSanitizeEffect,
      this.bloomEffect,
      this.toneMappingEffect,
      this.filmicGradeEffect
    );

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.n8aoPass);
    this.composer.addPass(this.viewmodelRenderPass);
    this.composer.addPass(this.effectPass);
    this.composer.setSize(w, h);

    // Expose read-only telemetry & showcase camera hook for QA verification
    this.installDebugHook();
  }

  private registerTerrainMaterialWithCsm(bundle: PhotorealisticTerrainMaterial): void {
    const mat = bundle.material;
    if (this.csmRegisteredMats.has(mat)) return;
    this.csmRegisteredMats.add(mat);

    this.csm.setupMaterial(mat);
    const csmCompile = mat.onBeforeCompile;
    mat.onBeforeCompile = (shader, renderer) => {
      csmCompile.call(mat, shader, renderer);
      bundle.applyTerrainShader(shader);
    };
    mat.customProgramCacheKey = () => 'starcrest-alpine-terrain-v5-csm-atmo';
    mat.needsUpdate = true;
  }

  private setupCsmForMaterial(mat: THREE.Material | null | undefined): void {
    if (!mat || this.csmRegisteredMats.has(mat)) return;
    if (
      mat instanceof THREE.MeshStandardMaterial ||
      mat instanceof THREE.MeshPhysicalMaterial
    ) {
      this.csmRegisteredMats.add(mat);
      this.csm.setupMaterial(mat);

      const lower = (mat.name || '').toLowerCase();
      if (lower.includes('alpinerockshared')) {
        injectAlpineSurfaceShader(mat, {
          snowMin: 0.56,
          snowMax: 0.84,
          snowStrength: 0.88,
          snowRoughness: 0.56,
          snowGainUniform: this.biomeSurfaceUniforms.uScBiomeSnowGain,
          rockTintUniform: this.biomeSurfaceUniforms.uScBiomeRockTint,
        });
      } else if (lower.includes('basetrimsheet')) {
        enhanceMetalPbrMaterial(mat, this.microDetailTex, {
          scale: 6.0,
          normalStrength: 0.25,
          roughVariation: 0.06,
          specularAA: 0.28,
        });
        injectAlpineSurfaceShader(mat, {
          snowMin: 0.68,
          snowMax: 0.90,
          snowStrength: 0.62,
          snowRoughness: 0.58,
          snowGainUniform: this.biomeSurfaceUniforms.uScBiomeSnowGain,
        });
      } else if (
        lower.includes('teamarmor') ||
        lower.includes('brushedtitanium') ||
        lower.includes('gunmetal') ||
        lower.includes('teamaccent')
      ) {
        enhanceMetalPbrMaterial(mat, this.microDetailTex, {
          scale: 6.0,
          normalStrength: 0.28,
          roughVariation: 0.07,
          specularAA: 0.28,
        });
      }

      // Inject physical Rayleigh/Mie aerial perspective fog cleanly on all world materials
      const prevCompile = mat.onBeforeCompile;
      const prevKey = mat.customProgramCacheKey?.bind(mat);
      const atmo = this.atmoUniforms;
      mat.onBeforeCompile = (shader, renderer) => {
        if (prevCompile) prevCompile.call(mat, shader, renderer);
        applyAerialPerspectiveFog(shader, atmo);
      };
      mat.customProgramCacheKey = () => `${prevKey ? prevKey() : ''}|atmo-v5`;
      mat.needsUpdate = true;
    }
  }

  private setupCsmForObject(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let i = 0; i < mats.length; i++) {
          this.setupCsmForMaterial(mats[i]);
        }
      }
    });
  }

  private setupAtmosphereAndSky(): void {
    // Crisp golden-morning alpine sun (elevation 22 deg, azimuth 38 deg)
    const phi = THREE.MathUtils.degToRad(90 - 22);
    const theta = THREE.MathUtils.degToRad(38);
    this.sunDir.setFromSphericalCoords(1, phi, theta).normalize();

    // Pre-build cached PMREM for all loaded per-biome HDRIs at startup so 6x map switching has strictly 0 GPU texture drift!
    if (this.assets.envHdrByBiome) {
      for (const biome of ['alpine', 'canyon', 'mesa'] as const) {
        const hdr = this.assets.envHdrByBiome[biome];
        if (hdr) {
          this.renderer.initTexture(hdr);
          if (!this.envRTByBiome[biome]) {
            this.envRTByBiome[biome] = this.pmremGenerator.fromEquirectangular(hdr);
          }
        }
      }
    }
    const alpineHdr = this.assets.envHdrByBiome?.alpine ?? this.assets.envHdr;
    if (alpineHdr) {
      const rt = this.envRTByBiome.alpine ?? this.pmremGenerator.fromEquirectangular(alpineHdr);
      this.envRT = rt;
      this.envRTByBiome.alpine = rt;
      this.scene.environment = rt.texture;
      this.scene.environmentIntensity = 1.18;
      this.scene.background = alpineHdr;
      this.scene.backgroundBlurriness = 0.012;
      this.scene.backgroundIntensity = 1.0;
      // Align HDRI sun azimuth cleanly with directional CSM sun
      this.scene.backgroundRotation.set(0, THREE.MathUtils.degToRad(38), 0);
      this.scene.environmentRotation.set(0, THREE.MathUtils.degToRad(38), 0);
    } else {
      const sky = new Sky();
      sky.scale.setScalar(3400);
      const uniforms = sky.material.uniforms;
      uniforms['turbidity'].value = 2.6;
      uniforms['rayleigh'].value = 1.35;
      uniforms['mieCoefficient'].value = 0.004;
      uniforms['mieDirectionalG'].value = 0.84;
      uniforms['sunPosition'].value.copy(this.sunDir);
      this.scene.add(sky);

      const envScene = new THREE.Scene();
      const envSky = new Sky();
      envSky.scale.setScalar(100);
      envSky.material.uniforms['turbidity'].value = 2.6;
      envSky.material.uniforms['rayleigh'].value = 1.35;
      envSky.material.uniforms['mieCoefficient'].value = 0.004;
      envSky.material.uniforms['mieDirectionalG'].value = 0.84;
      envSky.material.uniforms['sunPosition'].value.copy(this.sunDir);
      envScene.add(envSky);

      this.envRT = this.pmremGenerator.fromScene(envScene, 0.04);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 0.85;
      envSky.geometry.dispose();
      envSky.material.dispose();
    }

    // Subtle warm sun halo sprite in sky
    const sunSpriteMat = new THREE.SpriteMaterial({
      map: this.glowSpriteTex,
      color: new THREE.Color(2.2, 2.0, 1.65),
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false,
    });
    const sunSprite = new THREE.Sprite(sunSpriteMat);
    sunSprite.position.copy(this.sunDir).multiplyScalar(2200);
    sunSprite.scale.setScalar(420);
    this.sunSprite = sunSprite;
    this.scene.add(sunSprite);
  }

  private buildBiomeSkyDome(): void {
    const geo = new THREE.SphereGeometry(3100, 24, 16);
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uTopColor: { value: new THREE.Color(0x1a2846) },
        uHorizonColor: { value: new THREE.Color(0xd98a64) },
        uSunColor: { value: new THREE.Color(0xffcfa0) },
        uSunDir: { value: this.sunDir.clone() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        varying vec3 vDir;
        uniform vec3 uTopColor;
        uniform vec3 uHorizonColor;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 col = mix(uHorizonColor, uTopColor, pow(h, 0.58));
          float sunDot = max(0.0, dot(normalize(vDir), normalize(uSunDir)));
          col += uSunColor * (pow(sunDot, 24.0) * 0.45 + pow(sunDot, 320.0) * 1.4);
          gl_FragColor = vec4(col, 1.0);
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const dome = new THREE.Mesh(geo, mat);
    dome.name = 'BiomeSkyDome';
    dome.visible = false;
    dome.renderOrder = -10;
    this.biomeSkyDome = dome;
    this.biomeSkyMat = mat;
    this.extraDisposables.push(geo, mat);
    this.scene.add(dome);
  }

  private applyMapTheme(map: MapDefinition): void {
    const theme = map.theme;
    this.sunDir.set(theme.sunDir[0], theme.sunDir[1], theme.sunDir[2]).normalize();
    this.hemiLight.color.setHex(theme.hemiSkyHex);
    this.hemiLight.groundColor.setHex(theme.hemiGroundHex);
    this.rimLight.color.setHex(theme.hemiSkyHex);
    this.csm.lightDirection.copy(this.sunDir).negate();
    for (let i = 0; i < this.csm.lights.length; i++) {
      const light = this.csm.lights[i];
      light.color.setHex(theme.sunColorHex);
      light.intensity = theme.sunIntensity;
    }
    this.csm.updateFrustums();

    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.setHex(theme.fogColorHex);
      this.scene.fog.density =
        theme.biome === 'mesa'
          ? 0.00038
          : theme.biome === 'canyon'
            ? 0.00058
            : theme.biome === 'caldera'
              ? 0.00050
              : 0.00055;
    }
    applyThemeToAtmosphereUniforms(this.atmoUniforms, this.sunDir, theme);
    this.terrainMaterialBundle.setMapTheme(map);
    this.biomeSurfaceUniforms.uScBiomeSnowGain.value =
      theme.biome === 'alpine' ? 1.0 : 0.0;
    this.vfx?.setBiome(theme.biome);
    if (theme.biome === 'mesa') {
      this.biomeSurfaceUniforms.uScBiomeRockTint.value.set(1.55, 0.72, 0.40);
    } else if (theme.biome === 'canyon') {
      this.biomeSurfaceUniforms.uScBiomeRockTint.value.set(0.76, 0.78, 0.92);
    } else if (theme.biome === 'caldera') {
      this.biomeSurfaceUniforms.uScBiomeRockTint.value.set(0.50, 0.44, 0.48);
    } else {
      this.biomeSurfaceUniforms.uScBiomeRockTint.value.set(1.0, 1.0, 1.0);
    }

    if (this.sunSprite) {
      this.sunSprite.position.copy(this.sunDir).multiplyScalar(2200);
      const sm = this.sunSprite.material as THREE.SpriteMaterial;
      sm.color.setHex(theme.sunColorHex).multiplyScalar(2.0);
    }

    // Per-biome Poly Haven 1K HDRI + cached PMREM (0 GPU texture drift across repeated map switches!)
    // Starfall Caldera reuses the cached canyon twilight PMREM (0 extra HDR download or RT allocation)
    const biomeHdr =
      theme.biome === 'caldera'
        ? null
        : this.assets.envHdrByBiome?.[theme.biome] ??
          (theme.biome === 'alpine' ? this.assets.envHdr : null);
    let biomeRt =
      theme.biome === 'caldera'
        ? this.envRTByBiome.canyon ?? this.envRT
        : this.envRTByBiome[theme.biome] ?? null;
    if (!biomeRt && biomeHdr) {
      biomeRt = this.pmremGenerator.fromEquirectangular(biomeHdr);
      this.envRTByBiome[theme.biome] = biomeRt;
    }
    const activeEnvTex = biomeRt?.texture ?? this.envRT?.texture ?? null;
    const envRotY =
      theme.biome === 'canyon' || theme.biome === 'caldera'
        ? THREE.MathUtils.degToRad(142)
        : theme.biome === 'mesa'
          ? THREE.MathUtils.degToRad(-24)
          : THREE.MathUtils.degToRad(38);
    const envInt =
      theme.biome === 'canyon'
        ? 1.05
        : theme.biome === 'caldera'
          ? 1.08
          : theme.biome === 'mesa'
            ? 1.24
            : 1.18;
    if (activeEnvTex) {
      this.scene.environment = activeEnvTex;
      this.scene.environmentIntensity = envInt;
      this.scene.environmentRotation.set(0, envRotY, 0);
      if (this.viewmodelScene) {
        this.viewmodelScene.environment = activeEnvTex;
        this.viewmodelScene.environmentIntensity = Math.max(1.22, envInt + 0.14);
        this.viewmodelScene.environmentRotation.set(0, envRotY, 0);
      }
    }

    if (this.biomeSkyDome && this.biomeSkyMat) {
      if (biomeHdr) {
        this.biomeSkyDome.visible = false;
        this.scene.background = biomeHdr;
        this.scene.backgroundBlurriness = theme.biome === 'canyon' ? 0.018 : 0.012;
        this.scene.backgroundIntensity = theme.biome === 'canyon' ? 0.88 : 1.0;
        this.scene.backgroundRotation.set(0, envRotY, 0);
      } else {
        this.biomeSkyMat.uniforms.uTopColor.value.setHex(theme.skyTopHex);
        this.biomeSkyMat.uniforms.uHorizonColor.value.setHex(theme.skyHorizonHex);
        this.biomeSkyMat.uniforms.uSunColor.value.setHex(theme.sunColorHex);
        this.biomeSkyMat.uniforms.uSunDir.value.copy(this.sunDir);
        this.biomeSkyDome.visible = true;
        this.scene.background = null;
      }
    }
  }

  disposeMapMeshes(): void {
    while (this.mapRoot.children.length > 0) {
      this.mapRoot.remove(this.mapRoot.children[0]);
    }
    for (let i = 0; i < this.mapOwnedDisposables.length; i++) {
      this.mapOwnedDisposables[i].dispose();
    }
    this.mapOwnedDisposables.length = 0;
    this.radarDishSlots.length = 0;
    this.radarDishInst = null;
    this.radarTipInstByTeam.crimson_talon = undefined;
    this.radarTipInstByTeam.azure_spire = undefined;
    this.beaconBeams.length = 0;
    this.terminalStatusInst = null;
    this.terminalStatusEntries.length = 0;
    this.forceFieldVisuals.crimson_talon = undefined;
    this.forceFieldVisuals.azure_spire = undefined;
    this.generatorVisuals.crimson_talon = undefined;
    this.generatorVisuals.azure_spire = undefined;
    this.turretVisuals.crimson_talon = undefined;
    this.turretVisuals.azure_spire = undefined;
    this.vehiclePadGlows.crimson_talon = undefined;
    this.vehiclePadGlows.azure_spire = undefined;
    this.repairPadVisuals.crimson_talon = undefined;
    this.repairPadVisuals.azure_spire = undefined;
    this.outpostSwitchVisual = null;
    this.outpostTurretVisual = null;
    this.clearVehicles();
    this.cpPylonInst = null;
    this.cpRingInst = null;
    this.skiGateInst = null;
    this.exhaustVents.length = 0;
    this.cpPylonInst = null;
    this.cpRingInst = null;
    this.skiGateInst = null;
  }

  private buildMapContent(map: MapDefinition): void {
    this.currentMap = map;
    this.colliders = map.createColliders();
    this.staticColliderBoxCount = this.colliders.boxes.length;
    this.applyMapTheme(map);

    const terrainMesh = createTerrainMesh(this.terrainMaterialBundle.material, map);
    const vistaMesh = createSeamlessAlpineVista(this.terrainMaterialBundle.material, map);
    this.mapOwnedDisposables.push(terrainMesh.geometry, vistaMesh.geometry);
    this.mapRoot.add(terrainMesh);
    this.mapRoot.add(vistaMesh);

    this.scatterAlpineScenery();
    this.buildAllBases();
    this.buildMidfieldStation();
    if (map.hasSkybridge) {
      this.buildSkybridgeStructure();
    }
    this.buildModeObjectives(map);
  }

  rebuildForMap(map: MapDefinition): void {
    if (this.currentMap.id === map.id && this.mapRoot.children.length > 0) {
      return;
    }
    this.disposeMapMeshes();
    this.buildMapContent(map);
    this.vfx.setMap(map);
  }

  private buildSkybridgeStructure(): void {
    const concreteGeos: THREE.BufferGeometry[] = [];
    const deckGeos: THREE.BufferGeometry[] = [];
    const steelGeos: THREE.BufferGeometry[] = [];
    const glowGeos: THREE.BufferGeometry[] = [];

    const pushBox = (
      list: THREE.BufferGeometry[],
      x0: number,
      x1: number,
      y0: number,
      y1: number,
      z0: number,
      z1: number
    ): void => {
      const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
      g.translate((x0 + x1) * 0.5, (y0 + y1) * 0.5, (z0 + z1) * 0.5);
      const clean = normalizeGeometryForMerge(g, new THREE.Matrix4());
      g.dispose();
      if (clean) list.push(clean);
    };

    const pushStrut = (
      list: THREE.BufferGeometry[],
      a: THREE.Vector3,
      b: THREE.Vector3,
      w: number,
      h: number
    ): void => {
      const dir = new THREE.Vector3().subVectors(b, a);
      const len = dir.length();
      if (len < 0.05) return;
      const g = new THREE.BoxGeometry(w, h, len);
      const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir.normalize());
      const m = new THREE.Matrix4().compose(mid, q, new THREE.Vector3(1, 1, 1));
      const clean = normalizeGeometryForMerge(g, m);
      g.dispose();
      if (clean) list.push(clean);
    };

    // 1. Suspended Main Deck Roadway (BaseDeck @ 3.5m tile, top flush y = 26.0 across z = -86..86 + beveled aprons)
    pushBox(deckGeos, -8.0, 8.0, 25.6, 26.0, -66.0, 66.0);
    pushBox(deckGeos, -8.0, 8.0, 25.6, 26.0, -86.0, -66.0);
    pushBox(deckGeos, -8.0, 8.0, 25.6, 26.0, 66.0, 86.0);
    // Beveled rim transition aprons (z = -92..-86 & 86..92, 0.15m flush taper onto y = 26.0 mesa road)
    const buildApron = (zLo: number, zHi: number, yLo: number, yHi: number): void => {
      const run = zHi - zLo;
      const rise = yHi - yLo;
      const hyp = Math.hypot(run, rise);
      const thick = 0.55;
      const angle = Math.atan2(rise, run);
      const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-angle, 0, 0));
      const g = new THREE.BoxGeometry(16.0, thick, hyp);
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(0, (yLo + yHi) * 0.5 - thick * 0.5, (zLo + zHi) * 0.5),
        quat,
        new THREE.Vector3(1, 1, 1)
      );
      const clean = normalizeGeometryForMerge(g, m);
      g.dispose();
      if (clean) deckGeos.push(clean);
      for (const sx of [-1, 1]) {
        const cg = new THREE.BoxGeometry(0.46, 0.45, hyp);
        const cm = new THREE.Matrix4().compose(
          new THREE.Vector3(sx * 8.22, (yLo + yHi) * 0.5 + 0.08, (zLo + zHi) * 0.5),
          quat,
          new THREE.Vector3(1, 1, 1)
        );
        const cClean = normalizeGeometryForMerge(cg, cm);
        cg.dispose();
        if (cClean) steelGeos.push(cClean);
      }
    };
    buildApron(-92.0, -86.0, 25.85, 26.0);
    buildApron(86.0, 92.0, 26.0, 25.85);

    // 2. Concrete Structural Girder Bed, Massive Cliff-Anchored Abutments, Wing Buttresses & 8 Towering Piers
    pushBox(concreteGeos, -8.0, 8.0, 24.4, 25.6, -66.0, 66.0);
    // North & South brutalist concrete cliff abutments (z = +-66..+-86) + flared cliff-anchor wings
    for (const sz of [-1, 1]) {
      const z0 = sz < 0 ? -86.0 : 66.0;
      const z1 = sz < 0 ? -66.0 : 86.0;
      const wz0 = sz < 0 ? -84.0 : 67.0;
      const wz1 = sz < 0 ? -67.0 : 84.0;
      pushBox(concreteGeos, -9.6, 9.6, 0.0, 25.6, z0, z1);
      // Flared cliff-anchoring buttress wings embedded visibly into the sheer canyon rock walls
      pushBox(concreteGeos, -13.4, -9.6, 0.0, 27.4, wz0, wz1);
      pushBox(concreteGeos, 9.6, 13.4, 0.0, 27.4, wz0, wz1);
      // Stepped abutment parapet curbs along approach deck
      pushBox(concreteGeos, -9.6, -8.0, 26.0, 27.6, z0, z1);
      pushBox(concreteGeos, 8.0, 9.6, 26.0, 27.6, z0, z1);
      // Heavy steel arch thrust blocks anchored onto abutment crowns at z = +-66
      const tz = sz * 66.0;
      pushBox(steelGeos, -8.65, -7.05, 25.0, 28.4, tz - 1.8, tz + 1.8);
      pushBox(steelGeos, 7.05, 8.65, 25.0, 28.4, tz - 1.8, tz + 1.8);
    }

    // 8 paired towering piers leaving exact 10m central underpass + outward-flared footings & cross-ties
    for (const pz of [-44, -18, 18, 44]) {
      for (const sx of [-1, 1]) {
        const px0 = sx < 0 ? -7.6 : 5.0;
        const px1 = sx < 0 ? -5.0 : 7.6;
        pushBox(concreteGeos, px0, px1, 0.0, 24.4, pz - 1.5, pz + 1.5);
        pushBox(concreteGeos, sx < 0 ? -8.6 : 5.0, sx < 0 ? -5.0 : 8.6, 0.0, 4.2, pz - 2.2, pz + 2.2);
        pushBox(steelGeos, sx < 0 ? -8.3 : 4.8, sx < 0 ? -4.8 : 8.3, 22.8, 24.4, pz - 2.0, pz + 2.0);
      }
      pushBox(steelGeos, -5.0, 5.0, 22.4, 23.8, pz - 0.9, pz + 0.9);
    }

    // 3. Outer beveled parapet rails along main span (z = +-10..+-66, central 20m drop-off open)
    for (const [z0, z1] of [[-66.0, -10.0], [10.0, 66.0]] as const) {
      pushBox(concreteGeos, -8.0, -7.35, 26.0, 27.1, z0, z1);
      pushBox(concreteGeos, 7.35, 8.0, 26.0, 27.1, z0, z1);
      pushBox(glowGeos, -7.32, -7.24, 26.45, 26.62, z0 + 1.0, z1 - 1.0);
      pushBox(glowGeos, 7.24, 7.32, 26.45, 26.62, z0 + 1.0, z1 - 1.0);
    }

    // 4. Deep triangulated under-deck Warren steel truss spanning z = -66..66 along x = +-7.25
    for (const sx of [-1, 1]) {
      const tx = sx * 7.25;
      pushBox(steelGeos, tx - 0.36, tx + 0.36, 21.8, 22.45, -66.0, 66.0);
      const trussBays = 16;
      const bayLen = 132.0 / trussBays;
      for (let b = 0; b < trussBays; b++) {
        const zA = -66.0 + b * bayLen;
        const zB = zA + bayLen;
        const pA = new THREE.Vector3(tx, 24.3, zA);
        const pM = new THREE.Vector3(tx, 22.1, (zA + zB) * 0.5);
        const pB = new THREE.Vector3(tx, 24.3, zB);
        pushStrut(steelGeos, pA, pM, 0.38, 0.38);
        pushStrut(steelGeos, pM, pB, 0.38, 0.38);
      }
    }

    // 5. Twin sweeping overhead parabolic steel suspension arches (rim-to-rim z = -66..66, peak y = 42.0m!)
    const archSteps = 16;
    for (let i = 0; i < archSteps; i++) {
      const t0 = i / archSteps;
      const t1 = (i + 1) / archSteps;
      const z0 = -66.0 + t0 * 132.0;
      const z1 = -66.0 + t1 * 132.0;
      const y0 = 26.4 + Math.sin(t0 * Math.PI) * 15.6;
      const y1 = 26.4 + Math.sin(t1 * Math.PI) * 15.6;
      for (const sx of [-1, 1]) {
        const ax = sx * 7.82;
        pushStrut(steelGeos, new THREE.Vector3(ax, y0, z0), new THREE.Vector3(ax, y1, z1), 0.78, 0.94);
        // Vertical tension hanger rods strictly outside parapet lines (|x| = 7.82)
        if (i > 0 && i < archSteps && Math.abs(z0) > 10.5) {
          pushBox(steelGeos, ax - 0.15, ax + 0.15, 26.9, y0, z0 - 0.15, z0 + 0.15);
        }
      }
      // Overhead lateral arch wind-bracing struts strictly high above deck (y >= 35.0m!)
      if (y0 >= 35.0 && i % 2 === 0) {
        pushBox(steelGeos, -7.85, 7.85, y0 - 0.34, y0 + 0.34, z0 - 0.34, z0 + 0.34);
      }
    }

    // 6. Twilight aviation warning beacons at twin arch apexes (y = 42.4m) + flush center ski-lane chevrons
    for (const sx of [-1, 1]) {
      pushBox(glowGeos, sx * 7.82 - 0.45, sx * 7.82 + 0.45, 42.0, 42.8, -0.48, 0.48);
    }
    for (let z = -82; z <= 82; z += 8) {
      pushBox(glowGeos, -0.22, 0.22, 26.01, 26.05, z - 1.6, z + 1.6);
    }

    // Merge into strictly 4 draw calls with world-space box UVs:
    //   1) SkybridgeConcrete (BaseConcrete @ 4.0m)
    //   2) SkybridgeDeck (BaseDeck @ 3.5m)
    //   3) SkybridgeSteelArches (DarkStructuralSteel / mechSteel @ 2.5m)
    //   4) SkybridgeBeacons (emissive amber 0xffaa44)
    const mergedConc = mergeGeometries(concreteGeos, false);
    for (const g of concreteGeos) g.dispose();
    if (mergedConc) {
      applyWorldBoxUVs(mergedConc, 4.0);
      const mat =
        this.baseConcreteMaterialRef ??
        this.baseTrimMaterialRef ??
        new THREE.MeshStandardMaterial({ color: 0x6c737c, roughness: 0.86, metalness: 0.04 });
      if (!this.baseConcreteMaterialRef && !this.baseTrimMaterialRef) this.mapOwnedDisposables.push(mat);
      this.setupCsmForMaterial(mat);
      this.mapOwnedDisposables.push(mergedConc);
      const mesh = new THREE.Mesh(mergedConc, mat);
      mesh.name = 'SkybridgeConcrete';
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.mapRoot.add(mesh);
    }

    const mergedDeck = mergeGeometries(deckGeos, false);
    for (const g of deckGeos) g.dispose();
    if (mergedDeck) {
      applyWorldBoxUVs(mergedDeck, 3.5);
      let deckMat = this.baseDeckMaterialRef;
      if (!deckMat) {
        const bd = this.assets.sharedTextures.baseDeck;
        deckMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 1.0,
          metalness: 1.0,
          map: bd.albedo ?? null,
          normalMap: bd.normal ?? null,
          normalScale: new THREE.Vector2(1.0, 1.0),
          aoMap: bd.orm ?? null,
          aoMapIntensity: 0.95,
          roughnessMap: bd.orm ?? null,
          metalnessMap: bd.orm ?? null,
        });
        this.mapOwnedDisposables.push(deckMat);
      }
      this.setupCsmForMaterial(deckMat);
      this.mapOwnedDisposables.push(mergedDeck);
      const deckMesh = new THREE.Mesh(mergedDeck, deckMat);
      deckMesh.name = 'SkybridgeDeck';
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      this.mapRoot.add(deckMesh);
    }

    const mergedSteel = mergeGeometries(steelGeos, false);
    for (const g of steelGeos) g.dispose();
    if (mergedSteel) {
      applyWorldBoxUVs(mergedSteel, 2.5);
      const mech = this.assets.sharedTextures.mechSteel;
      const steelMat = new THREE.MeshStandardMaterial({
        color: 0x303946,
        metalness: 0.82,
        roughness: 0.38,
        map: mech.albedo ?? null,
        normalMap: mech.normal ?? null,
        normalScale: new THREE.Vector2(0.85, 0.85),
        aoMap: mech.orm ?? null,
        aoMapIntensity: 0.95,
        roughnessMap: mech.orm ?? null,
        metalnessMap: mech.orm ?? null,
      });
      this.setupCsmForMaterial(steelMat);
      this.mapOwnedDisposables.push(mergedSteel, steelMat);
      const steelMesh = new THREE.Mesh(mergedSteel, steelMat);
      steelMesh.name = 'SkybridgeSteelArches';
      steelMesh.castShadow = false;
      steelMesh.receiveShadow = true;
      this.mapRoot.add(steelMesh);
    }

    const mergedGlow = mergeGeometries(glowGeos, false);
    for (const g of glowGeos) g.dispose();
    if (mergedGlow) {
      const glowMat = new THREE.MeshBasicMaterial({
        color: 0xffaa44,
        transparent: true,
        opacity: 0.92,
      });
      this.mapOwnedDisposables.push(mergedGlow, glowMat);
      const glowMesh = new THREE.Mesh(mergedGlow, glowMat);
      glowMesh.name = 'SkybridgeBeacons';
      this.mapRoot.add(glowMesh);
    }
  }

  private buildModeObjectives(map: MapDefinition): void {
    // 1. Capture & Hold Control Point Pylons + Ground Rings (2 DC total when mode === 'cnh')
    const cpCount = map.controlPoints.length;
    if (cpCount > 0) {
      const pylonGeo = new THREE.CylinderGeometry(0.45, 0.75, 11.0, 10);
      pylonGeo.translate(0, 5.5, 0);
      const pylonMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.78,
        toneMapped: false,
      });
      const pylonInst = new THREE.InstancedMesh(pylonGeo, pylonMat, cpCount);
      pylonInst.name = 'CnHPylons';
      pylonInst.visible = false;

      const ringGeo = new THREE.RingGeometry(4.6, 5.5, 28);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
        toneMapped: false,
      });
      const ringInst = new THREE.InstancedMesh(ringGeo, ringMat, cpCount);
      ringInst.name = 'CnHRings';
      ringInst.visible = false;

      const neutralCol = new THREE.Color(0xd6e6f5);
      const mat4 = new THREE.Matrix4();
      for (let i = 0; i < cpCount; i++) {
        const cp = map.controlPoints[i];
        mat4.makeTranslation(cp.pos.x, cp.pos.y, cp.pos.z);
        pylonInst.setMatrixAt(i, mat4);
        pylonInst.setColorAt(i, neutralCol);
        mat4.makeTranslation(cp.pos.x, cp.pos.y + 0.18, cp.pos.z);
        ringInst.setMatrixAt(i, mat4);
        ringInst.setColorAt(i, neutralCol);
      }
      pylonInst.instanceMatrix.needsUpdate = true;
      ringInst.instanceMatrix.needsUpdate = true;
      if (pylonInst.instanceColor) pylonInst.instanceColor.needsUpdate = true;
      if (ringInst.instanceColor) ringInst.instanceColor.needsUpdate = true;
      this.cpPylonInst = pylonInst;
      this.cpRingInst = ringInst;
      this.mapOwnedDisposables.push(pylonGeo, pylonMat, ringGeo, ringMat, pylonInst, ringInst);
      this.mapRoot.add(pylonInst, ringInst);
    }

    // 2. Ski Time-Trial Holographic Gate Rings (1 DC total when mode === 'time_trial')
    const gateCount = map.skiGates.length;
    if (gateCount > 0) {
      const gateGeo = new THREE.TorusGeometry(9.5, 0.42, 8, 28);
      const gateMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.82,
        toneMapped: false,
      });
      const gateInst = new THREE.InstancedMesh(gateGeo, gateMat, gateCount);
      gateInst.name = 'SkiTrialGates';
      gateInst.visible = false;

      const q = new THREE.Quaternion();
      const up = new THREE.Vector3(0, 1, 0);
      const sc = new THREE.Vector3(1, 1, 1);
      const pos = new THREE.Vector3();
      const m = new THREE.Matrix4();
      const col = new THREE.Color(0x45e8ff);
      for (let i = 0; i < gateCount; i++) {
        const g = map.skiGates[i];
        pos.set(g.pos.x, g.pos.y, g.pos.z);
        q.setFromAxisAngle(up, g.yaw);
        m.compose(pos, q, sc);
        gateInst.setMatrixAt(i, m);
        gateInst.setColorAt(i, col);
      }
      gateInst.instanceMatrix.needsUpdate = true;
      if (gateInst.instanceColor) gateInst.instanceColor.needsUpdate = true;
      this.skiGateInst = gateInst;
      this.mapOwnedDisposables.push(gateGeo, gateMat, gateInst);
      this.mapRoot.add(gateInst);
    }
  }

  private buildTimeTrialHelpers(): void {
    // 1. Single-DC Translucent 3D Holographic Ghost Trooper (visible ONLY in time_trial)
    const toNonIndexed = (geo: THREE.BufferGeometry): THREE.BufferGeometry => {
      if (!geo.index) return geo;
      const nonIdx = geo.toNonIndexed();
      geo.dispose();
      return nonIdx;
    };
    const ghostParts: THREE.BufferGeometry[] = [];
    const addPart = (geo: THREE.BufferGeometry, x: number, y: number, z: number): void => {
      const g = toNonIndexed(geo);
      g.translate(x, y, z);
      ghostParts.push(g);
    };
    addPart(new THREE.BoxGeometry(0.56, 0.78, 0.34), 0, 1.15, 0); // Torso armor
    addPart(new THREE.BoxGeometry(0.34, 0.34, 0.34), 0, 1.72, 0.02); // Helmet
    addPart(new THREE.BoxGeometry(0.30, 0.14, 0.08), 0, 1.74, -0.17); // Visor
    addPart(new THREE.BoxGeometry(0.40, 0.56, 0.22), 0, 1.24, 0.25); // Jetpack
    addPart(new THREE.BoxGeometry(0.18, 0.72, 0.20), -0.16, 0.42, 0); // Left leg/boot
    addPart(new THREE.BoxGeometry(0.18, 0.72, 0.20), 0.16, 0.42, 0); // Right leg/boot
    addPart(new THREE.BoxGeometry(0.15, 0.58, 0.16), -0.38, 1.16, -0.04); // Left arm
    addPart(new THREE.BoxGeometry(0.15, 0.58, 0.16), 0.38, 1.16, -0.04); // Right arm

    const mergedGhost = mergeGeometries(ghostParts, false);
    for (const p of ghostParts) p.dispose();
    if (mergedGhost) {
      const ghostMat = new THREE.MeshBasicMaterial({
        color: 0x52f2ff,
        transparent: true,
        opacity: 0.68,
        blending: THREE.NormalBlending,
        depthWrite: false,
        toneMapped: false,
      });
      const ghostMesh = new THREE.Mesh(mergedGhost, ghostMat);
      ghostMesh.name = 'TimeTrialGhost';
      ghostMesh.visible = false;
      ghostMesh.frustumCulled = false;
      this.ghostMesh = ghostMesh;
      this.ghostMat = ghostMat;
      this.extraDisposables.push(mergedGhost, ghostMat);
      this.scene.add(ghostMesh);
    }

    // 2. Single-DC Pulsing 3D Next-Gate Chevron Beacon (visible ONLY in time_trial)
    const chevParts: THREE.BufferGeometry[] = [];
    const dNonIdx = toNonIndexed(new THREE.OctahedronGeometry(1.15, 0));
    dNonIdx.scale(0.85, 1.45, 0.85);
    chevParts.push(dNonIdx);
    const wl = toNonIndexed(new THREE.BoxGeometry(2.1, 0.34, 0.34));
    wl.rotateZ(-0.55);
    wl.translate(-0.78, 1.65, 0);
    chevParts.push(wl);
    const wr = toNonIndexed(new THREE.BoxGeometry(2.1, 0.34, 0.34));
    wr.rotateZ(0.55);
    wr.translate(0.78, 1.65, 0);
    chevParts.push(wr);
    const pNonIdx = toNonIndexed(new THREE.ConeGeometry(0.65, 1.9, 4));
    pNonIdx.rotateX(-Math.PI / 2);
    pNonIdx.translate(0, 0, -1.65);
    chevParts.push(pNonIdx);

    const mergedChev = mergeGeometries(chevParts, false);
    for (const p of chevParts) p.dispose();
    if (mergedChev) {
      const chevMat = new THREE.MeshBasicMaterial({
        color: 0xffe04a,
        transparent: true,
        opacity: 0.88,
        toneMapped: false,
      });
      const chevMesh = new THREE.Mesh(mergedChev, chevMat);
      chevMesh.name = 'TimeTrialNextGateChevron';
      chevMesh.visible = false;
      this.nextGateChevronMesh = chevMesh;
      this.extraDisposables.push(mergedChev, chevMat);
      this.scene.add(chevMesh);
    }
  }

  updateTimeTrialGhost(sample: GhostSample | null, source: 'wr' | 'pb' | 'gold_par', dt = 0.016): void {
    if (!this.ghostMesh || !this.ghostMat) return;
    if (!sample) {
      this.ghostMesh.visible = false;
      this.ghostHasLastPos = false;
      return;
    }
    this.ghostMesh.visible = true;
    this.ghostMesh.position.set(sample.x, sample.y, sample.z);
    this.ghostMesh.rotation.set(0, sample.yaw, 0);
    this.ghostMat.color.setHex(source === 'wr' ? 0xf45bff : source === 'pb' ? 0x52f2ff : 0xffcf48);

    // Subtle sparse holographic wake sparks while skiing or jetting (0 extra DC)
    if (sample.skiing || sample.jetting) {
      this.ghostWakeAccum += Math.max(0, dt);
      if (this.ghostWakeAccum >= 0.09) {
        this.ghostWakeAccum = 0;
        const vx = this.ghostHasLastPos ? (sample.x - this.ghostLastPos.x) * 4 : 0;
        const vy = this.ghostHasLastPos ? (sample.y - this.ghostLastPos.y) * 4 : 0;
        const vz = this.ghostHasLastPos ? (sample.z - this.ghostLastPos.z) * 4 : 0;
        this.vfx?.spawnJetEmber(
          { x: sample.x, y: sample.y + (sample.jetting ? 0.9 : 0.25), z: sample.z },
          { x: vx, y: vy, z: vz }
        );
      }
    }
    this.ghostLastPos.set(sample.x, sample.y, sample.z);
    this.ghostHasLastPos = true;
  }

  syncModeObjectives(mode: GameModeId, modeState: ModeRuntimeState, dt = 0.016): void {
    const showCnh = mode === 'cnh';
    if (this.cpPylonInst && this.cpRingInst) {
      this.cpPylonInst.visible = showCnh;
      this.cpRingInst.visible = showCnh;
      if (showCnh) {
        const cps = modeState.controlPoints;
        for (let i = 0; i < cps.length && i < this.cpPylonInst.count; i++) {
          const owner = cps[i].owner;
          if (owner === 'crimson_talon') this.tmpObjColor.setRGB(1.8, 0.35, 0.42);
          else if (owner === 'azure_spire') this.tmpObjColor.setRGB(0.32, 1.15, 2.0);
          else this.tmpObjColor.setRGB(0.95, 1.0, 1.1);
          this.cpPylonInst.setColorAt(i, this.tmpObjColor);
          this.cpRingInst.setColorAt(i, this.tmpObjColor);
        }
        if (this.cpPylonInst.instanceColor) this.cpPylonInst.instanceColor.needsUpdate = true;
        if (this.cpRingInst.instanceColor) this.cpRingInst.instanceColor.needsUpdate = true;
      }
    }

    const showGates = mode === 'time_trial';
    if (this.skiGateInst) {
      this.skiGateInst.visible = showGates;
      if (showGates) {
        const nextIdx = modeState.timeTrial.nextGateIndex;
        for (let i = 0; i < this.skiGateInst.count; i++) {
          if (i < nextIdx) {
            this.tmpObjColor.setRGB(0.25, 0.72, 0.65); // completed dim teal
          } else if (i === nextIdx) {
            this.tmpObjColor.setRGB(1.9, 1.65, 0.25); // active next gate bright gold!
          } else {
            this.tmpObjColor.setRGB(0.35, 1.25, 1.75); // upcoming cyan
          }
          this.skiGateInst.setColorAt(i, this.tmpObjColor);
        }
        if (this.skiGateInst.instanceColor) this.skiGateInst.instanceColor.needsUpdate = true;
      }
    }

    // Pulsing 3D Next-Gate Chevron Beacon (visible ONLY in time_trial while unfinished)
    if (this.nextGateChevronMesh) {
      const gates = this.currentMap.skiGates;
      const nextIdx = modeState.timeTrial.nextGateIndex;
      const showChevron = showGates && !modeState.timeTrial.finished && nextIdx >= 0 && nextIdx < gates.length;
      this.nextGateChevronMesh.visible = showChevron;
      if (showChevron) {
        this.nextGateChevronTime += Math.max(0, dt);
        const curGate = gates[nextIdx];
        const bobY = Math.sin(this.nextGateChevronTime * 4.2) * 1.15;
        this.nextGateChevronMesh.position.set(curGate.pos.x, curGate.pos.y + 12.2 + bobY, curGate.pos.z);
        let targetYaw = curGate.yaw;
        if (nextIdx + 1 < gates.length) {
          const nxtGate = gates[nextIdx + 1];
          const dx = nxtGate.pos.x - curGate.pos.x;
          const dz = nxtGate.pos.z - curGate.pos.z;
          if (Math.hypot(dx, dz) > 1e-3) {
            targetYaw = Math.atan2(-dx, -dz);
          }
        }
        this.nextGateChevronMesh.rotation.set(0, targetYaw, 0);
        const pulse = 1.0 + Math.sin(this.nextGateChevronTime * 5.0) * 0.1;
        this.nextGateChevronMesh.scale.setScalar(pulse);
      }
    }
  }

  setViewmodelVisible(visible: boolean): void {
    this.viewmodelRoot.visible = visible;
    this.viewmodelRenderPass.enabled = visible;
  }

  setViewmodelTeamAndClass(team: Team, armorClass: ArmorClassId): void {
    this.viewRig.armsByTeam.crimson_talon.visible = team === 'crimson_talon';
    this.viewRig.armsByTeam.azure_spire.visible = team === 'azure_spire';
    const cuffScale = armorClass === 'light' ? 0.94 : armorClass === 'heavy' ? 1.12 : 1.0;
    this.viewRig.armsRoot.scale.set(0.82 * cuffScale, 0.82 * cuffScale, 0.82);
  }

  registerDebugHooks(hooks: {
    getAudioTelemetry?: () => AudioTelemetry;
    getNetTelemetry?: () => NetDebugTelemetry;
    triggerTestFx?: (kind: TestFxKind) => void;
    getTelemetry?: () => TelemetrySessionReport;
    getVoiceStats?: () => VoiceLoadedStats;
  }): void {
    if (hooks.getAudioTelemetry) this.debugAudioGetter = hooks.getAudioTelemetry;
    if (hooks.getNetTelemetry) this.debugNetGetter = hooks.getNetTelemetry;
    if (hooks.triggerTestFx) this.debugTriggerFx = hooks.triggerTestFx;
    if (hooks.getTelemetry) this.debugTelemetryGetter = hooks.getTelemetry;
    if (hooks.getVoiceStats) this.debugVoiceGetter = hooks.getVoiceStats;
  }

  getLiveRenderStats(): { calls: number; triangles: number; geometries: number; textures: number; quality: GraphicsQuality } {
    return {
      calls: this.lastSceneCalls,
      triangles: this.lastSceneTriangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      quality: this.quality,
    };
  }

  getGpuRendererName(): string {
    try {
      const gl = this.renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      if (ext) {
        const val = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
        if (typeof val === 'string' && val.trim()) return val.trim().slice(0, 128);
      }
      const fallback = gl.getParameter(gl.RENDERER);
      if (typeof fallback === 'string' && fallback.trim()) return fallback.trim().slice(0, 128);
    } catch {
      // ignore WebGL query errors
    }
    return 'unknown';
  }

  private installDebugHook(): void {
    const self = this;
    window.__STARCREST_DEBUG__ = {
      getRenderStats: (): RenderStats => ({
        calls: self.lastSceneCalls,
        triangles: self.lastSceneTriangles,
        textures: self.renderer.info.memory.textures,
        geometries: self.renderer.info.memory.geometries,
        quality: self.quality,
        csmCascades: self.csm.cascades,
        n8aoEnabled: self.n8aoPass.enabled,
        ktx2Loaded: self.assets.ktx2Loaded,
        hdrLoaded: self.assets.hdrLoaded,
      }),
      setShowcaseCamera: (pos, lookAt) => {
        self.showcaseCameraActive = true;
        self.viewmodelRoot.visible = false;
        self.camera.position.set(pos[0], pos[1], pos[2]);
        self.camera.up.set(0, 1, 0);
        self.camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
        self.camera.updateMatrixWorld();
        self.render();
      },
      clearShowcaseCamera: () => {
        self.showcaseCameraActive = false;
        self.viewmodelRoot.visible = true;
        self.render();
      },
      get audio(): AudioTelemetry | null {
        return self.debugAudioGetter ? self.debugAudioGetter() : null;
      },
      getAudioTelemetry: (): AudioTelemetry | null =>
        self.debugAudioGetter ? self.debugAudioGetter() : null,
      get vfx(): VfxTelemetry {
        return self.vfx.getTelemetry();
      },
      get netMode() {
        return self.debugNetGetter ? self.debugNetGetter().netMode : 'offline';
      },
      get netState() {
        return self.debugNetGetter ? self.debugNetGetter().netState : 'disconnected';
      },
      get roomCode() {
        return self.debugNetGetter ? self.debugNetGetter().roomCode : '';
      },
      get pingMs() {
        return self.debugNetGetter ? self.debugNetGetter().pingMs : 0;
      },
      get botBackfill() {
        return self.debugNetGetter ? self.debugNetGetter().botBackfill : true;
      },
      get humanCount() {
        return self.debugNetGetter ? self.debugNetGetter().humanCount : 1;
      },
      get ackSeq() {
        return self.debugNetGetter ? self.debugNetGetter().ackSeq : 0;
      },
      get interpDelayMs() {
        return self.debugNetGetter ? self.debugNetGetter().interpDelayMs : 0;
      },
      get reconcileErrorM() {
        return self.debugNetGetter ? self.debugNetGetter().reconcileErrorM : 0;
      },
      triggerTestFx: (kind: TestFxKind) => {
        if (self.debugTriggerFx) {
          self.debugTriggerFx(kind);
        }
      },
      getTelemetry: (): TelemetrySessionReport | null =>
        self.debugTelemetryGetter ? self.debugTelemetryGetter() : null,
      getVoiceStats: (): VoiceLoadedStats | null =>
        self.debugVoiceGetter ? self.debugVoiceGetter() : null,
    };
  }

  isShowcaseCameraActive(): boolean {
    return this.showcaseCameraActive;
  }

  private createInstancedProp(
    source: THREE.Group,
    transforms: THREE.Matrix4[],
    castShadow: boolean,
    receiveShadow: boolean,
    respectSourceCastShadow = false
  ): void {
    if (transforms.length === 0) return;

    source.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    source.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        meshes.push(obj);
      }
    });

    const childLocal = new THREE.Matrix4();
    const finalMat = new THREE.Matrix4();

    for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
      const srcMesh = meshes[mIdx];
      const mat = srcMesh.material;
      if (Array.isArray(mat)) {
        for (const sub of mat) this.setupCsmForMaterial(sub);
      } else {
        this.setupCsmForMaterial(mat);
      }

      const inst = new THREE.InstancedMesh(
        srcMesh.geometry,
        mat,
        transforms.length
      );
      inst.castShadow = respectSourceCastShadow ? (castShadow && srcMesh.castShadow) : castShadow;
      inst.receiveShadow = receiveShadow;

      // Custom alpha-tested depth material for branch-card pine canopies so CSM casts real needle shadows
      if (
        mat instanceof THREE.MeshStandardMaterial &&
        mat.alphaTest > 0 &&
        mat.map
      ) {
        const depthMat = new THREE.MeshDepthMaterial({
          map: mat.map,
          alphaTest: mat.alphaTest,
          depthPacking: THREE.RGBADepthPacking,
          side: THREE.DoubleSide,
        });
        inst.customDepthMaterial = depthMat;
        this.mapOwnedDisposables.push(depthMat);
      }

      childLocal.copy(srcMesh.matrixWorld);
      for (let i = 0; i < transforms.length; i++) {
        finalMat.multiplyMatrices(transforms[i], childLocal);
        inst.setMatrixAt(i, finalMat);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.mapOwnedDisposables.push(inst);
      this.mapRoot.add(inst);
    }
  }

  private createBatchedRocks(
    sources: THREE.Group[],
    transforms: Array<{ matrix: THREE.Matrix4; variant: number }>
  ): void {
    if (transforms.length === 0 || sources.length === 0) return;

    const variantGeos: THREE.BufferGeometry[] = [];
    let sharedMat: THREE.Material | null = null;
    let totalVertices = 0;
    let totalIndices = 0;

    for (let v = 0; v < sources.length; v++) {
      const src = sources[v];
      src.updateMatrixWorld(true);
      let foundMesh: THREE.Mesh | null = null;
      src.traverse((obj) => {
        if (!foundMesh && obj instanceof THREE.Mesh) {
          foundMesh = obj;
        }
      });
      if (!foundMesh) continue;

      const mesh = foundMesh as THREE.Mesh;
      // Dequantize KHR_mesh_quantization Int16/Int8/Uint16 attributes to Float32Array BEFORE applyMatrix4
      const geo = dequantizeBufferGeometry(mesh.geometry);
      geo.applyMatrix4(mesh.matrixWorld);
      geo.computeBoundingBox();
      geo.computeBoundingSphere();
      variantGeos.push(geo);

      const posAttr = geo.attributes.position;
      totalVertices += posAttr ? posAttr.count : 0;
      totalIndices += geo.index ? geo.index.count : posAttr ? posAttr.count : 0;

      if (!sharedMat) {
        sharedMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      }
    }

    if (variantGeos.length === 0 || !sharedMat) return;
    this.setupCsmForMaterial(sharedMat);

    // Render all ~120 granite boulders across 3 unique silhouettes in 1 draw call
    const batched = new THREE.BatchedMesh(
      transforms.length,
      totalVertices,
      totalIndices,
      sharedMat
    );
    batched.castShadow = true;
    batched.receiveShadow = true;
    batched.perObjectFrustumCulled = true;
    batched.name = 'BatchedAlpineRocks';

    const geoIds: number[] = [];
    for (let v = 0; v < variantGeos.length; v++) {
      geoIds.push(batched.addGeometry(variantGeos[v]));
      variantGeos[v].dispose();
    }

    for (let i = 0; i < transforms.length; i++) {
      const { matrix, variant } = transforms[i];
      const geoId = geoIds[variant % geoIds.length];
      const instId = batched.addInstance(geoId);
      batched.setMatrixAt(instId, matrix);
    }

    batched.computeBoundingBox();
    batched.computeBoundingSphere();
    this.mapOwnedDisposables.push(batched);
    this.mapRoot.add(batched);
  }

  private scatterAlpineScenery(): void {
    const m = this.currentMap;
    const layout = getMapScenery(m);

    const pineLod0Transforms: THREE.Matrix4[] = [];
    const pineLod1Transforms: THREE.Matrix4[] = [];
    for (let i = 0; i < layout.pines.length; i++) {
      const p = layout.pines[i];
      this.tmpPos.set(p.x, p.y - 0.28, p.z);
      this.tmpEuler.set(p.tiltX, p.rotY, p.tiltZ);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(p.scaleXZ, p.scaleY, p.scaleXZ);
      const mat = new THREE.Matrix4().compose(
        this.tmpPos,
        this.tmpQuat,
        this.tmpScale
      );
      if (p.lod === 0) {
        pineLod0Transforms.push(mat);
      } else {
        pineLod1Transforms.push(mat);
      }
    }

    const rockTransforms: Array<{ matrix: THREE.Matrix4; variant: number }> = [];
    for (let i = 0; i < layout.rocks.length; i++) {
      const r = layout.rocks[i];
      this.tmpPos.set(r.x, r.y - 0.38 * r.sy, r.z);
      this.tmpEuler.set(r.rotX, r.rotY, r.rotZ);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(r.sx, r.sy, r.sz);
      const mat = new THREE.Matrix4().compose(
        this.tmpPos,
        this.tmpQuat,
        this.tmpScale
      );
      rockTransforms.push({ matrix: mat, variant: r.variant });
    }

    this.createInstancedProp(this.assets.models.alpine_pine, pineLod0Transforms, true, true);
    this.createInstancedProp(this.assets.models.alpine_pine_lod1, pineLod1Transforms, false, true);
    this.createBatchedRocks(
      [
        this.assets.models.alpine_rock_0,
        this.assets.models.alpine_rock_1,
        this.assets.models.alpine_rock_2,
      ],
      rockTransforms
    );

    // Subtle glowing Ski-Run Crest Boundary Beacons (2 instanced DC total, synchronized with physics cylinders)
    const pylonGeo = new THREE.CylinderGeometry(0.14, 0.28, 5.2, 6);
    pylonGeo.translate(0, 2.6, 0);
    const capGeo = new THREE.OctahedronGeometry(0.36, 0);
    capGeo.translate(0, 5.45, 0);
    const pylonMat = new THREE.MeshStandardMaterial({ color: 0x2d3642, metalness: 0.78, roughness: 0.36 });
    const capHex =
      m.theme.biome === 'caldera'
        ? 0xff7a29
        : m.theme.biome === 'mesa'
          ? 0xff9a38
          : m.theme.biome === 'canyon'
            ? 0x62d8ff
            : 0x52f2ff;
    const capMat = new THREE.MeshBasicMaterial({ color: capHex });
    this.setupCsmForMaterial(pylonMat);
    const pylonInst = new THREE.InstancedMesh(pylonGeo, pylonMat, layout.beacons.length);
    const capInst = new THREE.InstancedMesh(capGeo, capMat, layout.beacons.length);
    pylonInst.castShadow = false;
    pylonInst.receiveShadow = true;
    const bMat = new THREE.Matrix4();
    for (let i = 0; i < layout.beacons.length; i++) {
      const b = layout.beacons[i];
      bMat.makeTranslation(b.x, b.y - 0.25, b.z);
      pylonInst.setMatrixAt(i, bMat);
      capInst.setMatrixAt(i, bMat);
    }
    pylonInst.instanceMatrix.needsUpdate = true;
    capInst.instanceMatrix.needsUpdate = true;
    this.mapOwnedDisposables.push(pylonGeo, capGeo, pylonMat, capMat, pylonInst, capInst);
    this.mapRoot.add(pylonInst, capInst);
  }

  private buildAllBases(): void {
    const teams: Team[] = ['crimson_talon', 'azure_spire'];
    const platD = BASE_GEOMETRY.PLATFORM_DEPTH;
    const rampLen = BASE_GEOMETRY.RAMP_LENGTH;
    const towerOffsets = [-BASE_GEOMETRY.TOWER_OFFSET_X, BASE_GEOMETRY.TOWER_OFFSET_X];
    const upAxis = new THREE.Vector3(0, 1, 0);
    const unitScale = new THREE.Vector3(1, 1, 1);

    let radarDishGeo: THREE.BufferGeometry | null = null;
    let radarDishMat: THREE.Material | null = null;
    let radarTipGeo: THREE.BufferGeometry | null = null;
    const radarTipMatByTeam: Partial<Record<Team, THREE.Material>> = {};

    for (const team of teams) {
      const cfg = this.currentMap.bases[team];
      const cx = cfg.center.x;
      const baseY = cfg.center.y;
      const cz = cfg.center.z;

      // Group all static base meshes by shared material key so an entire base's
      // concrete/steel hull + armor trim + beacons + windows draw in <= 5 calls (1 shadow caster!)
      const staticBuckets = new Map<
        string,
        { mat: THREE.Material; castShadow: boolean; geos: THREE.BufferGeometry[] }
      >();
      let primaryTrimMat: THREE.Material | null = null;

      const collectStaticGroup = (
        root: THREE.Object3D,
        worldTransform: THREE.Matrix4,
        filter?: (mesh: THREE.Mesh) => boolean
      ): void => {
        root.updateMatrixWorld(true);
        const combined = new THREE.Matrix4();
        root.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
          if (filter && !filter(obj)) return;
          const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          if (!mat) return;
          const matName = (mat.name || mat.uuid).toLowerCase();
          const isPrimaryTrim = matName.includes('basetrimsheet');
          const isConcrete = matName.includes('baseconcrete');
          const isBaseDeck = matName.includes('basedeck');
          const isBaseHero = matName.includes('basehero');
          const isDarkSteel = matName.includes('darkstructuralsteel');
          const isTeamArmor = matName.includes('teamarmor');
          const isBeacon = matName.includes('teambeacon');
          const isWarmLight = matName.includes('warmfloodlight');
          const isIntLight = matName.includes('interiorlight');
          const isWindow = matName.includes('windowglass');
          const isCmdGlow = matName.includes('commandglow');
          if (isPrimaryTrim && !primaryTrimMat) { primaryTrimMat = mat; this.baseTrimMaterialRef = mat; }
          if (isConcrete && !this.baseConcreteMaterialRef) { this.baseConcreteMaterialRef = mat; }
          if (isBaseDeck && !this.baseDeckMaterialRef) { this.baseDeckMaterialRef = mat; }
          const key = isPrimaryTrim
            ? 'basetrimsheet'
            : isConcrete
              ? 'baseconcrete'
              : isBaseDeck
                ? 'basedeck'
                : isBaseHero
                  ? matName
                  : isDarkSteel
                    ? 'darkstructuralsteel'
                    : isTeamArmor
                      ? 'teamarmor'
                      : isBeacon
                        ? 'teambeacon'
                        : isWarmLight
                          ? 'warmfloodlight'
                          : isIntLight
                            ? 'interiorlight'
                            : isWindow
                              ? 'windowglass'
                              : isCmdGlow
                                ? 'commandglow'
                                : mat.uuid;
          let bucket = staticBuckets.get(key);
          if (!bucket) {
            bucket = {
              mat: isPrimaryTrim && primaryTrimMat ? primaryTrimMat : mat,
              castShadow: isPrimaryTrim || isConcrete || isBaseDeck || isBaseHero || isDarkSteel,
              geos: [],
            };
            staticBuckets.set(key, bucket);
          }
          combined.multiplyMatrices(worldTransform, obj.matrixWorld);
          const norm = normalizeGeometryForMerge(obj.geometry, combined);
          if (norm) bucket.geos.push(norm);
        });
      };

      // 1. Flag Bastion Platform
      const platProto = cloneTeamModel(this.assets.models.base_platform, team, true, true);
      collectStaticGroup(
        platProto,
        new THREE.Matrix4().compose(new THREE.Vector3(cx, baseY, cz), new THREE.Quaternion(), unitScale)
      );

      // 2. North & South Ski Launch Ramps
      const rampProto = cloneTeamModel(this.assets.models.base_ramp, team, true, true);
      collectStaticGroup(
        rampProto,
        new THREE.Matrix4().compose(
          new THREE.Vector3(cx, baseY, cz - platD / 2 - rampLen / 2),
          new THREE.Quaternion(),
          unitScale
        )
      );
      collectStaticGroup(
        rampProto,
        new THREE.Matrix4().compose(
          new THREE.Vector3(cx, baseY, cz + platD / 2 + rampLen / 2),
          new THREE.Quaternion().setFromAxisAngle(upAxis, Math.PI),
          unitScale
        )
      );

      // 3. Twin Flanking Armored Watchtowers + Instanced RadarDishes + Watchtower Auto-Turrets
      const towerRotY = team === 'crimson_talon' ? 0 : Math.PI;
      const towerQuat = new THREE.Quaternion().setFromAxisAngle(upAxis, towerRotY);
      const towerProto = cloneTeamModel(this.assets.models.base_tower, team, true, true);
      const protoRadar = towerProto.getObjectByName('RadarDish');
      if (protoRadar && protoRadar.parent) protoRadar.parent.remove(protoRadar);

      let teamRadarIdx = 0;
      for (let i = 0; i < towerOffsets.length; i++) {
        const tm = new THREE.Matrix4().compose(new THREE.Vector3(cx + towerOffsets[i], baseY, cz), towerQuat, unitScale);
        collectStaticGroup(towerProto, tm);

        // Extract exhaust vent world positions & RadarDish transform for instancing
        const towerClone = cloneTeamModel(this.assets.models.base_tower, team, false, true);
        towerClone.position.set(cx + towerOffsets[i], baseY, cz);
        towerClone.rotation.y = towerRotY;
        towerClone.updateMatrixWorld(true);
        for (const vn of ['ExhaustVentL', 'ExhaustVentR']) {
          const vent = towerClone.getObjectByName(vn);
          if (vent) {
            const wp = new THREE.Vector3();
            vent.getWorldPosition(wp);
            this.exhaustVents.push(wp);
          }
        }
        const radar = towerClone.getObjectByName('RadarDish');
        if (radar) {
          const worldPos = new THREE.Vector3();
          const worldQuat = new THREE.Quaternion();
          const worldScale = new THREE.Vector3();
          radar.getWorldPosition(worldPos);
          radar.getWorldQuaternion(worldQuat);
          radar.getWorldScale(worldScale);
          const invRadar = radar.matrixWorld.clone().invert();
          const dishLocal = new THREE.Matrix4();
          const tipLocal = new THREE.Matrix4();
          radar.traverse((o) => {
            if (!(o instanceof THREE.Mesh)) return;
            const m = Array.isArray(o.material) ? o.material[0] : o.material;
            if ((o.name || '').toLowerCase().includes('tip')) {
              tipLocal.multiplyMatrices(invRadar, o.matrixWorld);
              if (!radarTipGeo) radarTipGeo = o.geometry;
              if (!radarTipMatByTeam[team] && m) radarTipMatByTeam[team] = m;
            } else {
              dishLocal.multiplyMatrices(invRadar, o.matrixWorld);
              if (!radarDishGeo) radarDishGeo = o.geometry;
              if (!radarDishMat && m) radarDishMat = m;
            }
          });
          this.radarDishSlots.push({
            team,
            teamSlotIdx: teamRadarIdx++,
            pos: worldPos,
            baseQuat: worldQuat,
            scale: worldScale,
            yaw: i * 1.7,
            speed: 0.55 + (i % 2) * 0.15,
            dishLocal,
            tipLocal,
          });
        }

        // Articulated Watchtower Auto-Defense Turret (merge static pedestal into base hull)
        const turPos = cfg.turrets[i];
        const turMat4 = new THREE.Matrix4().compose(new THREE.Vector3(turPos.x, turPos.y, turPos.z), new THREE.Quaternion(), unitScale);
        const turret = cloneTeamModel(this.assets.models.base_turret, team, false, true);
        const yawNode = turret.getObjectByName('TurretYaw') ?? null;
        const pedGroup = new THREE.Group();
        const toRemove: THREE.Object3D[] = [];
        for (const child of turret.children) {
          if (child instanceof THREE.Mesh && child !== yawNode) {
            toRemove.push(child);
          }
        }
        for (const r of toRemove) {
          turret.remove(r);
          pedGroup.add(r);
        }
        collectStaticGroup(pedGroup, turMat4);

        turret.position.set(turPos.x, turPos.y, turPos.z);
        const sensorMats: THREE.MeshStandardMaterial[] = [];
        turret.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          obj.castShadow = false;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (let mIdx = 0; mIdx < mats.length; mIdx++) {
            const m = mats[mIdx];
            if (m instanceof THREE.MeshStandardMaterial && (m.name || '').toLowerCase().includes('sensorglow')) {
              const cm = m.clone();
              this.mapOwnedDisposables.push(cm);
              if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
              else obj.material = cm;
              sensorMats.push(cm);
            }
          }
        });
        this.setupCsmForObject(turret);
        this.mapRoot.add(turret);
        if (!this.turretVisuals[team]) this.turretVisuals[team] = [];
        const barrelNode = turret.getObjectByName('TurretBarrel') ?? null;
        this.attachTurretArchetypeBarrel(barrelNode, i === 0 ? 'rocket' : 'plasma', team);
        this.turretVisuals[team]!.push({
          id: `${team}_turret_${i}`,
          root: turret,
          yawNode,
          barrelNode,
          sensorMats,
        });
      }

      // 4. Armored Base Generator (static chassis merged into base hull; spinning rings & glowing core animated)
      const gen = cfg.generator;
      const genModel = cloneTeamModel(this.assets.models.base_generator, team, false, true);
      const genChassis = genModel.getObjectByName('GeneratorChassis');
      if (genChassis && genChassis.parent) {
        genChassis.parent.remove(genChassis);
        const gWrap = new THREE.Group();
        gWrap.add(genChassis);
        collectStaticGroup(
          gWrap,
          new THREE.Matrix4().compose(new THREE.Vector3(gen.x, baseY, gen.z), new THREE.Quaternion(), unitScale)
        );
      }
      genModel.position.set(gen.x, baseY, gen.z);
      const coreMats: THREE.MeshStandardMaterial[] = [];
      genModel.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.castShadow = false;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let mIdx = 0; mIdx < mats.length; mIdx++) {
          const m = mats[mIdx];
          if (m instanceof THREE.MeshStandardMaterial && (m.name || '').toLowerCase().includes('coreglow')) {
            const cm = m.clone();
            this.mapOwnedDisposables.push(cm);
            if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
            else obj.material = cm;
            coreMats.push(cm);
          }
        }
      });
      this.setupCsmForObject(genModel);
      this.mapRoot.add(genModel);
      this.generatorVisuals[team] = {
        root: genModel,
        rings: genModel.getObjectByName('ContainmentRings') ?? null,
        coreMats,
        pos: { x: gen.x, y: baseY + 2.2, z: gen.z },
      };

      // 5. Fortified Multi-Room Command & Generator Bunker (merged into staticBuckets: 0 extra shadow casters!)
      const zSign = team === 'crimson_talon' ? 1 : -1;
      const bunkerCenterZOff = (BASE_GEOMETRY.BUNKER_Z_START + BASE_GEOMETRY.BUNKER_Z_END) * 0.5;
      const bunkerRotY = team === 'crimson_talon' ? 0 : Math.PI;
      const bunkerQuat = new THREE.Quaternion().setFromAxisAngle(upAxis, bunkerRotY);
      const bunkerProto = cloneTeamModel(this.assets.models.base_bunker, team, true, true);
      collectStaticGroup(
        bunkerProto,
        new THREE.Matrix4().compose(
          new THREE.Vector3(cx, baseY, cz + zSign * bunkerCenterZOff),
          bunkerQuat,
          unitScale
        )
      );

      // 5b. Indoor Gen-Room Ceiling-Suspended Auto-Defense Turret (cfg.turrets[2], pilotable via [O])
      const indoorTurPos = cfg.turrets[2];
      if (indoorTurPos) {
        const iTurret = cloneTeamModel(this.assets.models.base_turret, team, false, true);
        const iYawNode = iTurret.getObjectByName('TurretYaw') ?? null;
        // Drop ground pedestal since base_bunker.glb provides the armored overhead ceiling mount bracket
        for (const child of [...iTurret.children]) {
          if (child instanceof THREE.Mesh && child !== iYawNode) {
            iTurret.remove(child);
          }
        }
        // Barrel pivot sits at local y=+1.29, so y = indoorTurPos.y - 1.55 aligns muzzles at 22.09m cleanly below the 22.35m ceiling stanchion
        iTurret.position.set(indoorTurPos.x, indoorTurPos.y - 1.55, indoorTurPos.z);
        const iSensorMats: THREE.MeshStandardMaterial[] = [];
        iTurret.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh)) return;
          obj.castShadow = false;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (let mIdx = 0; mIdx < mats.length; mIdx++) {
            const m = mats[mIdx];
            if (m instanceof THREE.MeshStandardMaterial && (m.name || '').toLowerCase().includes('sensorglow')) {
              const cm = m.clone();
              this.mapOwnedDisposables.push(cm);
              if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
              else obj.material = cm;
              iSensorMats.push(cm);
            }
          }
        });
        this.setupCsmForObject(iTurret);
        this.mapRoot.add(iTurret);
        if (!this.turretVisuals[team]) this.turretVisuals[team] = [];
        const iBarrel = iTurret.getObjectByName('TurretBarrel') ?? null;
        this.attachTurretArchetypeBarrel(iBarrel, 'blaster', team);
        this.turretVisuals[team]!.push({
          id: `${team}_turret_2`,
          root: iTurret,
          yawNode: iYawNode,
          barrelNode: iBarrel,
          sensorMats: iSensorMats,
        });
      }

      // 5c. Armored VTOL Vehicle Pad + Meshy Requisition Kiosk (`vehicle_pad.glb`, STARCREST-155)
      const vPad = cfg.vehiclePad;
      const vPadModel = cloneTeamModel(this.assets.models.vehicle_pad, team, false, true);
      vPadModel.position.set(vPad.x, baseY, vPad.z);
      vPadModel.rotation.y = team === 'crimson_talon' ? 0 : Math.PI;
      let vPadGlowMesh: THREE.Object3D | null = null;
      let vPadGlowMat: THREE.MeshStandardMaterial | null = null;
      vPadModel.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.receiveShadow = true;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let mIdx = 0; mIdx < mats.length; mIdx++) {
          const m = mats[mIdx];
          if (m instanceof THREE.MeshStandardMaterial && (m.name || '').toLowerCase().includes('vehiclepadglow')) {
            const cm = m.clone();
            this.mapOwnedDisposables.push(cm);
            if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
            else obj.material = cm;
            vPadGlowMesh = obj;
            vPadGlowMat = cm;
          }
        }
      });
      this.setupCsmForObject(vPadModel);
      this.mapRoot.add(vPadModel);
      if (vPadGlowMesh && vPadGlowMat) {
        this.vehiclePadGlows[team] = { mesh: vPadGlowMesh, mat: vPadGlowMat };
      }

      // 5c-bis. Generator-Powered Outdoor Nanite Repair Bay (`repair_pad.glb`, STARCREST-154 / v19.3)
      const repPad = cfg.repairPad;
      const repModel = cloneTeamModel(this.assets.models.repair_pad, team, false, true);
      repModel.position.set(repPad.x, baseY, repPad.z);
      repModel.rotation.y = team === 'crimson_talon' ? 0 : Math.PI;
      const repGlowMats: THREE.MeshStandardMaterial[] = [];
      repModel.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        obj.receiveShadow = true;
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (let mIdx = 0; mIdx < mats.length; mIdx++) {
          const m = mats[mIdx];
          if (m instanceof THREE.MeshStandardMaterial) {
            const mn = (m.name || '').toLowerCase();
            if (mn.includes('repairemerald') || mn.includes('repairpadglow')) {
              const cm = m.clone();
              this.mapOwnedDisposables.push(cm);
              if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
              else obj.material = cm;
              repGlowMats.push(cm);
            }
          }
        }
      });
      this.setupCsmForObject(repModel);
      this.mapRoot.add(repModel);
      const repEmitter = repModel.getObjectByName('EmitterRing') ?? null;
      this.repairPadVisuals[team] = { root: repModel, emitterRing: repEmitter, glowMats: repGlowMats };

      // 5c. Bunker Rooftop Radar Sensor Array (reuses existing instanced RadarDish = 0 extra draw calls!)
      const roofRadar = cfg.radarSensor;
      if (this.radarDishSlots.length > 0) {
        const refSlot = this.radarDishSlots.find((s) => s.team === team);
        if (refSlot) {
          this.radarDishSlots.push({
            team,
            teamSlotIdx: teamRadarIdx++,
            pos: new THREE.Vector3(roofRadar.x, roofRadar.y + 0.35, roofRadar.z),
            baseQuat: bunkerQuat.clone(),
            scale: new THREE.Vector3(1.15, 1.15, 1.15),
            yaw: 0.9,
            speed: 0.72,
            dishLocal: refSlot.dishLocal,
            tipLocal: refSlot.tipLocal,
          });
        }
      }

      // 5d. Animated Hexagonal Fresnel Team Force-Field Portals (East & West Armory gates: 1 merged mesh = 1 DC/team!)
      const ffColor = team === 'crimson_talon' ? new THREE.Color(0xff4636) : new THREE.Color(0x28c8ff);
      const ffMat = new THREE.ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uColor: { value: ffColor },
          uOpacity: { value: 1.0 },
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalW;
          varying vec3 vViewDir;
          void main() {
            vUv = uv;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vNormalW = normalize(mat3(modelMatrix) * normal);
            vViewDir = normalize(cameraPosition - wp.xyz);
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          uniform float uTime;
          uniform vec3 uColor;
          uniform float uOpacity;
          varying vec2 vUv;
          varying vec3 vNormalW;
          varying vec3 vViewDir;

          float hexDist(vec2 p) {
            p = abs(p);
            return max(dot(p, normalize(vec2(1.0, 1.7320508))), p.x);
          }

          void main() {
            vec2 g = vec2(vUv.x * 11.0, vUv.y * 9.5 + uTime * 0.35);
            vec2 r = vec2(1.0, 1.7320508);
            vec2 h = r * 0.5;
            vec2 a = mod(g, r) - h;
            vec2 b = mod(g - h, r) - h;
            vec2 gv = dot(a, a) < dot(b, b) ? a : b;
            float hd = hexDist(gv);
            float hexEdge = smoothstep(0.42, 0.49, hd);

            float scan = 0.5 + 0.5 * sin(vUv.y * 28.0 - uTime * 4.5);
            float borderX = smoothstep(0.0, 0.10, vUv.x) * smoothstep(0.0, 0.10, 1.0 - vUv.x);
            float borderY = smoothstep(0.0, 0.10, vUv.y) * smoothstep(0.0, 0.10, 1.0 - vUv.y);
            float frameGlow = 1.0 - borderX * borderY;
            float fresnel = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewDir))), 1.7);

            float alpha = (0.16 + hexEdge * 0.36 + frameGlow * 0.44 + fresnel * 0.25 + scan * 0.08) * uOpacity;
            vec3 col = uColor * (1.25 + hexEdge * 0.95 + frameGlow * 1.15 + scan * 0.28);
            gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.85));
          }
        `,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      this.mapOwnedDisposables.push(ffMat);

      const ffGeos: THREE.BufferGeometry[] = [];
      for (const side of [-1, 1] as const) {
        const plane = new THREE.PlaneGeometry(4.4, 4.0);
        plane.rotateY(Math.PI * 0.5);
        plane.translate(cx + side * 17.4, baseY + 2.0, cz + zSign * 32.0);
        ffGeos.push(plane);
      }
      const mergedFf = mergeGeometries(ffGeos, false);
      for (const g of ffGeos) g.dispose();
      if (mergedFf) {
        this.mapOwnedDisposables.push(mergedFf);
        const ffMesh = new THREE.Mesh(mergedFf, ffMat);
        ffMesh.castShadow = false;
        ffMesh.receiveShadow = false;
        ffMesh.renderOrder = 2;
        this.mapRoot.add(ffMesh);
        this.forceFieldVisuals[team] = { mesh: ffMesh, mat: ffMat, opacity: 1.0 };
      }

      // Emit merged static meshes per base (only 1 castShadow mesh per base!)
      for (const bucket of staticBuckets.values()) {
        if (bucket.geos.length === 0) continue;
        const merged = mergeGeometries(bucket.geos, false);
        for (const g of bucket.geos) g.dispose();
        if (!merged) continue;
        this.mapOwnedDisposables.push(merged);
        this.setupCsmForMaterial(bucket.mat);
        const mesh = new THREE.Mesh(merged, bucket.mat);
        mesh.castShadow = bucket.castShadow;
        mesh.receiveShadow = true;
        this.mapRoot.add(mesh);
      }

      // 5. Subtle Translucent Vertical Base Beacon Beam
      const beamMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(cfg.accentHex).multiplyScalar(1.35),
        transparent: true,
        opacity: 0.12,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const beamGeo = new THREE.CylinderGeometry(0.65, 1.55, 130, 14, 1, true);
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.position.set(cx, baseY + 69, cz);
      this.mapOwnedDisposables.push(beamGeo, beamMat);
      this.mapRoot.add(beam);
      this.beaconBeams.push(beam);
    }

    // Build GPU-instanced rotating RadarDishes (3 draw calls total for all 4 animated dishes vs 8!)
    if (radarDishGeo && radarDishMat && this.radarDishSlots.length > 0) {
      this.setupCsmForMaterial(radarDishMat);
      const inst = new THREE.InstancedMesh(radarDishGeo, radarDishMat, this.radarDishSlots.length);
      inst.castShadow = false;
      inst.receiveShadow = true;
      inst.frustumCulled = false;
      this.radarDishInst = inst;
      this.mapOwnedDisposables.push(inst);
      this.mapRoot.add(inst);
    }
    if (radarTipGeo) {
      for (const team of teams) {
        const tipMat = radarTipMatByTeam[team];
        const count = this.radarDishSlots.filter((s) => s.team === team).length;
        if (!tipMat || count === 0) continue;
        this.setupCsmForMaterial(tipMat);
        const inst = new THREE.InstancedMesh(radarTipGeo, tipMat, count);
        inst.castShadow = false;
        inst.receiveShadow = false;
        inst.frustumCulled = false;
        this.radarTipInstByTeam[team] = inst;
        this.mapOwnedDisposables.push(inst);
        this.mapRoot.add(inst);
      }
    }
    this.syncRadarDishMatrices();
  }

  private syncRadarDishMatrices(): void {
    const up = this.tmpUp;
    const rotQ = new THREE.Quaternion();
    const worldQ = new THREE.Quaternion();
    const worldM = new THREE.Matrix4();
    const finalM = new THREE.Matrix4();
    for (let i = 0; i < this.radarDishSlots.length; i++) {
      const s = this.radarDishSlots[i];
      rotQ.setFromAxisAngle(up, s.yaw);
      worldQ.copy(s.baseQuat).multiply(rotQ);
      worldM.compose(s.pos, worldQ, s.scale);
      if (this.radarDishInst) {
        finalM.multiplyMatrices(worldM, s.dishLocal);
        this.radarDishInst.setMatrixAt(i, finalM);
      }
      const tipInst = this.radarTipInstByTeam[s.team];
      if (tipInst) {
        finalM.multiplyMatrices(worldM, s.tipLocal);
        tipInst.setMatrixAt(s.teamSlotIdx, finalM);
      }
    }
    if (this.radarDishInst) this.radarDishInst.instanceMatrix.needsUpdate = true;
    for (const team of ['crimson_talon', 'azure_spire'] as const) {
      const tipInst = this.radarTipInstByTeam[team];
      if (tipInst) tipInst.instanceMatrix.needsUpdate = true;
    }
  }


  private attachTurretArchetypeBarrel(barrelNode: THREE.Object3D | null, kind: TurretKind, team: Team): void {
    if (!barrelNode) return;
    // Sleek, low-profile PBR archetype muzzle collars & accelerator rails hugging Meshy base_turret.glb (STARCREST-155)
    const shroudHex = team === 'crimson_talon' ? 0x454c56 : 0x525e6c;
    const accentHex =
      kind === 'rocket'
        ? 0xffaa28
        : kind === 'plasma'
          ? 0xff6a24
          : kind === 'blaster'
            ? 0x48f0ff
            : 0x3cff7a;
    const metalParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const addBox = (sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz);
      g.translate(x, y, z);
      metalParts.push(g);
    };
    const addCyl = (rt: number, rb: number, h: number, x: number, y: number, z: number, rx = Math.PI * 0.5) => {
      const g = new THREE.CylinderGeometry(rt, rb, h, 10);
      g.rotateX(rx);
      g.translate(x, y, z);
      metalParts.push(g);
    };
    const addGlowRing = (r: number, tube: number, x: number, y: number, z: number) => {
      const g = new THREE.TorusGeometry(r, tube, 8, 14);
      g.translate(x, y, z);
      glowParts.push(g);
    };

    if (kind === 'rocket') {
      // Sleek twin flanking micro-pod missile guide fins + amber target muzzle ring
      addBox(0.08, 0.24, 0.54, -0.26, 0.02, -0.26);
      addBox(0.08, 0.24, 0.54,  0.26, 0.02, -0.26);
      addBox(0.56, 0.05, 0.34,  0.00, 0.14, -0.22);
      addGlowRing(0.16, 0.026, 0, 0.02, -0.54);
    } else if (kind === 'plasma') {
      // Sleek thermal heat-sink fin collar + twin glowing plasma containment coils
      addCyl(0.155, 0.175, 0.38, 0, 0.02, -0.26);
      addBox(0.04, 0.26, 0.36, -0.17, 0.02, -0.26);
      addBox(0.04, 0.26, 0.36,  0.17, 0.02, -0.26);
      addGlowRing(0.165, 0.022, 0, 0.02, -0.22);
      addGlowRing(0.150, 0.022, 0, 0.02, -0.44);
    } else if (kind === 'blaster') {
      // Low-profile twin magnetic ricochet rail blades + cyan accelerator strip
      addBox(0.045, 0.065, 0.56, -0.135, 0.02, -0.32);
      addBox(0.045, 0.065, 0.56,  0.135, 0.02, -0.32);
      const railGlow = new THREE.BoxGeometry(0.055, 0.032, 0.46);
      railGlow.translate(0, 0.02, -0.34);
      glowParts.push(railGlow);
    } else {
      // Heavy reinforced octagonal mortar muzzle brake collar + emerald ring
      addCyl(0.22, 0.25, 0.38, 0, 0.03, -0.30);
      addBox(0.52, 0.09, 0.22, 0, 0.03, -0.24);
      addGlowRing(0.225, 0.030, 0, 0.03, -0.52);
    }

    const mergedMetal = mergeGeometries(metalParts, false);
    for (let i = 0; i < metalParts.length; i++) metalParts[i].dispose();
    if (mergedMetal) {
      const mech = this.assets.sharedTextures.mechSteel;
      const mat = new THREE.MeshStandardMaterial({
        color: shroudHex,
        metalness: 0.78,
        roughness: 0.36,
        normalMap: mech.normal ?? null,
        normalScale: new THREE.Vector2(0.85, 0.85),
        aoMap: mech.orm ?? null,
        roughnessMap: mech.orm ?? null,
        metalnessMap: mech.orm ?? null,
      });
      this.setupCsmForMaterial(mat);
      const mesh = new THREE.Mesh(mergedMetal, mat);
      mesh.castShadow = false;
      barrelNode.add(mesh);
      this.mapOwnedDisposables.push(mergedMetal, mat);
    }
    const mergedGlow = glowParts.length === 1 ? glowParts[0] : mergeGeometries(glowParts, false);
    if (glowParts.length > 1) {
      for (let i = 0; i < glowParts.length; i++) glowParts[i].dispose();
    }
    if (mergedGlow) {
      const glowMat = new THREE.MeshBasicMaterial({
        color: accentHex,
        transparent: true,
        opacity: 0.92,
      });
      const glowMesh = new THREE.Mesh(mergedGlow, glowMat);
      barrelNode.add(glowMesh);
      this.mapOwnedDisposables.push(mergedGlow, glowMat);
    }
  }

  private buildMidfieldStation(): void {
    const midPos = this.currentMap.midfieldStation;
    const midY = midPos.y;
    const outpost = cloneAssetScene(this.assets.models.midfield_outpost, false, true);
    outpost.position.set(midPos.x, midY, midPos.z);
    this.setupCsmForObject(outpost);
    this.mapRoot.add(outpost);

    // Capturable Midfield Outpost Control Switch Pylon (`outpost_switch.glb`, STARCREST-086 / v19.3)
    const swGroup = cloneAssetScene(this.assets.models.outpost_switch, false, true);
    swGroup.position.set(midPos.x, midY, midPos.z + 3.4);
    const swCrystal = swGroup.getObjectByName('SwitchCrystal') ?? null;
    let swCrystalMat: THREE.MeshStandardMaterial | null = null;
    swGroup.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.receiveShadow = true;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let mIdx = 0; mIdx < mats.length; mIdx++) {
        const m = mats[mIdx];
        if (m instanceof THREE.MeshStandardMaterial && (m.name || '').toLowerCase().includes('switchglow')) {
          const cm = m.clone();
          this.mapOwnedDisposables.push(cm);
          if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
          else obj.material = cm;
          swCrystalMat = cm;
        }
      }
    });
    this.setupCsmForObject(swGroup);
    this.mapRoot.add(swGroup);
    if (swCrystal && swCrystalMat) {
      this.outpostSwitchVisual = { group: swGroup, crystal: swCrystal, mat: swCrystalMat };
    }

    // Midfield Outpost Heavy Mortar Defense Turret (STARCREST-086 + STARCREST-088)
    const outTurPos: Vec3 = this.currentMap.hasSkybridge
      ? { x: midPos.x + 5.6, y: midY + 0.1, z: midPos.z - 4.2 }
      : { x: midPos.x, y: midY + 5.1, z: midPos.z - 2.4 };
    const outTurret = cloneTeamModel(this.assets.models.base_turret, 'crimson_talon', false, true);
    outTurret.position.set(outTurPos.x, outTurPos.y, outTurPos.z);
    const outSensorMats: THREE.MeshStandardMaterial[] = [];
    const outTeamAccentMats: THREE.MeshStandardMaterial[] = [];
    outTurret.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = false;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (let mIdx = 0; mIdx < mats.length; mIdx++) {
        const m = mats[mIdx];
        if (m instanceof THREE.MeshStandardMaterial) {
          const n = (m.name || '').toLowerCase();
          if (n.includes('sensorglow')) {
            const cm = m.clone();
            this.mapOwnedDisposables.push(cm);
            if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
            else obj.material = cm;
            outSensorMats.push(cm);
          } else if (n.includes('crimson') || n.includes('accent') || n.includes('team')) {
            const cm = m.clone();
            this.mapOwnedDisposables.push(cm);
            if (Array.isArray(obj.material)) obj.material[mIdx] = cm;
            else obj.material = cm;
            outTeamAccentMats.push(cm);
          }
        }
      }
    });
    const outBarrel = outTurret.getObjectByName('TurretBarrel') ?? null;
    this.attachTurretArchetypeBarrel(outBarrel, 'mortar', 'crimson_talon');
    this.setupCsmForObject(outTurret);
    this.mapRoot.add(outTurret);
    this.outpostTurretVisual = {
      id: 'midfield_turret',
      root: outTurret,
      yawNode: outTurret.getObjectByName('TurretYaw') ?? null,
      barrelNode: outBarrel,
      sensorMats: outSensorMats,
      teamAccentMats: outTeamAccentMats,
    };

    const placements: Array<{ pos: Vec3; rotY: number; team: Team | 'neutral'; index: number }> = [];
    for (const team of ['crimson_talon', 'azure_spire'] as const) {
      const cfg = this.currentMap.bases[team];
      for (let idx = 0; idx < cfg.inventoryStations.length; idx++) {
        const st = cfg.inventoryStations[idx];
        placements.push({ pos: st, rotY: st.x < 0 ? Math.PI * 0.5 : -Math.PI * 0.5, team, index: idx });
      }
    }
    placements.push({
      pos: { x: midPos.x, y: midY, z: midPos.z },
      rotY: 0,
      team: 'neutral',
      index: 0,
    });

    const src = this.assets.models.inventory_terminal;
    src.updateMatrixWorld(true);
    let chassisMesh: THREE.Mesh | null = null;
    let glowMesh: THREE.Mesh | null = null;
    src.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (mat instanceof THREE.MeshStandardMaterial && (mat.name || '').toLowerCase().includes('statusglow')) {
        glowMesh = obj;
      } else if (!chassisMesh) {
        chassisMesh = obj;
      }
    });

    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const makeMat = (p: { pos: Vec3; rotY: number }, local: THREE.Matrix4): THREE.Matrix4 =>
      new THREE.Matrix4()
        .compose(new THREE.Vector3(p.pos.x, p.pos.y, p.pos.z), new THREE.Quaternion().setFromAxisAngle(up, p.rotY), one)
        .multiply(local);

    if (chassisMesh) {
      const cm = chassisMesh as THREE.Mesh;
      const mat = Array.isArray(cm.material) ? cm.material[0] : cm.material;
      this.setupCsmForMaterial(mat);
      const inst = new THREE.InstancedMesh(cm.geometry, mat, placements.length);
      inst.castShadow = false;
      inst.receiveShadow = true;
      for (let i = 0; i < placements.length; i++) {
        inst.setMatrixAt(i, makeMat(placements[i], cm.matrixWorld));
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.mapOwnedDisposables.push(inst);
      this.mapRoot.add(inst);
    }

    if (glowMesh) {
      const gm = glowMesh as THREE.Mesh;
      const statusMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
      this.mapOwnedDisposables.push(statusMat);
      const statusInst = new THREE.InstancedMesh(gm.geometry, statusMat, placements.length);
      statusInst.castShadow = false;
      statusInst.receiveShadow = false;
      const initCol = new THREE.Color(0.35, 1.85, 0.95);
      for (let i = 0; i < placements.length; i++) {
        const p = placements[i];
        statusInst.setMatrixAt(i, makeMat(p, gm.matrixWorld));
        statusInst.setColorAt(i, initCol);
        this.terminalStatusEntries.push({ team: p.team, index: p.index });
      }
      statusInst.instanceMatrix.needsUpdate = true;
      if (statusInst.instanceColor) statusInst.instanceColor.needsUpdate = true;
      statusInst.computeBoundingSphere();
      this.terminalStatusInst = statusInst;
      this.mapOwnedDisposables.push(statusInst);
      this.mapRoot.add(statusInst);
    }
  }

  private createFlagVisual(team: Team): FlagVisual {
    const cfg = this.currentMap.bases[team];
    const group = new THREE.Group();

    const poleModel = cloneTeamModel(this.assets.models.flag_pole, team, false, true);
    this.setupCsmForObject(poleModel);
    group.add(poleModel);

    // Dynamic vertex-waving cloth banner attached to mounting rings
    const clothGeo = new THREE.PlaneGeometry(2.2, 1.25, 14, 8);
    clothGeo.translate(1.12, 0, 0);
    const clothBasePos = new Float32Array(clothGeo.attributes.position.array);

    const clothMat = new THREE.MeshStandardMaterial({
      color: cfg.colorHex,
      emissive: cfg.colorHex,
      emissiveIntensity: 0.55,
      roughness: 0.55,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    this.setupCsmForMaterial(clothMat);
    const cloth = new THREE.Mesh(clothGeo, clothMat);
    cloth.position.set(0, 3.52, 0);
    cloth.castShadow = true;
    cloth.receiveShadow = true;
    group.add(cloth);

    this.scene.add(group);
    return {
      group,
      cloth,
      clothBasePos,
      lastPos: new THREE.Vector3(),
    };
  }

  private createMuzzleStarGroup(
    colorHex: number,
    size: number,
    length: number
  ): { group: THREE.Group; geo: THREE.BufferGeometry; mat: THREE.ShaderMaterial } {
    const group = new THREE.Group();
    const mat = createMuzzleStarMaterial(colorHex);
    const frontGeo = new THREE.PlaneGeometry(size, size);
    frontGeo.translate(0, 0, -0.02);

    const mkFin = (rotZ: number): THREE.BufferGeometry => {
      const g = new THREE.PlaneGeometry(size * 0.72, length);
      g.rotateX(Math.PI / 2);
      g.translate(0, 0, -length * 0.42);
      if (rotZ !== 0) g.rotateZ(rotZ);
      return g;
    };
    const parts = [frontGeo, mkFin(0), mkFin(Math.PI / 3), mkFin(-Math.PI / 3)];
    const mergedGeo = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();

    const geo = mergedGeo ?? new THREE.PlaneGeometry(size, size);
    const mesh = new THREE.Mesh(geo, mat);
    group.add(mesh);
    group.visible = false;
    return { group, geo, mat };
  }

  private buildThirdPersonWeaponTemplate(source: THREE.Group): THREE.Group {
    const out = new THREE.Group();
    source.updateMatrixWorld(true);
    const invRoot = source.matrixWorld.clone().invert();
    const relMat = new THREE.Matrix4();
    const metalGeos: THREE.BufferGeometry[] = [];
    let metalMat: THREE.Material | null = null;
    let fallbackMat: THREE.Material | null = null;

    source.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
      const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
      if (!mat) return;
      const lower = (mat.name || '').toLowerCase();
      if (lower.includes('opticglass')) return;

      relMat.multiplyMatrices(invRoot, obj.matrixWorld);
      if (lower.includes('chassis')) {
        const chassisMesh = new THREE.Mesh(obj.geometry, mat);
        chassisMesh.applyMatrix4(relMat);
        chassisMesh.castShadow = false;
        chassisMesh.receiveShadow = true;
        out.add(chassisMesh);
        return;
      }

      if (!metalMat && (lower.includes('titanium') || lower.includes('gunmetal') || lower.includes('steel'))) {
        metalMat = mat;
      }
      if (!fallbackMat) fallbackMat = mat;

      const clean = normalizeGeometryForMerge(obj.geometry, relMat);
      if (clean) metalGeos.push(clean);
    });

    if (metalGeos.length > 0 && (metalMat ?? fallbackMat)) {
      const merged = mergeGeometries(metalGeos, false);
      for (const g of metalGeos) g.dispose();
      if (merged) {
        this.extraDisposables.push(merged);
        const metalMesh = new THREE.Mesh(merged, (metalMat ?? fallbackMat)!);
        metalMesh.castShadow = false;
        metalMesh.receiveShadow = true;
        out.add(metalMesh);
      }
    } else {
      for (const g of metalGeos) g.dispose();
    }

    return out;
  }

  private getThirdPersonWeaponTemplates(): Record<WeaponId, THREE.Group> {
    if (!this.thirdPersonWeaponTemplates) {
      this.thirdPersonWeaponTemplates = {
        discus: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_discus),
        chaingun: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_chaingun),
        grenade: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_grenade),
        laser: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_laser),
        mortar: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_mortar),
        plasma: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_plasma),
        elf: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_elf),
        blaster: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_blaster),
        targeter: this.buildThirdPersonWeaponTemplate(this.assets.models.weapon_targeter),
      };
    }
    return this.thirdPersonWeaponTemplates;
  }

  private createActorVisual(actor: ActorState): ActorVisual {
    const group = new THREE.Group();
    const cls: ArmorClassId = actor.armorClass ?? 'medium';
    const modelKey = `trooper_${cls}` as ModelKey;
    const lod0Root = cloneTeamModel(this.assets.models[modelKey], actor.team, true, true);

    const rig = bindTrooperRig(lod0Root);

    // Cast CSM shadows ONLY from the primary ArmorPrimary/TeamArmor SkinnedMesh primitive (1 shadow draw call per cascade!)
    const legacyShadowParts = new Set(['hipsarmor', 'chestarmor', 'headarmor', 'thigharmorl', 'thigharmorr', 'shinarmorl', 'shinarmorr']);
    lod0Root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const isPrimaryArmor = mats.some((m) => {
        const n = (m?.name || '').toLowerCase();
        return n.includes('armorprimary') || n.includes('teamarmor');
      });
      if (obj instanceof THREE.SkinnedMesh) {
        obj.castShadow = isPrimaryArmor;
      } else if (!isPrimaryArmor && !legacyShadowParts.has((obj.name || '').toLowerCase())) {
        obj.castShadow = false;
      }
    });

    this.setupCsmForObject(lod0Root);
    group.add(lod0Root);

    const nozzleL = rig.nozzleL ?? lod0Root;
    const nozzleR = rig.nozzleR ?? lod0Root;

    // Dual animated HDR plasma thruster exhaust cones mounted to NozzleL & NozzleR
    const flameGeo = new THREE.ConeGeometry(0.13, 1.18, 12, 1, true);
    flameGeo.translate(0, -0.59, 0);
    const flameMat = createJetpackFlameMaterial();

    const flameL = new THREE.Mesh(flameGeo, flameMat);
    flameL.position.set(0, -0.08, 0);
    flameL.visible = false;
    nozzleL.add(flameL);

    const flameR = new THREE.Mesh(flameGeo, flameMat);
    flameR.position.set(0, -0.08, 0);
    flameR.visible = false;
    nozzleR.add(flameR);

    // 3rd-person CNC weapon silhouettes mounted to WeaponMount on ElbowR (aligned in trooperAnim.ts)
    const weaponMount = new THREE.Group();
    if (rig.weaponMount) {
      weaponMount.position.set(0.0, 0.085, -0.05);
      weaponMount.rotation.set(0, 0, 0);
      weaponMount.scale.setScalar(0.88);
      rig.weaponMount.add(weaponMount);
    } else {
      weaponMount.position.set(0.04, -0.50, -0.10);
      weaponMount.rotation.x = -0.85;
      weaponMount.scale.setScalar(0.92);
      (rig.shoulderR ?? lod0Root).add(weaponMount);
    }

    const tpTemplates = this.getThirdPersonWeaponTemplates();
    const wDiscus = cloneAssetScene(tpTemplates.discus, false, true);
    const wChaingun = cloneAssetScene(tpTemplates.chaingun, false, true);
    const wGrenade = cloneAssetScene(tpTemplates.grenade, false, true);
    const wLaser = cloneAssetScene(tpTemplates.laser, false, true);
    const wMortar = cloneAssetScene(tpTemplates.mortar, false, true);
    const wPlasma = cloneAssetScene(tpTemplates.plasma, false, true);
    this.setupCsmForObject(wDiscus);
    this.setupCsmForObject(wChaingun);
    this.setupCsmForObject(wGrenade);
    this.setupCsmForObject(wLaser);
    this.setupCsmForObject(wMortar);
    this.setupCsmForObject(wPlasma);
    wChaingun.visible = false;
    wGrenade.visible = false;
    wLaser.visible = false;
    wMortar.visible = false;
    wPlasma.visible = false;
    weaponMount.add(wDiscus, wChaingun, wGrenade, wLaser, wMortar, wPlasma);

    // Translucent hexagonal energy aura for active Shield Pack
    const shieldGeo = new THREE.IcosahedronGeometry(1.18, 1);
    const shieldMat = new THREE.MeshBasicMaterial({
      color: actor.team === 'crimson_talon' ? 0xff623c : 0x52e5ff,
      wireframe: true,
      transparent: true,
      opacity: 0.42,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const shieldMesh = new THREE.Mesh(shieldGeo, shieldMat);
    shieldMesh.position.set(0, 1.08, 0);
    shieldMesh.visible = false;
    group.add(shieldMesh);

    // Translucent violet-cyan ECM ripple ring for active Sensor Jammer Pack (STARCREST-087)
    const jammerGeo = new THREE.TorusGeometry(1.05, 0.055, 8, 22);
    jammerGeo.rotateX(Math.PI * 0.5);
    const jammerMat = new THREE.MeshBasicMaterial({
      color: 0x9b66ff,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const jammerMesh = new THREE.Mesh(jammerGeo, jammerMat);
    jammerMesh.position.set(0, 1.05, 0);
    jammerMesh.visible = false;
    group.add(jammerMesh);

    // 3rd-person directional 3D multi-fin muzzle flash cone for cinematic alpine firefights
    const { group: muzzleFlash, geo: muzzleGeo, mat: muzzleMat } = this.createMuzzleStarGroup(
      0xffc048,
      0.52,
      0.78
    );
    muzzleFlash.position.set(0, 0.04, -0.68);
    weaponMount.add(muzzleFlash);

    let seed = 0;
    for (let k = 0; k < actor.id.length; k++) seed += actor.id.charCodeAt(k);
    const anim = createTrooperAnimState(seed, rig.hipsRestY);

    this.scene.add(group);
    return {
      team: actor.team,
      renderedArmorClass: cls,
      group,
      lod0Root,
      rig,
      anim,
      flameGeo,
      flameL,
      flameR,
      flameMat,
      weaponMount,
      weapons: { discus: wDiscus, chaingun: wChaingun, grenade: wGrenade, laser: wLaser, mortar: wMortar, plasma: wPlasma, elf: wPlasma, blaster: wPlasma, targeter: wLaser },
      shieldMesh,
      shieldMat,
      jammerMesh,
      jammerMat,
      muzzleFlash,
      muzzleGeo,
      muzzleMat,
      muzzleTimer: 0,
      jetEmberAccum: 0,
      skiSprayAccum: 0,
    };
  }

  private enhanceViewmodelMaterials(root: THREE.Object3D): void {
    const clonedMap = new Map<THREE.Material, THREE.Material>();
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const cloneMat = (m: THREE.Material): THREE.Material => {
        const cached = clonedMap.get(m);
        if (cached) return cached;
        if (!(m instanceof THREE.MeshStandardMaterial)) return m;
        const c = m.clone();
        c.fog = false;
        c.envMapIntensity = Math.max(1.25, c.envMapIntensity || 1.25);
        const lower = (c.name || '').toLowerCase();
        if (!lower.includes('plasma') && !lower.includes('amber') && !lower.includes('thermal') && !lower.includes('optic') && !lower.includes('barreltipheat') && !lower.includes('elfviolet') && !lower.includes('blasterruby') && !lower.includes('targeteremerald')) {
          enhanceMetalPbrMaterial(c, this.microDetailTex, {
            scale: 9.0,
            normalStrength: 0.36,
            roughVariation: 0.09,
            specularAA: 0.30,
          });
        }
        clonedMap.set(m, c);
        this.extraDisposables.push(c);
        return c;
      };
      obj.material = Array.isArray(obj.material)
        ? obj.material.map(cloneMat)
        : cloneMat(obj.material);
    });
  }

  private buildWeaponViewmodels(): ViewmodelRig {
    const discus = cloneAssetScene(this.assets.models.weapon_discus, false, false);
    const chaingun = cloneAssetScene(this.assets.models.weapon_chaingun, false, false);
    const grenade = cloneAssetScene(this.assets.models.weapon_grenade, false, false);
    const laser = cloneAssetScene(this.assets.models.weapon_laser, false, false);
    const mortar = cloneAssetScene(this.assets.models.weapon_mortar, false, false);
    const plasma = cloneAssetScene(this.assets.models.weapon_plasma, false, false);
    const elf = cloneAssetScene(this.assets.models.weapon_elf, false, false);
    const blaster = cloneAssetScene(this.assets.models.weapon_blaster, false, false);
    const targeter = cloneAssetScene(this.assets.models.weapon_targeter, false, false);

    this.enhanceViewmodelMaterials(discus);
    this.enhanceViewmodelMaterials(chaingun);
    this.enhanceViewmodelMaterials(grenade);
    this.enhanceViewmodelMaterials(laser);
    this.enhanceViewmodelMaterials(mortar);
    this.enhanceViewmodelMaterials(plasma);
    this.enhanceViewmodelMaterials(elf);
    this.enhanceViewmodelMaterials(blaster);
    this.enhanceViewmodelMaterials(targeter);

    // Team-liveried 1P armored gauntlets & forearms (shared KTX2, 0 allocations on team switch)
    const armsRoot = new THREE.Group();
    armsRoot.name = 'ViewmodelArms';
    armsRoot.scale.setScalar(0.82);
    const armsCrimson = cloneTeamModel(this.assets.models.viewmodel_arms, 'crimson_talon', false, false);
    const armsAzure = cloneTeamModel(this.assets.models.viewmodel_arms, 'azure_spire', false, false);
    this.enhanceViewmodelMaterials(armsCrimson);
    this.enhanceViewmodelMaterials(armsAzure);
    armsAzure.visible = false;
    armsRoot.add(armsCrimson, armsAzure);
    const armsByTeam: Record<Team, THREE.Group> = {
      crimson_talon: armsCrimson,
      azure_spire: armsAzure,
    };

    // Tuned proportions for dedicated 62-deg FOV viewmodel camera
    discus.scale.setScalar(0.78);
    chaingun.scale.setScalar(0.74);
    chaingun.position.set(0.02, -0.02, 0.04);
    grenade.scale.setScalar(0.80);
    grenade.position.set(0.0, -0.01, 0.02);
    laser.scale.setScalar(0.76);
    laser.position.set(0.01, -0.01, 0.02);
    mortar.scale.setScalar(0.78);
    mortar.position.set(0.03, -0.03, 0.04);
    plasma.scale.setScalar(0.80);
    plasma.position.set(0.01, -0.01, 0.02);
    elf.scale.set(0.76, 0.80, 0.84);
    elf.position.set(0.01, -0.01, 0.02);
    blaster.scale.set(0.70, 0.72, 0.78);
    blaster.position.set(0.01, -0.01, 0.03);
    targeter.scale.set(0.72, 0.72, 0.78);
    targeter.position.set(0.01, -0.01, 0.02);

    chaingun.visible = false;
    grenade.visible = false;
    laser.visible = false;
    mortar.visible = false;
    plasma.visible = false;
    elf.visible = false;
    blaster.visible = false;
    targeter.visible = false;

    // Locate BarrelTipHeat material on Chaingun for dynamic cherry-orange barrel overheating glow
    let barrelHeatMat: THREE.MeshStandardMaterial | null = null;
    chaingun.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (m instanceof THREE.MeshStandardMaterial && (m.name || '').toLowerCase().includes('barreltipheat')) {
          barrelHeatMat = m;
        }
      }
    });

    // Attach pixel-perfect viewmodel-space 3D multi-fin jagged star muzzle flashes to each weapon's MuzzlePoint!
    const attachMuzzle = (root: THREE.Group, fallbackPos: [number, number, number], hex: number, size: number, len: number, dur: number): ViewmodelMuzzleFx => {
      const mp = root.getObjectByName('MuzzlePoint');
      const { group, geo, mat } = this.createMuzzleStarGroup(hex, size, len);
      this.extraDisposables.push(geo, mat);
      if (mp) {
        mp.add(group);
      } else {
        group.position.set(fallbackPos[0], fallbackPos[1], fallbackPos[2]);
        root.add(group);
      }
      return { group, mat, timer: 0, duration: dur };
    };

    const muzzleFx: Record<WeaponId, ViewmodelMuzzleFx> = {
      discus: attachMuzzle(discus, [0, 0.04, -0.62], 0x3ef4ff, 0.46, 0.66, 0.095),
      chaingun: attachMuzzle(chaingun, [0, 0.02, -0.84], 0xffb83d, 0.48, 0.74, 0.068),
      grenade: attachMuzzle(grenade, [0, 0.04, -0.60], 0xff8224, 0.56, 0.72, 0.11),
      laser: attachMuzzle(laser, [0, 0.03, -0.86], 0x52f6ff, 0.42, 0.80, 0.085),
      mortar: attachMuzzle(mortar, [0, 0.06, -0.72], 0x38ff7a, 0.68, 0.85, 0.13),
      plasma: attachMuzzle(plasma, [0, 0.02, -0.60], 0xffa624, 0.50, 0.66, 0.09),
      elf: attachMuzzle(elf, [0, 0.02, -0.62], 0x8e66ff, 0.44, 0.58, 0.08),
      blaster: attachMuzzle(blaster, [0, 0.02, -0.58], 0xff2e66, 0.42, 0.56, 0.075),
      targeter: attachMuzzle(targeter, [0, 0.03, -0.82], 0x48ff8c, 0.28, 0.52, 0.07),
    };

    // Twin crackling plasma-arc strips merged into 1 draw call along the front Arc Discus emitter prongs!
    const discusArcMat = createMuzzleStarMaterial(0x4cf6ff);
    this.extraDisposables.push(discusArcMat);
    const discusArcs = new THREE.Group();
    const arcParts: THREE.BufferGeometry[] = [];
    for (const sgn of [-1, 1]) {
      const g = new THREE.PlaneGeometry(0.06, 0.38);
      g.rotateX(Math.PI / 2);
      g.rotateZ(sgn * 0.45);
      g.translate(sgn * 0.056, 0.045, -0.44);
      arcParts.push(g);
    }
    const mergedArcGeo = mergeGeometries(arcParts, false);
    for (const g of arcParts) g.dispose();
    if (mergedArcGeo) {
      discusArcs.add(new THREE.Mesh(mergedArcGeo, discusArcMat));
    }
    discusArcs.visible = false;
    discus.add(discusArcs);

    this.viewmodelRoot.add(discus, chaingun, grenade, laser, mortar, plasma, elf, blaster, targeter, armsRoot);

    return {
      discus,
      chaingun,
      grenade,
      laser,
      mortar,
      plasma,
      elf,
      blaster,
      targeter,
      spinDisc: discus.getObjectByName('SpinDisc') ?? null,
      barrelCluster: chaingun.getObjectByName('BarrelCluster') ?? null,
      ammoDrum: grenade.getObjectByName('AmmoDrum') ?? grenade.getObjectByName('GrenadeDrum') ?? null,
      barrelHeatMat,
      ejectPort: chaingun.getObjectByName('EjectPort') ?? null,
      muzzleFx,
      discusArcs,
      discusArcMat,
      armsRoot,
      armsByTeam,
    };
  }

  private initPools(): void {
    const makeProjInst = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      cap: number,
      name: string
    ): THREE.InstancedMesh => {
      const inst = new THREE.InstancedMesh(geo, mat, cap);
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false;
      inst.castShadow = false;
      inst.receiveShadow = false;
      inst.name = name;
      this.scene.add(inst);
      this.extraDisposables.push(geo, mat);
      return inst;
    };

    // Arc Discus plasma ring projectiles (HDR > 1.0 triggers selective mipmap bloom)
    const discRingGeo = new THREE.TorusGeometry(0.42, 0.09, 10, 20);
    discRingGeo.rotateX(Math.PI / 2);
    const discCoreGeo = new THREE.CylinderGeometry(0.32, 0.32, 0.06, 16);
    const discRingMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.45, 2.4, 2.8),
    });
    const discCoreMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(1.4, 2.8, 3.0),
    });
    this.discusRingInst = makeProjInst(discRingGeo, discRingMat, 64, 'ProjDiscusRings');
    this.discusCoreInst = makeProjInst(discCoreGeo, discCoreMat, 64, 'ProjDiscusCores');

    // Chaingun high-velocity tracer bolts (1 draw call for up to 120 simultaneous tracers)
    const boltGeo = new THREE.BoxGeometry(0.065, 0.065, 1.8);
    const boltMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 1.85, 0.55),
    });
    this.chaingunInst = makeProjInst(boltGeo, boltMat, 120, 'ProjChaingunBolts');

    // Grenade glowing heavy ordnance rounds
    const grenGeo = new THREE.SphereGeometry(0.24, 12, 10);
    const grenMat = new THREE.MeshStandardMaterial({
      color: 0x3b3f45,
      emissive: new THREE.Color(2.2, 0.9, 0.15),
      emissiveIntensity: 1.4,
      metalness: 0.75,
      roughness: 0.3,
    });
    this.setupCsmForMaterial(grenMat);
    this.grenadeInst = makeProjInst(grenGeo, grenMat, 40, 'ProjGrenades');

    // Fusion Mortar glowing siege shells
    const mortarGeo = new THREE.SphereGeometry(0.36, 12, 10);
    const mortarMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.55, 2.6, 0.95),
    });
    this.mortarInst = makeProjInst(mortarGeo, mortarMat, 24, 'ProjMortars');

    // Plasma Cannon superheated bolts
    const plasmaGeo = new THREE.SphereGeometry(0.26, 10, 8);
    const plasmaMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.8, 1.45, 0.45),
    });
    this.plasmaInst = makeProjInst(plasmaGeo, plasmaMat, 40, 'ProjPlasmaBolts');

    // Blaster high-speed ricochet energy bolts (0 DC when empty)
    const blasterGeo = new THREE.BoxGeometry(0.11, 0.11, 1.35);
    const blasterMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.2, 0.65, 1.55),
    });
    this.blasterInst = makeProjInst(blasterGeo, blasterMat, 48, 'ProjBlasterBolts');

    // GPU-instanced per-class Trooper LOD1 batches (invisible when count === 0 -> minimal draw calls!)
    const isTeamLodMat = (mat: THREE.Material): boolean => {
      const n = (mat.name || '').toLowerCase();
      return (
        n.includes('trooperlod1atlas') ||
        n.includes('armorprimary') ||
        n.includes('armorfaction') ||
        n.includes('armortrim') ||
        n.includes('teamarmor') ||
        n.includes('teamaccent') ||
        n.includes('teambeacon') ||
        n.includes('visor') ||
        n.includes('commsglow')
      );
    };
    for (const cls of ['light', 'medium', 'heavy'] as const) {
      const lod1Key = `trooper_${cls}_lod1` as ModelKey;
      const ctLod1 = cloneTeamModel(this.assets.models[lod1Key], 'crimson_talon', false, true);
      ctLod1.updateMatrixWorld(true);
      ctLod1.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (!mat) return;
        this.setupCsmForMaterial(mat);
        const localMat = obj.matrixWorld.clone();
        if (!isTeamLodMat(mat)) {
          const inst = new THREE.InstancedMesh(obj.geometry, mat, 12);
          inst.count = 0;
          inst.visible = false;
          inst.castShadow = false;
          inst.receiveShadow = true;
          inst.frustumCulled = false;
          inst.name = `TrooperLOD1Shared_${cls}_${mat.name}`;
          this.scene.add(inst);
          this.lod1SharedMeshes[cls].push({ inst, localMat });
        } else {
          const inst = new THREE.InstancedMesh(obj.geometry, mat, 8);
          inst.count = 0;
          inst.visible = false;
          inst.castShadow = false;
          inst.receiveShadow = true;
          inst.frustumCulled = false;
          inst.name = `TrooperLOD1_${cls}_crimson_${mat.name}`;
          this.scene.add(inst);
          this.lod1TeamMeshes[cls].crimson_talon.push({ inst, localMat });
        }
      });
      const asLod1 = cloneTeamModel(this.assets.models[lod1Key], 'azure_spire', false, true);
      asLod1.updateMatrixWorld(true);
      asLod1.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (!mat || !isTeamLodMat(mat)) return;
        this.setupCsmForMaterial(mat);
        const localMat = obj.matrixWorld.clone();
        const inst = new THREE.InstancedMesh(obj.geometry, mat, 8);
        inst.count = 0;
        inst.visible = false;
        inst.castShadow = false;
        inst.receiveShadow = true;
        inst.frustumCulled = false;
        inst.name = `TrooperLOD1_${cls}_azure_${mat.name}`;
        this.scene.add(inst);
        this.lod1TeamMeshes[cls].azure_spire.push({ inst, localMat });
      });
    }
  }

  setQuality(quality: GraphicsQuality): void {
    if (this.quality === quality) return;
    this.quality = quality;

    const dpr =
      quality === 'high'
        ? Math.min(window.devicePixelRatio || 1, 2)
        : Math.min(window.devicePixelRatio || 1, 1.25);
    this.renderer.setPixelRatio(dpr);

    this.n8aoPass.enabled = quality === 'high';
    this.vfx.setQuality(quality);

    const shadowRes = quality === 'high' ? 1536 : 1024;
    if (this.csm.shadowMapSize !== shadowRes) {
      this.csm.shadowMapSize = shadowRes;
      for (let i = 0; i < this.csm.lights.length; i++) {
        const light = this.csm.lights[i];
        light.shadow.mapSize.set(shadowRes, shadowRes);
        if (light.shadow.map) {
          light.shadow.map.dispose();
          light.shadow.map = null;
        }
      }
      this.csm.updateFrustums();
    }

    this.resize();
  }

  getQuality(): GraphicsQuality {
    return this.quality;
  }

  /**
   * Kept for GameEngine compatibility; CSM tracks the camera frustum directly in render().
   */
  updateSunShadowFocus(_focusPos: Vec3): void {
    this.csm.update();
  }

  triggerActorRecoil(actorId: string, strength = 0.85): void {
    const vis = this.actorVisuals.get(actorId);
    if (vis) triggerTrooperRecoil(vis.anim, strength);
  }

  triggerActorHitFlinch(actorId: string, dirX: number, dirZ: number, strength = 0.85): void {
    const vis = this.actorVisuals.get(actorId);
    if (vis) triggerTrooperHitFlinch(vis.anim, dirX, dirZ, strength);
  }

  triggerActorCelebrate(actorId: string): void {
    const vis = this.actorVisuals.get(actorId);
    if (vis) triggerTrooperCelebrate(vis.anim);
  }

  private disposeActorVisual(vis: ActorVisual): void {
    this.scene.remove(vis.group);
    const disposedSkeletons = new Set<THREE.Skeleton>();
    const disposeSkeletonsIn = (root: THREE.Object3D): void => {
      root.traverse((obj) => {
        if (obj instanceof THREE.SkinnedMesh && obj.skeleton && !disposedSkeletons.has(obj.skeleton)) {
          disposedSkeletons.add(obj.skeleton);
          obj.skeleton.dispose();
        }
      });
    };
    disposeSkeletonsIn(vis.lod0Root);
    vis.rig.visorMat?.dispose();
    vis.rig.commsMat?.dispose();
    vis.flameGeo.dispose();
    vis.flameMat.dispose();
    vis.muzzleGeo.dispose();
    vis.muzzleMat.dispose();
    vis.shieldMesh.geometry.dispose();
    vis.shieldMat.dispose();
    vis.jammerMesh.geometry.dispose();
    vis.jammerMat.dispose();
  }

  clearActors(): void {
    for (const vis of this.actorVisuals.values()) {
      this.disposeActorVisual(vis);
    }
    this.actorVisuals.clear();
    for (const cls of ['light', 'medium', 'heavy'] as const) {
      const sList = this.lod1SharedMeshes[cls];
      for (let i = 0; i < sList.length; i++) {
        sList[i].inst.count = 0;
        sList[i].inst.visible = false;
      }
      for (const team of ['crimson_talon', 'azure_spire'] as const) {
        const list = this.lod1TeamMeshes[cls][team];
        for (let i = 0; i < list.length; i++) {
          list[i].inst.count = 0;
          list[i].inst.visible = false;
        }
      }
    }
  }

  syncActors(
    actors: ActorState[],
    dt = 1 / 60,
    localPlayerId = 'player',
    voicePulseGetter?: (actorId: string) => number,
    showLocalActor = false
  ): void {
    const t = performance.now() * 0.02;
    const camPos = this.camera.position;
    this.activeActorIds.clear();
    const lod1SharedCount: Record<ArmorClassId, number> = { light: 0, medium: 0, heavy: 0 };
    const lod1TeamCount: Record<ArmorClassId, Record<Team, number>> = {
      light: { crimson_talon: 0, azure_spire: 0 },
      medium: { crimson_talon: 0, azure_spire: 0 },
      heavy: { crimson_talon: 0, azure_spire: 0 },
    };

    // Frustum-prioritized zero-alloc top-K animated LOD0 bot selection (STARCREST-159: 72m, 6 in 1P / 5 in 3P)
    const maxBotLod0 = Math.min(
      this.lod0SlotIdx.length,
      showLocalActor ? MAX_NEARBY_BOT_LOD0 - 1 : MAX_NEARBY_BOT_LOD0
    );
    let lod0Count = 0;
    if (maxBotLod0 > 0) {
      this.camera.getWorldDirection(this.tmpCamDir);
      const cfx = this.tmpCamDir.x;
      const cfy = this.tmpCamDir.y;
      const cfz = this.tmpCamDir.z;
      const behindPenalty = TROOPER_LOD1_DIST_SQ * 4.0;
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i];
        if (!a.alive || a.id === localPlayerId || (a.vehicleId != null && a.vehicleSeat === 0)) continue;
        const dx = a.pos.x - camPos.x;
        const dy = a.pos.y - camPos.y;
        const dz = a.pos.z - camPos.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 >= TROOPER_LOD1_DIST_SQ) continue;
        const invDist = d2 > 1e-6 ? 1.0 / Math.sqrt(d2) : 0.0;
        const viewDot = (dx * cfx + dy * cfy + dz * cfz) * invDist;
        const score = viewDot > -0.2 ? d2 : d2 + behindPenalty;
        if (lod0Count < maxBotLod0) {
          let pos = lod0Count;
          while (pos > 0 && score < this.lod0SlotScore[pos - 1]) {
            this.lod0SlotScore[pos] = this.lod0SlotScore[pos - 1];
            this.lod0SlotIdx[pos] = this.lod0SlotIdx[pos - 1];
            pos--;
          }
          this.lod0SlotScore[pos] = score;
          this.lod0SlotIdx[pos] = i;
          lod0Count++;
        } else if (score < this.lod0SlotScore[maxBotLod0 - 1]) {
          let pos = maxBotLod0 - 1;
          while (pos > 0 && score < this.lod0SlotScore[pos - 1]) {
            this.lod0SlotScore[pos] = this.lod0SlotScore[pos - 1];
            this.lod0SlotIdx[pos] = this.lod0SlotIdx[pos - 1];
            pos--;
          }
          this.lod0SlotScore[pos] = score;
          this.lod0SlotIdx[pos] = i;
        }
      }
    }

    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i];
      // Never skip a dead local actor so 1P deaths render the 0.65s momentum ragdoll tumble (P1-V14-3)
      if (actor.id === localPlayerId && !showLocalActor && actor.alive) continue;
      this.activeActorIds.add(actor.id);
      const actorCls: ArmorClassId = actor.armorClass ?? 'medium';

      let vis = this.actorVisuals.get(actor.id);
      if (vis && (vis.team !== actor.team || vis.renderedArmorClass !== actorCls)) {
        this.disposeActorVisual(vis);
        this.actorVisuals.delete(actor.id);
        vis = undefined;
      }
      if (!vis) {
        vis = this.createActorVisual(actor);
        this.actorVisuals.set(actor.id, vis);
      }

      // Pilots sit inside the enclosed armored canopy (classic Tribes cockpit) — hide external trooper mesh (P1-V14-2)
      if (actor.alive && actor.vehicleId != null && actor.vehicleSeat === 0) {
        vis.anim.wasAlive = true;
        vis.group.visible = false;
        vis.muzzleFlash.visible = false;
        vis.flameL.visible = false;
        vis.flameR.visible = false;
        vis.shieldMesh.visible = false;
        vis.jammerMesh.visible = false;
        continue;
      }

      const ridingVehicle = actor.alive && actor.vehicleId != null && (actor.vehicleSeat ?? 0) >= 1;
      const voicePulse = voicePulseGetter ? voicePulseGetter(actor.id) : 0;
      const shouldShow = updateTrooperAnimation(
        vis.rig,
        vis.anim,
        {
          alive: actor.alive,
          grounded: actor.grounded,
          skiing: actor.skiing,
          jetting: actor.jetting,
          pos: actor.pos,
          vel: actor.vel,
          yaw: actor.yaw,
          pitch: actor.pitch,
          voicePulse,
          ridingVehicle,
          armorClass: actorCls,
        },
        dt,
        this.currentMap,
        this.colliders
      );

      vis.group.visible = shouldShow;
      if (!shouldShow) {
        vis.muzzleFlash.visible = false;
        vis.flameL.visible = false;
        vis.flameR.visible = false;
        continue;
      }

      const clsScale = (ARMOR_CLASSES[actor.armorClass ?? 'medium'] ?? ARMOR_CLASSES.medium).visualScale;
      vis.group.scale.set(clsScale[0], clsScale[1], clsScale[2]);
      const shieldOn = actor.alive && actor.pack === 'shield' && actor.packActive;
      vis.shieldMesh.visible = shieldOn;
      if (shieldOn) {
        vis.shieldMesh.rotation.y += dt * 1.4;
        vis.shieldMat.opacity = 0.28 + 0.14 * Math.sin(t * 0.25);
      }

      const jammerOn = actor.alive && actor.pack === 'sensor_jammer' && actor.packActive;
      vis.jammerMesh.visible = jammerOn;
      if (jammerOn) {
        const pulse = 0.88 + 0.24 * Math.sin(t * 0.45 + i);
        vis.jammerMesh.scale.set(pulse, 1, pulse);
        vis.jammerMesh.position.y = 0.85 + 0.35 * Math.sin(t * 0.32 + i);
        vis.jammerMat.opacity = 0.30 + 0.22 * Math.sin(t * 0.5 + i);
      }

      if (actor.alive) {
        vis.group.position.set(actor.pos.x, actor.pos.y, actor.pos.z);
        vis.group.rotation.y = actor.yaw;
      } else {
        // Live momentum-preserving ragdoll tumble position + dust puffs on hard bounces (STARCREST-089)
        vis.group.position.set(vis.anim.deathPos.x, vis.anim.deathPos.y, vis.anim.deathPos.z);
        vis.group.rotation.y = vis.anim.deathDirYaw;
        if (vis.anim.lastDeathBounceSpeed > 2.2) {
          this.vfx.spawnLandingDust(
            vis.anim.deathPos,
            vis.anim.lastDeathBounceSpeed,
            getSurfaceType(vis.anim.deathPos, this.colliders, this.currentMap)
          );
        }
      }

      // Distance + budget capped LOD0 / LOD1 swap (keep LOD0 for local 3P, death collapses & showcase camera)
      const dx = vis.group.position.x - camPos.x;
      const dy = vis.group.position.y - camPos.y;
      const dz = vis.group.position.z - camPos.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      const isLocalActor = actor.id === localPlayerId;
      let inLod0Slot = false;
      for (let k = 0; k < lod0Count; k++) {
        if (this.lod0SlotIdx[k] === i) {
          inLod0Slot = true;
          break;
        }
      }
      const allowBotLod0 =
        (this.showcaseCameraActive && distSq < 7.5 * 7.5) || inLod0Slot;
      const useLod1 = actor.alive && !isLocalActor && (distSq >= TROOPER_LOD1_DIST_SQ || !allowBotLod0);

      vis.lod0Root.visible = !useLod1;

      if (useLod1) {
        vis.muzzleFlash.visible = false;
        vis.flameL.visible = false;
        vis.flameR.visible = false;
        vis.shieldMesh.visible = false;
        vis.jammerMesh.visible = false;
        const sc = lod1SharedCount[actorCls];
        if (sc < 12) {
          const crouchDrop = Math.max(-0.22, Math.min(0.08, vis.anim.hipsY - vis.rig.hipsRestY));
          this.tmpPos.set(actor.pos.x, actor.pos.y + crouchDrop, actor.pos.z);
          this.tmpQuat.setFromAxisAngle(this.tmpUp, actor.yaw);
          this.tmpPitchQuat.setFromAxisAngle(this.tmpXAxis, -vis.anim.pitchLean * 0.45);
          this.tmpBankQuat.setFromAxisAngle(this.tmpZAxis, vis.anim.bankAngle);
          this.tmpQuat.multiply(this.tmpPitchQuat).multiply(this.tmpBankQuat);
          this.tmpScale.set(clsScale[0], clsScale[1], clsScale[2]);
          this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
          const sList = this.lod1SharedMeshes[actorCls];
          for (let s = 0; s < sList.length; s++) {
            const entry = sList[s];
            this.tmpLod1Final.multiplyMatrices(this.tmpMat4, entry.localMat);
            entry.inst.setMatrixAt(sc, this.tmpLod1Final);
          }
          lod1SharedCount[actorCls] = sc + 1;
          const tc = lod1TeamCount[actorCls][actor.team];
          if (tc < 8) {
            const tList = this.lod1TeamMeshes[actorCls][actor.team];
            for (let s = 0; s < tList.length; s++) {
              const entry = tList[s];
              this.tmpLod1Final.multiplyMatrices(this.tmpMat4, entry.localMat);
              entry.inst.setMatrixAt(tc, this.tmpLod1Final);
            }
            lod1TeamCount[actorCls][actor.team] = tc + 1;
          }
        }
        continue;
      }

      // 3rd-person muzzle flash decay
      if (vis.muzzleTimer > 0) {
        vis.muzzleTimer = Math.max(0, vis.muzzleTimer - dt);
        const mFrac = vis.muzzleTimer / 0.065;
        vis.muzzleFlash.visible = mFrac > 0.02;
        vis.muzzleMat.uniforms.uIntensity.value = mFrac * 1.4;
      } else if (vis.muzzleFlash.visible) {
        vis.muzzleFlash.visible = false;
      }

      const horizSpeed = Math.hypot(actor.vel.x, actor.vel.z);
      const showJet = actor.alive && actor.jetting;
      vis.flameL.visible = showJet;
      vis.flameR.visible = showJet;
      if (showJet) {
        vis.flameMat.uniforms.uTime.value = t * 0.12 + i * 1.7;
        vis.flameMat.uniforms.uIntensity.value = 1.15;
        const flicker = 0.85 + Math.sin(t * 2.4 + i * 1.3) * 0.28;
        vis.flameL.scale.set(1, flicker, 1);
        vis.flameR.scale.set(1, 0.85 + Math.cos(t * 2.7 + i) * 0.28, 1);
        vis.jetEmberAccum += dt;
        if (vis.jetEmberAccum >= 0.065) {
          vis.jetEmberAccum = 0;
          this.vfx.spawnJetEmber(actor.pos, actor.vel);
        }
      } else {
        vis.jetEmberAccum = 0;
      }

      if (actor.alive && actor.vehicleId == null && actor.skiing && actor.grounded && horizSpeed > 12) {
        vis.skiSprayAccum += dt;
        if (vis.skiSprayAccum >= 0.055) {
          vis.skiSprayAccum = 0;
          this.vfx.spawnSkiSpray(
            actor.pos,
            actor.vel,
            getSurfaceType(actor.pos, this.colliders),
            Math.abs(vis.anim.bankAngle) * 3.5
          );
        }
      } else {
        vis.skiSprayAccum = 0;
      }

      vis.weapons.discus.visible = actor.weapon === 'discus';
      vis.weapons.chaingun.visible = actor.weapon === 'chaingun';
      vis.weapons.grenade.visible = actor.weapon === 'grenade';
      vis.weapons.laser.visible = actor.weapon === 'laser' || actor.weapon === 'targeter';
      vis.weapons.mortar.visible = actor.weapon === 'mortar';
      vis.weapons.plasma.visible = actor.weapon === 'plasma' || actor.weapon === 'elf' || actor.weapon === 'blaster';
    }

    // Commit per-class instanced Trooper LOD1 batches
    for (const cls of ['light', 'medium', 'heavy'] as const) {
      const sc = lod1SharedCount[cls];
      const sList = this.lod1SharedMeshes[cls];
      for (let s = 0; s < sList.length; s++) {
        const inst = sList[s].inst;
        inst.count = sc;
        inst.visible = sc > 0;
        if (sc > 0) inst.instanceMatrix.needsUpdate = true;
      }
      for (const team of ['crimson_talon', 'azure_spire'] as const) {
        const count = lod1TeamCount[cls][team];
        const list = this.lod1TeamMeshes[cls][team];
        for (let s = 0; s < list.length; s++) {
          const inst = list[s].inst;
          inst.count = count;
          inst.visible = count > 0;
          if (count > 0) inst.instanceMatrix.needsUpdate = true;
        }
      }
    }

    // Dispose and remove rigs for disconnected actors or local player swap
    for (const [id, vis] of this.actorVisuals) {
      if (!this.activeActorIds.has(id)) {
        this.disposeActorVisual(vis);
        this.actorVisuals.delete(id);
      }
    }
  }


  getActorDeathPos(actorId: string): Vec3 | null {
    const vis = this.actorVisuals.get(actorId);
    if (!vis || vis.anim.wasAlive) return null;
    return { ...vis.anim.deathPos };
  }

  getActorRagdollDebug(actorId: string): {
    deathPos: Vec3;
    deathVel: Vec3;
    deathTimer: number;
    deathDuration: number;
    deathBounces: number;
    deathSettled: boolean;
  } | null {
    const vis = this.actorVisuals.get(actorId);
    if (!vis) return null;
    return {
      deathPos: { ...vis.anim.deathPos },
      deathVel: { ...vis.anim.deathVel },
      deathTimer: vis.anim.deathTimer,
      deathDuration: vis.anim.deathDuration,
      deathBounces: vis.anim.deathBounces,
      deathSettled: vis.anim.deathSettled,
    };
  }

  private buildVehicleVisual(v: VehicleState): VehicleVisual {
    const group = new THREE.Group();
    group.rotation.order = 'YXZ';

    const modelKey: ModelKey =
      v.kind === 'scout'
        ? 'vehicle_shrike'
        : v.kind === 'lpc'
          ? 'vehicle_valkyrie'
          : 'vehicle_goliath';

    const model = cloneTeamModel(this.assets.models[modelKey], v.team, false, true);
    this.setupCsmForObject(model);
    group.add(model);

    // Attach animated additive plasma thruster plume cones to named Thruster* anchor empties
    const accentHex = v.team === 'crimson_talon' ? 0xff7848 : 0x4ce8ff;
    const plumeRad = v.kind === 'scout' ? 0.21 : v.kind === 'lpc' ? 0.31 : 0.38;
    const plumeLen = v.kind === 'scout' ? 1.45 : v.kind === 'lpc' ? 1.65 : 1.95;
    const thrusterGeo = new THREE.ConeGeometry(plumeRad, plumeLen, 12, 1, true);
    thrusterGeo.rotateX(Math.PI * 0.5);
    thrusterGeo.translate(0, 0, plumeLen * 0.5);
    const thrusterMat = new THREE.MeshBasicMaterial({
      color: accentHex,
      transparent: true,
      opacity: 0.82,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    const thrusterAnchors: THREE.Object3D[] = [];
    model.traverse((obj) => {
      if (obj.name.startsWith('Thruster')) {
        thrusterAnchors.push(obj);
      }
    });
    if (thrusterAnchors.length === 0) {
      const fallbackAnchor = new THREE.Object3D();
      fallbackAnchor.position.set(0, 0, 2.8);
      group.add(fallbackAnchor);
      thrusterAnchors.push(fallbackAnchor);
    }
    const thrusterInstanced = new THREE.InstancedMesh(thrusterGeo, thrusterMat, thrusterAnchors.length);
    thrusterInstanced.name = `VehicleThrusters_${v.kind}`;
    thrusterInstanced.castShadow = false;
    thrusterInstanced.receiveShadow = false;
    thrusterInstanced.frustumCulled = false;
    thrusterInstanced.visible = false;
    group.add(thrusterInstanced);

    const nacelleL = model.getObjectByName('NacelleL') ?? null;
    const nacelleR = model.getObjectByName('NacelleR') ?? null;
    const wingtipL = model.getObjectByName('WingtipL') ?? null;
    const wingtipR = model.getObjectByName('WingtipR') ?? null;

    this.scene.add(group);
    return {
      id: v.id,
      kind: v.kind,
      team: v.team,
      group,
      thrusterAnchors,
      thrusterInstanced,
      thrusterGeo,
      thrusterMat,
      nacelleL,
      nacelleR,
      wingtipL,
      wingtipR,
      contrailAccum: 0,
    };
  }

  private disposeVehicleVisual(vis: VehicleVisual): void {
    this.scene.remove(vis.group);
    vis.thrusterInstanced.dispose();
    vis.thrusterGeo.dispose();
    vis.thrusterMat.dispose();
  }

  clearVehicles(): void {
    for (const vis of this.vehicleVisuals.values()) {
      this.disposeVehicleVisual(vis);
    }
    this.vehicleVisuals.clear();
  }

  syncVehicles(vehicles: readonly VehicleState[], dt: number, hideVehicleId?: number | null): void {
    const activeIds = new Set<number>();
    const pulse = 0.86 + 0.22 * Math.sin(performance.now() * 0.02);

    for (let i = 0; i < vehicles.length; i++) {
      const v = vehicles[i];
      if (!v.active) continue;
      activeIds.add(v.id);

      let vis = this.vehicleVisuals.get(v.id);
      if (vis && (vis.kind !== v.kind || vis.team !== v.team)) {
        this.disposeVehicleVisual(vis);
        this.vehicleVisuals.delete(v.id);
        vis = undefined;
      }
      if (!vis) {
        vis = this.buildVehicleVisual(v);
        this.vehicleVisuals.set(v.id, vis);
      }

      vis.group.visible = hideVehicleId == null || v.id !== hideVehicleId;
      vis.group.position.set(v.pos.x, v.pos.y, v.pos.z);
      vis.group.rotation.set(v.pitch, v.yaw, v.roll);

      const spd = Math.hypot(v.vel.x, v.vel.y, v.vel.z);

      // Valkyrie LPC tilting VTOL engine nacelles react smoothly to flight pitch & forward velocity
      if (vis.nacelleL && vis.nacelleR) {
        const hoverTilt = Math.max(-0.42, Math.min(0.45, (1.0 - Math.min(1.0, spd / 28)) * 0.35 - v.pitch * 0.45));
        vis.nacelleL.rotation.x = hoverTilt;
        vis.nacelleR.rotation.x = hoverTilt;
      }

      const thrustScale = v.pilotId ? Math.min(2.2, 0.72 + spd / 30) * pulse : 0.30;
      const showPlumes = v.pilotId !== null || spd > 2.0;
      vis.thrusterMat.opacity = v.pilotId ? 0.84 : 0.34;
      vis.thrusterInstanced.visible = showPlumes;
      if (showPlumes) {
        vis.group.updateMatrixWorld(true);
        const invGroup = this.tmpVehInvMat.copy(vis.group.matrixWorld).invert();
        const scaleMat = this.tmpVehScaleMat.makeScale(1, 1, thrustScale);
        const instMat = this.tmpVehInstMat;
        for (let t = 0; t < vis.thrusterAnchors.length; t++) {
          instMat.multiplyMatrices(invGroup, vis.thrusterAnchors[t].matrixWorld).multiply(scaleMat);
          vis.thrusterInstanced.setMatrixAt(t, instMat);
        }
        vis.thrusterInstanced.instanceMatrix.needsUpdate = true;
      }

      // High-speed aerodynamic wingtip contrails (> 25 m/s) reusing instanced VFX pool (0 extra DC!)
      if (vis.group.visible && spd > 25 && (vis.wingtipL || vis.wingtipR)) {
        vis.contrailAccum += dt;
        if (vis.contrailAccum >= 0.055) {
          vis.contrailAccum = 0;
          vis.group.updateMatrixWorld(true);
          if (vis.wingtipL) {
            vis.wingtipL.getWorldPosition(this.tmpMuzzlePos);
            this.vfx.spawnBarrelHeatWisp(this.tmpMuzzlePos);
          }
          if (vis.wingtipR) {
            vis.wingtipR.getWorldPosition(this.tmpMuzzlePos);
            this.vfx.spawnBarrelHeatWisp(this.tmpMuzzlePos);
          }
        }
      }
    }

    for (const [id, vis] of this.vehicleVisuals) {
      if (!activeIds.has(id)) {
        this.disposeVehicleVisual(vis);
        this.vehicleVisuals.delete(id);
      }
    }
  }

  syncFlags(flags: Record<Team, FlagState>, dt = 1 / 60, mode: GameModeId = 'ctf'): void {
    const t = performance.now() * 0.0055;
    const teams: Team[] = ['crimson_talon', 'azure_spire'];

    for (let i = 0; i < teams.length; i++) {
      const team = teams[i];
      const f = flags[team];
      const vis = this.flagVisuals[team];
      const visible = mode === 'ctf' || (mode === 'rabbit' && team === 'crimson_talon');
      vis.group.visible = visible;
      if (!visible) continue;
      const clothMat = vis.cloth.material as THREE.MeshStandardMaterial;
      if (mode === 'rabbit') {
        clothMat.color.setHex(0xffc93c);
        clothMat.emissive.setHex(0xaa7410);
      } else {
        const cfg = this.currentMap.bases[team];
        clothMat.color.setHex(cfg.colorHex);
        clothMat.emissive.setHex(cfg.accentHex);
      }
      vis.group.position.set(f.pos.x, f.pos.y, f.pos.z);

      const moveSpeed =
        dt > 0.0001
          ? Math.min(
              60,
              Math.hypot(
                f.pos.x - vis.lastPos.x,
                f.pos.y - vis.lastPos.y,
                f.pos.z - vis.lastPos.z
              ) / dt
            )
          : 0;
      vis.lastPos.set(f.pos.x, f.pos.y, f.pos.z);

      const posAttr = vis.cloth.geometry.attributes.position as THREE.BufferAttribute;
      const base = vis.clothBasePos;
      const amp = 0.14 + Math.min(0.22, moveSpeed * 0.005);
      const freq = 2.6 + Math.min(2.0, moveSpeed * 0.04);

      for (let v = 0; v < posAttr.count; v++) {
        const bx = base[v * 3];
        const by = base[v * 3 + 1];
        const edgeFactor = Math.max(0, bx / 2.2);
        const wave =
          Math.sin(bx * 2.8 - t * freq + i * 1.9) * amp * edgeFactor +
          Math.sin(by * 3.2 - t * (freq * 1.4)) * (amp * 0.25) * edgeFactor;
        posAttr.setXYZ(v, bx, by + wave * 0.18, wave);
      }
      posAttr.needsUpdate = true;
      vis.cloth.geometry.computeVertexNormals();
    }

    // Radar dish and repair pad emitter rotation are driven in syncBaseSystems() so offline units pause cleanly
  }

  syncBaseSystems(
    state: BaseSystemsState,
    dt: number,
    pilotedTurretId?: string | null,
    mode?: GameModeId,
    activeRepair?: Record<Team, boolean>
  ): void {
    const usesBase = mode ? MODE_META[mode].usesBaseSystems : true;
    const t = performance.now() * 0.006;
    const teams: Team[] = ['crimson_talon', 'azure_spire'];

    // Update instanced per-terminal status strips (1 DC total; emerald when powered, pulsing crimson when down)
    if (this.terminalStatusInst) {
      const emGlow = 1.65 + 0.25 * Math.sin(t * 1.2);
      const redPulse = 0.65 + 1.15 * (0.55 + 0.45 * Math.sin(t * 3.0));
      for (let i = 0; i < this.terminalStatusEntries.length; i++) {
        const entry = this.terminalStatusEntries[i];
        const powered =
          entry.team === 'neutral'
            ? state.midfieldTerminal.powered
            : Boolean(state.teams[entry.team].terminals[entry.index]?.powered);
        if (powered) {
          this.tmpTermColor.setRGB(0.24 * emGlow, 1.05 * emGlow, 0.62 * emGlow);
        } else {
          this.tmpTermColor.setRGB(1.15 * redPulse, 0.20 * redPulse, 0.24 * redPulse);
        }
        this.terminalStatusInst.setColorAt(i, this.tmpTermColor);
      }
      if (this.terminalStatusInst.instanceColor) {
        this.terminalStatusInst.instanceColor.needsUpdate = true;
      }
    }

    const camPos = this.camera.position;
    for (let ti = 0; ti < teams.length; ti++) {
      const team = teams[ti];
      const sys = state.teams[team];

      // Generator spinning containment rings & glowing core (distance-culled > 95m when hidden inside distant bunker)
      const genVis = this.generatorVisuals[team];
      if (genVis) {
        const gDx = genVis.pos.x - camPos.x;
        const gDz = genVis.pos.z - camPos.z;
        const genNear = gDx * gDx + gDz * gDz < 95 * 95;
        genVis.root.visible = genNear;
        if (genNear && genVis.rings && sys.generator.online) {
          genVis.rings.rotation.y += dt * 1.85;
        }
        for (let m = 0; m < genVis.coreMats.length; m++) {
          const cm = genVis.coreMats[m];
          if (sys.generator.online) {
            const hpRatio = sys.generator.health / Math.max(1, sys.generator.maxHealth);
            cm.color.setHex(hpRatio < 0.4 ? 0xffaa30 : 0x48eaff);
            cm.emissive.setHex(hpRatio < 0.4 ? 0xff8820 : 0x48eaff);
            cm.emissiveIntensity = 2.4 + 0.5 * Math.sin(t * 2.0);
          } else {
            cm.color.setHex(0x282c32);
            cm.emissive.setHex(0x801818);
            cm.emissiveIntensity = 0.25 + 0.25 * Math.sin(t * 4.5);
          }
        }
      }

      // Articulated watchtower auto-turrets
      const tVisList = this.turretVisuals[team];
      if (tVisList) {
        for (let i = 0; i < sys.turrets.length && i < tVisList.length; i++) {
          const tur = sys.turrets[i];
          const tv = tVisList[i];
          const tDx = tur.pos.x - camPos.x;
          const tDz = tur.pos.z - camPos.z;
          const maxVisDistSq = tur.indoor ? 85 * 85 : 380 * 380;
          tv.root.visible =
            !(pilotedTurretId && tur.id === pilotedTurretId) &&
            tDx * tDx + tDz * tDz < maxVisDistSq;
          if (tv.yawNode) {
            tv.yawNode.rotation.y = tur.yaw;
          }
          if (tv.barrelNode) {
            tv.barrelNode.rotation.x = tur.pitch;
          }
          for (let m = 0; m < tv.sensorMats.length; m++) {
            const sm = tv.sensorMats[m];
            if (tur.online) {
              sm.emissive.setHex(tur.targetId ? 0xff2828 : 0xffaa2c);
              sm.emissiveIntensity = tur.targetId ? 3.5 : 1.8;
            } else {
              sm.emissive.setHex(0x202428);
              sm.emissiveIntensity = 0.1;
            }
          }
        }
      }

      // Animate & dissolve hexagonal Fresnel Team Force Fields based on Generator power & mode
      const ff = this.forceFieldVisuals[team];
      if (ff) {
        if (!usesBase) {
          ff.opacity = 0;
          ff.mat.uniforms.uOpacity.value = 0;
          ff.mesh.visible = false;
        } else {
          const targetOp = sys.generator.online ? 1.0 : 0.0;
          ff.opacity += (targetOp - ff.opacity) * Math.min(1, dt * 6.5);
          ff.mat.uniforms.uTime.value += dt;
          ff.mat.uniforms.uOpacity.value = ff.opacity;
          const fDx = sys.generator.pos.x - camPos.x;
          const fDz = sys.generator.pos.z - camPos.z;
          ff.mesh.visible = ff.opacity > 0.02 && fDx * fDx + fDz * fDz < 240 * 240;
        }
      }

      // Rotate instanced radar dishes only while radar is online
      if (sys.radar.online) {
        for (let d = 0; d < this.radarDishSlots.length; d++) {
          const slot = this.radarDishSlots[d];
          if (slot.team === team) slot.yaw += dt * slot.speed;
        }
      }
    }
    // Sync Base Vehicle Pad glow rings & Generator-Powered Nanite Repair Pads
    for (let ti = 0; ti < teams.length; ti++) {
      const team = teams[ti];
      const sys = state.teams[team];
      const padVis = this.vehiclePadGlows[team];
      if (padVis) {
        padVis.mesh.visible = usesBase;
        if (usesBase) {
          const pad = sys.vehiclePad;
          if (pad.online) {
            const colHex = pad.spawnCooldown > 0 ? 0xffc048 : (team === 'crimson_talon' ? 0xff5a6e : 0x4ad4ff);
            padVis.mat.color.setHex(colHex);
            padVis.mat.emissive.setHex(colHex);
            padVis.mat.emissiveIntensity = 1.9 + 0.7 * Math.sin(t * 1.4);
          } else {
            padVis.mat.color.setHex(0x4a161a);
            padVis.mat.emissive.setHex(0x781418);
            padVis.mat.emissiveIntensity = 0.28 + 0.22 * Math.sin(t * 3.0);
          }
        }
      }

      const repVis = this.repairPadVisuals[team];
      if (repVis) {
        repVis.root.visible = true;
        const powered = usesBase && sys.generator.online;
        const isRepairing = powered && Boolean(activeRepair?.[team]);
        if (powered && repVis.emitterRing) {
          repVis.emitterRing.rotation.y += dt * (isRepairing ? 2.4 : 0.9);
        }
        for (let m = 0; m < repVis.glowMats.length; m++) {
          const gm = repVis.glowMats[m];
          if (powered) {
            gm.color.setHex(0x28f294);
            gm.emissive.setHex(0x22e88a);
            gm.emissiveIntensity = isRepairing
              ? 2.6 + 0.6 * Math.sin(t * 7.0)
              : 1.35 + 0.25 * Math.sin(t * 2.5);
          } else {
            gm.color.setHex(0x262c30);
            gm.emissive.setHex(0x681418);
            gm.emissiveIntensity = usesBase ? 0.18 + 0.18 * Math.sin(t * 3.5) : 0.0;
          }
        }
      }
    }

    // Sync Midfield Outpost Control Switch Pylon
    if (this.outpostSwitchVisual) {
      this.outpostSwitchVisual.group.visible = usesBase;
      if (usesBase) {
        const owner = state.midfieldOutpost.owner;
        this.outpostSwitchVisual.crystal.rotation.y += dt * 1.6;
        this.outpostSwitchVisual.crystal.position.y = 1.84 + Math.sin(t * 1.1) * 0.08;
        const colHex =
          owner === 'crimson_talon'
            ? 0xff384c
            : owner === 'azure_spire'
              ? 0x329eff
              : 0x7cf4ff;
        this.outpostSwitchVisual.mat.color.setHex(colHex);
        this.outpostSwitchVisual.mat.emissive.setHex(colHex);
        this.outpostSwitchVisual.mat.emissiveIntensity = 2.6 + 0.65 * Math.sin(t * 1.8);
      }
    }

    // Sync Midfield Outpost Heavy Mortar Defense Turret
    if (this.outpostTurretVisual) {
      const out = state.midfieldOutpost;
      const tur = out.turret;
      const otv = this.outpostTurretVisual;
      const oDx = tur.pos.x - camPos.x;
      const oDz = tur.pos.z - camPos.z;
      otv.root.visible =
        usesBase &&
        !(pilotedTurretId && tur.id === pilotedTurretId) &&
        oDx * oDx + oDz * oDz < 420 * 420;
      if (otv.yawNode) otv.yawNode.rotation.y = tur.yaw;
      if (otv.barrelNode) otv.barrelNode.rotation.x = tur.pitch;
      const ownerHex =
        out.owner === 'crimson_talon'
          ? 0xd93848
          : out.owner === 'azure_spire'
            ? 0x2b8ae6
            : 0x7b8896;
      for (let m = 0; m < otv.teamAccentMats.length; m++) {
        otv.teamAccentMats[m].color.setHex(ownerHex);
      }
      for (let m = 0; m < otv.sensorMats.length; m++) {
        const sm = otv.sensorMats[m];
        if (tur.online && out.owner !== null) {
          sm.emissive.setHex(tur.targetId ? 0x3cff7a : 0x24d862);
          sm.emissiveIntensity = tur.targetId ? 3.4 : 1.9;
        } else {
          sm.emissive.setHex(0x202428);
          sm.emissiveIntensity = 0.12;
        }
      }
    }

    this.syncRadarDishMatrices();
  }

  projectToScreen(worldPos: Vec3): { visible: boolean; x: number; y: number } {
    this.tmpProj.set(worldPos.x, worldPos.y, worldPos.z);
    this.tmpProj.project(this.camera);
    if (this.tmpProj.z < -1 || this.tmpProj.z > 1) {
      return { visible: false, x: 0, y: 0 };
    }
    const x = (this.tmpProj.x * 0.5 + 0.5) * window.innerWidth;
    const y = (-this.tmpProj.y * 0.5 + 0.5) * window.innerHeight;
    const margin = 20;
    const inBounds =
      x >= margin &&
      x <= window.innerWidth - margin &&
      y >= margin &&
      y <= window.innerHeight - margin;
    return { visible: inBounds, x, y };
  }

  triggerWeaponRecoil(amount = 0.09, weapon?: WeaponId): void {
    this.vmInspectTimer = 0;
    this.viewRecoil = Math.min(0.16, this.viewRecoil + amount);
    if (weapon === 'discus') {
      this.discSpinBoost = 14.0;
    } else if (weapon === 'grenade') {
      this.drumTargetAngle += Math.PI / 3;
    }
  }

  setZoomLevel(zoom: 1 | 2.5 | 5): void {
    this.zoomLevel = zoom;
  }

  addViewmodelLookSway(deltaYaw: number, deltaPitch: number): void {
    this.vmSwayYaw = Math.max(-0.075, Math.min(0.075, this.vmSwayYaw + deltaYaw * 0.55));
    this.vmSwayPitch = Math.max(-0.055, Math.min(0.055, this.vmSwayPitch + deltaPitch * 0.55));
  }

  triggerWeaponInspect(): void {
    this.vmInspectTimer = this.vmInspectDuration;
  }

  cancelWeaponInspect(): void {
    this.vmInspectTimer = 0;
  }

  isInspectingWeapon(): boolean {
    return this.vmInspectTimer > 0.01;
  }

  updateLobbyOrbitCamera(timeSec: number): void {
    if (this.showcaseCameraActive) return;
    const m = this.currentMap;
    // Smooth cinematic establishing orbit over the active map's hero vista (base fortress / Skybridge / mesas)
    const isSky = Boolean(m.hasSkybridge);
    const isCaldera = m.theme.biome === 'caldera';
    // Hero establishing framing: on Skybridge Canyon, frame the viaduct arch & base citadel;
    // on Starfall Caldera, frame the elevated obsidian citadel overlooking the glowing crater floor (<= 85 DC)
    const focusX = 0;
    const focusZ = isSky ? m.baseZ - 58 : isCaldera ? m.baseZ - 32 : m.baseZ - 14;
    const focusY = isSky ? 24 : isCaldera ? m.bases.crimson_talon.center.y + 4 : m.bases.crimson_talon.center.y + 9;
    const radius = isSky ? 58 : isCaldera ? 70 : 74;
    const ang = isSky
      ? 0.72 + Math.sin(timeSec * 0.18) * 0.34
      : isCaldera
        ? 0.56 + Math.sin(timeSec * 0.16) * 0.38
        : timeSec * 0.14 + 0.42;
    const camX = focusX + Math.sin(ang) * radius;
    const camZ = focusZ - Math.cos(ang) * radius;
    const groundY = m.getHeight(camX, camZ);
    const camY = Math.max(groundY + 12, focusY + (isSky ? 11 : 17) + Math.sin(timeSec * 0.28) * 2.5);
    if (Math.abs(this.camera.fov - this.baseFov) > 0.02) {
      this.camera.fov = this.baseFov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(focusX, focusY, focusZ);
    this.viewmodelRoot.visible = false;
    this.viewmodelRenderPass.enabled = false;
    this.render();
  }

  updateViewmodel(
    weapon: WeaponId,
    dt: number,
    speedMs: number,
    alive: boolean,
    chaingunSpin = 0,
    hideViewmodel = false,
    carveRight = 0
  ): void {
    if (weapon !== this.lastWeapon) {
      this.lastWeapon = weapon;
      this.weaponSwitchRaise = 1.0;
      this.vmInspectTimer = 0;
    }
    this.weaponSwitchRaise = Math.max(0, this.weaponSwitchRaise - dt * 5.2);

    this.viewmodelRoot.visible = alive && !this.showcaseCameraActive && !hideViewmodel;
    this.viewRig.discus.visible = weapon === 'discus';
    this.viewRig.chaingun.visible = weapon === 'chaingun';
    this.viewRig.grenade.visible = weapon === 'grenade';
    this.viewRig.laser.visible = weapon === 'laser';
    this.viewRig.mortar.visible = weapon === 'mortar';
    this.viewRig.plasma.visible = weapon === 'plasma';
    this.viewRig.elf.visible = weapon === 'elf';
    this.viewRig.blaster.visible = weapon === 'blaster';
    this.viewRig.targeter.visible = weapon === 'targeter';

    this.discSpinBoost = Math.max(0, this.discSpinBoost - dt * 18);
    if (this.viewRig.spinDisc) {
      this.viewRig.spinDisc.rotation.y += dt * (4.2 + this.discSpinBoost);
    }
    if (this.viewRig.barrelCluster) {
      const spinRate = 1.2 + chaingunSpin * 95;
      this.barrelSpinAngle += dt * spinRate;
      this.viewRig.barrelCluster.rotation.z = this.barrelSpinAngle;
    }
    if (this.viewRig.ammoDrum) {
      this.drumCurrentAngle +=
        (this.drumTargetAngle - this.drumCurrentAngle) * Math.min(1, dt * 14);
      this.viewRig.ammoDrum.rotation.z = this.drumCurrentAngle;
    }

    if (!alive || hideViewmodel) {
      this.vmInspectTimer = 0;
    }
    this.viewRecoil = Math.max(0, this.viewRecoil - dt * 0.72);
    const damp = Math.exp(-dt * 12.0);
    this.vmSwayYaw *= damp;
    this.vmSwayPitch *= damp;
    this.vmCarveRoll += (carveRight * Math.min(1, speedMs / 36) * 0.09 - this.vmCarveRoll) * Math.min(1, dt * 8.0);

    // Smooth [I] Weapon Inspect showcase animation (tilts sculpted weapon & gauntlets into hero light)
    let inspWeight = 0;
    let inspPhase = 0;
    if (this.vmInspectTimer > 0) {
      this.vmInspectTimer = Math.max(0, this.vmInspectTimer - dt);
      const u = 1.0 - this.vmInspectTimer / this.vmInspectDuration;
      inspPhase = u;
      const easeIn = Math.min(1, u / 0.18);
      const easeOut = Math.min(1, (1.0 - u) / 0.22);
      const sm = (v: number) => v * v * (3 - 2 * v);
      inspWeight = sm(easeIn) * sm(easeOut);
    }

    const sway = Math.min(0.018, speedMs * 0.00028);
    const t = performance.now() * 0.006;
    const raiseDrop = this.weaponSwitchRaise * this.weaponSwitchRaise * 0.16;

    const inspX = -0.10 * inspWeight;
    const inspY = 0.045 * inspWeight;
    const inspZ = 0.075 * inspWeight;
    const inspRotY = (0.58 + Math.sin(inspPhase * Math.PI * 2.0) * 0.26) * inspWeight;
    const inspRotZ = (0.28 + Math.cos(inspPhase * Math.PI * 2.0) * 0.10) * inspWeight;
    const inspRotX = 0.12 * inspWeight;

    this.viewmodelRoot.position.set(
      0.24 + Math.cos(t) * sway - this.vmSwayYaw * 0.35 + inspX,
      -0.22 + Math.sin(t * 2) * sway * 0.55 - raiseDrop - this.vmSwayPitch * 0.25 + inspY,
      -0.48 + this.viewRecoil + inspZ
    );
    this.viewmodelRoot.rotation.set(
      this.viewRecoil * 0.72 - raiseDrop * 1.4 - this.vmSwayPitch * 0.65 + inspRotX,
      -this.vmSwayYaw * 0.85 + inspRotY,
      -this.vmCarveRoll - this.vmSwayYaw * 0.45 + inspRotZ
    );

    // Decay dynamic muzzle PointLight illuminating the weapon receiver & barrel
    if (this.muzzleLightIntensity > 0.01) {
      this.muzzleLightIntensity = Math.max(0, this.muzzleLightIntensity - dt * 42);
      this.muzzleLight.intensity = this.muzzleLightIntensity;
    } else if (this.muzzleLight.intensity !== 0) {
      this.muzzleLight.intensity = 0;
    }

    // Update 3D viewmodel-space multi-fin star muzzle flashes + Discus twin-rail plasma arcs
    for (const wid of ['discus', 'chaingun', 'grenade', 'laser', 'mortar', 'plasma', 'elf', 'blaster', 'targeter'] as const) {
      const fx = this.viewRig.muzzleFx[wid];
      if (fx.timer > 0) {
        fx.timer = Math.max(0, fx.timer - dt);
        const f = fx.timer / fx.duration;
        fx.group.visible = f > 0.02 && weapon === wid;
        fx.mat.uniforms.uIntensity.value = f * 1.55;
      } else if (fx.group.visible) {
        fx.group.visible = false;
      }
    }
    if (this.viewRig.discusArcs && this.viewRig.discusArcMat) {
      const dfx = this.viewRig.muzzleFx.discus;
      const arcGlow = dfx.timer > 0 ? dfx.timer / dfx.duration : 0;
      this.viewRig.discusArcs.visible = weapon === 'discus' && arcGlow > 0.05;
      this.viewRig.discusArcMat.uniforms.uIntensity.value = arcGlow * 1.65;
    }

    // Chaingun overheating barrel tip cherry-orange emissive glow + rising heat-smoke wisps
    this.chaingunHeat = Math.max(0, this.chaingunHeat - dt * 0.34);
    if (this.viewRig.barrelHeatMat) {
      const h = this.chaingunHeat;
      const glow = Math.max(0, (h - 0.12) / 0.88);
      this.viewRig.barrelHeatMat.emissive.setRGB(1.0, 0.24 + glow * 0.28, 0.04);
      this.viewRig.barrelHeatMat.emissiveIntensity = glow * glow * 3.8;
    }
    if (alive && weapon === 'chaingun' && this.chaingunHeat > 0.45 && !this.showcaseCameraActive) {
      this.barrelSmokeAccum += dt;
      if (this.barrelSmokeAccum >= 0.085) {
        this.barrelSmokeAccum = 0;
        this.camera.updateMatrixWorld();
        this.tmpMuzzlePos.set(0.24, -0.18, -0.95).applyMatrix4(this.camera.matrixWorld);
        this.vfx.spawnBarrelHeatWisp(this.tmpMuzzlePos);
      }
    }
  }

  triggerLandingDip(impactSpeed: number): void {
    if (impactSpeed <= 8) return;
    const norm = Math.min(1, (impactSpeed - 8) / 26);
    this.landingDipVel -= 1.65 * norm;
    if (impactSpeed > 14) {
      const trauma = Math.max(0.08, Math.min(0.32, (impactSpeed - 14) / 30));
      this.vfx.addTrauma(trauma);
    }
  }

  updateCameraDynamics(
    speedMs: number,
    skiing: boolean,
    carveRight: number,
    dt: number
  ): CameraFxOffsets {
    if (this.showcaseCameraActive) {
      return { roll: 0, shakePitch: 0, shakeYaw: 0, shakeRoll: 0, dipY: 0 };
    }

    const fovBoost = Math.max(0, Math.min(10, (speedMs - 22) * 0.18));
    const targetFov = (this.baseFov + fovBoost) / this.zoomLevel;
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, dt * 7);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
      this.csm.updateFrustums();
    }

    // Damped spring recovery for hard-landing vertical camera dip (max -0.14m)
    const springK = 140;
    const damping = 18;
    const accel = -springK * this.landingDipY - damping * this.landingDipVel;
    this.landingDipVel += accel * dt;
    this.landingDipY = Math.max(-0.14, Math.min(0.04, this.landingDipY + this.landingDipVel * dt));

    // Smooth ski carve bank roll (+/- 2.2 deg)
    const maxRollRad = THREE.MathUtils.degToRad(2.2);
    const speedWeight = Math.min(1, speedMs / 35);
    const targetRoll = skiing ? -carveRight * maxRollRad * speedWeight : 0;
    this.currentRoll += (targetRoll - this.currentRoll) * Math.min(1, dt * 8);

    // Deterministic sinusoidal trauma camera shake (clamped <= 1.8 deg, strictly render-camera only)
    this.shakeClock += dt;
    const tr = this.vfx.getTrauma();
    const shake = tr * tr;
    const maxAngle = THREE.MathUtils.degToRad(1.8);
    const shakePitch = shake * maxAngle * Math.sin(this.shakeClock * 37.0);
    const shakeYaw = shake * maxAngle * 0.8 * Math.cos(this.shakeClock * 43.0 + 1.1);
    const shakeRoll = shake * maxAngle * 0.9 * Math.sin(this.shakeClock * 31.0 + 2.3);

    return {
      roll: this.currentRoll,
      shakePitch,
      shakeYaw,
      shakeRoll,
      dipY: this.landingDipY,
    };
  }

  syncProjectiles(projectiles: ProjectileState[]): void {
    let discIdx = 0;
    let cgIdx = 0;
    let glIdx = 0;
    let mortIdx = 0;
    let plasIdx = 0;
    let blasIdx = 0;
    this.tmpScale.set(1, 1, 1);

    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.active) continue;

      if (p.weapon === 'discus' && discIdx < 64) {
        this.tmpPos.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpEuler.set(0, p.age * 24.0, 0);
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.discusRingInst.setMatrixAt(discIdx, this.tmpMat4);
        this.discusCoreInst.setMatrixAt(discIdx, this.tmpMat4);
        discIdx++;
      } else if (p.weapon === 'chaingun' && cgIdx < 120) {
        this.tmpPos.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpDir.set(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
        this.tmpLookMat.lookAt(this.tmpDir, this.tmpPos, this.tmpUp);
        this.tmpQuat.setFromRotationMatrix(this.tmpLookMat);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.chaingunInst.setMatrixAt(cgIdx++, this.tmpMat4);
      } else if (p.weapon === 'grenade' && glIdx < 40) {
        this.tmpPos.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpEuler.set(p.age * 9.5, 0, p.age * 7.2);
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.grenadeInst.setMatrixAt(glIdx++, this.tmpMat4);
      } else if (p.weapon === 'mortar' && mortIdx < 24) {
        this.tmpPos.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpQuat.identity();
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.mortarInst.setMatrixAt(mortIdx++, this.tmpMat4);
      } else if (p.weapon === 'plasma' && plasIdx < 40) {
        this.tmpPos.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpQuat.identity();
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.plasmaInst.setMatrixAt(plasIdx++, this.tmpMat4);
      } else if (p.weapon === 'blaster' && blasIdx < 48) {
        this.tmpPos.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpDir.set(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
        this.tmpLookMat.lookAt(this.tmpDir, this.tmpPos, this.tmpUp);
        this.tmpQuat.setFromRotationMatrix(this.tmpLookMat);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.blasterInst.setMatrixAt(blasIdx++, this.tmpMat4);
      }
    }

    const commit = (inst: THREE.InstancedMesh, count: number): void => {
      inst.count = count;
      inst.visible = count > 0;
      if (count > 0) inst.instanceMatrix.needsUpdate = true;
    };
    commit(this.discusRingInst, discIdx);
    commit(this.discusCoreInst, discIdx);
    commit(this.chaingunInst, cgIdx);
    commit(this.grenadeInst, glIdx);
    commit(this.mortarInst, mortIdx);
    commit(this.plasmaInst, plasIdx);
    commit(this.blasterInst, blasIdx);
    this.vfx.syncProjectileRibbons(projectiles);
  }

  syncTacticalObjects(
    mines: readonly MineState[],
    beacons: readonly BeaconState[],
    deployables: readonly DeployableState[],
    droppedPacks: readonly DroppedPackState[],
    paintedTargets: Record<Team, PaintedTargetState>,
    dt: number
  ): void {
    this.tacticalVisuals.sync(mines, beacons, deployables, droppedPacks, paintedTargets, dt);
  }

  spawnElfBeam(from: Vec3, to: Vec3, team: Team): void {
    this.vfx.spawnElfBeam(from, to, team);
  }

  spawnTargeterBeam(from: Vec3, to: Vec3, team: Team): void {
    this.vfx.spawnTargeterBeam(from, to, team);
  }

  spawnBlasterRicochet(pos: Vec3, normal?: Vec3): void {
    this.vfx.spawnBlasterRicochet(pos, normal);
  }

  spawnExplosion(
    pos: Vec3,
    radius: number,
    weapon: WeaponId,
    normal: Vec3 = { x: 0, y: 1, z: 0 },
    surface: SurfaceType = 'snow'
  ): void {
    this.vfx.spawnExplosion(pos, normal, radius, weapon, surface);
  }

  spawnMuzzleFlashForPlayer(weapon: WeaponId): void {
    const flashHex =
      weapon === 'discus' ? 0x4eeeff : weapon === 'chaingun' ? 0xffb83d : 0xff7a22;
    this.muzzleLight.color.setHex(flashHex);
    this.muzzleLightIntensity = weapon === 'chaingun' ? 8.0 : 11.0;
    this.muzzleLight.intensity = this.muzzleLightIntensity;

    // Trigger pixel-perfect 3D multi-fin star flash inside 62-deg viewmodelScene
    const vmFx = this.viewRig.muzzleFx[weapon];
    vmFx.timer = vmFx.duration;
    vmFx.group.visible = this.viewmodelRoot.visible;
    vmFx.group.rotation.z = Math.random() * Math.PI * 2;
    const sc = 0.82 + Math.random() * 0.52;
    vmFx.group.scale.set(sc, sc, 0.85 + Math.random() * 0.45);
    vmFx.mat.uniforms.uIntensity.value = 1.55;

    if (weapon === 'chaingun') {
      this.chaingunHeat = Math.min(1.0, this.chaingunHeat + 0.11);
    }

    this.camera.updateMatrixWorld();
    const zOff = weapon === 'chaingun' ? -1.04 : weapon === 'discus' ? -0.92 : -0.88;
    const xOff = weapon === 'chaingun' ? 0.27 : 0.25;
    const yOff = weapon === 'chaingun' ? -0.22 : -0.20;
    this.tmpMuzzlePos.set(xOff, yOff, zOff).applyMatrix4(this.camera.matrixWorld);
    this.tmpEjectPos.set(0.37, -0.23, -0.52).applyMatrix4(this.camera.matrixWorld);
    this.camera.getWorldDirection(this.tmpFwd);
    this.tmpRight.set(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();

    this.vfx.spawnMuzzleFlash(
      this.tmpMuzzlePos,
      this.tmpFwd,
      weapon,
      true,
      this.tmpEjectPos,
      this.tmpRight
    );
  }

  spawnMuzzleFlashForActor(
    actorId: string,
    fallbackPos: Vec3,
    forwardDir: Vec3,
    weapon: WeaponId
  ): void {
    const vis = this.actorVisuals.get(actorId);
    if (vis && vis.group.visible) {
      const hex = weapon === 'discus' ? 0x4eeeff : weapon === 'chaingun' ? 0xffb83d : 0xff7a22;
      vis.muzzleMat.uniforms.uColor.value.setHex(hex).multiplyScalar(3.4);
      vis.muzzleMat.uniforms.uIntensity.value = 1.4;
      vis.muzzleTimer = 0.065;
      vis.muzzleFlash.rotation.z = Math.random() * Math.PI * 2;
      vis.muzzleFlash.visible = vis.lod0Root.visible;

      vis.weaponMount.getWorldPosition(this.tmpMuzzlePos);
      this.tmpMuzzlePos.x += forwardDir.x * 0.62;
      this.tmpMuzzlePos.y += forwardDir.y * 0.62;
      this.tmpMuzzlePos.z += forwardDir.z * 0.62;
      this.vfx.spawnMuzzleFlash(this.tmpMuzzlePos, forwardDir, weapon, false);
    } else {
      this.vfx.spawnMuzzleFlash(fallbackPos, forwardDir, weapon, false);
    }
  }

  /** Legacy no-op retained cleanly; dynamic ribbons replace per-frame trail icosahedrons. */
  spawnTrailParticle(_pos: Vec3, _colorHex: number): void {
    // Handled by VfxSystem.syncProjectileRibbons()
  }

  updateVfx(dt: number): void {
    this.vfx.update(dt);
    if (this.exhaustVents.length > 0) {
      this.steamAccum += dt;
      if (this.steamAccum >= 0.32) {
        this.steamAccum = 0;
        const idx = Math.floor(Math.random() * this.exhaustVents.length);
        this.vfx.spawnSteamWisp(this.exhaustVents[idx]);
      }
    }
  }

  resize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.viewmodelCamera.aspect = w / h;
    this.viewmodelCamera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.csm.updateFrustums();
  }

  setFov(fov: number): void {
    this.baseFov = fov;
    this.currentFov = fov;
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
    this.csm.updateFrustums();
  }

  render(): void {
    if (this.biomeSkyDome && this.biomeSkyDome.visible) {
      this.biomeSkyDome.position.copy(this.camera.position);
    }
    this.csm.update();
    // Sync viewmodel camera rotation with world camera so sun & HDRI reflections sweep across machined gunmetal
    this.viewmodelCamera.quaternion.copy(this.camera.quaternion);
    this.viewmodelCamera.updateMatrixWorld();
    this.viewmodelRenderPass.enabled = this.viewmodelRoot.visible;
    this.composer.render();
  }

  dispose(): void {
    delete window.__STARCREST_DEBUG__;

    this.disposeMapMeshes();
    this.tacticalVisuals.dispose();
    this.vfx.dispose();
    this.csm.remove();
    this.csm.dispose();
    this.terrainMaterialBundle.dispose();
    this.microDetailTex.dispose();
    this.glowSpriteTex.dispose();

    const disposedRTs = new Set<THREE.WebGLRenderTarget>();
    for (const biome of ['alpine', 'canyon', 'mesa', 'caldera'] as const) {
      const rt = this.envRTByBiome[biome];
      if (rt && !disposedRTs.has(rt)) {
        disposedRTs.add(rt);
        rt.dispose();
      }
      delete this.envRTByBiome[biome];
    }
    if (this.envRT && !disposedRTs.has(this.envRT)) {
      this.envRT.dispose();
    }
    this.envRT = null;
    this.pmremGenerator.dispose();
    this.n8aoPass.dispose();
    this.viewmodelRenderPass.dispose();
    this.hdrSanitizeEffect.dispose();
    this.bloomEffect.dispose();
    this.toneMappingEffect.dispose();
    this.filmicGradeEffect.dispose();
    this.effectPass.dispose();
    this.composer.dispose();

    this.clearActors();
    this.clearVehicles();

    for (let i = 0; i < this.extraDisposables.length; i++) {
      this.extraDisposables[i].dispose();
    }

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    const disposedSkeletons = new Set<THREE.Skeleton>();
    const disposeObjectTree = (root: THREE.Object3D): void => {
      root.traverse((obj) => {
        if (obj instanceof THREE.SkinnedMesh && obj.skeleton && !disposedSkeletons.has(obj.skeleton)) {
          disposedSkeletons.add(obj.skeleton);
          obj.skeleton.dispose();
        }
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
          if ('geometry' in obj && obj.geometry && !disposedGeos.has(obj.geometry)) {
            disposedGeos.add(obj.geometry);
            obj.geometry.dispose();
          }
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (m && !disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          }
        }
      });
    };
    disposeObjectTree(this.scene);
    disposeObjectTree(this.viewmodelScene);

    disposeGameAssets(this.assets);
    this.renderer.dispose();
  }
}
