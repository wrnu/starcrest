import './style.css';
import { GameEngine } from './game/engine';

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

let started = false;
let matchEnded = false;

const engine = new GameEngine(canvas, hudRoot, {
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

function syncSens(val: number): void {
  const txt = val.toFixed(1);
  startSens.value = txt;
  pauseSens.value = txt;
  startSensVal.textContent = txt;
  pauseSensVal.textContent = `${txt}`;
  engine.setSensitivity(val);
}

function syncFov(val: number): void {
  const txt = String(Math.round(val));
  startFov.value = txt;
  pauseFov.value = txt;
  startFovVal.textContent = `${txt}°`;
  pauseFovVal.textContent = `${txt}°`;
  engine.setFov(val);
}

startSens.addEventListener('input', () => syncSens(Number(startSens.value)));
pauseSens.addEventListener('input', () => syncSens(Number(pauseSens.value)));
startFov.addEventListener('input', () => syncFov(Number(startFov.value)));
pauseFov.addEventListener('input', () => syncFov(Number(pauseFov.value)));

playBtn.addEventListener('click', () => {
  started = true;
  matchEnded = false;
  startOverlay.classList.remove('visible');
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  engine.start();
});

resumeBtn.addEventListener('click', () => {
  pauseOverlay.classList.remove('visible');
  engine.start();
});

restartBtn.addEventListener('click', () => {
  matchEnded = false;
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  engine.restart();
});

rematchBtn.addEventListener('click', () => {
  matchEnded = false;
  endOverlay.classList.remove('visible');
  engine.restart();
});
