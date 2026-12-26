#!/usr/bin/env node
/**
 * Starcrest v8 — Squad Voice Pack Builder CLI Wrapper (STARCREST-038)
 *
 * Default: delegates to `scripts/build_voice_pack.py` (local Apple Silicon MLX
 * `Qwen3-TTS-12Hz-1.7B-VoiceDesign-4bit` + upgraded helmet-radio `ffmpeg` DSP).
 * Pass `--fallback-say` to synthesize with macOS `say` on non-MLX hosts.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(PROJECT_ROOT, 'public', 'audio', 'voices');

const cliArgs = process.argv.slice(2);
const useFallbackSay = cliArgs.includes('--fallback-say');

function resolvePythonBin() {
  const candidates = [
    process.env.STARCREST_AUDIO_PYTHON,
    '/tmp/starcrest-audio-venv/bin/python',
    'python3',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin.includes('/') && !fs.existsSync(bin)) continue;
    const probe = spawnSync(bin, ['-c', 'import mlx_audio, soundfile, numpy'], { stdio: 'ignore' });
    if (probe.status === 0) return bin;
  }
  return null;
}

if (!useFallbackSay) {
  const pyBin = resolvePythonBin();
  if (!pyBin) {
    console.error(
      'Error: Could not find a Python environment with mlx_audio + soundfile + numpy.\n' +
        'Set STARCREST_AUDIO_PYTHON=/path/to/venv/bin/python (e.g. /tmp/starcrest-audio-venv/bin/python),\n' +
        'or pass --fallback-say to synthesize using macOS `say`.'
    );
    process.exit(1);
  }
  const pyScript = path.join(__dirname, 'build_voice_pack.py');
  const res = spawnSync(pyBin, [pyScript, ...cliArgs], { stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

// --- Explicit `--fallback-say` path (legacy macOS `say` synthesizer) ---
fs.mkdirSync(OUT_DIR, { recursive: true });

const PERSONAS = {
  vanguard_f: { voice: 'Samantha', rate: 196 },
  command_m: { voice: 'Daniel', rate: 188 },
  recon_f: { voice: 'Karen', rate: 204 },
  heavy_m: { voice: 'Reed (English (US))', rate: 178 },
};

const VOICE_LINES = [
  { id: 'deploy_01', persona: 'vanguard_f', category: 'deploy', text: 'Drop-jets hot! Mistfall Valley is ours.' },
  { id: 'deploy_02', persona: 'command_m', category: 'deploy', text: 'Systems green—hit the ridge!' },
  { id: 'deploy_03', persona: 'recon_f', category: 'deploy', text: 'Ski-rails locked. Moving out!' },
  { id: 'deploy_04', persona: 'heavy_m', category: 'deploy', text: 'All units, push the valley floor!' },
  { id: 'engage_01', persona: 'vanguard_f', category: 'engage', text: 'Contact on the ridge—engaging!' },
  { id: 'engage_02', persona: 'command_m', category: 'engage', text: 'Hostile trooper sighted, opening fire!' },
  { id: 'engage_03', persona: 'recon_f', category: 'engage', text: 'Locking target—taking the shot!' },
  { id: 'engage_04', persona: 'heavy_m', category: 'engage', text: 'Moving to intercept!' },
  { id: 'engage_05', persona: 'vanguard_f', category: 'engage', text: 'Watch your six, incoming!' },
  { id: 'engage_06', persona: 'command_m', category: 'engage', text: 'Suppressing fire on their flank!' },
  { id: 'ski_boost_01', persona: 'recon_f', category: 'ski_boost', text: 'Carving down the slope—hitting Mach!' },
  { id: 'ski_boost_02', persona: 'vanguard_f', category: 'ski_boost', text: 'Full burn on the jets!' },
  { id: 'ski_boost_03', persona: 'command_m', category: 'ski_boost', text: 'Inbound hot on their ramp!' },
  { id: 'ski_boost_04', persona: 'heavy_m', category: 'ski_boost', text: 'Airborne—clearing the crest!' },
  { id: 'kill_01', persona: 'command_m', category: 'kill', text: 'Target neutralized!' },
  { id: 'kill_02', persona: 'vanguard_f', category: 'kill', text: 'Hostile down, clear the lane!' },
  { id: 'kill_03', persona: 'recon_f', category: 'kill', text: 'Scrap confirmed!' },
  { id: 'kill_04', persona: 'heavy_m', category: 'kill', text: 'One less problem on the ice!' },
  { id: 'skyshot_01', persona: 'vanguard_f', category: 'skyshot', text: 'Mid-air direct! Skyshot confirmed!' },
  { id: 'skyshot_02', persona: 'recon_f', category: 'skyshot', text: 'Bullseye in flight—incredible shot!' },
  { id: 'skyshot_03', persona: 'command_m', category: 'skyshot', text: 'Pulled him right out of the sky!' },
  { id: 'skyshot_04', persona: 'heavy_m', category: 'skyshot', text: "Clean airshot! That's going on the reel!" },
  { id: 'under_fire_01', persona: 'vanguard_f', category: 'under_fire', text: 'Taking heavy fire—shields dropping!' },
  { id: 'under_fire_02', persona: 'heavy_m', category: 'under_fire', text: 'Armor critical, falling back to repair!' },
  { id: 'under_fire_03', persona: 'recon_f', category: 'under_fire', text: 'Pinned down by plasma fire!' },
  { id: 'under_fire_04', persona: 'command_m', category: 'under_fire', text: 'Need backup at the bastion!' },
  { id: 'flag_grab_01', persona: 'vanguard_f', category: 'flag_grab', text: "I've got their flag! Escort me home!" },
  { id: 'flag_grab_02', persona: 'recon_f', category: 'flag_grab', text: 'Flag secured—burning back to base!' },
  { id: 'flag_grab_03', persona: 'command_m', category: 'flag_grab', text: 'Alert! Enemy took our flag—intercept!' },
  { id: 'flag_grab_04', persona: 'heavy_m', category: 'flag_grab', text: 'Our flag is loose, cut them off!' },
  { id: 'flag_capture_01', persona: 'vanguard_f', category: 'flag_capture', text: 'Touchdown! Point on the board!' },
  { id: 'flag_capture_02', persona: 'command_m', category: 'flag_capture', text: 'Flag captured—keep the pressure on!' },
  { id: 'flag_capture_03', persona: 'recon_f', category: 'flag_capture', text: 'Objective complete! Outstanding run!' },
  { id: 'flag_capture_04', persona: 'heavy_m', category: 'flag_capture', text: 'Score confirmed—re-arm and push!' },
  { id: 'quick_comms_01', persona: 'vanguard_f', category: 'quick_comms', text: 'Scrap!' },
  { id: 'quick_comms_02', persona: 'vanguard_f', category: 'quick_comms', text: 'I have the flag—cover me!' },
  { id: 'quick_comms_03', persona: 'vanguard_f', category: 'quick_comms', text: 'Defend our flag!' },
  { id: 'quick_comms_04', persona: 'vanguard_f', category: 'quick_comms', text: 'Thanks—owe you one!' },
  { id: 'quick_comms_05', persona: 'vanguard_f', category: 'quick_comms', text: 'Attack their base!' },
  { id: 'quick_comms_06', persona: 'vanguard_f', category: 'quick_comms', text: 'Need cover, coming in hot!' },
];

function resolveVoiceName(requested) {
  try {
    const out = execFileSync('say', ['-v', '?'], { encoding: 'utf8' });
    if (out.includes(requested)) return requested;
    const base = requested.split(' ')[0];
    if (out.includes(base)) return base;
  } catch {
    // ignore
  }
  return 'Samantha';
}

function getAudioDurationSec(filePath) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { encoding: 'utf8' }
  ).trim();
  const dur = parseFloat(out);
  return Number.isFinite(dur) ? Number(dur.toFixed(3)) : 1.5;
}

function buildFallbackSay() {
  console.log('=== Starcrest — Building 40-Line Fallback Voice Pack (macOS say) ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-voices-'));
  const resolvedVoices = {};
  for (const [key, cfg] of Object.entries(PERSONAS)) {
    resolvedVoices[key] = resolveVoiceName(cfg.voice);
  }
  const manifest = [];
  let totalBytes = 0;
  try {
    for (const entry of VOICE_LINES) {
      const rawAiff = path.join(tmpDir, `${entry.id}.aiff`);
      const outMp3 = path.join(OUT_DIR, `${entry.id}.mp3`);
      execFileSync('say', ['-v', resolvedVoices[entry.persona], '-r', String(PERSONAS[entry.persona].rate), '-o', rawAiff, entry.text.replace(/—/g, ', ')], { stdio: 'pipe' });
      const filterComplex = [
        `[0:a]aresample=24000,aformat=channel_layouts=mono,silenceremove=start_periods=1:start_threshold=-40dB:stop_periods=-1:stop_duration=0.06:stop_threshold=-40dB,highpass=f=220,lowpass=f=4800,equalizer=f=2100:t=q:w=1.2:g=3.5,aecho=0.86:0.90:9:0.14,acompressor=threshold=-16dB:ratio=4.0:attack=4:release=55,loudnorm=I=-13.5:TP=-1.0:LRA=6[speech]`,
        `aevalsrc=exprs='(if(lt(t,0.020),sin(2*PI*1480*t),sin(2*PI*1960*t))*0.20*(1-exp(-t*480))*exp(-max(0,t-0.030)*190))':s=24000:d=0.042[tone]`,
        `anoisesrc=c=white:r=24000:d=0.024:a=0.12,highpass=f=1100,lowpass=f=4200,afade=t=out:st=0.007:d=0.017[tick]`,
        `[tone][tick]amix=inputs=2:duration=first:normalize=0[ptt]`,
        `aevalsrc=exprs='sin(2*PI*1180*t)*0.14*exp(-t*120)':s=24000:d=0.032[rel_tone]`,
        `anoisesrc=c=white:r=24000:d=0.032:a=0.09,highpass=f=950,lowpass=f=3600,afade=t=out:st=0.005:d=0.027[rel_noise]`,
        `[rel_tone][rel_noise]amix=inputs=2:duration=first:normalize=0[rel]`,
        `[ptt][speech][rel]concat=n=3:v=0:a=1,alimiter=limit=0.95[out]`,
      ].join(';');
      execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', rawAiff, '-filter_complex', filterComplex, '-map', '[out]', '-ac', '1', '-ar', '24000', '-codec:a', 'libmp3lame', '-b:a', '64k', outMp3], { stdio: 'pipe' });
      totalBytes += fs.statSync(outMp3).size;
      manifest.push({
        id: entry.id,
        persona: entry.persona,
        category: entry.category,
        text: entry.text,
        file: `audio/voices/${entry.id}.mp3`,
        durationSec: getAudioDurationSec(outMp3),
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({ version: 2, engine: 'macos-say-fallback', count: manifest.length, lines: manifest }, null, 2) + '\n');
  const totalMiB = totalBytes / (1024 * 1024);
  console.log(`Generated ${manifest.length} fallback voice MP3 clips (${totalMiB.toFixed(3)} MiB)`);
  if (totalMiB > 0.85) throw new Error(`Voice pack exceeded 0.85 MiB budget: ${totalMiB.toFixed(3)} MiB`);
}

buildFallbackSay();
