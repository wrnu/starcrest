import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  CombatStreakTracker,
  evaluateCombatStreak,
  MULTIKILL_WINDOW_SEC,
  STREAK_BANNER_DURATION_SEC,
} from '../combatStreaks';
import { VfxSystem } from '../vfx';
import { HudRenderer } from '../../ui/hud';

function makeMinimalDomElement(): HTMLElement {
  const classes = new Set<string>();
  const style: Record<string, string> = {};
  const el = {
    className: '',
    textContent: '',
    style,
    classList: {
      toggle(name: string, force?: boolean) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return force;
      },
      contains(name: string) {
        return classes.has(name);
      },
      add(name: string) {
        classes.add(name);
      },
      remove(name: string) {
        classes.delete(name);
      },
    },
  };
  return el as unknown as HTMLElement;
}

describe('Starcrest v17 Combat Streaks, Ski Carve Tracks & P2-QA-V16-1 Polish (STARCREST-113)', () => {
  it('evaluates multi-kill, spree, Blue Plate Special, and Flag Savior callouts with priority and reset rules', () => {
    expect(evaluateCombatStreak({ multiKillCount: 2, lifeStreak: 2 })?.label).toBe('DOUBLE KILL');
    expect(evaluateCombatStreak({ multiKillCount: 3, lifeStreak: 3 })?.label).toBe('TRIPLE KILL');
    expect(evaluateCombatStreak({ multiKillCount: 4, lifeStreak: 4 })?.label).toBe('MEGA KILL');
    expect(evaluateCombatStreak({ multiKillCount: 1, lifeStreak: 5 })?.label).toBe('KILLING SPREE');
    expect(evaluateCombatStreak({ multiKillCount: 1, lifeStreak: 8 })?.label).toBe('UNSTOPPABLE!');
    expect(evaluateCombatStreak({ multiKillCount: 1, lifeStreak: 1, isBluePlate: true })?.label).toBe(
      'BLUE PLATE SPECIAL!'
    );
    expect(evaluateCombatStreak({ multiKillCount: 1, lifeStreak: 1, isFlagSavior: true })?.label).toBe(
      'FLAG SAVIOR!'
    );

    const tracker = new CombatStreakTracker();
    // 1st kill: no banner
    expect(tracker.recordKill(1.0)).toBeNull();
    // 2nd kill within 5.5s window: DOUBLE KILL (cyan)
    const dbl = tracker.recordKill(3.2);
    expect(dbl?.label).toBe('DOUBLE KILL');
    expect(dbl?.accent).toBe('cyan');
    // 3rd kill within window: TRIPLE KILL overrides DOUBLE KILL
    const trp = tracker.recordKill(5.0);
    expect(trp?.label).toBe('TRIPLE KILL');
    // 4th kill outside window resets multi-kill count
    expect(tracker.recordKill(5.0 + MULTIKILL_WINDOW_SEC + 1.0)).toBeNull();
    // 5th life kill -> KILLING SPREE
    tracker.step(STREAK_BANNER_DURATION_SEC + 0.1);
    expect(tracker.getActive()).toBeNull();
    const spree = tracker.recordKill(18.0);
    expect(spree?.label).toBe('KILLING SPREE');
    expect(spree?.accent).toBe('crimson');

    // Skill medal BLUE PLATE SPECIAL (gold) has higher priority than active crimson spree
    const bp = tracker.recordSkillMedal('blue_plate', '88m • 54 m/s');
    expect(bp?.label).toBe('BLUE PLATE SPECIAL!');
    expect(bp?.accent).toBe('gold');
    expect(tracker.getActive()?.label).toBe('BLUE PLATE SPECIAL!');

    // Same-tick fatal midair discus kill preserves distance/speed subtext instead of clobbering (P2-REV-V17-1)
    const bpKill = tracker.recordKill(18.0, { isBluePlate: true });
    expect(bpKill?.label).toBe('BLUE PLATE SPECIAL!');
    expect(bpKill?.subtext).toBe('88m • 54 m/s');

    // Death resets life streak cleanly
    tracker.onDeath();
    expect(tracker.recordKill(25.0)).toBeNull();
  });

  it('allocates biome-tinted VfxSkiTrackDecals in a 96-slot ring, fades after 7s, clears on biome switch, and keeps caldera snowFlakeCount=0', () => {
    // Minimal canvas stub for Node/Vitest environment (no DOM canvas needed)
    const origDoc = globalThis.document;
    const fakeCanvas = {
      width: 128,
      height: 128,
      getContext: () => null,
    };
    (globalThis as unknown as { document: unknown }).document = {
      createElement: vi.fn(() => fakeCanvas),
    };

    try {
      const scene = new THREE.Scene();
      const cam = new THREE.PerspectiveCamera(90, 16 / 9, 0.1, 1000);
      const vfx = new VfxSystem(scene, cam);

      // Single-snow rule on caldera biome
      vfx.setBiome('caldera');
      expect(vfx.getTelemetry().snowFlakeCount).toBe(0);
      expect(vfx.getTelemetry().activeSkiTracks).toBe(0);

      // Spawn 110 tracks -> ring wraps cleanly at capacity 96
      for (let i = 0; i < 110; i++) {
        vfx.spawnSkiTrack(
          { x: i * 2.5, y: 10, z: 0 },
          { x: 0, y: 1, z: 0 },
          { x: 24, y: 0, z: 4 }
        );
      }
      vfx.update(0.1);
      expect(vfx.getTelemetry().activeSkiTracks).toBe(96);

      // After 7.1s total elapsed, all 96 expire cleanly
      vfx.update(7.05);
      expect(vfx.getTelemetry().activeSkiTracks).toBe(0);

      // Spawning and switching biome clears all tracks cleanly
      vfx.spawnSkiTrack({ x: 0, y: 10, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 22, y: 0, z: 0 });
      vfx.update(0.05);
      expect(vfx.getTelemetry().activeSkiTracks).toBe(1);
      vfx.setBiome('alpine');
      expect(vfx.getTelemetry().activeSkiTracks).toBe(0);

      vfx.dispose();
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });

  it('clears #hud-scope and all transient HUD overlays and toggles hud-lobby-hidden cleanly on returnToLobby (P2-QA-V16-1)', () => {
    const fakeHud = Object.create(HudRenderer.prototype) as HudRenderer;
    const raw = fakeHud as unknown as Record<string, HTMLElement>;
    const rootEl = makeMinimalDomElement();
    const scopeEl = makeMinimalDomElement();
    scopeEl.className = 'hud-scope-overlay visible zoom-4x';
    const lockEl = makeMinimalDomElement();
    lockEl.className = 'hud-missile-lock visible';
    const streakEl = makeMinimalDomElement();
    streakEl.className = 'hud-streak-banner visible gold';
    const splitEl = makeMinimalDomElement();
    splitEl.className = 'hud-tt-split visible ahead';

    raw.root = rootEl;
    raw.scopeOverlayEl = scopeEl;
    raw.missileLockEl = lockEl;
    raw.streakBannerEl = streakEl;
    raw.streakLabelEl = makeMinimalDomElement();
    raw.streakSubEl = makeMinimalDomElement();
    raw.ttSplitEl = splitEl;
    raw.terminalMenuEl = makeMinimalDomElement();
    raw.commandCircuitEl = makeMinimalDomElement();
    raw.vehiclePadMenuEl = makeMinimalDomElement();
    raw.commsEl = makeMinimalDomElement();
    raw.scoreboardEl = makeMinimalDomElement();
    raw.chatInputWrapEl = makeMinimalDomElement();
    raw.accoladeEl = makeMinimalDomElement();
    raw.bannerEl = makeMinimalDomElement();
    raw.boundaryEl = makeMinimalDomElement();
    raw.respawnEl = makeMinimalDomElement();
    raw.killcamBannerEl = makeMinimalDomElement();
    raw.spectatorBannerEl = makeMinimalDomElement();
    raw.damageArcEl = makeMinimalDomElement();
    raw.leadCaretEl = makeMinimalDomElement();
    raw.leadTickEl = makeMinimalDomElement();
    raw.mortarArcEl = makeMinimalDomElement();

    fakeHud.clearTransientOverlays();
    expect(scopeEl.className).toBe('hud-scope-overlay');
    expect(lockEl.className).toBe('hud-missile-lock');
    expect(streakEl.className).toBe('hud-streak-banner');
    expect(splitEl.className).toBe('hud-tt-split');

    fakeHud.setLobbyHidden(true);
    expect(rootEl.classList.contains('hud-lobby-hidden')).toBe(true);
    fakeHud.setLobbyHidden(false);
    expect(rootEl.classList.contains('hud-lobby-hidden')).toBe(false);
  });
});
