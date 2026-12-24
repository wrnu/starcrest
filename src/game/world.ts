import * as THREE from 'three';
import { CSM } from 'three/examples/jsm/csm/CSM.js';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import {
  BloomEffect,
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
} from './assets';
import { BASE_GEOMETRY, BASES, createBaseColliders, MAP } from './config';
import {
  createGlowSpriteTexture,
  createPhotorealisticTerrainMaterial,
  type PhotorealisticTerrainMaterial,
} from './materials';
import { getHeight, getNormal } from './terrain';
import type {
  ActorState,
  FlagState,
  GraphicsQuality,
  ProjectileState,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';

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

export interface StarcrestDebugApi {
  getRenderStats: () => RenderStats;
  setShowcaseCamera: (
    pos: [number, number, number],
    lookAt: [number, number, number]
  ) => void;
  clearShowcaseCamera: () => void;
}

declare global {
  interface Window {
    __STARCREST_DEBUG__?: StarcrestDebugApi;
  }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createAlpineMountainRing(): THREE.Mesh {
  const radialSegs = 128;
  const ringSegs = 14;
  const innerR = 415;
  const outerR = 960;

  const vertCount = (radialSegs + 1) * (ringSegs + 1);
  const positions = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const indices: number[] = [];

  const rockCol = new THREE.Color(0x3f4c58);
  const slateCol = new THREE.Color(0x5d6e7e);
  const snowCol = new THREE.Color(0xe6eff8);
  const tmpCol = new THREE.Color();

  let ptr = 0;
  for (let r = 0; r <= ringSegs; r++) {
    const rt = r / ringSegs;
    const radius = innerR + (outerR - innerR) * rt;
    const env = Math.sin(rt * Math.PI);
    const peakEnv = Math.pow(env, 0.85);

    for (let s = 0; s <= radialSegs; s++) {
      const st = s / radialSegs;
      const theta = st * Math.PI * 2;
      const x = Math.cos(theta) * radius;
      const z = Math.sin(theta) * radius;

      const r1 = 1 - Math.abs(Math.sin(theta * 5.0 + 0.6));
      const r2 = 1 - Math.abs(Math.sin(theta * 11.0 - 1.2 + rt * 1.4));
      const r3 = 1 - Math.abs(Math.cos(theta * 21.0 + 0.4 - rt * 2.1));
      const r4 = 0.5 + 0.5 * Math.sin(theta * 37.0 + rt * 4.0);
      const ridge = r1 * r1 * 0.52 + r2 * r2 * 0.28 + r3 * r3 * 0.14 + r4 * 0.06;

      const baseY = 18 * (1 - rt) - 10 * rt;
      const y = baseY + peakEnv * (70 + ridge * 215);

      positions[ptr * 3] = x;
      positions[ptr * 3 + 1] = y;
      positions[ptr * 3 + 2] = z;

      const snowLine = 72 + Math.sin(theta * 7.0) * 18;
      const snowFactor = THREE.MathUtils.smoothstep(y, snowLine, snowLine + 44);
      const midFactor = THREE.MathUtils.smoothstep(y, 24, snowLine);
      tmpCol.copy(rockCol).lerp(slateCol, midFactor).lerp(snowCol, snowFactor);

      colors[ptr * 3] = tmpCol.r;
      colors[ptr * 3 + 1] = tmpCol.g;
      colors[ptr * 3 + 2] = tmpCol.b;
      ptr++;
    }
  }

  const stride = radialSegs + 1;
  for (let r = 0; r < ringSegs; r++) {
    for (let s = 0; s < radialSegs; s++) {
      const a = r * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.03,
    fog: true,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.name = 'AlpineMountainRing';
  return mesh;
}

function createTerrainMesh(material: THREE.Material): THREE.Mesh {
  const segs = 256;
  const geo = new THREE.PlaneGeometry(MAP.SIZE, MAP.SIZE, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const posAttr = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const z = posAttr.getZ(i);
    posAttr.setY(i, getHeight(x, z));
  }
  geo.computeVertexNormals();

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = 'MistfallTerrain';
  return mesh;
}

interface ActorVisual {
  group: THREE.Group;
  lod0Root: THREE.Group;
  lod1Root: THREE.Group;
  torso: THREE.Object3D | null;
  head: THREE.Object3D | null;
  leftLeg: THREE.Object3D | null;
  rightLeg: THREE.Object3D | null;
  leftArm: THREE.Object3D | null;
  rightArm: THREE.Object3D | null;
  flameL: THREE.Mesh;
  flameR: THREE.Mesh;
  weapons: Record<WeaponId, THREE.Group>;
  stridePhase: number;
  bankAngle: number;
}

interface FlagVisual {
  group: THREE.Group;
  cloth: THREE.Mesh;
  clothBasePos: Float32Array;
  lastPos: THREE.Vector3;
}

interface ExplosionSlot {
  coreMesh: THREE.Mesh;
  coreMat: THREE.MeshBasicMaterial;
  ringMesh: THREE.Mesh;
  ringMat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  maxScale: number;
}

interface ExplosionLightSlot {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  maxAge: number;
  peakIntensity: number;
}

interface ParticleSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  vel: THREE.Vector3;
  gravityScale: number;
  baseScale: number;
}

interface ViewmodelRig {
  discus: THREE.Group;
  chaingun: THREE.Group;
  grenade: THREE.Group;
  spinDisc: THREE.Object3D | null;
  barrelCluster: THREE.Object3D | null;
  ammoDrum: THREE.Object3D | null;
}

const TROOPER_LOD1_DIST_SQ = 55 * 55;

export class GameWorld {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly colliders: WorldColliders;

  private readonly assets: GameAssets;
  private readonly terrainMaterialBundle: PhotorealisticTerrainMaterial;
  private readonly glowSpriteTex: THREE.CanvasTexture;
  private readonly sunDir = new THREE.Vector3();
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;

  // 3-Cascade Shadow Maps
  private readonly csm: CSM;
  private readonly csmRegisteredMats = new WeakSet<THREE.Material>();

  // Post-Processing: pmndrs/postprocessing + Half-Res N8AO + Mipmap Bloom + AgX
  private readonly composer: EffectComposer;
  private readonly renderPass: RenderPass;
  private readonly n8aoPass: N8AOPostPass;
  private readonly bloomEffect: BloomEffect;
  private readonly toneMappingEffect: ToneMappingEffect;
  private readonly effectPass: EffectPass;
  private quality: GraphicsQuality = 'high';

  // Telemetry & showcase camera state
  private lastSceneCalls = 0;
  private lastSceneTriangles = 0;
  private showcaseCameraActive = false;

  // Camera dynamic FOV & ski-carve roll state
  private baseFov = 90;
  private currentFov = 90;
  private currentRoll = 0;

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

  // Actor, flag, base animated parts
  private readonly actorVisuals = new Map<string, ActorVisual>();
  private readonly flagVisuals: Record<Team, FlagVisual>;
  private readonly radarDishes: THREE.Object3D[] = [];
  private readonly repairEmitters: THREE.Object3D[] = [];
  private readonly beaconBeams: THREE.Mesh[] = [];
  private readonly extraDisposables: THREE.Material[] = [];

  // Pooled projectiles (zero allocations in hot loop)
  private readonly discusPool: THREE.Group[] = [];
  private readonly chaingunPool: THREE.Mesh[] = [];
  private readonly grenadePool: THREE.Mesh[] = [];

  // Pooled explosions, dynamic point lights & particles
  private readonly explosionPool: ExplosionSlot[] = [];
  private readonly explosionLights: ExplosionLightSlot[] = [];
  private readonly particlePool: ParticleSlot[] = [];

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
    this.scene.fog = new THREE.FogExp2(0xc4d8ea, 0.00095);
    this.colliders = createBaseColliders();

    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(90, w / h, 0.12, 1600);

    this.glowSpriteTex = createGlowSpriteTexture();

    // Real 2K Alpine HDRI + PMREM IBL (with Preetham Sky fallback)
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.setupAtmosphereAndSky();

    // Ambient alpine bounce fill (HDRI IBL provides primary specular & sky irradiance)
    const hemi = new THREE.HemisphereLight(0xc8e4ff, 0x3b4852, 0.42);
    this.scene.add(hemi);

    // 3-Cascade Shadow Maps (CSM) — texel-snapped per cascade
    this.csm = new CSM({
      maxFar: 260,
      cascades: 3,
      mode: 'practical',
      parent: this.scene,
      shadowMapSize: 2048,
      lightDirection: this.sunDir.clone().negate(),
      lightIntensity: 2.75,
      lightNear: 1,
      lightFar: 900,
      lightMargin: 160,
      camera: this.camera,
    });
    this.csm.fade = true;
    this.csm.updateFrustums();
    for (let i = 0; i < this.csm.lights.length; i++) {
      const light = this.csm.lights[i];
      light.color.setHex(0xfff2de);
      light.shadow.bias = -0.00025;
      light.shadow.normalBias = 0.045;
    }

    // Subtle cool alpine bounce rim light
    const rim = new THREE.DirectionalLight(0x7cc8ff, 0.36);
    rim.position.set(-190, 95, -160);
    this.scene.add(rim);

    // Distant encircling snow-capped mountain peaks
    const mountainRing = createAlpineMountainRing();
    this.scene.add(mountainRing);

    // 256x256 3-Binding sampler2DArray PBR Terrain (chained cleanly with CSM!)
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.terrainMaterialBundle = createPhotorealisticTerrainMaterial(
      this.assets.terrainTextures,
      maxAniso
    );
    this.terrainMaterialBundle.setSunDirection(this.sunDir);
    this.registerTerrainMaterialWithCsm(this.terrainMaterialBundle);
    this.scene.add(createTerrainMesh(this.terrainMaterialBundle.material));

    // Instanced branch-card pines + BatchedMesh sculpted granite boulders
    this.scatterAlpineScenery();

    // Symmetrical Crimson Talon & Azure Spire Trim-Sheet PBR Bases
    this.buildBase('crimson_talon');
    this.buildBase('azure_spire');

    // CTF Flags (machined lance + vertex-waving cloth)
    this.flagVisuals = {
      crimson_talon: this.createFlagVisual('crimson_talon'),
      azure_spire: this.createFlagVisual('azure_spire'),
    };

    // Hero FPS weapon viewmodels attached to camera
    this.viewRig = this.buildWeaponViewmodels();
    this.viewmodelRoot.position.set(0.30, -0.27, -0.52);
    this.camera.add(this.viewmodelRoot);
    this.scene.add(this.camera);

    // Initialize pooled projectiles, explosions, dynamic point lights, and particles
    this.initPools();

    // Post-Processing: pmndrs/postprocessing HalfFloat MSAA4 -> N8AOPostPass -> Bloom + AgX
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: THREE.HalfFloatType,
      multisampling: 4,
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
    this.n8aoPass.configuration.aoSamples = 12;
    this.n8aoPass.configuration.denoiseSamples = 4;
    this.n8aoPass.configuration.denoiseRadius = 8;
    this.n8aoPass.configuration.gammaCorrection = false;

    this.bloomEffect = new BloomEffect({
      mipmapBlur: true,
      luminanceThreshold: 1.05,
      intensity: 0.34,
      radius: 0.55,
    });
    this.toneMappingEffect = new ToneMappingEffect({
      mode: ToneMappingMode.AGX,
    });
    this.effectPass = new EffectPass(
      this.camera,
      this.bloomEffect,
      this.toneMappingEffect
    );

    this.composer.addPass(this.renderPass);
    this.composer.addPass(this.n8aoPass);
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
    mat.customProgramCacheKey = () => 'starcrest-alpine-terrain-v3-csm';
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
    // Crisp golden-morning alpine sun (elevation 24 deg, azimuth 38 deg)
    const phi = THREE.MathUtils.degToRad(90 - 24);
    const theta = THREE.MathUtils.degToRad(38);
    this.sunDir.setFromSphericalCoords(1, phi, theta).normalize();

    if (this.assets.envHdr) {
      this.envRT = this.pmremGenerator.fromEquirectangular(this.assets.envHdr);
      this.scene.environment = this.envRT.texture;
      this.scene.environmentIntensity = 1.0;
      this.scene.background = this.assets.envHdr;
      this.scene.backgroundBlurriness = 0.015;
      this.scene.backgroundIntensity = 1.05;
      // Align HDRI sun azimuth cleanly with directional CSM sun
      this.scene.backgroundRotation.set(0, THREE.MathUtils.degToRad(38), 0);
      this.scene.environmentRotation.set(0, THREE.MathUtils.degToRad(38), 0);
    } else {
      const sky = new Sky();
      sky.scale.setScalar(1800);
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
    sunSprite.position.copy(this.sunDir).multiplyScalar(1150);
    sunSprite.scale.setScalar(260);
    this.scene.add(sunSprite);
  }

  private installDebugHook(): void {
    window.__STARCREST_DEBUG__ = {
      getRenderStats: (): RenderStats => ({
        calls: this.lastSceneCalls,
        triangles: this.lastSceneTriangles,
        textures: this.renderer.info.memory.textures,
        geometries: this.renderer.info.memory.geometries,
        quality: this.quality,
        csmCascades: this.csm.cascades,
        n8aoEnabled: this.n8aoPass.enabled,
        ktx2Loaded: this.assets.ktx2Loaded,
        hdrLoaded: this.assets.hdrLoaded,
      }),
      setShowcaseCamera: (pos, lookAt) => {
        this.showcaseCameraActive = true;
        this.viewmodelRoot.visible = false;
        this.camera.position.set(pos[0], pos[1], pos[2]);
        this.camera.up.set(0, 1, 0);
        this.camera.lookAt(lookAt[0], lookAt[1], lookAt[2]);
        this.camera.updateMatrixWorld();
        this.render();
      },
      clearShowcaseCamera: () => {
        this.showcaseCameraActive = false;
        this.viewmodelRoot.visible = true;
        this.render();
      },
    };
  }

  isShowcaseCameraActive(): boolean {
    return this.showcaseCameraActive;
  }

  private isExcludedForScenery(x: number, z: number): boolean {
    const dSouth = Math.hypot(x, z - MAP.BASE_Z);
    const dNorth = Math.hypot(x, z + MAP.BASE_Z);
    if (Math.min(dSouth, dNorth) < MAP.BASE_BLEND_RADIUS + 10) return true;

    const ax = Math.abs(x);
    const az = Math.abs(z);
    if (ax >= 75 && ax <= 145 && az < 165) return true;
    if (ax < 28 && az < 215) return true;
    if (ax > MAP.SOFT_BOUNDARY - 12 || az > MAP.SOFT_BOUNDARY - 12) return true;

    return false;
  }

  private createInstancedProp(
    source: THREE.Group,
    transforms: THREE.Matrix4[],
    castShadow: boolean,
    receiveShadow: boolean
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
      inst.castShadow = castShadow;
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
        this.extraDisposables.push(depthMat);
      }

      childLocal.copy(srcMesh.matrixWorld);
      for (let i = 0; i < transforms.length; i++) {
        finalMat.multiplyMatrices(transforms[i], childLocal);
        inst.setMatrixAt(i, finalMat);
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      this.scene.add(inst);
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
      const geo = mesh.geometry.clone();
      geo.applyMatrix4(mesh.matrixWorld);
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
    this.scene.add(batched);
  }

  private scatterAlpineScenery(): void {
    const rng = mulberry32(20261224);

    // 1. ~180 Alpha-Tested Branch-Card Alpine Pines (near LOD0 + outer LOD1)
    const pineLod0Transforms: THREE.Matrix4[] = [];
    const pineLod1Transforms: THREE.Matrix4[] = [];
    const pinePositions: Array<{ x: number; z: number }> = [];
    const targetPines = 180;

    for (
      let attempt = 0;
      attempt < 2600 && pinePositions.length < targetPines;
      attempt++
    ) {
      const x = (rng() * 2 - 1) * (MAP.SOFT_BOUNDARY - 18);
      const z = (rng() * 2 - 1) * (MAP.SOFT_BOUNDARY - 18);
      if (this.isExcludedForScenery(x, z)) continue;

      const y = getHeight(x, z);
      const n = getNormal(x, z);
      if (y > 27 || n.y < 0.78) continue;

      let tooClose = false;
      for (let j = 0; j < pinePositions.length; j++) {
        const dx = pinePositions[j].x - x;
        const dz = pinePositions[j].z - z;
        if (dx * dx + dz * dz < 68) {
          tooClose = true;
          break;
        }
      }
      if (tooClose) continue;

      pinePositions.push({ x, z });
      const s = 0.78 + rng() * 0.56;
      const rotY = rng() * Math.PI * 2;
      const tiltX = (rng() - 0.5) * 0.08;
      const tiltZ = (rng() - 0.5) * 0.08;

      this.tmpPos.set(x, y - 0.28, z);
      this.tmpEuler.set(tiltX, rotY, tiltZ);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(s, s * (0.92 + rng() * 0.2), s);
      const mat = new THREE.Matrix4().compose(
        this.tmpPos,
        this.tmpQuat,
        this.tmpScale
      );

      // Use LOD0 in central valley & base approaches, LOD1 on far perimeter ridges
      if (Math.hypot(x, z) < 250) {
        pineLod0Transforms.push(mat);
      } else {
        pineLod1Transforms.push(mat);
      }
    }

    // 2. ~120 Sculpted Granite Boulders across 3 variants in 1 BatchedMesh
    const rockTransforms: Array<{ matrix: THREE.Matrix4; variant: number }> = [];
    const targetRocks = 120;

    for (
      let attempt = 0;
      attempt < 2400 && rockTransforms.length < targetRocks;
      attempt++
    ) {
      const x = (rng() * 2 - 1) * (MAP.SOFT_BOUNDARY - 16);
      const z = (rng() * 2 - 1) * (MAP.SOFT_BOUNDARY - 16);
      if (this.isExcludedForScenery(x, z)) continue;

      const y = getHeight(x, z);
      const s = 0.65 + rng() * 1.15;
      const rotY = rng() * Math.PI * 2;
      const rotX = (rng() - 0.5) * 0.24;
      const rotZ = (rng() - 0.5) * 0.24;

      this.tmpPos.set(x, y - 0.32 * s, z);
      this.tmpEuler.set(rotX, rotY, rotZ);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(
        s * (0.85 + rng() * 0.35),
        s * (0.7 + rng() * 0.4),
        s * (0.85 + rng() * 0.35)
      );
      const mat = new THREE.Matrix4().compose(
        this.tmpPos,
        this.tmpQuat,
        this.tmpScale
      );
      rockTransforms.push({ matrix: mat, variant: Math.floor(rng() * 3) });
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
  }

  private buildBase(team: Team): void {
    const cfg = BASES[team];
    const cx = cfg.center.x;
    const baseY = cfg.center.y;
    const cz = cfg.center.z;
    const platD = BASE_GEOMETRY.PLATFORM_DEPTH;
    const rampLen = BASE_GEOMETRY.RAMP_LENGTH;

    // 1. Flag Bastion Platform (12 x 4.4 x 12 exact match to BASE_GEOMETRY)
    const platform = cloneTeamModel(this.assets.models.base_platform, team, true, true);
    platform.position.set(cx, baseY, cz);
    this.setupCsmForObject(platform);
    this.scene.add(platform);

    // 2. North & South Ski Launch Ramps (7.5 x 4.4 x 11 exact match to RampCollider)
    const northRamp = cloneTeamModel(this.assets.models.base_ramp, team, true, true);
    northRamp.position.set(cx, baseY, cz - platD / 2 - rampLen / 2);
    northRamp.rotation.y = 0;
    this.setupCsmForObject(northRamp);
    this.scene.add(northRamp);

    const southRamp = cloneTeamModel(this.assets.models.base_ramp, team, true, true);
    southRamp.position.set(cx, baseY, cz + platD / 2 + rampLen / 2);
    southRamp.rotation.y = Math.PI;
    this.setupCsmForObject(southRamp);
    this.scene.add(southRamp);

    // 3. Twin Flanking Armored Watchtowers (5.5 x 14 x 5.5 + rotating RadarDish)
    const towerOffsets = [-BASE_GEOMETRY.TOWER_OFFSET_X, BASE_GEOMETRY.TOWER_OFFSET_X];
    for (let i = 0; i < towerOffsets.length; i++) {
      const tower = cloneTeamModel(this.assets.models.base_tower, team, true, true);
      tower.position.set(cx + towerOffsets[i], baseY, cz);
      tower.rotation.y = team === 'crimson_talon' ? 0 : Math.PI;
      const radar = tower.getObjectByName('RadarDish');
      if (radar) {
        radar.rotation.y = i * 1.7;
        this.radarDishes.push(radar);
      }
      this.setupCsmForObject(tower);
      this.scene.add(tower);
    }

    // 4. Sculpted Hexagonal Nano-Repair Bay (with rotating emerald EmitterRing)
    const repairPad = cloneAssetScene(this.assets.models.repair_pad, true, true);
    repairPad.position.set(cfg.repairPad.x, baseY, cfg.repairPad.z);
    const emitter = repairPad.getObjectByName('EmitterRing');
    if (emitter) {
      this.repairEmitters.push(emitter);
    }
    this.setupCsmForObject(repairPad);
    this.scene.add(repairPad);

    // 5. Subtle Translucent Vertical Base Beacon Beam
    const beamMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(cfg.accentHex).multiplyScalar(1.35),
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.65, 1.55, 130, 14, 1, true),
      beamMat
    );
    beam.position.set(cx, baseY + 69, cz);
    this.scene.add(beam);
    this.beaconBeams.push(beam);
  }

  private createFlagVisual(team: Team): FlagVisual {
    const cfg = BASES[team];
    const group = new THREE.Group();

    const poleModel = cloneTeamModel(this.assets.models.flag_pole, team, true, true);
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

  private createActorVisual(actor: ActorState): ActorVisual {
    const group = new THREE.Group();
    const lod0Root = cloneTeamModel(this.assets.models.trooper, actor.team, true, true);
    const lod1Root = cloneTeamModel(this.assets.models.trooper_lod1, actor.team, true, true);
    lod1Root.visible = false;

    this.setupCsmForObject(lod0Root);
    this.setupCsmForObject(lod1Root);
    group.add(lod0Root, lod1Root);

    const torso = lod0Root.getObjectByName('Torso') ?? null;
    const head = lod0Root.getObjectByName('Head') ?? null;
    const leftLeg = lod0Root.getObjectByName('LeftLeg') ?? null;
    const rightLeg = lod0Root.getObjectByName('RightLeg') ?? null;
    const leftArm = lod0Root.getObjectByName('LeftArm') ?? null;
    const rightArm = lod0Root.getObjectByName('RightArm') ?? null;
    const nozzleL = lod0Root.getObjectByName('NozzleL') ?? lod0Root;
    const nozzleR = lod0Root.getObjectByName('NozzleR') ?? lod0Root;

    // Dual HDR plasma thruster exhaust plumes mounted to NozzleL & NozzleR
    const flameGeo = new THREE.ConeGeometry(0.11, 0.95, 10);
    flameGeo.translate(0, -0.47, 0);
    const flameMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.55, 2.2, 2.8),
      transparent: true,
      opacity: 0.88,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const flameL = new THREE.Mesh(flameGeo, flameMat);
    flameL.position.set(0, -0.10, 0);
    flameL.visible = false;
    nozzleL.add(flameL);

    const flameR = new THREE.Mesh(flameGeo, flameMat);
    flameR.position.set(0, -0.10, 0);
    flameR.visible = false;
    nozzleR.add(flameR);

    // 3rd-person weapon silhouettes mounted to RightArm
    const weaponMount = new THREE.Group();
    weaponMount.position.set(0.04, -0.50, -0.10);
    weaponMount.rotation.x = -0.85;
    weaponMount.scale.setScalar(0.92);
    (rightArm ?? lod0Root).add(weaponMount);

    const wDiscus = cloneAssetScene(this.assets.models.weapon_discus, false, false);
    const wChaingun = cloneAssetScene(this.assets.models.weapon_chaingun, false, false);
    const wGrenade = cloneAssetScene(this.assets.models.weapon_grenade, false, false);
    this.setupCsmForObject(wDiscus);
    this.setupCsmForObject(wChaingun);
    this.setupCsmForObject(wGrenade);
    wChaingun.visible = false;
    wGrenade.visible = false;
    weaponMount.add(wDiscus, wChaingun, wGrenade);

    this.scene.add(group);
    return {
      group,
      lod0Root,
      lod1Root,
      torso,
      head,
      leftLeg,
      rightLeg,
      leftArm,
      rightArm,
      flameL,
      flameR,
      weapons: { discus: wDiscus, chaingun: wChaingun, grenade: wGrenade },
      stridePhase: 0,
      bankAngle: 0,
    };
  }

  private buildWeaponViewmodels(): ViewmodelRig {
    const discus = cloneAssetScene(this.assets.models.weapon_discus, false, false);
    const chaingun = cloneAssetScene(this.assets.models.weapon_chaingun, false, false);
    const grenade = cloneAssetScene(this.assets.models.weapon_grenade, false, false);

    this.setupCsmForObject(discus);
    this.setupCsmForObject(chaingun);
    this.setupCsmForObject(grenade);

    discus.scale.setScalar(0.86);
    chaingun.scale.setScalar(0.82);
    chaingun.position.set(0.02, -0.02, 0.04);
    grenade.scale.setScalar(0.88);
    grenade.position.set(0.0, -0.01, 0.02);

    chaingun.visible = false;
    grenade.visible = false;

    this.viewmodelRoot.add(discus, chaingun, grenade);

    return {
      discus,
      chaingun,
      grenade,
      spinDisc: discus.getObjectByName('SpinDisc') ?? null,
      barrelCluster: chaingun.getObjectByName('BarrelCluster') ?? null,
      ammoDrum: grenade.getObjectByName('AmmoDrum') ?? null,
    };
  }

  private initPools(): void {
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
    for (let i = 0; i < 64; i++) {
      const grp = new THREE.Group();
      grp.add(
        new THREE.Mesh(discRingGeo, discRingMat),
        new THREE.Mesh(discCoreGeo, discCoreMat)
      );
      grp.visible = false;
      this.scene.add(grp);
      this.discusPool.push(grp);
    }

    // Chaingun high-velocity tracer bolts
    const boltGeo = new THREE.BoxGeometry(0.065, 0.065, 1.8);
    const boltMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(2.6, 1.85, 0.55),
    });
    for (let i = 0; i < 120; i++) {
      const m = new THREE.Mesh(boltGeo, boltMat);
      m.visible = false;
      this.scene.add(m);
      this.chaingunPool.push(m);
    }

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
    for (let i = 0; i < 40; i++) {
      const m = new THREE.Mesh(grenGeo, grenMat);
      m.visible = false;
      this.scene.add(m);
      this.grenadePool.push(m);
    }

    // Layered explosions: HDR plasma core sphere + expanding shockwave ring
    const expGeo = new THREE.SphereGeometry(1, 16, 12);
    const ringGeo = new THREE.TorusGeometry(1.0, 0.08, 8, 28);
    ringGeo.rotateX(Math.PI / 2);
    for (let i = 0; i < 32; i++) {
      const coreMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.6, 2.2, 2.8),
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const coreMesh = new THREE.Mesh(expGeo, coreMat);
      coreMesh.visible = false;
      this.scene.add(coreMesh);

      const ringMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color(1.4, 2.4, 2.8),
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.visible = false;
      this.scene.add(ringMesh);

      this.explosionPool.push({
        coreMesh,
        coreMat,
        ringMesh,
        ringMat,
        active: false,
        age: 0,
        maxAge: 0.38,
        maxScale: 7,
      });
    }

    // 4 Pooled dynamic explosion PointLights
    for (let i = 0; i < 4; i++) {
      const light = new THREE.PointLight(0x52f2ff, 0, 34, 1.6);
      light.visible = false;
      this.scene.add(light);
      this.explosionLights.push({
        light,
        active: false,
        age: 0,
        maxAge: 0.35,
        peakIntensity: 38,
      });
    }

    // Pooled spark & smoke particles
    const partGeo = new THREE.IcosahedronGeometry(0.18, 0);
    for (let i = 0; i < 220; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffc864,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(partGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.particlePool.push({
        mesh,
        mat,
        active: false,
        age: 0,
        maxAge: 0.5,
        vel: new THREE.Vector3(),
        gravityScale: 1,
        baseScale: 1,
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

    const shadowRes = quality === 'high' ? 2048 : 1024;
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

  syncActors(actors: ActorState[], dt = 1 / 60): void {
    const t = performance.now() * 0.02;
    const camPos = this.camera.position;

    for (let i = 0; i < actors.length; i++) {
      const actor = actors[i];
      if (actor.isPlayer) continue;

      let vis = this.actorVisuals.get(actor.id);
      if (!vis) {
        vis = this.createActorVisual(actor);
        this.actorVisuals.set(actor.id, vis);
      }

      vis.group.visible = actor.alive;
      if (!actor.alive) continue;

      vis.group.position.set(actor.pos.x, actor.pos.y, actor.pos.z);
      vis.group.rotation.y = actor.yaw;

      // Distance-based LOD0 / LOD1 swap at 55m
      const dx = actor.pos.x - camPos.x;
      const dy = actor.pos.y - camPos.y;
      const dz = actor.pos.z - camPos.z;
      const useLod1 = dx * dx + dy * dy + dz * dz >= TROOPER_LOD1_DIST_SQ;

      vis.lod0Root.visible = !useLod1;
      vis.lod1Root.visible = useLod1;

      const horizSpeed = Math.hypot(actor.vel.x, actor.vel.z);
      const rightX = Math.cos(actor.yaw);
      const rightZ = -Math.sin(actor.yaw);
      const lateralSpeed = actor.vel.x * rightX + actor.vel.z * rightZ;

      const targetBank = actor.skiing
        ? Math.max(-0.26, Math.min(0.26, -lateralSpeed * 0.012))
        : 0;
      vis.bankAngle += (targetBank - vis.bankAngle) * Math.min(1, dt * 10);

      if (useLod1) {
        vis.lod1Root.rotation.z = vis.bankAngle;
        continue;
      }

      vis.lod0Root.rotation.z = vis.bankAngle;

      if (actor.jetting) {
        if (vis.torso) vis.torso.rotation.x = -0.20;
        if (vis.leftLeg) vis.leftLeg.rotation.x = -0.32;
        if (vis.rightLeg) vis.rightLeg.rotation.x = -0.16;
        if (vis.leftArm) vis.leftArm.rotation.x = 0.28;
        if (vis.rightArm) vis.rightArm.rotation.x = 0.85;
      } else if (actor.skiing) {
        if (vis.torso) vis.torso.rotation.x = -0.28;
        if (vis.leftLeg) vis.leftLeg.rotation.x = 0.26;
        if (vis.rightLeg) vis.rightLeg.rotation.x = -0.22;
        if (vis.leftArm) vis.leftArm.rotation.x = -0.38;
        if (vis.rightArm) vis.rightArm.rotation.x = 0.88;
      } else if (actor.grounded && horizSpeed > 0.6) {
        vis.stridePhase += dt * Math.min(14, horizSpeed * 0.85);
        const swing = Math.sin(vis.stridePhase) * 0.58;
        if (vis.torso) vis.torso.rotation.x = -0.08;
        if (vis.leftLeg) vis.leftLeg.rotation.x = swing;
        if (vis.rightLeg) vis.rightLeg.rotation.x = -swing;
        if (vis.leftArm) vis.leftArm.rotation.x = -swing * 0.65;
        if (vis.rightArm) vis.rightArm.rotation.x = 0.84 + swing * 0.12;
      } else {
        if (vis.torso) vis.torso.rotation.x = actor.grounded ? 0 : -0.12;
        if (vis.leftLeg) vis.leftLeg.rotation.x = actor.grounded ? 0 : -0.20;
        if (vis.rightLeg) vis.rightLeg.rotation.x = actor.grounded ? 0 : 0.16;
        if (vis.leftArm) vis.leftArm.rotation.x = 0;
        if (vis.rightArm) vis.rightArm.rotation.x = 0.85;
      }

      if (vis.head) {
        vis.head.rotation.x = Math.max(-0.45, Math.min(0.45, actor.pitch * 0.65));
      }

      vis.flameL.visible = actor.jetting;
      vis.flameR.visible = actor.jetting;
      if (actor.jetting) {
        const flicker = 0.82 + Math.sin(t * 2.4 + i * 1.3) * 0.28;
        vis.flameL.scale.set(1, flicker, 1);
        vis.flameR.scale.set(1, 0.82 + Math.cos(t * 2.7 + i) * 0.28, 1);
      }

      vis.weapons.discus.visible = actor.weapon === 'discus';
      vis.weapons.chaingun.visible = actor.weapon === 'chaingun';
      vis.weapons.grenade.visible = actor.weapon === 'grenade';
    }
  }

  syncFlags(flags: Record<Team, FlagState>, dt = 1 / 60): void {
    const t = performance.now() * 0.0055;
    const teams: Team[] = ['crimson_talon', 'azure_spire'];

    for (let i = 0; i < teams.length; i++) {
      const team = teams[i];
      const f = flags[team];
      const vis = this.flagVisuals[team];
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

    for (let i = 0; i < this.radarDishes.length; i++) {
      this.radarDishes[i].rotation.y += dt * (0.55 + (i % 2) * 0.15);
    }
    for (let i = 0; i < this.repairEmitters.length; i++) {
      this.repairEmitters[i].rotation.y += dt * 1.15;
    }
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
    this.viewRecoil = Math.min(0.16, this.viewRecoil + amount);
    if (weapon === 'discus') {
      this.discSpinBoost = 14.0;
    } else if (weapon === 'grenade') {
      this.drumTargetAngle += Math.PI / 3;
    }
  }

  updateViewmodel(
    weapon: WeaponId,
    dt: number,
    speedMs: number,
    alive: boolean,
    chaingunSpin = 0
  ): void {
    if (weapon !== this.lastWeapon) {
      this.lastWeapon = weapon;
      this.weaponSwitchRaise = 1.0;
    }
    this.weaponSwitchRaise = Math.max(0, this.weaponSwitchRaise - dt * 5.2);

    this.viewmodelRoot.visible = alive && !this.showcaseCameraActive;
    this.viewRig.discus.visible = weapon === 'discus';
    this.viewRig.chaingun.visible = weapon === 'chaingun';
    this.viewRig.grenade.visible = weapon === 'grenade';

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

    this.viewRecoil = Math.max(0, this.viewRecoil - dt * 0.68);
    const sway = Math.min(0.018, speedMs * 0.00028);
    const t = performance.now() * 0.006;
    const raiseDrop = this.weaponSwitchRaise * this.weaponSwitchRaise * 0.16;

    this.viewmodelRoot.position.set(
      0.30 + Math.cos(t) * sway,
      -0.27 + Math.sin(t * 2) * sway * 0.55 - raiseDrop,
      -0.52 + this.viewRecoil
    );
    this.viewmodelRoot.rotation.set(this.viewRecoil * 0.65 - raiseDrop * 1.4, 0, 0);
  }

  updateCameraDynamics(
    speedMs: number,
    skiing: boolean,
    carveRight: number,
    dt: number
  ): number {
    if (this.showcaseCameraActive) return 0;

    const fovBoost = Math.max(0, Math.min(10, (speedMs - 22) * 0.18));
    const targetFov = this.baseFov + fovBoost;
    this.currentFov += (targetFov - this.currentFov) * Math.min(1, dt * 7);
    if (Math.abs(this.camera.fov - this.currentFov) > 0.02) {
      this.camera.fov = this.currentFov;
      this.camera.updateProjectionMatrix();
      this.csm.updateFrustums();
    }

    const maxRollRad = THREE.MathUtils.degToRad(2.2);
    const speedWeight = Math.min(1, speedMs / 35);
    const targetRoll = skiing ? -carveRight * maxRollRad * speedWeight : 0;
    this.currentRoll += (targetRoll - this.currentRoll) * Math.min(1, dt * 8);
    return this.currentRoll;
  }

  syncProjectiles(projectiles: ProjectileState[]): void {
    let discIdx = 0;
    let cgIdx = 0;
    let glIdx = 0;

    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.active) continue;

      if (p.weapon === 'discus' && discIdx < this.discusPool.length) {
        const m = this.discusPool[discIdx++];
        m.visible = true;
        m.position.set(p.pos.x, p.pos.y, p.pos.z);
        m.rotation.y += 0.42;
      } else if (p.weapon === 'chaingun' && cgIdx < this.chaingunPool.length) {
        const m = this.chaingunPool[cgIdx++];
        m.visible = true;
        m.position.set(p.pos.x, p.pos.y, p.pos.z);
        this.tmpDir.set(p.pos.x + p.vel.x, p.pos.y + p.vel.y, p.pos.z + p.vel.z);
        m.lookAt(this.tmpDir);
      } else if (p.weapon === 'grenade' && glIdx < this.grenadePool.length) {
        const m = this.grenadePool[glIdx++];
        m.visible = true;
        m.position.set(p.pos.x, p.pos.y, p.pos.z);
        m.rotation.x += 0.16;
        m.rotation.z += 0.12;
      }
    }

    for (let i = discIdx; i < this.discusPool.length; i++) this.discusPool[i].visible = false;
    for (let i = cgIdx; i < this.chaingunPool.length; i++) this.chaingunPool[i].visible = false;
    for (let i = glIdx; i < this.grenadePool.length; i++) this.grenadePool[i].visible = false;
  }

  spawnExplosion(pos: Vec3, radius: number, weapon: WeaponId): void {
    const hdrColor =
      weapon === 'discus'
        ? { r: 0.55, g: 2.3, b: 2.8, hex: 0x52f2ff }
        : weapon === 'grenade'
          ? { r: 2.8, g: 1.25, b: 0.25, hex: 0xff8a2b }
          : { r: 2.4, g: 1.9, b: 0.7, hex: 0xffe478 };

    if (radius > 0) {
      for (let i = 0; i < this.explosionPool.length; i++) {
        const slot = this.explosionPool[i];
        if (!slot.active) {
          slot.active = true;
          slot.age = 0;
          slot.maxAge = weapon === 'grenade' ? 0.46 : 0.34;
          slot.maxScale = Math.max(2.4, radius * 0.72);
          slot.coreMat.color.setRGB(hdrColor.r, hdrColor.g, hdrColor.b);
          slot.coreMat.opacity = 0.88;
          slot.coreMesh.position.set(pos.x, pos.y, pos.z);
          slot.coreMesh.scale.setScalar(0.5);
          slot.coreMesh.visible = true;

          slot.ringMat.color.setRGB(
            hdrColor.r * 1.1,
            hdrColor.g * 1.1,
            hdrColor.b * 1.1
          );
          slot.ringMat.opacity = 0.92;
          slot.ringMesh.position.set(pos.x, pos.y + 0.15, pos.z);
          slot.ringMesh.scale.setScalar(0.6);
          slot.ringMesh.visible = true;
          break;
        }
      }

      for (let i = 0; i < this.explosionLights.length; i++) {
        const l = this.explosionLights[i];
        if (!l.active) {
          l.active = true;
          l.age = 0;
          l.maxAge = weapon === 'grenade' ? 0.42 : 0.30;
          l.peakIntensity = weapon === 'grenade' ? 45 : 36;
          l.light.color.setHex(hdrColor.hex);
          l.light.intensity = l.peakIntensity;
          l.light.position.set(pos.x, pos.y + 0.8, pos.z);
          l.light.visible = true;
          break;
        }
      }
    }

    const sparkCount = radius > 0 ? 16 : 4;
    let spawned = 0;
    for (let i = 0; i < this.particlePool.length && spawned < sparkCount; i++) {
      const p = this.particlePool[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      const isSmoke = radius > 0 && spawned >= sparkCount - 4;
      p.maxAge = isSmoke ? 0.65 + Math.random() * 0.35 : 0.25 + Math.random() * 0.35;
      p.gravityScale = isSmoke ? -0.18 : 1.0;
      p.baseScale = isSmoke ? 2.2 : 0.75 + Math.random() * 0.8;
      p.mesh.position.set(pos.x, pos.y, pos.z);
      p.mesh.scale.setScalar(p.baseScale);
      const speed = isSmoke ? 3 + Math.random() * 4 : 8 + Math.random() * 18;
      const theta = Math.random() * Math.PI * 2;
      const elev = Math.random() * 1.1 - 0.1;
      p.vel.set(
        Math.cos(theta) * speed,
        Math.sin(elev) * speed + 4,
        Math.sin(theta) * speed
      );
      if (isSmoke) {
        p.mat.color.setHex(0x6e7884);
        p.mat.opacity = 0.55;
      } else {
        p.mat.color.setRGB(hdrColor.r, hdrColor.g, hdrColor.b);
        p.mat.opacity = 0.92;
      }
      p.mesh.visible = true;
      spawned++;
    }
  }

  spawnTrailParticle(pos: Vec3, colorHex: number): void {
    for (let i = 0; i < this.particlePool.length; i++) {
      const p = this.particlePool[i];
      if (p.active) continue;
      p.active = true;
      p.age = 0;
      p.maxAge = 0.22;
      p.gravityScale = 0.05;
      p.baseScale = 0.72;
      p.mesh.position.set(pos.x, pos.y, pos.z);
      p.mesh.scale.setScalar(0.72);
      p.vel.set(
        (Math.random() - 0.5) * 1.5,
        (Math.random() - 0.5) * 1.5,
        (Math.random() - 0.5) * 1.5
      );
      p.mat.color.setHex(colorHex).multiplyScalar(1.6);
      p.mat.opacity = 0.7;
      p.mesh.visible = true;
      return;
    }
  }

  updateVfx(dt: number): void {
    for (let i = 0; i < this.explosionPool.length; i++) {
      const e = this.explosionPool[i];
      if (!e.active) continue;
      e.age += dt;
      if (e.age >= e.maxAge) {
        e.active = false;
        e.coreMesh.visible = false;
        e.ringMesh.visible = false;
        continue;
      }
      const t = e.age / e.maxAge;
      const easeOut = 1 - (1 - t) * (1 - t);
      e.coreMesh.scale.setScalar(0.5 + (e.maxScale - 0.5) * easeOut);
      e.coreMat.opacity = (1 - t) * 0.82;

      e.ringMesh.scale.setScalar(0.6 + e.maxScale * 1.45 * easeOut);
      e.ringMat.opacity = (1 - t) * (1 - t) * 0.88;
    }

    for (let i = 0; i < this.explosionLights.length; i++) {
      const l = this.explosionLights[i];
      if (!l.active) continue;
      l.age += dt;
      if (l.age >= l.maxAge) {
        l.active = false;
        l.light.intensity = 0;
        l.light.visible = false;
        continue;
      }
      const t = l.age / l.maxAge;
      l.light.intensity = l.peakIntensity * (1 - t) * (1 - t);
    }

    for (let i = 0; i < this.particlePool.length; i++) {
      const p = this.particlePool[i];
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.maxAge) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 15 * p.gravityScale * dt;
      p.mesh.position.x += p.vel.x * dt;
      p.mesh.position.y += p.vel.y * dt;
      p.mesh.position.z += p.vel.z * dt;
      const life = 1 - p.age / p.maxAge;
      p.mat.opacity = life * (p.gravityScale < 0 ? 0.5 : 0.9);
      if (p.gravityScale < 0) {
        p.mesh.scale.setScalar(p.baseScale * (1 + (1 - life) * 1.4));
      }
    }
  }

  resize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    this.n8aoPass.setSize(w, h);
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
    this.csm.update();
    this.composer.render();
  }

  dispose(): void {
    delete window.__STARCREST_DEBUG__;

    this.csm.remove();
    this.csm.dispose();
    this.terrainMaterialBundle.dispose();
    this.glowSpriteTex.dispose();

    if (this.envRT) {
      this.envRT.dispose();
      this.envRT = null;
    }
    this.pmremGenerator.dispose();
    this.n8aoPass.dispose();
    this.bloomEffect.dispose();
    this.toneMappingEffect.dispose();
    this.effectPass.dispose();
    this.composer.dispose();

    for (let i = 0; i < this.extraDisposables.length; i++) {
      this.extraDisposables[i].dispose();
    }

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    this.scene.traverse((obj) => {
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

    disposeGameAssets(this.assets);
    this.renderer.dispose();
  }
}
