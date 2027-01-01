import {
  ARMOR_CLASS_ORDER,
  ARMOR_CLASSES,
  BELT_GRENADES,
  isEnergyOnlyWeapon,
  isWeaponAllowedForLoadout,
  PACK_ORDER,
  PACKS,
  sanitizeLoadoutWeapons,
  WEAPONS,
} from '../game/config';
import { DEFAULT_KEYBINDS, formatKeyCode, type KeybindMap } from '../game/keybinds';
import type {
  ArmorClassId,
  CommandCircuitSnapshot,
  FlagStatus,
  HudSnapshot,
  MinimapSnapshot,
  PackId,
  QuickCommKey,
  Team,
  TeamOrderKind,
  Vec3,
  VehicleKind,
  WeaponId,
} from '../game/types';
import { VEHICLE_CONFIGS, VEHICLE_KIND_ORDER } from '../game/vehicles';
import {
  createChassisSilhouetteSvg,
  createPackGlyphSvg,
  createWeaponSilhouetteSvg,
  getClassShortTag,
  getWeaponOrdnanceTag,
  PACK_TACTICAL_META,
} from './armorySvg';

const MOBILE_WEAPON_LABELS: Record<WeaponId, string> = {
  discus: 'Discus',
  chaingun: 'Chain',
  grenade: 'GL',
  laser: 'Rail',
  mortar: 'Mortar',
  plasma: 'Plasma',
  elf: 'ELF',
  blaster: 'Blaster',
  targeter: 'Target',
};

export interface HudCallbacks {
  onSelectLoadout?: (armorClass: ArmorClassId, pack: PackId, weapons: WeaponId[]) => void;
  onCloseTerminal?: () => void;
  onCloseCommandCircuit?: () => void;
  onControlTurret?: (turretId: string | null) => void;
  onIssueTeamOrder?: (kind: TeamOrderKind | null, waypoint?: Vec3 | null) => void;
  onSelectWeapon?: (weapon: WeaponId) => void;
  onSelectComm?: (key: QuickCommKey) => void;
  onSelectVgsBranch?: (branch: '' | 'root' | 'G' | 'F' | 'A' | 'R') => void;
  onCloseComms?: () => void;
  onOpenTerminal?: () => void;
  onSubmitChat?: (text: string) => void;
  onCloseChat?: () => void;
  onSpawnVehicle?: (kind: VehicleKind) => void;
  onCloseVehiclePad?: () => void;
  onTerminalUiTick?: () => void;
}

interface SavedLoadoutFavorite {
  armorClass: ArmorClassId;
  pack: PackId;
  weapons: WeaponId[];
}

const FAVORITES_STORAGE_KEY = 'starcrest_loadout_favorites_v1';

function loadSavedFavorites(): Array<SavedLoadoutFavorite | null> {
  const empty: Array<SavedLoadoutFavorite | null> = [null, null, null, null, null];
  try {
    if (typeof window === 'undefined' || !window.localStorage) return empty;
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return empty;
    for (let i = 0; i < 5; i++) {
      const item = parsed[i];
      if (!item || typeof item !== 'object') continue;
      const cls = item.armorClass as ArmorClassId;
      const pack = item.pack as PackId;
      if (!ARMOR_CLASSES[cls] || !PACKS[pack]) continue;
      const weapons = sanitizeLoadoutWeapons(cls, Array.isArray(item.weapons) ? item.weapons : undefined, pack);
      empty[i] = { armorClass: cls, pack, weapons };
    }
  } catch {
    // ignore malformed localStorage
  }
  return empty;
}

function saveFavorites(favs: Array<SavedLoadoutFavorite | null>): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favs));
    }
  } catch {
    // ignore storage errors
  }
}

function formatFlagPill(status: FlagStatus): string {
  if (status === 'AT_BASE') return 'HOME';
  if (status === 'CARRIED') return 'TAKEN';
  return 'DROPPED';
}

function formatTimer(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function buildScopeMilSvg(): string {
  const buildTicks = (stepPx: number, id: string): string => {
    const els: string[] = [];
    const mils = [5, 10, 15, 20];
    for (let i = 0; i < mils.length; i++) {
      const m = mils[i];
      const d = (i + 1) * stepPx;
      const major = m === 10 || m === 20;
      const len = major ? 7 : 4.5;
      const dotR = major ? 1.8 : 1.3;
      els.push(`<line x1="${300 - d}" y1="${300 - len}" x2="${300 - d}" y2="${300 + len}" stroke="rgba(110,238,255,0.75)" stroke-width="1"/>`);
      els.push(`<line x1="${300 + d}" y1="${300 - len}" x2="${300 + d}" y2="${300 + len}" stroke="rgba(110,238,255,0.75)" stroke-width="1"/>`);
      els.push(`<circle cx="${300 - d}" cy="300" r="${dotR}" fill="rgba(140,248,255,0.9)"/>`);
      els.push(`<circle cx="${300 + d}" cy="300" r="${dotR}" fill="rgba(140,248,255,0.9)"/>`);
      els.push(`<line x1="${300 - len}" y1="${300 - d}" x2="${300 + len}" y2="${300 - d}" stroke="rgba(110,238,255,0.75)" stroke-width="1"/>`);
      els.push(`<line x1="${300 - len}" y1="${300 + d}" x2="${300 + len}" y2="${300 + d}" stroke="rgba(110,238,255,0.75)" stroke-width="1"/>`);
      els.push(`<circle cx="300" cy="${300 - d}" r="${dotR}" fill="rgba(140,248,255,0.9)"/>`);
      els.push(`<circle cx="300" cy="${300 + d}" r="${dotR}" fill="rgba(140,248,255,0.9)"/>`);
      if (major) {
        els.push(`<text x="${300 + d}" y="${300 + 18}" fill="rgba(126,238,255,0.68)" font-size="9" text-anchor="middle" font-family="ui-monospace,monospace">${m}</text>`);
        els.push(`<text x="${300 - d}" y="${300 + 18}" fill="rgba(126,238,255,0.68)" font-size="9" text-anchor="middle" font-family="ui-monospace,monospace">${m}</text>`);
        els.push(`<text x="${300 + 14}" y="${300 + d + 3}" fill="rgba(126,238,255,0.68)" font-size="9" text-anchor="start" font-family="ui-monospace,monospace">${m}</text>`);
      }
    }
    return `<g class="${id}">${els.join('')}</g>`;
  };

  return (
    `<svg class="scope-svg" viewBox="0 0 600 600" aria-hidden="true">` +
    `<circle cx="300" cy="300" r="268" fill="none" stroke="rgba(82,229,255,0.45)" stroke-width="1.4"/>` +
    `<circle cx="300" cy="300" r="256" fill="none" stroke="rgba(82,229,255,0.18)" stroke-width="1" stroke-dasharray="6 10"/>` +
    `<path d="M 86 218 A 232 232 0 0 0 86 382" fill="none" stroke="rgba(82,229,255,0.58)" stroke-width="1.6"/>` +
    `<path d="M 514 218 A 232 232 0 0 1 514 382" fill="none" stroke="rgba(82,229,255,0.58)" stroke-width="1.6"/>` +
    `<line x1="36" y1="300" x2="286" y2="300" stroke="rgba(82,229,255,0.48)" stroke-width="1"/>` +
    `<line x1="314" y1="300" x2="564" y2="300" stroke="rgba(82,229,255,0.48)" stroke-width="1"/>` +
    `<line x1="300" y1="36" x2="300" y2="286" stroke="rgba(82,229,255,0.48)" stroke-width="1"/>` +
    `<line x1="300" y1="314" x2="300" y2="564" stroke="rgba(82,229,255,0.48)" stroke-width="1"/>` +
    buildTicks(26, 'scope-stadia-25') +
    buildTicks(44, 'scope-stadia-50') +
    `<circle cx="300" cy="300" r="1.6" fill="#9ffaff"/>` +
    `</svg>`
  );
}

function buildSpeedLinesSvg(): string {
  const lines: string[] = [];
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const r0 = 38 + (i % 3) * 4;
    const r1 = 56;
    const x1 = (50 + Math.cos(a) * r0).toFixed(2);
    const y1 = (50 + Math.sin(a) * r0).toFixed(2);
    const x2 = (50 + Math.cos(a) * r1).toFixed(2);
    const y2 = (50 + Math.sin(a) * r1).toFixed(2);
    lines.push(
      `<line x1="${x1}%" y1="${y1}%" x2="${x2}%" y2="${y2}%" stroke="rgba(215,244,255,0.72)" stroke-width="${i % 2 === 0 ? 1.4 : 0.9}" stroke-linecap="round"/>`
    );
  }
  return `<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines.join('')}</svg>`;
}

function buildVisorSvg(): string {
  return (
    `<svg class="visor-svg" viewBox="0 0 1600 900" preserveAspectRatio="none" aria-hidden="true">` +
    `<defs>` +
    `<radialGradient id="visor-vig" cx="50%" cy="50%" r="72%">` +
    `<stop offset="72%" stop-color="rgba(5,12,20,0)"/>` +
    `<stop offset="100%" stop-color="rgba(5,12,20,0.42)"/>` +
    `</radialGradient>` +
    `</defs>` +
    `<rect x="0" y="0" width="1600" height="900" fill="url(#visor-vig)"/>` +
    `<path d="M 0 0 L 1600 0 L 1600 58 Q 800 18 0 58 Z" fill="rgba(7,14,22,0.52)"/>` +
    `<path d="M 0 900 L 1600 900 L 1600 848 Q 800 886 0 848 Z" fill="rgba(7,14,22,0.48)"/>` +
    `<path d="M 18 74 Q 800 28 1582 74" fill="none" stroke="currentColor" stroke-width="1.5" stroke-opacity="0.34"/>` +
    `<path d="M 18 836 Q 800 874 1582 836" fill="none" stroke="currentColor" stroke-width="1.2" stroke-opacity="0.26"/>` +
    `<path d="M 38 110 L 14 146 L 14 250 M 1562 110 L 1586 146 L 1586 250" fill="none" stroke="currentColor" stroke-width="2" stroke-opacity="0.4"/>` +
    `<path d="M 38 790 L 14 754 L 14 650 M 1562 790 L 1586 754 L 1586 650" fill="none" stroke="currentColor" stroke-width="2" stroke-opacity="0.35"/>` +
    `</svg>`
  );
}

function formatStopwatch(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}`;
}

export type CrosshairStyleId =
  | 'discus'
  | 'chaingun'
  | 'grenade'
  | 'laser'
  | 'mortar'
  | 'plasma'
  | 'elf'
  | 'blaster'
  | 'targeter';

export function getCrosshairPreset(weapon: WeaponId): { style: CrosshairStyleId; label: string } {
  switch (weapon) {
    case 'discus': return { style: 'discus', label: 'Arc Brackets' };
    case 'chaingun': return { style: 'chaingun', label: 'Precision Cross' };
    case 'grenade': return { style: 'grenade', label: 'Ballistic Ladder' };
    case 'laser': return { style: 'laser', label: 'Rail Hairline' };
    case 'mortar': return { style: 'mortar', label: 'Siege Arc Ladder' };
    case 'plasma': return { style: 'plasma', label: 'Thermal Chevrons' };
    case 'elf': return { style: 'elf', label: 'Tesla Arc Brackets' };
    case 'blaster': return { style: 'blaster', label: 'Prism Diamond' };
    case 'targeter': return { style: 'targeter', label: 'Rangefinder Frame' };
  }
}

export class HudRenderer {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly iffLayerEl: HTMLElement;
  private readonly lowHealthEl: HTMLElement;
  private readonly shieldBorderEl: HTMLElement;
  private readonly visorEl: HTMLElement;
  private readonly speedLinesEl: HTMLElement;
  private readonly windCanvas: HTMLCanvasElement;
  private readonly windCtx: CanvasRenderingContext2D | null;
  private readonly topBarCtfEl: HTMLElement;
  private readonly modeBarEl: HTMLElement;
  private readonly crosshairEl: HTMLElement;
  private readonly spectatorBannerEl: HTMLElement;
  private readonly killcamBannerEl: HTMLElement;
  private readonly chatBoxEl: HTMLElement;
  private readonly chatListEl: HTMLElement;
  private readonly chatInputWrapEl: HTMLElement;
  private readonly chatScopeTagEl: HTMLElement;
  private readonly chatInputEl: HTMLInputElement;
  private readonly vitalsKeyHintEl: HTMLElement;
  private keybinds: KeybindMap = { ...DEFAULT_KEYBINDS };
  private lastChatSignature = '';
  private lastModeBarSig = '';
  private windPhase = 0;
  private readonly scopeOverlayEl: HTMLElement;
  private readonly scopeMagEl: HTMLElement;
  private readonly scopeHdgEl: HTMLElement;
  private readonly scopeElvEl: HTMLElement;
  private readonly scopeRangeEl: HTMLElement;
  private readonly scopeChargeLabelEl: HTMLElement;
  private readonly scopeChargeFillEl: HTMLElement;
  private readonly accoladeEl: HTMLElement;
  private readonly accoladeTitleEl: HTMLElement;
  private readonly accoladeSubEl: HTMLElement;
  private readonly leadCaretEl: HTMLElement;
  private readonly leadTickEl: HTMLElement;
  private readonly mortarArcEl: HTMLElement;
  private readonly mortarArcLabelEl: HTMLElement;
  private readonly turretBannerEl: HTMLElement;
  private readonly damageArcEl: HTMLElement;
  private readonly ctScoreEl: HTMLElement;
  private readonly asScoreEl: HTMLElement;
  private readonly ctFlagEl: HTMLElement;
  private readonly asFlagEl: HTMLElement;
  private readonly ctGenEl: HTMLElement;
  private readonly asGenEl: HTMLElement;
  private readonly timerEl: HTMLElement;
  private readonly netPillEl: HTMLElement;
  private readonly netPingEl: HTMLElement;
  private readonly netRoomEl: HTMLElement;
  private readonly netNoBotsEl: HTMLElement;
  private readonly netBannerEl: HTMLElement;
  private readonly speedMsEl: HTMLElement;
  private readonly speedKmhEl: HTMLElement;
  private readonly badgeSkiEl: HTMLElement;
  private readonly badgeJetEl: HTMLElement;
  private readonly badgeAirEl: HTMLElement;
  private readonly badgeFlagEl: HTMLElement;
  private readonly badgeEcmEl: HTMLElement;
  private readonly vehicleHudEl: HTMLElement;
  private readonly vehicleNameEl: HTMLElement;
  private readonly vehicleSeatEl: HTMLElement;
  private readonly vehicleHpValEl: HTMLElement;
  private readonly vehicleHpFillEl: HTMLElement;
  private readonly vehicleEnValEl: HTMLElement;
  private readonly vehicleEnFillEl: HTMLElement;
  private readonly vehicleSeatsEl: HTMLElement;
  private readonly vehicleHintEl: HTMLElement;
  private readonly vehiclePadMenuEl: HTMLElement;
  private readonly vehiclePadStatusEl: HTMLElement;
  private readonly vehiclePadGridEl: HTMLElement;
  private readonly outpostPillEl: HTMLElement;
  private readonly missileLockEl: HTMLElement;
  private readonly badgeCamEl: HTMLElement;
  private readonly classBadgeEl: HTMLElement;
  private readonly packRowEl: HTMLElement;
  private readonly beltRowEl: HTMLElement;
  private readonly kitRowEl: HTMLElement;
  private readonly mineRowEl: HTMLElement;
  private readonly beaconRowEl: HTMLElement;
  private readonly healthValEl: HTMLElement;
  private readonly healthFillEl: HTMLElement;
  private readonly energyValEl: HTMLElement;
  private readonly energyFillEl: HTMLElement;
  private readonly boundaryEl: HTMLElement;
  private readonly hitmarkerEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly ttSplitEl: HTMLElement;
  private readonly streakBannerEl: HTMLElement;
  private readonly streakLabelEl: HTMLElement;
  private readonly streakSubEl: HTMLElement;
  private readonly feedEl: HTMLElement;
  private readonly commsEl: HTMLElement;
  private readonly commsTitleEl: HTMLElement;
  private readonly commsBodyEl: HTMLElement;
  private readonly tacticalCommEl: HTMLElement;
  private readonly tacticalCommSpeakerEl: HTMLElement;
  private readonly tacticalCommRoleEl: HTMLElement;
  private readonly tacticalCommTextEl: HTMLElement;
  private readonly tacticalCommBars: HTMLElement[];
  private readonly scoreboardEl: HTMLElement;
  private readonly sbCtEl: HTMLElement;
  private readonly sbAsEl: HTMLElement;
  private readonly respawnEl: HTMLElement;
  private readonly muteBadgeEl: HTMLElement;
  private readonly telemetryEl: HTMLElement;
  private readonly terminalPromptEl: HTMLElement;
  private readonly terminalMenuEl: HTMLElement;
  private readonly termStatusBadgeEl: HTMLElement;
  private readonly termHoloStageEl: HTMLElement;
  private readonly termTelemetryBarsEl: HTMLElement;
  private readonly termChassisSpecsEl: HTMLElement;
  private readonly termWeaponsGridEl: HTMLElement;
  private readonly termFavGridEl: HTMLElement;
  private readonly termStagedSummaryEl: HTMLElement;
  private readonly commandCircuitEl: HTMLElement;
  private readonly cmdCanvas: HTMLCanvasElement;
  private readonly cmdCtx: CanvasRenderingContext2D | null;
  private readonly cmdTurretListEl: HTMLElement;
  private readonly cmdOrderStatusEl: HTMLElement;
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;
  private readonly minimapLabelEl: HTMLElement;
  private readonly voiceSpeakersEl: HTMLElement;
  private readonly voiceLocalEl: HTMLElement;
  private readonly weaponSlotEls: Array<{ el: HTMLElement; labelEl: HTMLElement; ammoEl: HTMLElement; weaponId: WeaponId | null }> = [];
  private readonly iffPool: HTMLElement[] = [];

  private selectedMenuClass: ArmorClassId = 'medium';
  private selectedMenuPack: PackId = 'shield';
  private selectedMenuWeapons: WeaponId[] = [...ARMOR_CLASSES.medium.defaultWeapons];
  private selectedMenuHardpoint = 0;
  private activeLoadoutClass: ArmorClassId = 'medium';
  private activeLoadoutPack: PackId = 'shield';
  private activeLoadoutWeapons: WeaponId[] = [...ARMOR_CLASSES.medium.defaultWeapons];
  private favorites: Array<SavedLoadoutFavorite | null> = loadSavedFavorites();
  private terminalMenuWasOpen = false;
  private lastFeedSignature = '';
  private lastScoreboardSignature = '';
  private lastVoiceSig = '';
  private lastVgsBranch = '';
  private lastCmdTurretSig = '';
  private lastCmdSnapshot: CommandCircuitSnapshot | null = null;
  private ttTimerEl: HTMLElement | null = null;
  private ttPeakEl: HTMLElement | null = null;
  private crosshairFiring = false;
  private readonly textCache = new WeakMap<HTMLElement, string>();
  private readonly classCache = new WeakMap<HTMLElement, string>();
  private readonly displayCache = new WeakMap<HTMLElement, string>();
  private readonly widthCache = new WeakMap<HTMLElement, string>();
  private readonly opacityCache = new WeakMap<HTMLElement, string>();
  private readonly transformCache = new WeakMap<HTMLElement, string>();
  private readonly leftCache = new WeakMap<HTMLElement, string>();
  private readonly topCache = new WeakMap<HTMLElement, string>();
  private readonly colorCache = new WeakMap<HTMLElement, string>();

  constructor(root: HTMLElement, callbacks: HudCallbacks = {}) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = `
      <div class="hud-visor visible" id="hud-visor">${buildVisorSvg()}</div>
      <div class="hud-low-health" id="hud-low-health"></div>
      <div class="hud-shield-border" id="hud-shield-border"></div>
      <div class="hud-speed-lines" id="hud-speed-lines">${buildSpeedLinesSvg()}</div>
      <canvas class="hud-wind-streaks" id="hud-wind-streaks" width="640" height="360" aria-hidden="true"></canvas>
      <div class="iff-layer" id="hud-iff"></div>

      <div class="hud-scope-overlay" id="hud-scope">
        ${buildScopeMilSvg()}
        <div class="scope-bracket scope-bracket-left">
          <div class="scope-mag" id="scope-mag">2.5x OPTIC</div>
          <div class="scope-meta" id="scope-hdg">HDG 000°</div>
          <div class="scope-meta" id="scope-elv">ELV +0°</div>
        </div>
        <div class="scope-bracket scope-bracket-right">
          <div class="scope-range" id="scope-range">RNG &gt;900m</div>
          <div class="scope-charge-row">
            <span class="scope-charge-label" id="scope-charge-label">CHG 100% • 62 DMG</span>
            <div class="scope-charge-bar"><div class="scope-charge-fill" id="scope-charge-fill"></div></div>
          </div>
        </div>
      </div>

      <div class="hud-lead-tick" id="hud-lead-tick"></div>
      <div class="hud-lead-caret" id="hud-lead-caret"></div>
      <div class="hud-mortar-arc" id="hud-mortar-arc">
        <div class="mortar-arc-chevron"></div>
        <div class="mortar-arc-label" id="hud-mortar-arc-label">MORTAR ARC</div>
      </div>

      <div class="hud-panel hud-top-bar" id="hud-top-bar-ctf">
        <div class="team-score crimson">
          <span>CRIMSON TALON</span>
          <span class="gen-pill online" id="hud-ct-gen">GEN</span>
          <span class="flag-pill" id="hud-ct-flag">HOME</span>
          <span class="score-num" id="hud-ct-score">0</span>
        </div>
        <div class="match-timer" id="hud-timer">10:00</div>
        <div class="team-score azure">
          <span class="score-num" id="hud-as-score">0</span>
          <span class="flag-pill" id="hud-as-flag">HOME</span>
          <span class="gen-pill online" id="hud-as-gen">GEN</span>
          <span>AZURE SPIRE</span>
        </div>
      </div>

      <div class="hud-panel hud-mode-bar" id="hud-mode-bar"></div>

      <div class="hud-panel hud-net-pill" id="hud-net-pill">
        <span class="net-ping" id="hud-net-ping">PING 0ms</span>
        <span class="net-sep">&bull;</span>
        <span class="net-room" id="hud-net-room">ROOM ----</span>
        <span class="net-nobots" id="hud-net-nobots">NO BOTS</span>
      </div>

      <div class="net-status-banner" id="hud-net-banner"></div>
      <div class="turret-link-banner" id="hud-turret-banner"></div>
      <div class="spectator-banner" id="hud-spectator-banner"></div>
      <div class="killcam-banner" id="hud-killcam-banner"></div>
      <div class="boundary-warning" id="hud-boundary">OUT OF BOUNDS &mdash; RETURNING TO VALLEY</div>
      <div class="banner-toast" id="hud-banner"></div>
      <div class="hud-tt-split" id="hud-tt-split"></div>
      <div class="hud-streak-banner" id="hud-streak-banner">
        <div class="streak-label" id="hud-streak-label"></div>
        <div class="streak-sub" id="hud-streak-sub"></div>
      </div>
      <div class="accolade-toast" id="hud-accolade">
        <div class="accolade-title" id="hud-accolade-title"></div>
        <div class="accolade-sub" id="hud-accolade-sub"></div>
      </div>
      <div class="terminal-prompt" id="hud-terminal-prompt"></div>
      <div class="respawn-banner" id="hud-respawn"></div>

      <div class="damage-arc-wrap" id="hud-damage-arc">
        <div class="damage-arc-chevron"></div>
      </div>
      <div class="crosshair" id="hud-crosshair" data-weapon="discus">
        <svg class="crosshair-svg" viewBox="-40 -40 80 80" aria-hidden="true">
          <g class="ch-ret ch-discus">
            <path d="M -18 -8 A 20 20 0 0 0 -18 8" /><path d="M 18 -8 A 20 20 0 0 1 18 8" />
            <line x1="-25" y1="0" x2="-15" y2="0" /><line x1="15" y1="0" x2="25" y2="0" />
            <circle cx="0" cy="0" r="2.1" class="ch-dot" />
          </g>
          <g class="ch-ret ch-chaingun">
            <line x1="0" y1="-15" x2="0" y2="-6" /><line x1="0" y1="6" x2="0" y2="15" />
            <line x1="-15" y1="0" x2="-6" y2="0" /><line x1="6" y1="0" x2="15" y2="0" />
            <circle cx="0" cy="0" r="1.8" class="ch-dot" />
          </g>
          <g class="ch-ret ch-grenade">
            <line x1="-14" y1="0" x2="-5" y2="0" /><line x1="5" y1="0" x2="14" y2="0" />
            <line x1="0" y1="5" x2="0" y2="28" />
            <line x1="-10" y1="11" x2="10" y2="11" /><line x1="-7" y1="19" x2="7" y2="19" /><line x1="-4" y1="26" x2="4" y2="26" />
            <circle cx="0" cy="0" r="2.0" class="ch-dot" />
          </g>
          <g class="ch-ret ch-laser">
            <line x1="-26" y1="0" x2="-4" y2="0" /><line x1="4" y1="0" x2="26" y2="0" />
            <line x1="0" y1="-22" x2="0" y2="-4" /><line x1="0" y1="4" x2="0" y2="22" />
            <circle cx="0" cy="0" r="1.5" class="ch-dot" />
          </g>
          <g class="ch-ret ch-mortar">
            <path d="M -22 -12 A 24 24 0 0 0 -22 12" /><path d="M 22 -12 A 24 24 0 0 1 22 12" />
            <line x1="0" y1="6" x2="0" y2="34" />
            <line x1="-13" y1="12" x2="13" y2="12" /><line x1="-9" y1="21" x2="9" y2="21" /><line x1="-5" y1="30" x2="5" y2="30" />
            <circle cx="0" cy="0" r="2.2" class="ch-dot" />
          </g>
          <g class="ch-ret ch-plasma">
            <polyline points="-17,-8 -11,0 -17,8" /><polyline points="17,-8 11,0 17,8" />
            <circle cx="0" cy="0" r="2.2" class="ch-dot" />
          </g>
          <g class="ch-ret ch-elf">
            <polyline points="-18,-10 -12,-3 -16,3 -10,10" /><polyline points="18,-10 12,-3 16,3 10,10" />
            <circle cx="0" cy="0" r="3.5" class="ch-ring" />
          </g>
          <g class="ch-ret ch-blaster">
            <polygon points="0,-13 13,0 0,13 -13,0" class="ch-ring" />
            <circle cx="0" cy="0" r="1.8" class="ch-dot" />
          </g>
          <g class="ch-ret ch-targeter">
            <polyline points="-22,-12 -22,-20 -14,-20" /><polyline points="22,-12 22,-20 14,-20" />
            <polyline points="-22,12 -22,20 -14,20" /><polyline points="22,12 22,20 14,20" />
            <circle cx="0" cy="0" r="2.0" class="ch-dot" />
          </g>
        </svg>
      </div>
      <div class="hitmarker" id="hud-hitmarker"></div>

      <div class="hud-feed" id="hud-feed"></div>

      <div class="hud-voice-speakers" id="hud-voice-speakers"></div>
      <div class="hud-panel hud-voice-local" id="hud-voice-local"></div>

      <div class="hud-panel hud-tactical-comm" id="hud-tactical-comm">
        <div class="tcomm-header">
          <span class="tcomm-speaker" id="tcomm-speaker">VALKYRIE</span>
          <span class="tcomm-role" id="tcomm-role">CAPPER</span>
          <div class="tcomm-wave" id="tcomm-wave">
            <span></span><span></span><span></span><span></span><span></span><span></span><span></span>
          </div>
        </div>
        <div class="tcomm-text" id="tcomm-text"></div>
      </div>

      <div class="hud-panel hud-comms" id="hud-comms">
        <div class="comms-title" id="hud-comms-title">TACTICAL RADIO [V]</div>
        <div id="hud-comms-body"></div>
      </div>

      <div class="hud-chat" id="hud-chat">
        <div class="hud-chat-list" id="hud-chat-list"></div>
        <div class="hud-chat-input-wrap" id="hud-chat-input-wrap">
          <span class="chat-scope-tag" id="hud-chat-scope-tag">ALL</span>
          <input id="hud-chat-input" class="hud-chat-input" type="text" maxlength="160" placeholder="Type message and press Enter..." autocomplete="off" />
        </div>
      </div>

      <div class="hud-bottom-left">
        <div class="hud-panel hud-minimap" id="hud-minimap">
          <canvas id="hud-minimap-canvas" width="136" height="136"></canvas>
          <div class="minimap-label" id="hud-minimap-label">RADAR 520m</div>
        </div>
        <div class="hud-panel hud-vitals">
          <div class="vitals-class-row">
            <span class="class-badge" id="hud-class-badge">MEDIUM // VANGUARD</span>
            <span class="cam-badge" id="badge-cam">1P</span>
          </div>
          <div class="bar-group">
            <div class="bar-label"><span>ARMOR</span><span id="hud-hp-val">120</span></div>
            <div class="bar-track"><div class="bar-fill health" id="hud-hp-fill" style="width:100%"></div></div>
          </div>
          <div class="bar-group">
            <div class="bar-label"><span>ENERGY</span><span id="hud-en-val">100</span></div>
            <div class="bar-track"><div class="bar-fill energy" id="hud-en-fill" style="width:100%"></div></div>
          </div>
          <div class="gear-row">
            <span class="gear-pill" id="hud-pack-row">[Q] SHIELD PACK</span>
            <span class="gear-pill" id="hud-belt-row">[G] FRAG x3</span>
          </div>
          <div class="gear-row gear-row-tactical">
            <span class="gear-pill" id="hud-kit-row">[H] KIT x1</span>
            <span class="gear-pill" id="hud-mine-row">[X] MINE x3</span>
            <span class="gear-pill" id="hud-beacon-row">[B] BCN x3</span>
          </div>
          <div class="bar-label vitals-key-hint" style="margin-top:2px;color:#8cbeb0;">
            <span id="hud-vitals-key-hint">[Z] Optic &bull; [O] Cmd &bull; [F] Pass &bull; [C] Cam &bull; [T] Chat</span>
            <span id="hud-mute">SFX ON</span>
          </div>
        </div>
      </div>

      <div class="hud-panel hud-speed">
        <div class="speed-primary"><span id="hud-speed-ms">0</span><span class="unit">m/s</span></div>
        <div class="speed-sub"><span id="hud-speed-kmh">0</span> km/h</div>
        <div class="state-badges">
          <span class="badge" id="badge-ski">SKI</span>
          <span class="badge" id="badge-jet">JET</span>
          <span class="badge" id="badge-air">AIR</span>
          <span class="badge" id="badge-flag" style="display:none">FLAG</span>
          <span class="badge" id="badge-ecm" style="display:none">ECM</span>
        </div>
      </div>

      <div class="hud-panel hud-outpost-pill" id="hud-outpost-pill"></div>
      <div class="hud-panel hud-missile-lock" id="hud-missile-lock" role="alert">⚠ MISSILE LOCK</div>

      <div class="hud-panel hud-vehicle" id="hud-vehicle">
        <div class="veh-header">
          <span class="veh-name" id="hud-veh-name">SHRIKE SCOUT</span>
          <span class="veh-seat" id="hud-veh-seat">PILOT</span>
        </div>
        <div class="veh-bars">
          <div class="bar-group">
            <div class="bar-label"><span>HULL</span><span id="hud-veh-hp-val">280</span></div>
            <div class="bar-track"><div class="bar-fill health" id="hud-veh-hp-fill" style="width:100%"></div></div>
          </div>
          <div class="bar-group">
            <div class="bar-label"><span>BOOST</span><span id="hud-veh-en-val">100</span></div>
            <div class="bar-track"><div class="bar-fill energy" id="hud-veh-en-fill" style="width:100%"></div></div>
          </div>
        </div>
        <div class="veh-footer">
          <div class="veh-seats" id="hud-veh-seats"></div>
          <div class="veh-hint" id="hud-veh-hint">[E] EJECT &bull; [SPACE] CLIMB &bull; [SHIFT] BOOST</div>
        </div>
      </div>

      <div class="hud-panel hud-vehicle-pad-menu" id="hud-vehicle-pad-menu">
        <div class="term-header">
          <span>VEHICLE PAD // AERIAL DROPSHIP FABRICATOR</span>
          <button type="button" class="mini-btn" id="vpad-close-btn">CLOSE [E]</button>
        </div>
        <div class="vpad-status" id="vpad-status">PAD ONLINE — READY</div>
        <div class="vpad-grid" id="vpad-grid"></div>
      </div>

      <div class="hud-panel hud-weapons" id="hud-weapons"></div>

      <div class="hud-panel hud-telemetry" id="hud-telemetry"></div>

      <div class="hud-panel hud-terminal-menu" id="hud-terminal-menu">
        <div class="term-hud-frame" aria-hidden="true"></div>
        <div class="term-scanline" aria-hidden="true"></div>
        <div class="term-header">
          <div class="term-header-left">
            <span class="term-uplink-led" aria-hidden="true"></span>
            <span class="term-title">ARMORY UPLINK // EXO-SUIT REQUISITION</span>
            <span class="term-status-badge staged" id="term-status-badge">STAGED</span>
          </div>
          <div class="term-header-right">
            <span class="term-key-hints">[1–5] HARDPOINT &bull; [ENTER] EQUIP &bull; [E] EXIT</span>
            <button type="button" class="mini-btn term-close-btn" id="term-close-btn">DISCONNECT [E]</button>
          </div>
        </div>
        <div class="term-cockpit">
          <div class="term-col-chassis">
            <div class="term-section-label">EXO-CHASSIS BAY</div>
            <div class="term-class-grid" id="term-class-grid"></div>
            <div class="term-chassis-holo">
              <div class="term-holo-stage" id="term-holo-stage"></div>
              <div class="term-telemetry-bars" id="term-telemetry-bars"></div>
              <div class="term-chassis-specs" id="term-chassis-specs"></div>
            </div>
          </div>
          <div class="term-col-loadout">
            <div class="term-section-label">QUICK-RIG PRESETS</div>
            <div class="term-fav-grid" id="term-fav-grid"></div>
            <div class="term-section-label">TACTICAL PACK MATRIX [Q]</div>
            <div class="term-pack-grid" id="term-pack-grid"></div>
            <div class="term-section-label">WEAPON HARDPOINTS [1–5] &amp; ORDNANCE ARMORY</div>
            <div class="term-weapons-grid" id="term-weapons-grid"></div>
          </div>
        </div>
        <div class="term-actions">
          <div class="term-staged-summary" id="term-staged-summary"></div>
          <button type="button" class="primary-btn term-apply-btn" id="term-apply-btn">EQUIP &amp; RESUPPLY [ENTER]</button>
        </div>
      </div>

      <div class="hud-panel hud-command-circuit" id="hud-command-circuit">
        <div class="cmd-header">
          <span>COMMAND CIRCUIT [O] // TACTICAL RADAR &amp; REMOTE TURRET LINK</span>
          <button type="button" class="mini-btn" id="cmd-close-btn">CLOSE [O]</button>
        </div>
        <div class="cmd-body">
          <div class="cmd-map-wrap">
            <canvas id="hud-cmd-canvas" width="420" height="420"></canvas>
            <div class="cmd-map-hint">CLICK MAP TO SET SQUAD WAYPOINT &bull; CLICK ALLIED TURRET TO PILOT</div>
          </div>
          <div class="cmd-sidebar">
            <div class="term-section-label">ACTIVE SQUAD ORDER</div>
            <div class="cmd-order-status" id="cmd-order-status">NONE (AUTONOMOUS)</div>
            <div class="term-section-label">QUICK SQUAD ORDERS</div>
            <div class="cmd-order-grid" id="cmd-order-grid"></div>
            <div class="term-section-label">ALLIED TURRET LINK</div>
            <div class="cmd-turret-list" id="cmd-turret-list"></div>
          </div>
        </div>
      </div>

      <div class="hud-panel scoreboard-overlay" id="hud-scoreboard">
        <div class="scoreboard-grid">
          <div class="sb-team crimson">
            <h3>CRIMSON TALON</h3>
            <div id="sb-ct-rows"></div>
          </div>
          <div class="sb-team azure">
            <h3>AZURE SPIRE</h3>
            <div id="sb-as-rows"></div>
          </div>
        </div>
      </div>
    `;

    this.lowHealthEl = this.root.querySelector('#hud-low-health') as HTMLElement;
    this.shieldBorderEl = this.root.querySelector('#hud-shield-border') as HTMLElement;
    this.visorEl = this.root.querySelector('#hud-visor') as HTMLElement;
    this.speedLinesEl = this.root.querySelector('#hud-speed-lines') as HTMLElement;
    this.windCanvas = this.root.querySelector('#hud-wind-streaks') as HTMLCanvasElement;
    this.windCtx = this.windCanvas.getContext('2d');
    this.topBarCtfEl = this.root.querySelector('#hud-top-bar-ctf') as HTMLElement;
    this.modeBarEl = this.root.querySelector('#hud-mode-bar') as HTMLElement;
    this.crosshairEl = this.root.querySelector('#hud-crosshair') as HTMLElement;
    this.spectatorBannerEl = this.root.querySelector('#hud-spectator-banner') as HTMLElement;
    this.killcamBannerEl = this.root.querySelector('#hud-killcam-banner') as HTMLElement;
    this.chatBoxEl = this.root.querySelector('#hud-chat') as HTMLElement;
    this.chatListEl = this.root.querySelector('#hud-chat-list') as HTMLElement;
    this.chatInputWrapEl = this.root.querySelector('#hud-chat-input-wrap') as HTMLElement;
    this.chatScopeTagEl = this.root.querySelector('#hud-chat-scope-tag') as HTMLElement;
    this.chatInputEl = this.root.querySelector('#hud-chat-input') as HTMLInputElement;
    this.vitalsKeyHintEl = this.root.querySelector('#hud-vitals-key-hint') as HTMLElement;

    this.chatInputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = this.chatInputEl.value;
        this.chatInputEl.value = '';
        this.callbacks.onSubmitChat?.(val);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.chatInputEl.value = '';
        this.callbacks.onCloseChat?.();
      }
    });
    this.scopeOverlayEl = this.root.querySelector('#hud-scope') as HTMLElement;
    this.scopeMagEl = this.root.querySelector('#scope-mag') as HTMLElement;
    this.scopeHdgEl = this.root.querySelector('#scope-hdg') as HTMLElement;
    this.scopeElvEl = this.root.querySelector('#scope-elv') as HTMLElement;
    this.scopeRangeEl = this.root.querySelector('#scope-range') as HTMLElement;
    this.scopeChargeLabelEl = this.root.querySelector('#scope-charge-label') as HTMLElement;
    this.scopeChargeFillEl = this.root.querySelector('#scope-charge-fill') as HTMLElement;
    this.accoladeEl = this.root.querySelector('#hud-accolade') as HTMLElement;
    this.accoladeTitleEl = this.root.querySelector('#hud-accolade-title') as HTMLElement;
    this.accoladeSubEl = this.root.querySelector('#hud-accolade-sub') as HTMLElement;
    this.leadCaretEl = this.root.querySelector('#hud-lead-caret') as HTMLElement;
    this.leadTickEl = this.root.querySelector('#hud-lead-tick') as HTMLElement;
    this.mortarArcEl = this.root.querySelector('#hud-mortar-arc') as HTMLElement;
    this.mortarArcLabelEl = this.root.querySelector('#hud-mortar-arc-label') as HTMLElement;
    this.turretBannerEl = this.root.querySelector('#hud-turret-banner') as HTMLElement;
    this.damageArcEl = this.root.querySelector('#hud-damage-arc') as HTMLElement;
    this.iffLayerEl = this.root.querySelector('#hud-iff') as HTMLElement;
    this.ctScoreEl = this.root.querySelector('#hud-ct-score') as HTMLElement;
    this.asScoreEl = this.root.querySelector('#hud-as-score') as HTMLElement;
    this.ctFlagEl = this.root.querySelector('#hud-ct-flag') as HTMLElement;
    this.asFlagEl = this.root.querySelector('#hud-as-flag') as HTMLElement;
    this.ctGenEl = this.root.querySelector('#hud-ct-gen') as HTMLElement;
    this.asGenEl = this.root.querySelector('#hud-as-gen') as HTMLElement;
    this.timerEl = this.root.querySelector('#hud-timer') as HTMLElement;
    this.netPillEl = this.root.querySelector('#hud-net-pill') as HTMLElement;
    this.netPingEl = this.root.querySelector('#hud-net-ping') as HTMLElement;
    this.netRoomEl = this.root.querySelector('#hud-net-room') as HTMLElement;
    this.netNoBotsEl = this.root.querySelector('#hud-net-nobots') as HTMLElement;
    this.netBannerEl = this.root.querySelector('#hud-net-banner') as HTMLElement;
    this.speedMsEl = this.root.querySelector('#hud-speed-ms') as HTMLElement;
    this.speedKmhEl = this.root.querySelector('#hud-speed-kmh') as HTMLElement;
    this.badgeSkiEl = this.root.querySelector('#badge-ski') as HTMLElement;
    this.badgeJetEl = this.root.querySelector('#badge-jet') as HTMLElement;
    this.badgeAirEl = this.root.querySelector('#badge-air') as HTMLElement;
    this.badgeFlagEl = this.root.querySelector('#badge-flag') as HTMLElement;
    this.badgeEcmEl = this.root.querySelector('#badge-ecm') as HTMLElement;
    this.vehicleHudEl = this.root.querySelector('#hud-vehicle') as HTMLElement;
    this.vehicleNameEl = this.root.querySelector('#hud-veh-name') as HTMLElement;
    this.vehicleSeatEl = this.root.querySelector('#hud-veh-seat') as HTMLElement;
    this.vehicleHpValEl = this.root.querySelector('#hud-veh-hp-val') as HTMLElement;
    this.vehicleHpFillEl = this.root.querySelector('#hud-veh-hp-fill') as HTMLElement;
    this.vehicleEnValEl = this.root.querySelector('#hud-veh-en-val') as HTMLElement;
    this.vehicleEnFillEl = this.root.querySelector('#hud-veh-en-fill') as HTMLElement;
    this.vehicleSeatsEl = this.root.querySelector('#hud-veh-seats') as HTMLElement;
    this.vehicleHintEl = this.root.querySelector('#hud-veh-hint') as HTMLElement;
    this.vehiclePadMenuEl = this.root.querySelector('#hud-vehicle-pad-menu') as HTMLElement;
    this.vehiclePadStatusEl = this.root.querySelector('#vpad-status') as HTMLElement;
    this.vehiclePadGridEl = this.root.querySelector('#vpad-grid') as HTMLElement;
    this.outpostPillEl = this.root.querySelector('#hud-outpost-pill') as HTMLElement;
    this.missileLockEl = this.root.querySelector('#hud-missile-lock') as HTMLElement;
    this.badgeCamEl = this.root.querySelector('#badge-cam') as HTMLElement;
    this.classBadgeEl = this.root.querySelector('#hud-class-badge') as HTMLElement;
    this.packRowEl = this.root.querySelector('#hud-pack-row') as HTMLElement;
    this.beltRowEl = this.root.querySelector('#hud-belt-row') as HTMLElement;
    this.kitRowEl = this.root.querySelector('#hud-kit-row') as HTMLElement;
    this.mineRowEl = this.root.querySelector('#hud-mine-row') as HTMLElement;
    this.beaconRowEl = this.root.querySelector('#hud-beacon-row') as HTMLElement;
    this.healthValEl = this.root.querySelector('#hud-hp-val') as HTMLElement;
    this.healthFillEl = this.root.querySelector('#hud-hp-fill') as HTMLElement;
    this.energyValEl = this.root.querySelector('#hud-en-val') as HTMLElement;
    this.energyFillEl = this.root.querySelector('#hud-en-fill') as HTMLElement;
    this.boundaryEl = this.root.querySelector('#hud-boundary') as HTMLElement;
    this.hitmarkerEl = this.root.querySelector('#hud-hitmarker') as HTMLElement;
    this.bannerEl = this.root.querySelector('#hud-banner') as HTMLElement;
    this.ttSplitEl = this.root.querySelector('#hud-tt-split') as HTMLElement;
    this.streakBannerEl = this.root.querySelector('#hud-streak-banner') as HTMLElement;
    this.streakLabelEl = this.root.querySelector('#hud-streak-label') as HTMLElement;
    this.streakSubEl = this.root.querySelector('#hud-streak-sub') as HTMLElement;
    this.feedEl = this.root.querySelector('#hud-feed') as HTMLElement;
    this.commsEl = this.root.querySelector('#hud-comms') as HTMLElement;
    this.commsTitleEl = this.root.querySelector('#hud-comms-title') as HTMLElement;
    this.commsBodyEl = this.root.querySelector('#hud-comms-body') as HTMLElement;
    this.voiceSpeakersEl = this.root.querySelector('#hud-voice-speakers') as HTMLElement;
    this.voiceLocalEl = this.root.querySelector('#hud-voice-local') as HTMLElement;
    this.tacticalCommEl = this.root.querySelector('#hud-tactical-comm') as HTMLElement;
    this.tacticalCommSpeakerEl = this.root.querySelector('#tcomm-speaker') as HTMLElement;
    this.tacticalCommRoleEl = this.root.querySelector('#tcomm-role') as HTMLElement;
    this.tacticalCommTextEl = this.root.querySelector('#tcomm-text') as HTMLElement;
    this.tacticalCommBars = Array.from(
      this.root.querySelectorAll('#tcomm-wave span')
    ) as HTMLElement[];
    this.scoreboardEl = this.root.querySelector('#hud-scoreboard') as HTMLElement;
    this.sbCtEl = this.root.querySelector('#sb-ct-rows') as HTMLElement;
    this.sbAsEl = this.root.querySelector('#sb-as-rows') as HTMLElement;
    this.respawnEl = this.root.querySelector('#hud-respawn') as HTMLElement;
    this.muteBadgeEl = this.root.querySelector('#hud-mute') as HTMLElement;
    this.telemetryEl = this.root.querySelector('#hud-telemetry') as HTMLElement;
    this.terminalPromptEl = this.root.querySelector('#hud-terminal-prompt') as HTMLElement;
    this.terminalMenuEl = this.root.querySelector('#hud-terminal-menu') as HTMLElement;
    this.termStatusBadgeEl = this.root.querySelector('#term-status-badge') as HTMLElement;
    this.termHoloStageEl = this.root.querySelector('#term-holo-stage') as HTMLElement;
    this.termTelemetryBarsEl = this.root.querySelector('#term-telemetry-bars') as HTMLElement;
    this.termChassisSpecsEl = this.root.querySelector('#term-chassis-specs') as HTMLElement;
    this.termWeaponsGridEl = this.root.querySelector('#term-weapons-grid') as HTMLElement;
    this.termFavGridEl = this.root.querySelector('#term-fav-grid') as HTMLElement;
    this.termStagedSummaryEl = this.root.querySelector('#term-staged-summary') as HTMLElement;
    this.commandCircuitEl = this.root.querySelector('#hud-command-circuit') as HTMLElement;
    this.cmdCanvas = this.root.querySelector('#hud-cmd-canvas') as HTMLCanvasElement;
    this.cmdCtx = this.cmdCanvas.getContext('2d');
    this.cmdTurretListEl = this.root.querySelector('#cmd-turret-list') as HTMLElement;
    this.cmdOrderStatusEl = this.root.querySelector('#cmd-order-status') as HTMLElement;
    this.minimapCanvas = this.root.querySelector('#hud-minimap-canvas') as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    this.minimapLabelEl = this.root.querySelector('#hud-minimap-label') as HTMLElement;

    // Build 5 dynamic weapon slots ([1]..[5] — Light 3, Medium 4, Heavy 5), clickable/tappable
    const weaponsEl = this.root.querySelector('#hud-weapons') as HTMLElement;
    for (let i = 0; i < 5; i++) {
      const row = document.createElement('div');
      row.className = 'weapon-slot';
      const labelSpan = document.createElement('span');
      const ammoSpan = document.createElement('span');
      ammoSpan.className = 'weapon-ammo';
      row.append(labelSpan, ammoSpan);
      weaponsEl.appendChild(row);
      const entry: { el: HTMLElement; labelEl: HTMLElement; ammoEl: HTMLElement; weaponId: WeaponId | null } = {
        el: row,
        labelEl: labelSpan,
        ammoEl: ammoSpan,
        weaponId: null,
      };
      row.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (entry.weaponId) {
          this.callbacks.onSelectWeapon?.(entry.weaponId);
        }
      });
      this.weaponSlotEls.push(entry);
    }

    this.terminalPromptEl.addEventListener('click', (e) => {
      e.stopPropagation();
      if (
        this.terminalPromptEl.classList.contains('powered') &&
        !this.terminalPromptEl.classList.contains('passive') &&
        !this.terminalPromptEl.classList.contains('repairing')
      ) {
        this.callbacks.onOpenTerminal?.();
      }
    });

    this.buildTerminalMenuDom();
    this.buildVehiclePadMenuDom();
    this.buildCommandCircuitDom();
    this.renderCommsMenu('');

    for (let i = 0; i < 16; i++) {
      const el = document.createElement('div');
      el.className = 'iff-marker';
      el.style.display = 'none';
      const label = document.createElement('span');
      label.className = 'iff-label';
      const chev = document.createElement('div');
      chev.className = 'iff-chevron';
      el.append(label, chev);
      this.iffLayerEl.appendChild(el);
      this.iffPool.push(el);
    }
  }

  private renderCommsMenu(branch: string): void {
    const frag = document.createDocumentFragment();
    const addRow = (key: string, label: string, onTrigger: () => void): void => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'comms-row';
      row.dataset.commAction = key;
      const kbd = document.createElement('kbd');
      kbd.textContent = key;
      row.append(kbd, document.createTextNode(` ${label}`));
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        onTrigger();
      });
      frag.appendChild(row);
    };

    const emitComm = (commKey: QuickCommKey): (() => void) => () => {
      this.callbacks.onSelectComm?.(commKey);
    };
    const openBranch = (b: '' | 'root' | 'G' | 'F' | 'A' | 'R'): (() => void) => () => {
      this.callbacks.onSelectVgsBranch?.(b);
    };

    if (branch === 'root') {
      this.commsTitleEl.textContent = 'VGS TREE [V][V]';
      addRow('G', 'Global (Scrap / Thanks)', openBranch('G'));
      addRow('F', 'Flag (Defend / Loose / Cover)', openBranch('F'));
      addRow('A', 'Attack (Base / Generator)', openBranch('A'));
      addRow('R', 'Repair (Generator)', openBranch('R'));
      addRow('✕', 'Close Radio', () => this.callbacks.onCloseComms?.());
    } else if (branch === 'G') {
      this.commsTitleEl.textContent = 'VGS > GLOBAL';
      addRow('S', 'Scrap!', emitComm('S'));
      addRow('T', 'Thanks—owe you one!', emitComm('T'));
      addRow('←', 'Back', openBranch('root'));
    } else if (branch === 'F') {
      this.commsTitleEl.textContent = 'VGS > FLAG';
      addRow('D', 'Defend our flag!', emitComm('D'));
      addRow('F', 'Flag is loose—grab it!', emitComm('F'));
      addRow('C', 'I have the flag—cover me!', emitComm('C'));
      addRow('E', 'Cover our flag carrier!', emitComm('E'));
      addRow('←', 'Back', openBranch('root'));
    } else if (branch === 'A') {
      this.commsTitleEl.textContent = 'VGS > ATTACK';
      addRow('A', 'Attack their base!', emitComm('A'));
      addRow('G', 'Attack their generator!', emitComm('R'));
      addRow('←', 'Back', openBranch('root'));
    } else if (branch === 'R') {
      this.commsTitleEl.textContent = 'VGS > REPAIR';
      addRow('G', 'Repair our generator!', emitComm('G'));
      addRow('H', 'Need cover, coming in hot!', emitComm('H'));
      addRow('←', 'Back', openBranch('root'));
    } else {
      this.commsTitleEl.textContent = 'TACTICAL RADIO [V]';
      addRow('S', 'Scrap!', emitComm('S'));
      addRow('C', 'I have the flag—cover me!', emitComm('C'));
      addRow('D', 'Defend our flag!', emitComm('D'));
      addRow('G', 'Repair our generator!', emitComm('G'));
      addRow('A', 'Attack their base!', emitComm('A'));
      addRow('R', 'Attack their generator!', emitComm('R'));
      addRow('F', 'Flag is loose—grab it!', emitComm('F'));
      addRow('E', 'Cover our flag carrier!', emitComm('E'));
      addRow('T', 'Thanks—owe you one!', emitComm('T'));
      addRow('H', 'Need cover, coming in hot!', emitComm('H'));
      addRow('V', 'VGS Multi-Level Tree...', openBranch('root'));
      addRow('✕', 'Close Radio', () => this.callbacks.onCloseComms?.());
    }
    this.commsBodyEl.replaceChildren(frag);
  }

  /** Focuses weapon hardpoint 0..4 while Armory Terminal is open (keyboard [1]-[5]). */
  selectTerminalHardpoint(slotIndex: number): boolean {
    const maxSlots = ARMOR_CLASSES[this.selectedMenuClass].maxWeaponSlots;
    if (slotIndex < 0 || slotIndex >= maxSlots) return false;
    this.selectedMenuHardpoint = slotIndex;
    this.callbacks.onTerminalUiTick?.();
    this.refreshTerminalMenuDom();
    return true;
  }

  /** Commits staged Armory loadout immediately (keyboard [Enter] or Equip CTA). */
  applyTerminalLoadout(): void {
    const sanitized = sanitizeLoadoutWeapons(this.selectedMenuClass, this.selectedMenuWeapons, this.selectedMenuPack);
    this.selectedMenuWeapons = [...sanitized];
    this.activeLoadoutClass = this.selectedMenuClass;
    this.activeLoadoutPack = this.selectedMenuPack;
    this.activeLoadoutWeapons = [...sanitized];
    this.refreshTerminalMenuDom();
    this.callbacks.onSelectLoadout?.(this.selectedMenuClass, this.selectedMenuPack, sanitized);
  }

  private isTerminalLoadoutModified(): boolean {
    if (this.selectedMenuClass !== this.activeLoadoutClass) return true;
    if (this.selectedMenuPack !== this.activeLoadoutPack) return true;
    if (this.selectedMenuWeapons.length !== this.activeLoadoutWeapons.length) return true;
    for (let i = 0; i < this.selectedMenuWeapons.length; i++) {
      if (this.selectedMenuWeapons[i] !== this.activeLoadoutWeapons[i]) return true;
    }
    return false;
  }

  private refreshTerminalMenuDom(): void {
    const classGrid = this.root.querySelector('#term-class-grid') as HTMLElement;
    const packGrid = this.root.querySelector('#term-pack-grid') as HTMLElement;
    classGrid.querySelectorAll<HTMLElement>('.term-card').forEach((card) => {
      card.classList.toggle('selected', card.dataset.classId === this.selectedMenuClass);
    });
    packGrid.querySelectorAll<HTMLElement>('.term-pack-btn').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.packId === this.selectedMenuPack);
    });

    const cls = ARMOR_CLASSES[this.selectedMenuClass];
    this.selectedMenuWeapons = sanitizeLoadoutWeapons(this.selectedMenuClass, this.selectedMenuWeapons, this.selectedMenuPack);
    if (this.selectedMenuHardpoint >= cls.maxWeaponSlots) {
      this.selectedMenuHardpoint = 0;
    }

    // Header STAGED vs MODIFIED badge
    const modified = this.isTerminalLoadoutModified();
    this.termStatusBadgeEl.textContent = modified ? 'MODIFIED' : 'STAGED';
    this.termStatusBadgeEl.className = modified
      ? 'term-status-badge modified'
      : 'term-status-badge staged';

    // Left column: Holographic Exo-Trooper Silhouette
    const holoFrag = document.createDocumentFragment();
    const holoHeader = document.createElement('div');
    holoHeader.className = 'term-holo-caption';
    holoHeader.textContent = `${cls.name.toUpperCase()} // ${getClassShortTag(this.selectedMenuClass)} CHASSIS`;
    const holoScan = document.createElement('div');
    holoScan.className = 'term-holo-sweep';
    holoScan.setAttribute('aria-hidden', 'true');
    holoFrag.append(holoHeader, createChassisSilhouetteSvg(this.selectedMenuClass), holoScan);
    this.termHoloStageEl.replaceChildren(holoFrag);

    // Left column: 4 Segmented Telemetry Performance Bars (10 crisp segments each)
    const barsFrag = document.createDocumentFragment();
    const metrics: Array<{ label: string; value: number; max: number; readout: string; accent: string }> = [
      { label: 'ARMOR HP', value: cls.maxHealth, max: 195, readout: `${cls.maxHealth}`, accent: 'emerald' },
      { label: 'ENERGY', value: cls.maxEnergy, max: 120, readout: `${cls.maxEnergy} EN`, accent: 'cyan' },
      { label: 'JET THRUST', value: cls.jetThrust, max: 26.5, readout: `${cls.jetThrust.toFixed(1)} m/s²`, accent: 'amber' },
      { label: 'JET FWD CAP', value: cls.jetForwardSpeed, max: 22, readout: `${cls.jetForwardSpeed} m/s`, accent: 'cyan' },
    ];
    for (let m = 0; m < metrics.length; m++) {
      const met = metrics[m];
      const row = document.createElement('div');
      row.className = `term-stat-row accent-${met.accent}`;
      const head = document.createElement('div');
      head.className = 'term-stat-head';
      const lbl = document.createElement('span');
      lbl.className = 'term-stat-label';
      lbl.textContent = met.label;
      const val = document.createElement('span');
      val.className = 'term-stat-val';
      val.textContent = met.readout;
      head.append(lbl, val);

      const segTrack = document.createElement('div');
      segTrack.className = 'term-stat-segments';
      const filled = Math.max(1, Math.min(10, Math.round((met.value / met.max) * 10)));
      for (let s = 0; s < 10; s++) {
        const seg = document.createElement('span');
        seg.className = s < filled ? 'term-seg filled' : 'term-seg';
        segTrack.appendChild(seg);
      }
      row.append(head, segTrack);
      barsFrag.appendChild(row);
    }
    this.termTelemetryBarsEl.replaceChildren(barsFrag);

    // Left column: Integrated Chassis Kit Specs
    const specsFrag = document.createDocumentFragment();
    const specRows: Array<[string, string]> = [
      ['BELT ORDNANCE', `${BELT_GRENADES[cls.beltGrenade].name.toUpperCase()} x${cls.maxBeltGrenades}`],
      ['HARDPOINTS', `${cls.maxWeaponSlots} SLOTS`],
      ['ACTIVE PACK SPEC', PACK_TACTICAL_META[this.selectedMenuPack].spec],
    ];
    for (let i = 0; i < specRows.length; i++) {
      const item = document.createElement('div');
      item.className = 'term-spec-row';
      const k = document.createElement('span');
      k.className = 'term-spec-key';
      k.textContent = specRows[i][0];
      const v = document.createElement('span');
      v.className = 'term-spec-val';
      v.textContent = specRows[i][1];
      item.append(k, v);
      specsFrag.appendChild(item);
    }
    this.termChassisSpecsEl.replaceChildren(specsFrag);

    // Right column: Weapon Hardpoint Rack ([1]-[5]) + Ordnance Armory Matrix (ZERO <select>!)
    const wFrag = document.createDocumentFragment();
    const rack = document.createElement('div');
    rack.className = `term-hardpoint-rack slots-${cls.maxWeaponSlots}`;
    for (let slotIdx = 0; slotIdx < cls.maxWeaponSlots; slotIdx++) {
      const wid = this.selectedMenuWeapons[slotIdx];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className =
        slotIdx === this.selectedMenuHardpoint
          ? 'term-hardpoint-btn active-slot'
          : 'term-hardpoint-btn';
      btn.dataset.slotIdx = String(slotIdx);

      const topRow = document.createElement('div');
      topRow.className = 'term-hp-top';
      const keyBadge = document.createElement('span');
      keyBadge.className = 'term-hp-idx';
      keyBadge.textContent = `[${slotIdx + 1}]`;
      const slotTag = document.createElement('span');
      slotTag.className = 'term-hp-tag';
      slotTag.textContent = slotIdx === this.selectedMenuHardpoint ? 'ACTIVE' : 'RACKED';
      topRow.append(keyBadge, slotTag);

      const wName = document.createElement('div');
      wName.className = 'term-hp-name';
      wName.textContent = WEAPONS[wid].name.toUpperCase();

      btn.append(topRow, createWeaponSilhouetteSvg(wid), wName);
      btn.addEventListener('click', () => {
        this.selectedMenuHardpoint = slotIdx;
        this.callbacks.onTerminalUiTick?.();
        this.refreshTerminalMenuDom();
      });
      rack.appendChild(btn);
    }
    wFrag.appendChild(rack);

    const matrix = document.createElement('div');
    matrix.className = 'term-armory-matrix';
    for (let j = 0; j < cls.allowedWeapons.length; j++) {
      const wid = cls.allowedWeapons[j];
      const allowedByPack = isWeaponAllowedForLoadout(
        this.selectedMenuClass,
        wid,
        this.selectedMenuPack
      );
      const equippedSlot = this.selectedMenuWeapons.indexOf(wid);
      const isFocusedSlot = equippedSlot === this.selectedMenuHardpoint;
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.disabled = !allowedByPack;
      tile.className = !allowedByPack
        ? 'term-ordnance-btn locked-pack'
        : isFocusedSlot
          ? 'term-ordnance-btn equipped focused-equipped'
          : equippedSlot >= 0
            ? 'term-ordnance-btn equipped'
            : 'term-ordnance-btn';
      tile.dataset.weaponId = wid;

      const head = document.createElement('div');
      head.className = 'term-ord-head';
      const nm = document.createElement('span');
      nm.className = 'term-ord-name';
      nm.textContent = WEAPONS[wid].name.toUpperCase();
      head.appendChild(nm);
      if (!allowedByPack) {
        const badge = document.createElement('span');
        badge.className = 'term-ord-slot-badge locked-pack-badge';
        badge.textContent = 'REQ EN PACK';
        head.appendChild(badge);
      } else if (equippedSlot >= 0) {
        const badge = document.createElement('span');
        badge.className = 'term-ord-slot-badge';
        badge.textContent = `[${equippedSlot + 1}]`;
        head.appendChild(badge);
      }

      const meta = document.createElement('div');
      meta.className = 'term-ord-meta';
      meta.textContent = getWeaponOrdnanceTag(wid);

      tile.append(head, createWeaponSilhouetteSvg(wid), meta);
      tile.addEventListener('click', () => {
        if (!allowedByPack) return;
        const slotIdx = this.selectedMenuHardpoint;
        const prev = this.selectedMenuWeapons[slotIdx];
        const existingIdx = this.selectedMenuWeapons.indexOf(wid);
        if (existingIdx !== -1 && existingIdx !== slotIdx) {
          this.selectedMenuWeapons[existingIdx] = prev;
        }
        this.selectedMenuWeapons[slotIdx] = wid;
        this.callbacks.onTerminalUiTick?.();
        this.refreshTerminalMenuDom();
      });
      matrix.appendChild(tile);
    }
    wFrag.appendChild(matrix);
    this.termWeaponsGridEl.replaceChildren(wFrag);

    // Right column: 5 Quick-Rig Preset slots (RIG 01 - RIG 05)
    const fFrag = document.createDocumentFragment();
    for (let i = 0; i < 5; i++) {
      const fav = this.favorites[i];
      const matchesCurrent =
        fav != null &&
        fav.armorClass === this.selectedMenuClass &&
        fav.pack === this.selectedMenuPack &&
        fav.weapons.length === this.selectedMenuWeapons.length &&
        fav.weapons.every((w, idx) => w === this.selectedMenuWeapons[idx]);

      const cell = document.createElement('div');
      cell.className = 'term-fav-cell';
      const loadBtn = document.createElement('button');
      loadBtn.type = 'button';
      loadBtn.className = matchesCurrent
        ? 'term-fav-load saved active'
        : fav
          ? 'term-fav-load saved'
          : 'term-fav-load';
      const rigId = document.createElement('span');
      rigId.className = 'term-fav-key';
      rigId.textContent = `F${i + 1}`;
      const rigText = document.createElement('span');
      rigText.className = 'term-fav-label';
      rigText.textContent = fav
        ? `${getClassShortTag(fav.armorClass)}/${PACK_TACTICAL_META[fav.pack].tag}`
        : `RIG 0${i + 1}`;
      loadBtn.append(rigId, rigText);
      loadBtn.addEventListener('click', () => {
        const saved = this.favorites[i];
        if (!saved) return;
        this.selectedMenuClass = saved.armorClass;
        this.selectedMenuPack = saved.pack;
        this.selectedMenuWeapons = [...saved.weapons];
        this.selectedMenuHardpoint = 0;
        this.callbacks.onTerminalUiTick?.();
        this.applyTerminalLoadout();
      });

      const saveBtn = document.createElement('button');
      saveBtn.type = 'button';
      saveBtn.className = 'term-fav-save';
      saveBtn.textContent = 'SAVE';
      saveBtn.addEventListener('click', () => {
        this.favorites[i] = {
          armorClass: this.selectedMenuClass,
          pack: this.selectedMenuPack,
          weapons: sanitizeLoadoutWeapons(this.selectedMenuClass, this.selectedMenuWeapons, this.selectedMenuPack),
        };
        saveFavorites(this.favorites);
        this.callbacks.onTerminalUiTick?.();
        this.refreshTerminalMenuDom();
      });

      cell.append(loadBtn, saveBtn);
      fFrag.appendChild(cell);
    }
    this.termFavGridEl.replaceChildren(fFrag);

    // Bottom Command Footer live summary
    const wpnNames = this.selectedMenuWeapons.map((w) => WEAPONS[w].name.toUpperCase()).join(' · ');
    this.termStagedSummaryEl.textContent =
      `${cls.name.toUpperCase()} • ${PACKS[this.selectedMenuPack].name.toUpperCase()} • ${wpnNames}`;
  }

  private buildTerminalMenuDom(): void {
    const classGrid = this.root.querySelector('#term-class-grid') as HTMLElement;
    const packGrid = this.root.querySelector('#term-pack-grid') as HTMLElement;
    const applyBtn = this.root.querySelector('#term-apply-btn') as HTMLButtonElement;
    const closeBtn = this.root.querySelector('#term-close-btn') as HTMLButtonElement;

    for (const cid of ARMOR_CLASS_ORDER) {
      const cfg = ARMOR_CLASSES[cid];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'term-card';
      card.dataset.classId = cid;
      const top = document.createElement('div');
      top.className = 'term-card-top';
      const title = document.createElement('span');
      title.className = 'term-card-title';
      title.textContent = `${cfg.name.toUpperCase()} // ${getClassShortTag(cid)}`;
      const slotsTag = document.createElement('span');
      slotsTag.className = 'term-card-slots';
      slotsTag.textContent = `${cfg.maxWeaponSlots} WPN`;
      top.append(title, slotsTag);
      const stats = document.createElement('div');
      stats.className = 'term-card-stats';
      stats.textContent = `${cfg.maxHealth} HP • ${cfg.jetThrust.toFixed(1)} JET`;
      card.append(top, stats);
      card.addEventListener('click', () => {
        this.selectedMenuClass = cid;
        this.selectedMenuPack = cfg.defaultPack;
        this.selectedMenuWeapons = sanitizeLoadoutWeapons(cid, cfg.defaultWeapons, cfg.defaultPack);
        this.selectedMenuHardpoint = 0;
        this.callbacks.onTerminalUiTick?.();
        this.refreshTerminalMenuDom();
      });
      classGrid.appendChild(card);
    }

    for (const pid of PACK_ORDER) {
      const pcfg = PACKS[pid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = pcfg.isDeployable ? 'term-pack-btn deployable' : 'term-pack-btn';
      btn.dataset.packId = pid;

      const iconWrap = document.createElement('span');
      iconWrap.className = 'term-pack-icon';
      iconWrap.appendChild(createPackGlyphSvg(pid));

      const textWrap = document.createElement('span');
      textWrap.className = 'term-pack-copy';
      const nm = document.createElement('span');
      nm.className = 'term-pack-name';
      nm.textContent = pcfg.name.toUpperCase();
      const role = document.createElement('span');
      role.className = 'term-pack-role';
      role.textContent = PACK_TACTICAL_META[pid].tag;
      textWrap.append(nm, role);

      btn.append(iconWrap, textWrap);
      btn.addEventListener('click', () => {
        this.selectedMenuPack = pid;
        this.selectedMenuWeapons = sanitizeLoadoutWeapons(
          this.selectedMenuClass,
          this.selectedMenuWeapons,
          this.selectedMenuPack
        );
        this.callbacks.onTerminalUiTick?.();
        this.refreshTerminalMenuDom();
      });
      packGrid.appendChild(btn);
    }

    applyBtn.addEventListener('click', () => {
      this.applyTerminalLoadout();
    });
    closeBtn.addEventListener('click', () => {
      this.callbacks.onCloseTerminal?.();
    });
    this.refreshTerminalMenuDom();
  }


  private buildVehiclePadMenuDom(): void {
    const closeBtn = this.root.querySelector('#vpad-close-btn') as HTMLButtonElement | null;
    closeBtn?.addEventListener('click', () => {
      this.callbacks.onCloseVehiclePad?.();
    });
    this.vehiclePadGridEl.textContent = '';
    for (let i = 0; i < VEHICLE_KIND_ORDER.length; i++) {
      const kind = VEHICLE_KIND_ORDER[i];
      const cfg = VEHICLE_CONFIGS[kind];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'vpad-card';
      card.dataset.vehicleKind = kind;

      const hdr = document.createElement('div');
      hdr.className = 'vpad-card-title';
      hdr.textContent = `[${i + 1}] ${cfg.name.toUpperCase()}`;
      card.appendChild(hdr);

      const meta = document.createElement('div');
      meta.className = 'vpad-card-meta';
      const wepLabel =
        cfg.weaponKind === 'scout_laser'
          ? 'Twin Pulse Laser'
          : cfg.weaponKind === 'lpc_plasma'
            ? 'Twin Plasma'
            : 'Chin Heavy Mortar';
      meta.textContent = `${cfg.maxSeats} SEAT${cfg.maxSeats === 1 ? '' : 'S'} • ${cfg.maxHealth} HP • ${cfg.maxSpeed} m/s • ${wepLabel}`;
      card.appendChild(meta);

      const req = document.createElement('div');
      req.className = 'vpad-card-req';
      req.dataset.vpadReq = kind;
      req.textContent = `PILOT: ${cfg.allowedPilotArmor.map((a) => a.toUpperCase()).join(' / ')}`;
      card.appendChild(req);

      card.addEventListener('click', () => {
        this.callbacks.onSpawnVehicle?.(kind);
      });
      this.vehiclePadGridEl.appendChild(card);
    }
  }

  private buildCommandCircuitDom(): void {
    const closeBtn = this.root.querySelector('#cmd-close-btn') as HTMLButtonElement;
    closeBtn.addEventListener('click', () => {
      this.callbacks.onCloseCommandCircuit?.();
    });

    const orderGrid = this.root.querySelector('#cmd-order-grid') as HTMLElement;
    const orders: Array<{ kind: TeamOrderKind | null; label: string }> = [
      { kind: 'defend_flag', label: 'DEFEND FLAG' },
      { kind: 'repair_gen', label: 'REPAIR GEN' },
      { kind: 'attack_base', label: 'ATTACK BASE' },
      { kind: 'attack_gen', label: 'ATTACK GEN' },
      { kind: 'retrieve_flag', label: 'RETRIEVE FLAG' },
      { kind: null, label: 'CLEAR ORDER' },
    ];
    for (const o of orders) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-order-btn';
      btn.textContent = o.label;
      btn.addEventListener('click', () => {
        this.callbacks.onIssueTeamOrder?.(o.kind, null);
      });
      orderGrid.appendChild(btn);
    }

    // Clicking the Command Circuit tactical map either pilots an allied turret or sets a Squad Waypoint
    this.cmdCanvas.addEventListener('click', (e) => {
      const snap = this.lastCmdSnapshot;
      if (!snap || !snap.open) return;
      const rect = this.cmdCanvas.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / Math.max(1, rect.width)) * this.cmdCanvas.width;
      const py = ((e.clientY - rect.top) / Math.max(1, rect.height)) * this.cmdCanvas.height;
      const worldSpan = 1080; // -540..+540
      const wx = (px / this.cmdCanvas.width - 0.5) * worldSpan;
      const wz = (py / this.cmdCanvas.height - 0.5) * worldSpan;

      // Check if user clicked near a controllable allied turret
      for (let i = 0; i < snap.turrets.length; i++) {
        const t = snap.turrets[i];
        if (!t.online) continue;
        if (Math.hypot(t.pos.x - wx, t.pos.z - wz) < 34) {
          this.callbacks.onControlTurret?.(snap.controlledTurretId === t.id ? null : t.id);
          return;
        }
      }

      this.callbacks.onIssueTeamOrder?.('waypoint', { x: wx, y: 18, z: wz });
    });
  }

  private renderCommandCircuit(cmd: CommandCircuitSnapshot): void {
    this.lastCmdSnapshot = cmd;
    const ctx = this.cmdCtx;
    if (ctx) {
      const W = this.cmdCanvas.width;
      const H = this.cmdCanvas.height;
      const worldSpan = 1080;
      const toCanvas = (x: number, z: number): [number, number] => [
        (x / worldSpan + 0.5) * W,
        (z / worldSpan + 0.5) * H,
      ];

      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = '#07131a';
      ctx.fillRect(0, 0, W, H);

      // Subtle tactical grid + valley midline + elevation rings
      ctx.strokeStyle = 'rgba(82, 229, 255, 0.12)';
      ctx.lineWidth = 1;
      for (let g = 1; g < 6; g++) {
        const pos = (g / 6) * W;
        ctx.beginPath();
        ctx.moveTo(pos, 0);
        ctx.lineTo(pos, H);
        ctx.moveTo(0, pos);
        ctx.lineTo(W, pos);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(130, 210, 225, 0.22)';
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(0, H * 0.5);
      ctx.lineTo(W, H * 0.5);
      ctx.stroke();
      ctx.setLineDash([]);

      // Pulse sensor 140m bubbles
      const bubbleR = (140 / worldSpan) * W;
      for (let i = 0; i < cmd.sensorBubbles.length; i++) {
        const sb = cmd.sensorBubbles[i];
        const [bx, by] = toCanvas(sb.x, sb.z);
        ctx.fillStyle = 'rgba(69, 255, 154, 0.08)';
        ctx.strokeStyle = 'rgba(69, 255, 154, 0.42)';
        ctx.beginPath();
        ctx.arc(bx, by, bubbleR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Draw blips
      for (let i = 0; i < cmd.blips.length; i++) {
        const b = cmd.blips[i];
        const [sx, sy] = toCanvas(b.x, b.z);
        if (b.kind === 'ally') {
          ctx.fillStyle = '#45ff9a';
          ctx.beginPath();
          ctx.arc(sx, sy, 4, 0, Math.PI * 2);
          ctx.fill();
        } else if (b.kind === 'enemy') {
          ctx.fillStyle = '#ff4d5e';
          ctx.beginPath();
          ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (b.kind === 'flag_crimson' || b.kind === 'flag_azure' || b.kind === 'flag_rabbit') {
          ctx.fillStyle = b.kind === 'flag_rabbit' ? '#ffd24c' : b.kind === 'flag_crimson' ? '#ff6470' : '#52e5ff';
          ctx.fillRect(sx - 5, sy - 5, 10, 10);
        } else if (b.kind === 'gen_crimson' || b.kind === 'gen_azure') {
          ctx.strokeStyle = b.online ? '#ffdf6b' : '#ff3c4e';
          ctx.lineWidth = 2;
          ctx.strokeRect(sx - 6, sy - 6, 12, 12);
        } else if (b.kind === 'turret_crimson' || b.kind === 'turret_azure' || b.kind === 'deploy_turret') {
          ctx.fillStyle = b.online ? '#ffd24c' : '#555b66';
          ctx.beginPath();
          ctx.moveTo(sx, sy - 5);
          ctx.lineTo(sx + 5, sy + 4);
          ctx.lineTo(sx - 5, sy + 4);
          ctx.closePath();
          ctx.fill();
        } else if (b.kind === 'deploy_inv' || b.kind === 'terminal') {
          ctx.fillStyle = b.online ? '#52ffb8' : '#803038';
          ctx.fillRect(sx - 3.5, sy - 3.5, 7, 7);
        } else if (b.kind === 'deploy_sensor') {
          ctx.strokeStyle = '#52e5ff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
          ctx.stroke();
        } else if (b.kind === 'beacon') {
          ctx.fillStyle = '#d482ff';
          ctx.beginPath();
          ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        } else if (b.kind === 'painted') {
          ctx.strokeStyle = '#ffaa38';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(sx, sy, 7, 0, Math.PI * 2);
          ctx.stroke();
        } else if (b.kind === 'waypoint') {
          ctx.strokeStyle = '#45ff9a';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(sx - 7, sy);
          ctx.lineTo(sx + 7, sy);
          ctx.moveTo(sx, sy - 7);
          ctx.lineTo(sx, sy + 7);
          ctx.stroke();
        }
      }

      // Draw local player arrow
      const [px, py] = toCanvas(cmd.playerPos.x, cmd.playerPos.z);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-cmd.playerYaw);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(0, -7);
      ctx.lineTo(5, 5);
      ctx.lineTo(0, 2);
      ctx.lineTo(-5, 5);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // Active Order label
    if (cmd.activeOrder) {
      const wpTxt = cmd.activeOrder.waypoint
        ? ` (${Math.round(cmd.activeOrder.waypoint.x)}, ${Math.round(cmd.activeOrder.waypoint.z)})`
        : '';
      this.setText(this.cmdOrderStatusEl, `${cmd.activeOrder.kind.replace('_', ' ').toUpperCase()}${wpTxt}`);
    } else {
      this.setText(this.cmdOrderStatusEl, 'NONE (AUTONOMOUS)');
    }

    // Rebuild turret list only when signature changes
    const sig = cmd.turrets
      .map((t) => `${t.id}:${t.online ? 1 : 0}:${t.hpPct}:${t.pilotedBy ?? ''}:${cmd.controlledTurretId === t.id ? 1 : 0}`)
      .join('|');
    if (sig !== this.lastCmdTurretSig) {
      this.lastCmdTurretSig = sig;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < cmd.turrets.length; i++) {
        const t = cmd.turrets[i];
        const row = document.createElement('div');
        row.className = 'cmd-turret-row';
        const info = document.createElement('div');
        info.className = 'cmd-turret-info';
        const statusTxt = t.pilotedBy
          ? 'PILOTED'
          : t.online
            ? `ONLINE ${t.hpPct}%`
            : 'OFFLINE';
        info.textContent = `${t.label} — ${statusTxt}`;

        const btn = document.createElement('button');
        btn.type = 'button';
        const isMine = cmd.controlledTurretId === t.id;
        btn.className = isMine ? 'mini-btn active' : 'mini-btn';
        btn.disabled = !isMine && (!t.online || Boolean(t.pilotedBy));
        btn.textContent = isMine ? 'EXIT LINK' : 'CONTROL';
        btn.addEventListener('click', () => {
          this.callbacks.onControlTurret?.(isMine ? null : t.id);
        });
        row.append(info, btn);
        frag.appendChild(row);
      }
      this.cmdTurretListEl.replaceChildren(frag);
    }
  }

  private renderMinimap(mm: MinimapSnapshot): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const W = this.minimapCanvas.width;
    const H = this.minimapCanvas.height;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const scale = (W * 0.45) / 560;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(6, 16, 22, 0.84)';
    ctx.beginPath();
    ctx.arc(cx, cy, W * 0.48, 0, Math.PI * 2);
    ctx.fill();

    const rangePx = Math.min(W * 0.46, mm.radarRange * scale);
    ctx.strokeStyle = mm.radarOnline ? 'rgba(69, 255, 154, 0.35)' : 'rgba(255, 92, 92, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, rangePx, 0, Math.PI * 2);
    ctx.stroke();

    const cosY = Math.cos(mm.playerYaw);
    const sinY = Math.sin(mm.playerYaw);

    for (let i = 0; i < mm.blips.length; i++) {
      const b = mm.blips[i];
      const dx = b.x - mm.playerX;
      const dz = b.z - mm.playerZ;
      const right = dx * cosY - dz * sinY;
      const fwd = -dx * sinY - dz * cosY;
      let sx = cx + right * scale;
      let sy = cy - fwd * scale;
      const rFromC = Math.hypot(sx - cx, sy - cy);
      const maxR = W * 0.45;
      if (rFromC > maxR) {
        sx = cx + ((sx - cx) / rFromC) * maxR;
        sy = cy + ((sy - cy) / rFromC) * maxR;
      }

      if (b.kind === 'ally') {
        ctx.fillStyle = '#45ff9a';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.kind === 'enemy') {
        ctx.fillStyle = '#ff4d5e';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.8, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.kind === 'flag_crimson' || b.kind === 'flag_azure' || b.kind === 'flag_rabbit') {
        ctx.fillStyle = b.kind === 'flag_rabbit' ? '#ffd24c' : b.kind === 'flag_crimson' ? '#ff6470' : '#52e5ff';
        ctx.fillRect(sx - 3, sy - 3, 6, 6);
      } else if (b.kind === 'gen_crimson' || b.kind === 'gen_azure') {
        ctx.strokeStyle = b.online ? '#ffdf6b' : '#ff3c4e';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx - 3.5, sy - 3.5, 7, 7);
      } else if (b.kind === 'terminal' || b.kind === 'deploy_inv') {
        ctx.fillStyle = b.online ? '#52ffb8' : '#803038';
        ctx.fillRect(sx - 2, sy - 2, 4, 4);
      } else if (b.kind === 'deploy_turret') {
        ctx.fillStyle = '#ffd24c';
        ctx.fillRect(sx - 2, sy - 2, 4, 4);
      } else if (b.kind === 'deploy_sensor') {
        ctx.strokeStyle = '#52e5ff';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(sx, sy, 2.8, 0, Math.PI * 2);
        ctx.stroke();
      } else if (b.kind === 'beacon') {
        ctx.fillStyle = '#d482ff';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      } else if (b.kind === 'painted' || b.kind === 'waypoint') {
        ctx.strokeStyle = b.kind === 'painted' ? '#ffaa38' : '#45ff9a';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
        ctx.stroke();
      } else if (b.kind === 'vehicle_crimson' || b.kind === 'vehicle_azure' || b.kind === 'vehicle_neutral') {
        ctx.fillStyle = b.kind === 'vehicle_crimson' ? '#ff5a6e' : b.kind === 'vehicle_azure' ? '#4ad4ff' : '#dbe7f0';
        ctx.beginPath();
        ctx.moveTo(sx, sy - 4.2);
        ctx.lineTo(sx + 3.6, sy + 1.2);
        ctx.lineTo(sx, sy + 3.6);
        ctx.lineTo(sx - 3.6, sy + 1.2);
        ctx.closePath();
        ctx.fill();
      } else if (b.kind === 'vehicle_pad') {
        ctx.strokeStyle = b.online ? '#52e5ff' : '#803038';
        ctx.lineWidth = 1.2;
        ctx.strokeRect(sx - 2.8, sy - 2.8, 5.6, 5.6);
      } else if (b.kind === 'repair_pad') {
        const col = b.online ? '#45ff9a' : '#803038';
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.8, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(sx - 2.2, sy);
        ctx.lineTo(sx + 2.2, sy);
        ctx.moveTo(sx, sy - 2.2);
        ctx.lineTo(sx, sy + 2.2);
        ctx.stroke();
      } else if (b.kind === 'outpost_switch') {
        ctx.fillStyle = b.team === 'crimson_talon' ? '#ff4d5e' : b.team === 'azure_spire' ? '#4aa8ff' : '#98f5ff';
        ctx.beginPath();
        ctx.moveTo(sx, sy - 4.5);
        ctx.lineTo(sx + 4.5, sy);
        ctx.lineTo(sx, sy + 4.5);
        ctx.lineTo(sx - 4.5, sy);
        ctx.closePath();
        ctx.fill();
      }
    }

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx + 3.5, cy + 4);
    ctx.lineTo(cx, cy + 2);
    ctx.lineTo(cx - 3.5, cy + 4);
    ctx.closePath();
    ctx.fill();

    this.setText(
      this.minimapLabelEl,
      mm.radarOnline ? `RADAR ${mm.radarRange}m` : `RADAR OFFLINE (${mm.radarRange}m)`
    );
    this.setColor(this.minimapLabelEl, mm.radarOnline ? '#8ef5c8' : '#ff7b85');
  }

  private renderScoreboardTeam(
    container: HTMLElement,
    rows: HudSnapshot['scoreboard'],
    team: Team,
    showPing: boolean
  ): void {
    const filtered = rows
      .filter((r) => r.team === team)
      .sort((a, b) => b.caps - a.caps || b.kills - a.kills);

    const frag = document.createDocumentFragment();
    const header = document.createElement('div');
    header.className = showPing ? 'sb-row header mp' : 'sb-row header';
    const headers = showPing ? ['NAME', 'CAP', 'K', 'D', 'PING'] : ['NAME', 'CAP', 'K', 'D'];
    for (const h of headers) {
      const span = document.createElement('span');
      span.textContent = h;
      header.appendChild(span);
    }
    frag.appendChild(header);

    for (const r of filtered) {
      const row = document.createElement('div');
      row.className = `${showPing ? 'sb-row mp' : 'sb-row'}${r.isPlayer ? ' me' : ''}`;

      const nameCell = document.createElement('span');
      nameCell.className = 'sb-name-cell';
      nameCell.appendChild(document.createTextNode(r.name));
      if (r.controller === 'bot') {
        const botPill = document.createElement('span');
        botPill.className = 'sb-bot-pill';
        botPill.textContent = 'BOT';
        nameCell.appendChild(botPill);
      } else {
        if (r.adminRole) {
          const admPill = document.createElement('span');
          admPill.className = r.adminRole === 'creator' ? 'sb-admin-pill creator' : 'sb-admin-pill';
          admPill.textContent = 'ADMIN';
          nameCell.appendChild(admPill);
        }
        if (showPing && r.voiceSpeaking) {
          const vPill = document.createElement('span');
          vPill.className = 'sb-voice-pill speaking';
          vPill.textContent = 'TX';
          nameCell.appendChild(vPill);
        } else if (showPing && r.voiceMutedByLocal) {
          const vPill = document.createElement('span');
          vPill.className = 'sb-voice-pill muted';
          vPill.textContent = 'MUTED';
          nameCell.appendChild(vPill);
        }
      }

      const capCell = document.createElement('span');
      capCell.textContent = String(r.caps);
      const killsCell = document.createElement('span');
      killsCell.textContent = String(r.kills);
      const deathsCell = document.createElement('span');
      deathsCell.textContent = String(r.deaths);

      row.append(nameCell, capCell, killsCell, deathsCell);

      if (showPing) {
        const pingCell = document.createElement('span');
        pingCell.className = 'sb-ping-cell';
        pingCell.textContent = r.controller === 'human' ? `${r.pingMs ?? 0}ms` : '—';
        row.appendChild(pingCell);
      }
      frag.appendChild(row);
    }

    container.replaceChildren(frag);
  }

  setKeybinds(binds: KeybindMap): void {
    this.keybinds = { ...binds };
    this.vitalsKeyHintEl.textContent =
      `[${formatKeyCode(binds.scope)}] Optic • [${formatKeyCode(binds.commandCircuit)}] Cmd • [${formatKeyCode(binds.passFlag)}] Pass • [${formatKeyCode(binds.cameraToggle)}] Cam • [${formatKeyCode(binds.chatAll)}] Chat`;
  }

  focusChatInput(scope: 'all' | 'team'): void {
    this.chatScopeTagEl.textContent = scope === 'team' ? 'TEAM' : 'ALL';
    this.chatScopeTagEl.className = scope === 'team' ? 'chat-scope-tag team' : 'chat-scope-tag';
    this.chatInputWrapEl.classList.add('open');
    this.chatInputEl.value = '';
    setTimeout(() => this.chatInputEl.focus(), 0);
  }

  blurChatInput(): void {
    this.chatInputWrapEl.classList.remove('open');
    this.chatInputEl.blur();
  }

  private drawWindStreaks(alpha: number): void {
    const ctx = this.windCtx;
    if (!ctx) return;
    const W = this.windCanvas.width;
    const H = this.windCanvas.height;
    if (alpha <= 0.01) {
      if (this.windCanvas.style.opacity !== '0') {
        ctx.clearRect(0, 0, W, H);
        this.windCanvas.style.opacity = '0';
      }
      return;
    }
    this.windCanvas.style.opacity = alpha.toFixed(3);
    ctx.clearRect(0, 0, W, H);
    this.windPhase = (this.windPhase + 0.09 + alpha * 0.14) % 1;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const maxR = Math.hypot(cx, cy);
    ctx.lineCap = 'round';
    const streakCount = 36;
    for (let i = 0; i < streakCount; i++) {
      const ang = (i / streakCount) * Math.PI * 2 + (i % 3) * 0.04;
      const offset = (this.windPhase + (i * 0.37) % 1) % 1;
      const r0 = maxR * (0.48 + offset * 0.24);
      const len = maxR * (0.14 + alpha * 0.22);
      const r1 = Math.min(maxR * 1.05, r0 + len);
      const a = Math.sin(offset * Math.PI) * (0.32 + alpha * 0.55);
      ctx.strokeStyle = `rgba(210, 245, 255, ${a.toFixed(2)})`;
      ctx.lineWidth = i % 3 === 0 ? 1.8 : 1.0;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.stroke();
    }
  }

  private setText(el: HTMLElement, value: string): void {
    if (this.textCache) {
      if (this.textCache.get(el) === value) return;
      this.textCache.set(el, value);
    }
    el.textContent = value;
  }

  private setClass(el: HTMLElement, value: string): void {
    if (this.classCache) {
      if (this.classCache.get(el) === value) return;
      this.classCache.set(el, value);
    }
    el.className = value;
  }

  private setDisplay(el: HTMLElement, value: string): void {
    if (this.displayCache) {
      if (this.displayCache.get(el) === value) return;
      this.displayCache.set(el, value);
    }
    el.style.display = value;
  }

  private setWidthPct(el: HTMLElement, pct: number): void {
    const val = `${pct.toFixed(1)}%`;
    if (this.widthCache) {
      if (this.widthCache.get(el) === val) return;
      this.widthCache.set(el, val);
    }
    el.style.width = val;
  }

  private setWidthCss(el: HTMLElement, value: string): void {
    if (this.widthCache) {
      if (this.widthCache.get(el) === value) return;
      this.widthCache.set(el, value);
    }
    el.style.width = value;
  }

  private setOpacity(el: HTMLElement, value: string): void {
    if (this.opacityCache) {
      if (this.opacityCache.get(el) === value) return;
      this.opacityCache.set(el, value);
    }
    el.style.opacity = value;
  }

  private setColor(el: HTMLElement, value: string): void {
    if (this.colorCache) {
      if (this.colorCache.get(el) === value) return;
      this.colorCache.set(el, value);
    }
    el.style.color = value;
  }

  private setTransform(el: HTMLElement, value: string): void {
    if (this.transformCache) {
      if (this.transformCache.get(el) === value) return;
      this.transformCache.set(el, value);
    }
    el.style.transform = value;
  }

  private setLeftTop(el: HTMLElement, left: string, top: string): void {
    if (!this.leftCache || this.leftCache.get(el) !== left) {
      this.leftCache?.set(el, left);
      el.style.left = left;
    }
    if (!this.topCache || this.topCache.get(el) !== top) {
      this.topCache?.set(el, top);
      el.style.top = top;
    }
  }

  private renderModeTopBar(snap: HudSnapshot): void {
    const mode = snap.mode ?? 'ctf';
    if (mode === 'ctf') {
      this.setDisplay(this.topBarCtfEl, 'flex');
      this.setClass(this.modeBarEl, 'hud-panel hud-mode-bar');
      this.setClass(this.ttSplitEl, 'hud-tt-split');
      return;
    }
    this.setDisplay(this.topBarCtfEl, 'none');
    this.setClass(this.modeBarEl, 'hud-panel hud-mode-bar visible');

    const lim = snap.scoreLimit ?? 100;
    let sig: string;
    if (mode === 'time_trial' && snap.timeTrial) {
      const tt = snap.timeTrial;
      const refSec = tt.ghostTargetSec ?? tt.personalBestSec;
      // Exclude fast-changing elapsedSec & peakSpeedMs so Time-Trial mutates those text nodes in place!
      sig = `time_trial|${tt.nextGateIndex}|${tt.totalGates}|${tt.lastSplitDeltaSec?.toFixed(2) ?? ''}|${tt.ghostSource ?? ''}|${tt.ghostHolderCallsign ?? ''}|${refSec != null && Number.isFinite(refSec) ? refSec.toFixed(2) : ''}|${this.keybinds.respawn}`;
    } else {
      sig = `${mode}|${snap.overtime ? 1 : 0}|${formatTimer(snap.matchTimeRemaining)}|${snap.score.crimson_talon}|${snap.score.azure_spire}`;
      if (mode === 'rabbit') {
        sig += `|${snap.rabbitCarrierName ?? ''}|${(snap.rabbitLeaders ?? []).map((l) => `${l.name}:${l.score}`).join(',')}`;
      } else if (mode === 'cnh') {
        sig += `|${(snap.controlPoints ?? []).map((cp) => `${cp.id}:${cp.owner ?? 'n'}`).join(',')}`;
      } else if (mode === 'dnd' && snap.dndEnemyStatus) {
        const e = snap.dndEnemyStatus;
        sig += `|${e.genOnline ? 1 : 0}${e.radarOnline ? 1 : 0}${e.turretsOnline}${e.terminalsOnline}`;
      } else if (mode === 'dm') {
        sig += `|${snap.playerKills ?? 0}|${(snap.dmLeaders ?? []).map((l) => `${l.name}:${l.kills}`).join(',')}`;
      }
    }

    const sd = mode === 'time_trial' ? snap.timeTrial?.splitDelta : null;
    if (sd && sd.formatted) {
      const ahead = (sd.deltaSec ?? 0) <= 0;
      const refTag = sd.source === 'wr' ? 'VS WR' : sd.source === 'pb' ? 'VS PB' : 'VS GOLD';
      this.setText(this.ttSplitEl, `GATE ${sd.gateIndex + 1}/${sd.totalGates} • ${sd.formatted} (${refTag})`);
      this.setClass(this.ttSplitEl, `hud-tt-split visible ${ahead ? 'ahead' : 'behind'}`);
    } else {
      this.setClass(this.ttSplitEl, 'hud-tt-split');
    }

    if (sig !== this.lastModeBarSig) {
      this.lastModeBarSig = sig;
      this.ttTimerEl = null;
      this.ttPeakEl = null;

      const frag = document.createDocumentFragment();
      const mkSpan = (cls: string, txt: string): HTMLElement => {
        const el = document.createElement('span');
        el.className = cls;
        el.textContent = txt;
        return el;
      };

      if (mode === 'rabbit') {
        frag.append(
          mkSpan('mode-pill gold', snap.rabbitCarrierName ? `RABBIT: ${snap.rabbitCarrierName.toUpperCase()}` : 'RABBIT: LOOSE'),
          mkSpan('mode-timer', formatTimer(snap.matchTimeRemaining))
        );
        for (const l of snap.rabbitLeaders ?? []) {
          frag.append(mkSpan(l.isPlayer ? 'mode-leader me' : 'mode-leader', `${l.name} ${l.score}/${lim}`));
        }
      } else if (mode === 'cnh') {
        frag.append(
          mkSpan('mode-score crimson', `CT ${snap.score.crimson_talon}/${lim}`),
          mkSpan(snap.overtime ? 'mode-timer overtime' : 'mode-timer', snap.overtime ? `OT ${formatTimer(snap.matchTimeRemaining)}` : formatTimer(snap.matchTimeRemaining))
        );
        const pips = document.createElement('div');
        pips.className = 'cp-pip-row';
        for (const cp of snap.controlPoints ?? []) {
          const ownerCls = cp.owner === 'crimson_talon' ? 'crimson' : cp.owner === 'azure_spire' ? 'azure' : 'neutral';
          pips.appendChild(mkSpan(`cp-pip ${ownerCls}`, cp.label.slice(0, 1)));
        }
        frag.append(pips, mkSpan('mode-score azure', `AS ${snap.score.azure_spire}/${lim}`));
      } else if (mode === 'dnd') {
        frag.append(
          mkSpan('mode-score crimson', `CT ${snap.score.crimson_talon}/${lim}`),
          mkSpan(snap.overtime ? 'mode-timer overtime' : 'mode-timer', snap.overtime ? `OT ${formatTimer(snap.matchTimeRemaining)}` : formatTimer(snap.matchTimeRemaining)),
          mkSpan('mode-score azure', `AS ${snap.score.azure_spire}/${lim}`)
        );
        if (snap.dndEnemyStatus) {
          const e = snap.dndEnemyStatus;
          frag.append(
            mkSpan('mode-pill', `ENEMY: GEN ${e.genOnline ? 'ON' : 'OFF'} • RAD ${e.radarOnline ? 'ON' : 'OFF'} • TUR ${e.turretsOnline}/3 • INV ${e.terminalsOnline}/2`)
          );
        }
      } else if (mode === 'dm') {
        frag.append(
          mkSpan('mode-pill', `FFA FRAGS ${snap.playerKills ?? 0}/${lim}`),
          mkSpan('mode-timer', formatTimer(snap.matchTimeRemaining))
        );
        for (const l of snap.dmLeaders ?? []) {
          frag.append(mkSpan(l.isPlayer ? 'mode-leader me' : 'mode-leader', `${l.name}: ${l.kills}`));
        }
      } else if (mode === 'time_trial' && snap.timeTrial) {
        const tt = snap.timeTrial;
        const wrHolder = tt.ghostHolderCallsign ? tt.ghostHolderCallsign.slice(0, 12) : '';
        const refLabel =
          tt.ghostSource === 'wr'
            ? wrHolder
              ? `VS WR (${wrHolder})`
              : 'VS WR #1'
            : tt.ghostSource === 'pb'
              ? 'VS PB'
              : 'VS GOLD';
        const refSec = tt.ghostTargetSec ?? tt.personalBestSec;
        const timerTxt = formatStopwatch(tt.elapsedSec);
        const peakTxt = `PEAK ${Math.round(tt.peakSpeedMs)} m/s`;
        const timerEl = mkSpan('mode-timer trial', timerTxt);
        const peakEl = mkSpan('mode-pill', peakTxt);
        this.ttTimerEl = timerEl;
        this.ttPeakEl = peakEl;
        this.textCache.set(timerEl, timerTxt);
        this.textCache.set(peakEl, peakTxt);
        frag.append(
          timerEl,
          mkSpan('mode-pill gold', `GATE ${Math.min(tt.nextGateIndex, tt.totalGates)} / ${tt.totalGates}`),
          peakEl
        );
        if (refSec != null && Number.isFinite(refSec)) {
          frag.append(mkSpan(tt.ghostSource === 'wr' ? 'mode-pill ghost-wr' : tt.ghostSource === 'pb' ? 'mode-pill ghost-pb' : 'mode-pill gold', `${refLabel} ${refSec.toFixed(2)}s`));
        }
        if (tt.lastSplitDeltaSec !== null) {
          const sign = tt.lastSplitDeltaSec <= 0 ? '' : '+';
          frag.append(
            mkSpan(
              tt.lastSplitDeltaSec <= 0 ? 'mode-pill delta-good' : 'mode-pill delta-bad',
              `${sign}${tt.lastSplitDeltaSec.toFixed(2)}s`
            )
          );
        }
        frag.append(mkSpan('mode-hint', `[${formatKeyCode(this.keybinds.respawn)}] RESTART`));
      }

      this.modeBarEl.replaceChildren(frag);
    } else if (mode === 'time_trial' && snap.timeTrial) {
      if (this.ttTimerEl) {
        this.setText(this.ttTimerEl, formatStopwatch(snap.timeTrial.elapsedSec));
      }
      if (this.ttPeakEl) {
        this.setText(this.ttPeakEl, `PEAK ${Math.round(snap.timeTrial.peakSpeedMs)} m/s`);
      }
    }
  }

  private renderChat(snap: HudSnapshot): void {
    const msgs = snap.chatMessages ?? [];
    const open = Boolean(snap.chatOpen);
    const visibleMsgs = open ? msgs.slice(-8) : msgs.filter((m) => m.timeLeft > 0).slice(-6);
    const sig = `${open ? 1 : 0}|${snap.chatScope ?? 'all'}|${visibleMsgs.map((m) => `${m.id}:${m.text}`).join('|')}`;
    if (sig === this.lastChatSignature) return;
    this.lastChatSignature = sig;

    this.chatBoxEl.classList.toggle('open', open);
    const frag = document.createDocumentFragment();
    for (const m of visibleMsgs) {
      const row = document.createElement('div');
      row.className = 'hud-chat-line';
      if (m.scope === 'team') {
        const tag = document.createElement('span');
        tag.className = 'chat-tag team';
        tag.textContent = '[TEAM] ';
        row.appendChild(tag);
      } else if (m.senderTeam === 'spectator') {
        const tag = document.createElement('span');
        tag.className = 'chat-tag spec';
        tag.textContent = '[SPEC] ';
        row.appendChild(tag);
      }
      const author = document.createElement('span');
      author.className =
        m.senderTeam === 'crimson_talon'
          ? 'chat-author crimson'
          : m.senderTeam === 'azure_spire'
            ? 'chat-author azure'
            : 'chat-author spec';
      author.textContent = `${m.senderName}: `;
      const body = document.createElement('span');
      body.className = 'chat-body';
      body.textContent = m.text; // Strictly textContent (zero innerHTML!)
      row.append(author, body);
      frag.appendChild(row);
    }
    this.chatListEl.replaceChildren(frag);
  }

  setLobbyHidden(hidden: boolean): void {
    this.root.classList.toggle('hud-lobby-hidden', hidden);
  }

  clearTransientOverlays(): void {
    this.setClass(this.scopeOverlayEl, 'hud-scope-overlay');
    this.setClass(this.missileLockEl, 'hud-missile-lock');
    this.setClass(this.streakBannerEl, 'hud-streak-banner');
    this.setText(this.streakLabelEl, '');
    this.setText(this.streakSubEl, '');
    this.setClass(this.ttSplitEl, 'hud-tt-split');
    this.setText(this.ttSplitEl, '');
    this.setClass(this.terminalMenuEl, 'hud-panel hud-terminal-menu');
    this.setClass(this.commandCircuitEl, 'hud-panel hud-command-circuit');
    this.setClass(this.vehiclePadMenuEl, 'hud-panel hud-vehicle-pad-menu');
    this.setClass(this.commsEl, 'hud-panel hud-comms');
    this.setClass(this.scoreboardEl, 'hud-panel scoreboard-overlay');
    this.setClass(this.chatInputWrapEl, 'hud-chat-input-row');
    this.setClass(this.accoladeEl, 'accolade-toast');
    this.setClass(this.bannerEl, 'banner-toast');
    this.setClass(this.boundaryEl, 'boundary-warning');
    this.setClass(this.respawnEl, 'respawn-banner');
    this.setClass(this.killcamBannerEl, 'killcam-banner');
    this.setClass(this.spectatorBannerEl, 'spectator-banner');
    this.setClass(this.damageArcEl, 'damage-arc-wrap');
    this.setDisplay(this.leadCaretEl, 'none');
    this.setDisplay(this.leadTickEl, 'none');
    this.setDisplay(this.mortarArcEl, 'none');
  }

  render(snap: HudSnapshot): void {
    // Classic Helmet Visor overlay (toggleable, team/Rabbit accented)
    const showVisor = snap.visorEnabled !== false && !snap.spectator?.active && snap.zoomLevel === 1;
    const isRabbit = snap.mode === 'rabbit' && snap.carryingEnemyFlag;
    this.setClass(
      this.visorEl,
      showVisor ? (isRabbit ? 'hud-visor visible accent-gold' : 'hud-visor visible') : 'hud-visor'
    );

    // 0-DC 2D Canvas High-Speed Wind Streaks (> 42 m/s)
    this.drawWindStreaks(snap.speedLinesAlpha);

    // Mode-adaptive top bar
    this.renderModeTopBar(snap);

    // Spectator Banner & Crosshair hide
    const spectating = Boolean(snap.spectator?.active);
    this.setDisplay(this.crosshairEl, spectating ? 'none' : '');
    const chPreset = getCrosshairPreset(snap.weapon);
    if (this.crosshairEl.dataset.weapon !== chPreset.style) {
      this.crosshairEl.dataset.weapon = chPreset.style;
    }
    const firingNow = (snap.weaponCooldown ?? 0) > 0.04;
    if (firingNow !== this.crosshairFiring) {
      this.crosshairFiring = firingNow;
      this.crosshairEl.classList.toggle('firing', firingNow);
    }
    if (spectating && snap.spectator) {
      this.setClass(this.spectatorBannerEl, 'spectator-banner visible');
      const title =
        snap.spectator.camMode === 'freecam'
          ? 'FREE CAMERA'
          : `SPECTATING: ${(snap.spectator.targetName ?? 'SEARCHING').toUpperCase()} • ${(snap.spectator.targetClass ?? 'medium').toUpperCase()} • ${Math.round(snap.spectator.targetSpeedMs)} m/s`;
      this.setText(
        this.spectatorBannerEl,
        `${title}   |   [LMB/RMB] Cycle • [${formatKeyCode(this.keybinds.passFlag)}] Flag Carrier • [${formatKeyCode(this.keybinds.jumpSki)}] Free-Cam • [ESC] Rejoin`
      );
    } else {
      this.setClass(this.spectatorBannerEl, 'spectator-banner');
    }

    // Death Killcam Banner (2.5s)
    if (snap.killcam?.active && !spectating) {
      this.setClass(this.killcamBannerEl, 'killcam-banner visible');
      this.setText(
        this.killcamBannerEl,
        `ELIMINATED BY ${snap.killcam.killerName.toUpperCase()} • ${snap.killcam.weaponName.toUpperCase()} • ${snap.killcam.distanceM}m   [${formatKeyCode(this.keybinds.jumpSki)}] SKIP`
      );
    } else {
      this.setClass(this.killcamBannerEl, 'killcam-banner');
    }

    // XSS-safe Live Text Chat
    this.renderChat(snap);
    this.setOpacity(
      this.lowHealthEl,
      snap.lowHealthAlpha > 0.01 ? snap.lowHealthAlpha.toFixed(3) : '0'
    );
    this.setClass(
      this.shieldBorderEl,
      snap.pack === 'shield' && snap.packActive ? 'hud-shield-border visible' : 'hud-shield-border'
    );
    this.setOpacity(
      this.speedLinesEl,
      snap.speedLinesAlpha > 0.01 ? snap.speedLinesAlpha.toFixed(3) : '0'
    );

    // Tactical Mil-Dot Optical Scope Zoom overlay ([Z])
    if (snap.zoomLevel > 1) {
      const tel = snap.scopeTelemetry;
      const zoomCls = snap.zoomLevel >= 5 ? 'zoom-50' : 'zoom-25';
      this.setClass(this.scopeOverlayEl, `hud-scope-overlay visible ${zoomCls}`);
      this.setText(this.scopeMagEl, `${snap.zoomLevel.toFixed(1)}x OPTIC`);
      const hdgStr = String(tel ? tel.headingDeg : 0).padStart(3, '0');
      const pitchVal = tel ? tel.pitchDeg : 0;
      const elvStr = `${pitchVal >= 0 ? '+' : ''}${pitchVal}°`;
      this.setText(this.scopeHdgEl, `HDG ${hdgStr}°`);
      this.setText(this.scopeElvEl, `ELV ${elvStr}`);

      if (tel && tel.targetKind === 'actor' && tel.distance != null) {
        const teamCls = tel.targetTeam === 'crimson_talon' ? 'crimson' : 'azure';
        const nm = (tel.targetName ?? 'TARGET').toUpperCase();
        this.setClass(this.scopeRangeEl, `scope-range target-${teamCls}`);
        this.setText(
          this.scopeRangeEl,
          `TGT ${Math.round(tel.distance)}m • ${Math.round(tel.targetSpeed ?? 0)} m/s • ${nm}`
        );
      } else if (tel && tel.targetKind === 'structure' && tel.distance != null) {
        const teamCls = tel.targetTeam === 'crimson_talon' ? 'crimson' : 'azure';
        const hpTxt = tel.targetHealthPct != null ? ` ${tel.targetHealthPct}%` : '';
        this.setClass(this.scopeRangeEl, `scope-range target-${teamCls}`);
        this.setText(
          this.scopeRangeEl,
          `STR ${Math.round(tel.distance)}m • ${tel.targetName ?? 'BASE'}${hpTxt}`
        );
      } else if (tel && tel.targetKind === 'terrain' && tel.distance != null) {
        const dy = Math.round(tel.elevationDelta ?? 0);
        const dyStr = `${dy >= 0 ? '+' : ''}${dy}m`;
        this.setClass(this.scopeRangeEl, 'scope-range');
        this.setText(this.scopeRangeEl, `TER ${Math.round(tel.distance)}m • ΔY ${dyStr}`);
      } else {
        this.setClass(this.scopeRangeEl, 'scope-range muted');
        this.setText(this.scopeRangeEl, 'RNG >900m');
      }

      if (snap.weapon === 'laser' && tel) {
        const missingPack = Boolean(WEAPONS.laser.requiresPack && snap.pack !== WEAPONS.laser.requiresPack);
        this.setText(
          this.scopeChargeLabelEl,
          missingPack
            ? 'REQ ENERGY PACK • 0 DMG'
            : tel.laserEstDamage > 0
              ? `CHG ${tel.laserChargePct}% • ${tel.laserEstDamage} DMG`
              : `LOW EN ${tel.laserChargePct}% • 0 DMG`
        );
        this.setWidthPct(this.scopeChargeFillEl, missingPack ? 0 : tel.laserChargePct);
        this.setClass(
          this.scopeChargeFillEl,
          !missingPack && tel.laserEstDamage > 0 ? 'scope-charge-fill ready' : 'scope-charge-fill low'
        );
      } else {
        const wCfg = WEAPONS[snap.weapon];
        if (isEnergyOnlyWeapon(snap.weapon)) {
          const enPct = Math.round((snap.energy / Math.max(1, snap.maxEnergy)) * 100);
          this.setText(this.scopeChargeLabelEl, `${(wCfg?.name ?? snap.weapon).toUpperCase()} • EN ${enPct}%`);
          this.setWidthPct(this.scopeChargeFillEl, enPct);
          this.setClass(this.scopeChargeFillEl, 'scope-charge-fill');
        } else {
          const ammoCount = snap.ammo[snap.weapon] ?? 0;
          this.setText(this.scopeChargeLabelEl, `${(wCfg?.name ?? snap.weapon).toUpperCase()} • ${ammoCount}`);
          this.setWidthPct(
            this.scopeChargeFillEl,
            Math.min(100, Math.round((ammoCount / Math.max(1, wCfg?.maxAmmo ?? 24)) * 100))
          );
          this.setClass(this.scopeChargeFillEl, 'scope-charge-fill');
        }
      }
    } else {
      this.setClass(this.scopeOverlayEl, 'hud-scope-overlay');
    }

    // Ballistic Velocity Lead Caret
    const lead = snap.leadCaret;
    if (lead && lead.visible) {
      this.setDisplay(this.leadCaretEl, 'block');
      this.setTransform(
        this.leadCaretEl,
        `translate3d(${lead.screenX.toFixed(1)}px, ${lead.screenY.toFixed(1)}px, 0) translate(-50%, -50%) rotate(45deg)`
      );
      this.setOpacity(this.leadCaretEl, (0.45 + lead.confidence * 0.45).toFixed(2));

      const cx = window.innerWidth * 0.5;
      const cy = window.innerHeight * 0.5;
      const dx = cx - lead.screenX;
      const dy = cy - lead.screenY;
      const sep = Math.hypot(dx, dy);
      if (sep > 28) {
        const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
        const tickLen = Math.min(18, sep - 20);
        const startX = lead.screenX + (dx / sep) * 11;
        const startY = lead.screenY + (dy / sep) * 11;
        this.setDisplay(this.leadTickEl, 'block');
        this.setWidthCss(this.leadTickEl, `${tickLen.toFixed(1)}px`);
        this.setTransform(
          this.leadTickEl,
          `translate3d(${startX.toFixed(1)}px, ${startY.toFixed(1)}px, 0) rotate(${ang.toFixed(1)}deg)`
        );
      } else {
        this.setDisplay(this.leadTickEl, 'none');
      }
    } else {
      this.setDisplay(this.leadCaretEl, 'none');
      this.setDisplay(this.leadTickEl, 'none');
    }

    // Mortar Arc-Drop Indicator (Targeting Laser Painted Target)
    const arc = snap.mortarArcHint;
    if (arc && arc.visible) {
      this.setDisplay(this.mortarArcEl, 'flex');
      this.setTransform(
        this.mortarArcEl,
        `translate3d(${arc.screenX.toFixed(1)}px, ${arc.screenY.toFixed(1)}px, 0) translate(-50%, -50%)`
      );
      this.setClass(this.mortarArcEl, arc.inRange ? 'hud-mortar-arc in-range' : 'hud-mortar-arc out-range');
      this.setText(
        this.mortarArcLabelEl,
        arc.inRange
          ? `MORTAR ARC ${Math.round(arc.distance)}m (${arc.timeOfFlight.toFixed(1)}s)`
          : `OUT OF RANGE (${Math.round(arc.distance)}m)`
      );
    } else {
      this.setDisplay(this.mortarArcEl, 'none');
    }

    // Remote Turret Piloting Banner
    if (snap.controlledTurretLabel) {
      this.setClass(this.turretBannerEl, 'turret-link-banner visible');
      const exitHint = snap.touchControlsActive
        ? 'TAP [EXIT]'
        : snap.inputMethod === 'gamepad'
          ? '[B] / [VIEW] EXIT'
          : '[O] / [ESC] EXIT';
      this.setText(this.turretBannerEl, `REMOTE TURRET LINK: ${snap.controlledTurretLabel} — ${exitHint}`);
    } else {
      this.setClass(this.turretBannerEl, 'turret-link-banner');
    }

    if (snap.damageIndicatorTimer > 0) {
      const alpha = Math.min(1, snap.damageIndicatorTimer / 0.85);
      const deg = (snap.damageIndicatorAngle * 180) / Math.PI;
      this.setOpacity(this.damageArcEl, alpha.toFixed(3));
      this.setTransform(this.damageArcEl, `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`);
    } else {
      this.setOpacity(this.damageArcEl, '0');
    }

    // Score, flags, base generator power pills & timer
    this.setText(this.ctScoreEl, String(snap.score.crimson_talon));
    this.setText(this.asScoreEl, String(snap.score.azure_spire));
    this.setText(this.ctFlagEl, formatFlagPill(snap.flagStatus.crimson_talon));
    this.setText(this.asFlagEl, formatFlagPill(snap.flagStatus.azure_spire));
    if (snap.basePower) {
      this.setText(
        this.ctGenEl,
        snap.basePower.crimsonGeneratorOnline ? `GEN ${snap.basePower.crimsonGeneratorHpPct}%` : 'GEN OFF'
      );
      this.setClass(this.ctGenEl, snap.basePower.crimsonGeneratorOnline ? 'gen-pill online' : 'gen-pill offline');
      this.setText(
        this.asGenEl,
        snap.basePower.azureGeneratorOnline ? `GEN ${snap.basePower.azureGeneratorHpPct}%` : 'GEN OFF'
      );
      this.setClass(this.asGenEl, snap.basePower.azureGeneratorOnline ? 'gen-pill online' : 'gen-pill offline');
    }
    if (snap.overtime) {
      this.setText(this.timerEl, `OT ${formatTimer(snap.matchTimeRemaining)}`);
      this.setClass(this.timerEl, 'match-timer overtime');
    } else {
      this.setText(this.timerEl, formatTimer(snap.matchTimeRemaining));
      this.setClass(this.timerEl, 'match-timer');
    }

    // Multiplayer status pill
    if (snap.net && snap.net.mode === 'multiplayer') {
      this.setClass(this.netPillEl, 'hud-panel hud-net-pill visible');
      this.setText(this.netPingEl, `PING ${Math.round(snap.net.pingMs)}ms`);
      this.setText(this.netRoomEl, `ROOM ${snap.net.roomCode || '----'}`);
      this.setDisplay(this.netNoBotsEl, snap.net.botBackfill ? 'none' : 'inline-block');

      if (snap.net.state === 'disconnected') {
        this.setText(this.netBannerEl, 'DISCONNECTED — PRESS ESC TO RETURN TO LOBBY');
        this.setClass(this.netBannerEl, 'net-status-banner visible danger');
      } else if (snap.net.state === 'reconnecting') {
        this.setText(this.netBannerEl, (snap.net.disconnectReason || 'RECONNECTING...').toUpperCase());
        this.setClass(this.netBannerEl, 'net-status-banner visible warn');
      } else if (snap.net.disconnectReason) {
        this.setText(this.netBannerEl, snap.net.disconnectReason.toUpperCase());
        this.setClass(this.netBannerEl, 'net-status-banner visible warn');
      } else {
        this.setClass(this.netBannerEl, 'net-status-banner');
      }
    } else {
      this.setClass(this.netPillEl, 'hud-panel hud-net-pill');
      this.setClass(this.netBannerEl, 'net-status-banner');
    }

    // Speed & state badges
    this.setText(this.speedMsEl, String(Math.round(snap.speedMs)));
    this.setText(this.speedKmhEl, String(Math.round(snap.speedKmh)));
    this.setClass(this.badgeSkiEl, snap.skiing ? 'badge ski-active' : 'badge');
    this.setClass(this.badgeJetEl, snap.jetting ? 'badge jet-active' : 'badge');
    this.setClass(this.badgeAirEl, snap.airborne ? 'badge air-active' : 'badge');
    this.setDisplay(this.badgeFlagEl, snap.carryingEnemyFlag ? 'inline-block' : 'none');
    this.setClass(this.badgeFlagEl, 'badge flag-active');
    this.setDisplay(this.badgeEcmEl, snap.sensorJammed ? 'inline-block' : 'none');
    this.setClass(this.badgeEcmEl, 'badge ecm-active');
    this.setText(this.badgeCamEl, snap.cameraMode === '3p' ? '3P CAM' : '1P CAM');

    // Vitals, Armor Class, Pack, Belt Grenades, Repair Kit, Mines, Beacons
    const clsCfg = ARMOR_CLASSES[snap.armorClass] ?? ARMOR_CLASSES.medium;
    this.setText(this.classBadgeEl, `${snap.armorClass.toUpperCase()} // ${clsCfg.name.toUpperCase()}`);
    const hpPct = Math.max(0, Math.min(100, (snap.health / Math.max(1, snap.maxHealth)) * 100));
    const enPct = Math.max(0, Math.min(100, (snap.energy / Math.max(1, snap.maxEnergy)) * 100));
    this.setText(this.healthValEl, `${Math.ceil(snap.health)}/${snap.maxHealth}`);
    this.setWidthPct(this.healthFillEl, hpPct);
    this.setText(this.energyValEl, String(Math.round(snap.energy)));
    this.setWidthPct(this.energyFillEl, enPct);
    this.setText(this.muteBadgeEl, snap.muted ? 'MUTED' : 'SFX ON');

    const packName = PACKS[snap.pack]?.name.toUpperCase() ?? 'PACK';
    const kb = this.keybinds;
    if (snap.pack === 'energy') {
      this.setText(this.packRowEl, `${packName} (PASSIVE)`);
      this.setClass(this.packRowEl, 'gear-pill');
    } else {
      const packStatus = snap.packActive
        ? (snap.pack === 'sensor_jammer' ? 'ECM ACTIVE' : 'ACTIVE')
        : snap.packCooldown > 0.1
          ? `${Math.ceil(snap.packCooldown)}s`
          : 'READY';
      this.setText(this.packRowEl, `[${formatKeyCode(kb.pack)}] ${packName} (${packStatus})`);
      this.setClass(this.packRowEl, snap.packActive ? 'gear-pill active' : 'gear-pill');
    }

    const beltName = snap.beltGrenadeKind === 'impulse' ? 'NITRON' : 'FRAG';
    this.setText(this.beltRowEl, `[${formatKeyCode(kb.grenade)}] ${beltName} x${snap.beltGrenades}`);

    this.setText(
      this.kitRowEl,
      snap.repairKitActive
        ? `[${formatKeyCode(kb.repairKit)}] HEALING...`
        : `[${formatKeyCode(kb.repairKit)}] KIT x${snap.repairKits}`
    );
    this.setClass(this.kitRowEl, snap.repairKitActive ? 'gear-pill active' : 'gear-pill');
    this.setText(this.mineRowEl, `[${formatKeyCode(kb.mine)}] MINE x${snap.mines}`);
    this.setText(this.beaconRowEl, `[${formatKeyCode(kb.beacon)}] BCN x${snap.beacons}`);

    // Contextual [E] Interact Prompt (Vehicle Board / Vehicle Pad / Outpost Switch / Repair Bay / Inventory Terminal)
    const ip = snap.interactPrompt;
    if (ip && ip.visible && !ip.menuOpen) {
      const cls =
        ip.kind === 'repair_pad'
          ? !ip.powered
            ? 'terminal-prompt visible offline passive'
            : ip.active
              ? 'terminal-prompt visible repairing passive'
              : 'terminal-prompt visible powered passive'
          : ip.powered
            ? 'terminal-prompt visible powered'
            : 'terminal-prompt visible offline';
      this.setClass(this.terminalPromptEl, cls);
      this.setText(this.terminalPromptEl, ip.label);
    } else if (snap.terminalPrompt?.visible && !snap.terminalPrompt.menuOpen) {
      this.setClass(
        this.terminalPromptEl,
        snap.terminalPrompt.powered ? 'terminal-prompt visible powered' : 'terminal-prompt visible offline'
      );
      this.setText(
        this.terminalPromptEl,
        snap.terminalPrompt.powered
          ? `[${formatKeyCode(kb.interact)}] ARMORY UPLINK — CONFIGURE EXO-SUIT & RIGS`
          : 'TERMINAL OFFLINE — REPAIR BASE GENERATOR'
      );
    } else {
      this.setClass(this.terminalPromptEl, 'terminal-prompt');
    }

    // Midfield Outpost ownership pill
    if (snap.outpostHud && !spectating) {
      const owner = snap.outpostHud.owner;
      const ownerText =
        owner === 'crimson_talon'
          ? 'OUTPOST: CRIMSON'
          : owner === 'azure_spire'
            ? 'OUTPOST: AZURE'
            : 'OUTPOST: NEUTRAL';
      this.setText(
        this.outpostPillEl,
        snap.outpostHud.turretOnline ? `${ownerText} • MORTAR ONLINE` : ownerText
      );
      this.setClass(this.outpostPillEl, `hud-panel hud-outpost-pill visible ${owner ?? 'neutral'}`);
    } else {
      this.setClass(this.outpostPillEl, 'hud-panel hud-outpost-pill');
    }

    // Homing Missile Lock warning pill (STARCREST-097)
    this.setClass(
      this.missileLockEl,
      snap.missileLockWarning && !spectating && snap.alive
        ? 'hud-panel hud-missile-lock visible'
        : 'hud-panel hud-missile-lock'
    );

    // Vehicle HUD Bar (visible while seated in Scout / LPC / HPC)
    if (snap.vehicleHud && !spectating) {
      const vh = snap.vehicleHud;
      this.setClass(this.vehicleHudEl, 'hud-panel hud-vehicle visible');
      this.setText(this.vehicleNameEl, vh.name.toUpperCase());
      this.setText(this.vehicleSeatEl, vh.seatLabel);
      const vHpPct = Math.max(0, Math.min(100, (vh.health / Math.max(1, vh.maxHealth)) * 100));
      const vEnPct = Math.max(0, Math.min(100, (vh.energy / Math.max(1, vh.maxEnergy)) * 100));
      this.setText(this.vehicleHpValEl, `${Math.ceil(vh.health)}/${vh.maxHealth}`);
      this.setWidthPct(this.vehicleHpFillEl, vHpPct);
      this.setText(this.vehicleEnValEl, String(Math.round(vh.energy)));
      this.setWidthPct(this.vehicleEnFillEl, vEnPct);
      this.setText(
        this.vehicleSeatsEl,
        vh.seats.map((s) => (s.isLocal ? '[★]' : s.occupied ? '[●]' : '[○]')).join(' ')
      );
      this.setText(
        this.vehicleHintEl,
        vh.isPilot ? '[E] EJECT • [SPACE] CLIMB • [SHIFT] BOOST' : '[E] EJECT • [LMB] FIRE • [C] CAM'
      );
    } else {
      this.setClass(this.vehicleHudEl, 'hud-panel hud-vehicle');
    }

    // Vehicle Pad 3-Card Modal
    const vpad = snap.vehiclePadHud;
    if (vpad && vpad.open && !spectating) {
      this.setClass(this.vehiclePadMenuEl, 'hud-panel hud-vehicle-pad-menu visible');
      if (!vpad.powered) {
        this.setText(this.vehiclePadStatusEl, 'OFFLINE — GENERATOR DOWN');
        this.setClass(this.vehiclePadStatusEl, 'vpad-status offline');
      } else if (vpad.padBlocked) {
        this.setText(this.vehiclePadStatusEl, 'CLEAR VEHICLE PAD BEFORE SPAWNING');
        this.setClass(this.vehiclePadStatusEl, 'vpad-status warn');
      } else if (vpad.cooldownSec > 0.1) {
        this.setText(this.vehiclePadStatusEl, `PAD RECHARGING — ${Math.ceil(vpad.cooldownSec)}s`);
        this.setClass(this.vehiclePadStatusEl, 'vpad-status warn');
      } else {
        this.setText(this.vehiclePadStatusEl, `PAD ONLINE • TEAM FLEET ${vpad.teamTotal}/${vpad.maxPerTeam}`);
        this.setClass(this.vehiclePadStatusEl, 'vpad-status online');
      }
      this.vehiclePadGridEl.querySelectorAll<HTMLButtonElement>('.vpad-card').forEach((card) => {
        const kind = card.dataset.vehicleKind as VehicleKind;
        const cfg = VEHICLE_CONFIGS[kind];
        const armorOk = cfg.allowedPilotArmor.includes(vpad.armorClass);
        const count = vpad.countsByKind[kind] ?? 0;
        const capOk = count < cfg.maxPerTeam && vpad.teamTotal < vpad.maxPerTeam;
        const nextDisabled = !vpad.powered || vpad.padBlocked || vpad.cooldownSec > 0.1 || !armorOk;
        if (card.disabled !== nextDisabled) card.disabled = nextDisabled;
        const reqEl = card.querySelector('[data-vpad-req]') as HTMLElement | null;
        if (reqEl) {
          this.setText(
            reqEl,
            !armorOk
              ? `REQUIRES ${cfg.allowedPilotArmor.map((a) => a.toUpperCase()).join('/')} ARMOR`
              : `ACTIVE: ${count}/${cfg.maxPerTeam} • CD ${cfg.padCooldownSec}s${capOk ? '' : ' (AT CAP)'}`
          );
        }
      });
    } else {
      this.setClass(this.vehiclePadMenuEl, 'hud-panel hud-vehicle-pad-menu');
    }

    const menuOpen = Boolean(snap.terminalPrompt?.menuOpen);
    if (menuOpen && !this.terminalMenuWasOpen) {
      const sanitizedActive = sanitizeLoadoutWeapons(snap.armorClass, snap.loadoutSlots, snap.pack);
      this.activeLoadoutClass = snap.armorClass;
      this.activeLoadoutPack = snap.pack;
      this.activeLoadoutWeapons = [...sanitizedActive];
      this.selectedMenuClass = snap.armorClass;
      this.selectedMenuPack = snap.pack;
      this.selectedMenuWeapons = [...sanitizedActive];
      this.selectedMenuHardpoint = 0;
      this.refreshTerminalMenuDom();
    }
    this.terminalMenuWasOpen = menuOpen;
    this.setClass(
      this.terminalMenuEl,
      menuOpen ? 'hud-panel hud-terminal-menu visible' : 'hud-panel hud-terminal-menu'
    );

    // Command Circuit Overlay ([O])
    const cmdOpen = Boolean(snap.commandCircuitOpen && snap.commandCircuit?.open);
    this.setClass(
      this.commandCircuitEl,
      cmdOpen ? 'hud-panel hud-command-circuit visible' : 'hud-panel hud-command-circuit'
    );
    if (cmdOpen && snap.commandCircuit) {
      this.renderCommandCircuit(snap.commandCircuit);
    }

    // Warnings, hitmarkers, banners
    this.setClass(this.boundaryEl, snap.outOfBounds ? 'boundary-warning visible' : 'boundary-warning');

    if (snap.hitmarkerTimer > 0 || snap.killConfirmTimer > 0) {
      if (snap.hitmarkerAirshot) {
        this.setClass(this.hitmarkerEl, 'hitmarker active airshot');
      } else if (snap.killConfirmTimer > 0) {
        this.setClass(this.hitmarkerEl, 'hitmarker active kill');
      } else {
        this.setClass(this.hitmarkerEl, 'hitmarker active');
      }
    } else {
      this.setClass(this.hitmarkerEl, 'hitmarker');
    }

    if (snap.bannerTimer > 0 && snap.bannerText) {
      this.setText(this.bannerEl, snap.bannerText);
      this.setClass(this.bannerEl, 'banner-toast visible');
    } else {
      this.setClass(this.bannerEl, 'banner-toast');
    }

    if (snap.accolade && snap.accolade.timeLeft > 0) {
      this.setText(this.accoladeTitleEl, snap.accolade.label);
      this.setText(this.accoladeSubEl, snap.accolade.subtext);
      const fadeAlpha = snap.accolade.timeLeft < 0.45 ? snap.accolade.timeLeft / 0.45 : 1;
      this.setOpacity(this.accoladeEl, fadeAlpha.toFixed(3));
      this.setClass(this.accoladeEl, `accolade-toast visible tier-${snap.accolade.tier}`);
    } else {
      this.setOpacity(this.accoladeEl, '0');
      this.setClass(this.accoladeEl, 'accolade-toast');
    }

    if (!snap.alive && !spectating) {
      this.setText(
        this.respawnEl,
        `ELIMINATED — RESPAWNING IN ${snap.respawnTimer.toFixed(1)}s ([${formatKeyCode(this.keybinds.interact)}] SWITCH LOADOUT)`
      );
      this.setClass(this.respawnEl, 'respawn-banner visible');
    } else {
      this.setClass(this.respawnEl, 'respawn-banner');
    }

    // Dynamic 3/4/5-slot Weapons rack
    for (let i = 0; i < 5; i++) {
      const slot = this.weaponSlotEls[i];
      const wid = snap.loadoutSlots[i];
      if (!wid) {
        slot.weaponId = null;
        this.setDisplay(slot.el, 'none');
        continue;
      }
      slot.weaponId = wid;
      this.setDisplay(slot.el, 'flex');
      const cfg = WEAPONS[wid];
      this.setClass(slot.el, wid === snap.weapon ? 'weapon-slot active' : 'weapon-slot');
      const displayName = snap.touchControlsActive ? MOBILE_WEAPON_LABELS[wid] : cfg.name;
      this.setText(slot.labelEl, `[${i + 1}] ${displayName}`);
      this.setText(slot.ammoEl, isEnergyOnlyWeapon(wid) ? 'EN' : String(snap.ammo[wid] ?? 0));
    }

    if (snap.minimap) {
      this.renderMinimap(snap.minimap);
    }

    // Live Trooper Tactical Comms Banner (yields center-top slot on touch while Radio/Turret banner is open)
    if (snap.activeComm && !(snap.touchControlsActive && (snap.commsOpen || snap.controlledTurretLabel))) {
      const c = snap.activeComm;
      const teamCls = c.team === 'crimson_talon' ? 'crimson' : 'azure';
      this.setClass(this.tacticalCommEl, `hud-panel hud-tactical-comm visible ${teamCls}`);
      this.setText(this.tacticalCommSpeakerEl, c.speakerName.toUpperCase());
      this.setText(this.tacticalCommRoleEl, `// ${c.role === 'player' ? 'VANGUARD' : c.role.toUpperCase()}`);
      this.setText(this.tacticalCommTextEl, `"${c.text}"`);
      const nowPhase = performance.now() * 0.018;
      for (let i = 0; i < this.tacticalCommBars.length; i++) {
        const w = 0.25 + 0.75 * Math.abs(Math.sin(nowPhase + i * 0.92));
        const hPct = Math.max(
          14,
          Math.min(100, Math.round((0.15 + c.envelope * 0.85 * w) * 100))
        );
        this.tacticalCommBars[i].style.height = `${hPct}%`;
      }
    } else {
      this.setClass(this.tacticalCommEl, 'hud-panel hud-tactical-comm');
    }

    const vgsBranch = snap.vgsBranch ?? '';
    if (vgsBranch !== this.lastVgsBranch) {
      this.lastVgsBranch = vgsBranch;
      this.renderCommsMenu(vgsBranch);
    }
    this.setClass(this.commsEl, snap.commsOpen ? 'hud-panel hud-comms visible' : 'hud-panel hud-comms');

    // Event feed
    let feedSig = '';
    for (let i = 0; i < snap.feed.length; i++) {
      feedSig += `${snap.feed[i].id},`;
    }
    if (feedSig !== this.lastFeedSignature) {
      this.lastFeedSignature = feedSig;
      const frag = document.createDocumentFragment();
      for (let i = 0; i < snap.feed.length; i++) {
        const ev = snap.feed[i];
        const div = document.createElement('div');
        div.className = ev.kind === 'normal' ? 'feed-item' : `feed-item ${ev.kind}`;
        div.textContent = ev.text;
        frag.appendChild(div);
      }
      this.feedEl.replaceChildren(frag);
    }

    // Live MP Voice Comms HUD (zero-churn signature cached, strictly textContent/createElement)
    this.renderVoiceHud(snap.voice ?? null);

    // 3D-projected IFF markers
    const count = Math.min(snap.iffMarkers.length, this.iffPool.length);
    for (let i = 0; i < count; i++) {
      const m = snap.iffMarkers[i];
      const el = this.iffPool[i];
      this.setDisplay(el, 'flex');
      this.setClass(el, m.speaking ? `iff-marker ${m.kind} speaking` : `iff-marker ${m.kind}`);
      this.setLeftTop(el, `${m.screenX}px`, `${m.screenY}px`);
      const lbl = el.firstElementChild as HTMLElement;
      this.setText(lbl, `${m.speaking ? '◉ ' : ''}${m.label} ${Math.round(m.distance)}m`);
    }
    for (let i = count; i < this.iffPool.length; i++) {
      this.setDisplay(this.iffPool[i], 'none');
    }

    // Compact live F3 Telemetry Overlay
    if (snap.telemetryOverlay) {
      const t = snap.telemetryOverlay;
      this.setClass(this.telemetryEl, 'hud-panel hud-telemetry visible');
      this.setText(
        this.telemetryEl,
        `TELEMETRY [F3]  FPS ${t.fps} (p95 ${t.frameTimeMsP95.toFixed(1)}ms) | ` +
        `DC ${t.drawCalls} | TRIS ${(t.triangles / 1000).toFixed(1)}k | ` +
        `STUT ${t.stutters33ms} | PING ${t.pingMs}ms\n` +
        `CLASS ${t.armorClass.toUpperCase()} | WPN ${t.weapon.toUpperCase()} | ` +
        `ACC ${t.accuracyPct.toFixed(0)}% | PEAK ${t.peakSpeedMs}m/s | ` +
        `VOICE ${t.voicePlayed}/${t.voicePlayed + t.voiceSuppressed}`
      );
    } else {
      this.setClass(this.telemetryEl, 'hud-panel hud-telemetry');
    }

    // Real-time Combat Streak & Skill Medal Banner (STARCREST-113)
    if (snap.combatStreak) {
      this.setText(this.streakLabelEl, snap.combatStreak.label);
      this.setText(this.streakSubEl, snap.combatStreak.subtext ?? '');
      this.setClass(this.streakBannerEl, `hud-streak-banner visible ${snap.combatStreak.accent}`);
    } else {
      this.setClass(this.streakBannerEl, 'hud-streak-banner');
    }

    // Scoreboard
    this.setClass(
      this.scoreboardEl,
      snap.scoreboardVisible ? 'hud-panel scoreboard-overlay visible' : 'hud-panel scoreboard-overlay'
    );
    if (snap.scoreboardVisible) {
      const showPing = snap.net?.mode === 'multiplayer';
      let sbSig = `${showPing ? 'mp' : 'sp'}:`;
      for (let i = 0; i < snap.scoreboard.length; i++) {
        const r = snap.scoreboard[i];
        sbSig += `${r.id}:${r.name}:${r.team}:${r.caps}:${r.kills}:${r.deaths}:${r.pingMs ?? ''}:${r.controller ?? ''}:${r.voiceSpeaking ? 1 : 0}:${r.voiceMutedByLocal ? 1 : 0};`;
      }
      if (sbSig !== this.lastScoreboardSignature) {
        this.lastScoreboardSignature = sbSig;
        this.renderScoreboardTeam(this.sbCtEl, snap.scoreboard, 'crimson_talon', showPing);
        this.renderScoreboardTeam(this.sbAsEl, snap.scoreboard, 'azure_spire', showPing);
      }
    }
  }

  private renderVoiceHud(voice: HudSnapshot['voice']): void {
    if (!voice) {
      if (this.lastVoiceSig !== 'off') {
        this.lastVoiceSig = 'off';
        this.voiceSpeakersEl.replaceChildren();
        this.setClass(this.voiceLocalEl, 'hud-panel hud-voice-local');
      }
      return;
    }
    let sig = `${voice.enabled ? 1 : 0}|${voice.micState}|${voice.inputMode}|${voice.channel}|${voice.transmitting ? 1 : 0}|${voice.mutedSelf ? 1 : 0}|${voice.deafened ? 1 : 0}|${voice.connectedPeers}/${voice.eligiblePeers}|${voice.pttKeyLabel}|`;
    for (let i = 0; i < voice.activeSpeakers.length; i++) {
      const sp = voice.activeSpeakers[i];
      const qLvl = Math.min(4, Math.max(0, Math.round(sp.level * 4)));
      sig += `${sp.clientId}:${sp.callsign}:${sp.team}:${sp.channel}:${qLvl}:${sp.isLocal ? 1 : 0};`;
    }
    if (sig === this.lastVoiceSig) return;
    this.lastVoiceSig = sig;

    // 1. Active Speaker Stack (strictly createElement + textContent)
    const spFrag = document.createDocumentFragment();
    for (let i = 0; i < voice.activeSpeakers.length; i++) {
      const sp = voice.activeSpeakers[i];
      const pill = document.createElement('div');
      const teamCls =
        sp.team === 'crimson_talon'
          ? 'crimson'
          : sp.team === 'azure_spire'
            ? 'azure'
            : 'spec';
      pill.className = `voice-speaker-pill ${teamCls}${sp.isLocal ? ' local' : ''}`;

      const chTag = document.createElement('span');
      chTag.className = `voice-ch-tag ${sp.channel}`;
      chTag.textContent =
        sp.channel === 'proximity' ? 'PROX' : sp.channel === 'all' ? 'ALL' : 'TEAM';

      const nameEl = document.createElement('span');
      nameEl.className = 'voice-speaker-name';
      nameEl.textContent = sp.isLocal ? `${sp.callsign} (YOU)` : sp.callsign;

      const bars = document.createElement('span');
      bars.className = 'voice-bars';
      const litCount = Math.min(5, Math.max(1, Math.round(sp.level * 5)));
      for (let b = 0; b < 5; b++) {
        const bar = document.createElement('span');
        bar.className = b < litCount ? 'voice-bar lit' : 'voice-bar';
        bars.appendChild(bar);
      }

      pill.append(chTag, nameEl, bars);
      spFrag.appendChild(pill);
    }
    this.voiceSpeakersEl.replaceChildren(spFrag);

    // 2. Local Voice Status Pill
    const chLabel =
      voice.channel === 'proximity' ? 'PROX' : voice.channel === 'all' ? 'ALL' : 'TEAM';
    let stateText = `[${voice.pttKeyLabel}] PTT`;
    let stateCls = '';
    if (!voice.enabled) {
      stateText = 'VOICE OFF';
      stateCls = 'muted';
    } else if (voice.deafened) {
      stateText = 'DEAFENED';
      stateCls = 'muted';
    } else if (voice.mutedSelf) {
      stateText = 'MIC MUTED';
      stateCls = 'muted';
    } else if (voice.transmitting) {
      stateText = 'TX ●';
      stateCls = 'tx';
    } else if (voice.micState === 'denied') {
      stateText = 'MIC DENIED';
      stateCls = 'warn';
    } else if (voice.micState === 'no_device') {
      stateText = 'LISTEN ONLY';
      stateCls = 'warn';
    } else if (voice.micState === 'insecure_context') {
      stateText = 'HTTPS REQ';
      stateCls = 'warn';
    } else if (voice.micState === 'unsupported') {
      stateText = 'LISTEN ONLY';
      stateCls = 'warn';
    } else if (voice.inputMode === 'vad') {
      stateText = 'OPEN MIC';
      stateCls = 'ready';
    }

    this.setClass(
      this.voiceLocalEl,
      `hud-panel hud-voice-local visible${stateCls ? ' ' + stateCls : ''}`
    );
    const localFrag = document.createDocumentFragment();
    const chEl = document.createElement('span');
    chEl.className = `voice-ch-tag ${voice.channel}`;
    chEl.textContent = chLabel;
    const stEl = document.createElement('span');
    stEl.className = 'voice-local-state';
    stEl.textContent = stateText;
    const peersEl = document.createElement('span');
    peersEl.className = 'voice-local-peers';
    peersEl.textContent = `VOICE ${voice.connectedPeers}/${voice.eligiblePeers}`;
    localFrag.append(chEl, stEl, peersEl);
    this.voiceLocalEl.replaceChildren(localFrag);
  }
}
