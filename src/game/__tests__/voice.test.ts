import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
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

describe('Sci-Fi Trooper Voice Pack, Personas & Tactical VoiceDirector (STARCREST-027)', () => {
  it('ships a complete 40-clip manifest with all MP3 files present and within 0.85 MiB budget', () => {
    const manifestPath = path.join(VOICES_DIR, 'manifest.json');
    expect(fs.existsSync(manifestPath), 'missing public/audio/voices/manifest.json').toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as VoiceManifest;
    expect(manifest.version).toBeGreaterThanOrEqual(2);
    expect(manifest.engine).toBe('qwen3-tts-12hz-1.7b-voicedesign');
    expect(manifest.count).toBeGreaterThanOrEqual(40);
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
    }

    expect(personas.size).toBe(4);
    expect(categories.size).toBe(9);
    expect(totalBytes).toBeLessThanOrEqual(0.85 * 1024 * 1024);
  });

  it('maps all 9 bots and player consistently across the 4 squad voice personas', () => {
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

  it('enforces anti-spam cooldowns while allowing high-priority objective/skyshot/quick_comms interrupts', () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(VOICES_DIR, 'manifest.json'), 'utf8')
    ) as VoiceManifest;
    const dir = new VoiceDirector(manifest.lines);

    // Trigger low-priority engage line
    const p1 = dir.request({
      actorId: 'bot_1', actorName: 'Valkyrie', team: 'crimson_talon', role: 'capper',
      category: 'engage', pos: { x: 0, y: 0, z: 0 },
    });
    expect(p1).not.toBeNull();
    expect(dir.getActiveCommState()?.speakerName).toBe('Valkyrie');

    // Immediate second low-priority line is blocked by global cooldown
    const p2 = dir.request({
      actorId: 'bot_2', actorName: 'Corsair', team: 'crimson_talon', role: 'defender',
      category: 'engage', pos: { x: 5, y: 0, z: 0 },
    });
    expect(p2).toBeNull();

    // High-priority flag_grab interrupts immediately!
    const p3 = dir.request({
      actorId: 'bot_3', actorName: 'Kestrel', team: 'crimson_talon', role: 'chaser',
      category: 'flag_grab', pos: { x: 10, y: 0, z: 0 },
    });
    expect(p3).not.toBeNull();
    expect(p3?.actorName).toBe('Kestrel');

    // Advance past global cooldown + playback duration, same actor still blocked by actor cooldown
    dir.step(GLOBAL_VOICE_COOLDOWN_SEC + 1.0);
    const p4 = dir.request({
      actorId: 'bot_1', actorName: 'Valkyrie', team: 'crimson_talon', role: 'capper',
      category: 'engage', pos: { x: 0, y: 0, z: 0 },
    });
    expect(p4).toBeNull();

    // After actor cooldown expires, actor can speak again
    dir.step(ACTOR_VOICE_COOLDOWN_SEC);
    const p5 = dir.request({
      actorId: 'bot_1', actorName: 'Valkyrie', team: 'crimson_talon', role: 'capper',
      category: 'engage', pos: { x: 0, y: 0, z: 0 },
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
    // Inject a pre-fetched raw buffer for deploy_01 to exercise the null-decode path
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
});
