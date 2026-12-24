import './style.css';
import { loadGameAssets } from './game/assets';
import { GameEngine } from './game/engine';
import type { GraphicsQuality } from './game/types';
import { GameWorld } from './game/world';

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

let engine: GameEngine | null = null;
let started = false;
let matchEnded = false;
let currentSens = Number(startSens.value);
let currentFov = Number(startFov.value);
let currentQuality: GraphicsQuality = (startQuality.value as GraphicsQuality) || 'high';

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

  playBtn.disabled = false;
  playBtn.textContent = 'DEPLOY TO MISTFALL VALLEY';
});

window.addEventListener('beforeunload', () => {
  engine?.dispose();
});
