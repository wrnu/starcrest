import * as THREE from 'three';
import { BASE_GEOMETRY, BASES, createBaseColliders, MAP } from './config';
import { getHeight, getNormal } from './terrain';
import type {
  ActorState,
  FlagState,
  ProjectileState,
  Team,
  Vec3,
  WeaponId,
  WorldColliders,
} from './types';

function createTerrainGridTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 600; i++) {
      const gx = (i * 73) % size;
      const gy = (i * 137) % size;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.03)' : 'rgba(255,255,255,0.04)';
      ctx.fillRect(gx, gy, 3, 3);
    }

    ctx.strokeStyle = 'rgba(20, 45, 50, 0.14)';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(20, 45, 50, 0.06)';
    ctx.lineWidth = 1;
    const step = size / 4;
    for (let i = step; i < size; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0);
      ctx.lineTo(i, size);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i);
      ctx.lineTo(size, i);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(70, 70);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createSkyDome(): THREE.Mesh {
  const geo = new THREE.SphereGeometry(900, 32, 20);
  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const zenith = new THREE.Color(0x0b1f3a);
  const mid = new THREE.Color(0x2d6b94);
  const horizon = new THREE.Color(0xc8dce6);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) / 900;
    const t = Math.max(0, Math.min(1, y));
    if (t < 0.25) {
      tmp.lerpColors(horizon, mid, t / 0.25);
    } else {
      tmp.lerpColors(mid, zenith, (t - 0.25) / 0.75);
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  return new THREE.Mesh(geo, mat);
}

function createTerrainMesh(): THREE.Mesh {
  const segs = MAP.TERRAIN_SEGMENTS;
  const geo = new THREE.PlaneGeometry(MAP.SIZE, MAP.SIZE, segs, segs);
  geo.rotateX(-Math.PI / 2);

  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);

  const valleyColor = new THREE.Color(0x3a6b4c);
  const grassColor = new THREE.Color(0x558458);
  const rockColor = new THREE.Color(0x636c70);
  const snowColor = new THREE.Color(0xdbe8ef);
  const plateauColor = new THREE.Color(0x4b5c63);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const y = getHeight(x, z);
    pos.setY(i, y);

    const n = getNormal(x, z);
    const steepness = 1 - n.y;
    const nearBase =
      Math.min(Math.hypot(x, z - MAP.BASE_Z), Math.hypot(x, z + MAP.BASE_Z)) <
      MAP.BASE_FLAT_RADIUS + 4;

    if (nearBase) {
      tmp.copy(plateauColor);
    } else if (y > 23) {
      tmp.lerpColors(rockColor, snowColor, Math.min(1, (y - 23) / 14));
    } else if (steepness > 0.14) {
      tmp.lerpColors(grassColor, rockColor, Math.min(1, (steepness - 0.14) / 0.22));
    } else {
      const hBlend = Math.max(0, Math.min(1, (y + 12) / 30));
      tmp.lerpColors(valleyColor, grassColor, hBlend);
    }

    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    map: createTerrainGridTexture(),
    roughness: 0.88,
    metalness: 0.05,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  return mesh;
}

interface ExplosionSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  maxScale: number;
}

interface ParticleSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  maxAge: number;
  vel: THREE.Vector3;
}

interface ActorVisual {
  group: THREE.Group;
  jetFlame: THREE.Mesh;
}

interface FlagVisual {
  group: THREE.Group;
  cloth: THREE.Mesh;
}

export class GameWorld {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly colliders: WorldColliders;

  // First-person weapon viewmodel
  private readonly viewmodelRoot = new THREE.Group();
  private readonly viewmodels: Record<WeaponId, THREE.Group>;
  private viewRecoil = 0;

  // Actor & flag visuals
  private readonly actorVisuals = new Map<string, ActorVisual>();
  private readonly flagVisuals: Record<Team, FlagVisual>;
  private readonly repairRings: THREE.Mesh[] = [];

  // Pooled projectiles (zero allocations in hot loop)
  private readonly discusPool: THREE.Mesh[] = [];
  private readonly chaingunPool: THREE.Mesh[] = [];
  private readonly grenadePool: THREE.Mesh[] = [];

  // Pooled explosions & sparks
  private readonly explosionPool: ExplosionSlot[] = [];
  private readonly particlePool: ParticleSlot[] = [];

  // Reusable scratch vectors
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);
  private readonly tmpProj = new THREE.Vector3();

  constructor(canvas: HTMLCanvasElement) {
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x9ab8c8, 0.00145);
    this.colliders = createBaseColliders();

    this.camera = new THREE.PerspectiveCamera(
      90,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.12,
      1400
    );

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene.add(createSkyDome());

    const hemi = new THREE.HemisphereLight(0xd2eeff, 0x3b4d3f, 0.9);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4df, 1.35);
    sun.position.set(160, 260, 110);
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x7acbff, 0.35);
    rim.position.set(-180, 120, -140);
    this.scene.add(rim);

    this.scene.add(createTerrainMesh());

    // Build symmetrical Crimson Talon & Azure Spire CTF bases
    this.buildBase('crimson_talon');
    this.buildBase('azure_spire');

    // Build CTF flags
    this.flagVisuals = {
      crimson_talon: this.createFlagVisual('crimson_talon'),
      azure_spire: this.createFlagVisual('azure_spire'),
    };

    // First-person weapon viewmodel attached to camera
    this.viewmodels = this.buildWeaponViewmodels();
    this.viewmodelRoot.position.set(0.32, -0.28, -0.58);
    this.camera.add(this.viewmodelRoot);
    this.scene.add(this.camera);

    this.initPools();
  }

  private buildBase(team: Team): void {
    const cfg = BASES[team];
    const cx = cfg.center.x;
    const baseY = cfg.center.y;
    const cz = cfg.center.z;

    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x38434a,
      roughness: 0.72,
      metalness: 0.25,
    });
    const armorMat = new THREE.MeshStandardMaterial({
      color: 0x263138,
      roughness: 0.5,
      metalness: 0.55,
    });
    const teamMat = new THREE.MeshStandardMaterial({
      color: cfg.colorHex,
      emissive: cfg.colorHex,
      emissiveIntensity: 0.22,
      roughness: 0.4,
      metalness: 0.35,
    });
    const glowMat = new THREE.MeshBasicMaterial({ color: cfg.accentHex });

    // Central Flag Stand Platform
    const platW = BASE_GEOMETRY.PLATFORM_WIDTH;
    const platH = BASE_GEOMETRY.PLATFORM_HEIGHT;
    const platD = BASE_GEOMETRY.PLATFORM_DEPTH;
    const platMesh = new THREE.Mesh(new THREE.BoxGeometry(platW, platH, platD), concreteMat);
    platMesh.position.set(cx, baseY + platH / 2, cz);
    this.scene.add(platMesh);

    // Glowing trim band around flag stand
    const trim = new THREE.Mesh(new THREE.BoxGeometry(platW + 0.3, 0.35, platD + 0.3), glowMat);
    trim.position.set(cx, baseY + platH - 0.15, cz);
    this.scene.add(trim);

    // Flag pedestal ring
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.8, 0.3, 16), teamMat);
    ped.position.set(cx, baseY + platH + 0.15, cz);
    this.scene.add(ped);

    // Two wide symmetrical ski ramps (North & South of the flag stand)
    const rampLen = BASE_GEOMETRY.RAMP_LENGTH;
    const rampW = BASE_GEOMETRY.RAMP_WIDTH;
    const rampAngle = Math.atan2(platH, rampLen);
    const rampHyp = Math.hypot(platH, rampLen);

    const northRampMesh = new THREE.Mesh(new THREE.BoxGeometry(rampW, 0.45, rampHyp), armorMat);
    northRampMesh.position.set(cx, baseY + platH / 2 - 0.1, cz - platD / 2 - rampLen / 2);
    northRampMesh.rotation.x = -rampAngle;
    this.scene.add(northRampMesh);

    const southRampMesh = new THREE.Mesh(new THREE.BoxGeometry(rampW, 0.45, rampHyp), armorMat);
    southRampMesh.position.set(cx, baseY + platH / 2 - 0.1, cz + platD / 2 + rampLen / 2);
    southRampMesh.rotation.x = rampAngle;
    this.scene.add(southRampMesh);

    // Twin flanking Watch Towers
    const towerOffsets = [-BASE_GEOMETRY.TOWER_OFFSET_X, BASE_GEOMETRY.TOWER_OFFSET_X];
    const towerSize = BASE_GEOMETRY.TOWER_SIZE;
    const towerH = BASE_GEOMETRY.TOWER_HEIGHT;
    for (let i = 0; i < towerOffsets.length; i++) {
      const tx = cx + towerOffsets[i];
      const tz = cz;
      const tower = new THREE.Mesh(
        new THREE.BoxGeometry(towerSize, towerH, towerSize),
        armorMat
      );
      tower.position.set(tx, baseY + towerH / 2, tz);
      this.scene.add(tower);

      const collar = new THREE.Mesh(
        new THREE.BoxGeometry(towerSize + 0.5, 1.4, towerSize + 0.5),
        teamMat
      );
      collar.position.set(tx, baseY + towerH - 1.2, tz);
      this.scene.add(collar);

      const spire = new THREE.Mesh(new THREE.ConeGeometry(1.6, 7, 6), teamMat);
      spire.position.set(tx, baseY + towerH + 3.5, tz);
      this.scene.add(spire);
    }

    // Central translucent vertical Base Beacon Beam
    const beamMat = new THREE.MeshBasicMaterial({
      color: cfg.accentHex,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.8, 120, 12, 1, true), beamMat);
    beam.position.set(cx, baseY + 64, cz);
    this.scene.add(beam);

    // Repair / Inventory Pad
    const padPos = cfg.repairPad;
    const padBase = new THREE.Mesh(new THREE.CylinderGeometry(4.0, 4.4, 0.5, 20), armorMat);
    padBase.position.set(padPos.x, baseY + 0.25, padPos.z);
    this.scene.add(padBase);

    const padGlow = new THREE.Mesh(
      new THREE.RingGeometry(2.6, 3.6, 24),
      new THREE.MeshBasicMaterial({
        color: 0x45ff9a,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85,
      })
    );
    padGlow.rotation.x = -Math.PI / 2;
    padGlow.position.set(padPos.x, baseY + 0.55, padPos.z);
    this.scene.add(padGlow);
    this.repairRings.push(padGlow);
  }

  private createFlagVisual(team: Team): FlagVisual {
    const cfg = BASES[team];
    const group = new THREE.Group();

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.08, 0.08, 4.4, 8),
      new THREE.MeshStandardMaterial({ color: 0xe6f2f8, metalness: 0.8, roughness: 0.2 })
    );
    pole.position.y = 2.2;
    group.add(pole);

    const orb = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 10, 10),
      new THREE.MeshBasicMaterial({ color: cfg.accentHex })
    );
    orb.position.y = 4.45;
    group.add(orb);

    const cloth = new THREE.Mesh(
      new THREE.BoxGeometry(2.1, 1.15, 0.08),
      new THREE.MeshStandardMaterial({
        color: cfg.colorHex,
        emissive: cfg.colorHex,
        emissiveIntensity: 0.45,
        roughness: 0.4,
      })
    );
    cloth.position.set(1.1, 3.65, 0);
    group.add(cloth);

    this.scene.add(group);
    return { group, cloth };
  }

  private createActorVisual(actor: ActorState): ActorVisual {
    const cfg = BASES[actor.team];
    const group = new THREE.Group();

    const armorMat = new THREE.MeshStandardMaterial({
      color: cfg.colorHex,
      emissive: cfg.colorHex,
      emissiveIntensity: 0.16,
      roughness: 0.45,
      metalness: 0.45,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x1f282e,
      roughness: 0.6,
      metalness: 0.5,
    });
    const visorMat = new THREE.MeshBasicMaterial({ color: cfg.accentHex });

    // Legs
    const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.9, 0.34), darkMat);
    leftLeg.position.set(-0.22, 0.45, 0);
    const rightLeg = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.9, 0.34), darkMat);
    rightLeg.position.set(0.22, 0.45, 0);

    // Torso & armored pauldrons
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.85, 0.5), armorMat);
    torso.position.set(0, 1.28, 0);

    const shoulders = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.28, 0.56), armorMat);
    shoulders.position.set(0, 1.56, 0);

    // Helmet + glowing visor facing -Z
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.44), armorMat);
    head.position.set(0, 1.92, 0);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.14, 0.08), visorMat);
    visor.position.set(0, 1.93, -0.22);

    // Jetpack pack + thruster flame
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.62, 0.28), darkMat);
    pack.position.set(0, 1.32, 0.36);

    const jetFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.24, 1.1, 8),
      new THREE.MeshBasicMaterial({ color: 0x62f4ff, transparent: true, opacity: 0.88 })
    );
    jetFlame.rotation.x = Math.PI;
    jetFlame.position.set(0, 0.58, 0.38);
    jetFlame.visible = false;

    // Weapon silhouette
    const gun = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.72), darkMat);
    gun.position.set(0.46, 1.35, -0.35);

    group.add(leftLeg, rightLeg, torso, shoulders, head, visor, pack, jetFlame, gun);
    this.scene.add(group);
    return { group, jetFlame };
  }

  private buildWeaponViewmodels(): Record<WeaponId, THREE.Group> {
    const darkMetal = new THREE.MeshStandardMaterial({
      color: 0x2c363e,
      roughness: 0.45,
      metalness: 0.72,
    });
    const trimMetal = new THREE.MeshStandardMaterial({
      color: 0x5c6f7c,
      roughness: 0.35,
      metalness: 0.8,
    });
    const cyanGlow = new THREE.MeshBasicMaterial({ color: 0x52f2ff });
    const amberGlow = new THREE.MeshBasicMaterial({ color: 0xffb338 });

    const discus = new THREE.Group();
    const discBody = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.62), darkMetal);
    const discLeftRail = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.05, 0.52), trimMetal);
    discLeftRail.position.set(-0.07, 0.04, -0.18);
    const discRightRail = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.05, 0.52), trimMetal);
    discRightRail.position.set(0.07, 0.04, -0.18);
    const discCore = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.018, 16), cyanGlow);
    discCore.position.set(0, 0.04, -0.22);
    discus.add(discBody, discLeftRail, discRightRail, discCore);

    const chaingun = new THREE.Group();
    const cgBody = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.44), darkMetal);
    const cgBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.58, 10), trimMetal);
    cgBarrel.rotation.x = Math.PI / 2;
    cgBarrel.position.set(0, 0.01, -0.34);
    const cgBand = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.062, 0.06, 10), amberGlow);
    cgBand.rotation.x = Math.PI / 2;
    cgBand.position.set(0, 0.01, -0.45);
    chaingun.add(cgBody, cgBarrel, cgBand);

    const grenade = new THREE.Group();
    const glBody = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.15, 0.4), darkMetal);
    const glTube = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.07, 0.5, 12), trimMetal);
    glTube.rotation.x = Math.PI / 2;
    glTube.position.set(0, 0.03, -0.26);
    const glRing = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.012, 8, 16), amberGlow);
    glRing.position.set(0, 0.03, -0.48);
    grenade.add(glBody, glTube, glRing);

    this.viewmodelRoot.add(discus, chaingun, grenade);
    chaingun.visible = false;
    grenade.visible = false;

    return { discus, chaingun, grenade };
  }

  private initPools(): void {
    const discGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.1, 14);
    const discMat = new THREE.MeshBasicMaterial({ color: 0x52f2ff });
    for (let i = 0; i < 64; i++) {
      const m = new THREE.Mesh(discGeo, discMat);
      m.visible = false;
      this.scene.add(m);
      this.discusPool.push(m);
    }

    const boltGeo = new THREE.BoxGeometry(0.08, 0.08, 1.4);
    const boltMat = new THREE.MeshBasicMaterial({ color: 0xffe478 });
    for (let i = 0; i < 120; i++) {
      const m = new THREE.Mesh(boltGeo, boltMat);
      m.visible = false;
      this.scene.add(m);
      this.chaingunPool.push(m);
    }

    const grenGeo = new THREE.SphereGeometry(0.26, 10, 10);
    const grenMat = new THREE.MeshBasicMaterial({ color: 0xff8c2b });
    for (let i = 0; i < 40; i++) {
      const m = new THREE.Mesh(grenGeo, grenMat);
      m.visible = false;
      this.scene.add(m);
      this.grenadePool.push(m);
    }

    const expGeo = new THREE.SphereGeometry(1, 14, 10);
    for (let i = 0; i < 32; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x62f4ff,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(expGeo, mat);
      mesh.visible = false;
      this.scene.add(mesh);
      this.explosionPool.push({
        mesh,
        mat,
        active: false,
        age: 0,
        maxAge: 0.35,
        maxScale: 7,
      });
    }

    const partGeo = new THREE.BoxGeometry(0.24, 0.24, 0.24);
    for (let i = 0; i < 200; i++) {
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
      });
    }
  }

  syncActors(actors: ActorState[]): void {
    const t = performance.now() * 0.02;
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
      vis.jetFlame.visible = actor.jetting;
      if (actor.jetting) {
        vis.jetFlame.scale.set(1, 0.85 + Math.sin(t + i) * 0.3, 1);
      }
    }
  }

  syncFlags(flags: Record<Team, FlagState>): void {
    const t = performance.now() * 0.006;
    const teams: Team[] = ['crimson_talon', 'azure_spire'];
    for (let i = 0; i < teams.length; i++) {
      const team = teams[i];
      const f = flags[team];
      const vis = this.flagVisuals[team];
      vis.group.position.set(f.pos.x, f.pos.y, f.pos.z);
      vis.cloth.rotation.y = Math.sin(t + i * 2) * 0.22;
    }

    // Pulse repair pad rings subtly
    for (let i = 0; i < this.repairRings.length; i++) {
      const s = 1 + Math.sin(t * 0.8 + i) * 0.06;
      this.repairRings[i].scale.set(s, s, 1);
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

  triggerWeaponRecoil(amount = 0.09): void {
    this.viewRecoil = Math.min(0.16, this.viewRecoil + amount);
  }

  updateViewmodel(weapon: WeaponId, dt: number, speedMs: number, alive: boolean): void {
    this.viewmodelRoot.visible = alive;
    this.viewmodels.discus.visible = weapon === 'discus';
    this.viewmodels.chaingun.visible = weapon === 'chaingun';
    this.viewmodels.grenade.visible = weapon === 'grenade';

    this.viewRecoil = Math.max(0, this.viewRecoil - dt * 0.65);
    const sway = Math.min(0.018, speedMs * 0.00025);
    const t = performance.now() * 0.006;
    this.viewmodelRoot.position.set(
      0.32 + Math.cos(t) * sway,
      -0.28 + Math.sin(t * 2) * sway * 0.6,
      -0.58 + this.viewRecoil
    );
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
        m.rotation.y += 0.35;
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
      }
    }

    for (let i = discIdx; i < this.discusPool.length; i++) this.discusPool[i].visible = false;
    for (let i = cgIdx; i < this.chaingunPool.length; i++) this.chaingunPool[i].visible = false;
    for (let i = glIdx; i < this.grenadePool.length; i++) this.grenadePool[i].visible = false;
  }

  spawnExplosion(pos: Vec3, radius: number, weapon: WeaponId): void {
    const color =
      weapon === 'discus' ? 0x52f2ff : weapon === 'grenade' ? 0xff8a2b : 0xffe478;

    if (radius > 0) {
      for (let i = 0; i < this.explosionPool.length; i++) {
        const slot = this.explosionPool[i];
        if (!slot.active) {
          slot.active = true;
          slot.age = 0;
          slot.maxAge = weapon === 'grenade' ? 0.42 : 0.32;
          slot.maxScale = Math.max(2.2, radius * 0.72);
          slot.mat.color.setHex(color);
          slot.mat.opacity = 0.82;
          slot.mesh.position.set(pos.x, pos.y, pos.z);
          slot.mesh.scale.setScalar(0.5);
          slot.mesh.visible = true;
          break;
        }
      }
    }

    const sparkCount = radius > 0 ? 12 : 4;
    let spawned = 0;
    for (let i = 0; i < this.particlePool.length && spawned < sparkCount; i++) {
      const p = this.particlePool[i];
      if (!p.active) {
        p.active = true;
        p.age = 0;
        p.maxAge = 0.28 + Math.random() * 0.28;
        p.mat.color.setHex(color);
        p.mat.opacity = 0.95;
        p.mesh.position.set(pos.x, pos.y, pos.z);
        const speed = (radius > 0 ? 14 : 6) + Math.random() * 14;
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.random() * Math.PI * 0.75;
        p.vel.set(
          Math.cos(theta) * Math.sin(phi) * speed,
          Math.cos(phi) * speed + 4,
          Math.sin(theta) * Math.sin(phi) * speed
        );
        p.mesh.scale.setScalar(radius > 0 ? 1.3 : 0.7);
        p.mesh.visible = true;
        spawned++;
      }
    }
  }

  spawnTrailParticle(pos: Vec3, colorHex: number): void {
    for (let i = 0; i < this.particlePool.length; i++) {
      const p = this.particlePool[i];
      if (!p.active) {
        p.active = true;
        p.age = 0;
        p.maxAge = 0.22;
        p.mat.color.setHex(colorHex);
        p.mat.opacity = 0.65;
        p.mesh.position.set(pos.x, pos.y, pos.z);
        p.vel.copy(this.tmpUp).multiplyScalar(1.2);
        p.mesh.scale.setScalar(0.65);
        p.mesh.visible = true;
        return;
      }
    }
  }

  updateVfx(dt: number): void {
    for (let i = 0; i < this.explosionPool.length; i++) {
      const e = this.explosionPool[i];
      if (!e.active) continue;
      e.age += dt;
      if (e.age >= e.maxAge) {
        e.active = false;
        e.mesh.visible = false;
        continue;
      }
      const t = e.age / e.maxAge;
      const scale = 0.5 + (e.maxScale - 0.5) * (1 - (1 - t) * (1 - t));
      e.mesh.scale.setScalar(scale);
      e.mat.opacity = (1 - t) * 0.78;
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
      p.vel.y -= 15 * dt;
      p.mesh.position.x += p.vel.x * dt;
      p.mesh.position.y += p.vel.y * dt;
      p.mesh.position.z += p.vel.z * dt;
      p.mat.opacity = 1 - p.age / p.maxAge;
    }
  }

  resize(): void {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  setFov(fov: number): void {
    this.camera.fov = fov;
    this.camera.updateProjectionMatrix();
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    this.renderer.dispose();
  }
}
