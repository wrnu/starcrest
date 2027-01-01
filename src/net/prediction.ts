import { ARMOR_CLASSES, getActorMaxEnergy, isEnergyOnlyWeapon, PHYSICS, sanitizeLoadoutWeapons, WEAPON_ORDER, WEAPONS } from '../game/config';
import { DEFAULT_MAP, type MapDefinition } from '../game/maps';
import { getLookDirection, stepActorPhysics } from '../game/physics';
import { getVehicleSeatWorldPos, stepVehiclePhysics, type VehicleState } from '../game/vehicles';
import type {
  ActiveForceFields,
  ActorState,
  MoveInput,
  PlayerCommand,
  ProjectileState,
  Vec3,
  WorldColliders,
} from '../game/types';
import { computeInheritedVelocity, stepActorPack, updateWeaponCooldowns } from '../game/weapons';
import type { SnapshotActor, SnapshotProjectile, SnapshotVehicle } from './protocol';

const RING_CAPACITY = 128;
const SMALL_ERROR_THRESHOLD_M = 0.05;
const SNAP_ERROR_THRESHOLD_M = 6.0;
const SMOOTH_DECAY_LAMBDA = 14.0;
const COSMETIC_PROJ_TTL_SEC = 0.25;

export interface PredictedFrame {
  seq: number;
  cmd: PlayerCommand;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
}

export interface ReconcileResult {
  errorMeters: number;
  snapped: boolean;
  replayedCount: number;
}

export class ClientPredictor {
  private readonly history: PredictedFrame[] = [];
  private readonly recentCmds: PlayerCommand[] = [];
  private readonly cosmeticProjectiles: ProjectileState[] = [];

  private nextSeq = 1;
  private localTick = 0;
  private nextCosmeticId = -1;
  private map: MapDefinition = DEFAULT_MAP;

  setMap(map: MapDefinition): void {
    this.map = map;
  }

  lastAckSeq = 0;
  lastReconcileErrorM = 0;
  readonly renderErrorOffset: Vec3 = { x: 0, y: 0, z: 0 };

  reset(): void {
    this.history.length = 0;
    this.recentCmds.length = 0;
    this.cosmeticProjectiles.length = 0;
    this.nextSeq = 1;
    this.localTick = 0;
    this.nextCosmeticId = -1;
    this.lastAckSeq = 0;
    this.lastReconcileErrorM = 0;
    this.renderErrorOffset.x = 0;
    this.renderErrorOffset.y = 0;
    this.renderErrorOffset.z = 0;
  }

  getHistoryLength(): number {
    return this.history.length;
  }

  getCosmeticProjectiles(): readonly ProjectileState[] {
    return this.cosmeticProjectiles;
  }

  /**
   * Records a local fixed-step input command, runs local ski-jet physics prediction,
   * and returns the 1..3 redundant commands to transmit in ClientInputPacket.
   */
  recordAndPredict(
    actor: ActorState,
    input: MoveInput,
    dt: number,
    colliders: WorldColliders,
    nowMs = 0,
    activeForceFields?: ActiveForceFields,
    pilotedVehicle?: VehicleState | null
  ): { cmd: PlayerCommand; bundle: PlayerCommand[]; firedCosmetic: ProjectileState | null } {
    const seq = this.nextSeq++;
    const tick = ++this.localTick;
    const cmd: PlayerCommand = {
      seq,
      tick,
      forward: input.forward,
      right: input.right,
      jumpPressed: input.jumpPressed,
      jet: input.jet,
      yaw: input.yaw,
      pitch: input.pitch,
      fire: input.fire,
      packToggle: Boolean(input.packToggle),
      throwGrenade: Boolean(input.throwGrenade),
      passFlag: Boolean(input.passFlag),
      useRepairKit: Boolean(input.useRepairKit),
      dropMine: Boolean(input.dropMine),
      placeBeacon: Boolean(input.placeBeacon),
      deployPack: Boolean(input.deployPack),
      weapon: actor.weapon,
      clientTimeMs: Math.floor(nowMs) >>> 0,
    };

    if (actor.alive) {
      if (actor.vehicleId != null) {
        if (actor.vehicleSeat === 0 && pilotedVehicle && pilotedVehicle.id === actor.vehicleId) {
          actor.yaw = cmd.yaw;
          actor.pitch = cmd.pitch;
          stepVehiclePhysics(pilotedVehicle, cmd, dt, this.map, colliders, activeForceFields);
          const sp = getVehicleSeatWorldPos(pilotedVehicle, 0);
          actor.pos.x = sp.x;
          actor.pos.y = sp.y;
          actor.pos.z = sp.z;
          actor.vel.x = pilotedVehicle.vel.x;
          actor.vel.y = pilotedVehicle.vel.y;
          actor.vel.z = pilotedVehicle.vel.z;
          actor.grounded = false;
          actor.skiing = false;
          actor.jetting = false;
          updateWeaponCooldowns(actor, false, dt);
        } else {
          actor.yaw = cmd.yaw;
          actor.pitch = cmd.pitch;
          updateWeaponCooldowns(actor, cmd.fire, dt);
          const lookDir = getLookDirection(actor.yaw, actor.pitch);
          stepActorPack(actor, Boolean(cmd.packToggle), lookDir, [], dt, []);
        }
      } else if (actor.controlledTurretId) {
        stepActorPhysics(
          actor,
          { forward: 0, right: 0, jumpPressed: false, jet: false, yaw: actor.yaw, pitch: actor.pitch, fire: false },
          dt,
          colliders,
          undefined,
          activeForceFields,
          this.map
        );
        updateWeaponCooldowns(actor, false, dt);
      } else {
        stepActorPhysics(actor, cmd, dt, colliders, undefined, activeForceFields, this.map);
        updateWeaponCooldowns(actor, cmd.fire, dt);
        const lookDir = getLookDirection(actor.yaw, actor.pitch);
        stepActorPack(actor, Boolean(cmd.packToggle), lookDir, [], dt, []);
      }
    }

    let firedCosmetic: ProjectileState | null = null;
    if (cmd.fire && actor.alive && !actor.controlledTurretId && !(actor.vehicleId != null && actor.vehicleSeat === 0)) {
      const cfg = WEAPONS[actor.weapon];
      if (cfg.isContinuousBeam || cfg.isTargeter) {
        // continuous beam weapons have no projectile
      } else if (cfg.isHitscan) {
        const minEn = cfg.minEnergy ?? 12;
        const energyOnly = isEnergyOnlyWeapon(actor.weapon);
        const packOk = !cfg.requiresPack || actor.pack === cfg.requiresPack;
        if (
          actor.weaponCooldown <= 0 &&
          packOk &&
          (energyOnly || actor.ammo[actor.weapon] > 0) &&
          actor.energy >= minEn
        ) {
          if (cfg.drainsAllEnergy) {
            actor.energy = 0;
          } else {
            const fullEn = cfg.energyCost ?? 26;
            actor.energy = Math.max(0, actor.energy - Math.min(actor.energy, fullEn));
          }
          actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, PHYSICS.JET_RECHARGE_DELAY);
          if (!energyOnly) {
            actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
          }
          actor.weaponCooldown = cfg.cooldown;
        }
      } else if (
        actor.weaponCooldown <= 0 &&
        (isEnergyOnlyWeapon(actor.weapon)
          ? actor.energy >= (cfg.minEnergy ?? cfg.energyCost ?? 6)
          : actor.ammo[actor.weapon] > 0) &&
        (cfg.spinUp <= 0 || actor.chaingunSpin >= cfg.spinUp)
      ) {
        firedCosmetic = this.spawnCosmeticProjectile(actor);
        actor.weaponCooldown = cfg.cooldown;
        if (isEnergyOnlyWeapon(actor.weapon)) {
          actor.energy = Math.max(0, actor.energy - (cfg.energyCost ?? 6));
          actor.jetRechargeTimer = Math.max(actor.jetRechargeTimer, PHYSICS.JET_RECHARGE_DELAY);
        } else {
          actor.ammo[actor.weapon] = Math.max(0, actor.ammo[actor.weapon] - 1);
        }
      }
    }

    this.history.push({
      seq,
      cmd,
      pos: { x: actor.pos.x, y: actor.pos.y, z: actor.pos.z },
      vel: { x: actor.vel.x, y: actor.vel.y, z: actor.vel.z },
      yaw: actor.yaw,
      pitch: actor.pitch,
    });
    if (this.history.length > RING_CAPACITY) {
      this.history.shift();
    }

    this.recentCmds.push(cmd);
    if (this.recentCmds.length > 3) {
      this.recentCmds.shift();
    }

    return {
      cmd,
      bundle: this.recentCmds.slice(),
      firedCosmetic,
    };
  }

  private spawnCosmeticProjectile(actor: ActorState): ProjectileState {
    const cfg = WEAPONS[actor.weapon];
    const dir = getLookDirection(actor.yaw, actor.pitch);
    const muzzlePos: Vec3 = {
      x: actor.pos.x + dir.x * 1.05,
      y: actor.pos.y + PHYSICS.PLAYER_EYE_HEIGHT - 0.16 + dir.y * 1.05,
      z: actor.pos.z + dir.z * 1.05,
    };
    const vel = computeInheritedVelocity(dir, cfg.muzzleSpeed, actor.vel, cfg.inheritance);
    const proj: ProjectileState = {
      id: this.nextCosmeticId--,
      weapon: actor.weapon,
      ownerId: actor.id,
      team: actor.team,
      pos: { ...muzzlePos },
      prevPos: { ...muzzlePos },
      vel,
      age: 0,
      maxAge: COSMETIC_PROJ_TTL_SEC,
      bouncesLeft: cfg.bounces,
      active: true,
    };
    this.cosmeticProjectiles.push(proj);
    return proj;
  }

  stepCosmeticProjectiles(dt: number): void {
    if (dt <= 0 || this.cosmeticProjectiles.length === 0) return;
    let write = 0;
    for (let i = 0; i < this.cosmeticProjectiles.length; i++) {
      const p = this.cosmeticProjectiles[i];
      const cfg = WEAPONS[p.weapon];
      p.prevPos.x = p.pos.x;
      p.prevPos.y = p.pos.y;
      p.prevPos.z = p.pos.z;
      p.vel.y -= cfg.gravity * dt;
      p.pos.x += p.vel.x * dt;
      p.pos.y += p.vel.y * dt;
      p.pos.z += p.vel.z * dt;
      p.age += dt;
      if (p.age < p.maxAge && p.active) {
        this.cosmeticProjectiles[write++] = p;
      }
    }
    this.cosmeticProjectiles.length = write;
  }

  reconcileCosmeticProjectiles(
    serverProjectiles: readonly SnapshotProjectile[],
    localSlotId: number
  ): void {
    if (this.cosmeticProjectiles.length === 0) return;
    let write = 0;
    for (let i = 0; i < this.cosmeticProjectiles.length; i++) {
      const c = this.cosmeticProjectiles[i];
      let matched = false;
      for (let j = 0; j < serverProjectiles.length; j++) {
        const sp = serverProjectiles[j];
        if (sp.ownerSlotId !== localSlotId || sp.weapon !== c.weapon) continue;
        const dist = Math.hypot(
          sp.pos.x - c.pos.x,
          sp.pos.y - c.pos.y,
          sp.pos.z - c.pos.z
        );
        if (dist < 18 || Math.abs(sp.age - c.age) < 0.14) {
          matched = true;
          break;
        }
      }
      if (!matched) {
        this.cosmeticProjectiles[write++] = c;
      }
    }
    this.cosmeticProjectiles.length = write;
  }

  /**
   * Reconciles local predicted actor state against an authoritative server snapshot
   * at `ackInputSeq`, replaying all unacknowledged buffered commands cleanly.
   */
  reconcile(
    localActor: ActorState,
    auth: SnapshotActor,
    ackInputSeq: number,
    colliders: WorldColliders,
    activeForceFields?: ActiveForceFields,
    authVehicle?: SnapshotVehicle | null,
    pilotedVehicle?: VehicleState | null
  ): ReconcileResult {
    this.lastAckSeq = ackInputSeq;

    const prevX = localActor.pos.x;
    const prevY = localActor.pos.y;
    const prevZ = localActor.pos.z;
    const prevAlive = localActor.alive;
    const prevTeam = localActor.team;
    const savedYaw = localActor.yaw;
    const savedPitch = localActor.pitch;
    const savedWeapon = localActor.weapon;
    const savedSpin = localActor.chaingunSpin;
    const savedBloom = localActor.chaingunBloom ?? 0;

    // 1. Copy authoritative server state at ackInputSeq
    localActor.team = auth.team;
    localActor.role = auth.role;
    localActor.alive = auth.alive;
    localActor.grounded = auth.grounded;
    localActor.skiing = auth.skiing;
    localActor.jetting = auth.jetting;
    localActor.outOfBounds = auth.outOfBounds;
    localActor.skiChain = auth.skiChain;
    localActor.skiChainTimer = auth.skiChain > 0 ? PHYSICS.SKI_CHAIN_WINDOW_SEC : 0;
    localActor.pos.x = auth.pos.x;
    localActor.pos.y = auth.pos.y;
    localActor.pos.z = auth.pos.z;
    localActor.vel.x = auth.vel.x;
    localActor.vel.y = auth.vel.y;
    localActor.vel.z = auth.vel.z;
    const clsChanged = localActor.armorClass !== auth.armorClass;
    localActor.armorClass = auth.armorClass ?? 'medium';
    localActor.pack = auth.pack ?? 'shield';
    localActor.packActive = Boolean(auth.packActive);
    localActor.packCooldown = auth.packCooldown ?? 0;
    localActor.beltGrenades = auth.beltGrenades ?? 3;
    localActor.mines = auth.mines ?? localActor.mines ?? 3;
    localActor.beacons = auth.beacons ?? localActor.beacons ?? 3;
    localActor.repairKits = auth.repairKits ?? localActor.repairKits ?? 1;
    if (auth.repairKitActive !== undefined) {
      localActor.repairKitTimer = auth.repairKitActive ? Math.max(0.1, localActor.repairKitTimer) : 0;
    }
    const clsCfg = ARMOR_CLASSES[localActor.armorClass] ?? ARMOR_CLASSES.medium;
    localActor.maxHealth = auth.maxHealth || clsCfg.maxHealth;
    localActor.maxEnergy = auth.maxEnergy || getActorMaxEnergy(localActor.armorClass, localActor.pack);
    localActor.loadoutSlots = sanitizeLoadoutWeapons(localActor.armorClass, auth.loadoutSlots, localActor.pack);
    localActor.health = auth.health;
    localActor.energy = auth.energy;
    for (let w = 0; w < WEAPON_ORDER.length; w++) {
      const wid = WEAPON_ORDER[w];
      if (auth.ammo[wid] !== undefined) localActor.ammo[wid] = auth.ammo[wid];
    }
    localActor.weaponCooldown = auth.weaponCooldown;
    localActor.jumpBufferTimer = auth.jumpBufferTimer;
    localActor.skiPulseTimer = auth.skiPulseTimer;
    localActor.coyoteTimer = auth.coyoteTimer;
    localActor.groundContactTimer = auth.grounded && !auth.skiing ? PHYSICS.GROUND_TRACTION_RAMP_SEC : 0;
    localActor.respawnTimer = auth.respawnTimer;
    localActor.kills = auth.kills;
    localActor.deaths = auth.deaths;
    localActor.caps = auth.caps;
    const vehicleChanged = (localActor.vehicleId ?? null) !== (auth.vehicleId ?? null) || (localActor.vehicleSeat ?? -1) !== (auth.vehicleSeat ?? -1);
    localActor.vehicleId = auth.vehicleId ?? null;
    localActor.vehicleSeat = auth.vehicleSeat ?? -1;

    const respawnedOrSwapped = (!prevAlive && auth.alive) || prevTeam !== auth.team || clsChanged || vehicleChanged;
    if (respawnedOrSwapped || !auth.alive) {
      localActor.yaw = auth.yaw;
      localActor.pitch = auth.pitch;
      localActor.weapon = auth.weapon;
      localActor.chaingunSpin = 0;
      localActor.chaingunBloom = 0;
    } else {
      localActor.yaw = savedYaw;
      localActor.pitch = savedPitch;
      localActor.weapon = localActor.loadoutSlots.includes(savedWeapon) ? savedWeapon : auth.weapon;
      localActor.chaingunSpin = savedSpin;
      localActor.chaingunBloom = savedBloom;
    }

    // 2. Drop acknowledged commands from history
    let dropCount = 0;
    while (dropCount < this.history.length && this.history[dropCount].seq <= ackInputSeq) {
      dropCount++;
    }
    if (dropCount > 0) {
      this.history.splice(0, dropCount);
    }

    // 3. Replay all unacknowledged buffered commands on top of authoritative state
    let replayedCount = 0;
    if (localActor.alive && !respawnedOrSwapped && localActor.vehicleId != null && localActor.vehicleSeat === 0 && authVehicle && pilotedVehicle) {
      pilotedVehicle.pos.x = authVehicle.pos.x;
      pilotedVehicle.pos.y = authVehicle.pos.y;
      pilotedVehicle.pos.z = authVehicle.pos.z;
      pilotedVehicle.vel.x = authVehicle.vel.x;
      pilotedVehicle.vel.y = authVehicle.vel.y;
      pilotedVehicle.vel.z = authVehicle.vel.z;
      pilotedVehicle.yaw = authVehicle.yaw;
      pilotedVehicle.pitch = authVehicle.pitch;
      pilotedVehicle.roll = authVehicle.roll;
      pilotedVehicle.energy = authVehicle.energy;
      pilotedVehicle.health = authVehicle.health;
      pilotedVehicle.weaponCooldown = authVehicle.weaponCooldown;
      for (let i = 0; i < this.history.length; i++) {
        const entry = this.history[i];
        stepVehiclePhysics(pilotedVehicle, entry.cmd, PHYSICS.FIXED_DT, this.map, colliders, activeForceFields);
        const sp = getVehicleSeatWorldPos(pilotedVehicle, 0);
        localActor.pos.x = sp.x;
        localActor.pos.y = sp.y;
        localActor.pos.z = sp.z;
        localActor.vel.x = pilotedVehicle.vel.x;
        localActor.vel.y = pilotedVehicle.vel.y;
        localActor.vel.z = pilotedVehicle.vel.z;
        entry.pos.x = localActor.pos.x;
        entry.pos.y = localActor.pos.y;
        entry.pos.z = localActor.pos.z;
        entry.vel.x = localActor.vel.x;
        entry.vel.y = localActor.vel.y;
        entry.vel.z = localActor.vel.z;
        replayedCount++;
      }
      localActor.yaw = savedYaw;
      localActor.pitch = savedPitch;
    } else if (localActor.alive && !respawnedOrSwapped && localActor.vehicleId == null) {
      for (let i = 0; i < this.history.length; i++) {
        const entry = this.history[i];
        localActor.weapon = entry.cmd.weapon;
        stepActorPhysics(localActor, entry.cmd, PHYSICS.FIXED_DT, colliders, undefined, activeForceFields, this.map);
        updateWeaponCooldowns(localActor, entry.cmd.fire, PHYSICS.FIXED_DT);
        const lookDir = getLookDirection(localActor.yaw, localActor.pitch);
        stepActorPack(localActor, Boolean(entry.cmd.packToggle), lookDir, [], PHYSICS.FIXED_DT, []);
        if (entry.cmd.fire) {
          const cfg = WEAPONS[localActor.weapon];
          if (cfg.isHitscan) {
            const minEn = cfg.minEnergy ?? 12;
            const energyOnly = isEnergyOnlyWeapon(localActor.weapon);
            const packOk = !cfg.requiresPack || localActor.pack === cfg.requiresPack;
            if (
              localActor.weaponCooldown <= 0 &&
              packOk &&
              (energyOnly || localActor.ammo[localActor.weapon] > 0) &&
              localActor.energy >= minEn
            ) {
              if (cfg.drainsAllEnergy) {
                localActor.energy = 0;
              } else {
                const fullEn = cfg.energyCost ?? 26;
                localActor.energy = Math.max(0, localActor.energy - Math.min(localActor.energy, fullEn));
              }
              localActor.jetRechargeTimer = Math.max(
                localActor.jetRechargeTimer,
                PHYSICS.JET_RECHARGE_DELAY
              );
              if (!energyOnly) {
                localActor.ammo[localActor.weapon] = Math.max(0, localActor.ammo[localActor.weapon] - 1);
              }
              localActor.weaponCooldown = cfg.cooldown;
            }
          }
        }
        entry.pos.x = localActor.pos.x;
        entry.pos.y = localActor.pos.y;
        entry.pos.z = localActor.pos.z;
        entry.vel.x = localActor.vel.x;
        entry.vel.y = localActor.vel.y;
        entry.vel.z = localActor.vel.z;
        replayedCount++;
      }
      // Keep latest live mouse look even if no newer command was queued yet
      localActor.yaw = savedYaw;
      localActor.pitch = savedPitch;
    } else if (respawnedOrSwapped) {
      this.history.length = 0;
    }

    // 4. Compute reconciliation error & apply smooth decay or hard snap
    const errX = prevX - localActor.pos.x;
    const errY = prevY - localActor.pos.y;
    const errZ = prevZ - localActor.pos.z;
    const errMag = Math.hypot(errX, errY, errZ);
    this.lastReconcileErrorM = errMag;

    let snapped = false;
    if (!localActor.alive || respawnedOrSwapped || errMag > SNAP_ERROR_THRESHOLD_M) {
      this.renderErrorOffset.x = 0;
      this.renderErrorOffset.y = 0;
      this.renderErrorOffset.z = 0;
      snapped = errMag > SNAP_ERROR_THRESHOLD_M || respawnedOrSwapped;
    } else if (errMag >= SMALL_ERROR_THRESHOLD_M) {
      this.renderErrorOffset.x += errX;
      this.renderErrorOffset.y += errY;
      this.renderErrorOffset.z += errZ;
      const totalMag = Math.hypot(
        this.renderErrorOffset.x,
        this.renderErrorOffset.y,
        this.renderErrorOffset.z
      );
      if (totalMag > SNAP_ERROR_THRESHOLD_M) {
        const scale = SNAP_ERROR_THRESHOLD_M / totalMag;
        this.renderErrorOffset.x *= scale;
        this.renderErrorOffset.y *= scale;
        this.renderErrorOffset.z *= scale;
      }
    }

    return { errorMeters: errMag, snapped, replayedCount };
  }

  decayRenderOffset(dt: number): void {
    if (dt <= 0) return;
    const factor = Math.exp(-SMOOTH_DECAY_LAMBDA * dt);
    this.renderErrorOffset.x *= factor;
    this.renderErrorOffset.y *= factor;
    this.renderErrorOffset.z *= factor;
    if (
      Math.abs(this.renderErrorOffset.x) < 0.002 &&
      Math.abs(this.renderErrorOffset.y) < 0.002 &&
      Math.abs(this.renderErrorOffset.z) < 0.002
    ) {
      this.renderErrorOffset.x = 0;
      this.renderErrorOffset.y = 0;
      this.renderErrorOffset.z = 0;
    }
  }
}
