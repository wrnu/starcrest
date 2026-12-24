import type * as THREE from 'three';
import type { GameAssets } from './assets';
import { SoundEngine } from './audio';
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
import { getHeight } from './terrain';
import type {
  ActorState,
  FeedEvent,
  GraphicsQuality,
  HudSnapshot,
  IffMarker,
  MoveInput,
  ProjectileState,
  Team,
} from './types';
import {
  stepProjectiles,
  tryFireWeapon,
  updateWeaponCooldowns,
  type WeaponEvent,
} from './weapons';
import { GameWorld } from './world';
import { HudRenderer } from '../ui/hud';

export interface EngineCallbacks {
  onPauseChange: (paused: boolean) => void;
  onMatchEnd: (winner: string, summary: string) => void;
}

const COMMS_LINES: Record<string, string> = {
  KeyS: 'Scrap!',
  KeyC: 'I have the flag!',
  KeyD: 'Defend our flag!',
  KeyT: 'Thanks!',
};

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly world: GameWorld;
  private readonly hud: HudRenderer;
  private readonly sound: SoundEngine;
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
  private trailTick = 0;
  private spawnCounter = 0;

  private feed: FeedEvent[] = [];
  private hitmarkerTimer = 0;
  private hitmarkerAirshot = false;
  private bannerText = '';
  private bannerTimer = 0;
  private commsOpen = false;
  private scoreboardVisible = false;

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
    this.callbacks = callbacks;

    this.resetMatchState();
    this.syncCamera(0);
    this.world.updateSunShadowFocus(this.player.pos);
    this.world.syncActors(this.actors, 0);
    this.world.syncFlags(this.ctf.flags, 0);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
    this.bindEvents();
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
    this.bannerTimer = 0;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.jumpTapQueued = false;
    this.accumulator = 0;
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
  }

  private readonly handleResize = (): void => {
    this.world.resize();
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
        const line = COMMS_LINES[e.code];
        this.commsOpen = false;
        this.pushFeed(`[COMMS] You: "${line}"`, 'comms');
        this.sound.playFlagCue('comms');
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

    if (e.code === 'Digit1') this.player.weapon = 'discus';
    if (e.code === 'Digit2') this.player.weapon = 'chaingun';
    if (e.code === 'Digit3') this.player.weapon = 'grenade';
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
    this.player.weapon = WEAPON_ORDER[next];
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

  start(): void {
    this.paused = false;
    this.keys.clear();
    this.jumpTapQueued = false;
    this.mouseLeft = false;
    this.mouseRight = false;
    this.commsOpen = false;
    this.scoreboardVisible = false;
    this.sound.unlock();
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
    this.sound.updateMovementLoops(false, false, 0, true);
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

  private handleWeaponEvents(events: WeaponEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.type === 'fire') {
        const isLocal = ev.shooterId === this.player.id;
        if (isLocal) {
          this.world.triggerWeaponRecoil(ev.weapon === 'chaingun' ? 0.03 : 0.095, ev.weapon);
        }
        this.sound.playWeaponFire(ev.weapon, ev.pos, this.player.pos, isLocal);
      } else if (ev.type === 'bounce') {
        this.sound.playBounce(ev.pos, this.player.pos);
      } else if (ev.type === 'explode') {
        this.world.spawnExplosion(ev.pos, ev.radius, ev.weapon);
        if (ev.radius > 0) {
          this.sound.playExplosion(ev.pos, this.player.pos, ev.weapon === 'grenade');
        }
      } else if (ev.type === 'hit') {
        if (ev.attackerId === this.player.id && ev.victimId !== this.player.id) {
          this.hitmarkerTimer = 0.22;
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
            this.sound.playHitmarker();
          }
        }
      } else if (ev.type === 'kill') {
        const attacker = this.findActorById(ev.attackerId);
        const victim = this.findActorById(ev.victimId);
        if (attacker && victim && attacker.id !== victim.id) {
          attacker.kills += 1;
        }
        if (victim) {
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
        this.sound.playFlagCue('grab');
        if (ev.actorId === this.player.id) {
          this.bannerText = 'YOU HAVE THE ENEMY FLAG!';
          this.bannerTimer = 2.0;
        }
      } else if (ev.type === 'flag_drop') {
        const flagName = BASES[ev.team].name;
        this.pushFeed(`${ev.actorName} dropped the ${flagName} flag!`, 'alert');
      } else if (ev.type === 'flag_return') {
        const flagName = BASES[ev.team].name;
        const msg = ev.byActorName
          ? `${ev.byActorName} returned the ${flagName} flag!`
          : `The ${flagName} flag returned to base.`;
        this.pushFeed(msg, 'alert');
        this.sound.playFlagCue('return');
      } else if (ev.type === 'flag_capture') {
        const teamName = BASES[ev.scoringTeam].name;
        this.pushFeed(
          `${ev.actorName} CAPTURED the flag for ${teamName}! (${ev.newScore}/${CTF.WIN_SCORE})`,
          'airshot'
        );
        this.bannerText = `${teamName.toUpperCase()} SCORES!`;
        this.bannerTimer = 2.4;
        this.sound.playFlagCue('capture');
      } else if (ev.type === 'match_end') {
        this.matchOver = true;
        this.paused = true;
        this.accumulator = 0;
        this.sound.updateMovementLoops(false, false, 0, true);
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

    // Subtle trails behind discs and grenades
    this.trailTick++;
    if (this.trailTick % 2 === 0) {
      for (let i = 0; i < this.projectiles.length; i++) {
        const p = this.projectiles[i];
        if (p.weapon === 'discus') {
          this.world.spawnTrailParticle(p.pos, 0x52f2ff);
        } else if (p.weapon === 'grenade') {
          this.world.spawnTrailParticle(p.pos, 0xffaa44);
        }
      }
    }

    // Decay HUD timers & feed entries
    if (this.hitmarkerTimer > 0) this.hitmarkerTimer = Math.max(0, this.hitmarkerTimer - dt);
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
    this.sound.updateMovementLoops(
      this.player.skiing,
      this.player.jetting,
      speedMs,
      this.paused || !this.player.alive
    );
    const carveRight = (this.keys.has('KeyD') ? 1 : 0) - (this.keys.has('KeyA') ? 1 : 0);
    const camRoll = this.world.updateCameraDynamics(
      speedMs,
      this.player.skiing && !this.paused,
      carveRight,
      dt
    );

    this.world.updateSunShadowFocus(this.player.pos);
    this.world.syncActors(this.actors, dt);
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

    this.syncCamera(camRoll);
    this.world.render();
    this.hud.render(this.buildHudSnapshot());
  };

  private syncCamera(rollRad = 0): void {
    if (this.world.isShowcaseCameraActive()) return;
    this.world.camera.position.set(
      this.player.pos.x,
      this.player.pos.y + PHYSICS.PLAYER_EYE_HEIGHT,
      this.player.pos.z
    );
    this.world.camera.rotation.order = 'YXZ';
    this.world.camera.rotation.y = this.player.yaw;
    this.world.camera.rotation.x = this.player.pitch;
    this.world.camera.rotation.z = rollRad;
    this.world.camera.updateMatrixWorld();
  }

  private buildIffMarkers(): IffMarker[] {
    const markers: IffMarker[] = [];

    // Flag markers (always visible across the map)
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

    // Actor IFF markers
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
    };
  }
}
