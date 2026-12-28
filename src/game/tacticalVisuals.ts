import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { PbrKtx2Set, SharedEnvTextures } from './assets';
import type {
  BeaconState,
  DeployableState,
  DroppedPackState,
  MineState,
  PaintedTargetState,
  Team,
} from './types';

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((g) => (g.index ? g.toNonIndexed() : g));
  const merged = mergeGeometries(nonIndexed, false);
  for (let i = 0; i < parts.length; i++) parts[i].dispose();
  for (let i = 0; i < nonIndexed.length; i++) {
    if (nonIndexed[i] !== parts[i]) nonIndexed[i].dispose();
  }
  return merged ?? new THREE.BoxGeometry(0.5, 0.5, 0.5);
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

/**
 * Pooled/Instanced renderer for v12A/v15 sculpted PBR tactical world objects (Mines,
 * Beacons, Deployable Turrets, Remote Inv Stations, Pulse Sensors, Ammo Crates,
 * Death Drops, and Targeting Laser Painted Rings).
 *
 * Worst-case draw-call impact: <= 8 DC (0 DC for any empty pool).
 * Zero per-frame allocations inside sync().
 */
export class TacticalObjectsRenderer {
  readonly group = new THREE.Group();

  private readonly mineInst: THREE.InstancedMesh;
  private readonly beaconInst: THREE.InstancedMesh;
  private readonly deployTurretBaseInst: THREE.InstancedMesh;
  private readonly deployTurretHeadInst: THREE.InstancedMesh;
  private readonly deployInvInst: THREE.InstancedMesh;
  private readonly deploySensorInst: THREE.InstancedMesh;
  private readonly dropCrateInst: THREE.InstancedMesh;
  private readonly paintedRingInst: THREE.InstancedMesh;

  private readonly disposables: Array<{ dispose(): void }> = [];
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3(1, 1, 1);
  private readonly tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpMat4 = new THREE.Matrix4();
  private readonly tmpCol = new THREE.Color();
  private animTime = 0;

  constructor(scene: THREE.Scene, sharedTextures?: SharedEnvTextures) {
    this.group.name = 'TacticalObjects';
    const steelMaps = sharedTextures?.mechSteel;
    const trimMaps = sharedTextures?.baseTrim;

    // 1. Mine: octagonal armored bevel housing + pressure trigger ring + 4 corner status studs — 1 DC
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
    const mineGeo = mergeParts(mineParts);
    const mineMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.82,
      emissive: 0x301418,
      emissiveIntensity: 0.48,
    });
    attachSharedDetailMaps(mineMat, steelMaps, 0.85);
    this.mineInst = this.makeInstanced(mineGeo, mineMat, 24);

    // 2. Beacon: tapered fluted pylon + 3 stabilizing fin struts + holographic emitter crown + base collar ring — 1 DC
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
    const beaconGeo = mergeParts(beaconParts);
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.34,
      metalness: 0.70,
      emissive: 0x183440,
      emissiveIntensity: 0.85,
    });
    attachSharedDetailMaps(beaconMat, steelMaps, 0.7);
    this.beaconInst = this.makeInstanced(beaconGeo, beaconMat, 12);

    // 3. Deployable Turret Base: braced 3-leg armored tripod + hydraulic ring collar — 1 DC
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
    const turretBaseGeo = mergeParts(tBaseParts);
    const turretBaseMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.50,
      metalness: 0.82,
    });
    attachSharedDetailMaps(turretBaseMat, trimMaps ?? steelMaps, 0.9);
    this.deployTurretBaseInst = this.makeInstanced(turretBaseGeo, turretBaseMat, 16);

    // 4. Deployable Turret Head: angular armored housing + twin shrouded accelerator barrels + optical eye — 1 DC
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
    const turretHeadGeo = mergeParts(tHeadParts);
    const turretHeadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.86,
      emissive: 0x142834,
      emissiveIntensity: 0.42,
    });
    attachSharedDetailMaps(turretHeadMat, steelMaps, 0.9);
    this.deployTurretHeadInst = this.makeInstanced(turretHeadGeo, turretHeadMat, 16);

    // 5. Remote Inventory Station: beveled baseplate + curved/angled armored side pylons + holo arch + capacitor ribs — 1 DC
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
    const invGeo = mergeParts(invParts);
    const invMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.40,
      metalness: 0.76,
      emissive: 0x0e3828,
      emissiveIntensity: 0.65,
    });
    attachSharedDetailMaps(invMat, trimMaps ?? steelMaps, 0.85);
    this.deployInvInst = this.makeInstanced(invGeo, invMat, 8);

    // 6. Pulse Sensor: tapered armored base + braced triangular mast + angled ribbed parabolic dish + central feed horn — 1 DC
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
    const sensorGeo = mergeParts(sensParts);
    const sensorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.38,
      metalness: 0.80,
      emissive: 0x123244,
      emissiveIntensity: 0.55,
    });
    attachSharedDetailMaps(sensorMat, steelMaps, 0.85);
    this.deploySensorInst = this.makeInstanced(sensorGeo, sensorMat, 16);

    // 7. Ammo / Scavenge Crate: chamfered armored supply case + recessed top handles + dual corner clasp ribs — 1 DC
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
    const crateGeo = mergeParts(crateParts);
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.68,
      emissive: 0x2a240c,
      emissiveIntensity: 0.50,
    });
    attachSharedDetailMaps(crateMat, trimMaps ?? steelMaps, 0.8);
    this.dropCrateInst = this.makeInstanced(crateGeo, crateMat, 24);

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
      this.mineInst.setMatrixAt(mCount, this.tmpMat4);
      if (m.armed && blink) {
        this.tmpCol.setHex(m.team === 'crimson_talon' ? 0xff4058 : 0x44f0ff);
      } else {
        this.tmpCol.setHex(m.team === 'crimson_talon' ? 0x8e2430 : 0x1e5c8a);
      }
      this.mineInst.setColorAt(mCount, this.tmpCol);
      mCount++;
    }
    this.commit(this.mineInst, mCount);

    // 2. Beacons
    let bCount = 0;
    for (let i = 0; i < beacons.length && bCount < 12; i++) {
      const b = beacons[i];
      if (!b.active || b.health <= 0) continue;
      this.tmpPos.set(b.pos.x, b.pos.y, b.pos.z);
      this.tmpEuler.set(0, this.animTime * 2.2, 0);
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.beaconInst.setMatrixAt(bCount, this.tmpMat4);
      this.tmpCol.setHex(b.team === 'crimson_talon' ? 0xff5a6a : 0x4ceeff);
      this.beaconInst.setColorAt(bCount, this.tmpCol);
      bCount++;
    }
    this.commit(this.beaconInst, bCount);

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
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpQuat.identity();
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.deployTurretBaseInst.setMatrixAt(tCount, this.tmpMat4);
        this.tmpCol.setHex(d.online ? teamHex : 0x484e58);
        this.deployTurretBaseInst.setColorAt(tCount, this.tmpCol);

        this.tmpPos.set(d.pos.x, d.pos.y + 1.25, d.pos.z);
        this.tmpEuler.set(d.pitch, d.yaw, 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.deployTurretHeadInst.setMatrixAt(tCount, this.tmpMat4);
        this.tmpCol.setHex(d.online ? (d.team === 'crimson_talon' ? 0xff7080 : 0x62f0ff) : 0x555b66);
        this.deployTurretHeadInst.setColorAt(tCount, this.tmpCol);
        tCount++;
      } else if (d.kind === 'inv' && invCount < 8) {
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpEuler.set(0, d.yaw, 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.deployInvInst.setMatrixAt(invCount, this.tmpMat4);
        this.tmpCol.setHex(d.powered ? 0x45ff9a : 0x883842);
        this.deployInvInst.setColorAt(invCount, this.tmpCol);
        invCount++;
      } else if (d.kind === 'sensor' && sensCount < 16) {
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpEuler.set(0, d.yaw + (d.online ? this.animTime * 1.8 : 0), 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.deploySensorInst.setMatrixAt(sensCount, this.tmpMat4);
        this.tmpCol.setHex(d.online ? teamHex : 0x4a505a);
        this.deploySensorInst.setColorAt(sensCount, this.tmpCol);
        sensCount++;
      } else if (d.kind === 'ammo_crate' && crateCount < 24) {
        this.tmpPos.set(d.pos.x, d.pos.y, d.pos.z);
        this.tmpEuler.set(0, d.yaw, 0, 'YXZ');
        this.tmpQuat.setFromEuler(this.tmpEuler);
        this.tmpScale.set(1.25, 1.25, 1.25);
        this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.dropCrateInst.setMatrixAt(crateCount, this.tmpMat4);
        this.tmpCol.setHex(0xffd24c);
        this.dropCrateInst.setColorAt(crateCount, this.tmpCol);
        this.tmpScale.set(1, 1, 1);
        crateCount++;
      }
    }

    // Scavengable death drops share dropCrateInst (bobbing gently)
    for (let i = 0; i < droppedPacks.length && crateCount < 24; i++) {
      const dp = droppedPacks[i];
      if (!dp.active) continue;
      const bob = Math.sin(this.animTime * 3.8 + dp.id) * 0.08;
      this.tmpPos.set(dp.pos.x, dp.pos.y + bob, dp.pos.z);
      this.tmpEuler.set(0, this.animTime * 1.4 + dp.id, 0, 'YXZ');
      this.tmpQuat.setFromEuler(this.tmpEuler);
      this.tmpScale.set(0.82, 0.82, 0.82);
      this.tmpMat4.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.dropCrateInst.setMatrixAt(crateCount, this.tmpMat4);
      this.tmpCol.setHex(dp.repairKit ? 0x52ff9a : 0xffb84c);
      this.dropCrateInst.setColorAt(crateCount, this.tmpCol);
      this.tmpScale.set(1, 1, 1);
      crateCount++;
    }

    this.commit(this.deployTurretBaseInst, tCount);
    this.commit(this.deployTurretHeadInst, tCount);
    this.commit(this.deployInvInst, invCount);
    this.commit(this.deploySensorInst, sensCount);
    this.commit(this.dropCrateInst, crateCount);

    // 8. Painted Targets
    let pCount = 0;
    const teams: Team[] = ['crimson_talon', 'azure_spire'];
    for (let i = 0; i < teams.length; i++) {
      const pt = paintedTargets[teams[i]];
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
    for (let i = 0; i < this.disposables.length; i++) {
      this.disposables[i].dispose();
    }
    this.disposables.length = 0;
  }
}
