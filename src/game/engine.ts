import * as THREE from 'three';
import type { GameAssets } from './assets';
import { SoundEngine } from './audio';
import { resolveVoicePersona, VoiceCommsEngine } from './voice';
import { computeBotInput, createTeamBots } from './bots';
import { BASES, CTF, PHYSICS, WEAPON_ORDER, WEAPONS } from './config';
import {
  createCtfState,
  dropFlagForActor,
  stepCtf,
  type CtfEvent,
  type CtfState,
} from './ctf';
import { clampDelta, getLookDirection, stepActorPhysics } from './physics';
import { getSurfaceType } from './surface';
import { getHeight } from './terrain';
import type {
  ActorState,
  AudioSettings,
  FeedEvent,
  GraphicsQuality,
  HudSnapshot,
  IffMarker,
  MoveInput,
  ProjectileState,
  Team,
  Vec3,
  WeaponId,
} from './types';
import {
  stepProjectiles,
  tryFireWeapon,
  updateWeaponCooldowns,
  type WeaponEvent,
} from './weapons';
import { GameWorld, type CameraFxOffsets, type TestFxKind } from './world';
import { HudRenderer } from '../ui/hud';

export interface EngineCallbacks {
  onPauseChange: (paused: boolean) => void;
  onMatchEnd: (winner: string, summary: string) => void;
}

const COMMS_LINES: Record<string, { text: string; lineId: string }> = {
  KeyS: { text: 'Scrap!', lineId: 'quick_comms_01' },
  KeyC: { text: 'I have the flag—cover me!', lineId: 'quick_comms_02' },
  KeyD: { text: 'Defend our flag!', lineId: 'quick_comms_03' },
  KeyT: { text: 'Thanks—owe you one!', lineId: 'quick_comms_04' },
  KeyA: { text: 'Attack their base!', lineId: 'quick_comms_05' },
  KeyH: { text: 'Need cover, coming in hot!', lineId: 'quick_comms_06' },
};

const REPAIR_PADS: Vec3[] = [
  BASES.crimson_talon.repairPad,
  BASES.azure_spire.repairPad,
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly world: GameWorld;
  private readonly hud: HudRenderer;
  private readonly sound: SoundEngine;
  private readonly voice: VoiceCommsEngine;
  private readonly callbacks: EngineCallbacks;

  private readonly keys = new Set<string>();
  private jumpTapQueued = false;
  private mouseLeft = false;
  private mouseRight = false;
  private sensitivity = 1.0;

  private running = false;
  private paused = true;
  private matchOver = false;
  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;

  private player!: ActorState;
  private actors: ActorState[] = [];
  private projectiles: ProjectileState[] = [];
  private ctf!: CtfState;

  private nextProjId = { value: 1 };
  private nextFeedId = 1;
  private spawnCounter = 0;

  private feed: FeedEvent[] = [];
  private hitmarkerTimer = 0;
  private hitmarkerAirshot = false;
  private killConfirmTimer = 0;
  private damageIndicatorAngle = 0;
  private damageIndicatorTimer = 0;
  private bannerText = '';
  private bannerTimer = 0;
  private commsOpen = false;
  private scoreboardVisible = false;

  // Player foley / VFX edge trackers
  private prevYaw = 0;
  private footstepDist = 0;
  private dryFireTimer = 0;
  private playerSkiSprayAccum = 0;
  private playerJetEmberAccum = 0;
  private repairMoteAccum = 0;
  private playerHealing = false;

  // Reusable camera basis scratch vectors for 3D AudioListener sync
  private readonly tmpCamFwd = new THREE.Vector3();
  private readonly tmpCamUp = new THREE.Vector3();
  private readonly tmpListenerPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly tmpListenerFwd: Vec3 = { x: 0, y: 0, z: -1 };
  private readonly tmpListenerUp: Vec3 = { x: 0, y: 1, z: 0 };

  constructor(
    canvas: HTMLCanvasElement,
    renderer: THREE.WebGLRenderer,
    hudRoot: HTMLElement,
    assets: GameAssets,
    callbacks: EngineCallbacks
  ) {
    this.canvas = canvas;
    this.world = new GameWorld(renderer, assets);
    this.hud = new HudRenderer(hudRoot);
    this.sound = new SoundEngine();
    this.voice = new VoiceCommsEngine(this.sound);
    this.voice.prefetch();
    this.callbacks = callbacks;

    this.world.registerDebugHooks({
      getAudioTelemetry: () => this.sound.getTelemetry(),
      triggerTestFx: (kind) => this.handleDebugTriggerTestFx(kind),
    });

    this.resetMatchState();
    this.syncCamera({ roll: 0, shakePitch: 0, shakeYaw: 0, shakeRoll: 0, dipY: 0 });
    this.world.updateSunShadowFocus(this.player.pos);
    this.world.syncActors(this.actors, 0);
    this.world.syncFlags(this.ctf.flags, 0);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
    this.bindEvents();
  }

  private handleDebugTriggerTestFx(kind: TestFxKind): void {
    this.world.camera.getWorldDirection(this.tmpCamFwd);
    const camPos = this.world.camera.position;
    if (kind === 'discus_blast' || kind === 'grenade_blast') {
      const dist = kind === 'grenade_blast' ? 18 : 16;
      const x = camPos.x + this.tmpCamFwd.x * dist;
      const z = camPos.z + this.tmpCamFwd.z * dist;
      const y = getHeight(x, z) + 0.15;
      const pos: Vec3 = { x, y, z };
      const weapon: WeaponId = kind === 'grenade_blast' ? 'grenade' : 'discus';
      const surface = getSurfaceType(pos, this.world.colliders);
      this.world.spawnExplosion(pos, weapon === 'grenade' ? 9.5 : 8.5, weapon, { x: 0, y: 1, z: 0 }, surface);
      this.world.vfx.addTrauma(weapon === 'grenade' ? 0.55 : 0.38);
      this.sound.playExplosion(pos, this.player.pos, weapon === 'grenade');
    } else if (kind === 'voice_comm') {
      const speaker = this.actors.find((a) => !a.isPlayer && a.alive) ?? this.player;
      this.voice.trigger(
        {
          actorId: speaker.id,
          actorName: speaker.name,
          team: speaker.team,
          role: speaker.isPlayer ? 'player' : speaker.role,
          category: 'flag_grab',
          pos: speaker.pos,
          isPlayer: speaker.isPlayer,
        },
        this.player.pos
      );
    } else if (kind === 'chaingun_fire') {
      this.player.weapon = 'chaingun';
      this.player.chaingunSpin = WEAPONS.chaingun.spinUp;
      for (let k = 0; k < 7; k++) {
        this.world.spawnMuzzleFlashForPlayer('chaingun');
      }
      this.world.triggerWeaponRecoil(0.04, 'chaingun');
    } else if (kind === 'skyshot') {
      this.hitmarkerTimer = 0.45;
      this.hitmarkerAirshot = true;
      this.killConfirmTimer = 0.45;
      this.bannerText = 'SKYSHOT!';
      this.bannerTimer = 2.2;
      this.sound.playAirshotChime();
      this.sound.playKillConfirm();
    } else if (kind === 'damage_left') {
      this.damageIndicatorAngle = -Math.PI / 2;
      this.damageIndicatorTimer = 0.85;
      this.world.vfx.addTrauma(0.36);
      this.sound.playDamageTaken(40);
    }
    this.world.updateVfx(1 / 60);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
  }

  private createPlayer(): ActorState {
    const spawn = BASES.crimson_talon.spawns[0];
    const groundY = getHeight(spawn.x, spawn.z);
    return {
      id: 'player',
      name: 'You',
      team: 'crimson_talon',
      isPlayer: true,
      role: 'capper',
      pos: { x: spawn.x, y: Math.max(spawn.y, groundY), z: spawn.z },
      vel: { x: 0, y: 0, z: 0 },
      yaw: 0,
      pitch: -0.05,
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
      },
      kills: 0,
      deaths: 0,
      caps: 0,
      outOfBounds: false,
      botTimer: 0,
      botWaypointIndex: 0,
    };
  }

  private resetMatchState(): void {
    this.matchOver = false;
    this.player = this.createPlayer();
    const bots = createTeamBots();
    this.actors = [this.player, ...bots];
    this.projectiles = [];
    this.ctf = createCtfState();
    this.feed = [];
    this.hitmarkerTimer = 0;
    this.hitmarkerAirshot = false;
    this.killConfirmTimer = 0;
    this.damageIndicatorTimer = 0;
    this.damageIndicatorAngle = 0;
    this.bannerTimer = 0;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.jumpTapQueued = false;
    this.accumulator = 0;

    this.prevYaw = this.player.yaw;
    this.footstepDist = 0;
    this.dryFireTimer = 0;
    this.playerHealing = false;

    this.world.vfx.clearAll();
    this.voice.reset();
    this.pushFeed('CTF Match Started — First to 5 Captures!', 'alert');
  }

  private respawnActor(actor: ActorState): void {
    const spawns = BASES[actor.team].spawns;
    const sp = spawns[this.spawnCounter++ % spawns.length];
    const gy = getHeight(sp.x, sp.z);
    actor.pos.x = sp.x;
    actor.pos.y = Math.max(sp.y, gy);
    actor.pos.z = sp.z;
    actor.vel.x = 0;
    actor.vel.y = 0;
    actor.vel.z = 0;
    actor.yaw = actor.team === 'crimson_talon' ? 0 : Math.PI;
    actor.pitch = 0;
    actor.grounded = true;
    actor.skiing = false;
    actor.jetting = false;
    actor.jumpBufferTimer = 0;
    actor.coyoteTimer = 0;
    actor.skiPulseTimer = 0;
    actor.skiChainTimer = 0;
    actor.skiChain = 0;
    actor.energy = PHYSICS.MAX_ENERGY;
    actor.jetRechargeTimer = 0;
    actor.health = actor.maxHealth;
    actor.alive = true;
    actor.respawnTimer = 0;
    actor.weaponCooldown = 0;
    actor.chaingunSpin = 0;
    actor.ammo.discus = WEAPONS.discus.maxAmmo;
    actor.ammo.chaingun = WEAPONS.chaingun.maxAmmo;
    actor.ammo.grenade = WEAPONS.grenade.maxAmmo;
    actor.botWaypointIndex = 0;

    if (actor.isPlayer) {
      this.damageIndicatorTimer = 0;
      this.sound.playRespawn();
    }
  }

  private pushFeed(text: string, kind: FeedEvent['kind'] = 'normal'): void {
    this.feed.unshift({ id: this.nextFeedId++, text, kind, timeLeft: 6.0 });
    if (this.feed.length > 6) this.feed.length = 6;
  }

  private bindEvents(): void {
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('wheel', this.handleWheel, { passive: true });
    window.addEventListener('contextmenu', this.handleContextMenu);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
  }

  private readonly handleResize = (): void => {
    this.world.resize();
  };

  private readonly handleVisibilityChange = (): void => {
    this.sound.setDocumentHidden(document.hidden);
  };

  private readonly handleWindowBlur = (): void => {
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.scoreboardVisible = false;
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    if (!this.paused) e.preventDefault();
  };

  private switchPlayerWeapon(nextWeapon: WeaponId): void {
    if (this.player.weapon === nextWeapon) return;
    this.player.weapon = nextWeapon;
    this.sound.playWeaponSwitch(nextWeapon);
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (this.paused) return;

    if (e.code === 'Space' || e.code === 'Tab') {
      e.preventDefault();
    }

    if (e.code === 'Escape') {
      this.pause();
      return;
    }

    if (e.code === 'Tab') {
      this.scoreboardVisible = true;
      return;
    }

    if (!e.repeat) {
      if (this.commsOpen && COMMS_LINES[e.code]) {
        const entry = COMMS_LINES[e.code];
        this.commsOpen = false;
        this.pushFeed(`[COMMS] You: "${entry.text}"`, 'comms');
        this.voice.trigger(
          {
            actorId: this.player.id,
            actorName: 'You',
            team: this.player.team,
            role: 'player',
            category: 'quick_comms',
            pos: this.player.pos,
            isPlayer: true,
            preferredLineId: entry.lineId,
          },
          this.player.pos
        );
        return;
      }
      if (e.code === 'KeyV') {
        this.commsOpen = !this.commsOpen;
        return;
      }
      if (e.code === 'KeyM') {
        this.sound.toggleMute();
        return;
      }
      if (e.code === 'Space') {
        this.jumpTapQueued = true;
      }
    }

    this.keys.add(e.code);

    if (e.code === 'Digit1') this.switchPlayerWeapon('discus');
    if (e.code === 'Digit2') this.switchPlayerWeapon('chaingun');
    if (e.code === 'Digit3') this.switchPlayerWeapon('grenade');
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Tab') {
      this.scoreboardVisible = false;
    }
    this.keys.delete(e.code);
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.paused) return;
    if (document.pointerLockElement !== this.canvas && e.target === this.canvas) {
      this.requestPointerLockSafe();
    }
    if (e.button === 0) this.mouseLeft = true;
    if (e.button === 2) this.mouseRight = true;
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) this.mouseLeft = false;
    if (e.button === 2) this.mouseRight = false;
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (this.paused || document.pointerLockElement !== this.canvas) return;
    const scale = 0.0022 * this.sensitivity;
    this.player.yaw -= e.movementX * scale;
    this.player.pitch = Math.max(
      -Math.PI / 2 + 0.04,
      Math.min(Math.PI / 2 - 0.04, this.player.pitch - e.movementY * scale)
    );
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (this.paused) return;
    const idx = WEAPON_ORDER.indexOf(this.player.weapon);
    const dir = e.deltaY > 0 ? 1 : -1;
    const next = (idx + dir + WEAPON_ORDER.length) % WEAPON_ORDER.length;
    this.switchPlayerWeapon(WEAPON_ORDER[next]);
  };

  private readonly handlePointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    if (!locked && !this.paused && !this.matchOver) {
      this.pause();
    }
  };

  setSensitivity(value: number): void {
    this.sensitivity = value;
  }

  setFov(fov: number): void {
    this.world.setFov(fov);
  }

  setQuality(quality: GraphicsQuality): void {
    this.world.setQuality(quality);
    if (this.paused) {
      this.world.render();
    }
  }

  setAudioSettings(partial: Partial<AudioSettings>): void {
    this.sound.setSettings(partial);
  }

  getAudioSettings(): AudioSettings {
    return this.sound.getSettings();
  }

  start(): void {
    this.paused = false;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.sound.unlock();
    this.voice.ensureLoaded();
    const lead = this.actors.find((a) => !a.isPlayer && a.team === this.player.team && a.alive);
    if (lead) {
      this.voice.trigger({ actorId: lead.id, actorName: lead.name, team: lead.team, role: lead.role, category: 'deploy', pos: lead.pos }, this.player.pos);
    }
    this.sound.setPaused(false);
    this.requestPointerLockSafe();
    this.callbacks.onPauseChange(false);

    if (!this.running) {
      this.running = true;
      this.lastTime = performance.now();
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  pause(): void {
    this.paused = true;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.sound.setPaused(true);
    this.callbacks.onPauseChange(true);
  }

  restart(): void {
    this.accumulator = 0;
    this.resetMatchState();
    this.start();
  }

  dispose(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('contextmenu', this.handleContextMenu);
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.voice.dispose();
    this.sound.dispose();
    this.world.dispose();
  }

  private requestPointerLockSafe(): void {
    try {
      if (document.pointerLockElement !== this.canvas && this.canvas.requestPointerLock) {
        const res = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      }
    } catch {
      // Ignore pointer lock errors
    }
  }

  private exitPointerLockSafe(): void {
    try {
      if (document.pointerLockElement && document.exitPointerLock) {
        document.exitPointerLock();
      }
    } catch {
      // Ignore pointer lock exit errors
    }
  }

  private getPlayerInput(): MoveInput {
    const forward = (this.keys.has('KeyW') ? 1 : 0) - (this.keys.has('KeyS') ? 1 : 0);
    const right = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const jumpPressed = this.jumpTapQueued;
    this.jumpTapQueued = false;
    return {
      forward,
      right,
      jumpPressed,
      jet: this.mouseRight || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      yaw: this.player.yaw,
      pitch: this.player.pitch,
      fire: this.mouseLeft,
    };
  }

  private findActorById(id: string): ActorState | undefined {
    for (let i = 0; i < this.actors.length; i++) {
      if (this.actors[i].id === id) return this.actors[i];
    }
    return undefined;
  }

  private computeRelativeDamageAngle(sourcePos: Vec3): number {
    const dx = sourcePos.x - this.player.pos.x;
    const dz = sourcePos.z - this.player.pos.z;
    const fwdX = -Math.sin(this.player.yaw);
    const fwdZ = -Math.cos(this.player.yaw);
    const rightX = Math.cos(this.player.yaw);
    const rightZ = -Math.sin(this.player.yaw);
    const dotFwd = dx * fwdX + dz * fwdZ;
    const dotRight = dx * rightX + dz * rightZ;
    return Math.atan2(dotRight, dotFwd);
  }

  private handleWeaponEvents(events: WeaponEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'fire') {
        const isLocal = ev.shooterId === this.player.id;
        if (isLocal) {
          this.world.triggerWeaponRecoil(ev.weapon === 'chaingun' ? 0.03 : 0.095, ev.weapon);
          this.world.spawnMuzzleFlashForPlayer(ev.weapon);
          const fireTrauma =
            ev.weapon === 'grenade' ? 0.2 : ev.weapon === 'discus' ? 0.16 : 0.045;
          this.world.vfx.addTrauma(fireTrauma);
        } else {
          const shooter = this.findActorById(ev.shooterId);
          const dir = shooter ? getLookDirection(shooter.yaw, shooter.pitch) : { x: 0, y: 0, z: -1 };
          this.world.triggerActorRecoil(ev.shooterId, ev.weapon === 'chaingun' ? 0.35 : 0.92);
          this.world.spawnMuzzleFlashForActor(ev.shooterId, ev.pos, dir, ev.weapon);
          if (shooter && Math.random() < 0.14) {
            this.voice.trigger(
              {
                actorId: shooter.id,
                actorName: shooter.name,
                team: shooter.team,
                role: shooter.role,
                category: 'engage',
                pos: shooter.pos,
              },
              this.player.pos
            );
          }
        }
        this.sound.playWeaponFire(ev.weapon, ev.pos, this.player.pos, isLocal);
      } else if (ev.type === 'bounce') {
        this.sound.playBounce(ev.pos, this.player.pos, ev.surface ?? 'rock');
      } else if (ev.type === 'explode') {
        const normal = ev.normal ?? { x: 0, y: 1, z: 0 };
        const surface = ev.surface ?? getSurfaceType(ev.pos, this.world.colliders);
        this.world.spawnExplosion(ev.pos, ev.radius, ev.weapon, normal, surface);
        if (ev.radius > 0) {
          const heavy = ev.weapon === 'grenade';
          this.sound.playExplosion(ev.pos, this.player.pos, heavy);
          const dist = Math.hypot(
            ev.pos.x - this.player.pos.x,
            ev.pos.y - this.player.pos.y,
            ev.pos.z - this.player.pos.z
          );
          if (dist < 36) {
            const norm = 1 - dist / 36;
            this.world.vfx.addTrauma(norm * norm * (heavy ? 0.65 : 0.42));
          }
        } else {
          this.sound.playBulletImpact(ev.pos, surface);
        }
      } else if (ev.type === 'hit') {
        if (ev.attackerId === this.player.id && ev.victimId !== this.player.id) {
          this.hitmarkerTimer = 0.24;
          this.hitmarkerAirshot = ev.airshot;
          if (ev.airshot) {
            this.bannerText = 'SKYSHOT!';
            this.bannerTimer = 2.2;
            this.sound.playAirshotChime();
            const victim = this.findActorById(ev.victimId);
            this.pushFeed(
              `SKYSHOT! You mid-aired ${victim?.name ?? 'enemy'}!`,
              'airshot'
            );
          } else {
            this.sound.playHitmarker(ev.direct);
          }
        }
        if (ev.victimId === this.player.id) {
          this.sound.playDamageTaken(ev.damage);
          this.world.vfx.addTrauma(clamp(ev.damage / 75, 0.12, 0.55));
          const src = ev.shooterPos ?? this.findActorById(ev.attackerId)?.pos;
          if (src && ev.attackerId !== this.player.id) {
            this.damageIndicatorAngle = this.computeRelativeDamageAngle(src);
            this.damageIndicatorTimer = 0.85;
          }
        } else {
          const victim = this.findActorById(ev.victimId);
          const src = ev.shooterPos ?? this.findActorById(ev.attackerId)?.pos;
          if (victim) {
            const dx = src ? victim.pos.x - src.x : 0;
            const dz = src ? victim.pos.z - src.z : 1;
            this.world.triggerActorHitFlinch(victim.id, dx, dz, clamp(ev.damage / 55, 0.35, 1.0));
            if (victim.alive && victim.health < 35) {
              this.voice.trigger(
                {
                  actorId: victim.id,
                  actorName: victim.name,
                  team: victim.team,
                  role: victim.role,
                  category: 'under_fire',
                  pos: victim.pos,
                },
                this.player.pos
              );
            }
          }
        }
      } else if (ev.type === 'kill') {
        const attacker = this.findActorById(ev.attackerId);
        const victim = this.findActorById(ev.victimId);
        if (attacker && victim && attacker.id !== victim.id) {
          attacker.kills += 1;
          if (attacker.id === this.player.id) {
            this.killConfirmTimer = 0.45;
            this.hitmarkerTimer = Math.max(this.hitmarkerTimer, 0.35);
            this.sound.playKillConfirm();
          }
          this.voice.trigger(
            {
              actorId: attacker.id,
              actorName: attacker.isPlayer ? 'You' : attacker.name,
              team: attacker.team,
              role: attacker.isPlayer ? 'player' : attacker.role,
              category: ev.airshot ? 'skyshot' : 'kill',
              pos: attacker.pos,
              isPlayer: attacker.isPlayer,
            },
            this.player.pos
          );
        }
        if (victim) {
          if (victim.id === this.player.id) {
            this.sound.playDeath();
            this.damageIndicatorTimer = 0;
          }
          const dropEvents: CtfEvent[] = [];
          dropFlagForActor(this.ctf, victim, dropEvents, this.world.colliders);
          this.handleCtfEvents(dropEvents);
        }
        const weaponName = WEAPONS[ev.weapon].name;
        if (attacker && victim) {
          if (attacker.id === victim.id) {
            this.pushFeed(`${victim.name} cratered (${weaponName})`, 'normal');
          } else {
            this.pushFeed(
              `${attacker.name} eliminated ${victim.name} [${weaponName}]`,
              ev.airshot ? 'airshot' : 'normal'
            );
          }
        }
      }
    }
  }

  private handleCtfEvents(events: CtfEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'flag_grab') {
        const flagName = BASES[ev.team].name;
        this.pushFeed(`${ev.actorName} took the ${flagName} flag!`, 'alert');
        this.sound.playFlagCue(ev.team === this.player.team ? 'grab_enemy' : 'grab_ally');
        this.world.vfx.spawnFlagBurst(this.ctf.flags[ev.team].pos, ev.team);
        const grabber = this.findActorById(ev.actorId);
        if (ev.team === this.player.team) {
          // Enemy stole OUR flag: an allied squadmate calls the defensive alert ("Enemy took our flag!")
          const ally =
            this.actors.find((a) => !a.isPlayer && a.team === this.player.team && a.alive) ??
            this.actors.find((a) => !a.isPlayer && a.team === this.player.team);
          if (ally) {
            const persona = resolveVoicePersona(ally.name);
            this.voice.trigger(
              {
                actorId: ally.id,
                actorName: ally.name,
                team: ally.team,
                role: ally.role,
                category: 'flag_grab',
                preferredLineId: persona === 'heavy_m' ? 'flag_grab_04' : 'flag_grab_03',
                pos: ally.pos,
              },
              this.player.pos
            );
          }
        } else if (grabber) {
          // Player or ally stole the ENEMY flag: carrier calls the offensive grab ("I've got their flag!")
          const persona = resolveVoicePersona(grabber.isPlayer ? 'You' : grabber.name);
          this.voice.trigger(
            {
              actorId: grabber.id,
              actorName: grabber.isPlayer ? 'You' : grabber.name,
              team: grabber.team,
              role: grabber.isPlayer ? 'player' : grabber.role,
              category: 'flag_grab',
              preferredLineId: persona === 'recon_f' ? 'flag_grab_02' : 'flag_grab_01',
              pos: grabber.pos,
              isPlayer: grabber.isPlayer,
            },
            this.player.pos
          );
        }
        if (ev.actorId === this.player.id) {
          this.bannerText = 'YOU HAVE THE ENEMY FLAG!';
          this.bannerTimer = 2.0;
        }
      } else if (ev.type === 'flag_drop') {
        const flagName = BASES[ev.team].name;
        this.pushFeed(`${ev.actorName} dropped the ${flagName} flag!`, 'alert');
        this.sound.playFlagCue('drop');
      } else if (ev.type === 'flag_return') {
        const flagName = BASES[ev.team].name;
        const msg = ev.byActorName
          ? `${ev.byActorName} returned the ${flagName} flag!`
          : `The ${flagName} flag returned to base.`;
        this.pushFeed(msg, 'alert');
        this.sound.playFlagCue('return');
        this.world.vfx.spawnFlagBurst(this.ctf.flags[ev.team].basePos, ev.team);
      } else if (ev.type === 'flag_capture') {
        const teamName = BASES[ev.scoringTeam].name;
        this.pushFeed(
          `${ev.actorName} CAPTURED the flag for ${teamName}! (${ev.newScore}/${CTF.WIN_SCORE})`,
          'airshot'
        );
        this.bannerText = `${teamName.toUpperCase()} SCORES!`;
        this.bannerTimer = 2.4;
        this.sound.playFlagCue('capture');
        this.world.vfx.spawnFlagBurst(BASES[ev.scoringTeam].flagStand, ev.scoringTeam);
        const capper = this.findActorById(ev.actorId);
        if (capper) {
          this.world.triggerActorCelebrate(capper.id);
          this.voice.trigger(
            {
              actorId: capper.id,
              actorName: capper.isPlayer ? 'You' : capper.name,
              team: capper.team,
              role: capper.isPlayer ? 'player' : capper.role,
              category: 'flag_capture',
              pos: capper.pos,
              isPlayer: capper.isPlayer,
            },
            this.player.pos
          );
        }
      } else if (ev.type === 'match_end') {
        this.matchOver = true;
        this.paused = true;
        this.accumulator = 0;
        this.sound.setPaused(true);
        this.exitPointerLockSafe();
        const title =
          ev.winner === 'draw'
            ? 'MATCH DRAW'
            : `${BASES[ev.winner].name.toUpperCase()} VICTORY`;
        const summary = `Final Score — Crimson Talon ${this.ctf.score.crimson_talon} : ${this.ctf.score.azure_spire} Azure Spire | Your Stats: ${this.player.caps} Caps, ${this.player.kills} Kills, ${this.player.deaths} Deaths`;
        this.callbacks.onMatchEnd(title, summary);
      }
    }
  }

  private stepSimulation(dt: number): void {
    const fireEvents: WeaponEvent[] = [];

    const playerWasGrounded = this.player.grounded;
    const playerPrevVy = this.player.vel.y;
    const playerWasJetting = this.player.jetting;
    const playerPrevSkiChain = this.player.skiChain;
    const playerPrevDiscusCd = this.player.weapon === 'discus' ? this.player.weaponCooldown : 0;
    const playerPrevHealth = this.player.health;

    // Update all actors (player + 9 AI bots)
    for (let i = 0; i < this.actors.length; i++) {
      const actor = this.actors[i];
      if (!actor.alive) {
        actor.respawnTimer = Math.max(0, actor.respawnTimer - dt);
        if (actor.respawnTimer <= 0) {
          this.respawnActor(actor);
        }
        continue;
      }

      const input = actor.isPlayer
        ? this.getPlayerInput()
        : computeBotInput(actor, this.actors, this.ctf, dt);

      stepActorPhysics(actor, input, dt, this.world.colliders);
      updateWeaponCooldowns(actor, input.fire, dt);

      if (input.fire) {
        if (actor.isPlayer && actor.ammo[actor.weapon] <= 0 && this.dryFireTimer <= 0) {
          this.dryFireTimer = 0.35;
          this.sound.playDryFire();
        }
        const lookDir = getLookDirection(actor.yaw, actor.pitch);
        tryFireWeapon(actor, lookDir, this.projectiles, this.nextProjId, fireEvents);
      }
    }

    const projEvents = stepProjectiles(
      this.projectiles,
      this.actors,
      this.world.colliders,
      dt
    );
    this.handleWeaponEvents(fireEvents);
    this.handleWeaponEvents(projEvents);

    const ctfEvents = stepCtf(this.ctf, this.actors, dt, this.world.colliders);
    this.handleCtfEvents(ctfEvents);

    // Player foley & edge-triggered movement audio/VFX
    if (this.player.alive) {
      const surface = getSurfaceType(this.player.pos, this.world.colliders);
      const horizSpeed = Math.hypot(this.player.vel.x, this.player.vel.z);

      // Jump push
      if (playerWasGrounded && !this.player.grounded && this.player.vel.y > 4.0 && !this.player.jetting) {
        this.sound.playJump();
      }
      // Ski-tap catch edge-bite
      if (this.player.skiChain > playerPrevSkiChain) {
        this.sound.playSkiCatch(Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z));
      }
      // Landing impact + camera spring dip
      if (!playerWasGrounded && this.player.grounded && playerPrevVy < -3.5) {
        const impact = -playerPrevVy;
        this.sound.playLanding(impact, surface);
        this.world.triggerLandingDip(impact);
      }
      // Jetpack ignite / stop
      if (!playerWasJetting && this.player.jetting) {
        this.sound.playJetIgnite();
      } else if (playerWasJetting && !this.player.jetting) {
        this.sound.playJetStop();
      }
      // Arc Discus ready chime
      if (
        this.player.weapon === 'discus' &&
        playerPrevDiscusCd > 0 &&
        this.player.weaponCooldown === 0 &&
        this.player.ammo.discus > 0
      ) {
        this.sound.playDiscusReady();
      }
      // Grounded walking footsteps
      if (this.player.grounded && !this.player.skiing && horizSpeed > 1.8) {
        this.footstepDist += horizSpeed * dt;
        if (this.footstepDist >= 2.45) {
          this.footstepDist = 0;
          this.sound.playFootstep(surface);
        }
      } else {
        this.footstepDist = Math.min(this.footstepDist, 1.4);
      }

      // Local player ski carve spray & jet embers
      if (this.player.skiing && this.player.grounded && horizSpeed > 12) {
        this.playerSkiSprayAccum += dt;
        if (this.playerSkiSprayAccum >= 0.045) {
          this.playerSkiSprayAccum = 0;
          const yawRate = Math.abs(this.player.yaw - this.prevYaw) / Math.max(1e-4, dt);
          this.world.vfx.spawnSkiSpray(this.player.pos, this.player.vel, surface, yawRate * 0.5);
        }
      }
      if (this.player.jetting) {
        this.playerJetEmberAccum += dt;
        if (this.playerJetEmberAccum >= 0.06) {
          this.playerJetEmberAccum = 0;
          this.world.vfx.spawnJetEmber(this.player.pos, this.player.vel);
        }
      }

      this.playerHealing = this.player.health > playerPrevHealth + 0.01;
    } else {
      this.playerHealing = false;
    }

    // Repair pad emerald healing motes for any standing trooper
    this.repairMoteAccum += dt;
    if (this.repairMoteAccum >= 0.14) {
      this.repairMoteAccum = 0;
      for (let pIdx = 0; pIdx < REPAIR_PADS.length; pIdx++) {
        const pad = REPAIR_PADS[pIdx];
        for (let aIdx = 0; aIdx < this.actors.length; aIdx++) {
          const a = this.actors[aIdx];
          if (!a.alive) continue;
          const d = Math.hypot(a.pos.x - pad.x, a.pos.z - pad.z);
          if (d < 4.5 && Math.abs(a.pos.y - pad.y) < 3.5) {
            this.world.vfx.spawnRepairMote(pad);
            break;
          }
        }
      }
    }


    // Decay HUD & audio timers
    if (this.dryFireTimer > 0) this.dryFireTimer = Math.max(0, this.dryFireTimer - dt);
    if (this.hitmarkerTimer > 0) this.hitmarkerTimer = Math.max(0, this.hitmarkerTimer - dt);
    if (this.killConfirmTimer > 0) this.killConfirmTimer = Math.max(0, this.killConfirmTimer - dt);
    if (this.damageIndicatorTimer > 0) this.damageIndicatorTimer = Math.max(0, this.damageIndicatorTimer - dt);
    if (this.bannerTimer > 0) this.bannerTimer = Math.max(0, this.bannerTimer - dt);
    for (let i = this.feed.length - 1; i >= 0; i--) {
      this.feed[i].timeLeft -= dt;
      if (this.feed[i].timeLeft <= 0) {
        this.feed.splice(i, 1);
      }
    }
  }

  private readonly loop = (now: number): void => {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this.loop);

    const dt = clampDelta((now - this.lastTime) / 1000);
    this.lastTime = now;

    if (!this.paused && !this.matchOver) {
      this.accumulator += dt;
      while (this.accumulator >= PHYSICS.FIXED_DT && !this.paused && !this.matchOver) {
        this.stepSimulation(PHYSICS.FIXED_DT);
        this.accumulator -= PHYSICS.FIXED_DT;
      }
    }

    const speedMs = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    const carveRight = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const yawRate = dt > 1e-4 ? (this.player.yaw - this.prevYaw) / dt : 0;
    this.prevYaw = this.player.yaw;

    const camFx = this.world.updateCameraDynamics(
      speedMs,
      this.player.skiing && !this.paused,
      carveRight,
      dt
    );

    this.syncCamera(camFx);

    // Sync 3D HRTF AudioListener + continuous local & world Doppler emitters
    this.world.camera.getWorldDirection(this.tmpCamFwd);
    this.tmpCamUp.set(0, 1, 0).applyQuaternion(this.world.camera.quaternion).normalize();
    this.tmpListenerPos.x = this.world.camera.position.x;
    this.tmpListenerPos.y = this.world.camera.position.y;
    this.tmpListenerPos.z = this.world.camera.position.z;
    this.tmpListenerFwd.x = this.tmpCamFwd.x;
    this.tmpListenerFwd.y = this.tmpCamFwd.y;
    this.tmpListenerFwd.z = this.tmpCamFwd.z;
    this.tmpListenerUp.x = this.tmpCamUp.x;
    this.tmpListenerUp.y = this.tmpCamUp.y;
    this.tmpListenerUp.z = this.tmpCamUp.z;
    this.sound.updateListener(
      this.tmpListenerPos,
      this.tmpListenerFwd,
      this.tmpListenerUp,
      this.player.vel
    );

    const surface = getSurfaceType(this.player.pos, this.world.colliders);
    this.sound.updateLocalLoops({
      skiing: this.player.skiing,
      grounded: this.player.grounded,
      jetting: this.player.jetting,
      energy: this.player.energy,
      maxEnergy: PHYSICS.MAX_ENERGY,
      speedMs,
      altitudeY: this.player.pos.y,
      carveRate: yawRate,
      surface,
      chaingunSpinNorm:
        this.player.weapon === 'chaingun'
          ? this.player.chaingunSpin / WEAPONS.chaingun.spinUp
          : 0,
      healing: this.playerHealing,
      alive: this.player.alive,
      paused: this.paused,
      dt,
    });

    this.sound.updateWorldEmitters(
      this.projectiles,
      this.actors,
      this.ctf.flags,
      REPAIR_PADS,
      this.player.id,
      this.player.team
    );

    this.world.updateSunShadowFocus(this.player.pos);
    this.voice.step(dt);
    // Occasional high-speed alpine ski callout from fast skiing bots
    if (!this.paused && !this.matchOver && Math.random() < dt * 0.25) {
      for (let k = 0; k < this.actors.length; k++) {
        const a = this.actors[k];
        if (a.isPlayer || !a.alive || !a.skiing) continue;
        if (Math.hypot(a.vel.x, a.vel.z) > 32) {
          this.voice.trigger(
            { actorId: a.id, actorName: a.name, team: a.team, role: a.role, category: 'ski_boost', pos: a.pos },
            this.player.pos
          );
          break;
        }
      }
    }
    this.world.syncActors(this.actors, dt, (actorId) => this.voice.getActorVoicePulse(actorId));
    this.world.syncFlags(this.ctf.flags, dt);
    this.world.syncProjectiles(this.projectiles);
    this.world.updateVfx(dt);
    this.world.updateViewmodel(
      this.player.weapon,
      dt,
      speedMs,
      this.player.alive,
      this.player.chaingunSpin
    );

    this.world.render();
    this.hud.render(this.buildHudSnapshot());
  };

  private syncCamera(fx: CameraFxOffsets): void {
    if (this.world.isShowcaseCameraActive()) return;
    this.world.camera.position.set(
      this.player.pos.x,
      this.player.pos.y + PHYSICS.PLAYER_EYE_HEIGHT + fx.dipY,
      this.player.pos.z
    );
    this.world.camera.rotation.order = 'YXZ';
    this.world.camera.rotation.y = this.player.yaw + fx.shakeYaw;
    this.world.camera.rotation.x = clamp(
      this.player.pitch + fx.shakePitch,
      -Math.PI / 2 + 0.02,
      Math.PI / 2 - 0.02
    );
    this.world.camera.rotation.z = fx.roll + fx.shakeRoll;
    this.world.camera.updateMatrixWorld();
  }

  private buildIffMarkers(): IffMarker[] {
    const markers: IffMarker[] = [];

    const teams: Team[] = ['crimson_talon', 'azure_spire'];
    for (let i = 0; i < teams.length; i++) {
      const t = teams[i];
      const f = this.ctf.flags[t];
      const flagPos = { x: f.pos.x, y: f.pos.y + 4.8, z: f.pos.z };
      const proj = this.world.projectToScreen(flagPos);
      if (proj.visible) {
        const dist = Math.hypot(
          f.pos.x - this.player.pos.x,
          f.pos.y - this.player.pos.y,
          f.pos.z - this.player.pos.z
        );
        markers.push({
          id: `flag_${t}`,
          label: t === 'crimson_talon' ? 'CT FLAG' : 'AS FLAG',
          distance: dist,
          screenX: proj.x,
          screenY: proj.y,
          kind: t === 'crimson_talon' ? 'flag-crimson' : 'flag-azure',
        });
      }
    }

    for (let i = 0; i < this.actors.length; i++) {
      const a = this.actors[i];
      if (a.isPlayer || !a.alive) continue;
      const dist = Math.hypot(
        a.pos.x - this.player.pos.x,
        a.pos.y - this.player.pos.y,
        a.pos.z - this.player.pos.z
      );
      if (dist > 260) continue;
      const headPos = { x: a.pos.x, y: a.pos.y + 2.6, z: a.pos.z };
      const proj = this.world.projectToScreen(headPos);
      if (proj.visible) {
        markers.push({
          id: a.id,
          label: a.name,
          distance: dist,
          screenX: proj.x,
          screenY: proj.y,
          kind: a.team === 'crimson_talon' ? 'crimson' : 'azure',
        });
      }
    }

    return markers;
  }

  private buildHudSnapshot(): HudSnapshot {
    const speedMs = Math.hypot(this.player.vel.x, this.player.vel.y, this.player.vel.z);
    const enemyFlag = this.ctf.flags.azure_spire;
    const carryingEnemyFlag =
      enemyFlag.status === 'CARRIED' && enemyFlag.carrierId === this.player.id;

    const lowHealthAlpha =
      this.player.alive && this.player.health < 30
        ? clamp((30 - this.player.health) / 30, 0, 1) *
          (0.65 + 0.35 * Math.sin(performance.now() * 0.008))
        : 0;

    const speedLinesAlpha =
      this.player.alive && speedMs > 32
        ? clamp((speedMs - 32) / 28, 0, 1) * 0.65
        : 0;

    return {
      speedMs,
      speedKmh: speedMs * 3.6,
      skiing: this.player.skiing,
      jetting: this.player.jetting,
      airborne: !this.player.grounded,
      health: this.player.health,
      maxHealth: this.player.maxHealth,
      energy: this.player.energy,
      maxEnergy: PHYSICS.MAX_ENERGY,
      weapon: this.player.weapon,
      ammo: { ...this.player.ammo },
      outOfBounds: this.player.outOfBounds,
      alive: this.player.alive,
      respawnTimer: this.player.respawnTimer,
      score: { ...this.ctf.score },
      flagStatus: {
        crimson_talon: this.ctf.flags.crimson_talon.status,
        azure_spire: this.ctf.flags.azure_spire.status,
      },
      matchTimeRemaining: this.ctf.matchTimeRemaining,
      hitmarkerTimer: this.hitmarkerTimer,
      hitmarkerAirshot: this.hitmarkerAirshot,
      killConfirmTimer: this.killConfirmTimer,
      damageIndicatorAngle: this.damageIndicatorAngle,
      damageIndicatorTimer: this.damageIndicatorTimer,
      lowHealthAlpha,
      speedLinesAlpha,
      bannerText: this.bannerText,
      bannerTimer: this.bannerTimer,
      feed: this.feed,
      iffMarkers: this.buildIffMarkers(),
      scoreboardVisible: this.scoreboardVisible,
      scoreboard: this.actors.map((a) => ({
        id: a.id,
        name: a.name,
        team: a.team,
        kills: a.kills,
        deaths: a.deaths,
        caps: a.caps,
        isPlayer: a.isPlayer,
      })),
      commsOpen: this.commsOpen,
      muted: this.sound.isMuted(),
      carryingEnemyFlag,
      activeComm: this.voice.getActiveCommState(),
    };
  }
}
