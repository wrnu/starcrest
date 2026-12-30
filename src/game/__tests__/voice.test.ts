import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MAP_ORDER, MAPS } from '../maps';
import { QUICK_COMM_KEYS, QUICK_COMMS } from '../sim';
import {
  ACTOR_VOICE_COOLDOWN_SEC,
  computeVoiceEnvelope,
  DEATH_SCREAM_DEDUPE_SEC,
  GLOBAL_VOICE_COOLDOWN_SEC,
  isVoicePersona,
  resolveActorVoicePersona,
  resolveVoicePersona,
  sanitizeVoicePersona,
  VOICE_PERSONA_META,
  VOICE_PERSONA_ORDER,
  VoiceCommsEngine,
  VoiceDirector,
  type VoiceManifest,
} from '../voice';

const VOICES_DIR = path.resolve(process.cwd(), 'public', 'audio', 'voices');

describe('STARCREST-051 Meaningful Low-Chatter VoiceDirector & Qwen3-TTS Contextual Pack', () => {
  it('ships a v5 VoiceDesign neural voice & death scream manifest with all 78 MP3s present, zero spam clips, and <= 1.75 MiB budget', () => {
    const manifestPath = path.join(VOICES_DIR, 'manifest.json');
    expect(fs.existsSync(manifestPath), 'missing public/audio/voices/manifest.json').toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VoiceManifest;
    expect(manifest.version).toBeGreaterThanOrEqual(5);
    expect(manifest.engine).toBe('qwen3-tts-12hz-1.7b-voicedesign');
    expect(manifest.count).toBe(78);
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
    expect(categories.has('death_scream')).toBe(true);
    expect(totalBytes).toBeLessThanOrEqual(1.75 * 1024 * 1024);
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
    expect(manifest.count).toBe(78);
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
      expect(stats.quickCommsTotal).toBe(32);
      expect(stats.deathScreamsTotal).toBe(12);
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


describe('STARCREST-144 Trooper Voice Personas, Per-Persona Quick-Comms & Death Screams', () => {
  it('verifies v5 manifest integrity: all 4 personas have >=3 death screams (0.38s..1.50s) and 8 quick_comms', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    expect(manifest.version).toBe(5);
    expect(manifest.count).toBe(78);
    expect(manifest.lines.length).toBe(78);

    for (const persona of VOICE_PERSONA_ORDER) {
      expect(VOICE_PERSONA_META[persona].label.length).toBeGreaterThan(0);

      const screams = manifest.lines.filter(
        (l) => l.category === 'death_scream' && l.persona === persona
      );
      expect(screams.length, `${persona} death_scream count`).toBeGreaterThanOrEqual(3);
      for (const s of screams) {
        expect(s.durationSec, `${s.id} durationSec >= 0.38s`).toBeGreaterThanOrEqual(0.38);
        expect(s.durationSec, `${s.id} durationSec <= 1.50s`).toBeLessThanOrEqual(1.5);
        const mp3Path = path.resolve(process.cwd(), 'public', s.file);
        expect(fs.existsSync(mp3Path), `missing ${s.file}`).toBe(true);
        expect(fs.statSync(mp3Path).size, `tiny ${s.file}`).toBeGreaterThan(2000);
      }

      const quickComms = manifest.lines.filter(
        (l) => l.category === 'quick_comms' && l.persona === persona
      );
      expect(quickComms.length, `${persona} quick_comms count`).toBe(8);
      for (let i = 1; i <= 8; i++) {
        const num = String(i).padStart(2, '0');
        const expectedId =
          persona === 'vanguard_f' ? `quick_comms_${num}` : `quick_comms_${persona}_${num}`;
        const entry = quickComms.find((l) => l.id === expectedId);
        expect(entry, `missing ${expectedId}`).toBeDefined();
        const mp3Path = path.resolve(process.cwd(), 'public', entry!.file);
        expect(fs.existsSync(mp3Path), `missing ${entry!.file}`).toBe(true);
        expect(fs.statSync(mp3Path).size, `tiny ${entry!.file}`).toBeGreaterThan(1500);
      }
    }
  });

  it('enforces persona validation & resolveActorVoicePersona priority (explicit > callsign > armorClass > vanguard_f)', () => {
    expect(VOICE_PERSONA_ORDER).toEqual(['vanguard_f', 'recon_f', 'command_m', 'heavy_m']);
    expect(isVoicePersona('heavy_m')).toBe(true);
    expect(isVoicePersona('invalid')).toBe(false);
    expect(isVoicePersona(null)).toBe(false);
    expect(sanitizeVoicePersona('recon_f')).toBe('recon_f');
    expect(sanitizeVoicePersona('<script>alert(1)</script>', 'command_m')).toBe('command_m');
    expect(sanitizeVoicePersona(undefined)).toBe('vanguard_f');

    // 1. Explicit voicePersona always wins even over known bot callsign & armorClass
    expect(
      resolveActorVoicePersona({
        name: 'Warden',
        voicePersona: 'recon_f',
        armorClass: 'heavy',
      })
    ).toBe('recon_f');

    // 2. Known bot callsign lookup when voicePersona is omitted
    expect(resolveActorVoicePersona({ name: 'Warden', armorClass: 'light' })).toBe('heavy_m');
    expect(resolveActorVoicePersona({ name: 'Kestrel', armorClass: 'heavy' })).toBe('recon_f');
    expect(resolveActorVoicePersona({ name: 'Corsair', armorClass: 'medium' })).toBe('command_m');
    expect(resolveActorVoicePersona({ name: 'Valkyrie', armorClass: 'heavy' })).toBe('vanguard_f');

    // 3. Unknown callsign falls back by armorClass
    expect(resolveActorVoicePersona({ name: 'PilotX', armorClass: 'heavy' })).toBe('heavy_m');
    expect(resolveActorVoicePersona({ name: 'PilotX', armorClass: 'light' })).toBe('recon_f');
    expect(resolveActorVoicePersona({ name: 'PilotX', armorClass: 'medium' })).toBe('vanguard_f');

    // 4. Null/empty defaults to vanguard_f
    expect(resolveActorVoicePersona(null)).toBe('vanguard_f');
    expect(resolveActorVoicePersona({})).toBe('vanguard_f');
  });

  it('resolves per-persona quick_comms lines in VoiceDirector and falls back cleanly on legacy manifests', () => {
    const dir = new VoiceDirector();
    dir.setLocalTeam('crimson_talon');

    const heavyQc = dir.request({
      actorId: 'player',
      actorName: 'You',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_01',
      voicePersona: 'heavy_m',
      pos: { x: 0, y: 0, z: 0 },
      isPlayer: true,
    });
    expect(heavyQc?.entry.id).toBe('quick_comms_heavy_m_01');
    expect(heavyQc?.entry.persona).toBe('heavy_m');

    const reconQc = dir.request({
      actorId: 'player',
      actorName: 'You',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_05',
      voicePersona: 'recon_f',
      pos: { x: 0, y: 0, z: 0 },
      isPlayer: true,
    });
    expect(reconQc?.entry.id).toBe('quick_comms_recon_f_05');
    expect(reconQc?.entry.persona).toBe('recon_f');

    const cmdQc = dir.request({
      actorId: 'player',
      actorName: 'You',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_03',
      voicePersona: 'command_m',
      pos: { x: 0, y: 0, z: 0 },
      isPlayer: true,
    });
    expect(cmdQc?.entry.id).toBe('quick_comms_command_m_03');

    const vanguardQc = dir.request({
      actorId: 'player',
      actorName: 'You',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_01',
      voicePersona: 'vanguard_f',
      pos: { x: 0, y: 0, z: 0 },
      isPlayer: true,
    });
    expect(vanguardQc?.entry.id).toBe('quick_comms_01');

    // Legacy v3 manifest containing only vanguard_f quick_comms_01 falls back cleanly to quick_comms_01
    const legacyDir = new VoiceDirector([
      {
        id: 'quick_comms_01',
        persona: 'vanguard_f',
        category: 'quick_comms',
        text: 'Scrap!',
        file: 'audio/voices/quick_comms_01.mp3',
        durationSec: 0.9,
      },
    ]);
    legacyDir.setLocalTeam('crimson_talon');
    const legacyFallback = legacyDir.request({
      actorId: 'player',
      actorName: 'You',
      team: 'crimson_talon',
      role: 'player',
      category: 'quick_comms',
      preferredLineId: 'quick_comms_01',
      voicePersona: 'heavy_m',
      pos: { x: 0, y: 0, z: 0 },
      isPlayer: true,
    });
    expect(legacyFallback?.entry.id).toBe('quick_comms_01');
  });

  it('cycles death screams round-robin, enforces 0.25s per-actor dedupe, 115m distance cull, and bypasses radio cooldowns/enemy filters', () => {
    const playDeathScreamBuffer = vi.fn(() => true);
    const playDeathScreamFallback = vi.fn(() => true);
    const playVoiceBuffer = vi.fn(() => true);
    const fakeBuf = { duration: 0.72 } as unknown as AudioBuffer;

    const fakeSound = {
      decodeVoiceArrayBuffer: vi.fn(async () => fakeBuf),
      playVoiceBuffer,
      playFlagCue: vi.fn(),
      playDeathScreamBuffer,
      playDeathScreamFallback,
      stopActiveVoice: vi.fn(),
      stopAllDeathScreams: vi.fn(),
      stopPreviewVoice: vi.fn(),
      unlock: vi.fn(),
      unlockAsync: vi.fn(async () => true),
      playVoicePreviewBuffer: vi.fn(() => true),
    } as unknown as import('../audio').SoundEngine;

    const engine = new VoiceCommsEngine(fakeSound);
    engine.setLocalTeam('crimson_talon');

    // Pre-populate decoded death scream buffers so playback is synchronous
    const bufs = (engine as unknown as { buffers: Map<string, AudioBuffer> }).buffers;
    for (const p of VOICE_PERSONA_ORDER) {
      for (const n of ['01', '02', '03']) {
        bufs.set(`death_scream_${p}_${n}`, fakeBuf);
      }
    }
    bufs.set('flag_capture_01', fakeBuf);

    // Start an active friendly radio callout (engaging global 9s cooldown)
    const comm = engine.trigger(
      {
        actorId: 'ally_1',
        actorName: 'Valkyrie',
        team: 'crimson_talon',
        role: 'capper',
        category: 'flag_capture',
        preferredLineId: 'flag_capture_01',
        pos: { x: 0, y: 0, z: 0 },
      },
      { x: 0, y: 0, z: 0 }
    );
    expect(comm).not.toBeNull();

    // Enemy death within 115m STILL screams immediately & does NOT interrupt active friendly radio
    const s1 = engine.triggerDeathScream(
      {
        actorId: 'enemy_warden',
        persona: 'heavy_m',
        pos: { x: 40, y: 0, z: 0 },
        vel: { x: 0, y: 0, z: 12 },
        isLocal: false,
      },
      { x: 0, y: 0, z: 0 }
    );
    expect(s1?.id).toBe('death_scream_heavy_m_01');
    expect(playDeathScreamBuffer).toHaveBeenCalledTimes(1);
    expect(engine.director.getActiveCommState()?.speakerName).toBe('Valkyrie');

    // Same actor within 0.25s dedupe window is suppressed
    engine.step(DEATH_SCREAM_DEDUPE_SEC * 0.5);
    const dup = engine.triggerDeathScream(
      {
        actorId: 'enemy_warden',
        persona: 'heavy_m',
        pos: { x: 40, y: 0, z: 0 },
        isLocal: false,
      },
      { x: 0, y: 0, z: 0 }
    );
    expect(dup).toBeNull();
    expect(playDeathScreamBuffer).toHaveBeenCalledTimes(1);

    // Advance past 0.25s dedupe window -> round-robin advances to _02, then _03, then wraps to _01
    engine.step(DEATH_SCREAM_DEDUPE_SEC);
    const s2 = engine.triggerDeathScream(
      { actorId: 'enemy_warden', persona: 'heavy_m', pos: { x: 114, y: 0, z: 0 }, isLocal: false },
      { x: 0, y: 0, z: 0 }
    );
    expect(s2?.id).toBe('death_scream_heavy_m_02');

    const s3 = engine.triggerDeathScream(
      { actorId: 'other_heavy', persona: 'heavy_m', pos: { x: 10, y: 0, z: 0 }, isLocal: false },
      { x: 0, y: 0, z: 0 }
    );
    expect(s3?.id).toBe('death_scream_heavy_m_03');

    const s4 = engine.triggerDeathScream(
      { actorId: 'third_heavy', persona: 'heavy_m', pos: { x: 10, y: 0, z: 0 }, isLocal: false },
      { x: 0, y: 0, z: 0 }
    );
    expect(s4?.id).toBe('death_scream_heavy_m_01');

    // Remote death beyond 115m is culled cleanly
    const culled = engine.triggerDeathScream(
      { actorId: 'far_enemy', persona: 'recon_f', pos: { x: 116, y: 0, z: 0 }, isLocal: false },
      { x: 0, y: 0, z: 0 }
    );
    expect(culled).toBeNull();

    // Local death always plays regardless of distance & updates stats
    const localScream = engine.triggerDeathScream(
      { actorId: 'player', persona: 'command_m', pos: { x: 500, y: 0, z: 0 }, isLocal: true },
      { x: 0, y: 0, z: 0 }
    );
    expect(localScream?.id).toBe('death_scream_command_m_01');

    const stats = engine.getLoadedStats();
    expect(stats.deathScreamsDecoded).toBe(12);
    expect(stats.deathScreamsTotal).toBe(12);
    expect(stats.lastDeathScreamId).toBe('death_scream_command_m_01');
    expect(stats.lastDeathScreamPersona).toBe('command_m');
    expect(stats.deathScreamCount).toBe(5);

    // reset() clears dedupe & scream counters
    engine.reset();
    expect(engine.getLoadedStats().deathScreamCount).toBe(0);
    expect(engine.getLoadedStats().lastDeathScreamId).toBeNull();
  });

  it('discards stale late death scream decodes (> 250ms) and supports Lobby/Pause previewPersona()', async () => {
    const playDeathScreamBuffer = vi.fn(() => true);
    const playVoicePreviewBuffer = vi.fn(() => true);
    const unlockAsync = vi.fn(async () => true);
    const fakeBuf = { duration: 0.85 } as unknown as AudioBuffer;

    let resolveLate!: (b: AudioBuffer | null) => void;
    const latePromise = new Promise<AudioBuffer | null>((res) => {
      resolveLate = res;
    });

    const fakeSound = {
      decodeVoiceArrayBuffer: vi.fn(() => latePromise),
      playVoiceBuffer: vi.fn(() => true),
      playFlagCue: vi.fn(),
      playDeathScreamBuffer,
      playDeathScreamFallback: vi.fn(() => true),
      playVoicePreviewBuffer,
      stopActiveVoice: vi.fn(),
      stopAllDeathScreams: vi.fn(),
      stopPreviewVoice: vi.fn(),
      unlock: vi.fn(),
      unlockAsync,
    } as unknown as import('../audio').SoundEngine;

    const origFetch = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (String(url).endsWith('manifest.json')) {
          return { ok: false, json: async () => null };
        }
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(32) };
      })
    );

    try {
      const engine = new VoiceCommsEngine(fakeSound);
      // Mock Date.now advancing 300ms before decode settles
      const nowSpy = vi.spyOn(Date, 'now');
      nowSpy.mockReturnValueOnce(1000).mockReturnValueOnce(1350);

      const triggered = engine.triggerDeathScream(
        { actorId: 'player', persona: 'recon_f', pos: { x: 0, y: 0, z: 0 }, isLocal: true },
        { x: 0, y: 0, z: 0 }
      );
      expect(triggered?.id).toBe('death_scream_recon_f_01');
      resolveLate(fakeBuf);
      for (let i = 0; i < 6; i++) await Promise.resolve();
      // Stale decode > 250ms must NOT play late ghost scream
      expect(playDeathScreamBuffer).not.toHaveBeenCalled();
      nowSpy.mockRestore();

      // Pre-load buffers and verify previewPersona for callout & scream awaits unlockAsync()
      const bufs = (engine as unknown as { buffers: Map<string, AudioBuffer> }).buffers;
      bufs.set('quick_comms_heavy_m_02', fakeBuf);
      bufs.set('death_scream_heavy_m_01', fakeBuf);

      const okCallout = await engine.previewPersona('heavy_m', 'callout');
      const okScream = await engine.previewPersona('heavy_m', 'scream');
      expect(okCallout).toBe(true);
      expect(okScream).toBe(true);
      expect(unlockAsync).toHaveBeenCalledTimes(2);
      expect(playVoicePreviewBuffer).toHaveBeenCalledTimes(2);
    } finally {
      vi.stubGlobal('fetch', origFetch);
    }
  });
});


describe('STARCREST-160 Unified Character Voices & Unique Map-Start Voice Lines (All 4 Maps)', () => {
  it('selects a unique map-specific deploy line for every map in MAP_ORDER and NEVER plays Mistfall Valley on other maps', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;

    const mapKeywords: Record<string, RegExp> = {
      mistfall_valley: /mistfall/i,
      skybridge_canyon: /skybridge/i,
      sunscorch_basin: /sunscorch/i,
      starfall_caldera: /starfall/i,
    };

    const selectedIdsByMap = new Map<string, Set<string>>();

    for (const mapId of MAP_ORDER) {
      const mapDef = MAPS[mapId];
      const mapIds = new Set<string>();
      selectedIdsByMap.set(mapId, mapIds);

      for (const persona of VOICE_PERSONA_ORDER) {
        const dir = new VoiceDirector(manifest.lines);
        dir.setLocalTeam('crimson_talon');
        dir.setActiveMap(mapId, mapDef.name);

        const pb = dir.request({
          actorId: `ally_${persona}`,
          actorName: 'SquadLead',
          team: 'crimson_talon',
          role: 'capper',
          category: 'deploy',
          voicePersona: persona,
          pos: { x: 0, y: 0, z: 0 },
        });
        expect(pb, `${mapId} (${persona}) must pick a deploy line`).not.toBeNull();
        const entry = pb!.entry;
        expect(entry.category).toBe('deploy');
        expect(entry.mapId, `${mapId} (${persona}) entry.mapId`).toBe(mapId);
        expect(entry.text).toMatch(mapKeywords[mapId]);
        if (mapId !== 'mistfall_valley') {
          expect(entry.id).not.toBe('deploy_01');
          expect(entry.id).not.toBe('deploy_mistfall_02');
          expect(entry.text.toLowerCase()).not.toContain('mistfall');
        }
        // Same-gender invariant: every map has 1 female + 1 male deploy line so gender ALWAYS matches!
        expect(VOICE_PERSONA_META[entry.persona].gender).toBe(VOICE_PERSONA_META[persona].gender);
        mapIds.add(entry.id);
      }
      // Both bespoke lines for the map are exercised across the 4 personas (1F + 1M)
      expect(mapIds.size).toBe(2);
    }

    // All 4 maps must have disjoint deploy line ID sets (8 unique map-start files total)
    const allIds = [...selectedIdsByMap.values()].flatMap((s) => [...s]);
    expect(new Set(allIds).size).toBe(8);
  });

  it('verifies manifest.json on disk has valid mapId tags for all 4 maps, zero missing MP3s, and <= 1.75 MiB total', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;

    const deployLines = manifest.lines.filter((l) => l.category === 'deploy');
    expect(deployLines.length).toBe(8);

    for (const mapId of MAP_ORDER) {
      const forMap = deployLines.filter((l) => l.mapId === mapId);
      expect(forMap.length, `${mapId} deploy line count`).toBe(2);
      const genders = new Set(forMap.map((l) => VOICE_PERSONA_META[l.persona].gender));
      expect(genders.has('female'), `${mapId} female deploy line`).toBe(true);
      expect(genders.has('male'), `${mapId} male deploy line`).toBe(true);
      for (const line of forMap) {
        const mp3Path = path.resolve(process.cwd(), 'public', line.file);
        expect(fs.existsSync(mp3Path), `missing deploy MP3 ${line.file}`).toBe(true);
        expect(fs.statSync(mp3Path).size).toBeGreaterThan(2000);
      }
    }

    // Retired generic deploy files should not remain in manifest
    const ids = new Set(manifest.lines.map((l) => l.id));
    expect(ids.has('deploy_02')).toBe(false);
    expect(ids.has('deploy_03')).toBe(false);
    expect(ids.has('deploy_04')).toBe(false);

    // flag_drop_02 is neutralized (no hardcoded "valley")
    const drop02 = manifest.lines.find((l) => l.id === 'flag_drop_02');
    expect(drop02).toBeDefined();
    expect(drop02!.text.toLowerCase()).not.toContain('valley');

    const totalBytes = manifest.lines.reduce(
      (sum, entry) => sum + fs.statSync(path.resolve(process.cwd(), 'public', entry.file)).size,
      0
    );
    expect(totalBytes).toBeLessThanOrEqual(1.75 * 1024 * 1024);
  });

  it('enforces same-gender fallback when a non-VGS category lacks an exact persona line', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    const dir = new VoiceDirector(manifest.lines);
    dir.setLocalTeam('crimson_talon');

    // gen_up has vanguard_f (female) and command_m (male) -> recon_f MUST pick vanguard_f (female), never command_m
    const reconGenUp = dir.request({
      actorId: 'ally_recon',
      actorName: 'Kestrel',
      team: 'crimson_talon',
      role: 'capper',
      category: 'gen_up',
      voicePersona: 'recon_f',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(reconGenUp).not.toBeNull();
    expect(reconGenUp!.entry.persona).toBe('vanguard_f');
    expect(VOICE_PERSONA_META[reconGenUp!.entry.persona].gender).toBe('female');

    // Advance past cooldowns and test heavy_m on gen_up -> MUST pick command_m (male), never vanguard_f
    dir.step(60);
    const heavyGenUp = dir.request({
      actorId: 'ally_heavy',
      actorName: 'Warden',
      team: 'crimson_talon',
      role: 'defender',
      category: 'gen_up',
      voicePersona: 'heavy_m',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(heavyGenUp).not.toBeNull();
    expect(heavyGenUp!.entry.persona).toBe('command_m');
    expect(VOICE_PERSONA_META[heavyGenUp!.entry.persona].gender).toBe('male');

    // flag_drop has recon_f (female) and command_m (male) -> vanguard_f MUST pick recon_f (female)
    dir.step(60);
    const vanguardDrop = dir.request({
      actorId: 'ally_vanguard',
      actorName: 'Valkyrie',
      team: 'crimson_talon',
      role: 'capper',
      category: 'flag_drop',
      voicePersona: 'vanguard_f',
      pos: { x: 0, y: 0, z: 0 },
    });
    expect(vanguardDrop).not.toBeNull();
    expect(vanguardDrop!.entry.persona).toBe('recon_f');
    expect(VOICE_PERSONA_META[vanguardDrop!.entry.persona].gender).toBe('female');
  });

  it('plays cached deploy buffers cleanly after setPaused(false) and awaits unlockAsync on suspended AudioContext', async () => {
    const fakeBuf = { duration: 2.8 } as unknown as AudioBuffer;
    let paused = true;
    const ctxState: { state: AudioContextState } = { state: 'suspended' };
    let resolveUnlock!: (ok: boolean) => void;
    const played: AudioBuffer[] = [];

    const mockSound = {
      setPaused(next: boolean) {
        paused = next;
      },
      getAudioContext: () => ctxState as unknown as AudioContext,
      unlockAsync: vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            resolveUnlock = (ok) => {
              if (ok) ctxState.state = 'running';
              resolve(ok);
            };
          })
      ),
      decodeVoiceArrayBuffer: vi.fn(async () => fakeBuf),
      playVoiceBuffer: vi.fn((buf: AudioBuffer) => {
        if (paused || ctxState.state !== 'running') return;
        played.push(buf);
      }),
      playFlagCue: vi.fn(),
      stopActiveVoice: vi.fn(),
      stopAllDeathScreams: vi.fn(),
    };

    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(16),
    })) as unknown as typeof fetch;

    try {
      const voice = new VoiceCommsEngine(mockSound as never);
      voice.setLocalTeam('crimson_talon');
      voice.setActiveMap('skybridge_canyon', 'Skybridge Canyon');

      // Warm cache via first trigger (unpaused + running)
      ctxState.state = 'running';
      mockSound.setPaused(false);
      voice.trigger(
        {
          actorId: 'ally_1',
          actorName: 'Kestrel',
          team: 'crimson_talon',
          role: 'capper',
          category: 'deploy',
          voicePersona: 'recon_f',
          pos: { x: 0, y: 0, z: 0 },
        },
        { x: 0, y: 0, z: 0 }
      );
      await vi.waitFor(() => expect(played.length).toBe(1));

      // Simulate returning to lobby (paused=true, reset) then cold MP join / map switch
      mockSound.setPaused(true);
      voice.reset();
      ctxState.state = 'suspended';
      mockSound.setPaused(false);

      // Cached buffer is hit synchronously, detects suspended ctx, and awaits unlockAsync
      voice.trigger(
        {
          actorId: 'ally_1',
          actorName: 'Kestrel',
          team: 'crimson_talon',
          role: 'capper',
          category: 'deploy',
          voicePersona: 'recon_f',
          pos: { x: 0, y: 0, z: 0 },
        },
        { x: 0, y: 0, z: 0 }
      );
      expect(mockSound.unlockAsync).toHaveBeenCalledTimes(1);
      expect(played.length).toBe(1);

      resolveUnlock(true);
      await vi.waitFor(() => expect(played.length).toBe(2));

      // If reset occurs before unlockAsync resolves, stale deploy clip must NOT play
      voice.reset();
      ctxState.state = 'suspended';
      voice.trigger(
        {
          actorId: 'ally_1',
          actorName: 'Kestrel',
          team: 'crimson_talon',
          role: 'capper',
          category: 'deploy',
          voicePersona: 'recon_f',
          pos: { x: 0, y: 0, z: 0 },
        },
        { x: 0, y: 0, z: 0 }
      );
      voice.reset();
      resolveUnlock(true);
      await Promise.resolve();
      await Promise.resolve();
      expect(played.length).toBe(2);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('calls sound.setPaused(false) before triggerVoice(deploy) in GameEngine.start()', () => {
    const engineSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'game', 'engine.ts'),
      'utf8'
    );
    const startIdx = engineSrc.indexOf('  start(): void {');
    const pauseIdx = engineSrc.indexOf('  pause(): void {', startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(pauseIdx).toBeGreaterThan(startIdx);
    const startBody = engineSrc.slice(startIdx, pauseIdx);
    const setPausedFalseIdx = startBody.indexOf('this.sound.setPaused(false);');
    const triggerDeployIdx = startBody.indexOf("category: 'deploy'");
    expect(setPausedFalseIdx).toBeGreaterThan(-1);
    expect(triggerDeployIdx).toBeGreaterThan(-1);
    expect(setPausedFalseIdx).toBeLessThan(triggerDeployIdx);
  });
});
