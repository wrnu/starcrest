import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  DEATH_SCREAM_MAX_DIST_M,
  MAX_CONCURRENT_DEATH_SCREAMS,
  SoundEngine,
  computeAirAbsorptionHz,
  computeDopplerRate,
  computeReverbSend,
  computeSpeedOfSoundDelay,
  sanitizeDecodedLoopBuffer,
  selectVoiceSlot,
  SPEED_OF_SOUND,
  type SfxManifest,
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

describe('Starcrest v8 Neural SFX Pack, Loop Sanitizer & Runtime Hot-Swap (STARCREST-039..041)', () => {
  const SFX_DIR = path.resolve(process.cwd(), 'public', 'audio', 'sfx');

  function createMockDecodeAudioContext(
    decodeImpl?: (buf: ArrayBuffer) => Promise<AudioBuffer>
  ) {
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
    const createdSources: Array<{
      buffer: AudioBuffer | null;
      loop: boolean;
      stopped: boolean;
      disconnected: boolean;
      started: boolean;
    }> = [];
    const makeNode = () => ({
      connect(dest: unknown) {
        return dest;
      },
      disconnect() {},
    });

    const createBuffer = (ch: number, len: number, sr: number) => {
      const channels = Array.from({ length: ch }, () => new Float32Array(len));
      return {
        numberOfChannels: ch,
        length: len,
        sampleRate: sr,
        duration: len / sr,
        getChannelData: (i: number) => channels[i],
      };
    };

    const ctx = {
      sampleRate: 44100,
      currentTime: 1.0,
      state: 'running',
      destination: makeNode(),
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
      decodeAudioData:
        decodeImpl ??
        (async (arr: ArrayBuffer) => {
          const view = new Uint8Array(arr);
          const tag = view[0] ?? 1;
          const b = createBuffer(1, 2048, 44100);
          const ch = b.getChannelData(0);
          for (let i = 0; i < ch.length; i++) {
            ch[i] = Math.sin((i / ch.length) * Math.PI * 2 * tag) * 0.5;
          }
          return b as unknown as AudioBuffer;
        }),
      createBuffer,
      createGain() {
        return { ...makeNode(), gain: makeParam(1) };
      },
      createBiquadFilter() {
        return { ...makeNode(), type: 'lowpass', frequency: makeParam(1000), Q: makeParam(1) };
      },
      createConvolver() {
        return { ...makeNode(), buffer: null, normalize: true };
      },
      createDynamicsCompressor() {
        return {
          ...makeNode(),
          threshold: makeParam(-12),
          knee: makeParam(12),
          ratio: makeParam(4),
          attack: makeParam(0.01),
          release: makeParam(0.1),
        };
      },
      createPanner() {
        return {
          ...makeNode(),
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
        const rec = {
          buffer: null as AudioBuffer | null,
          loop: false,
          stopped: false,
          disconnected: false,
          started: false,
          playbackRate: makeParam(1),
          onended: null as (() => void) | null,
          connect(dest: unknown) {
            return dest;
          },
          disconnect() {
            rec.disconnected = true;
          },
          start() {
            rec.started = true;
          },
          stop() {
            rec.stopped = true;
          },
        };
        createdSources.push(rec);
        return rec;
      },
    };
    return { ctx, createdSources };
  }

  it('ships a valid v15 neural SFX & music manifest (>= 64 keys) with all MP3 clips present and <= 2.25 MiB', () => {
    const manifestPath = path.join(SFX_DIR, 'manifest.json');
    expect(fs.existsSync(manifestPath), 'missing public/audio/sfx/manifest.json').toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SfxManifest;
    expect(manifest.version).toBeGreaterThanOrEqual(1);
    expect(manifest.engine).toBe('stable-audio-3-small-sfx');
    expect(manifest.keyCount).toBeGreaterThanOrEqual(64);

    const entries = Object.entries(manifest.entries);
    expect(entries.length).toBe(manifest.keyCount);

    let fileCount = 0;
    let totalBytes = fs.statSync(manifestPath).size;
    for (const [key, entry] of entries) {
      expect(entry, `missing entry for ${key}`).toBeDefined();
      expect(Array.isArray(entry!.files) && entry!.files.length > 0, `empty files for ${key}`).toBe(true);
      for (const rel of entry!.files) {
        const full = path.resolve(process.cwd(), 'public', rel);
        expect(fs.existsSync(full), `missing SFX clip ${rel}`).toBe(true);
        const sz = fs.statSync(full).size;
        expect(sz, `tiny/empty SFX clip ${rel}`).toBeGreaterThan(1000);
        totalBytes += sz;
        fileCount++;
      }
    }

    expect(manifest.fileCount).toBe(fileCount);
    expect(totalBytes).toBeLessThanOrEqual(2.25 * 1024 * 1024);

    for (const loopKey of [
      'ski_snow_loop',
      'ski_rock_loop',
      'ski_metal_loop',
      'jet_loop',
      'chaingun_spin_loop',
      'wind_alpine_loop',
      'pack_repair_loop',
      'vehicle_hover_loop',
      'music_menu_loop',
      'music_overtime_loop',
    ] as const) {
      expect(manifest.entries[loopKey]?.loop, `${loopKey} must be flagged loop=true`).toBe(true);
    }
    for (const reqKey of [
      'elf_zap',
      'blaster_fire',
      'blaster_ricochet',
      'targeter_paint',
      'mine_throw',
      'mine_arm',
      'mine_disc_boom',
      'beacon_place',
      'deploy_place',
      'repair_kit',
      'drop_pickup',
      'crater_thud',
      'turret_link',
      'vehicle_spawn',
      'vehicle_board',
      'vehicle_eject',
      'outpost_capture',
      'sensor_jammer_on',
      'forcefield_pass',
      'missile_lock_warn',
      'music_victory',
      'music_defeat',
    ] as const) {
      expect(manifest.entries[reqKey]?.files?.length ?? 0, `missing neural key ${reqKey}`).toBeGreaterThan(0);
    }
  });

  it('sanitizeDecodedLoopBuffer trims MP3 padding, smooths wrap seam, preserves >=60%, and clamps non-finite PCM', () => {
    const { ctx } = createMockDecodeAudioContext();
    const sr = 44100;
    const padLead = 600;
    const padTrail = 700;
    const activeLen = 8000;
    const totalLen = padLead + activeLen + padTrail;

    // Build a stereo buffer with leading/trailing near-silence + continuous wave + NaN/clipping spikes
    const raw = ctx.createBuffer(2, totalLen, sr);
    for (let ch = 0; ch < 2; ch++) {
      const data = raw.getChannelData(ch);
      for (let i = 0; i < activeLen; i++) {
        data[padLead + i] = 0.5 * Math.sin((2 * Math.PI * 10 * i) / activeLen);
      }
      data[padLead + 100] = Number.NaN;
      data[padLead + 101] = 4.5;
      data[padLead + 102] = -3.2;
    }

    const sanitized = sanitizeDecodedLoopBuffer(
      ctx as unknown as BaseAudioContext,
      raw as unknown as AudioBuffer,
      0.014
    );

    expect(sanitized.numberOfChannels).toBe(2);
    expect(sanitized.length).toBeLessThan(totalLen);
    expect(sanitized.length).toBeGreaterThan(Math.floor(activeLen * 0.8));

    for (let ch = 0; ch < 2; ch++) {
      const out = sanitized.getChannelData(ch);
      for (let i = 0; i < out.length; i++) {
        expect(Number.isFinite(out[i])).toBe(true);
        expect(out[i]).toBeGreaterThanOrEqual(-1);
        expect(out[i]).toBeLessThanOrEqual(1);
      }
      // Boundary continuity across wrap (out[end-1] -> out[0]) must have zero sudden step
      expect(Math.abs(out[0] - out[out.length - 1])).toBeLessThan(0.05);
    }

    // Mostly silent buffer still preserves at least 60% of original length before crossfade fold
    const mostlySilent = ctx.createBuffer(1, 2000, sr);
    mostlySilent.getChannelData(0)[1000] = 0.4;
    const kept = sanitizeDecodedLoopBuffer(
      ctx as unknown as BaseAudioContext,
      mostlySilent as unknown as AudioBuffer,
      0.01
    );
    expect(kept.length).toBeGreaterThanOrEqual(Math.floor(2000 * 0.6) - Math.floor(0.01 * sr));
  });

  it('hot-swaps neural SFX buffers, replaces live local loops & spinSource, marks spatial loops for rebind, and releases raw bytes', async () => {
    const { ctx } = createMockDecodeAudioContext();
    const g = globalThis as unknown as {
      window?: { AudioContext?: unknown };
      fetch?: typeof fetch;
    };
    const prevWindow = g.window;
    const prevFetch = g.fetch;

    const mockManifest: SfxManifest = {
      version: 1,
      engine: 'stable-audio-3-small-sfx',
      keyCount: 3,
      fileCount: 3,
      entries: {
        fire_discus: { loop: false, gainScale: 1.15, files: ['audio/sfx/fire_discus_01.mp3'] },
        chaingun_spin_loop: { loop: true, gainScale: 0.9, files: ['audio/sfx/chaingun_spin_loop.mp3'] },
        jet_loop: { loop: true, gainScale: 1.0, files: ['audio/sfx/jet_loop.mp3'] },
      },
    };

    const fetchMock = vi.fn(async (url: string | URL) => {
      const s = String(url);
      if (s.endsWith('audio/sfx/manifest.json')) {
        return { ok: true, json: async () => mockManifest } as unknown as Response;
      }
      const bytes = new Uint8Array([s.includes('fire_discus') ? 3 : 5, 1, 2, 3]);
      return { ok: true, arrayBuffer: async () => bytes.buffer } as unknown as Response;
    });

    g.window = { AudioContext: function MockAudioContext() { return ctx; } };
    g.fetch = fetchMock as unknown as typeof fetch;

    try {
      const engine = new SoundEngine();
      engine.prefetchSfx();
      await vi.waitFor(() => {
        expect(engine.getTelemetry().sfxSamplesTotal).toBe(3);
      });

      engine.unlock();
      const intern = engine as unknown as {
        spinSource: { buffer: AudioBuffer | null; stopped: boolean } | null;
        localLoopEntries: Map<string, { source: { buffer: AudioBuffer | null; stopped: boolean } | null }>;
        botLoops: Array<{ currentKey: string | null }>;
        rawSfxBuffers: Map<string, ArrayBuffer>;
        sfxGainScales: Map<string, number>;
      };

      const oldSpinSource = intern.spinSource;
      const oldJetSource = intern.localLoopEntries.get('jet_loop')?.source ?? null;
      intern.botLoops[0].currentKey = 'jet_loop';

      await vi.waitFor(() => {
        const tel = engine.getTelemetry();
        expect(tel.sfxPackReady).toBe(true);
        expect(tel.sfxSamplesLoaded).toBe(3);
      });

      // Old procedural loop sources stopped & replaced; spinSource updated to the new neural source
      expect(oldSpinSource?.stopped).toBe(true);
      expect(oldJetSource?.stopped).toBe(true);
      expect(intern.spinSource).not.toBe(oldSpinSource);
      expect(intern.spinSource).toBe(intern.localLoopEntries.get('chaingun_spin_loop')?.source);
      // Matching spatial loop slot reset to null so next updateWorldEmitters() rebinds neural buffer
      expect(intern.botLoops[0].currentKey).toBeNull();
      // Gain scales applied & raw MP3 ArrayBuffers freed immediately after decode
      expect(intern.sfxGainScales.get('fire_discus')).toBeCloseTo(1.15, 4);
      expect(intern.rawSfxBuffers.size).toBe(0);

      engine.dispose();
    } finally {
      g.window = prevWindow;
      g.fetch = prevFetch;
    }
  });

  it('gracefully keeps procedural fallback on 404/network/decode errors and ignores stale results after dispose()', async () => {
    const g = globalThis as unknown as {
      window?: { AudioContext?: unknown };
      fetch?: typeof fetch;
    };
    const prevWindow = g.window;
    const prevFetch = g.fetch;

    try {
      // 1. Offline / 404 manifest -> zero errors, procedural bank remains fully playable
      const { ctx: ctxOffline } = createMockDecodeAudioContext();
      g.window = { AudioContext: function MockAudioContext() { return ctxOffline; } };
      g.fetch = vi.fn(async () => ({ ok: false, status: 404 } as unknown as Response)) as unknown as typeof fetch;

      const offlineEngine = new SoundEngine();
      offlineEngine.prefetchSfx();
      offlineEngine.unlock();
      await new Promise((r) => setTimeout(r, 15));

      const telOffline = offlineEngine.getTelemetry();
      expect(telOffline.bankCount).toBe(88);
      expect(telOffline.sfxPackReady).toBe(false);
      expect(telOffline.sfxSamplesLoaded).toBe(0);
      offlineEngine.setPaused(false);
      expect(() =>
        offlineEngine.playWeaponFire('discus', { x: 0, y: 10, z: 0 }, { x: 0, y: 10, z: 0 }, true)
      ).not.toThrow();
      offlineEngine.dispose();

      // 2. dispose() called mid-decode -> loadGen guard discards stale decoded buffer cleanly
      let resolveDecode!: (buf: AudioBuffer) => void;
      const pendingDecode = new Promise<AudioBuffer>((res) => {
        resolveDecode = res;
      });
      const { ctx: ctxMid } = createMockDecodeAudioContext(() => pendingDecode);
      g.window = { AudioContext: function MockAudioContext() { return ctxMid; } };
      g.fetch = vi.fn(async (url: string | URL) => {
        if (String(url).endsWith('manifest.json')) {
          return {
            ok: true,
            json: async () => ({
              version: 1,
              keyCount: 1,
              fileCount: 1,
              entries: { fire_discus: { loop: false, files: ['audio/sfx/fire_discus_01.mp3'] } },
            }),
          } as unknown as Response;
        }
        return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer } as unknown as Response;
      }) as unknown as typeof fetch;

      const midEngine = new SoundEngine();
      midEngine.prefetchSfx();
      midEngine.unlock();
      await new Promise((r) => setTimeout(r, 15));

      // Dispose while decodeAudioData is still in flight
      midEngine.dispose();
      resolveDecode(ctxMid.createBuffer(1, 512, 44100) as unknown as AudioBuffer);
      await new Promise((r) => setTimeout(r, 15));

      expect(midEngine.getTelemetry().sfxSamplesLoaded).toBe(0);
      expect(midEngine.getTelemetry().sfxPackReady).toBe(false);
    } finally {
      g.window = prevWindow;
      g.fetch = prevFetch;
    }
  });

  it('routes all 6 weapons to dedicated SoundKeys at natural 1.0 pitch and verifies all 11 v11 SFX keys exist', async () => {
    const manifestPath = path.join(SFX_DIR, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as SfxManifest;

    const v11Keys = [
      'fire_laser',
      'fire_plasma',
      'fire_mortar',
      'explode_mortar',
      'explode_plasma',
      'pack_energy_surge',
      'pack_shield_activate',
      'pack_shield_hit',
      'pack_repair_loop',
      'weapon_switch_heavy',
      'blue_plate_chime',
    ] as const;

    for (const k of v11Keys) {
      const entry = manifest.entries[k];
      expect(entry, `missing v11 manifest entry ${k}`).toBeDefined();
      for (const rel of entry!.files) {
        expect(fs.existsSync(path.resolve(process.cwd(), 'public', rel)), `missing ${rel}`).toBe(true);
      }
    }

    const { ctx } = createMockDecodeAudioContext();
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = { AudioContext: function MockAudioContext() { return ctx; } };
    try {
      const engine = new SoundEngine();
      await engine.unlock();
      engine.setPaused(false);

      const intern = engine as unknown as {
        bank: { buffers: Map<string, AudioBuffer[]> };
        repairBeamGain: { gain: { value: number } };
        playLocalBuffer: (key: string, gain: number, rate?: number, bus?: string, jitter?: number, wet?: number) => void;
      };
      for (const k of v11Keys) {
        expect(intern.bank.buffers.has(k), `missing procedural fallback for ${k}`).toBe(true);
      }

      const played: Array<{ key: string; rate: number }> = [];
      const origPlayLocal = intern.playLocalBuffer.bind(engine);
      intern.playLocalBuffer = (key, gain, rate = 1.0, bus, jitter, wet) => {
        played.push({ key, rate });
        origPlayLocal(key, gain, rate, bus, jitter, wet);
      };

      const weapons = ['discus', 'chaingun', 'grenade', 'laser', 'plasma', 'blaster', 'mortar'] as const;
      for (const w of weapons) {
        engine.playWeaponFire(w, { x: 0, y: 20, z: 0 }, { x: 0, y: 20, z: 0 }, true);
      }
      expect(played.map((p) => p.key)).toEqual([
        'fire_discus',
        'fire_chaingun',
        'fire_grenade',
        'fire_laser',
        'fire_plasma',
        'blaster_fire',
        'fire_mortar',
      ]);
      for (const p of played) {
        expect(p.rate).toBe(1.0);
      }

      // Repair beam loop activates cleanly and mutes on release & pause
      engine.updateRepairBeamAudio(true);
      expect(intern.repairBeamGain.gain.value).toBeGreaterThan(0);
      engine.updateRepairBeamAudio(false);
      expect(intern.repairBeamGain.gain.value).toBe(0);

      engine.updateRepairBeamAudio(true);
      engine.setPaused(true);
      expect(intern.repairBeamGain.gain.value).toBe(0);

      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });


  it('supports v15 musicVolume bus, setMusicState transitions, playMatchSting, vehicle_hover_loop modulation & biome wind (STARCREST-096)', () => {
    const { ctx } = createMockDecodeAudioContext();
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = { AudioContext: function MockAudioContext() { return ctx; } };

    try {
      const engine = new SoundEngine();
      expect(engine.getSettings().musicVolume).toBeCloseTo(0.45, 4);
      engine.unlock();

      const intern = engine as unknown as {
        musicGain: { gain: { value: number } };
        musicLoopGain: { gain: { value: number } };
        musicLoopKey: string | null;
        musicStingActive: boolean;
        vehicleHoverGain: { gain: { value: number } };
        vehicleHoverSource: { playbackRate: { value: number } };
        windSource: { playbackRate: { value: number } };
      };

      // Menu music plays smoothly even while paused on Start overlay
      engine.setMusicState('menu');
      expect(engine.getMusicState()).toBe('menu');
      expect(intern.musicLoopKey).toBe('music_menu_loop');
      expect(intern.musicLoopGain.gain.value).toBeGreaterThan(0.2);
      expect(intern.musicGain.gain.value).toBeCloseTo(0.45, 4);

      // Gameplay fades music out cleanly
      engine.setPaused(false);
      engine.setMusicState('gameplay');
      expect(engine.getMusicState()).toBe('gameplay');
      expect(intern.musicLoopGain.gain.value).toBe(0);

      // Overtime engages driving tension loop
      engine.setMusicState('overtime');
      expect(intern.musicLoopKey).toBe('music_overtime_loop');
      expect(intern.musicLoopGain.gain.value).toBeGreaterThan(0.2);

      // Music volume slider updates musicGain cleanly
      engine.setSettings({ musicVolume: 0.75 });
      expect(engine.getTelemetry().musicVolume).toBeCloseTo(0.75, 4);
      expect(intern.musicGain.gain.value).toBeCloseTo(0.75, 4);

      // Victory/Defeat sting silences active loop and activates sting
      engine.playMatchSting('victory');
      expect(engine.getMusicState()).toBe('none');
      expect(intern.musicLoopGain.gain.value).toBe(0);
      expect(intern.musicStingActive).toBe(true);

      // Vehicle hover loop modulates pitch & gain by hull, speed, and boost + biome wind pitch
      engine.updateLocalLoops({
        skiing: false,
        grounded: false,
        jetting: false,
        energy: 100,
        maxEnergy: 100,
        speedMs: 55,
        altitudeY: 40,
        carveRate: 0,
        surface: 'snow',
        chaingunSpinNorm: 0,
        healing: false,
        alive: true,
        paused: false,
        dt: 1 / 60,
        vehicleKind: 'scout',
        vehicleSpeedMs: 55,
        vehicleBoosting: true,
        mapId: 'skybridge_canyon',
      });
      const scoutPitch = intern.vehicleHoverSource.playbackRate.value;
      expect(intern.vehicleHoverGain.gain.value).toBeGreaterThan(0.2);
      expect(intern.windSource.playbackRate.value).toBeCloseTo(0.84, 2);

      engine.updateLocalLoops({
        skiing: false,
        grounded: false,
        jetting: false,
        energy: 100,
        maxEnergy: 100,
        speedMs: 25,
        altitudeY: 40,
        carveRate: 0,
        surface: 'rock',
        chaingunSpinNorm: 0,
        healing: false,
        alive: true,
        paused: false,
        dt: 1 / 60,
        vehicleKind: 'hpc',
        vehicleSpeedMs: 25,
        vehicleBoosting: false,
        mapId: 'sunscorch_basin',
      });
      expect(intern.vehicleHoverSource.playbackRate.value).toBeLessThan(scoutPitch - 0.35);
      expect(intern.windSource.playbackRate.value).toBeCloseTo(0.93, 2);

      // Dedicated cues execute without error
      expect(() => {
        engine.playVehicleCue('spawn');
        engine.playVehicleCue('board');
        engine.playVehicleCue('eject');
        engine.playVehicleCue('outpost_flip');
        engine.playPackCue('sensor_jammer');
        engine.playForceFieldPass();
        engine.playMissileLockWarn();
      }).not.toThrow();

      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });
});


describe('STARCREST-144 Polyphonic 1P & 3D Spatial Death Scream Audio Path', () => {
  function createDeathScreamMockCtx(initialState: 'running' | 'suspended' = 'running') {
    const connections: Array<{ from: string; to: string }> = [];
    const createdSources: Array<{
      _id: string;
      buffer: AudioBuffer | null;
      playbackRate: { value: number; setValueAtTime: (v: number) => void };
      onended: (() => void) | null;
      startedAt: number | null;
      stopped: boolean;
      disconnected: boolean;
      start: (when?: number) => void;
      stop: () => void;
      connect: (dest: { _id?: string }) => unknown;
      disconnect: () => void;
    }> = [];
    const createdPanners: Array<{
      _id: string;
      panningModel: string;
      maxDistance: number;
    }> = [];
    let nodeId = 0;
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
      currentTime: 2.0,
      state: initialState,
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
      resume: vi.fn(async () => {
        ctx.state = 'running';
      }),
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
        const node = {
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
        createdPanners.push(node);
        return node;
      },
      createBufferSource() {
        const id = `source_${++nodeId}`;
        const src = {
          _id: id,
          buffer: null as AudioBuffer | null,
          loop: false,
          playbackRate: makeParam(1),
          onended: null as (() => void) | null,
          startedAt: null as number | null,
          stopped: false,
          disconnected: false,
          connect(dest: { _id?: string }) {
            connections.push({ from: id, to: dest?._id ?? 'unknown' });
            return dest;
          },
          disconnect() {
            src.disconnected = true;
          },
          start(when = 0) {
            src.startedAt = when;
          },
          stop() {
            src.stopped = true;
          },
        };
        createdSources.push(src);
        return src;
      },
    };
    return { ctx, connections, createdSources, createdPanners };
  }

  it('plays 1P & 3D spatial death screams, enforces 115m cull, 4-voice polyphony cap, voiceVolume & WebRTC deafen immunity', async () => {
    const { ctx, createdSources, createdPanners } = createDeathScreamMockCtx();
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = { AudioContext: function MockAudioContext() { return ctx; } };

    try {
      const engine = new SoundEngine();
      await engine.unlockAsync();
      engine.setPaused(false);
      engine.updateListener({ x: 0, y: 10, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 });

      const dummyBuf = ctx.createBuffer(1, 4096, 44100) as unknown as AudioBuffer;

      // 1. WebRTC voiceDeafened does NOT silence in-world death screams
      engine.setVoiceDeafened(true);
      expect(
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: 0, y: 10, z: 0 },
          isLocal: true,
        })
      ).toBe(true);
      expect(engine.getActiveDeathScreamCount()).toBe(1);

      // 2. voiceVolume === 0 silences death screams cleanly
      engine.setSettings({ voiceVolume: 0 });
      expect(
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: 0, y: 10, z: 0 },
          isLocal: true,
        })
      ).toBe(false);
      engine.setSettings({ voiceVolume: 0.9 });

      // 3. Remote > 115m and non-finite positions are culled cleanly
      expect(
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: DEATH_SCREAM_MAX_DIST_M + 1, y: 10, z: 0 },
          isLocal: false,
        })
      ).toBe(false);
      expect(
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: Number.NaN, y: 10, z: 0 },
          isLocal: false,
        })
      ).toBe(false);

      // 4. Remote within 110m uses HRTF + velocity-clamped Doppler; 112m uses equalpower
      const beforePanners = createdPanners.length;
      expect(
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: 0, y: 10, z: 30 },
          vel: { x: 0, y: 0, z: -200 },
          isLocal: false,
        })
      ).toBe(true);
      const nearPanner = createdPanners[beforePanners];
      expect(nearPanner.panningModel).toBe('HRTF');
      expect(nearPanner.maxDistance).toBe(DEATH_SCREAM_MAX_DIST_M);
      const nearSrc = createdSources[createdSources.length - 1];
      expect(nearSrc.playbackRate.value).toBeGreaterThanOrEqual(0.8);
      expect(nearSrc.playbackRate.value).toBeLessThanOrEqual(1.25);

      expect(
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: 0, y: 10, z: 112 },
          isLocal: false,
        })
      ).toBe(true);
      expect(createdPanners[createdPanners.length - 1].panningModel).toBe('equalpower');

      // 5. Polyphony cap evicts oldest active scream once > MAX_CONCURRENT_DEATH_SCREAMS (4)
      for (let i = 0; i < 4; i++) {
        engine.playDeathScreamBuffer(dummyBuf, {
          pos: { x: 10 + i, y: 10, z: 0 },
          isLocal: false,
        });
      }
      expect(engine.getActiveDeathScreamCount()).toBe(MAX_CONCURRENT_DEATH_SCREAMS);

      // 6. Pause tears down all active death screams cleanly
      engine.setPaused(true);
      expect(engine.getActiveDeathScreamCount()).toBe(0);

      // 7. playVoicePreviewBuffer plays even while paused and restores master silence on end
      const intern = engine as unknown as {
        masterBus: { gain: { value: number } };
        activePreviewSource: { onended: (() => void) | null } | null;
      };
      expect(engine.playVoicePreviewBuffer(dummyBuf, 0.9)).toBe(true);
      expect(intern.masterBus.gain.value).toBeGreaterThan(0);
      intern.activePreviewSource?.onended?.();
      expect(intern.masterBus.gain.value).toBe(0);

      // 8. playDeath(0.22) schedules delayed flatline at ctx.currentTime + 0.22
      engine.setPaused(false);
      const prevCount = createdSources.length;
      engine.playDeath(0.22);
      expect(createdSources.length).toBe(prevCount + 1);
      expect(createdSources[createdSources.length - 1].startedAt).toBeCloseTo(2.22, 4);

      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });

  it('unlockAsync() awaits suspended AudioContext.resume() cleanly for first-click previews', async () => {
    const { ctx } = createDeathScreamMockCtx('suspended');
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = { AudioContext: function MockAudioContext() { return ctx; } };

    try {
      const engine = new SoundEngine();
      const running = await engine.unlockAsync();
      expect(ctx.resume).toHaveBeenCalledTimes(1);
      expect(running).toBe(true);
      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });
});

describe("STARCREST-148 Jump, Ski, Landing & Jetpack Audio Mix Rebalance (v18.7)", () => {
  function createMovementMockCtx(initialTime = 0) {
    const makeParam = (init = 0) => ({
      value: init,
      setValueAtTime(v: number) {
        this.value = v;
      },
      setTargetAtTime(v: number) {
        this.value = v;
      },
      linearRampToValueAtTime(v: number) {
        this.value = v;
      },
      cancelScheduledValues() {
        return this;
      },
    });
    const makeNode = () => ({
      connect(dest: unknown) {
        return dest;
      },
      disconnect() {},
    });
    const createBuffer = (ch: number, len: number, sr: number) => {
      const channels = Array.from({ length: ch }, () => new Float32Array(len));
      return {
        numberOfChannels: ch,
        length: len,
        sampleRate: sr,
        duration: len / sr,
        getChannelData: (i: number) => channels[i],
      };
    };
    const ctx = {
      sampleRate: 44100,
      currentTime: initialTime,
      state: "running",
      destination: makeNode(),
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
      resume: vi.fn(async () => {
        ctx.state = "running";
      }),
      close: vi.fn(async () => {
        ctx.state = "closed";
      }),
      createBuffer,
      createGain() {
        return { ...makeNode(), gain: makeParam(1) };
      },
      createBiquadFilter() {
        return { ...makeNode(), type: "lowpass", frequency: makeParam(1000), Q: makeParam(1) };
      },
      createConvolver() {
        return { ...makeNode(), buffer: null, normalize: true };
      },
      createDynamicsCompressor() {
        return {
          ...makeNode(),
          threshold: makeParam(-12),
          knee: makeParam(12),
          ratio: makeParam(4),
          attack: makeParam(0.01),
          release: makeParam(0.1),
        };
      },
      createPanner() {
        return {
          ...makeNode(),
          panningModel: "HRTF",
          distanceModel: "inverse",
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
          ...makeNode(),
          buffer: null as AudioBuffer | null,
          loop: false,
          playbackRate: makeParam(1),
          onended: null as (() => void) | null,
          start: vi.fn(),
          stop: vi.fn(),
        };
      },
    };
    return ctx;
  }

  it("rebalances jump/ski-catch/landing/jet one-shots and enforces tap-ski cooldowns", async () => {
    const ctx = createMovementMockCtx(0);
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = { AudioContext: function MockAudioContext() { return ctx; } };

    try {
      const engine = new SoundEngine();
      await engine.unlock();
      engine.setPaused(false);

      const played: Array<{ key: string; gain: number }> = [];
      const intern = engine as unknown as {
        playLocalBuffer: (
          key: string,
          gain: number,
          rate?: number,
          bus?: string,
          jitter?: number,
          wet?: number
        ) => void;
      };
      const origPlayLocal = intern.playLocalBuffer.bind(engine);
      intern.playLocalBuffer = (key, gain, rate, bus, jitter, wet) => {
        played.push({ key, gain });
        origPlayLocal(key, gain, rate, bus, jitter, wet);
      };

      // 1. playJump fires at t=0 with gain 0.12 and enforces 140ms cooldown
      engine.playJump();
      ctx.currentTime = 0.08;
      engine.playJump(); // suppressed
      ctx.currentTime = 0.139;
      engine.playJump(); // still suppressed
      ctx.currentTime = 0.145;
      engine.playJump(); // allowed
      const jumpCalls = played.filter((p) => p.key === "jump_push");
      expect(jumpCalls).toHaveLength(2);
      expect(jumpCalls[0].gain).toBeCloseTo(0.12, 4);
      expect(jumpCalls[1].gain).toBeCloseTo(0.12, 4);

      // Paused call does not consume cooldown
      engine.setPaused(true);
      ctx.currentTime = 0.5;
      engine.playJump();
      engine.setPaused(false);
      ctx.currentTime = 0.52;
      engine.playJump();
      expect(played.filter((p) => p.key === "jump_push")).toHaveLength(3);

      // 2. playSkiCatch fires at gain 0.13 and enforces 260ms cooldown
      ctx.currentTime = 1.0;
      engine.playSkiCatch(45);
      ctx.currentTime = 1.15;
      engine.playSkiCatch(50); // suppressed
      ctx.currentTime = 1.259;
      engine.playSkiCatch(55); // still suppressed
      ctx.currentTime = 1.265;
      engine.playSkiCatch(60); // allowed
      const catchCalls = played.filter((p) => p.key === "ski_catch_bite");
      expect(catchCalls).toHaveLength(2);
      expect(catchCalls[0].gain).toBeCloseTo(0.13, 4);
      expect(catchCalls[1].gain).toBeCloseTo(0.13, 4);

      // 3. playLanding uses 0.14 + 0.26*norm normally and 0.40x attenuation when skiing downhill
      engine.playLanding(25, "snow"); // norm = 1.0 -> 0.40
      engine.playLanding(25, "snow", true); // skiing -> 0.40 * 0.40 = 0.16
      engine.playLanding(14, "rock", false); // norm = 0.5 -> 0.27
      engine.playLanding(14, "rock", true); // skiing -> 0.27 * 0.40 = 0.108
      const landSnow = played.filter((p) => p.key === "land_snow");
      const landRock = played.filter((p) => p.key === "land_rock");
      expect(landSnow).toHaveLength(2);
      expect(landSnow[0].gain).toBeCloseTo(0.4, 4);
      expect(landSnow[1].gain).toBeCloseTo(0.16, 4);
      expect(landRock).toHaveLength(2);
      expect(landRock[0].gain).toBeCloseTo(0.27, 4);
      expect(landRock[1].gain).toBeCloseTo(0.108, 4);

      // 4. playJetIgnite (0.18) and playJetStop (0.13)
      engine.playJetIgnite();
      engine.playJetStop();
      expect(played.find((p) => p.key === "jet_ignite")?.gain).toBeCloseTo(0.18, 4);
      expect(played.find((p) => p.key === "jet_stop")?.gain).toBeCloseTo(0.13, 4);

      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });

  it("rebalances continuous skiBase gain, warm 650..2760 Hz skiFilter cutoff, and 0.18 jet_loop gain", async () => {
    const ctx = createMovementMockCtx(1.0);
    const g = globalThis as unknown as { window?: { AudioContext?: unknown } };
    const prevWindow = g.window;
    g.window = { AudioContext: function MockAudioContext() { return ctx; } };

    try {
      const engine = new SoundEngine();
      await engine.unlock();
      engine.setPaused(false);

      const intern = engine as unknown as {
        skiSnowGain: { gain: { value: number } };
        skiRockGain: { gain: { value: number } };
        skiMetalGain: { gain: { value: number } };
        skiFilter: { frequency: { value: number } };
        jetGain: { gain: { value: number } };
      };

      const baseParams = {
        skiing: true,
        grounded: true,
        jetting: false,
        energy: 100,
        maxEnergy: 100,
        speedMs: 0,
        altitudeY: 16,
        carveRate: 0,
        surface: "snow" as const,
        chaingunSpinNorm: 0,
        healing: false,
        paused: false,
        dt: 1 / 60,
      };

      // Low-speed snow ski: skiBase = 0.02, skiFilter = 650 Hz, jetGain = 0
      engine.updateLocalLoops(baseParams);
      expect(intern.skiSnowGain.gain.value).toBeCloseTo(0.02, 4);
      expect(intern.skiFilter.frequency.value).toBeCloseTo(650, 2);
      expect(intern.jetGain.gain.value).toBe(0);

      // High-speed carving snow ski + active jetpack:
      // skiBase = (0.02 + 0.10) * (1 + 0.35 * 0.45) = 0.1389
      // skiFilter = 650 + 1900 + 0.35 * 600 = 2760 Hz
      // jetGain = 0.18
      engine.updateLocalLoops({
        ...baseParams,
        speedMs: 65,
        carveRate: 2.0,
        jetting: true,
      });
      expect(intern.skiSnowGain.gain.value).toBeCloseTo(0.1389, 4);
      expect(intern.skiFilter.frequency.value).toBeCloseTo(2760, 2);
      expect(intern.jetGain.gain.value).toBeCloseTo(0.18, 4);

      // Rock surface crossfade preserves 0.92x multiplier on rebalanced skiBase
      engine.updateLocalLoops({
        ...baseParams,
        speedMs: 65,
        carveRate: 2.0,
        surface: "rock",
      });
      expect(intern.skiSnowGain.gain.value).toBe(0);
      expect(intern.skiRockGain.gain.value).toBeCloseTo(0.1389 * 0.92, 4);

      // Airborne / non-skiing silences ski loops cleanly
      engine.updateLocalLoops({
        ...baseParams,
        skiing: false,
        grounded: false,
        speedMs: 50,
      });
      expect(intern.skiSnowGain.gain.value).toBe(0);
      expect(intern.skiRockGain.gain.value).toBe(0);
      expect(intern.skiMetalGain.gain.value).toBe(0);

      engine.dispose();
    } finally {
      g.window = prevWindow;
    }
  });
});
