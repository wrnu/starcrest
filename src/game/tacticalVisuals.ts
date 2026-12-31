import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ModelKey, PbrKtx2Set, SharedEnvTextures } from './assets';
import type {
  BeaconState,
  DeployableState,
  DroppedPackState,
  MineState,
  PaintedTargetState,
  Team,
} from './types';

const TEAMS_LIST: readonly Team[] = ['crimson_talon', 'azure_spire'];
const CHASSIS_ONLINE_HEX = 0xffffff;
const CHASSIS_OFFLINE_HEX = 0x5a606a;

interface LayeredInstancedPool {
  chassis: THREE.InstancedMesh | null;
  accent: THREE.InstancedMesh | null;
}

interface BuildLayerOptions {
  accentEmissiveHex?: number;
  accentEmissiveIntensity?: number;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(nonIndexed, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  for (let i = 0; i < nonIndexed.length; i++) {
    if (nonIndexed[i] !== parts[i]) nonIndexed[i].dispose();
  }
  return merged ?? new THREE.BoxGeometry(0.5, 0.5, 0.5);
}

/**
 * Dequantizes KHR_mesh_quantization Int16/Uint16 attributes to Float32Array BEFORE
 * applying node-local transforms so merged InstancedMesh buffers never overflow [-1, 1].
 */
function normalizeGeoRangeForInstancing(
  sourceGeo: THREE.BufferGeometry,
  relMatrix: THREE.Matrix4,
  start?: number,
  count?: number
): THREE.BufferGeometry | null {
  const srcPos = sourceGeo.getAttribute('position');
  if (!srcPos) return null;

  const idxAttr = sourceGeo.index;
  const totalVerts = idxAttr ? idxAttr.count : srcPos.count;
  const sliceStart = Math.max(0, start ?? 0);
  const sliceCount = Math.min(totalVerts - sliceStart, count ?? totalVerts);
  if (sliceCount <= 0) return null;

  const srcNorm = sourceGeo.getAttribute('normal');
  const srcUv = sourceGeo.getAttribute('uv');

  const posOut = new Float32Array(sliceCount * 3);
  const normOut = srcNorm ? new Float32Array(sliceCount * 3) : null;
  const uvOut = new Float32Array(sliceCount * 2);

  for (let i = 0; i < sliceCount; i++) {
    const vi = idxAttr ? idxAttr.getX(sliceStart + i) : sliceStart + i;
    posOut[i * 3] = srcPos.getX(vi);
    posOut[i * 3 + 1] = srcPos.getY(vi);
    posOut[i * 3 + 2] = srcPos.getZ(vi);
    if (normOut && srcNorm) {
      normOut[i * 3] = srcNorm.getX(vi);
      normOut[i * 3 + 1] = srcNorm.getY(vi);
      normOut[i * 3 + 2] = srcNorm.getZ(vi);
    }
    if (srcUv) {
      uvOut[i * 2] = srcUv.getX(vi);
      uvOut[i * 2 + 1] = srcUv.getY(vi);
    }
  }

  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', new THREE.BufferAttribute(posOut, 3));
  if (normOut) {
    clean.setAttribute('normal', new THREE.BufferAttribute(normOut, 3));
  }
  clean.setAttribute('uv', new THREE.BufferAttribute(uvOut, 2));

  clean.applyMatrix4(relMatrix);
  if (!normOut) {
    clean.computeVertexNormals();
  }
  clean.computeBoundingBox();
  clean.computeBoundingSphere();
  return clean;
}

function attachSharedDetailMaps(
  mat: THREE.MeshStandardMaterial,
  set: PbrKtx2Set | undefined,
  normalScale = 0.75,
  aoIntensity = 0.85
): void {
  if (!set) return;
  if (set.normal) {
    mat.normalMap = set.normal;
    mat.normalScale.set(normalScale, normalScale);
  }
  if (set.orm) {
    mat.aoMap = set.orm;
    mat.aoMapIntensity = aoIntensity;
    mat.roughnessMap = set.orm;
    mat.metalnessMap = set.orm;
  }
  mat.needsUpdate = true;
}

function isAccentMaterial(mat: THREE.Material | undefined): boolean {
  const lower = (mat?.name || '').toLowerCase();
  return lower.includes('accent') || lower.includes('glow');
}

/**
 * Pooled/Instanced renderer for v19.4 KTX2+Meshopt PBR tactical world objects (Mines,
 * Beacons, Deployable Turrets, Remote Inv Stations, Pulse Sensors, Ammo Crates,
 * Death Drops, and Targeting Laser Painted Rings).
 *
 * Uses two-layer GPU instancing (`Chassis` + `TeamAccent`) so metallic chassis PBR stays
 * crisp while faction/status accents pop unmistakably.
 * 0 DC for any empty pool; zero per-frame allocations inside sync().
 */
export class TacticalObjectsRenderer {
  readonly group = new THREE.Group();

  private readonly minePool: LayeredInstancedPool;
  private readonly beaconPool: LayeredInstancedPool;
  private readonly deployTurretBasePool: LayeredInstancedPool;
  private readonly deployTurretHeadPool: LayeredInstancedPool;
  private readonly deployInvPool: LayeredInstancedPool;
  private readonly deploySensorPool: LayeredInstancedPool;
  private readonly dropCratePool: LayeredInstancedPool;
  private readonly paintedRingInst: THREE.InstancedMesh;

  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpCol = new THREE.Color();
  private readonly tmpChassisCol = new THREE.Color();
  private animTime = 0;

  constructor(
    scene: THREE.Scene,
    sharedTextures?: SharedEnvTextures,
    models?: Partial<Record<ModelKey, THREE.Group>>
  ) {
    this.group.name = 'TacticalObjects';
    const steelMaps = sharedTextures?.mechSteel;
    const trimMaps = sharedTextures?.baseTrim;

    // 1. Mine
    this.minePool = this.buildInstancedLayersFromModel(
      models?.tactical_mine,
      null,
      24,
      () => {
        const mineParts: THREE.BufferGeometry[] = [];
        const mineLower = new THREE.CylinderGeometry(0.46, 0.50, 0.09, 8);
        mineLower.translate(0, 0.045, 0);
        const mineBevel = new THREE.CylinderGeometry(0.36, 0.46, 0.08, 8);
        mineBevel.translate(0, 0.13, 0);
        const mineRing = new THREE.TorusGeometry(0.26, 0.032, 6, 12);
        mineRing.rotateX(Math.PI * 0.5);
        mineRing.translate(0, 0.175, 0);
        const mineCap = new THREE.CylinderGeometry(0.16, 0.21, 0.075, 8);
        mineCap.translate(0, 0.205, 0);
        mineParts.push(mineLower, mineBevel, mineRing, mineCap);
        for (let i = 0; i < 4; i++) {
          const a = (i * Math.PI) / 2 + Math.PI / 4;
          const stud = new THREE.BoxGeometry(0.08, 0.06, 0.08);
          stud.rotateY(a);
          stud.translate(Math.cos(a) * 0.37, 0.145, Math.sin(a) * 0.37);
          mineParts.push(stud);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.42,
          metalness: 0.82,
          emissive: 0x301418,
          emissiveIntensity: 0.48,
        });
        attachSharedDetailMaps(mat, steelMaps, 0.85);
        return { geo: mergeParts(mineParts), mat };
      },
      { accentEmissiveHex: 0x1e161c, accentEmissiveIntensity: 0.55 }
    );

    // 2. Beacon
    this.beaconPool = this.buildInstancedLayersFromModel(
      models?.tactical_beacon,
      null,
      12,
      () => {
        const beaconParts: THREE.BufferGeometry[] = [];
        const bFoot = new THREE.CylinderGeometry(0.24, 0.32, 0.14, 8);
        bFoot.translate(0, 0.07, 0);
        const bStem = new THREE.CylinderGeometry(0.075, 0.17, 1.32, 8);
        bStem.translate(0, 0.74, 0);
        const bRing = new THREE.TorusGeometry(0.40, 0.048, 6, 16);
        bRing.rotateX(Math.PI * 0.5);
        bRing.translate(0, 0.24, 0);
        const bCrown = new THREE.CylinderGeometry(0.19, 0.10, 0.18, 6);
        bCrown.translate(0, 1.44, 0);
        const bHalo = new THREE.TorusGeometry(0.22, 0.028, 6, 14);
        bHalo.rotateX(Math.PI * 0.5);
        bHalo.translate(0, 1.50, 0);
        beaconParts.push(bFoot, bStem, bRing, bCrown, bHalo);
        for (let i = 0; i < 3; i++) {
          const a = (i * Math.PI * 2) / 3;
          const fin = new THREE.BoxGeometry(0.055, 0.56, 0.24);
          fin.rotateX(0.32);
          fin.rotateY(a);
          fin.translate(Math.sin(a) * 0.21, 0.34, Math.cos(a) * 0.21);
          beaconParts.push(fin);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.34,
          metalness: 0.70,
          emissive: 0x183440,
          emissiveIntensity: 0.85,
        });
        attachSharedDetailMaps(mat, steelMaps, 0.7);
        return { geo: mergeParts(beaconParts), mat };
      },
      { accentEmissiveHex: 0x1a2630, accentEmissiveIntensity: 0.65 }
    );

    // 3. Deployable Turret Base (DeployTurretBase)
    this.deployTurretBasePool = this.buildInstancedLayersFromModel(
      models?.deployable_turret,
      'DeployTurretBase',
      16,
      () => {
        const tBaseParts: THREE.BufferGeometry[] = [];
        const tHub = new THREE.CylinderGeometry(0.34, 0.42, 0.72, 8);
        tHub.translate(0, 0.64, 0);
        const tCollar = new THREE.CylinderGeometry(0.44, 0.40, 0.20, 10);
        tCollar.translate(0, 1.06, 0);
        const tRing = new THREE.TorusGeometry(0.46, 0.05, 6, 14);
        tRing.rotateX(Math.PI * 0.5);
        tRing.translate(0, 0.54, 0);
        tBaseParts.push(tHub, tCollar, tRing);
        for (let i = 0; i < 3; i++) {
          const a = (i * Math.PI * 2) / 3;
          const leg = new THREE.BoxGeometry(0.16, 0.92, 0.20);
          leg.rotateX(-0.48);
          leg.rotateY(a);
          leg.translate(Math.sin(a) * 0.44, 0.38, Math.cos(a) * 0.44);
          const foot = new THREE.BoxGeometry(0.28, 0.10, 0.34);
          foot.rotateY(a);
          foot.translate(Math.sin(a) * 0.64, 0.05, Math.cos(a) * 0.64);
          tBaseParts.push(leg, foot);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.50,
          metalness: 0.82,
        });
        attachSharedDetailMaps(mat, trimMaps ?? steelMaps, 0.9);
        return { geo: mergeParts(tBaseParts), mat };
      },
      { accentEmissiveHex: 0x1a222c, accentEmissiveIntensity: 0.50 }
    );

    // 4. Deployable Turret Head (DeployTurretHead, gimbal pivot at local 0,0,0, barrels -> -Z)
    this.deployTurretHeadPool = this.buildInstancedLayersFromModel(
      models?.deployable_turret,
      'DeployTurretHead',
      16,
      () => {
        const tHeadParts: THREE.BufferGeometry[] = [];
        const tCore = new THREE.BoxGeometry(0.64, 0.40, 0.88);
        const tCap = new THREE.BoxGeometry(0.50, 0.14, 0.68);
        tCap.translate(0, 0.25, 0.04);
        const tCheekL = new THREE.BoxGeometry(0.12, 0.32, 0.72);
        tCheekL.rotateZ(-0.14);
        tCheekL.translate(-0.36, -0.02, -0.04);
        const tCheekR = new THREE.BoxGeometry(0.12, 0.32, 0.72);
        tCheekR.rotateZ(0.14);
        tCheekR.translate(0.36, -0.02, -0.04);
        const tOptic = new THREE.CylinderGeometry(0.10, 0.12, 0.16, 10);
        tOptic.rotateX(Math.PI * 0.5);
        tOptic.translate(0, 0.16, -0.44);
        tHeadParts.push(tCore, tCap, tCheekL, tCheekR, tOptic);
        for (const side of [-1, 1]) {
          const shroud = new THREE.BoxGeometry(0.16, 0.18, 0.54);
          shroud.translate(side * 0.18, 0.01, -0.58);
          const barrel = new THREE.CylinderGeometry(0.058, 0.070, 1.05, 8);
          barrel.rotateX(Math.PI * 0.5);
          barrel.translate(side * 0.18, 0.01, -0.78);
          const muzzle = new THREE.CylinderGeometry(0.082, 0.072, 0.14, 8);
          muzzle.rotateX(Math.PI * 0.5);
          muzzle.translate(side * 0.18, 0.01, -1.26);
          tHeadParts.push(shroud, barrel, muzzle);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.38,
          metalness: 0.86,
          emissive: 0x142834,
          emissiveIntensity: 0.42,
        });
        attachSharedDetailMaps(mat, steelMaps, 0.9);
        return { geo: mergeParts(tHeadParts), mat };
      },
      { accentEmissiveHex: 0x1a222c, accentEmissiveIntensity: 0.55 }
    );

    // 5. Remote Inventory Station
    this.deployInvPool = this.buildInstancedLayersFromModel(
      models?.deployable_inv,
      null,
      8,
      () => {
        const invParts: THREE.BufferGeometry[] = [];
        const iPad = new THREE.CylinderGeometry(1.42, 1.56, 0.18, 8);
        iPad.translate(0, 0.09, 0);
        const iInner = new THREE.CylinderGeometry(1.06, 1.16, 0.10, 8);
        iInner.translate(0, 0.21, 0);
        const iBack = new THREE.BoxGeometry(1.45, 2.05, 0.24);
        iBack.translate(0, 1.15, 0.72);
        const iArch = new THREE.BoxGeometry(2.15, 0.26, 0.56);
        iArch.rotateX(0.18);
        iArch.translate(0, 2.26, 0.34);
        const iEmitter = new THREE.BoxGeometry(1.32, 0.12, 0.28);
        iEmitter.translate(0, 2.10, 0.12);
        invParts.push(iPad, iInner, iBack, iArch, iEmitter);
        for (const side of [-1, 1]) {
          const pylonLow = new THREE.BoxGeometry(0.28, 1.18, 0.54);
          pylonLow.rotateZ(side * 0.10);
          pylonLow.translate(side * 1.04, 0.72, 0.28);
          const pylonHigh = new THREE.BoxGeometry(0.26, 1.08, 0.48);
          pylonHigh.rotateZ(-side * 0.12);
          pylonHigh.translate(side * 1.02, 1.74, 0.32);
          invParts.push(pylonLow, pylonHigh);
        }
        for (let r = 0; r < 3; r++) {
          const rib = new THREE.BoxGeometry(0.14, 1.65, 0.22);
          rib.translate((r - 1) * 0.42, 1.12, 0.90);
          invParts.push(rib);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.40,
          metalness: 0.76,
          emissive: 0x0e3828,
          emissiveIntensity: 0.65,
        });
        attachSharedDetailMaps(mat, trimMaps ?? steelMaps, 0.85);
        return { geo: mergeParts(invParts), mat };
      },
      { accentEmissiveHex: 0x1a222c, accentEmissiveIntensity: 0.60 }
    );

    // 6. Pulse Sensor
    this.deploySensorPool = this.buildInstancedLayersFromModel(
      models?.deployable_sensor,
      null,
      16,
      () => {
        const sensParts: THREE.BufferGeometry[] = [];
        const sBase = new THREE.CylinderGeometry(0.32, 0.46, 0.28, 6);
        sBase.translate(0, 0.14, 0);
        const sMast = new THREE.CylinderGeometry(0.11, 0.20, 1.38, 6);
        sMast.translate(0, 0.92, 0);
        const sDish = new THREE.ConeGeometry(0.68, 0.30, 12);
        sDish.rotateX(Math.PI * 0.66);
        sDish.translate(0, 1.72, 0.10);
        const sRim = new THREE.TorusGeometry(0.66, 0.042, 6, 16);
        sRim.rotateX(Math.PI * 0.16);
        sRim.translate(0, 1.78, 0.18);
        const sHorn = new THREE.CylinderGeometry(0.04, 0.09, 0.42, 8);
        sHorn.rotateX(Math.PI * 0.66);
        sHorn.translate(0, 1.82, 0.28);
        sensParts.push(sBase, sMast, sDish, sRim, sHorn);
        for (let i = 0; i < 3; i++) {
          const a = (i * Math.PI * 2) / 3;
          const brace = new THREE.BoxGeometry(0.08, 0.82, 0.10);
          brace.rotateX(-0.34);
          brace.rotateY(a);
          brace.translate(Math.sin(a) * 0.24, 0.56, Math.cos(a) * 0.24);
          sensParts.push(brace);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.38,
          metalness: 0.80,
          emissive: 0x123244,
          emissiveIntensity: 0.55,
        });
        attachSharedDetailMaps(mat, steelMaps, 0.85);
        return { geo: mergeParts(sensParts), mat };
      },
      { accentEmissiveHex: 0x1a222c, accentEmissiveIntensity: 0.55 }
    );

    // 7. Ammo / Scavenge Crate
    this.dropCratePool = this.buildInstancedLayersFromModel(
      models?.deployable_crate,
      null,
      24,
      () => {
        const crateParts: THREE.BufferGeometry[] = [];
        const cBody = new THREE.BoxGeometry(0.86, 0.44, 0.60);
        cBody.translate(0, 0.24, 0);
        const cLid = new THREE.BoxGeometry(0.92, 0.11, 0.66);
        cLid.translate(0, 0.50, 0);
        const cTopBevel = new THREE.BoxGeometry(0.76, 0.06, 0.50);
        cTopBevel.translate(0, 0.58, 0);
        const cFoot = new THREE.BoxGeometry(0.90, 0.06, 0.64);
        cFoot.translate(0, 0.03, 0);
        crateParts.push(cBody, cLid, cTopBevel, cFoot);
        for (const side of [-1, 1]) {
          const handle = new THREE.BoxGeometry(0.24, 0.05, 0.08);
          handle.translate(side * 0.22, 0.62, 0);
          const clasp = new THREE.BoxGeometry(0.11, 0.46, 0.68);
          clasp.translate(side * 0.34, 0.30, 0);
          crateParts.push(handle, clasp);
        }
        const mat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: 0.42,
          metalness: 0.68,
          emissive: 0x2a240c,
          emissiveIntensity: 0.50,
        });
        attachSharedDetailMaps(mat, trimMaps ?? steelMaps, 0.8);
        return { geo: mergeParts(crateParts), mat };
      },
      { accentEmissiveHex: 0x1a222c, accentEmissiveIntensity: 0.55 }
    );

    // 8. Painted Target Holographic Ring — 1 DC
    const pRing = new THREE.TorusGeometry(1.4, 0.085, 6, 4);
    pRing.rotateX(Math.PI * 0.5);
    pRing.translate(0, 0.35, 0);
    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.paintedRingInst = this.makeInstanced(pRing, pMat, 2);

    scene.add(this.group);
  }

  private buildInstancedLayersFromModel(
    root: THREE.Group | undefined,
    nodeNameFilter: string | null,
    maxCount: number,
    buildFallback: () => { geo: THREE.BufferGeometry; mat: THREE.Material },
    opts: BuildLayerOptions = {}
  ): LayeredInstancedPool {
    if (root) {
      const targetRoot: THREE.Object3D | null = nodeNameFilter
        ? root.getObjectByName(nodeNameFilter) ?? null
        : root;

      if (targetRoot) {
        root.updateMatrixWorld(true);
        // Invert the GLB root (not targetRoot) so KHR_mesh_quantization T/S baked onto
        // sub-group nodes like DeployTurretBase & DeployTurretHead are preserved intact!
        const invRoot = root.matrixWorld.clone().invert();
        const relMat = new THREE.Matrix4();

        const chassisGeos: THREE.BufferGeometry[] = [];
        const accentGeos: THREE.BufferGeometry[] = [];
        let chassisSrcMat: THREE.MeshStandardMaterial | null = null;
        let accentSrcMat: THREE.MeshStandardMaterial | null = null;

        targetRoot.traverse((obj) => {
          if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
          relMat.multiplyMatrices(invRoot, obj.matrixWorld);
          const geo = obj.geometry;

          if (Array.isArray(obj.material)) {
            const groups = geo.groups;
            if (groups && groups.length > 0) {
              for (let g = 0; g < groups.length; g++) {
                const grp = groups[g];
                const m = obj.material[grp.materialIndex ?? 0];
                const clean = normalizeGeoRangeForInstancing(geo, relMat, grp.start, grp.count);
                if (!clean) continue;
                if (isAccentMaterial(m)) {
                  accentGeos.push(clean);
                  if (!accentSrcMat && m instanceof THREE.MeshStandardMaterial) accentSrcMat = m;
                } else {
                  chassisGeos.push(clean);
                  if (!chassisSrcMat && m instanceof THREE.MeshStandardMaterial) chassisSrcMat = m;
                }
              }
            } else {
              const m = obj.material[0];
              const clean = normalizeGeoRangeForInstancing(geo, relMat);
              if (clean) {
                if (isAccentMaterial(m)) {
                  accentGeos.push(clean);
                  if (!accentSrcMat && m instanceof THREE.MeshStandardMaterial) accentSrcMat = m;
                } else {
                  chassisGeos.push(clean);
                  if (!chassisSrcMat && m instanceof THREE.MeshStandardMaterial) chassisSrcMat = m;
                }
              }
            }
          } else {
            const m = obj.material;
            const clean = normalizeGeoRangeForInstancing(geo, relMat);
            if (clean) {
              if (isAccentMaterial(m)) {
                accentGeos.push(clean);
                if (!accentSrcMat && m instanceof THREE.MeshStandardMaterial) accentSrcMat = m;
              } else {
                chassisGeos.push(clean);
                if (!chassisSrcMat && m instanceof THREE.MeshStandardMaterial) chassisSrcMat = m;
              }
            }
          }
        });

        let chassisInst: THREE.InstancedMesh | null = null;
        let accentInst: THREE.InstancedMesh | null = null;

        if (chassisGeos.length > 0) {
          const mergedChassis = chassisGeos.length === 1 ? chassisGeos[0] : mergeParts(chassisGeos);
          const clonedChassisMat = chassisSrcMat
            ? (chassisSrcMat as THREE.MeshStandardMaterial).clone()
            : new THREE.MeshStandardMaterial({
                color: 0xffffff,
                roughness: 0.46,
                metalness: 0.78,
              });
          const cname = (clonedChassisMat.name || '').toLowerCase();
          if (!cname.includes('darkstructuralsteel')) {
            clonedChassisMat.color.setHex(0xffffff);
          }
          clonedChassisMat.envMapIntensity = Math.max(1.15, clonedChassisMat.envMapIntensity || 1.15);
          clonedChassisMat.needsUpdate = true;
          chassisInst = this.makeInstanced(mergedChassis, clonedChassisMat, maxCount);
        }

        if (accentGeos.length > 0) {
          const mergedAccent = accentGeos.length === 1 ? accentGeos[0] : mergeParts(accentGeos);
          const clonedAccentMat = accentSrcMat
            ? (accentSrcMat as THREE.MeshStandardMaterial).clone()
            : new THREE.MeshStandardMaterial({
                color: 0xffffff,
                roughness: 0.32,
                metalness: 0.40,
              });
          clonedAccentMat.color.setHex(0xffffff);
          clonedAccentMat.emissive.setHex(opts.accentEmissiveHex ?? 0x1a222c);
          clonedAccentMat.emissiveIntensity = opts.accentEmissiveIntensity ?? 0.55;
          clonedAccentMat.envMapIntensity = Math.max(1.25, clonedAccentMat.envMapIntensity || 1.25);
          clonedAccentMat.needsUpdate = true;
          accentInst = this.makeInstanced(mergedAccent, clonedAccentMat, maxCount);
        }

        if (chassisInst || accentInst) {
          return { chassis: chassisInst, accent: accentInst };
        }
      }
    }

    const fb = buildFallback();
    return {
      chassis: null,
      accent: this.makeInstanced(fb.geo, fb.mat, maxCount),
    };
  }

  private makeInstanced(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    maxCount: number
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, maxCount);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    this.group.add(mesh);
    this.disposables.push(geo, mat);
    return mesh;
  }

  private writeInstance(
    pool: LayeredInstancedPool,
    idx: number,
    mat4: THREE.Matrix4,
    accentHex: number,
    chassisHex: number = CHASSIS_ONLINE_HEX
  ): void {
    if (pool.chassis) {
      pool.chassis.setMatrixAt(idx, mat4);
      this.tmpChassisCol.setHex(chassisHex);
      pool.chassis.setColorAt(idx, this.tmpChassisCol);
    }
    if (pool.accent) {
      pool.accent.setMatrixAt(idx, mat4);
      this.tmpCol.setHex(accentHex);
      pool.accent.setColorAt(idx, this.tmpCol);
    }
  }

  private commitPool(pool: LayeredInstancedPool, count: number): void {
    if (pool.chassis) this.commit(pool.chassis, count);
    if (pool.accent) this.commit(pool.accent, count);
  }

  sync(
    mines: readonly MineState[],
    beacons: readonly BeaconState[],
    deployables: readonly DeployableState[],
    droppedPacks: readonly DroppedPackState[],
    paintedTargets: Record<Team, PaintedTargetState>,
    dt: number
  ): void {
    this.animTime += dt;
    const blink = Math.sin(this.animTime * 9.0) > 0;

    // 1. Mines
    let mCount = 0;
    this.tmpScale.set(1, 1, 1);
    for (let i = 0; i < mines.length && mCount < 24; i++) {
      const m = mines[i];
      if (!m.active) continue;
      this.tmpPos.set(m.pos.x, m.pos.y, m.pos.z);
      this.tmpQuat.identity();
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      const accentHex =
        m.armed && blink
          ? m.team === 'crimson_talon'
            ? 0xff4058
            : 0x44f0ff
          : m.team === 'crimson_talon'
            ? 0x8e2430
            : 0x1e5c8a;
      this.writeInstance(this.minePool, mCount, this.tmpMat4, accentHex);
      mCount++;
    }
    this.commitPool(this.minePool, mCount);

    // 2. Beacons
    let bCount = 0;
    for (let i = 0; i < beacons.length && bCount < 12; i++) {
      const b = beacons[i];
      if (!b.active || b.health <= 0) continue;
      this.tmpPos.set(b.pos.x, b.pos.y, b.pos.z);
      this.tmpEuler.set(0, this.animTime * 2.2, 0);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      const accentHex = b.team === 'crimson_talon' ? 0xff5a6a : 0x4ceeff;
      this.writeInstance(this.beaconPool, bCount, this.tmpMat4, accentHex);
      bCount++;
    }
    this.commitPool(this.beaconPool, bCount);

    // 3..7. Deployables + Death Drops
    let tCount = 0;
    let invCount = 0;
    let sensCount = 0;
    let crateCount = 0;

    for (let i = 0; i < deployables.length; i++) {
      const d = deployables[i];
      if (!d.active || d.health <= 0) continue;
      const teamHex = d.team === 'crimson_talon' ? 0xe04252 : 0x36a2ff;

      if (d.kind === 'turret' && tCount < 16) {
        const chassisHex = d.online ? CHASSIS_ONLINE_HEX : CHASSIS_OFFLINE_HEX;
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpQuat.identity();
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.writeInstance(
          this.deployTurretBasePool,
          tCount,
          this.tmpMat4,
          d.online ? teamHex : 0x484e58,
          chassisHex
        );

        this.tmpPos.set(d.pos.x, d.pos.y + 1.25, d.pos.z);
        this.tmpEuler.set(d.pitch, d.yaw, 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.writeInstance(
          this.deployTurretHeadPool,
          tCount,
          this.tmpMat4,
          d.online ? (d.team === 'crimson_talon' ? 0xff7080 : 0x62f0ff) : 0x555b66,
          chassisHex
        );
        tCount++;
      } else if (d.kind === 'inv' && invCount < 8) {
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpEuler.set(0, d.yaw, 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.writeInstance(
          this.deployInvPool,
          invCount,
          this.tmpMat4,
          d.powered ? 0x45ff9a : 0xa83242,
          d.powered ? CHASSIS_ONLINE_HEX : CHASSIS_OFFLINE_HEX
        );
        invCount++;
      } else if (d.kind === 'sensor' && sensCount < 16) {
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpEuler.set(0, d.yaw + (d.online ? this.animTime * 1.8 : 0), 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.writeInstance(
          this.deploySensorPool,
          sensCount,
          this.tmpMat4,
          d.online ? teamHex : 0x4a505a,
          d.online ? CHASSIS_ONLINE_HEX : CHASSIS_OFFLINE_HEX
        );
        sensCount++;
      } else if (d.kind === 'ammo_crate' && crateCount < 24) {
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpEuler.set(0, d.yaw, 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpScale.set(1.25, 1.25, 1.25);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.writeInstance(this.dropCratePool, crateCount, this.tmpMat4, 0xffd24c);
        this.tmpScale.set(1, 1, 1);
        crateCount++;
      }
    }

    // Scavengable death drops share dropCratePool (bobbing gently)
    for (let i = 0; i < droppedPacks.length && crateCount < 24; i++) {
      const dp = droppedPacks[i];
      if (!dp.active) continue;
      const bob = Math.sin(this.animTime * 3.8 + dp.id) * 0.08;
      this.tmpPos.set(dp.pos.x, dp.pos.y + bob, dp.pos.z);
      this.tmpEuler.set(0, this.animTime * 1.4 + dp.id, 0, 'YXZ');
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(0.82, 0.82, 0.82);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.writeInstance(
        this.dropCratePool,
        crateCount,
        this.tmpMat4,
        dp.repairKit ? 0x52ff9a : 0xffb84c
      );
      this.tmpScale.set(1, 1, 1);
      crateCount++;
    }

    this.commitPool(this.deployTurretBasePool, tCount);
    this.commitPool(this.deployTurretHeadPool, tCount);
    this.commitPool(this.deployInvPool, invCount);
    this.commitPool(this.deploySensorPool, sensCount);
    this.commitPool(this.dropCratePool, crateCount);

    // 8. Painted Targets
    let pCount = 0;
    for (let i = 0; i < TEAMS_LIST.length; i++) {
      const pt = paintedTargets[TEAMS_LIST[i]];
      if (!pt || !pt.active) continue;
      const pulse = 0.88 + 0.16 * Math.sin(this.animTime * 8.0);
      this.tmpPos.set(pt.pos.x, pt.pos.y, pt.pos.z);
      this.tmpEuler.set(0, this.animTime * 2.5, 0, 'YXZ');
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(pulse, 1, pulse);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.paintedRingInst.setMatrixAt(pCount, this.tmpMat4);
      this.tmpCol.setHex(pt.team === 'crimson_talon' ? 0xff7044 : 0x44ff9a);
      this.paintedRingInst.setColorAt(pCount, this.tmpCol);
      this.tmpScale.set(1, 1, 1);
      pCount++;
    }
    this.commit(this.paintedRingInst, pCount);
  }

  private commit(inst: THREE.InstancedMesh, count: number): void {
    inst.count = count;
    inst.visible = count > 0;
    if (count > 0) {
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group);
    // Disposes ONLY cloned BufferGeometry & cloned Material instances;
    // shared KTX2 textures remain owned by GameAssets.
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.disposables.length = 0;
  }
}
