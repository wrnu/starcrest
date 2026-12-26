import { describe, expect, it } from 'vitest';
import { WEAPONS } from '../config';
import {
  classifyMidairAccolade,
  computeInheritedVelocity,
  solveBallisticIntercept,
} from '../weapons';

describe('Ballistic Velocity Lead Solver & Midair Accolades (STARCREST-056)', () => {
  it('computes exact zero-gravity intercept for Arc Discus with 50% velocity inheritance', () => {
    const shooterPos = { x: 0, y: 20, z: 0 };
    const shooterVel = { x: 18, y: 0, z: -12 };
    const targetPos = { x: -40, y: 32, z: -110 };
    const targetVel = { x: 42, y: -4, z: 16 };
    const cfg = WEAPONS.discus;

    const res = solveBallisticIntercept(
      shooterPos,
      shooterVel,
      targetPos,
      targetVel,
      cfg.muzzleSpeed,
      cfg.gravity,
      cfg.inheritance
    );
    expect(res).not.toBeNull();
    const { aimPoint, timeOfFlight } = res!;
    expect(timeOfFlight).toBeGreaterThan(0.5);
    expect(timeOfFlight).toBeLessThan(3.5);

    const aimDir = {
      x: aimPoint.x - shooterPos.x,
      y: aimPoint.y - shooterPos.y,
      z: aimPoint.z - shooterPos.z,
    };
    const projVel = computeInheritedVelocity(aimDir, cfg.muzzleSpeed, shooterVel, cfg.inheritance);
    const projAtT = {
      x: shooterPos.x + projVel.x * timeOfFlight,
      y: shooterPos.y + projVel.y * timeOfFlight,
      z: shooterPos.z + projVel.z * timeOfFlight,
    };
    const targetAtT = {
      x: targetPos.x + targetVel.x * timeOfFlight,
      y: targetPos.y + targetVel.y * timeOfFlight,
      z: targetPos.z + targetVel.z * timeOfFlight,
    };
    const err = Math.hypot(
      projAtT.x - targetAtT.x,
      projAtT.y - targetAtT.y,
      projAtT.z - targetAtT.z
    );
    expect(err).toBeLessThan(0.05);
  });

  it('computes accurate Chaingun lead intercept with 0.25 inheritance factor', () => {
    const shooterPos = { x: 10, y: 15, z: 30 };
    const shooterVel = { x: -20, y: 4, z: 10 };
    const targetPos = { x: 120, y: 24, z: -40 };
    const targetVel = { x: -15, y: 8, z: 35 };

    const res = solveBallisticIntercept(
      shooterPos,
      shooterVel,
      targetPos,
      targetVel,
      WEAPONS.chaingun.muzzleSpeed,
      0,
      0.25
    );
    expect(res).not.toBeNull();
    const { aimPoint, timeOfFlight } = res!;
    const aimDir = {
      x: aimPoint.x - shooterPos.x,
      y: aimPoint.y - shooterPos.y,
      z: aimPoint.z - shooterPos.z,
    };
    const projVel = computeInheritedVelocity(aimDir, WEAPONS.chaingun.muzzleSpeed, shooterVel, 0.25);
    const err = Math.hypot(
      shooterPos.x + projVel.x * timeOfFlight - (targetPos.x + targetVel.x * timeOfFlight),
      shooterPos.y + projVel.y * timeOfFlight - (targetPos.y + targetVel.y * timeOfFlight),
      shooterPos.z + projVel.z * timeOfFlight - (targetPos.z + targetVel.z * timeOfFlight)
    );
    expect(err).toBeLessThan(0.05);
  });

  it('compensates ballistic gravity drop accurately for Fusion Mortar & Grenade Launcher', () => {
    const shooterPos = { x: 0, y: 20, z: 0 };
    const shooterVel = { x: 0, y: 0, z: 0 };
    const targetPos = { x: 0, y: 20, z: -95 };
    const targetVel = { x: 12, y: 0, z: 4 };
    const cfg = WEAPONS.mortar;

    const res = solveBallisticIntercept(
      shooterPos,
      shooterVel,
      targetPos,
      targetVel,
      cfg.muzzleSpeed,
      cfg.gravity,
      cfg.inheritance
    );
    expect(res).not.toBeNull();
    const { aimPoint, timeOfFlight } = res!;
    expect(aimPoint.y).toBeGreaterThan(targetPos.y + 10);

    const aimDir = {
      x: aimPoint.x - shooterPos.x,
      y: aimPoint.y - shooterPos.y,
      z: aimPoint.z - shooterPos.z,
    };
    const projVel = computeInheritedVelocity(aimDir, cfg.muzzleSpeed, shooterVel, cfg.inheritance);
    const projAtT = {
      x: shooterPos.x + projVel.x * timeOfFlight,
      y: shooterPos.y + projVel.y * timeOfFlight - 0.5 * cfg.gravity * timeOfFlight * timeOfFlight,
      z: shooterPos.z + projVel.z * timeOfFlight,
    };
    const targetAtT = {
      x: targetPos.x + targetVel.x * timeOfFlight,
      y: targetPos.y + targetVel.y * timeOfFlight,
      z: targetPos.z + targetVel.z * timeOfFlight,
    };
    const err = Math.hypot(
      projAtT.x - targetAtT.x,
      projAtT.y - targetAtT.y,
      projAtT.z - targetAtT.z
    );
    expect(err).toBeLessThan(0.25);
  });

  it('returns null for unreachable receding supersonic targets or beyond maxTimeSec', () => {
    const unreachable = solveBallisticIntercept(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 10, z: -50 },
      { x: 0, y: 0, z: -200 },
      85,
      0,
      0.5
    );
    expect(unreachable).toBeNull();

    const tooFar = solveBallisticIntercept(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 10, z: -400 },
      { x: 0, y: 0, z: 0 },
      85,
      0,
      0.5,
      2.5
    );
    expect(tooFar).toBeNull();
  });

  it('classifies weapon-specific midair accolades accurately', () => {
    expect(classifyMidairAccolade('discus')).toEqual({
      label: 'BLUE PLATE SPECIAL!',
      tier: 'blue_plate',
      isBluePlateChime: true,
    });
    expect(classifyMidairAccolade('mortar')).toEqual({
      label: 'AIR MAIL!',
      tier: 'air_mail',
      isBluePlateChime: true,
    });
    expect(classifyMidairAccolade('laser')).toEqual({
      label: 'SKY SNIPER!',
      tier: 'sky_sniper',
      isBluePlateChime: false,
    });
    expect(classifyMidairAccolade('plasma')).toEqual({
      label: 'MIDAIR!',
      tier: 'midair',
      isBluePlateChime: true,
    });
    expect(classifyMidairAccolade('grenade')).toEqual({
      label: 'MIDAIR!',
      tier: 'midair',
      isBluePlateChime: true,
    });
  });
});
