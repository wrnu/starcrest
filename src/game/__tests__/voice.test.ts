import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { QUICK_COMM_KEYS, QUICK_COMMS } from '../sim';
import {
  ACTOR_VOICE_COOLDOWN_SEC,
  computeVoiceEnvelope,
  GLOBAL_VOICE_COOLDOWN_SEC,
  resolveVoicePersona,
  VoiceCommsEngine,
  VoiceDirector,
  type VoiceManifest,
} from '../voice';

const VOICES_DIR = path.resolve(process.cwd(), 'public', 'audio', 'voices');

describe('STARCREST-051 Meaningful Low-Chatter VoiceDirector & Qwen3-TTS Contextual Pack', () => {
  it('ships a v3 contextual voice manifest with all MP3s present, zero spam clips, and <= 0.90 MiB budget', () => {
    const manifestPath = path.join(VOICES_DIR, 'manifest.json');
    expect(fs.existsSync(manifestPath), 'missing public/audio/voices/manifest.json').toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VoiceManifest;
    expect(manifest.version).toBeGreaterThanOrEqual(3);
    expect(manifest.engine).toBe('qwen3-tts-12hz-1.7b-voicedesign');
    expect(manifest.count).toBeGreaterThanOrEqual(35);
    expect(manifest.lines.length).toBe(manifest.count);

    let totalBytes = 0;
    const personas = new Set<string>();
    const categories = new Set<string>();
    for (const entry of manifest.lines) {
      const mp3Path = path.resolve(process.cwd(), 'public', entry.file);
      expect(fs.existsSync(mp3Path), `missing voice clip ${entry.file}`).toBe(true);
      const sz = fs.statSync(mp3Path).size;
      expect(sz, `empty voice clip ${entry.file}`).toBeGreaterThan(1500);
      totalBytes += sz;
      personas.add(entry.persona);
      categories.add(entry.category);
      expect(entry.durationSec).toBeGreaterThan(0.3);
      // Verify pruned spam categories are absent
      expect(['engage', 'ski_boost', 'kill', 'under_fire']).not.toContain(entry.category);
    }

    expect(personas.size).toBe(4);
    expect(categories.has('flag_drop')).toBe(true);
    expect(categories.has('flag_return')).toBe(true);
    expect(categories.has('gen_down')).toBe(true);
    expect(categories.has('gen_up')).toBe(true);
    expect(categories.has('base_attack')).toBe(true);
    expect(categories.has('carrier_down')).toBe(true);
    expect(categories.has('repair_gen')).toBe(true);
    expect(totalBytes).toBeLessThanOrEqual(0.90 * 1024 * 1024);
  });

  it('maps squad callsigns consistently across the 4 voice personas', () => {
    expect(resolveVoicePersona('Valkyrie')).toBe('vanguard_f');
    expect(resolveVoicePersona('Aegis')).toBe('vanguard_f');
    expect(resolveVoicePersona('You')).toBe('vanguard_f');
    expect(resolveVoicePersona('Corsair')).toBe('command_m');
    expect(resolveVoicePersona('Iceman')).toBe('command_m');
    expect(resolveVoicePersona('Kestrel')).toBe('recon_f');
    expect(resolveVoicePersona('Phantom')).toBe('recon_f');
    expect(resolveVoicePersona('Warden')).toBe('heavy_m');
    expect(resolveVoicePersona('Striker')).toBe('heavy_m');
    expect(resolveVoicePersona('Bulwark')).toBe('heavy_m');
  });

  it('strictly blocks enemy radio broadcasts and enforces 9s global / 22s actor cooldowns', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    const dir = new VoiceDirector(manifest.lines);
    dir.setLocalTeam('crimson_talon');

    // Enemy bot callout MUST be silently suppressed!
    const enemyBlocked = dir.request({
      actorId: 'enemy_1',
      actorName: 'Iceman',
      team: 'azure_spire',
      role: 'capper',
      category: 'flag_grab',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(enemyBlocked).toBeNull();

    // Friendly grounded callout succeeds
    const p1 = dir.request({
      actorId: 'bot_1',
      actorName: 'Corsair',
      team: 'crimson_talon',
      role: 'defender',
      category: 'base_attack',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(p1).not.toBeNull();
    expect(dir.getActiveCommState()?.speakerName).toBe('Corsair');

    // Immediate second non-critical line blocked by 9s global cooldown
    const p2 = dir.request({
      actorId: 'bot_2',
      actorName: 'Warden',
      team: 'crimson_talon',
      role: 'raider',
      category: 'flag_drop',
      pos: { x: 5, y: 0, z: 0 },
    });
    expect(p2).toBeNull();

    // Advance 3s -> Priority-0 objective interrupt (gen_down) succeeds
    dir.step(3.0);
    const p3 = dir.request({
      actorId: 'bot_3',
      actorName: 'Kestrel',
      team: 'crimson_talon',
      role: 'chaser',
      category: 'gen_down',
      pos: { x: 10, y: 0, z: 0 },
    });
    expect(p3).not.toBeNull();

    // Player quick_comms ALWAYS plays immediately
    const pQuick = dir.request({
      actorId: 'player',
      actorName: 'You',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_07',
      pos: { x: 0, y: 0, z: 0 },
      isPlayer: true,
    });
    expect(pQuick).not.toBeNull();

    // Advance past 9s global cooldown (but still < 22s actor cooldown) -> Corsair still blocked
    dir.step(GLOBAL_VOICE_COOLDOWN_SEC + 1.0);
    const p4 = dir.request({
      actorId: 'bot_1',
      actorName: 'Corsair',
      team: 'crimson_talon',
      role: 'defender',
      category: 'repair_gen',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(p4).toBeNull();

    // After full actor cooldown expires, Corsair can speak again
    dir.step(ACTOR_VOICE_COOLDOWN_SEC);
    const p5 = dir.request({
      actorId: 'bot_1',
      actorName: 'Corsair',
      team: 'crimson_talon',
      role: 'defender',
      category: 'repair_gen',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(p5).not.toBeNull();
  });

  it('produces strictly bounded [0, 1] syllabic speech envelopes', () => {
    expect(computeVoiceEnvelope(-0.1, 2.0, 1)).toBe(0);
    expect(computeVoiceEnvelope(2.1, 2.0, 1)).toBe(0);
    let peak = 0;
    for (let t = 0; t <= 2.0; t += 0.05) {
      const e = computeVoiceEnvelope(t, 2.0, 3);
      expect(e).toBeGreaterThanOrEqual(0);
      expect(e).toBeLessThanOrEqual(1);
      if (e > peak) peak = e;
    }
    expect(peak).toBeGreaterThan(0.5);
  });

  it('falls back to radio comms cue when decodeVoiceArrayBuffer resolves to null', async () => {
    const playFlagCue = vi.fn();
    const playVoiceBuffer = vi.fn();
    const fakeSound = {
      decodeVoiceArrayBuffer: vi.fn().mockResolvedValue(null),
      playVoiceBuffer,
      playFlagCue,
      stopActiveVoice: vi.fn(),
    } as unknown as import('../audio').SoundEngine;

    const engine = new VoiceCommsEngine(fakeSound);
    (engine as unknown as { rawBuffers: Map<string, ArrayBuffer> }).rawBuffers.set(
      'deploy_01',
      new ArrayBuffer(16)
    );

    engine.trigger(
      {
        actorId: 'bot_1',
        actorName: 'Valkyrie',
        team: 'crimson_talon',
        role: 'capper',
        category: 'deploy',
        preferredLineId: 'deploy_01',
        pos: { x: 0, y: 0, z: 0 },
      },
      { x: 0, y: 0, z: 0 }
    );

    await Promise.resolve();
    await Promise.resolve();
    expect(playVoiceBuffer).not.toHaveBeenCalled();
    expect(playFlagCue).toHaveBeenCalledWith('comms');
  });

  it('STARCREST-053: maps all 8 QUICK_COMMS keys to exact vanguard_f quick_comms MP3 entries', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    const byId = new Map(manifest.lines.map((l) => [l.id, l]));

    expect(QUICK_COMM_KEYS.length).toBe(10);
    expect(manifest.count).toBe(38);
    const original8 = new Set(['S', 'C', 'D', 'G', 'A', 'F', 'T', 'H']);

    for (const key of QUICK_COMM_KEYS) {
      const comm = QUICK_COMMS[key];
      const entry = byId.get(comm.lineId);
      expect(entry, `missing manifest entry for [V][${key}] -> ${comm.lineId}`).toBeDefined();
      expect(entry!.category).toBe('quick_comms');
      expect(entry!.persona).toBe('vanguard_f');
      if (original8.has(key)) {
        expect(entry!.text).toBe(comm.text);
      }

      const mp3Path = path.resolve(process.cwd(), 'public', entry!.file);
      expect(fs.existsSync(mp3Path), `missing MP3 ${entry!.file}`).toBe(true);
      expect(fs.statSync(mp3Path).size).toBeGreaterThan(1500);
    }
  });

  it('STARCREST-053: cold cache miss on trigger() fetches, decodes, and plays voice buffer instead of beep-only fallback', async () => {
    const fakeAudioBuffer = { duration: 1.42 } as unknown as AudioBuffer;
    const playFlagCue = vi.fn();
    const playVoiceBuffer = vi.fn();
    const decodeVoiceArrayBuffer = vi.fn().mockResolvedValue(fakeAudioBuffer);
    const fakeSound = {
      decodeVoiceArrayBuffer,
      playVoiceBuffer,
      playFlagCue,
      stopActiveVoice: vi.fn(),
    } as unknown as import('../audio').SoundEngine;

    const origFetch = globalThis.fetch;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (String(url).endsWith('manifest.json')) {
        return {
          ok: false,
          json: async () => null,
        };
      }
      return {
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(32),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      const engine = new VoiceCommsEngine(fakeSound);
      engine.setLocalTeam('crimson_talon');

      const playback = engine.trigger(
        {
          actorId: 'player',
          actorName: 'You',
          team: 'crimson_talon',
          role: 'player',
          category: 'quick_comms',
          preferredLineId: 'quick_comms_08',
          pos: { x: 0, y: 0, z: 0 },
          isPlayer: true,
        },
        { x: 0, y: 0, z: 0 }
      );
      expect(playback).not.toBeNull();
      expect(playback?.entry.id).toBe('quick_comms_08');

      // Wait for async fetch + decode microtasks
      for (let i = 0; i < 8; i++) {
        await Promise.resolve();
      }

      expect(playVoiceBuffer).toHaveBeenCalledTimes(1);
      expect(playVoiceBuffer.mock.calls[0][0]).toBe(fakeAudioBuffer);
      expect(playFlagCue).not.toHaveBeenCalled();

      const stats = engine.getLoadedStats();
      expect(stats.quickCommsTotal).toBe(8);
      expect(stats.quickCommsDecoded).toBeGreaterThanOrEqual(1);
      expect(stats.decodedCount).toBeGreaterThanOrEqual(1);
    } finally {
      vi.stubGlobal('fetch', origFetch);
    }
  });

  it('STARCREST-053: allows friendly MP human quick_comms to bypass bot cooldowns while blocking enemy comms', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    const dir = new VoiceDirector(manifest.lines);
    dir.setLocalTeam('crimson_talon');

    // Friendly bot triggers global cooldown
    const botLine = dir.request({
      actorId: 'bot_1',
      actorName: 'Corsair',
      team: 'crimson_talon',
      role: 'defender',
      category: 'base_attack',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(botLine).not.toBeNull();

    // Friendly remote human teammate [V] quick_comm bypasses bot cooldown immediately
    const allyQuick = dir.request({
      actorId: 'human_ally_2',
      actorName: 'Nova',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_06',
      pos: { x: 40, y: 0, z: 0 },
      isPlayer: false,
    });
    expect(allyQuick).not.toBeNull();
    expect(allyQuick?.entry.id).toBe('quick_comms_06');

    // Enemy human [V] quick_comm remains strictly blocked
    const enemyQuick = dir.request({
      actorId: 'human_enemy_1',
      actorName: 'Viper',
      team: 'azure_spire',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_01',
      pos: { x: 20, y: 0, z: 0 },
      isPlayer: false,
    });
    expect(enemyQuick).toBeNull();
  });

  it('STARCREST-053: deduplicates in-flight startup fetches between prefetch() and ensureLoaded()', async () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    const quickLine = manifest.lines.find((l) => l.id === 'quick_comms_01')!;
    const fetchCounts = new Map<string, number>();
    let releaseQuick!: () => void;
    const quickGate = new Promise<void>((resolve) => {
      releaseQuick = resolve;
    });

    const fakeSound = {
      decodeVoiceArrayBuffer: vi.fn(async () => ({ duration: 1.0 } as AudioBuffer)),
      playVoiceBuffer: vi.fn(() => true),
      playFlagCue: vi.fn(),
    } as unknown as ConstructorParameters<typeof VoiceCommsEngine>[0];

    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetchCounts.set(url, (fetchCounts.get(url) ?? 0) + 1);
        if (url.endsWith('manifest.json')) {
          return { ok: true, json: async () => ({ version: 1, lines: [quickLine] }) };
        }
        await quickGate;
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(16) };
      })
    );

    try {
      const engine = new VoiceCommsEngine(fakeSound);
      engine.prefetch();
      await Promise.resolve();
      await Promise.resolve();
      // Calling ensureLoaded() while prefetch() fetch is still in flight must NOT double-fetch!
      engine.ensureLoaded();
      releaseQuick();
      await new Promise((r) => setTimeout(r, 20));
      const mp3Fetches = [...fetchCounts.entries()].filter(([u]) => u.endsWith(quickLine.file));
      expect(mp3Fetches.length).toBe(1);
      expect(mp3Fetches[0][1]).toBe(1);
    } finally {
      vi.stubGlobal('fetch', origFetch);
    }
  });
});
