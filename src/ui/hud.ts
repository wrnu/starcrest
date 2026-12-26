import {
  ARMOR_CLASS_ORDER,
  ARMOR_CLASSES,
  BELT_GRENADES,
  PACK_ORDER,
  PACKS,
  WEAPONS,
} from '../game/config';
import type {
  ArmorClassId,
  FlagStatus,
  HudSnapshot,
  MinimapSnapshot,
  PackId,
  Team,
} from '../game/types';

export interface HudCallbacks {
  onSelectLoadout?: (armorClass: ArmorClassId, pack: PackId) => void;
  onCloseTerminal?: () => void;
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
      // Horizontal ticks & mil-dots
      els.push(`<line x1="${300 - d}" y1="${300 - len}" x2="${300 - d}" y2="${300 + len}" stroke="rgba(110,238,255,0.75)" stroke-width="1"/>`);
      els.push(`<line x1="${300 + d}" y1="${300 - len}" x2="${300 + d}" y2="${300 + len}" stroke="rgba(110,238,255,0.75)" stroke-width="1"/>`);
      els.push(`<circle cx="${300 - d}" cy="300" r="${dotR}" fill="rgba(140,248,255,0.9)"/>`);
      els.push(`<circle cx="${300 + d}" cy="300" r="${dotR}" fill="rgba(140,248,255,0.9)"/>`);
      // Vertical ticks & mil-dots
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

export class HudRenderer {
  private readonly root: HTMLElement;
  private readonly callbacks: HudCallbacks;
  private readonly iffLayerEl: HTMLElement;
  private readonly lowHealthEl: HTMLElement;
  private readonly shieldBorderEl: HTMLElement;
  private readonly speedLinesEl: HTMLElement;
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
  private readonly badgeCamEl: HTMLElement;
  private readonly classBadgeEl: HTMLElement;
  private readonly packRowEl: HTMLElement;
  private readonly beltRowEl: HTMLElement;
  private readonly healthValEl: HTMLElement;
  private readonly healthFillEl: HTMLElement;
  private readonly energyValEl: HTMLElement;
  private readonly energyFillEl: HTMLElement;
  private readonly boundaryEl: HTMLElement;
  private readonly hitmarkerEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly feedEl: HTMLElement;
  private readonly commsEl: HTMLElement;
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
  private readonly minimapCanvas: HTMLCanvasElement;
  private readonly minimapCtx: CanvasRenderingContext2D | null;
  private readonly minimapLabelEl: HTMLElement;
  private readonly weaponSlotEls: Array<{ el: HTMLElement; labelEl: HTMLElement; ammoEl: HTMLElement }> = [];
  private readonly iffPool: HTMLElement[] = [];
  private selectedMenuClass: ArmorClassId = 'medium';
  private selectedMenuPack: PackId = 'shield';
  private terminalMenuWasOpen = false;
  private lastFeedSignature = '';
  private lastScoreboardSignature = '';

  constructor(root: HTMLElement, callbacks: HudCallbacks = {}) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = `
      <div class="hud-low-health" id="hud-low-health"></div>
      <div class="hud-shield-border" id="hud-shield-border"></div>
      <div class="hud-speed-lines" id="hud-speed-lines">${buildSpeedLinesSvg()}</div>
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

      <div class="hud-panel hud-top-bar">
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

      <div class="hud-panel hud-net-pill" id="hud-net-pill">
        <span class="net-ping" id="hud-net-ping">PING 0ms</span>
        <span class="net-sep">&bull;</span>
        <span class="net-room" id="hud-net-room">ROOM ----</span>
        <span class="net-nobots" id="hud-net-nobots">NO BOTS</span>
      </div>

      <div class="net-status-banner" id="hud-net-banner"></div>
      <div class="boundary-warning" id="hud-boundary">OUT OF BOUNDS &mdash; RETURNING TO VALLEY</div>
      <div class="banner-toast" id="hud-banner"></div>
      <div class="accolade-toast" id="hud-accolade">
        <div class="accolade-title" id="hud-accolade-title"></div>
        <div class="accolade-sub" id="hud-accolade-sub"></div>
      </div>
      <div class="terminal-prompt" id="hud-terminal-prompt"></div>
      <div class="respawn-banner" id="hud-respawn"></div>

      <div class="damage-arc-wrap" id="hud-damage-arc">
        <div class="damage-arc-chevron"></div>
      </div>
      <div class="crosshair"><div class="crosshair-dot"></div></div>
      <div class="hitmarker" id="hud-hitmarker"></div>

      <div class="hud-feed" id="hud-feed"></div>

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
        <div class="comms-title">TACTICAL RADIO [V]</div>
        <div class="comms-row"><kbd>S</kbd> Scrap!</div>
        <div class="comms-row"><kbd>C</kbd> I have the flag—cover me!</div>
        <div class="comms-row"><kbd>D</kbd> Defend our flag!</div>
        <div class="comms-row"><kbd>G</kbd> Repair our generator!</div>
        <div class="comms-row"><kbd>A</kbd> Attack their base!</div>
        <div class="comms-row"><kbd>F</kbd> Flag is loose—grab it!</div>
        <div class="comms-row"><kbd>T</kbd> Thanks—owe you one!</div>
        <div class="comms-row"><kbd>H</kbd> Need cover, coming in hot!</div>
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
          <div class="bar-label"><span>JET ENERGY</span><span id="hud-en-val">100</span></div>
          <div class="bar-track"><div class="bar-fill energy" id="hud-en-fill" style="width:100%"></div></div>
        </div>
        <div class="gear-row">
          <span class="gear-pill" id="hud-pack-row">[Q] SHIELD PACK</span>
          <span class="gear-pill" id="hud-belt-row">[G] FRAG x3</span>
        </div>
        <div class="bar-label" style="margin-top:2px;color:#8cbeb0;">
          <span>[Z] Zoom &bull; [C] Cam &bull; [F] Pass &bull; [F3] Stats</span>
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
        </div>
      </div>

      <div class="hud-panel hud-weapons" id="hud-weapons"></div>

      <div class="hud-panel hud-telemetry" id="hud-telemetry"></div>

      <div class="hud-panel hud-terminal-menu" id="hud-terminal-menu">
        <div class="term-header">
          <span>INVENTORY TERMINAL // LOADOUT CONFIGURATION</span>
          <button type="button" class="mini-btn" id="term-close-btn">CLOSE [E]</button>
        </div>
        <div class="term-section-label">ARMOR CLASS</div>
        <div class="term-class-grid" id="term-class-grid"></div>
        <div class="term-section-label">ACTIVE PACK [Q]</div>
        <div class="term-pack-grid" id="term-pack-grid"></div>
        <div class="term-actions">
          <button type="button" class="primary-btn" id="term-apply-btn">EQUIP LOADOUT</button>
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
    this.speedLinesEl = this.root.querySelector('#hud-speed-lines') as HTMLElement;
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
    this.badgeCamEl = this.root.querySelector('#badge-cam') as HTMLElement;
    this.classBadgeEl = this.root.querySelector('#hud-class-badge') as HTMLElement;
    this.packRowEl = this.root.querySelector('#hud-pack-row') as HTMLElement;
    this.beltRowEl = this.root.querySelector('#hud-belt-row') as HTMLElement;
    this.healthValEl = this.root.querySelector('#hud-hp-val') as HTMLElement;
    this.healthFillEl = this.root.querySelector('#hud-hp-fill') as HTMLElement;
    this.energyValEl = this.root.querySelector('#hud-en-val') as HTMLElement;
    this.energyFillEl = this.root.querySelector('#hud-en-fill') as HTMLElement;
    this.boundaryEl = this.root.querySelector('#hud-boundary') as HTMLElement;
    this.hitmarkerEl = this.root.querySelector('#hud-hitmarker') as HTMLElement;
    this.bannerEl = this.root.querySelector('#hud-banner') as HTMLElement;
    this.feedEl = this.root.querySelector('#hud-feed') as HTMLElement;
    this.commsEl = this.root.querySelector('#hud-comms') as HTMLElement;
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
    this.minimapCanvas = this.root.querySelector('#hud-minimap-canvas') as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d');
    this.minimapLabelEl = this.root.querySelector('#hud-minimap-label') as HTMLElement;

    // Build 3 dynamic weapon slots ([1], [2], [3])
    const weaponsEl = this.root.querySelector('#hud-weapons') as HTMLElement;
    for (let i = 0; i < 3; i++) {
      const row = document.createElement('div');
      row.className = 'weapon-slot';
      const labelSpan = document.createElement('span');
      const ammoSpan = document.createElement('span');
      ammoSpan.className = 'weapon-ammo';
      row.append(labelSpan, ammoSpan);
      weaponsEl.appendChild(row);
      this.weaponSlotEls.push({ el: row, labelEl: labelSpan, ammoEl: ammoSpan });
    }

    // Build interactive Inventory Terminal Loadout cards
    this.buildTerminalMenuDom();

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

  private buildTerminalMenuDom(): void {
    const classGrid = this.root.querySelector('#term-class-grid') as HTMLElement;
    const packGrid = this.root.querySelector('#term-pack-grid') as HTMLElement;
    const applyBtn = this.root.querySelector('#term-apply-btn') as HTMLButtonElement;
    const closeBtn = this.root.querySelector('#term-close-btn') as HTMLButtonElement;

    const refreshSelection = (): void => {
      classGrid.querySelectorAll<HTMLElement>('.term-card').forEach((card) => {
        card.classList.toggle('selected', card.dataset.classId === this.selectedMenuClass);
      });
      packGrid.querySelectorAll<HTMLElement>('.term-pack-btn').forEach((btn) => {
        btn.classList.toggle('selected', btn.dataset.packId === this.selectedMenuPack);
      });
    };

    for (const cid of ARMOR_CLASS_ORDER) {
      const cfg = ARMOR_CLASSES[cid];
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'term-card';
      card.dataset.classId = cid;
      const wList = cfg.defaultWeapons.map((w) => WEAPONS[w].name).join(' · ');
      const title = document.createElement('div');
      title.className = 'term-card-title';
      title.textContent = `${cid.toUpperCase()} — ${cfg.name.toUpperCase()}`;
      const stats = document.createElement('div');
      stats.className = 'term-card-stats';
      stats.textContent = `${cfg.maxHealth} HP • ${cfg.maxEnergy} EN • ${cfg.maxSkiSpeed} m/s`;
      const wpns = document.createElement('div');
      wpns.className = 'term-card-wpns';
      wpns.textContent = `${wList} | ${BELT_GRENADES[cfg.beltGrenade].name}`;
      card.append(title, stats, wpns);
      card.addEventListener('click', () => {
        this.selectedMenuClass = cid;
        this.selectedMenuPack = cfg.defaultPack;
        refreshSelection();
      });
      classGrid.appendChild(card);
    }

    for (const pid of PACK_ORDER) {
      const pcfg = PACKS[pid];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'term-pack-btn';
      btn.dataset.packId = pid;
      btn.textContent = pcfg.name.toUpperCase();
      btn.addEventListener('click', () => {
        this.selectedMenuPack = pid;
        refreshSelection();
      });
      packGrid.appendChild(btn);
    }

    applyBtn.addEventListener('click', () => {
      this.callbacks.onSelectLoadout?.(this.selectedMenuClass, this.selectedMenuPack);
    });
    closeBtn.addEventListener('click', () => {
      this.callbacks.onCloseTerminal?.();
    });
    refreshSelection();
  }

  private renderMinimap(mm: MinimapSnapshot): void {
    const ctx = this.minimapCtx;
    if (!ctx) return;
    const W = this.minimapCanvas.width;
    const H = this.minimapCanvas.height;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const scale = (W * 0.45) / 560; // Covers ~560m radius around player

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(6, 16, 22, 0.84)';
    ctx.beginPath();
    ctx.arc(cx, cy, W * 0.48, 0, Math.PI * 2);
    ctx.fill();

    // Radar detection range ring
    const rangePx = Math.min(W * 0.46, mm.radarRange * scale);
    ctx.strokeStyle = mm.radarOnline ? 'rgba(69, 255, 154, 0.35)' : 'rgba(255, 92, 92, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, rangePx, 0, Math.PI * 2);
    ctx.stroke();

    // Rotate blips into player-heading-up space
    const cosY = Math.cos(mm.playerYaw);
    const sinY = Math.sin(mm.playerYaw);

    for (let i = 0; i < mm.blips.length; i++) {
      const b = mm.blips[i];
      const dx = b.x - mm.playerX;
      const dz = b.z - mm.playerZ;
      // Forward is (-sinY, -cosY), Right is (cosY, -sinY)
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
      } else if (b.kind === 'flag_crimson' || b.kind === 'flag_azure') {
        ctx.fillStyle = b.kind === 'flag_crimson' ? '#ff6470' : '#52e5ff';
        ctx.fillRect(sx - 3, sy - 3, 6, 6);
      } else if (b.kind === 'gen_crimson' || b.kind === 'gen_azure') {
        ctx.strokeStyle = b.online ? '#ffdf6b' : '#ff3c4e';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(sx - 3.5, sy - 3.5, 7, 7);
      } else if (b.kind === 'terminal') {
        ctx.fillStyle = b.online ? '#52ffb8' : '#803038';
        ctx.fillRect(sx - 2, sy - 2, 4, 4);
      }
    }

    // Center player chevron
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx + 3.5, cy + 4);
    ctx.lineTo(cx, cy + 2);
    ctx.lineTo(cx - 3.5, cy + 4);
    ctx.closePath();
    ctx.fill();

    this.minimapLabelEl.textContent = mm.radarOnline
      ? `RADAR ${mm.radarRange}m`
      : `RADAR OFFLINE (${mm.radarRange}m)`;
    this.minimapLabelEl.style.color = mm.radarOnline ? '#8ef5c8' : '#ff7b85';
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

  render(snap: HudSnapshot): void {
    this.lowHealthEl.style.opacity =
      snap.lowHealthAlpha > 0.01 ? snap.lowHealthAlpha.toFixed(3) : '0';
    this.shieldBorderEl.className =
      snap.pack === 'shield' && snap.packActive ? 'hud-shield-border visible' : 'hud-shield-border';
    this.speedLinesEl.style.opacity =
      snap.speedLinesAlpha > 0.01 ? snap.speedLinesAlpha.toFixed(3) : '0';

    // Tactical Mil-Dot Optical Scope Zoom overlay ([Z])
    if (snap.zoomLevel > 1) {
      const tel = snap.scopeTelemetry;
      const zoomCls = snap.zoomLevel >= 5 ? 'zoom-50' : 'zoom-25';
      this.scopeOverlayEl.className = `hud-scope-overlay visible ${zoomCls}`;
      this.scopeMagEl.textContent = `${snap.zoomLevel.toFixed(1)}x OPTIC`;
      const hdgStr = String(tel ? tel.headingDeg : 0).padStart(3, '0');
      const pitchVal = tel ? tel.pitchDeg : 0;
      const elvStr = `${pitchVal >= 0 ? '+' : ''}${pitchVal}°`;
      this.scopeHdgEl.textContent = `HDG ${hdgStr}°`;
      this.scopeElvEl.textContent = `ELV ${elvStr}`;

      if (tel && tel.targetKind === 'actor' && tel.distance != null) {
        const teamCls = tel.targetTeam === 'crimson_talon' ? 'crimson' : 'azure';
        const nm = (tel.targetName ?? 'TARGET').toUpperCase();
        this.scopeRangeEl.className = `scope-range target-${teamCls}`;
        this.scopeRangeEl.textContent = `TGT ${Math.round(tel.distance)}m • ${Math.round(tel.targetSpeed ?? 0)} m/s • ${nm}`;
      } else if (tel && tel.targetKind === 'structure' && tel.distance != null) {
        const teamCls = tel.targetTeam === 'crimson_talon' ? 'crimson' : 'azure';
        const hpTxt = tel.targetHealthPct != null ? ` ${tel.targetHealthPct}%` : '';
        this.scopeRangeEl.className = `scope-range target-${teamCls}`;
        this.scopeRangeEl.textContent = `STR ${Math.round(tel.distance)}m • ${tel.targetName ?? 'BASE'}${hpTxt}`;
      } else if (tel && tel.targetKind === 'terrain' && tel.distance != null) {
        const dy = Math.round(tel.elevationDelta ?? 0);
        const dyStr = `${dy >= 0 ? '+' : ''}${dy}m`;
        this.scopeRangeEl.className = 'scope-range';
        this.scopeRangeEl.textContent = `TER ${Math.round(tel.distance)}m • ΔY ${dyStr}`;
      } else {
        this.scopeRangeEl.className = 'scope-range muted';
        this.scopeRangeEl.textContent = 'RNG >900m';
      }

      if (snap.weapon === 'laser' && tel) {
        this.scopeChargeLabelEl.textContent =
          tel.laserEstDamage > 0
            ? `CHG ${tel.laserChargePct}% • ${tel.laserEstDamage} DMG`
            : `LOW EN ${tel.laserChargePct}% • 0 DMG`;
        this.scopeChargeFillEl.style.width = `${tel.laserChargePct}%`;
        this.scopeChargeFillEl.className =
          tel.laserEstDamage > 0 ? 'scope-charge-fill ready' : 'scope-charge-fill low';
      } else {
        const wCfg = WEAPONS[snap.weapon];
        const ammoCount = snap.ammo[snap.weapon] ?? 0;
        this.scopeChargeLabelEl.textContent = `${(wCfg?.name ?? snap.weapon).toUpperCase()} • ${ammoCount}`;
        this.scopeChargeFillEl.style.width = `${Math.min(100, Math.round((ammoCount / Math.max(1, wCfg?.maxAmmo ?? 24)) * 100))}%`;
        this.scopeChargeFillEl.className = 'scope-charge-fill';
      }
    } else {
      this.scopeOverlayEl.className = 'hud-scope-overlay';
    }

    // Ballistic Velocity Lead Caret (STARCREST-056)
    const lead = snap.leadCaret;
    if (lead && lead.visible) {
      this.leadCaretEl.style.display = 'block';
      this.leadCaretEl.style.transform = `translate3d(${lead.screenX.toFixed(1)}px, ${lead.screenY.toFixed(1)}px, 0) translate(-50%, -50%) rotate(45deg)`;
      this.leadCaretEl.style.opacity = (0.45 + lead.confidence * 0.45).toFixed(2);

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
        this.leadTickEl.style.display = 'block';
        this.leadTickEl.style.width = `${tickLen.toFixed(1)}px`;
        this.leadTickEl.style.transform = `translate3d(${startX.toFixed(1)}px, ${startY.toFixed(1)}px, 0) rotate(${ang.toFixed(1)}deg)`;
      } else {
        this.leadTickEl.style.display = 'none';
      }
    } else {
      this.leadCaretEl.style.display = 'none';
      this.leadTickEl.style.display = 'none';
    }

    if (snap.damageIndicatorTimer > 0) {
      const alpha = Math.min(1, snap.damageIndicatorTimer / 0.85);
      const deg = (snap.damageIndicatorAngle * 180) / Math.PI;
      this.damageArcEl.style.opacity = alpha.toFixed(3);
      this.damageArcEl.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    } else {
      this.damageArcEl.style.opacity = '0';
    }

    // Score, flags, base generator power pills & timer
    this.ctScoreEl.textContent = String(snap.score.crimson_talon);
    this.asScoreEl.textContent = String(snap.score.azure_spire);
    this.ctFlagEl.textContent = formatFlagPill(snap.flagStatus.crimson_talon);
    this.asFlagEl.textContent = formatFlagPill(snap.flagStatus.azure_spire);
    if (snap.basePower) {
      this.ctGenEl.textContent = snap.basePower.crimsonGeneratorOnline
        ? `GEN ${snap.basePower.crimsonGeneratorHpPct}%`
        : 'GEN OFF';
      this.ctGenEl.className = snap.basePower.crimsonGeneratorOnline ? 'gen-pill online' : 'gen-pill offline';
      this.asGenEl.textContent = snap.basePower.azureGeneratorOnline
        ? `GEN ${snap.basePower.azureGeneratorHpPct}%`
        : 'GEN OFF';
      this.asGenEl.className = snap.basePower.azureGeneratorOnline ? 'gen-pill online' : 'gen-pill offline';
    }
    this.timerEl.textContent = formatTimer(snap.matchTimeRemaining);

    // Multiplayer status pill
    if (snap.net && snap.net.mode === 'multiplayer') {
      this.netPillEl.className = 'hud-panel hud-net-pill visible';
      this.netPingEl.textContent = `PING ${Math.round(snap.net.pingMs)}ms`;
      this.netRoomEl.textContent = `ROOM ${snap.net.roomCode || '----'}`;
      this.netNoBotsEl.style.display = snap.net.botBackfill ? 'none' : 'inline-block';

      if (snap.net.state === 'disconnected') {
        this.netBannerEl.textContent = 'DISCONNECTED — PRESS ESC TO RETURN TO LOBBY';
        this.netBannerEl.className = 'net-status-banner visible danger';
      } else if (snap.net.state === 'reconnecting') {
        this.netBannerEl.textContent = (snap.net.disconnectReason || 'RECONNECTING...').toUpperCase();
        this.netBannerEl.className = 'net-status-banner visible warn';
      } else if (snap.net.disconnectReason) {
        this.netBannerEl.textContent = snap.net.disconnectReason.toUpperCase();
        this.netBannerEl.className = 'net-status-banner visible warn';
      } else {
        this.netBannerEl.className = 'net-status-banner';
      }
    } else {
      this.netPillEl.className = 'hud-panel hud-net-pill';
      this.netBannerEl.className = 'net-status-banner';
    }

    // Speed & state badges
    this.speedMsEl.textContent = String(Math.round(snap.speedMs));
    this.speedKmhEl.textContent = String(Math.round(snap.speedKmh));
    this.badgeSkiEl.className = snap.skiing ? 'badge ski-active' : 'badge';
    this.badgeJetEl.className = snap.jetting ? 'badge jet-active' : 'badge';
    this.badgeAirEl.className = snap.airborne ? 'badge air-active' : 'badge';
    this.badgeFlagEl.style.display = snap.carryingEnemyFlag ? 'inline-block' : 'none';
    this.badgeFlagEl.className = 'badge flag-active';
    this.badgeCamEl.textContent = snap.cameraMode === '3p' ? '3P CAM' : '1P CAM';

    // Vitals, Armor Class, Pack, Belt Grenades
    const clsCfg = ARMOR_CLASSES[snap.armorClass] ?? ARMOR_CLASSES.medium;
    this.classBadgeEl.textContent = `${snap.armorClass.toUpperCase()} // ${clsCfg.name.toUpperCase()}`;
    const hpPct = Math.max(0, Math.min(100, (snap.health / Math.max(1, snap.maxHealth)) * 100));
    const enPct = Math.max(0, Math.min(100, (snap.energy / Math.max(1, snap.maxEnergy)) * 100));
    this.healthValEl.textContent = `${Math.ceil(snap.health)}/${snap.maxHealth}`;
    this.healthFillEl.style.width = `${hpPct}%`;
    this.energyValEl.textContent = String(Math.round(snap.energy));
    this.energyFillEl.style.width = `${enPct}%`;
    this.muteBadgeEl.textContent = snap.muted ? 'MUTED' : 'SFX ON';

    const packName = PACKS[snap.pack]?.name.toUpperCase() ?? 'PACK';
    const packStatus = snap.packActive
      ? 'ACTIVE'
      : snap.packCooldown > 0.1
        ? `${snap.packCooldown.toFixed(0)}s`
        : 'READY';
    this.packRowEl.textContent = `[Q] ${packName} (${packStatus})`;
    this.packRowEl.className = snap.packActive ? 'gear-pill active' : 'gear-pill';

    const beltName = snap.beltGrenadeKind === 'impulse' ? 'NITRON' : 'FRAG';
    this.beltRowEl.textContent = `[G] ${beltName} x${snap.beltGrenades}`;

    // Inventory Terminal prompt & interactive Loadout Menu
    if (snap.terminalPrompt?.visible && !snap.terminalPrompt.menuOpen) {
      this.terminalPromptEl.className = snap.terminalPrompt.powered
        ? 'terminal-prompt visible powered'
        : 'terminal-prompt visible offline';
      this.terminalPromptEl.textContent = snap.terminalPrompt.powered
        ? '[E] INVENTORY TERMINAL — SWITCH CLASS / PACK'
        : 'TERMINAL OFFLINE — REPAIR BASE GENERATOR';
    } else {
      this.terminalPromptEl.className = 'terminal-prompt';
    }

    const menuOpen = Boolean(snap.terminalPrompt?.menuOpen);
    if (menuOpen && !this.terminalMenuWasOpen) {
      this.selectedMenuClass = snap.armorClass;
      this.selectedMenuPack = snap.pack;
      this.terminalMenuEl.querySelectorAll<HTMLElement>('.term-card').forEach((c) => {
        c.classList.toggle('selected', c.dataset.classId === this.selectedMenuClass);
      });
      this.terminalMenuEl.querySelectorAll<HTMLElement>('.term-pack-btn').forEach((b) => {
        b.classList.toggle('selected', b.dataset.packId === this.selectedMenuPack);
      });
    }
    this.terminalMenuWasOpen = menuOpen;
    this.terminalMenuEl.className = menuOpen
      ? 'hud-panel hud-terminal-menu visible'
      : 'hud-panel hud-terminal-menu';

    // Warnings, hitmarkers, banners
    this.boundaryEl.className = snap.outOfBounds
      ? 'boundary-warning visible'
      : 'boundary-warning';

    if (snap.hitmarkerTimer > 0 || snap.killConfirmTimer > 0) {
      if (snap.hitmarkerAirshot) {
        this.hitmarkerEl.className = 'hitmarker active airshot';
      } else if (snap.killConfirmTimer > 0) {
        this.hitmarkerEl.className = 'hitmarker active kill';
      } else {
        this.hitmarkerEl.className = 'hitmarker active';
      }
    } else {
      this.hitmarkerEl.className = 'hitmarker';
    }

    if (snap.bannerTimer > 0 && snap.bannerText) {
      this.bannerEl.textContent = snap.bannerText;
      this.bannerEl.className = 'banner-toast visible';
    } else {
      this.bannerEl.className = 'banner-toast';
    }

    if (snap.accolade && snap.accolade.timeLeft > 0) {
      this.accoladeTitleEl.textContent = snap.accolade.label;
      this.accoladeSubEl.textContent = snap.accolade.subtext;
      const fadeAlpha = snap.accolade.timeLeft < 0.45 ? snap.accolade.timeLeft / 0.45 : 1;
      this.accoladeEl.style.opacity = fadeAlpha.toFixed(3);
      this.accoladeEl.className = `accolade-toast visible tier-${snap.accolade.tier}`;
    } else {
      this.accoladeEl.style.opacity = '0';
      this.accoladeEl.className = 'accolade-toast';
    }

    if (!snap.alive) {
      this.respawnEl.textContent = `ELIMINATED — RESPAWNING IN ${snap.respawnTimer.toFixed(1)}s ([E] SWITCH LOADOUT)`;
      this.respawnEl.className = 'respawn-banner visible';
    } else {
      this.respawnEl.className = 'respawn-banner';
    }

    // Dynamic 3-slot Weapons list
    for (let i = 0; i < 3; i++) {
      const wid = snap.loadoutSlots[i];
      const slot = this.weaponSlotEls[i];
      if (!slot || !wid) continue;
      const cfg = WEAPONS[wid];
      slot.el.className = wid === snap.weapon ? 'weapon-slot active' : 'weapon-slot';
      slot.labelEl.textContent = `[${i + 1}] ${cfg.name}`;
      slot.ammoEl.textContent = String(snap.ammo[wid] ?? 0);
    }

    // Tactical Minimap
    if (snap.minimap) {
      this.renderMinimap(snap.minimap);
    }

    // Live Trooper Tactical Comms Banner
    if (snap.activeComm) {
      const c = snap.activeComm;
      const teamCls = c.team === 'crimson_talon' ? 'crimson' : 'azure';
      this.tacticalCommEl.className = `hud-panel hud-tactical-comm visible ${teamCls}`;
      this.tacticalCommSpeakerEl.textContent = c.speakerName.toUpperCase();
      this.tacticalCommRoleEl.textContent = `// ${c.role === 'player' ? 'VANGUARD' : c.role.toUpperCase()}`;
      this.tacticalCommTextEl.textContent = `"${c.text}"`;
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
      this.tacticalCommEl.className = 'hud-panel hud-tactical-comm';
    }

    this.commsEl.className = snap.commsOpen
      ? 'hud-panel hud-comms visible'
      : 'hud-panel hud-comms';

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

    // 3D-projected IFF markers
    const count = Math.min(snap.iffMarkers.length, this.iffPool.length);
    for (let i = 0; i < count; i++) {
      const m = snap.iffMarkers[i];
      const el = this.iffPool[i];
      el.style.display = 'flex';
      el.className = `iff-marker ${m.kind}`;
      el.style.left = `${m.screenX}px`;
      el.style.top = `${m.screenY}px`;
      const lbl = el.firstElementChild as HTMLElement;
      lbl.textContent = `${m.label} ${Math.round(m.distance)}m`;
    }
    for (let i = count; i < this.iffPool.length; i++) {
      this.iffPool[i].style.display = 'none';
    }

    // Compact live F3 Telemetry Overlay
    if (snap.telemetryOverlay) {
      const t = snap.telemetryOverlay;
      this.telemetryEl.className = 'hud-panel hud-telemetry visible';
      this.telemetryEl.textContent =
        `TELEMETRY [F3]  FPS ${t.fps} (p95 ${t.frameTimeMsP95.toFixed(1)}ms) | ` +
        `DC ${t.drawCalls} | TRIS ${(t.triangles / 1000).toFixed(1)}k | ` +
        `STUT ${t.stutters33ms} | PING ${t.pingMs}ms\n` +
        `CLASS ${t.armorClass.toUpperCase()} | WPN ${t.weapon.toUpperCase()} | ` +
        `ACC ${t.accuracyPct.toFixed(0)}% | PEAK ${t.peakSpeedMs}m/s | ` +
        `VOICE ${t.voicePlayed}/${t.voicePlayed + t.voiceSuppressed}`;
    } else {
      this.telemetryEl.className = 'hud-panel hud-telemetry';
    }

    // Scoreboard
    this.scoreboardEl.className = snap.scoreboardVisible
      ? 'hud-panel scoreboard-overlay visible'
      : 'hud-panel scoreboard-overlay';
    if (snap.scoreboardVisible) {
      const showPing = snap.net?.mode === 'multiplayer';
      let sbSig = `${showPing ? 'mp' : 'sp'}:`;
      for (let i = 0; i < snap.scoreboard.length; i++) {
        const r = snap.scoreboard[i];
        sbSig += `${r.id}:${r.name}:${r.team}:${r.caps}:${r.kills}:${r.deaths}:${r.pingMs ?? ''}:${r.controller ?? ''};`;
      }
      if (sbSig !== this.lastScoreboardSignature) {
        this.lastScoreboardSignature = sbSig;
        this.renderScoreboardTeam(this.sbCtEl, snap.scoreboard, 'crimson_talon', showPing);
        this.renderScoreboardTeam(this.sbAsEl, snap.scoreboard, 'azure_spire', showPing);
      }
    }
  }
}
