import { describe, expect, it } from 'vitest';
import {
  SoundEngine,
  computeAirAbsorptionHz,
  computeDopplerRate,
  computeReverbSend,
  computeSpeedOfSoundDelay,
  selectVoiceSlot,
  SPEED_OF_SOUND,
  type VoiceSlotMeta,
} from '../audio';
import { BASES, createBaseColliders } from '../config';
import { getSurfaceType } from '../surface';
import { getHeight } from '../terrain';

describe('3D Spatial Audio physics & voice-pool allocation (STARCREST-015/016)', () => {
  it('computes approaching & receding radial Doppler pitch shift clamped to [0.72, 1.45]', () => {
    const listenerPos = { x: 0, y: 10, z: 0 };
    const listenerVel = { x: 0, y: 0, z: 0 };

    // Projectile approaching straight toward listener along -Z -> rate > 1.0
    const approach = computeDopplerRate(
      { x: 0, y: 10, z: 40 },
      { x: 0, y: 0, z: -90 },
      listenerPos,
      listenerVel
    );
    expect(approach).toBeGreaterThan(1.15);
    expect(approach).toBeLessThanOrEqual(1.45);

    // Projectile receding away from listener along +Z -> rate < 1.0
    const recede = computeDopplerRate(
      { x: 0, y: 10, z: 40 },
      { x: 0, y: 0, z: 90 },
      listenerPos,
      listenerVel
    );
    expect(recede).toBeLessThan(0.88);
    expect(recede).toBeGreaterThanOrEqual(0.72);

    // Extreme supersonic relative velocity clamps safely to [0.72, 1.45]
    const extremeApproach = computeDopplerRate(
      { x: 0, y: 10, z: 20 },
      { x: 0, y: 0, z: -900 },
      listenerPos,
      listenerVel
    );
    expect(extremeApproach).toBe(1.45);

    const extremeRecede = computeDopplerRate(
      { x: 0, y: 10, z: 20 },
      { x: 0, y: 0, z: 900 },
      listenerPos,
      listenerVel
    );
    expect(extremeRecede).toBe(0.72);

    // Very close source (< 0.5m) returns 1.0 safely without division spike
    expect(
      computeDopplerRate({ x: 0.1, y: 10, z: 0.1 }, { x: 50, y: 0, z: 0 }, listenerPos, listenerVel)
    ).toBe(1.0);
  });

  it('computes speed-of-sound propagation delay (> 25m, capped at 0.45s)', () => {
    expect(computeSpeedOfSoundDelay(10, true)).toBe(0);
    expect(computeSpeedOfSoundDelay(25, true)).toBe(0);
    expect(computeSpeedOfSoundDelay(100, false)).toBe(0);
    expect(computeSpeedOfSoundDelay(100, true)).toBeCloseTo(100 / SPEED_OF_SOUND, 4);
    expect(computeSpeedOfSoundDelay(300, true)).toBe(0.45);
  });

  it('computes monotonic air-absorption LPF cutoff from 18 kHz close down to 850 Hz far', () => {
    const near = computeAirAbsorptionHz(0);
    const mid = computeAirAbsorptionHz(120);
    const far = computeAirAbsorptionHz(240);
    const extreme = computeAirAbsorptionHz(600);

    expect(near).toBe(18000);
    expect(mid).toBeLessThan(near);
    expect(mid).toBeGreaterThan(far);
    expect(far).toBeCloseTo(18000 * 0.055, 0);
    expect(extreme).toBe(850);
  });

  it('scales alpine reverb send with distance and boosts explosions', () => {
    const near = computeReverbSend(0, false);
    const far = computeReverbSend(160, false);
    const blast = computeReverbSend(80, true);
    const normal = computeReverbSend(80, false);

    expect(near).toBeCloseTo(0.06, 3);
    expect(far).toBeCloseTo(0.58, 3);
    expect(blast).toBeGreaterThan(normal);
  });

  it('allocates free/expired voice slots first and steals lowest-priority oldest slot when full', () => {
    const slots: VoiceSlotMeta[] = [
      { active: true, priority: 1, startedAt: 1.0, endAt: 5.0 },
      { active: true, priority: 3, startedAt: 2.0, endAt: 5.0 },
      { active: true, priority: 3, startedAt: 1.5, endAt: 5.0 },
      { active: true, priority: 2, startedAt: 0.5, endAt: 5.0 },
    ];

    // Priority 1 should steal slot 2 (priority 3, oldest startedAt=1.5)
    expect(selectVoiceSlot(slots, 1, 2.5)).toBe(2);

    // If all slots hold priority 0, a priority 2 sound cannot steal them
    const highOnly: VoiceSlotMeta[] = [
      { active: true, priority: 0, startedAt: 1.0, endAt: 5.0 },
      { active: true, priority: 0, startedAt: 1.2, endAt: 5.0 },
    ];
    expect(selectVoiceSlot(highOnly, 2, 2.5)).toBe(-1);

    // Expired slot is immediately reused regardless of priority
    expect(selectVoiceSlot(highOnly, 3, 5.5)).toBe(0);
  });

  it('classifies base platforms/ramps as metal and alpine slopes as snow/rock/grass accurately', () => {
    const colliders = createBaseColliders();
    const flagStand = BASES.crimson_talon.flagStand;
    expect(getSurfaceType(flagStand, colliders)).toBe('metal');

    // High snowy perimeter ridge -> snow or rock depending on slope
    let sawSnow = false;
    let sawGrass = false;
    let sawRock = false;
    for (let x = -220; x <= 220; x += 20) {
      for (let z = -220; z <= 220; z += 20) {
        const y = getHeight(x, z);
        const surf = getSurfaceType({ x, y, z }, colliders);
        if (surf === 'snow') sawSnow = true;
        if (surf === 'grass') sawGrass = true;
        if (surf === 'rock') sawRock = true;
      }
    }
    expect(sawSnow).toBe(true);
    expect(sawGrass || sawRock).toBe(true);
  });
});

describe('SoundEngine routing, dead-player loop handling & local weapon fire regressions', () => {
  function createMockAudioContext() {
    const connections: Array<{ from: string; to: string }> = [];
    const makeParam = (init = 0) => ({
      value: init,
      setValueAtTime(v: number) {
        this.value = v;
      },
      setTargetAtTime(v: number) {
        this.value = v;
      },
      cancelScheduledValues() {
        return this;
      },
    });
    let nodeId = 0;
    const makeNode = (kind: string) => {
      const id = `${kind}_${++nodeId}`;
      return {
        _id: id,
        _kind: kind,
        connect(dest: { _id?: string }) {
          connections.push({ from: id, to: dest?._id ?? 'unknown' });
          return dest;
        },
        disconnect() {},
      };
    };

    const ctx = {
      sampleRate: 44100,
      currentTime: 1.0,
      state: 'running',
      destination: makeNode('destination'),
      listener: {
        positionX: makeParam(),
        positionY: makeParam(),
        positionZ: makeParam(),
        forwardX: makeParam(),
        forwardY: makeParam(),
        forwardZ: makeParam(-1),
        upX: makeParam(),
        upY: makeParam(1),
        upZ: makeParam(),
      },
      resume: async () => {},
      close: async () => {},
      createBuffer(ch: number, len: number, sr: number) {
        const channels = Array.from({ length: ch }, () => new Float32Array(len));
        return {
          numberOfChannels: ch,
          length: len,
          sampleRate: sr,
          duration: len / sr,
          getChannelData: (i: number) => channels[i],
        };
      },
      createGain() {
        return { ...makeNode('gain'), gain: makeParam(1) };
      },
      createBiquadFilter() {
        return { ...makeNode('filter'), type: 'lowpass', frequency: makeParam(1000), Q: makeParam(1) };
      },
      createConvolver() {
        return { ...makeNode('convolver'), buffer: null, normalize: true };
      },
      createDynamicsCompressor() {
        return {
          ...makeNode('compressor'),
          threshold: makeParam(-12),
          knee: makeParam(12),
          ratio: makeParam(4),
          attack: makeParam(0.01),
          release: makeParam(0.1),
        };
      },
      createPanner() {
        return {
          ...makeNode('panner'),
          panningModel: 'HRTF',
          distanceModel: 'inverse',
          refDistance: 8,
          maxDistance: 220,
          rolloffFactor: 1,
          positionX: makeParam(),
          positionY: makeParam(),
          positionZ: makeParam(),
        };
      },
      createBufferSource() {
        return {
          ...makeNode('source'),
          buffer: null,
          loop: false,
          playbackRate: makeParam(1),
          onended: null as (() => void) | null,
          start() {},
          stop() {},
        };
      },
    };
    return { ctx, connections };
  }

  it('routes reverbReturn through sfxBus so SFX=0 mutes wet canyon reverb', async () => {
    const { ctx, connections } = createMockAudioContext();
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = {
      AudioContext: function MockAudioContext() {
        return ctx;
      },
    };
    try {
      const engine = new SoundEngine();
      await engine.unlock();
      const intern = engine as unknown as {
        reverbReturn: { _id: string };
        sfxBus: { _id: string; gain: { value: number } };
        masterBus: { _id: string };
      };
      expect(
        connections.some(
          (c) => c.from === intern.reverbReturn._id && c.to === intern.sfxBus._id
        )
      ).toBe(true);
      expect(
        connections.some(
          (c) => c.from === intern.reverbReturn._id && c.to === intern.masterBus._id
        )
      ).toBe(false);

      engine.setSettings({ sfxVolume: 0 });
      expect(intern.sfxBus.gain.value).toBe(0);
      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });

  it('silences only local loops when player is dead while preserving active 3D world emitters', async () => {
    const { ctx } = createMockAudioContext();
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = {
      AudioContext: function MockAudioContext() {
        return ctx;
      },
    };
    try {
      const engine = new SoundEngine();
      await engine.unlock();
      engine.setPaused(false);

      const intern = engine as unknown as {
        skiSnowGain: { gain: { value: number } };
        jetGain: { gain: { value: number } };
        projLoops: Array<{ active: boolean; dryGain: { gain: { value: number } } }>;
      };
      intern.projLoops[0].active = true;
      intern.projLoops[0].dryGain.gain.value = 0.4;

      // Dead but unpaused: silences local ski/jet loops without killing world 3D emitters
      engine.updateLocalLoops({
        skiing: true,
        grounded: true,
        jetting: true,
        energy: 100,
        maxEnergy: 100,
        speedMs: 40,
        altitudeY: 20,
        carveRate: 0.5,
        surface: 'snow',
        chaingunSpinNorm: 0.8,
        healing: true,
        alive: false,
        paused: false,
        dt: 1 / 60,
      });
      expect(intern.skiSnowGain.gain.value).toBe(0);
      expect(intern.jetGain.gain.value).toBe(0);
      expect(intern.projLoops[0].active).toBe(true);
      expect(intern.projLoops[0].dryGain.gain.value).toBe(0.4);

      // Paused: silences both local and world loops
      engine.updateLocalLoops({
        skiing: false,
        grounded: true,
        jetting: false,
        energy: 100,
        maxEnergy: 100,
        speedMs: 0,
        altitudeY: 20,
        carveRate: 0,
        surface: 'snow',
        chaingunSpinNorm: 0,
        healing: false,
        alive: true,
        paused: true,
        dt: 1 / 60,
      });
      expect(intern.projLoops[0].active).toBe(false);
      expect(intern.projLoops[0].dryGain.gain.value).toBe(0);

      // Local weapon fire must not consume a pooled spatial voice (single source + wet send)
      engine.setPaused(false);
      engine.playWeaponFire('discus', { x: 0, y: 20, z: 0 }, { x: 0, y: 20, z: 0 }, true);
      expect(engine.getTelemetry().activeOneShotVoices).toBe(0);

      // radioBus must follow sfxVolume (setting sfxVolume=0 silences radio comms)
      const voiceIntern = engine as unknown as {
        radioBus: { gain: { value: number } };
        ambientBus: { gain: { value: number } };
        activeVoiceSource: { onended: (() => void) | null } | null;
        activeVoiceNodes: Array<{ disconnect: () => void }>;
      };
      engine.setSettings({ sfxVolume: 0 });
      expect(voiceIntern.radioBus.gain.value).toBe(0);
      engine.setSettings({ sfxVolume: 0.75, ambientVolume: 0.8 });
      expect(voiceIntern.radioBus.gain.value).toBeCloseTo(0.75, 4);

      // Playing a voice ducks ambient wind; lowering ambientVolume mid-speech must NOT snap back to stale 0.8 on end
      const dummyBuf = { duration: 1.5 } as unknown as AudioBuffer;
      engine.playVoiceBuffer(dummyBuf, { pos: { x: 2, y: 20, z: 2 }, spatial: true, radioMix: 1.0, durationSec: 1.5 });
      expect(voiceIntern.ambientBus.gain.value).toBeCloseTo(0.6, 4);
      expect(voiceIntern.activeVoiceNodes.length).toBeGreaterThan(0);

      engine.setSettings({ ambientVolume: 0.2 });
      expect(voiceIntern.ambientBus.gain.value).toBeCloseTo(0.15, 4);

      // Simulate voice clip finishing -> restores current 0.2 (not stale 0.8) and clears transient nodes
      voiceIntern.activeVoiceSource?.onended?.();
      expect(voiceIntern.ambientBus.gain.value).toBeCloseTo(0.2, 4);
      expect(voiceIntern.activeVoiceNodes.length).toBe(0);

      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });
});
