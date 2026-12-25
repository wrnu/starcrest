#!/usr/bin/env node
/**
 * Starcrest v6 — Deterministic Studio Sci-Fi Helmet-Radio Voice Pack Builder (STARCREST-027)
 *
 * Uses macOS `say` + `ffmpeg` to synthesize 40 crisp tactical sci-fi squad voice clips
 * across 4 distinct voice personas with cinema helmet-radio DSP:
 *   - 45ms two-tone sci-fi PTT squelch chirp (1480Hz -> 1960Hz) + filtered static tick
 *   - Bandpass helmet-radio EQ + subtle metallic helmet cavity slapback + compressor + limiter
 *   - 35ms radio release click
 *   - Mono 24kHz 64kbps MP3 (~12-20 KB each, <= 0.85 MiB total)
 *   - Writes public/audio/voices/manifest.json
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(PROJECT_ROOT, 'public', 'audio', 'voices');

fs.mkdirSync(OUT_DIR, { recursive: true });

const PERSONAS = {
  vanguard_f: { voice: 'Samantha', rate: 196, pitchShift: 1.0 },
  command_m: { voice: 'Daniel', rate: 188, pitchShift: 0.98 },
  recon_f: { voice: 'Karen', rate: 204, pitchShift: 1.02 },
  heavy_m: { voice: 'Reed (English (US))', rate: 178, pitchShift: 0.94 },
};

const VOICE_LINES = [
  // deploy (4)
  { id: 'deploy_01', persona: 'vanguard_f', category: 'deploy', text: 'Drop-jets hot! Mistfall Valley is ours.' },
  { id: 'deploy_02', persona: 'command_m', category: 'deploy', text: 'Systems green—hit the ridge!' },
  { id: 'deploy_03', persona: 'recon_f', category: 'deploy', text: 'Ski-rails locked. Moving out!' },
  { id: 'deploy_04', persona: 'heavy_m', category: 'deploy', text: 'All units, push the valley floor!' },

  // engage (6)
  { id: 'engage_01', persona: 'vanguard_f', category: 'engage', text: 'Contact on the ridge—engaging!' },
  { id: 'engage_02', persona: 'command_m', category: 'engage', text: 'Hostile trooper sighted, opening fire!' },
  { id: 'engage_03', persona: 'recon_f', category: 'engage', text: 'Locking target—taking the shot!' },
  { id: 'engage_04', persona: 'heavy_m', category: 'engage', text: 'Moving to intercept!' },
  { id: 'engage_05', persona: 'vanguard_f', category: 'engage', text: 'Watch your six, incoming!' },
  { id: 'engage_06', persona: 'command_m', category: 'engage', text: 'Suppressing fire on their flank!' },

  // ski_boost (4)
  { id: 'ski_boost_01', persona: 'recon_f', category: 'ski_boost', text: 'Carving down the slope—hitting Mach!' },
  { id: 'ski_boost_02', persona: 'vanguard_f', category: 'ski_boost', text: 'Full burn on the jets!' },
  { id: 'ski_boost_03', persona: 'command_m', category: 'ski_boost', text: 'Inbound hot on their ramp!' },
  { id: 'ski_boost_04', persona: 'heavy_m', category: 'ski_boost', text: 'Airborne—clearing the crest!' },

  // kill (4)
  { id: 'kill_01', persona: 'command_m', category: 'kill', text: 'Target neutralized!' },
  { id: 'kill_02', persona: 'vanguard_f', category: 'kill', text: 'Hostile down, clear the lane!' },
  { id: 'kill_03', persona: 'recon_f', category: 'kill', text: 'Scrap confirmed!' },
  { id: 'kill_04', persona: 'heavy_m', category: 'kill', text: 'One less problem on the ice!' },

  // skyshot (4)
  { id: 'skyshot_01', persona: 'vanguard_f', category: 'skyshot', text: 'Mid-air direct! Skyshot confirmed!' },
  { id: 'skyshot_02', persona: 'recon_f', category: 'skyshot', text: 'Bullseye in flight—incredible shot!' },
  { id: 'skyshot_03', persona: 'command_m', category: 'skyshot', text: 'Pulled him right out of the sky!' },
  { id: 'skyshot_04', persona: 'heavy_m', category: 'skyshot', text: "Clean airshot! That's going on the reel!" },

  // under_fire (4)
  { id: 'under_fire_01', persona: 'vanguard_f', category: 'under_fire', text: 'Taking heavy fire—shields dropping!' },
  { id: 'under_fire_02', persona: 'heavy_m', category: 'under_fire', text: 'Armor critical, falling back to repair!' },
  { id: 'under_fire_03', persona: 'recon_f', category: 'under_fire', text: 'Pinned down by plasma fire!' },
  { id: 'under_fire_04', persona: 'command_m', category: 'under_fire', text: 'Need backup at the bastion!' },

  // flag_grab (4)
  { id: 'flag_grab_01', persona: 'vanguard_f', category: 'flag_grab', text: "I've got their flag! Escort me home!" },
  { id: 'flag_grab_02', persona: 'recon_f', category: 'flag_grab', text: 'Flag secured—burning back to base!' },
  { id: 'flag_grab_03', persona: 'command_m', category: 'flag_grab', text: 'Alert! Enemy took our flag—intercept!' },
  { id: 'flag_grab_04', persona: 'heavy_m', category: 'flag_grab', text: 'Our flag is loose, cut them off!' },

  // flag_capture (4)
  { id: 'flag_capture_01', persona: 'vanguard_f', category: 'flag_capture', text: 'Touchdown! Point on the board!' },
  { id: 'flag_capture_02', persona: 'command_m', category: 'flag_capture', text: 'Flag captured—keep the pressure on!' },
  { id: 'flag_capture_03', persona: 'recon_f', category: 'flag_capture', text: 'Objective complete! Outstanding run!' },
  { id: 'flag_capture_04', persona: 'heavy_m', category: 'flag_capture', text: 'Score confirmed—re-arm and push!' },

  // quick_comms (6)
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

function buildVoiceLine(entry, tmpDir, resolvedVoices) {
  const cfg = PERSONAS[entry.persona];
  const voiceName = resolvedVoices[entry.persona];
  const rawAiff = path.join(tmpDir, `${entry.id}.aiff`);
  const outMp3 = path.join(OUT_DIR, `${entry.id}.mp3`);

  // Clean spoken punctuation so macOS say articulates pauses crisply without awkward artifacts
  const spokenText = entry.text.replace(/—/g, ', ');

  execFileSync('say', ['-v', voiceName, '-r', String(cfg.rate), '-o', rawAiff, spokenText], {
    stdio: 'pipe',
  });

  // Cinema helmet-radio filtergraph:
  //   [0:a] speech stem -> trim silence, bandpass helmet EQ, subtle metallic cavity echo, tight compression
  //   [ptt] 45ms two-tone sci-fi PTT squelch chirp (1480Hz -> 1960Hz) + 25ms filtered radio static tick
  //   [rel] 35ms radio release click
  const filterComplex = [
    `[0:a]aresample=24000,aformat=channel_layouts=mono,silenceremove=start_periods=1:start_threshold=-42dB:stop_periods=-1:stop_duration=0.08:stop_threshold=-42dB,highpass=f=310,lowpass=f=3450,equalizer=f=1850:t=q:w=1.4:g=4.5,aecho=0.82:0.88:12:0.20,acompressor=threshold=-16dB:ratio=4.5:attack=4:release=60,alimiter=limit=0.92,volume=1.18[speech]`,
    `aevalsrc=exprs='(if(lt(t,0.022),sin(2*PI*1480*t),sin(2*PI*1960*t))*0.22*(1-exp(-t*450))*exp(-max(0,t-0.032)*180))':s=24000:d=0.045[tone]`,
    `anoisesrc=c=white:r=24000:d=0.025:a=0.14,highpass=f=1100,lowpass=f=3600,afade=t=out:st=0.008:d=0.017[tick]`,
    `[tone][tick]amix=inputs=2:duration=first:normalize=0[ptt]`,
    `aevalsrc=exprs='sin(2*PI*1180*t)*0.16*exp(-t*110)':s=24000:d=0.035[rel_tone]`,
    `anoisesrc=c=white:r=24000:d=0.035:a=0.10,highpass=f=950,lowpass=f=3100,afade=t=out:st=0.005:d=0.030[rel_noise]`,
    `[rel_tone][rel_noise]amix=inputs=2:duration=first:normalize=0[rel]`,
    `[ptt][speech][rel]concat=n=3:v=0:a=1,alimiter=limit=0.95[out]`,
  ].join(';');

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-v', 'error',
      '-i', rawAiff,
      '-filter_complex', filterComplex,
      '-map', '[out]',
      '-ac', '1',
      '-ar', '24000',
      '-codec:a', 'libmp3lame',
      '-b:a', '64k',
      outMp3,
    ],
    { stdio: 'pipe' }
  );

  const durationSec = getAudioDurationSec(outMp3);
  const bytes = fs.statSync(outMp3).size;
  return {
    id: entry.id,
    persona: entry.persona,
    category: entry.category,
    text: entry.text,
    file: `audio/voices/${entry.id}.mp3`,
    durationSec,
    bytes,
  };
}

function main() {
  console.log('=== Starcrest v6 — Building 40-Line Sci-Fi Helmet-Radio Voice Pack ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'starcrest-voices-'));
  const resolvedVoices = {};
  for (const [key, cfg] of Object.entries(PERSONAS)) {
    resolvedVoices[key] = resolveVoiceName(cfg.voice);
    console.log(`  [PERSONA] ${key.padEnd(11)} -> macOS voice "${resolvedVoices[key]}" (rate ${cfg.rate})`);
  }

  const manifest = [];
  let totalBytes = 0;

  try {
    for (const entry of VOICE_LINES) {
      const item = buildVoiceLine(entry, tmpDir, resolvedVoices);
      totalBytes += item.bytes;
      manifest.push({
        id: item.id,
        persona: item.persona,
        category: item.category,
        text: item.text,
        file: item.file,
        durationSec: item.durationSec,
      });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, count: manifest.length, lines: manifest }, null, 2) + '\n');

  const totalMiB = totalBytes / (1024 * 1024);
  console.log(`Generated ${manifest.length} voice MP3 clips -> public/audio/voices/ (${(totalBytes / 1024).toFixed(1)} KB = ${totalMiB.toFixed(2)} MiB)`);
  if (totalMiB > 0.85) {
    throw new Error(`Voice pack exceeded 0.85 MiB budget: ${totalMiB.toFixed(2)} MiB`);
  }
}

main();
