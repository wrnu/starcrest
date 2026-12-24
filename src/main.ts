import './style.css';
import { loadGameAssets } from './game/assets';
import { DEFAULT_AUDIO_SETTINGS } from './game/audio';
import { GameEngine } from './game/engine';
import type { AudioSettings, GraphicsQuality, SpatialAudioMode } from './game/types';
import { GameWorld } from './game/world';

const AUDIO_STORAGE_KEY = 'starcrest_audio_v1';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud-root') as HTMLElement;

const startOverlay = document.getElementById('start-overlay') as HTMLElement;
const pauseOverlay = document.getElementById('pause-overlay') as HTMLElement;
const endOverlay = document.getElementById('end-overlay') as HTMLElement;
const endTitle = document.getElementById('end-title') as HTMLElement;
const endSummary = document.getElementById('end-summary') as HTMLElement;

const playBtn = document.getElementById('play-btn') as HTMLButtonElement;
const resumeBtn = document.getElementById('resume-btn') as HTMLButtonElement;
const restartBtn = document.getElementById('restart-btn') as HTMLButtonElement;
const rematchBtn = document.getElementById('rematch-btn') as HTMLButtonElement;

const startSens = document.getElementById('start-sens') as HTMLInputElement;
const pauseSens = document.getElementById('pause-sens') as HTMLInputElement;
const startSensVal = document.getElementById('start-sens-val') as HTMLElement;
const pauseSensVal = document.getElementById('pause-sens-val') as HTMLElement;

const startFov = document.getElementById('start-fov') as HTMLInputElement;
const pauseFov = document.getElementById('pause-fov') as HTMLInputElement;
const startFovVal = document.getElementById('start-fov-val') as HTMLElement;
const pauseFovVal = document.getElementById('pause-fov-val') as HTMLElement;

const startQuality = document.getElementById('start-quality') as HTMLSelectElement;
const pauseQuality = document.getElementById('pause-quality') as HTMLSelectElement;

const startMaster = document.getElementById('start-master') as HTMLInputElement;
const pauseMaster = document.getElementById('pause-master') as HTMLInputElement;
const startMasterVal = document.getElementById('start-master-val') as HTMLElement;
const pauseMasterVal = document.getElementById('pause-master-val') as HTMLElement;

const startSfx = document.getElementById('start-sfx') as HTMLInputElement;
const pauseSfx = document.getElementById('pause-sfx') as HTMLInputElement;
const startSfxVal = document.getElementById('start-sfx-val') as HTMLElement;
const pauseSfxVal = document.getElementById('pause-sfx-val') as HTMLElement;

const startAmbient = document.getElementById('start-ambient') as HTMLInputElement;
const pauseAmbient = document.getElementById('pause-ambient') as HTMLInputElement;
const startAmbientVal = document.getElementById('start-ambient-val') as HTMLElement;
const pauseAmbientVal = document.getElementById('pause-ambient-val') as HTMLElement;

const startSpatial = document.getElementById('start-spatial') as HTMLSelectElement;
const pauseSpatial = document.getElementById('pause-spatial') as HTMLSelectElement;

function loadStoredAudioSettings(): AudioSettings {
  try {
    const raw = window.localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUDIO_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AudioSettings>;
    return {
      masterVolume:
        typeof parsed.masterVolume === 'number' && Number.isFinite(parsed.masterVolume)
          ? Math.max(0, Math.min(1, parsed.masterVolume))
          : DEFAULT_AUDIO_SETTINGS.masterVolume,
      sfxVolume:
        typeof parsed.sfxVolume === 'number' && Number.isFinite(parsed.sfxVolume)
          ? Math.max(0, Math.min(1, parsed.sfxVolume))
          : DEFAULT_AUDIO_SETTINGS.sfxVolume,
      ambientVolume:
        typeof parsed.ambientVolume === 'number' && Number.isFinite(parsed.ambientVolume)
          ? Math.max(0, Math.min(1, parsed.ambientVolume))
          : DEFAULT_AUDIO_SETTINGS.ambientVolume,
      spatialMode: parsed.spatialMode === 'stereo' ? 'stereo' : 'hrtf',
    };
  } catch {
    return { ...DEFAULT_AUDIO_SETTINGS };
  }
}

function saveAudioSettings(settings: AudioSettings): void {
  try {
    window.localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / private mode restrictions
  }
}

let engine: GameEngine | null = null;
let started = false;
let matchEnded = false;
let currentSens = Number(startSens.value);
let currentFov = Number(startFov.value);
let currentQuality: GraphicsQuality = (startQuality.value as GraphicsQuality) || 'high';
let currentAudio: AudioSettings = loadStoredAudioSettings();

playBtn.disabled = true;
playBtn.textContent = 'LOADING MODELS 0%...';

function syncSens(val: number): void {
  currentSens = val;
  const txt = val.toFixed(1);
  startSens.value = txt;
  pauseSens.value = txt;
  startSensVal.textContent = txt;
  pauseSensVal.textContent = txt;
  engine?.setSensitivity(val);
}

function syncFov(val: number): void {
  currentFov = val;
  const txt = String(Math.round(val));
  startFov.value = txt;
  pauseFov.value = txt;
  startFovVal.textContent = `${txt}°`;
  pauseFovVal.textContent = `${txt}°`;
  engine?.setFov(val);
}

function syncQuality(val: GraphicsQuality): void {
  currentQuality = val;
  startQuality.value = val;
  pauseQuality.value = val;
  engine?.setQuality(val);
}

function syncAudio(partial: Partial<AudioSettings>, persist = true): void {
  currentAudio = { ...currentAudio, ...partial };
  const mPct = String(Math.round(currentAudio.masterVolume * 100));
  const sPct = String(Math.round(currentAudio.sfxVolume * 100));
  const aPct = String(Math.round(currentAudio.ambientVolume * 100));

  startMaster.value = mPct;
  pauseMaster.value = mPct;
  startMasterVal.textContent = `${mPct}%`;
  pauseMasterVal.textContent = `${mPct}%`;

  startSfx.value = sPct;
  pauseSfx.value = sPct;
  startSfxVal.textContent = `${sPct}%`;
  pauseSfxVal.textContent = `${sPct}%`;

  startAmbient.value = aPct;
  pauseAmbient.value = aPct;
  startAmbientVal.textContent = `${aPct}%`;
  pauseAmbientVal.textContent = `${aPct}%`;

  startSpatial.value = currentAudio.spatialMode;
  pauseSpatial.value = currentAudio.spatialMode;

  if (persist) saveAudioSettings(currentAudio);
  engine?.setAudioSettings(currentAudio);
}

// Initialize audio sliders from persisted settings immediately
syncAudio(currentAudio, false);

startSens.addEventListener('input', () => syncSens(Number(startSens.value)));
pauseSens.addEventListener('input', () => syncSens(Number(pauseSens.value)));
startFov.addEventListener('input', () => syncFov(Number(startFov.value)));
pauseFov.addEventListener('input', () => syncFov(Number(pauseFov.value)));
startQuality.addEventListener('change', () =>
  syncQuality(startQuality.value as GraphicsQuality)
);
pauseQuality.addEventListener('change', () =>
  syncQuality(pauseQuality.value as GraphicsQuality)
);

startMaster.addEventListener('input', () =>
  syncAudio({ masterVolume: Number(startMaster.value) / 100 })
);
pauseMaster.addEventListener('input', () =>
  syncAudio({ masterVolume: Number(pauseMaster.value) / 100 })
);
startSfx.addEventListener('input', () =>
  syncAudio({ sfxVolume: Number(startSfx.value) / 100 })
);
pauseSfx.addEventListener('input', () =>
  syncAudio({ sfxVolume: Number(pauseSfx.value) / 100 })
);
startAmbient.addEventListener('input', () =>
  syncAudio({ ambientVolume: Number(startAmbient.value) / 100 })
);
pauseAmbient.addEventListener('input', () =>
  syncAudio({ ambientVolume: Number(pauseAmbient.value) / 100 })
);
startSpatial.addEventListener('change', () =>
  syncAudio({ spatialMode: startSpatial.value as SpatialAudioMode })
);
pauseSpatial.addEventListener('change', () =>
  syncAudio({ spatialMode: pauseSpatial.value as SpatialAudioMode })
);

playBtn.addEventListener('click', () => {
  if (!engine) return;
  started = true;
  matchEnded = false;
  startOverlay.classList.remove('visible');
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  engine.start();
});

resumeBtn.addEventListener('click', () => {
  if (!engine) return;
  pauseOverlay.classList.remove('visible');
  engine.start();
});

restartBtn.addEventListener('click', () => {
  if (!engine) return;
  matchEnded = false;
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  engine.restart();
});

rematchBtn.addEventListener('click', () => {
  if (!engine) return;
  matchEnded = false;
  endOverlay.classList.remove('visible');
  engine.restart();
});

const renderer = GameWorld.createRenderer(canvas);

void loadGameAssets(renderer, (pct) => {
  playBtn.textContent = `LOADING ASSETS ${pct}%...`;
}).then((assets) => {
  engine = new GameEngine(canvas, renderer, hudRoot, assets, {
    onPauseChange: (paused) => {
      if (!started || matchEnded) return;
      pauseOverlay.classList.toggle('visible', paused);
    },
    onMatchEnd: (winner, summary) => {
      matchEnded = true;
      pauseOverlay.classList.remove('visible');
      endTitle.textContent = winner;
      endSummary.textContent = summary;
      endOverlay.classList.add('visible');
    },
  });
  engine.setSensitivity(currentSens);
  engine.setFov(currentFov);
  engine.setQuality(currentQuality);
  engine.setAudioSettings(currentAudio);

  playBtn.disabled = false;
  playBtn.textContent = 'DEPLOY TO MISTFALL VALLEY';
});

window.addEventListener('beforeunload', () => {
  engine?.dispose();
});
