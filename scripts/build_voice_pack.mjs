#!/usr/bin/env node
/**
 * Starcrest v18.5 — Squad Voice & Death Scream Pack Builder CLI Wrapper
 * (STARCREST-038, STARCREST-141)
 *
 * Default: delegates to `scripts/build_voice_pack.py` (local Apple Silicon MLX
 * `Qwen3-TTS-12Hz-1.7B-VoiceDesign-4bit` + helmet-radio / raw death-scream `ffmpeg` DSP).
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

const QUICK_COMMS_SCRIPTS = [
  ['01', 'Scrap!'],
  ['02', 'I have the flag—cover me!'],
  ['03', 'Defend our flag!'],
  ['04', 'Thanks—owe you one!'],
  ['05', 'Attack their base!'],
  ['06', 'Need cover, coming in hot!'],
  ['07', 'Repair our generator!'],
  ['08', 'Flag is loose—grab it!'],
];

const DEATH_SCREAM_VARIANTS = [
  ['01', 'Aaaargh!'],
  ['02', 'Nooo—aaagh!'],
  ['03', 'Uuuurgh! Aah!'],
];

const VOICE_LINES = [
  { id: 'deploy_01', persona: 'vanguard_f', category: 'deploy', text: 'Drop-jets hot! Mistfall Valley is ours.' },
  { id: 'deploy_02', persona: 'command_m', category: 'deploy', text: 'Systems green—hit the ridge!' },
  { id: 'deploy_03', persona: 'recon_f', category: 'deploy', text: 'Ski-rails locked. Moving out!' },
  { id: 'deploy_04', persona: 'heavy_m', category: 'deploy', text: 'All units, push the valley floor!' },
  { id: 'flag_grab_01', persona: 'vanguard_f', category: 'flag_grab', text: "I've got their flag! Escort me home!" },
  { id: 'flag_grab_02', persona: 'recon_f', category: 'flag_grab', text: 'Flag secured—burning back to base!' },
  { id: 'flag_grab_03', persona: 'command_m', category: 'flag_grab', text: 'Alert! Enemy took our flag—intercept!' },
  { id: 'flag_grab_04', persona: 'heavy_m', category: 'flag_grab', text: 'Our flag is loose, cut them off!' },
  { id: 'flag_drop_01', persona: 'recon_f', category: 'flag_drop', text: 'Enemy flag is loose—grab it!' },
  { id: 'flag_drop_02', persona: 'command_m', category: 'flag_drop', text: 'Our flag is down in the valley—return it now!' },
  { id: 'flag_return_01', persona: 'vanguard_f', category: 'flag_return', text: 'Our flag is back on the stand!' },
  { id: 'flag_return_02', persona: 'command_m', category: 'flag_return', text: 'Flag returned—stand is secure!' },
  { id: 'flag_capture_01', persona: 'vanguard_f', category: 'flag_capture', text: 'Touchdown! Point on the board!' },
  { id: 'flag_capture_02', persona: 'command_m', category: 'flag_capture', text: 'Flag captured—keep the pressure on!' },
  { id: 'flag_capture_03', persona: 'recon_f', category: 'flag_capture', text: 'Objective complete! Outstanding run!' },
  { id: 'flag_capture_04', persona: 'heavy_m', category: 'flag_capture', text: 'Score confirmed—re-arm and push!' },
  { id: 'gen_down_01', persona: 'command_m', category: 'gen_down', text: 'Our generator is down! Terminals and turrets offline!' },
  { id: 'gen_down_02', persona: 'heavy_m', category: 'gen_down', text: 'Enemy generator destroyed! Push their base now!' },
  { id: 'gen_up_01', persona: 'vanguard_f', category: 'gen_up', text: 'Generator back online—base defenses active!' },
  { id: 'gen_up_02', persona: 'command_m', category: 'gen_up', text: 'Base power restored—terminals are live!' },
  { id: 'base_attack_01', persona: 'heavy_m', category: 'base_attack', text: 'Hostiles breaching our base perimeter!' },
  { id: 'base_attack_02', persona: 'command_m', category: 'base_attack', text: 'Enemy raider at our generator—need backup!' },
  { id: 'carrier_down_01', persona: 'recon_f', category: 'carrier_down', text: 'Enemy flag carrier eliminated!' },
  { id: 'carrier_down_02', persona: 'vanguard_f', category: 'carrier_down', text: 'Carrier down! Recover our flag!' },
  { id: 'skyshot_01', persona: 'vanguard_f', category: 'skyshot', text: 'Mid-air direct! Skyshot confirmed!' },
  { id: 'skyshot_02', persona: 'recon_f', category: 'skyshot', text: 'Bullseye in flight—incredible shot!' },
  { id: 'skyshot_03', persona: 'command_m', category: 'skyshot', text: 'Pulled him right out of the sky!' },
  { id: 'skyshot_04', persona: 'heavy_m', category: 'skyshot', text: "Clean airshot! That's going on the reel!" },
  { id: 'repair_gen_01', persona: 'command_m', category: 'repair_gen', text: 'Moving to repair our generator—cover me!' },
  { id: 'repair_gen_02', persona: 'vanguard_f', category: 'repair_gen', text: 'Patching up base power now!' },
  ...QUICK_COMMS_SCRIPTS.map(([num, text]) => ({
    id: `quick_comms_${num}`,
    persona: 'vanguard_f',
    category: 'quick_comms',
    text,
  })),
  ...['recon_f', 'command_m', 'heavy_m'].flatMap((persona) =>
    QUICK_COMMS_SCRIPTS.map(([num, text]) => ({
      id: `quick_comms_${persona}_${num}`,
      persona,
      category: 'quick_comms',
      text,
    }))
  ),
  ...['vanguard_f', 'recon_f', 'command_m', 'heavy_m'].flatMap((persona) =>
    DEATH_SCREAM_VARIANTS.map(([num, text]) => ({
      id: `death_scream_${persona}_${num}`,
      persona,
      category: 'death_scream',
      text,
    }))
  ),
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
  console.log(`=== Starcrest — Building ${VOICE_LINES.length}-Line Fallback Voice Pack (macOS say) ===`);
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
      const isScream = entry.category === 'death_scream';
      execFileSync(
        'say',
        ['-v', resolvedVoices[entry.persona], '-r', String(PERSONAS[entry.persona].rate), '-o', rawAiff, entry.text.replace(/—/g, isScream ? ' ' : ', ')],
        { stdio: 'pipe' }
      );
      if (isScream) {
        const af =
          'aresample=24000,aformat=channel_layouts=mono,silenceremove=start_periods=1:start_threshold=-36dB:stop_periods=-1:stop_duration=0.05:stop_threshold=-38dB,atrim=end=1.45,highpass=f=140,lowpass=f=6800,equalizer=f=2400:t=q:w=1.1:g=2.5,aecho=0.88:0.86:14:0.16,acompressor=threshold=-15dB:ratio=3.5:attack=2:release=45,loudnorm=I=-12.5:TP=-1.0:LRA=7,alimiter=limit=0.95';
        execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', rawAiff, '-af', af, '-ac', '1', '-ar', '24000', '-codec:a', 'libmp3lame', '-b:a', '64k', outMp3], { stdio: 'pipe' });
      } else {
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
      }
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
  fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({ version: 4, engine: 'macos-say-fallback', count: manifest.length, lines: manifest }, null, 2) + '\n');
  const totalMiB = totalBytes / (1024 * 1024);
  console.log(`Generated ${manifest.length} fallback voice MP3 clips (${totalMiB.toFixed(3)} MiB)`);
  if (totalMiB > 1.45) throw new Error(`Voice pack exceeded 1.45 MiB budget: ${totalMiB.toFixed(3)} MiB`);
}

buildFallbackSay();
