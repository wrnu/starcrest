import { describe, expect, it } from 'vitest';
import { createBaseColliders, CTF, PHYSICS, WEAPONS } from '../../game/config';
import { stepActorPhysics } from '../../game/physics';
import { getHeight } from '../../game/terrain';
import type { ActorState, MoveInput, PlayerCommand } from '../../game/types';
import { updateWeaponCooldowns } from '../../game/weapons';
import { ClientPredictor } from '../prediction';
import type { SnapshotActor } from '../protocol';

function makeActor(x = 0, z = 120): ActorState {
  return {
    id: 'p1',
    name: 'Pilot',
    team: 'crimson_talon',
    controller: 'human',
    isPlayer: true,
    role: 'capper',
    armorClass: 'medium',
    pack: 'shield',
    packActive: false,
    packCooldown: 0,
    maxEnergy: 100,
    beltGrenades: 3,
    beltGrenadeCooldown: 0,
    repairKits: 1,
    repairKitTimer: 0,
    mines: 3,
    mineCooldown: 0,
    beacons: 3,
    beaconCooldown: 0,
    controlledTurretId: null,
    loadoutSlots: ['discus', 'chaingun', 'grenade'],
    pos: { x, y: getHeight(x, z), z },
    vel: { x: 0, y: 0, z: 0 },
    yaw: 0,
    pitch: 0,
    grounded: true,
    skiing: false,
    jetting: false,
    jumpBufferTimer: 0,
    coyoteTimer: 0,
    skiPulseTimer: 0,
    skiChainTimer: 0,
    skiChain: 0,
    energy: PHYSICS.MAX_ENERGY,
    jetRechargeTimer: 0,
    health: CTF.MAX_HEALTH,
    maxHealth: CTF.MAX_HEALTH,
    alive: true,
    respawnTimer: 0,
    weapon: 'discus',
    weaponCooldown: 0,
    chaingunSpin: 0,
    ammo: {
      discus: WEAPONS.discus.maxAmmo,
      chaingun: WEAPONS.chaingun.maxAmmo,
      grenade: WEAPONS.grenade.maxAmmo,
      laser: WEAPONS.laser.maxAmmo,
      mortar: WEAPONS.mortar.maxAmmo,
      plasma: WEAPONS.plasma.maxAmmo,
      elf: 0,
      blaster: 0,
      targeter: 0,
    },
    kills: 0,
    deaths: 0,
    caps: 0,
    outOfBounds: false,
    botTimer: 0,
    botWaypointIndex: 0,
  };
}

function actorToSnapshot(a: ActorState): SnapshotActor {
  return {
    slotId: 0,
    team: a.team,
    controller: a.controller,
    weapon: a.weapon,
    role: a.role,
    armorClass: a.armorClass,
    pack: a.pack,
    packActive: a.packActive,
    packCooldown: a.packCooldown,
    beltGrenades: a.beltGrenades,
    maxHealth: a.maxHealth,
    maxEnergy: a.maxEnergy,
    alive: a.alive,
    grounded: a.grounded,
    skiing: a.skiing,
    jetting: a.jetting,
    outOfBounds: a.outOfBounds,
    skiChain: a.skiChain,
    pos: { ...a.pos },
    vel: { ...a.vel },
    yaw: a.yaw,
    pitch: a.pitch,
    health: a.health,
    energy: a.energy,
    ammo: { ...a.ammo },
    weaponCooldown: a.weaponCooldown,
    jumpBufferTimer: a.jumpBufferTimer,
    skiPulseTimer: a.skiPulseTimer,
    coyoteTimer: a.coyoteTimer,
    respawnTimer: a.respawnTimer,
    kills: a.kills,
    deaths: a.deaths,
    caps: a.caps,
    pingMs: 80,
  };
}

describe('ClientPredictor (STARCREST-034)', () => {
  const colliders = createBaseColliders();

  it.each([0, 80, 150])(
    'maintains Space jump-tap ski chain continuity under %ims RTT + 5%% packet drop via 3-command redundancy',
    (rttMs) => {
      const predictor = new ClientPredictor();
      const clientActor = makeActor(0, 140);
      const serverActor = makeActor(0, 140);

      const oneWayTicks = Math.round((rttMs / 2) / (PHYSICS.FIXED_DT * 1000));
      const inFlightToServer: Array<{ deliverTick: number; bundle: PlayerCommand[] }> = [];
      const inFlightToClient: Array<{
        deliverTick: number;
        ackSeq: number;
        snap: SnapshotActor;
      }> = [];

      let serverLastSeq = 0;
      const serverQueue: PlayerCommand[] = [];

      // Deterministic pseudo-random 5% packet loss
      let dropSeed = 1337 + rttMs;
      const shouldDrop = () => {
        dropSeed = (dropSeed * 1103515245 + 12345) & 0x7fffffff;
        return dropSeed % 20 === 0; // exact 5%
      };

      let maxSkiChain = 0;
      let maxErrorM = 0;

      for (let tick = 1; tick <= 180; tick++) {
        // Rhythmic downhill ski jump-taps every 18 ticks
        const input: MoveInput = {
          forward: 1,
          right: 0,
          jumpPressed: tick % 18 === 1,
          jet: false,
          yaw: 0,
          pitch: 0,
          fire: false,
        };

        const { bundle } = predictor.recordAndPredict(
          clientActor,
          input,
          PHYSICS.FIXED_DT,
          colliders,
          tick * 16.67
        );
        maxSkiChain = Math.max(maxSkiChain, clientActor.skiChain);

        if (!shouldDrop()) {
          inFlightToServer.push({ deliverTick: tick + oneWayTicks, bundle });
        }

        // Deliver arrived bundles to server with seq deduplication
        for (let i = inFlightToServer.length - 1; i >= 0; i--) {
          if (inFlightToServer[i].deliverTick <= tick) {
            const pkt = inFlightToServer.splice(i, 1)[0];
            for (const c of pkt.bundle) {
              if (c.seq > serverLastSeq) {
                serverLastSeq = c.seq;
                serverQueue.push(c);
              }
            }
          }
        }

        // Server steps up to 2 commands per tick
        let processed = 0;
        let cmd: PlayerCommand | undefined;
        while (serverQueue.length > 0 && processed < 2) {
          const next = serverQueue.shift()!;
          if (cmd && cmd.jumpPressed) next.jumpPressed = true;
          cmd = next;
          processed++;
        }
        if (cmd) {
          stepActorPhysics(serverActor, cmd, PHYSICS.FIXED_DT, colliders);
          updateWeaponCooldowns(serverActor, cmd.fire, PHYSICS.FIXED_DT);
        }

        // Server broadcasts snapshot at 20 Hz
        if (tick % 3 === 0) {
          inFlightToClient.push({
            deliverTick: tick + oneWayTicks,
            ackSeq: serverLastSeq,
            snap: actorToSnapshot(serverActor),
          });
        }

        // Client receives snapshots & reconciles
        for (let i = inFlightToClient.length - 1; i >= 0; i--) {
          if (inFlightToClient[i].deliverTick <= tick) {
            const s = inFlightToClient.splice(i, 1)[0];
            const res = predictor.reconcile(clientActor, s.snap, s.ackSeq, colliders);
            maxErrorM = Math.max(maxErrorM, res.errorMeters);
          }
        }

        predictor.decayRenderOffset(PHYSICS.FIXED_DT);
      }

      // Ski chain engaged cleanly and never diverged into a hard snap
      expect(maxSkiChain).toBeGreaterThanOrEqual(2);
      expect(maxErrorM).toBeLessThan(3.0);
    }
  );

  it('smooths disc-boost corrections (0.05..6m) and hard-snaps respawns (> 6m)', () => {
    const predictor = new ClientPredictor();
    const actor = makeActor(0, 100);
    predictor.recordAndPredict(
      actor,
      { forward: 1, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: false },
      PHYSICS.FIXED_DT,
      colliders
    );

    // 1. Mid-range 2.2m disc-boost offset -> accumulates into renderErrorOffset and decays smoothly
    const boosted = actorToSnapshot(actor);
    boosted.pos.y += 2.2;
    const resSmooth = predictor.reconcile(actor, boosted, 1, colliders);
    expect(resSmooth.snapped).toBe(false);
    expect(Math.abs(predictor.renderErrorOffset.y)).toBeCloseTo(2.2, 2);

    predictor.decayRenderOffset(0.1);
    expect(Math.abs(predictor.renderErrorOffset.y)).toBeLessThan(0.7);

    // 2. Teleport / respawn > 6m -> snaps immediately and zeroes renderErrorOffset
    const respawned = actorToSnapshot(actor);
    respawned.pos.z += 45.0;
    const resSnap = predictor.reconcile(actor, respawned, 1, colliders);
    expect(resSnap.snapped).toBe(true);
    expect(predictor.renderErrorOffset.x).toBe(0);
    expect(predictor.renderErrorOffset.y).toBe(0);
    expect(predictor.renderErrorOffset.z).toBe(0);
  });

  it('spawns cosmetic local projectiles (id < 0) and reconciles them when server projectile arrives', () => {
    const predictor = new ClientPredictor();
    const actor = makeActor(0, 100);

    const { firedCosmetic } = predictor.recordAndPredict(
      actor,
      { forward: 0, right: 0, jumpPressed: false, jet: false, yaw: 0, pitch: 0, fire: true },
      PHYSICS.FIXED_DT,
      colliders
    );
    expect(firedCosmetic).not.toBeNull();
    expect(firedCosmetic!.id).toBeLessThan(0);
    expect(predictor.getCosmeticProjectiles().length).toBe(1);

    predictor.stepCosmeticProjectiles(PHYSICS.FIXED_DT);
    expect(predictor.getCosmeticProjectiles().length).toBe(1);

    // Matching server projectile arrives -> cosmetic projectile removed
    predictor.reconcileCosmeticProjectiles(
      [
        {
          id: 42,
          weapon: 'discus',
          ownerSlotId: 0,
          team: 'crimson_talon',
          bouncesLeft: 0,
          pos: { ...firedCosmetic!.pos },
          vel: { ...firedCosmetic!.vel },
          age: 0.02,
        },
      ],
      0
    );
    expect(predictor.getCosmeticProjectiles().length).toBe(0);
  });
});
