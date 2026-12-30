#!/usr/bin/env node
/**
 * Starcrest v19.0 (STARCREST-150) — Idempotent Meshy CLI 3D Asset Generator
 *
 * Reusable across Phase 1 (Weapons), Phase 2 (Vehicles & Base Props), and Phase 3 (Troopers).
 * Enforces zero double-billing via assets_raw/meshy/ledger.json and local GLB presence checks.
 *
 * Usage:
 *   node scripts/meshy_generate.mjs [--manifest scripts/meshy_weapons_manifest.json]
 *                                   [--only discus,chaingun]
 *                                   [--force discus]
 *                                   [--concurrency 3]
 *                                   [--poll-sec 8]
 *                                   [--dry-run]
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUT_ROOT = path.join(PROJECT_ROOT, 'assets_raw', 'meshy');
const LEDGER_PATH = path.join(OUT_ROOT, 'ledger.json');

function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  if (idx < 0) return fallback;
  return process.argv[idx + 1] ?? fallback;
}

function hasFlag(flag) {
  return process.argv.includes(flag);
}

function parseCsvSet(raw) {
  if (!raw) return null;
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

async function runMeshy(args) {
  const { stdout, stderr } = await execFileAsync('meshy', [...args, '--format', 'json', '--no-update-check'], {
    maxBuffer: 16 * 1024 * 1024,
  });
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (err) {
    throw new Error(`Invalid JSON from meshy ${args.join(' ')}: ${stdout.slice(0, 300)} | stderr: ${stderr.slice(0, 300)}`);
  }
  if (!parsed.ok) {
    const msg = parsed.error ? JSON.stringify(parsed.error) : stdout.slice(0, 400);
    throw new Error(`meshy ${args[0]} failed: ${msg}`);
  }
  return parsed;
}

function loadLedger() {
  if (!fs.existsSync(LEDGER_PATH)) return {};
  try {
    return JSON.parse(fs.readFileSync(LEDGER_PATH, 'utf8'));
  } catch {
    return {};
  }
}

let ledgerWriteQueue = Promise.resolve();
function saveLedger(ledger) {
  fs.mkdirSync(OUT_ROOT, { recursive: true });
  const tmpPath = `${LEDGER_PATH}.tmp`;
  const payload = JSON.stringify(ledger, null, 2) + '\n';
  ledgerWriteQueue = ledgerWriteQueue.then(() => {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, LEDGER_PATH);
  });
  return ledgerWriteQueue;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function buildCreateArgs(fullPrompt, opts, dryRun) {
  const args = [
    'text-to-3d',
    'create',
    '--ai-model',
    opts.aiModel || 'latest',
    '--prompt',
    fullPrompt,
  ];
  if (opts.shouldTexture !== false) {
    args.push('--should-texture', '--texture-model', opts.textureModel || 'meshy-7');
    if (opts.enablePbr !== false) args.push('--enable-pbr');
    if (opts.removeLighting !== false) args.push('--remove-lighting');
    if (opts.textureResolution) args.push('--texture-resolution', opts.textureResolution);
  } else {
    args.push('--should-texture=false');
  }
  if (opts.shouldRemesh !== false) args.push('--should-remesh');
  if (opts.topology) args.push('--topology', opts.topology);
  if (opts.targetPolycount) args.push('--target-polycount', String(opts.targetPolycount));
  if (opts.poseMode) args.push('--pose-mode', opts.poseMode);
  const formats = Array.isArray(opts.targetFormats) && opts.targetFormats.length > 0 ? opts.targetFormats : ['glb'];
  for (const fmt of formats) {
    args.push('--target-formats', fmt);
  }
  if (dryRun) args.push('--dry-run');
  return args;
}

function findFirstFileByExt(dir, ext) {
  if (!fs.existsSync(dir)) return null;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isFile() && e.name.toLowerCase().endsWith(ext)) return full;
    if (e.isDirectory()) {
      const nested = findFirstFileByExt(full, ext);
      if (nested) return nested;
    }
  }
  return null;
}

async function getCreditBalance() {
  const res = await runMeshy(['balance', 'get']);
  return res.result?.balance ?? null;
}

async function processAsset(asset, manifest, ledger, { forceSet, dryRun, pollSec }) {
  const key = asset.key;
  const assetKey = asset.assetKey || key;
  const rawGlbPath = path.join(OUT_ROOT, `${assetKey}.glb`);
  const assetDir = path.join(OUT_ROOT, assetKey);
  const isForced = Boolean(forceSet && (forceSet.has(key) || forceSet.has(assetKey)));

  const fullPrompt = `${asset.prompt}${manifest.sharedSuffix || ''}`.trim();
  if (fullPrompt.length > 800) {
    throw new Error(`[${assetKey}] Prompt exceeds Meshy 800-char limit (${fullPrompt.length} chars)`);
  }
  const promptHash = crypto.createHash('sha256').update(fullPrompt).digest('hex').slice(0, 12);
  const opts = { ...(manifest.meshyOptions || {}), ...(asset.meshyOptions || {}) };

  if (dryRun) {
    const createArgs = buildCreateArgs(fullPrompt, opts, true);
    const res = await runMeshy(createArgs);
    const warnCount = Array.isArray(res.warnings) ? res.warnings.length : 0;
    console.log(`[dry-run] ${assetKey.padEnd(20)} ok=${res.ok} warnings=${warnCount} promptLen=${fullPrompt.length}`);
    if (warnCount > 0) {
      throw new Error(`[${assetKey}] Meshy dry-run produced warnings: ${JSON.stringify(res.warnings)}`);
    }
    return { assetKey, status: 'DRY_RUN_OK' };
  }

  // Zero double-billing guard 1: local GLB already exists on disk
  if (!isForced && fs.existsSync(rawGlbPath) && fs.statSync(rawGlbPath).size > 10_000) {
    const kb = (fs.statSync(rawGlbPath).size / 1024).toFixed(1);
    console.log(`[skip]    ${assetKey.padEnd(20)} already cached (${kb} KB)`);
    return { assetKey, status: 'CACHED', glbPath: rawGlbPath };
  }

  const existing = ledger[assetKey];
  let taskId = null;

  // Zero double-billing guard 2: resume existing non-terminal/succeeded task from ledger
  const terminalFailed = new Set(['FAILED', 'CANCELED', 'EXPIRED']);
  if (!isForced && existing?.taskId && !terminalFailed.has(String(existing.status || '').toUpperCase())) {
    taskId = existing.taskId;
    console.log(`[resume]  ${assetKey.padEnd(20)} taskId=${taskId} (status=${existing.status})`);
  } else {
    const creditsBefore = await getCreditBalance();
    const createArgs = buildCreateArgs(fullPrompt, opts, false);
    const createRes = await runMeshy(createArgs);
    if (Array.isArray(createRes.warnings) && createRes.warnings.length > 0) {
      console.warn(`[warn]    ${assetKey} warnings:`, createRes.warnings);
    }
    taskId = createRes.result?.task?.id || createRes.result?.submission?.task_id || createRes.result?.id || createRes.result?.task_id;
    if (!taskId || typeof taskId !== 'string') {
      throw new Error(`[${assetKey}] Unexpected create response: ${JSON.stringify(createRes)}`);
    }
    const now = new Date().toISOString();
    ledger[assetKey] = {
      key,
      assetKey,
      taskId,
      status: createRes.result?.task?.status || createRes.result?.status || 'PENDING',
      promptHash,
      glbPath: path.relative(PROJECT_ROOT, rawGlbPath),
      previewPath: null,
      creditsBefore,
      createdAt: now,
      updatedAt: now,
    };
    await saveLedger(ledger);
    console.log(`[create]  ${assetKey.padEnd(20)} taskId=${taskId} (balanceBefore=${creditsBefore})`);
  }

  // Poll until terminal
  let taskStatus = 'PENDING';
  let lastLoggedProgress = -1;
  while (true) {
    const getRes = await runMeshy(['tasks', 'get', taskId]);
    const task = getRes.result?.task || getRes.result || {};
    taskStatus = String(task.status || 'UNKNOWN').toUpperCase();
    const progress = typeof task.progress === 'number' ? task.progress : 0;

    ledger[assetKey] = {
      ...(ledger[assetKey] || {}),
      key,
      assetKey,
      taskId,
      status: taskStatus,
      progress,
      promptHash,
      updatedAt: new Date().toISOString(),
    };
    await saveLedger(ledger);

    if (taskStatus === 'SUCCEEDED') {
      console.log(`[done]    ${assetKey.padEnd(20)} taskId=${taskId} SUCCEEDED (100%)`);
      break;
    }
    if (terminalFailed.has(taskStatus)) {
      const errDetail = task.task_error ? JSON.stringify(task.task_error) : JSON.stringify(task);
      throw new Error(`[${assetKey}] Meshy task ${taskId} ${taskStatus}: ${errDetail}`);
    }
    if (progress !== lastLoggedProgress) {
      console.log(`[poll]    ${assetKey.padEnd(20)} ${taskStatus} ${progress}%`);
      lastLoggedProgress = progress;
    }
    await sleep(pollSec * 1000);
  }

  // Download artifacts into per-task subdir assets_raw/meshy/<assetKey>/<taskId>/ so rerolls never shadow stale files
  const taskDownloadDir = path.join(assetDir, taskId);
  fs.mkdirSync(taskDownloadDir, { recursive: true });
  await runMeshy(['download', taskId, '-o', taskDownloadDir]);

  let downloadedGlb = findFirstFileByExt(taskDownloadDir, '.glb');
  if (!downloadedGlb) {
    // Explicit single-file GLB download fallback
    const explicitGlb = path.join(taskDownloadDir, `${assetKey}.glb`);
    await runMeshy(['download', taskId, '-o', explicitGlb]);
    downloadedGlb = explicitGlb;
  }
  if (!fs.existsSync(downloadedGlb) || fs.statSync(downloadedGlb).size < 10_000) {
    throw new Error(`[${assetKey}] Downloaded GLB missing or too small: ${downloadedGlb}`);
  }
  fs.copyFileSync(downloadedGlb, rawGlbPath);

  const previewImg = findFirstFileByExt(taskDownloadDir, '.png') || findFirstFileByExt(taskDownloadDir, '.jpg');
  ledger[assetKey] = {
    ...(ledger[assetKey] || {}),
    status: 'SUCCEEDED',
    glbPath: path.relative(PROJECT_ROOT, rawGlbPath),
    previewPath: previewImg ? path.relative(PROJECT_ROOT, previewImg) : null,
    glbBytes: fs.statSync(rawGlbPath).size,
    updatedAt: new Date().toISOString(),
  };
  await saveLedger(ledger);
  const kb = (fs.statSync(rawGlbPath).size / 1024).toFixed(1);
  console.log(`[saved]   ${assetKey.padEnd(20)} -> assets_raw/meshy/${assetKey}.glb (${kb} KB)`);
  return { assetKey, status: 'DOWNLOADED', glbPath: rawGlbPath, bytes: fs.statSync(rawGlbPath).size };
}

async function main() {
  const manifestRel = getArg('--manifest', path.join('scripts', 'meshy_weapons_manifest.json'));
  const manifestPath = path.isAbsolute(manifestRel) ? manifestRel : path.join(PROJECT_ROOT, manifestRel);
  const onlySet = parseCsvSet(getArg('--only'));
  const forceSet = parseCsvSet(getArg('--force'));
  const dryRun = hasFlag('--dry-run');
  const concurrency = Math.max(1, Math.min(5, Number(getArg('--concurrency', '3')) || 3));
  const pollSec = Math.max(3, Number(getArg('--poll-sec', '8')) || 8);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const selected = manifest.assets.filter((a) => {
    if (!onlySet) return true;
    return onlySet.has(a.key) || onlySet.has(a.assetKey);
  });
  if (selected.length === 0) {
    throw new Error('No assets matched --only filter.');
  }

  const balanceBefore = await getCreditBalance();
  console.log(`=== Starcrest Meshy Generator (${manifest.version || 'v19'} ${manifest.category || ''}) ===`);
  console.log(`Manifest: ${path.relative(PROJECT_ROOT, manifestPath)} | Assets: ${selected.length} | Concurrency: ${concurrency} | DryRun: ${dryRun}`);
  console.log(`Meshy Balance Before: ${balanceBefore} credits\n`);

  const ledger = loadLedger();
  const queue = [...selected];
  const results = [];
  const errors = [];

  async function worker() {
    while (queue.length > 0) {
      const asset = queue.shift();
      if (!asset) break;
      try {
        const r = await processAsset(asset, manifest, ledger, { forceSet, dryRun, pollSec });
        results.push(r);
      } catch (err) {
        console.error(`[error]   ${asset.assetKey || asset.key}: ${err.message}`);
        errors.push({ key: asset.key, message: err.message });
      }
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, selected.length) }, () => worker());
  await Promise.all(workers);
  await ledgerWriteQueue;

  const balanceAfter = await getCreditBalance();
  const spent = balanceBefore !== null && balanceAfter !== null ? balanceBefore - balanceAfter : null;
  console.log('\n=== Meshy Generation Summary ===');
  for (const r of results) {
    console.log(`  - ${r.assetKey.padEnd(20)} ${r.status}`);
  }
  console.log(`Meshy Balance After:  ${balanceAfter} credits (spent: ${spent ?? 'unknown'})`);

  if (errors.length > 0) {
    console.error(`\n${errors.length} asset(s) failed:`);
    for (const e of errors) console.error(`  - ${e.key}: ${e.message}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[meshy_generate] FATAL:', err);
  process.exit(1);
});
