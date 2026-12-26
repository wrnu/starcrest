#!/usr/bin/env node
/**
 * Starcrest v8 — Neural SFX & Seamless Loop Pack Builder CLI Wrapper (STARCREST-039)
 *
 * Delegates to `scripts/build_sfx_pack.py` (local Apple Silicon MLX
 * `mlx-community/stable-audio-3-small-sfx` + `ffmpeg` mastering).
 * Pass `--keys fire_discus,jet_loop` to selectively regenerate individual SoundKeys.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliArgs = process.argv.slice(2);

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

const pyBin = resolvePythonBin();
if (!pyBin) {
  console.error(
    'Error: Could not find a Python environment with mlx_audio + soundfile + numpy.\n' +
      'Set STARCREST_AUDIO_PYTHON=/path/to/venv/bin/python (e.g. /tmp/starcrest-audio-venv/bin/python).'
  );
  process.exit(1);
}

const pyScript = path.join(__dirname, 'build_sfx_pack.py');
const res = spawnSync(pyBin, [pyScript, ...cliArgs], { stdio: 'inherit' });
process.exit(res.status ?? 1);
