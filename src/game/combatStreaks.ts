export type CombatStreakAccent = 'gold' | 'cyan' | 'crimson';

export interface CombatStreakCallout {
  label: string;
  subtext?: string;
  accent: CombatStreakAccent;
  priority: number;
}

export interface CombatStreakInput {
  multiKillCount: number;
  lifeStreak: number;
  isBluePlate?: boolean;
  isFlagSavior?: boolean;
  subtext?: string;
}

export const MULTIKILL_WINDOW_SEC = 5.5;
export const FLAG_SAVIOR_RADIUS_M = 55;
export const STREAK_BANNER_DURATION_SEC = 2.3;

/**
 * Pure combat streak & skill medal evaluator for real-time HUD callouts (STARCREST-113).
 */
export function evaluateCombatStreak(input: CombatStreakInput): CombatStreakCallout | null {
  // Skill medals (highest priority: gold)
  if (input.isFlagSavior) {
    return {
      label: 'FLAG SAVIOR!',
      subtext: input.subtext ?? 'CARRIER ELIMINATED NEAR ENEMY BASE',
      accent: 'gold',
      priority: 30,
    };
  }
  if (input.isBluePlate) {
    return {
      label: 'BLUE PLATE SPECIAL!',
      subtext: input.subtext ?? 'MIDAIR DIRECT DISCUS',
      accent: 'gold',
      priority: 28,
    };
  }

  // Multi-kill rolling window (priority: cyan)
  if (input.multiKillCount >= 4) {
    return {
      label: 'MEGA KILL',
      subtext: `${input.multiKillCount}x RAPID ELIMINATIONS`,
      accent: 'cyan',
      priority: 24,
    };
  }
  if (input.multiKillCount === 3) {
    return {
      label: 'TRIPLE KILL',
      subtext: '3x RAPID ELIMINATIONS',
      accent: 'cyan',
      priority: 22,
    };
  }
  if (input.multiKillCount === 2) {
    return {
      label: 'DOUBLE KILL',
      subtext: '2x RAPID ELIMINATIONS',
      accent: 'cyan',
      priority: 20,
    };
  }

  // Per-life streak milestones (priority: crimson)
  if (input.lifeStreak === 8) {
    return {
      label: 'UNSTOPPABLE!',
      subtext: '8 KILL STREAK',
      accent: 'crimson',
      priority: 18,
    };
  }
  if (input.lifeStreak === 5) {
    return {
      label: 'KILLING SPREE',
      subtext: '5 KILL STREAK',
      accent: 'crimson',
      priority: 16,
    };
  }

  return null;
}

export class CombatStreakTracker {
  private lifeStreak = 0;
  private multiKillCount = 0;
  private lastKillTimeSec = -999;
  private active: CombatStreakCallout | null = null;
  private timer = 0;

  reset(): void {
    this.lifeStreak = 0;
    this.multiKillCount = 0;
    this.lastKillTimeSec = -999;
    this.active = null;
    this.timer = 0;
  }

  onDeath(): void {
    this.lifeStreak = 0;
    this.multiKillCount = 0;
    this.lastKillTimeSec = -999;
  }

  step(dt: number): void {
    if (this.timer > 0) {
      this.timer = Math.max(0, this.timer - dt);
      if (this.timer <= 0) {
        this.active = null;
      }
    }
  }

  getActive(): CombatStreakCallout | null {
    return this.timer > 0 ? this.active : null;
  }

  recordSkillMedal(
    kind: 'blue_plate' | 'flag_savior',
    subtext?: string
  ): CombatStreakCallout | null {
    const callout = evaluateCombatStreak({
      multiKillCount: 0,
      lifeStreak: this.lifeStreak,
      isBluePlate: kind === 'blue_plate',
      isFlagSavior: kind === 'flag_savior',
      subtext,
    });
    if (callout && (!this.active || this.timer <= 0 || callout.priority >= this.active.priority)) {
      this.active = callout;
      this.timer = STREAK_BANNER_DURATION_SEC;
      return callout;
    }
    return null;
  }

  recordKill(
    nowSec: number,
    opts?: { isBluePlate?: boolean; isFlagSavior?: boolean; subtext?: string }
  ): CombatStreakCallout | null {
    this.lifeStreak += 1;
    if (nowSec - this.lastKillTimeSec <= MULTIKILL_WINDOW_SEC) {
      this.multiKillCount += 1;
    } else {
      this.multiKillCount = 1;
    }
    this.lastKillTimeSec = nowSec;

    const callout = evaluateCombatStreak({
      multiKillCount: this.multiKillCount,
      lifeStreak: this.lifeStreak,
      isBluePlate: opts?.isBluePlate,
      isFlagSavior: opts?.isFlagSavior,
      subtext: opts?.subtext,
    });
    if (callout && (!this.active || this.timer <= 0 || callout.priority >= this.active.priority)) {
      const resolvedCallout =
        !opts?.subtext &&
        this.active &&
        this.timer > 0 &&
        this.active.label === callout.label &&
        this.active.subtext
          ? { ...callout, subtext: this.active.subtext }
          : callout;
      this.active = resolvedCallout;
      this.timer = STREAK_BANNER_DURATION_SEC;
      return resolvedCallout;
    }
    return null;
  }
}
