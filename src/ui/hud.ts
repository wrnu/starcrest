import { WEAPON_ORDER, WEAPONS } from '../game/config';
import type { FlagStatus, HudSnapshot, Team } from '../game/types';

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

function buildSpeedLinesSvg(): string {
  // 24 crisp radial edge wind-streaks leaving center sightline 100% clear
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
  private readonly iffLayerEl: HTMLElement;
  private readonly lowHealthEl: HTMLElement;
  private readonly speedLinesEl: HTMLElement;
  private readonly damageArcEl: HTMLElement;
  private readonly ctScoreEl: HTMLElement;
  private readonly asScoreEl: HTMLElement;
  private readonly ctFlagEl: HTMLElement;
  private readonly asFlagEl: HTMLElement;
  private readonly timerEl: HTMLElement;
  private readonly speedMsEl: HTMLElement;
  private readonly speedKmhEl: HTMLElement;
  private readonly badgeSkiEl: HTMLElement;
  private readonly badgeJetEl: HTMLElement;
  private readonly badgeAirEl: HTMLElement;
  private readonly badgeFlagEl: HTMLElement;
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
  private readonly weaponSlots: Map<string, { el: HTMLElement; ammoEl: HTMLElement }> = new Map();
  private readonly iffPool: HTMLElement[] = [];
  private lastFeedSignature = '';

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.innerHTML = `
      <div class="hud-low-health" id="hud-low-health"></div>
      <div class="hud-speed-lines" id="hud-speed-lines">${buildSpeedLinesSvg()}</div>
      <div class="iff-layer" id="hud-iff"></div>

      <div class="hud-panel hud-top-bar">
        <div class="team-score crimson">
          <span>CRIMSON TALON</span>
          <span class="flag-pill" id="hud-ct-flag">HOME</span>
          <span class="score-num" id="hud-ct-score">0</span>
        </div>
        <div class="match-timer" id="hud-timer">10:00</div>
        <div class="team-score azure">
          <span class="score-num" id="hud-as-score">0</span>
          <span class="flag-pill" id="hud-as-flag">HOME</span>
          <span>AZURE SPIRE</span>
        </div>
      </div>

      <div class="boundary-warning" id="hud-boundary">OUT OF BOUNDS &mdash; RETURNING TO VALLEY</div>
      <div class="banner-toast" id="hud-banner"></div>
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
        <div class="comms-row"><kbd>T</kbd> Thanks—owe you one!</div>
        <div class="comms-row"><kbd>A</kbd> Attack their base!</div>
        <div class="comms-row"><kbd>H</kbd> Need cover, coming in hot!</div>
      </div>

      <div class="hud-panel hud-vitals">
        <div class="bar-group">
          <div class="bar-label"><span>ARMOR</span><span id="hud-hp-val">100</span></div>
          <div class="bar-track"><div class="bar-fill health" id="hud-hp-fill" style="width:100%"></div></div>
        </div>
        <div class="bar-group">
          <div class="bar-label"><span>JET ENERGY</span><span id="hud-en-val">100</span></div>
          <div class="bar-track"><div class="bar-fill energy" id="hud-en-fill" style="width:100%"></div></div>
        </div>
        <div class="bar-label" style="margin-top:2px;color:#8cbeb0;">
          <span>[V] Comms &bull; [Tab] Scores</span>
          <span id="hud-mute">SFX ON</span>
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
    this.speedLinesEl = this.root.querySelector('#hud-speed-lines') as HTMLElement;
    this.damageArcEl = this.root.querySelector('#hud-damage-arc') as HTMLElement;
    this.iffLayerEl = this.root.querySelector('#hud-iff') as HTMLElement;
    this.ctScoreEl = this.root.querySelector('#hud-ct-score') as HTMLElement;
    this.asScoreEl = this.root.querySelector('#hud-as-score') as HTMLElement;
    this.ctFlagEl = this.root.querySelector('#hud-ct-flag') as HTMLElement;
    this.asFlagEl = this.root.querySelector('#hud-as-flag') as HTMLElement;
    this.timerEl = this.root.querySelector('#hud-timer') as HTMLElement;
    this.speedMsEl = this.root.querySelector('#hud-speed-ms') as HTMLElement;
    this.speedKmhEl = this.root.querySelector('#hud-speed-kmh') as HTMLElement;
    this.badgeSkiEl = this.root.querySelector('#badge-ski') as HTMLElement;
    this.badgeJetEl = this.root.querySelector('#badge-jet') as HTMLElement;
    this.badgeAirEl = this.root.querySelector('#badge-air') as HTMLElement;
    this.badgeFlagEl = this.root.querySelector('#badge-flag') as HTMLElement;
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
    this.tacticalCommBars = Array.from(this.root.querySelectorAll('#tcomm-wave span')) as HTMLElement[];
    this.scoreboardEl = this.root.querySelector('#hud-scoreboard') as HTMLElement;
    this.sbCtEl = this.root.querySelector('#sb-ct-rows') as HTMLElement;
    this.sbAsEl = this.root.querySelector('#sb-as-rows') as HTMLElement;
    this.respawnEl = this.root.querySelector('#hud-respawn') as HTMLElement;
    this.muteBadgeEl = this.root.querySelector('#hud-mute') as HTMLElement;

    const weaponsEl = this.root.querySelector('#hud-weapons') as HTMLElement;
    for (const id of WEAPON_ORDER) {
      const cfg = WEAPONS[id];
      const row = document.createElement('div');
      row.className = 'weapon-slot';
      row.innerHTML = `<span>[${cfg.key}] ${cfg.name}</span><span class="weapon-ammo">${cfg.maxAmmo}</span>`;
      weaponsEl.appendChild(row);
      this.weaponSlots.set(id, {
        el: row,
        ammoEl: row.querySelector('.weapon-ammo') as HTMLElement,
      });
    }

    for (let i = 0; i < 16; i++) {
      const el = document.createElement('div');
      el.className = 'iff-marker';
      el.style.display = 'none';
      el.innerHTML = `<span class="iff-label"></span><div class="iff-chevron"></div>`;
      this.iffLayerEl.appendChild(el);
      this.iffPool.push(el);
    }
  }

  render(snap: HudSnapshot): void {
    // Low-health crimson radial pulse & high-speed wind-lines
    this.lowHealthEl.style.opacity = snap.lowHealthAlpha > 0.01 ? snap.lowHealthAlpha.toFixed(3) : '0';
    this.speedLinesEl.style.opacity = snap.speedLinesAlpha > 0.01 ? snap.speedLinesAlpha.toFixed(3) : '0';

    // Directional crimson damage arc rotated around reticle
    if (snap.damageIndicatorTimer > 0) {
      const alpha = Math.min(1, snap.damageIndicatorTimer / 0.85);
      const deg = (snap.damageIndicatorAngle * 180) / Math.PI;
      this.damageArcEl.style.opacity = alpha.toFixed(3);
      this.damageArcEl.style.transform = `translate(-50%, -50%) rotate(${deg.toFixed(1)}deg)`;
    } else {
      this.damageArcEl.style.opacity = '0';
    }

    // Score & timer
    this.ctScoreEl.textContent = String(snap.score.crimson_talon);
    this.asScoreEl.textContent = String(snap.score.azure_spire);
    this.ctFlagEl.textContent = formatFlagPill(snap.flagStatus.crimson_talon);
    this.asFlagEl.textContent = formatFlagPill(snap.flagStatus.azure_spire);
    this.timerEl.textContent = formatTimer(snap.matchTimeRemaining);

    // Speed & state badges
    this.speedMsEl.textContent = String(Math.round(snap.speedMs));
    this.speedKmhEl.textContent = String(Math.round(snap.speedKmh));
    this.badgeSkiEl.className = snap.skiing ? 'badge ski-active' : 'badge';
    this.badgeJetEl.className = snap.jetting ? 'badge jet-active' : 'badge';
    this.badgeAirEl.className = snap.airborne ? 'badge air-active' : 'badge';
    this.badgeFlagEl.style.display = snap.carryingEnemyFlag ? 'inline-block' : 'none';
    this.badgeFlagEl.className = 'badge flag-active';

    // Vitals
    const hpPct = Math.max(0, Math.min(100, (snap.health / snap.maxHealth) * 100));
    const enPct = Math.max(0, Math.min(100, (snap.energy / snap.maxEnergy) * 100));
    this.healthValEl.textContent = String(Math.ceil(snap.health));
    this.healthFillEl.style.width = `${hpPct}%`;
    this.energyValEl.textContent = String(Math.round(snap.energy));
    this.energyFillEl.style.width = `${enPct}%`;
    this.muteBadgeEl.textContent = snap.muted ? 'MUTED' : 'SFX ON';

    // Warnings, upgraded hitmarker tiers (white hit / amber-crimson kill / radiant cyan Skyshot), banners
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

    if (!snap.alive) {
      this.respawnEl.textContent = `ELIMINATED — RESPAWNING IN ${snap.respawnTimer.toFixed(1)}s`;
      this.respawnEl.className = 'respawn-banner visible';
    } else {
      this.respawnEl.className = 'respawn-banner';
    }

    // Weapons
    for (const id of WEAPON_ORDER) {
      const slot = this.weaponSlots.get(id);
      if (!slot) continue;
      slot.el.className = id === snap.weapon ? 'weapon-slot active' : 'weapon-slot';
      slot.ammoEl.textContent = String(snap.ammo[id]);
    }

    // Live Trooper Tactical Comms Banner with real-time 7-bar audio waveform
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
        const hPct = Math.max(14, Math.min(100, Math.round((0.15 + c.envelope * 0.85 * w) * 100)));
        this.tacticalCommBars[i].style.height = `${hPct}%`;
      }
    } else {
      this.tacticalCommEl.className = 'hud-panel hud-tactical-comm';
    }

    // Quick-Comms menu
    this.commsEl.className = snap.commsOpen ? 'hud-panel hud-comms visible' : 'hud-panel hud-comms';

    // Event feed
    let feedSig = '';
    for (let i = 0; i < snap.feed.length; i++) {
      feedSig += `${snap.feed[i].id},`;
    }
    if (feedSig !== this.lastFeedSignature) {
      this.lastFeedSignature = feedSig;
      let feedHtml = '';
      for (let i = 0; i < snap.feed.length; i++) {
        const ev = snap.feed[i];
        const cls = ev.kind === 'normal' ? 'feed-item' : `feed-item ${ev.kind}`;
        feedHtml += `<div class="${cls}">${ev.text}</div>`;
      }
      this.feedEl.innerHTML = feedHtml;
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

    // Scoreboard
    this.scoreboardEl.className = snap.scoreboardVisible
      ? 'hud-panel scoreboard-overlay visible'
      : 'hud-panel scoreboard-overlay';
    if (snap.scoreboardVisible) {
      const renderRows = (team: Team) => {
        const rows = snap.scoreboard
          .filter((r) => r.team === team)
          .sort((a, b) => b.caps - a.caps || b.kills - a.kills);
        let html =
          '<div class="sb-row header"><span>NAME</span><span>CAP</span><span>K</span><span>D</span></div>';
        for (const r of rows) {
          html += `<div class="sb-row${r.isPlayer ? ' me' : ''}"><span>${r.name}</span><span>${r.caps}</span><span>${r.kills}</span><span>${r.deaths}</span></div>`;
        }
        return html;
      };
      this.sbCtEl.innerHTML = renderRows('crimson_talon');
      this.sbAsEl.innerHTML = renderRows('azure_spire');
    }
  }
}
