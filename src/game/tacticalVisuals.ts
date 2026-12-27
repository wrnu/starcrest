import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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

/**
 * Pooled/Instanced renderer for v12A tactical world objects (Mines, Beacons,
 * Deployable Turrets, Remote Inv Stations, Pulse Sensors, Ammo Crates,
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

  constructor(scene: THREE.Scene) {
    this.group.name = 'TacticalObjects';

    // 1. Mines (hexagonal disc + LED nub) — 1 DC
    const mineBase = new THREE.CylinderGeometry(0.42, 0.48, 0.16, 6);
    mineBase.translate(0, 0.08, 0);
    const mineCap = new THREE.CylinderGeometry(0.18, 0.24, 0.1, 6);
    mineCap.translate(0, 0.19, 0);
    const mineGeo = mergeParts([mineBase, mineCap]);
    const mineMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.72,
      emissive: 0x301418,
      emissiveIntensity: 0.45,
    });
    this.mineInst = this.makeInstanced(mineGeo, mineMat, 24);

    // 2. Beacons (vertical holographic spire + collar ring) — 1 DC
    const bStem = new THREE.CylinderGeometry(0.08, 0.18, 1.35, 8);
    bStem.translate(0, 0.68, 0);
    const bRing = new THREE.TorusGeometry(0.42, 0.055, 6, 16);
    bRing.rotateX(Math.PI * 0.5);
    bRing.translate(0, 0.22, 0);
    const beaconGeo = mergeParts([bStem, bRing]);
    const beaconMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.25,
      metalness: 0.55,
      emissive: 0x183440,
      emissiveIntensity: 0.85,
    });
    this.beaconInst = this.makeInstanced(beaconGeo, beaconMat, 12);

    // 3. Deployable Turret Tripod Base — 1 DC
    const tPedestal = new THREE.CylinderGeometry(0.32, 0.65, 1.05, 6);
    tPedestal.translate(0, 0.52, 0);
    const tCollar = new THREE.CylinderGeometry(0.42, 0.42, 0.18, 8);
    tCollar.translate(0, 1.06, 0);
    const turretBaseGeo = mergeParts([tPedestal, tCollar]);
    const turretBaseMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.75,
    });
    this.deployTurretBaseInst = this.makeInstanced(turretBaseGeo, turretBaseMat, 16);

    // 4. Deployable Turret Rotating Barrel Head — 1 DC
    const tHead = new THREE.BoxGeometry(0.62, 0.42, 0.82);
    const tBarrelL = new THREE.CylinderGeometry(0.075, 0.085, 0.95, 6);
    tBarrelL.rotateX(Math.PI * 0.5);
    tBarrelL.translate(-0.16, 0.02, -0.68);
    const tBarrelR = new THREE.CylinderGeometry(0.075, 0.085, 0.95, 6);
    tBarrelR.rotateX(Math.PI * 0.5);
    tBarrelR.translate(0.16, 0.02, -0.68);
    const turretHeadGeo = mergeParts([tHead, tBarrelL, tBarrelR]);
    const turretHeadMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.32,
      metalness: 0.82,
      emissive: 0x142834,
      emissiveIntensity: 0.4,
    });
    this.deployTurretHeadInst = this.makeInstanced(turretHeadGeo, turretHeadMat, 16);

    // 5. Remote Inventory Station (field pad + twin holographic pylons) — 1 DC
    const iPad = new THREE.BoxGeometry(2.2, 0.2, 2.2);
    iPad.translate(0, 0.1, 0);
    const iPylonL = new THREE.BoxGeometry(0.24, 2.1, 0.34);
    iPylonL.translate(-0.98, 1.15, 0);
    const iPylonR = new THREE.BoxGeometry(0.24, 2.1, 0.34);
    iPylonR.translate(0.98, 1.15, 0);
    const iTop = new THREE.BoxGeometry(2.2, 0.22, 0.36);
    iTop.translate(0, 2.2, 0);
    const invGeo = mergeParts([iPad, iPylonL, iPylonR, iTop]);
    const invMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.65,
      emissive: 0x0e3828,
      emissiveIntensity: 0.65,
    });
    this.deployInvInst = this.makeInstanced(invGeo, invMat, 8);

    // 6. Pulse Sensor (mast + angled dish) — 1 DC
    const sMast = new THREE.CylinderGeometry(0.12, 0.24, 1.5, 6);
    sMast.translate(0, 0.75, 0);
    const sDish = new THREE.ConeGeometry(0.65, 0.35, 8);
    sDish.rotateX(Math.PI * 0.65);
    sDish.translate(0, 1.65, 0.1);
    const sensorGeo = mergeParts([sMast, sDish]);
    const sensorMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.3,
      metalness: 0.7,
      emissive: 0x123244,
      emissiveIntensity: 0.55,
    });
    this.deploySensorInst = this.makeInstanced(sensorGeo, sensorMat, 16);

    // 7. Ammo Crates & Scavengable Death Drops — 1 DC
    const cBody = new THREE.BoxGeometry(0.86, 0.48, 0.62);
    cBody.translate(0, 0.26, 0);
    const cLid = new THREE.BoxGeometry(0.92, 0.1, 0.68);
    cLid.translate(0, 0.52, 0);
    const crateGeo = mergeParts([cBody, cLid]);
    const crateMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.35,
      metalness: 0.55,
      emissive: 0x2a240c,
      emissiveIntensity: 0.5,
    });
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
