import { describe, expect, it } from 'vitest';
import { computeBotInput, createTeamBots } from '../bots';
import { BASES, createBaseColliders, CTF, MAP, PHYSICS, WEAPONS } from '../config';
import { DEFAULT_MAP } from '../maps';
import { createCtfState, dropFlagForActor, stepCtf, type CtfEvent } from '../ctf';
import { getLookDirection, stepActorPhysics } from '../physics';
import { getHeight } from '../terrain';
import type { ActorState, ProjectileState, Team } from '../types';
import { computeInheritedVelocity, stepProjectiles, tryFireWeapon, updateWeaponCooldowns } from '../weapons';

function makeCombatant(id: string, team: Team, pos = BASES[team].center): ActorState {
  return {
    id,
    name: id,
    team,
    controller: id === 'player' ? 'human' : 'bot',
    isPlayer: id === 'player',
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
    pos: { x: pos.x, y: pos.y, z: pos.z },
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

describe('CTF flag state machine, repair pads, velocity inheritance & AI cappers', () => {
  it('handles grab -> drop -> friendly touch return -> capture lifecycle', () => {
    const ctf = createCtfState();
    const ctPlayer = makeCombatant('player', 'crimson_talon', BASES.azure_spire.flagStand);
    const asDefender = makeCombatant('as_def', 'azure_spire', { x: 50, y: 12, z: 0 });

    // 1. Crimson Talon player touches Azure Spire flag -> GRAB
    let events = stepCtf(ctf, [ctPlayer, asDefender], PHYSICS.FIXED_DT);
    expect(ctf.flags.azure_spire.status).toBe('CARRIED');
    expect(ctf.flags.azure_spire.carrierId).toBe('player');
    expect(events.some((e) => e.type === 'flag_grab')).toBe(true);

    // 2. Carrier dies -> flag drops at carrier position
    ctPlayer.pos = { x: 0, y: getHeight(0, 40), z: 40 };
    ctPlayer.vel = { x: 0, y: 0, z: 20 };
    ctPlayer.alive = false;
    const dropEvents: CtfEvent[] = [];
    dropFlagForActor(ctf, ctPlayer, dropEvents);
    expect(ctf.flags.azure_spire.status).toBe('DROPPED');
    expect(dropEvents.some((e) => e.type === 'flag_drop' && !e.autoReturned)).toBe(true);

    // 3. Azure Spire defender touches dropped AS flag -> instant RETURN
    asDefender.pos = { ...ctf.flags.azure_spire.pos };
    events = stepCtf(ctf, [ctPlayer, asDefender], PHYSICS.FIXED_DT);
    expect(ctf.flags.azure_spire.status).toBe('AT_BASE');
    expect(events.some((e) => e.type === 'flag_return')).toBe(true);

    // 4. Player revives, grabs AS flag, brings to CT stand while CT flag is AT_BASE -> CAPTURE
    ctPlayer.alive = true;
    ctPlayer.pos = { ...BASES.azure_spire.flagStand };
    stepCtf(ctf, [ctPlayer, asDefender], PHYSICS.FIXED_DT);
    expect(ctf.flags.azure_spire.status).toBe('CARRIED');

    ctPlayer.pos = { ...BASES.crimson_talon.flagStand };
    events = stepCtf(ctf, [ctPlayer, asDefender], PHYSICS.FIXED_DT);
    expect(ctf.score.crimson_talon).toBe(1);
    expect(ctPlayer.caps).toBe(1);
    expect(ctf.flags.azure_spire.status).toBe('AT_BASE');
    expect(events.some((e) => e.type === 'flag_capture')).toBe(true);
  });

  it('blocks capture while home flag is away from base', () => {
    const ctf = createCtfState();
    const ctCapper = makeCombatant('ct_cap', 'crimson_talon', BASES.azure_spire.flagStand);
    const asCapper = makeCombatant('as_cap', 'azure_spire', BASES.crimson_talon.flagStand);

    // Both teams grab enemy flags
    stepCtf(ctf, [ctCapper, asCapper], PHYSICS.FIXED_DT);
    expect(ctf.flags.azure_spire.status).toBe('CARRIED');
    expect(ctf.flags.crimson_talon.status).toBe('CARRIED');

    // CT capper reaches home stand while CT flag is still taken -> must NOT score
    ctCapper.pos = { ...BASES.crimson_talon.flagStand };
    stepCtf(ctf, [ctCapper, asCapper], PHYSICS.FIXED_DT);
    expect(ctf.score.crimson_talon).toBe(0);
    expect(ctf.flags.azure_spire.status).toBe('CARRIED');
  });

  it('auto-returns flag dropped out of bounds and after 30s drop timeout', () => {
    const ctf = createCtfState();
    const ctCapper = makeCombatant('ct_cap', 'crimson_talon', BASES.azure_spire.flagStand);
    stepCtf(ctf, [ctCapper], PHYSICS.FIXED_DT);

    // Drop out of bounds -> immediate auto-return
    ctCapper.pos = { x: MAP.SOFT_BOUNDARY + 12, y: 20, z: 0 };
    const oobEvents: CtfEvent[] = [];
    dropFlagForActor(ctf, ctCapper, oobEvents);
    expect(ctf.flags.azure_spire.status).toBe('AT_BASE');
    expect(oobEvents.some((e) => e.type === 'flag_return')).toBe(true);

    // Grab again and drop in-bounds -> auto-return after 30s
    ctCapper.pos = { ...BASES.azure_spire.flagStand };
    stepCtf(ctf, [ctCapper], PHYSICS.FIXED_DT);
    ctCapper.pos = { x: 0, y: 15, z: 0 };
    dropFlagForActor(ctf, ctCapper, []);
    expect(ctf.flags.azure_spire.status).toBe('DROPPED');

    // Advance 30.1 seconds
    let returned = false;
    for (let i = 0; i < 31; i++) {
      const evs = stepCtf(ctf, [], 1.0);
      if (evs.some((e) => e.type === 'flag_return')) returned = true;
    }
    expect(returned).toBe(true);
    expect(ctf.flags.azure_spire.status).toBe('AT_BASE');
  });

  it('heals +35 HP/s and refills ammo on friendly repair pad', () => {
    const ctf = createCtfState();
    const player = makeCombatant('player', 'crimson_talon', BASES.crimson_talon.repairPad);
    player.health = 40;
    player.ammo.discus = 2;
    player.ammo.chaingun = 10;

    stepCtf(ctf, [player], 1.0);
    expect(player.health).toBeCloseTo(75, 2);
    expect(player.ammo.discus).toBe(WEAPONS.discus.maxAmmo);
    expect(player.ammo.chaingun).toBe(WEAPONS.chaingun.maxAmmo);
  });

  it('declares match winner at 5 flag captures', () => {
    const ctf = createCtfState();
    ctf.score.crimson_talon = CTF.WIN_SCORE - 1;
    const player = makeCombatant('player', 'crimson_talon', BASES.azure_spire.flagStand);
    stepCtf(ctf, [player], PHYSICS.FIXED_DT);
    player.pos = { ...BASES.crimson_talon.flagStand };
    const events = stepCtf(ctf, [player], PHYSICS.FIXED_DT);

    expect(ctf.score.crimson_talon).toBe(CTF.WIN_SCORE);
    expect(ctf.winner).toBe('crimson_talon');
    expect(events.some((e) => e.type === 'match_end' && e.winner === 'crimson_talon')).toBe(true);
  });

  it('preserves 50% velocity inheritance across all three weapons', () => {
    const vel = { x: -30, y: 12, z: 50 };
    const dir = { x: 1, y: 0, z: 0 };

    const disc = computeInheritedVelocity(dir, WEAPONS.discus.muzzleSpeed, vel, 0.5);
    const cg = computeInheritedVelocity(dir, WEAPONS.chaingun.muzzleSpeed, vel, 0.5);
    const gl = computeInheritedVelocity(dir, WEAPONS.grenade.muzzleSpeed, vel, 0.5);

    expect(disc).toEqual({ x: WEAPONS.discus.muzzleSpeed - 15, y: 6, z: 25 });
    expect(cg).toEqual({ x: WEAPONS.chaingun.muzzleSpeed - 15, y: 6, z: 25 });
    expect(gl).toEqual({ x: WEAPONS.grenade.muzzleSpeed - 15, y: 6, z: 25 });
  });

  it('AI capper bots ski at high speed, grab enemy flags, and score captures', () => {
    const ctf = createCtfState();
    const bots = createTeamBots();
    const colliders = DEFAULT_MAP.createColliders();
    const projectiles: ProjectileState[] = [];
    const nextId = { value: 1 };

    let grabs = 0;
    let captures = 0;
    let peakBotSpeed = 0;

    // Simulate 120s of 5v5 AI play at 60Hz
    const totalSteps = 210 * 60;
    for (let step = 0; step < totalSteps && ctf.winner === null; step++) {
      for (let i = 0; i < bots.length; i++) {
        const bot = bots[i];
        if (!bot.alive) {
          bot.respawnTimer = Math.max(0, bot.respawnTimer - PHYSICS.FIXED_DT);
          if (bot.respawnTimer <= 0) {
            const sp = BASES[bot.team].spawns[i % BASES[bot.team].spawns.length];
            bot.pos = { x: sp.x, y: sp.y, z: sp.z };
            bot.vel = { x: 0, y: 0, z: 0 };
            bot.grounded = true;
            bot.skiing = false;
            bot.jetting = false;
            bot.jumpBufferTimer = 0;
            bot.coyoteTimer = 0;
            bot.skiPulseTimer = 0;
            bot.skiChainTimer = 0;
            bot.skiChain = 0;
            bot.alive = true;
            bot.health = bot.maxHealth;
            bot.energy = PHYSICS.MAX_ENERGY;
            bot.ammo.discus = WEAPONS.discus.maxAmmo;
            bot.ammo.chaingun = WEAPONS.chaingun.maxAmmo;
            bot.ammo.grenade = WEAPONS.grenade.maxAmmo;
            bot.botWaypointIndex = 0;
          }
          continue;
        }
        const input = computeBotInput(bot, bots, ctf, PHYSICS.FIXED_DT);
        stepActorPhysics(bot, input, PHYSICS.FIXED_DT, colliders);
        updateWeaponCooldowns(bot, input.fire, PHYSICS.FIXED_DT);
        if (input.fire) {
          tryFireWeapon(bot, getLookDirection(bot.yaw, bot.pitch), projectiles, nextId, [], () => 0.5);
        }
        const spd = Math.hypot(bot.vel.x, bot.vel.y, bot.vel.z);
        if (spd > peakBotSpeed) peakBotSpeed = spd;
      }

      const projEvents = stepProjectiles(projectiles, bots, colliders, PHYSICS.FIXED_DT);
      for (const ev of projEvents) {
        if (ev.type === 'kill') {
          const victim = bots.find((b) => b.id === ev.victimId);
          if (victim) dropFlagForActor(ctf, victim, [], colliders);
        }
      }

      const ctfEvents = stepCtf(ctf, bots, PHYSICS.FIXED_DT, colliders);
      for (const ev of ctfEvents) {
        if (ev.type === 'flag_grab') grabs++;
        if (ev.type === 'flag_capture') captures++;
      }
    }

    expect(peakBotSpeed).toBeGreaterThan(35);
    expect(grabs).toBeGreaterThan(0);
    expect(captures).toBeGreaterThan(0);
  }, 15_000);

  it('settles dropped flags on top of elevated base platforms and keeps them out of tower walls', () => {
    const colliders = createBaseColliders();
    const ctf = createCtfState();
    const stand = BASES.azure_spire.flagStand; // platform topY = 16.4, terrain = 12.0

    // Carrier grabs Azure Spire flag and dies right on the elevated flag platform
    const ctCarrier = makeCombatant('ct_cap', 'crimson_talon', stand);
    stepCtf(ctf, [ctCarrier], PHYSICS.FIXED_DT, colliders);
    expect(ctf.flags.azure_spire.status).toBe('CARRIED');

    ctCarrier.alive = false;
    ctCarrier.vel = { x: 0, y: 0, z: 0 };
    dropFlagForActor(ctf, ctCarrier, [], colliders);

    // Simulate 2 seconds so the dropped flag arcs up and settles
    for (let i = 0; i < 120; i++) {
      stepCtf(ctf, [ctCarrier], PHYSICS.FIXED_DT, colliders);
    }

    expect(ctf.flags.azure_spire.status).toBe('DROPPED');
    // Must rest on platform top (16.4 + 0.1 = 16.5), NOT buried at terrain (12.1)
    expect(ctf.flags.azure_spire.pos.y).toBeCloseTo(stand.y + 0.1, 1);

    // Defender standing on the platform can immediately return it
    const asDefender = makeCombatant('as_def', 'azure_spire', stand);
    const retEvents = stepCtf(ctf, [asDefender], PHYSICS.FIXED_DT, colliders);
    expect(ctf.flags.azure_spire.status).toBe('AT_BASE');
    expect(retEvents.some((e) => e.type === 'flag_return')).toBe(true);

    // Carrier dies right beside a watch tower moving horizontally into it -> flag stays outside tower
    const tower = colliders.boxes.find((b) => b.id === 'azure_spire_tower_0')!;
    ctCarrier.alive = true;
    ctCarrier.pos = { ...stand };
    stepCtf(ctf, [ctCarrier], PHYSICS.FIXED_DT, colliders);
    ctCarrier.pos = { x: tower.minX - 0.8, y: tower.minY, z: (tower.minZ + tower.maxZ) * 0.5 };
    ctCarrier.vel = { x: 25, y: 0, z: 0 };
    ctCarrier.alive = false;
    dropFlagForActor(ctf, ctCarrier, [], colliders);

    for (let i = 0; i < 120; i++) {
      stepCtf(ctf, [ctCarrier], PHYSICS.FIXED_DT, colliders);
    }
    const fPos = ctf.flags.azure_spire.pos;
    const insideTower =
      fPos.x > tower.minX &&
      fPos.x < tower.maxX &&
      fPos.z > tower.minZ &&
      fPos.z < tower.maxZ &&
      fPos.y < tower.maxY;
    expect(insideTower).toBe(false);
  });
});
