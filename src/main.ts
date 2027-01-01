import './style.css';
import { loadGameAssets } from './game/assets';
import { DEFAULT_AUDIO_SETTINGS } from './game/audio';
import {
  DEFAULT_CONTROLLER_SETTINGS,
  sanitizeControllerSettings,
  type GamepadStatus,
} from './game/gamepad';
import { GameEngine } from './game/engine';
import {
  DEFAULT_KEYBINDS,
  formatKeyCode,
  KEYBIND_LABELS,
  KEYBIND_ORDER,
  loadStoredKeybinds,
  rebindAction,
  RESERVED_KEY_CODES,
  saveKeybinds,
  type KeyAction,
  type KeybindMap,
} from './game/keybinds';
import { getMapDefinition, MAP_ORDER } from './game/maps';
import { getModeDefaults, MODE_META } from './game/modes';
import type {
  AudioSettings,
  BotDifficulty,
  ControllerSettings,
  GameModeId,
  GraphicsQuality,
  MapId,
  MapRotationMode,
  MapVoteState,
  MatchSettings,
  MatchSummaryPayload,
  RoomAdminRole,
  RoomMemberInfo,
  RoomPrivacy,
  RoomSummary,
  RoomUpdatePatch,
  SpatialAudioMode,
  TouchControlsMode,
  VoiceChannelMode,
  VoiceInputMode,
  VoiceMicState,
  VoicePersona,
  VoiceSettings,
} from './game/types';
import { sanitizeVoicePersona } from './game/types';
import { GameWorld } from './game/world';
import {
  loadCachedWrGhost,
  type GhostSourceId,
} from './game/timeTrialGhost';
import {
  buildRoomInviteUrl,
  copyTextToClipboard,
  parseInviteParams,
} from './net/inviteLinks';
import type {
  CareerLeaderboardEntry,
  CareerSortMetric,
  LeaderboardBackend,
  TimeTrialLeaderboardEntry,
} from './net/leaderboard';
import {
  downloadGhostRunJson,
  fetchCareerLeaderboard,
  fetchMyLeaderboardProfile,
  fetchTimeTrialLeaderboard,
  fetchWorldRecordGhost,
  generateMatchId,
  getOrCreatePlayerIdentity,
  GHOST_PREF_STORAGE_KEY,
  loadLocalCareerCache,
  MatchCareerSubmissionGuard,
  recordLocalCareerMatchDelta,
  submitCareerStats,
  submitTimeTrialRun,
} from './net/leaderboardClient';
import {
  getStoredAdminEntry,
  getStoredAdminToken,
  listStoredAdminEntries,
  removeStoredAdminToken,
} from './net/roomAdminStore';
import {
  enterFullscreen,
  isFullscreenActive,
  loadAutoFullscreenPref,
  saveAutoFullscreenPref,
  subscribeFullscreenChange,
  toggleFullscreen,
} from './ui/fullscreen';
import { NetClient } from './net/client';
import { loadStoredVoiceSettings, saveVoiceSettings, sanitizeVoiceSettings } from './net/voiceChat';
import { sanitizeCallsign, sanitizeRoomCode, sanitizeRoomName } from './net/protocol';

const AUDIO_STORAGE_KEY = 'starcrest_audio_v1';
const VOICE_PERSONA_STORAGE_KEY = 'starcrest_voice_persona_v1';
const CALLSIGN_STORAGE_KEY = 'starcrest_callsign_v1';
const LEAD_INDICATOR_STORAGE_KEY = 'starcrest_lead_indicator';
const CONTROLS_STORAGE_KEY = 'starcrest_controls_v1';
const QUALITY_STORAGE_KEY = 'starcrest_quality_v1';
const VISOR_STORAGE_KEY = 'starcrest_visor_v1';

function loadStoredVisor(): boolean {
  try {
    const raw = window.localStorage.getItem(VISOR_STORAGE_KEY);
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
  } catch {
    // ignore
  }
  return true;
}

function saveVisor(enabled: boolean): void {
  try {
    window.localStorage.setItem(VISOR_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

function loadStoredControllerSettings(): ControllerSettings {
  try {
    const raw = window.localStorage.getItem(CONTROLS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONTROLLER_SETTINGS };
    return sanitizeControllerSettings(JSON.parse(raw) as Partial<ControllerSettings>);
  } catch {
    return { ...DEFAULT_CONTROLLER_SETTINGS };
  }
}

function saveControllerSettings(settings: ControllerSettings): void {
  try {
    window.localStorage.setItem(CONTROLS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

function loadStoredQuality(): GraphicsQuality {
  try {
    const raw = window.localStorage.getItem(QUALITY_STORAGE_KEY);
    if (raw === 'high' || raw === 'balanced') return raw;
  } catch {
    // ignore
  }
  const isCoarseMobile =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches &&
    Math.min(window.innerWidth, window.innerHeight) <= 600;
  return isCoarseMobile ? 'balanced' : 'high';
}

function saveQuality(quality: GraphicsQuality): void {
  try {
    window.localStorage.setItem(QUALITY_STORAGE_KEY, quality);
  } catch {
    // ignore
  }
}

function loadStoredLeadIndicator(): boolean {
  try {
    const raw = window.localStorage.getItem(LEAD_INDICATOR_STORAGE_KEY);
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
  } catch {
    // ignore
  }
  return true;
}

function saveLeadIndicator(enabled: boolean): void {
  try {
    window.localStorage.setItem(LEAD_INDICATOR_STORAGE_KEY, enabled ? 'true' : 'false');
  } catch {
    // ignore
  }
}

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const hudRoot = document.getElementById('hud-root') as HTMLElement;

const startOverlay = document.getElementById('start-overlay') as HTMLElement;
const pauseOverlay = document.getElementById('pause-overlay') as HTMLElement;
const endOverlay = document.getElementById('end-overlay') as HTMLElement;
const endTitle = document.getElementById('end-title') as HTMLElement;
const endSummary = document.getElementById('end-summary') as HTMLElement;
const endMapVoteEl = document.getElementById('end-map-vote') as HTMLElement;
const endMapVoteGridEl = document.getElementById('end-map-vote-grid') as HTMLElement;
const endAccoladesEl = document.getElementById('end-accolades') as HTMLElement;
const endStatsTableEl = document.getElementById('end-stats-table') as HTMLElement;
const mpModeFiltersEl = document.getElementById('mp-mode-filters') as HTMLElement;

// v13 Match Setup, Visor, Spectator & Keybinds DOM refs
const soloMapSelect = document.getElementById('solo-map') as HTMLSelectElement;
const soloModeSelect = document.getElementById('solo-mode') as HTMLSelectElement;
const soloDiffSelect = document.getElementById('solo-diff') as HTMLSelectElement;
const soloTeamSizeSelect = document.getElementById('solo-team-size') as HTMLSelectElement;
const soloScoreLimitInput = document.getElementById('solo-score-limit') as HTMLInputElement;
const soloTimeMinInput = document.getElementById('solo-time-min') as HTMLInputElement;
const soloFfCheck = document.getElementById('solo-ff') as HTMLInputElement;
const soloFfVal = document.getElementById('solo-ff-val') as HTMLElement;

const mpMapSelect = document.getElementById('mp-map') as HTMLSelectElement;
const mpModeSelect = document.getElementById('mp-mode') as HTMLSelectElement;
const mpTeamSizeSelect = document.getElementById('mp-team-size') as HTMLSelectElement;
const mpDiffSelect = document.getElementById('mp-diff') as HTMLSelectElement;
const mpScoreLimitInput = document.getElementById('mp-score-limit') as HTMLInputElement;
const mpTimeMinInput = document.getElementById('mp-time-min') as HTMLInputElement;
const mpFfCheck = document.getElementById('mp-ff') as HTMLInputElement;
const mpSpectateBtn = document.getElementById('mp-spectate-btn') as HTMLButtonElement;

const startVisor = document.getElementById('start-visor') as HTMLInputElement;
const pauseVisor = document.getElementById('pause-visor') as HTMLInputElement;
const startVisorVal = document.getElementById('start-visor-val') as HTMLElement;
const pauseVisorVal = document.getElementById('pause-visor-val') as HTMLElement;

const startKeybindsBtn = document.getElementById('start-keybinds-btn') as HTMLButtonElement;
const pauseKeybindsBtn = document.getElementById('pause-keybinds-btn') as HTMLButtonElement;
const keybindsOverlay = document.getElementById('keybinds-overlay') as HTMLElement;
const keybindsListEl = document.getElementById('keybinds-list') as HTMLElement;
const keybindsHintEl = document.getElementById('keybinds-hint') as HTMLElement;
const keybindsResetBtn = document.getElementById('keybinds-reset-btn') as HTMLButtonElement;
const keybindsCloseBtn = document.getElementById('keybinds-close-btn') as HTMLButtonElement;

const soloSpectateToggleBtn = document.getElementById('solo-spectate-toggle-btn') as HTMLButtonElement;
const soloLobbyBtn = document.getElementById('solo-lobby-btn') as HTMLButtonElement;
const mpSpectateToggleBtn = document.getElementById('mp-spectate-toggle-btn') as HTMLButtonElement;

const playBtn = document.getElementById('play-btn') as HTMLButtonElement;
const resumeBtn = document.getElementById('resume-btn') as HTMLButtonElement;
const restartBtn = document.getElementById('restart-btn') as HTMLButtonElement;
const rematchBtn = document.getElementById('rematch-btn') as HTMLButtonElement;
const endCopyInviteBtn = document.getElementById('end-copy-invite-btn') as HTMLButtonElement;
const endLeaveBtn = document.getElementById('end-leave-btn') as HTMLButtonElement;

// Lobby header PLAY NOW & invite card controls (STARCREST-166)
const lobbyPlayNowBtn = document.getElementById('lobby-play-now-btn') as HTMLButtonElement;
const mpInviteCard = document.getElementById('mp-invite-card') as HTMLElement;
const mpInviteCodeEl = document.getElementById('mp-invite-code') as HTMLElement;
const mpInvitePrivacyEl = document.getElementById('mp-invite-privacy') as HTMLElement;
const mpInviteDismissBtn = document.getElementById('mp-invite-dismiss-btn') as HTMLButtonElement;
const mpInviteMetaEl = document.getElementById('mp-invite-meta') as HTMLElement;
const mpInviteJoinBtn = document.getElementById('mp-invite-join-btn') as HTMLButtonElement;
const mpInviteSpectateBtn = document.getElementById('mp-invite-spectate-btn') as HTMLButtonElement;
const mpInviteCopyBtn = document.getElementById('mp-invite-copy-btn') as HTMLButtonElement;
const mpJoinCopyBtn = document.getElementById('mp-join-copy-btn') as HTMLButtonElement;

// Lobby tabs & multiplayer controls
const tabSolo = document.getElementById('tab-solo') as HTMLButtonElement;
const tabMp = document.getElementById('tab-mp') as HTMLButtonElement;
const tabLb = document.getElementById('tab-lb') as HTMLButtonElement;
const panelSolo = document.getElementById('panel-solo') as HTMLElement;
const panelMp = document.getElementById('panel-mp') as HTMLElement;
const panelLb = document.getElementById('panel-lb') as HTMLElement;

// Leaderboards & Ghost Rival DOM refs (STARCREST-168)
const soloGhostRow = document.getElementById('solo-ghost-row') as HTMLElement;
const soloGhostModeSelect = document.getElementById('solo-ghost-mode') as HTMLSelectElement;
const soloGhostHintEl = document.getElementById('solo-ghost-hint') as HTMLElement;
const lbMyCallsignEl = document.getElementById('lb-my-callsign') as HTMLElement;
const lbBackendPillEl = document.getElementById('lb-backend-pill') as HTMLElement;
const lbMyChipsEl = document.getElementById('lb-my-chips') as HTMLElement;
const lbRefreshBtn = document.getElementById('lb-refresh-btn') as HTMLButtonElement;
const lbSubtabTtBtn = document.getElementById('lb-subtab-tt') as HTMLButtonElement;
const lbSubtabCareerBtn = document.getElementById('lb-subtab-career') as HTMLButtonElement;
const lbViewTtEl = document.getElementById('lb-view-tt') as HTMLElement;
const lbViewCareerEl = document.getElementById('lb-view-career') as HTMLElement;
const lbTtMapTabsEl = document.getElementById('lb-tt-map-tabs') as HTMLElement;
const lbWrEyebrowEl = document.getElementById('lb-wr-eyebrow') as HTMLElement;
const lbWrMetaEl = document.getElementById('lb-wr-meta') as HTMLElement;
const lbRaceWrBtn = document.getElementById('lb-race-wr-btn') as HTMLButtonElement;
const lbDownloadWrBtn = document.getElementById('lb-download-wr-btn') as HTMLButtonElement;
const lbTtTableEl = document.getElementById('lb-tt-table') as HTMLElement;
const lbCareerSortTabsEl = document.getElementById('lb-career-sort-tabs') as HTMLElement;
const lbCareerTableEl = document.getElementById('lb-career-table') as HTMLElement;
const lbStatusEl = document.getElementById('lb-status') as HTMLElement;
const endLeaderboardBannerEl = document.getElementById('end-leaderboard-banner') as HTMLElement;
const endLeaderboardBtn = document.getElementById('end-leaderboard-btn') as HTMLButtonElement;

const mpCallsignInput = document.getElementById('mp-callsign') as HTMLInputElement;
const mpQuickPlayBtn = document.getElementById('mp-quickplay-btn') as HTMLButtonElement;
const mpRoomNameInput = document.getElementById('mp-room-name') as HTMLInputElement;
const mpPrivacySelect = document.getElementById('mp-privacy') as HTMLSelectElement;
const mpBotBackfillWrap = document.getElementById('mp-bot-backfill-wrap') as HTMLElement;
const mpBotBackfillCheck = document.getElementById('mp-bot-backfill') as HTMLInputElement;
const mpCreateBtn = document.getElementById('mp-create-btn') as HTMLButtonElement;
const mpJoinCodeInput = document.getElementById('mp-join-code') as HTMLInputElement;
const mpJoinBtn = document.getElementById('mp-join-btn') as HTMLButtonElement;
const mpRefreshBtn = document.getElementById('mp-refresh-btn') as HTMLButtonElement;
const mpRoomListEl = document.getElementById('mp-room-list') as HTMLElement;
const mpStatusEl = document.getElementById('mp-status') as HTMLElement;

// Multiplayer pause controls
const pauseEyebrow = document.getElementById('pause-eyebrow') as HTMLElement;
const pauseMpBar = document.getElementById('pause-mp-bar') as HTMLElement;
const pauseMpRoomLabel = document.getElementById('pause-mp-room-label') as HTMLElement;
const pauseMpModeLabel = document.getElementById('pause-mp-mode-label') as HTMLElement;
const pauseOfflineActions = document.getElementById('pause-offline-actions') as HTMLElement;
const pauseMpActions = document.getElementById('pause-mp-actions') as HTMLElement;
const mpResumeBtn = document.getElementById('mp-resume-btn') as HTMLButtonElement;
const mpSwitchTeamBtn = document.getElementById('mp-switch-team-btn') as HTMLButtonElement;
const mpCopyInviteBtn = document.getElementById('mp-copy-invite-btn') as HTMLButtonElement;
const mpLeaveBtn = document.getElementById('mp-leave-btn') as HTMLButtonElement;
const pauseMpToast = document.getElementById('pause-mp-toast') as HTMLElement;
const pauseTelemetryStrip = document.getElementById('pause-telemetry-strip') as HTMLElement;
const endTelemetryStrip = document.getElementById('end-telemetry-strip') as HTMLElement;
const pauseExportTelBtn = document.getElementById('pause-export-telemetry-btn') as HTMLButtonElement;
const pauseClearTelBtn = document.getElementById('pause-clear-telemetry-btn') as HTMLButtonElement;
const endExportTelBtn = document.getElementById('end-export-telemetry-btn') as HTMLButtonElement;
const endClearTelBtn = document.getElementById('end-clear-telemetry-btn') as HTMLButtonElement;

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
const startLeadCaret = document.getElementById('start-lead-caret') as HTMLInputElement;
const pauseLeadCaret = document.getElementById('pause-lead-caret') as HTMLInputElement;
const startLeadCaretVal = document.getElementById('start-lead-caret-val') as HTMLElement;
const pauseLeadCaretVal = document.getElementById('pause-lead-caret-val') as HTMLElement;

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

const startMusic = document.getElementById('start-music') as HTMLInputElement | null;
const pauseMusic = document.getElementById('pause-music') as HTMLInputElement | null;
const startMusicVal = document.getElementById('start-music-val') as HTMLElement | null;
const pauseMusicVal = document.getElementById('pause-music-val') as HTMLElement | null;

const startVoice = document.getElementById('start-voice') as HTMLInputElement | null;
const pauseVoice = document.getElementById('pause-voice') as HTMLInputElement | null;
const startVoiceVal = document.getElementById('start-voice-val') as HTMLElement | null;
const pauseVoiceVal = document.getElementById('pause-voice-val') as HTMLElement | null;
const startVoicePersona = document.getElementById('start-voice-persona') as HTMLSelectElement | null;
const pauseVoicePersona = document.getElementById('pause-voice-persona') as HTMLSelectElement | null;
const startVoicePreviewBtn = document.getElementById('start-voice-preview') as HTMLButtonElement | null;
const pauseVoicePreviewBtn = document.getElementById('pause-voice-preview') as HTMLButtonElement | null;
const startScreamPreviewBtn = document.getElementById('start-scream-preview') as HTMLButtonElement | null;
const pauseScreamPreviewBtn = document.getElementById('pause-scream-preview') as HTMLButtonElement | null;

// Live Voice Comms DOM refs (STARCREST-133)
const mpVoiceEnabled = document.getElementById('mp-voice-enabled') as HTMLInputElement | null;
const mpVoiceRadio = document.getElementById('mp-voice-radio') as HTMLInputElement | null;
const mpVoiceDeafen = document.getElementById('mp-voice-deafen') as HTMLInputElement | null;
const mpVoiceMode = document.getElementById('mp-voice-mode') as HTMLSelectElement | null;
const mpVoiceChannel = document.getElementById('mp-voice-channel') as HTMLSelectElement | null;
const mpVoiceDevice = document.getElementById('mp-voice-device') as HTMLSelectElement | null;
const mpVoiceEnableMicBtn = document.getElementById('mp-voice-enable-mic') as HTMLButtonElement | null;
const mpVoiceMicStatus = document.getElementById('mp-voice-mic-status') as HTMLElement | null;
const mpVoiceRelayStatus = document.getElementById('mp-voice-relay-status') as HTMLElement | null;

const pauseMpVoicePanel = document.getElementById('pause-mp-voice-panel') as HTMLElement | null;
const pauseVoiceEnabled = document.getElementById('pause-voice-enabled') as HTMLInputElement | null;
const pauseVoiceRadio = document.getElementById('pause-voice-radio') as HTMLInputElement | null;
const pauseVoiceDeafen = document.getElementById('pause-voice-deafen') as HTMLInputElement | null;
const pauseVoiceMode = document.getElementById('pause-voice-mode') as HTMLSelectElement | null;
const pauseVoiceChannel = document.getElementById('pause-voice-channel') as HTMLSelectElement | null;
const pauseVoiceDevice = document.getElementById('pause-voice-device') as HTMLSelectElement | null;
const pauseVoiceEnableMicBtn = document.getElementById('pause-voice-enable-mic') as HTMLButtonElement | null;
const pauseVoiceMicStatus = document.getElementById('pause-voice-mic-status') as HTMLElement | null;
const pauseVoiceRelayStatus = document.getElementById('pause-voice-relay-status') as HTMLElement | null;
const pauseVoiceMeterFill = document.getElementById('pause-voice-meter-fill') as HTMLElement | null;
const pauseVoiceRosterEl = document.getElementById('pause-voice-roster') as HTMLElement | null;

const startSpatial = document.getElementById('start-spatial') as HTMLSelectElement;
const pauseSpatial = document.getElementById('pause-spatial') as HTMLSelectElement;

const startTouchMode = document.getElementById('start-touch-mode') as HTMLSelectElement;
const pauseTouchMode = document.getElementById('pause-touch-mode') as HTMLSelectElement;
const startTouchMoveSens = document.getElementById('start-touch-move-sens') as HTMLInputElement;
const pauseTouchMoveSens = document.getElementById('pause-touch-move-sens') as HTMLInputElement;
const startTouchMoveSensVal = document.getElementById('start-touch-move-sens-val') as HTMLElement;
const pauseTouchMoveSensVal = document.getElementById('pause-touch-move-sens-val') as HTMLElement;
const startCtrlSens = document.getElementById('start-ctrl-sens') as HTMLInputElement;
const pauseCtrlSens = document.getElementById('pause-ctrl-sens') as HTMLInputElement;
const startCtrlSensVal = document.getElementById('start-ctrl-sens-val') as HTMLElement;
const pauseCtrlSensVal = document.getElementById('pause-ctrl-sens-val') as HTMLElement;
const startCtrlDz = document.getElementById('start-ctrl-dz') as HTMLInputElement;
const pauseCtrlDz = document.getElementById('pause-ctrl-dz') as HTMLInputElement;
const startCtrlDzVal = document.getElementById('start-ctrl-dz-val') as HTMLElement;
const pauseCtrlDzVal = document.getElementById('pause-ctrl-dz-val') as HTMLElement;
const startInvertY = document.getElementById('start-invert-y') as HTMLInputElement;
const pauseInvertY = document.getElementById('pause-invert-y') as HTMLInputElement;
const startInvertYVal = document.getElementById('start-invert-y-val') as HTMLElement;
const pauseInvertYVal = document.getElementById('pause-invert-y-val') as HTMLElement;
const startRumble = document.getElementById('start-rumble') as HTMLInputElement;
const pauseRumble = document.getElementById('pause-rumble') as HTMLInputElement;
const startRumbleVal = document.getElementById('start-rumble-val') as HTMLElement;
const pauseRumbleVal = document.getElementById('pause-rumble-val') as HTMLElement;
const startGamepadStatus = document.getElementById('start-gamepad-status') as HTMLElement;
const pauseGamepadStatus = document.getElementById('pause-gamepad-status') as HTMLElement;

function loadStoredVoicePersona(): VoicePersona {
  try {
    return sanitizeVoicePersona(window.localStorage.getItem(VOICE_PERSONA_STORAGE_KEY));
  } catch {
    return 'vanguard_f';
  }
}

function saveVoicePersona(persona: VoicePersona): void {
  try {
    window.localStorage.setItem(VOICE_PERSONA_STORAGE_KEY, sanitizeVoicePersona(persona));
  } catch {
    // ignore storage errors
  }
}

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
      musicVolume:
        typeof parsed.musicVolume === 'number' && Number.isFinite(parsed.musicVolume)
          ? Math.max(0, Math.min(1, parsed.musicVolume))
          : DEFAULT_AUDIO_SETTINGS.musicVolume,
      voiceVolume:
        typeof parsed.voiceVolume === 'number' && Number.isFinite(parsed.voiceVolume)
          ? Math.max(0, Math.min(1, parsed.voiceVolume))
          : (DEFAULT_AUDIO_SETTINGS.voiceVolume ?? 0.9),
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

function loadStoredCallsign(): string {
  try {
    const raw = window.localStorage.getItem(CALLSIGN_STORAGE_KEY);
    if (raw) return sanitizeCallsign(raw);
  } catch {
    // ignore
  }
  return 'Pilot';
}

function saveCallsign(callsign: string): void {
  try {
    window.localStorage.setItem(CALLSIGN_STORAGE_KEY, sanitizeCallsign(callsign));
  } catch {
    // ignore
  }
}

let engine: GameEngine | null = null;
let netClient: NetClient | null = null;
let assetsReady = false;
let started = false;
let matchEnded = false;
let mpBusy = false;
let currentSens = Number(startSens.value);
let currentFov = Number(startFov.value);
let currentQuality: GraphicsQuality = loadStoredQuality();
let currentAudio: AudioSettings = loadStoredAudioSettings();
let currentLeadIndicator = loadStoredLeadIndicator();
let currentController: ControllerSettings = loadStoredControllerSettings();

// Deep-link `?room=CODE` (&spectate=1 / &auto=1) support (STARCREST-166)
const inviteParams = parseInviteParams(window.location.search);
const deepLinkRoomCode = inviteParams.roomCode ?? '';
let activeInviteCode: string | null = deepLinkRoomCode.length === 4 ? deepLinkRoomCode : null;
let activeInviteRoom: RoomSummary | null = null;
let activeInviteNotFound = false;
let lastOnlineHumans = 0;
let lastPublicRoomCount = 0;
let lobbyVoiceTurnConfigured = false;
let healthVoiceChecked = false;

const copyFeedbackTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();
const copyFeedbackBaseLabels = new WeakMap<HTMLButtonElement, string>();

function triggerCopyInvite(
  btn: HTMLButtonElement,
  code: string,
  statusTarget?: HTMLElement | null,
  opts?: { spectate?: boolean }
): void {
  const cleanCode = sanitizeRoomCode(code).slice(0, 4);
  if (cleanCode.length !== 4) return;
  const inviteUrl = buildRoomInviteUrl(window.location.href, cleanCode, opts);
  const origLabel = copyFeedbackBaseLabels.get(btn) ?? (btn.textContent || 'INVITE');
  copyFeedbackBaseLabels.set(btn, origLabel);
  void copyTextToClipboard(inviteUrl).then((copied) => {
    if (copied) {
      btn.textContent = 'COPIED ✓';
      btn.classList.add('copied');
      const prevTimer = copyFeedbackTimers.get(btn);
      if (prevTimer) clearTimeout(prevTimer);
      copyFeedbackTimers.set(
        btn,
        setTimeout(() => {
          btn.textContent = origLabel;
          btn.classList.remove('copied');
          copyFeedbackTimers.delete(btn);
        }, 1600)
      );
      if (statusTarget) {
        statusTarget.textContent = `Invite link copied: ?room=${cleanCode}`;
        if (statusTarget === mpStatusEl) statusTarget.className = 'mp-status';
      }
    } else if (statusTarget) {
      statusTarget.textContent = `Invite code: ${cleanCode}`;
      if (statusTarget === mpStatusEl) statusTarget.className = 'mp-status';
    }
  });
}

function updatePlayNowButtonLabel(): void {
  if (!assetsReady) {
    lobbyPlayNowBtn.textContent = 'LOADING...';
    return;
  }
  if (lastOnlineHumans > 0) {
    lobbyPlayNowBtn.textContent = `PLAY NOW (${lastOnlineHumans} ONLINE)`;
  } else if (lastPublicRoomCount > 0) {
    lobbyPlayNowBtn.textContent = `PLAY NOW (${lastPublicRoomCount} ROOM${lastPublicRoomCount === 1 ? '' : 'S'})`;
  } else {
    lobbyPlayNowBtn.textContent = 'PLAY NOW • QUICK MATCH';
  }
}

function updateQuickPlayButtonLabel(): void {
  mpQuickPlayBtn.textContent =
    activeBrowserModeFilter === 'all'
      ? 'QUICK PLAY (BEST ACTIVE)'
      : `QUICK PLAY (${MODE_META[activeBrowserModeFilter].shortName})`;
}

function syncJoinCopyButtonState(): void {
  const code = sanitizeRoomCode(mpJoinCodeInput.value).slice(0, 4);
  mpJoinCopyBtn.disabled = code.length !== 4;
}

function syncInviteCardButtons(): void {
  const full = Boolean(activeInviteRoom && activeInviteRoom.humanCount >= activeInviteRoom.maxHumans);
  const unavailable = !activeInviteCode || activeInviteNotFound || !activeInviteRoom;
  mpInviteJoinBtn.disabled = unavailable || full || mpBusy || !assetsReady;
  mpInviteJoinBtn.textContent = full ? 'ROOM FULL' : 'JOIN ROOM';
  mpInviteSpectateBtn.disabled = unavailable || mpBusy || !assetsReady;
  mpInviteCopyBtn.disabled = !activeInviteCode;
}

function hideInviteCard(clearUrl = false): void {
  activeInviteCode = null;
  activeInviteRoom = null;
  activeInviteNotFound = false;
  mpInviteCard.classList.add('hidden');
  if (clearUrl) {
    updateUrlRoomParam(null);
  }
}

function renderInviteCardMeta(room: RoomSummary | null, errorMsg?: string): void {
  if (errorMsg || !room) {
    const errEl = document.createElement('span');
    errEl.className = 'mp-invite-error';
    errEl.textContent = errorMsg ?? 'Loading room details...';
    mpInviteMetaEl.replaceChildren(errEl);
    return;
  }
  const frag = document.createDocumentFragment();
  const titleEl = document.createElement('strong');
  titleEl.className = 'mp-invite-room-name';
  titleEl.textContent = room.name;

  const mapName = room.mapId ? getMapDefinition(room.mapId).name : 'Mistfall Valley';
  const modeShort = room.mode ? MODE_META[room.mode].shortName : 'CTF';
  const specCount = room.spectatorCount ?? 0;
  const popStr =
    specCount > 0
      ? `${room.humanCount}/${room.maxHumans} (+${specCount}S)`
      : `${room.humanCount}/${room.maxHumans}`;
  const scoreStr = `${room.score.crimson_talon}-${room.score.azure_spire}`;

  const detailsEl = document.createElement('span');
  detailsEl.className = 'mp-invite-details';
  detailsEl.textContent = `${mapName} • ${modeShort} • Players ${popStr} • Score ${scoreStr}`;

  frag.append(titleEl, detailsEl);
  mpInviteMetaEl.replaceChildren(frag);
}

async function loadInvitePreview(code: string): Promise<void> {
  const cleanCode = sanitizeRoomCode(code).slice(0, 4);
  if (cleanCode.length !== 4) return;
  activeInviteCode = cleanCode;
  activeInviteRoom = null;
  activeInviteNotFound = false;
  mpInviteCodeEl.textContent = cleanCode;
  mpInvitePrivacyEl.textContent = 'LOOKUP';
  mpInvitePrivacyEl.className = 'mp-room-badge map';
  mpInviteCard.classList.remove('hidden');

  if (inviteParams.spectate) {
    mpInviteSpectateBtn.className = 'primary-btn mp-invite-btn';
    mpInviteJoinBtn.className = 'secondary-btn mp-invite-btn';
  } else {
    mpInviteJoinBtn.className = 'primary-btn mp-invite-btn';
    mpInviteSpectateBtn.className = 'secondary-btn mp-invite-btn';
  }

  renderInviteCardMeta(null, 'Loading room details...');
  syncInviteCardButtons();

  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(cleanCode)}`, { cache: 'no-store' });
    if (activeInviteCode !== cleanCode) return;
    if (!res.ok) {
      activeInviteNotFound = true;
      mpInvitePrivacyEl.textContent = 'CLOSED';
      mpInvitePrivacyEl.className = 'mp-room-badge ff';
      renderInviteCardMeta(null, `Room ${cleanCode} was not found or has closed.`);
      syncInviteCardButtons();
      return;
    }
    const data = (await res.json()) as { room?: RoomSummary };
    if (!data.room) {
      activeInviteNotFound = true;
      mpInvitePrivacyEl.textContent = 'CLOSED';
      mpInvitePrivacyEl.className = 'mp-room-badge ff';
      renderInviteCardMeta(null, `Room ${cleanCode} was not found or has closed.`);
      syncInviteCardButtons();
      return;
    }
    activeInviteRoom = data.room;
    activeInviteNotFound = false;
    mpInvitePrivacyEl.textContent = data.room.privacy === 'private' ? 'PRIVATE' : 'PUBLIC';
    mpInvitePrivacyEl.className =
      data.room.privacy === 'private' ? 'mp-room-badge ff' : 'mp-room-badge map';
    renderInviteCardMeta(data.room);
    syncInviteCardButtons();
  } catch {
    if (activeInviteCode !== cleanCode) return;
    activeInviteNotFound = true;
    mpInvitePrivacyEl.textContent = 'OFFLINE';
    mpInvitePrivacyEl.className = 'mp-room-badge ff';
    renderInviteCardMeta(null, `Unable to reach server for room ${cleanCode}.`);
    syncInviteCardButtons();
  }
}

function syncVoiceRelayPills(turnActive: boolean): void {
  const label = turnActive ? 'TURN RELAY' : 'STUN P2P';
  const cls = turnActive ? 'voice-relay-pill relay-turn' : 'voice-relay-pill relay-stun';
  const title = turnActive
    ? 'Cloudflare TURN NAT traversal active'
    : 'Direct STUN peer-to-peer (no TURN relay configured)';
  if (mpVoiceRelayStatus) {
    mpVoiceRelayStatus.textContent = label;
    mpVoiceRelayStatus.className = cls;
    mpVoiceRelayStatus.title = title;
  }
  if (pauseVoiceRelayStatus) {
    pauseVoiceRelayStatus.textContent = label;
    pauseVoiceRelayStatus.className = cls;
    pauseVoiceRelayStatus.title = title;
  }
}

async function refreshServerHealthForVoice(force = false): Promise<void> {
  if (healthVoiceChecked && !force) return;
  healthVoiceChecked = true;
  try {
    const res = await fetch('/health', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as { voiceTurnConfigured?: boolean };
    lobbyVoiceTurnConfigured = Boolean(data.voiceTurnConfigured);
    if (engine?.getMode() !== 'multiplayer') {
      syncVoiceRelayPills(lobbyVoiceTurnConfigured);
    }
  } catch {
    healthVoiceChecked = false;
  }
}

mpCallsignInput.value = loadStoredCallsign();
if (deepLinkRoomCode) {
  mpJoinCodeInput.value = deepLinkRoomCode;
}
syncJoinCopyButtonState();
updatePlayNowButtonLabel();

playBtn.disabled = true;
playBtn.textContent = 'LOADING MODELS 0%...';

function setMpStatus(text: string, isError = false): void {
  mpStatusEl.textContent = text;
  mpStatusEl.className = isError ? 'mp-status error' : 'mp-status';
}

function setMpControlsDisabled(disabled: boolean): void {
  lobbyPlayNowBtn.disabled = disabled || !assetsReady;
  mpQuickPlayBtn.disabled = disabled || !assetsReady;
  mpCreateBtn.disabled = disabled || !assetsReady;
  mpJoinBtn.disabled = disabled || !assetsReady;
  mpSpectateBtn.disabled = disabled || !assetsReady;
  syncInviteCardButtons();
}

let activeBrowserModeFilter: 'all' | GameModeId = 'all';
updateQuickPlayButtonLabel();
let lastFetchedPublicRooms: RoomSummary[] = [];
let browserRefreshTimer: ReturnType<typeof setInterval> | null = null;
let activeMapVoteState: MapVoteState | null = null;

function stopBrowserAutoRefresh(): void {
  if (browserRefreshTimer !== null) {
    clearInterval(browserRefreshTimer);
    browserRefreshTimer = null;
  }
}

function syncBrowserAutoRefresh(): void {
  const shouldRun =
    startOverlay.classList.contains('visible') && panelMp.classList.contains('visible');
  if (shouldRun && browserRefreshTimer === null) {
    browserRefreshTimer = setInterval(() => {
      if (startOverlay.classList.contains('visible') && panelMp.classList.contains('visible')) {
        void refreshPublicRooms();
      } else {
        stopBrowserAutoRefresh();
      }
    }, 8000);
  } else if (!shouldRun) {
    stopBrowserAutoRefresh();
  }
}

function renderMapVoteOverlay(vote: MapVoteState | null): void {
  activeMapVoteState = vote;
  const isMp = engine?.getMode() === 'multiplayer';
  if (!isMp || !vote || !Array.isArray(vote.candidates) || vote.candidates.length === 0) {
    endMapVoteEl.classList.add('hidden');
    endMapVoteGridEl.replaceChildren();
    return;
  }
  endMapVoteEl.classList.remove('hidden');
  const frag = document.createDocumentFragment();
  for (let i = 0; i < vote.candidates.length; i++) {
    const cand = vote.candidates[i];
    const votes = vote.tallies[i] ?? 0;
    const isMine = vote.yourVoteIndex === i;
    const isLeading = vote.winningIndex === i;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `map-vote-card${isMine ? ' selected' : ''}${isLeading ? ' leading' : ''}`;
    btn.dataset.candidateIndex = String(i);

    const topRow = document.createElement('div');
    topRow.className = 'map-vote-top';
    const keySpan = document.createElement('span');
    keySpan.className = 'map-vote-key';
    keySpan.textContent = `[${i + 1}]`;
    const modeSpan = document.createElement('span');
    modeSpan.className = 'map-vote-mode';
    modeSpan.textContent = cand.modeShortName;
    topRow.append(keySpan, modeSpan);

    const mapNameEl = document.createElement('div');
    mapNameEl.className = 'map-vote-name';
    mapNameEl.textContent = cand.mapName;

    const countEl = document.createElement('div');
    countEl.className = 'map-vote-count';
    countEl.textContent = `${votes} ${votes === 1 ? 'VOTE' : 'VOTES'}${isLeading ? ' • LEADING' : ''}`;

    btn.append(topRow, mapNameEl, countEl);
    btn.addEventListener('click', () => {
      engine?.castMapVote(i);
    });
    frag.appendChild(btn);
  }
  endMapVoteGridEl.replaceChildren(frag);
}


// ===== v19.6 Fullscreen Controller (STARCREST-162) =====
const appEl = document.getElementById('app') as HTMLElement;
const startFullscreenBtn = document.getElementById('start-fullscreen-btn') as HTMLButtonElement;
const pauseFullscreenBtn = document.getElementById('pause-fullscreen-btn') as HTMLButtonElement;
const startAutoFs = document.getElementById('start-auto-fs') as HTMLInputElement;
const startAutoFsVal = document.getElementById('start-auto-fs-val') as HTMLElement;
const pauseAutoFs = document.getElementById('pause-auto-fs') as HTMLInputElement;
const pauseAutoFsVal = document.getElementById('pause-auto-fs-val') as HTMLElement;

let autoFullscreenEnabled = loadAutoFullscreenPref();

function isCoarsePointerDevice(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
}

function showFullscreenNotice(msg: string): void {
  if (pauseOverlay.classList.contains('visible')) {
    pauseMpToast.textContent = msg;
  } else {
    setMpStatus(msg, false);
  }
}

function syncAutoFullscreenUi(enabled: boolean, persist = false): void {
  autoFullscreenEnabled = enabled;
  startAutoFs.checked = enabled;
  pauseAutoFs.checked = enabled;
  startAutoFsVal.textContent = enabled ? 'ON' : 'OFF';
  pauseAutoFsVal.textContent = enabled ? 'ON' : 'OFF';
  if (persist) saveAutoFullscreenPref(enabled);
}

function syncFullscreenUi(active: boolean): void {
  const lbl = active ? '⛶ EXIT FULLSCREEN' : '⛶ FULLSCREEN';
  for (const btn of [startFullscreenBtn, pauseFullscreenBtn]) {
    if (!btn) continue;
    btn.textContent = lbl;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  engine?.setTouchFullscreenActive(active);
}

function handleToggleFullscreen(): void {
  if (!appEl) return;
  void toggleFullscreen(appEl, isCoarsePointerDevice()).then((res) => {
    syncFullscreenUi(isFullscreenActive());
    if (!res.ok && res.reason) {
      showFullscreenNotice(res.reason);
    }
  });
}

function maybeAutoEnterFullscreen(): void {
  if (!autoFullscreenEnabled || !appEl || isFullscreenActive()) return;
  void enterFullscreen(appEl, isCoarsePointerDevice()).then((res) => {
    syncFullscreenUi(isFullscreenActive());
    if (!res.ok && res.reason) {
      showFullscreenNotice(res.reason);
    }
  });
}

syncAutoFullscreenUi(autoFullscreenEnabled, false);
syncFullscreenUi(isFullscreenActive());
subscribeFullscreenChange((active) => syncFullscreenUi(active));
startFullscreenBtn?.addEventListener('click', handleToggleFullscreen);
pauseFullscreenBtn?.addEventListener('click', handleToggleFullscreen);
startAutoFs?.addEventListener('change', () => syncAutoFullscreenUi(startAutoFs.checked, true));
pauseAutoFs?.addEventListener('change', () => syncAutoFullscreenUi(pauseAutoFs.checked, true));

// ===== v19.6 Map Rotation, Persistent Admin Rooms & Pause Room Admin (STARCREST-165) =====
const mpMapRotationSelect = document.getElementById('mp-map-rotation') as HTMLSelectElement;
const mpMapPoolEl = document.getElementById('mp-map-pool') as HTMLElement;
const mpMyRoomsWrap = document.getElementById('mp-my-rooms-wrap') as HTMLElement;
const mpMyRoomsListEl = document.getElementById('mp-my-rooms-list') as HTMLElement;

const pauseMpAdminPanel = document.getElementById('pause-mp-admin-panel') as HTMLElement;
const pauseAdminRoleBadge = document.getElementById('pause-admin-role-badge') as HTMLElement;
const pauseAdminToggleBtn = document.getElementById('pause-admin-toggle-btn') as HTMLButtonElement;
const pauseAdminBody = document.getElementById('pause-admin-body') as HTMLElement;
const pauseAdminName = document.getElementById('pause-admin-name') as HTMLInputElement;
const pauseAdminPrivacy = document.getElementById('pause-admin-privacy') as HTMLSelectElement;
const pauseAdminBackfillWrap = document.getElementById('pause-admin-backfill-wrap') as HTMLElement;
const pauseAdminBackfill = document.getElementById('pause-admin-backfill') as HTMLInputElement;
const pauseAdminMap = document.getElementById('pause-admin-map') as HTMLSelectElement;
const pauseAdminMode = document.getElementById('pause-admin-mode') as HTMLSelectElement;
const pauseAdminTeamSize = document.getElementById('pause-admin-team-size') as HTMLSelectElement;
const pauseAdminDiff = document.getElementById('pause-admin-diff') as HTMLSelectElement;
const pauseAdminScore = document.getElementById('pause-admin-score') as HTMLInputElement;
const pauseAdminTime = document.getElementById('pause-admin-time') as HTMLInputElement;
const pauseAdminRotation = document.getElementById('pause-admin-rotation') as HTMLSelectElement;
const pauseAdminFf = document.getElementById('pause-admin-ff') as HTMLInputElement;
const pauseAdminPoolEl = document.getElementById('pause-admin-pool') as HTMLElement;
const pauseAdminRestartHint = document.getElementById('pause-admin-restart-hint') as HTMLElement;
const pauseAdminApplyBtn = document.getElementById('pause-admin-apply-btn') as HTMLButtonElement;
const pauseAdminRosterEl = document.getElementById('pause-admin-roster') as HTMLElement;
const pauseAdminDeleteBtn = document.getElementById('pause-admin-delete-btn') as HTMLButtonElement;
const pauseAdminDeleteConfirm = document.getElementById('pause-admin-delete-confirm') as HTMLElement;
const pauseAdminDeleteYes = document.getElementById('pause-admin-delete-yes') as HTMLButtonElement;
const pauseAdminDeleteNo = document.getElementById('pause-admin-delete-no') as HTMLButtonElement;

const mpEditRoomOverlay = document.getElementById('mp-edit-room-overlay') as HTMLElement;
const mpEditRoomTitle = document.getElementById('mp-edit-room-title') as HTMLElement;
const editRoomName = document.getElementById('edit-room-name') as HTMLInputElement;
const editRoomPrivacy = document.getElementById('edit-room-privacy') as HTMLSelectElement;
const editRoomBackfillWrap = document.getElementById('edit-room-backfill-wrap') as HTMLElement;
const editRoomBackfill = document.getElementById('edit-room-backfill') as HTMLInputElement;
const editRoomMap = document.getElementById('edit-room-map') as HTMLSelectElement;
const editRoomMode = document.getElementById('edit-room-mode') as HTMLSelectElement;
const editRoomTeamSize = document.getElementById('edit-room-team-size') as HTMLSelectElement;
const editRoomDiff = document.getElementById('edit-room-diff') as HTMLSelectElement;
const editRoomScore = document.getElementById('edit-room-score') as HTMLInputElement;
const editRoomTime = document.getElementById('edit-room-time') as HTMLInputElement;
const editRoomRotation = document.getElementById('edit-room-rotation') as HTMLSelectElement;
const editRoomFf = document.getElementById('edit-room-ff') as HTMLInputElement;
const editRoomPoolEl = document.getElementById('edit-room-pool') as HTMLElement;
const editRoomStatus = document.getElementById('edit-room-status') as HTMLElement;
const editRoomCancelBtn = document.getElementById('edit-room-cancel-btn') as HTMLButtonElement;
const editRoomSaveBtn = document.getElementById('edit-room-save-btn') as HTMLButtonElement;

let verifiedAdminRooms: RoomSummary[] = [];
let pendingLobbyDeleteCode: string | null = null;
let pendingLobbyDeleteTimer: ReturnType<typeof setTimeout> | null = null;
let editingLobbyRoomCode: string | null = null;
let editingLobbyRoomMapId: MapId | null = null;
let lobbyAdminClient: NetClient | null = null;

function disconnectLobbyAdminClient(): void {
  if (!lobbyAdminClient) return;
  lobbyAdminClient.disconnect();
  lobbyAdminClient = null;
}
let pauseAdminCollapsed = false;

function readMapPoolFromContainer(container: HTMLElement, fallbackMapId: MapId): MapId[] {
  const checked: MapId[] = [];
  const boxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  for (const box of boxes) {
    if (box.checked) {
      checked.push(box.value as MapId);
    }
  }
  return checked.length > 0 ? checked : [fallbackMapId];
}

function syncMapPoolContainer(
  container: HTMLElement,
  rotation: MapRotationMode,
  selectedMapId: MapId,
  pool?: MapId[]
): void {
  const isStatic = rotation === 'static';
  const activeSet = new Set<MapId>(
    isStatic ? [selectedMapId] : pool && pool.length > 0 ? pool : [...MAP_ORDER]
  );
  const labels = Array.from(container.querySelectorAll<HTMLLabelElement>('.mp-map-chip'));
  for (const lbl of labels) {
    const box = lbl.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!box) continue;
    box.checked = activeSet.has(box.value as MapId);
    box.disabled = isStatic;
    lbl.classList.toggle('disabled', isStatic);
  }
}

function bindMapPoolGuard(
  container: HTMLElement,
  rotationSelect: HTMLSelectElement,
  mapSelect: HTMLSelectElement,
  onChange?: () => void
): void {
  rotationSelect.addEventListener('change', () => {
    const rot: MapRotationMode = rotationSelect.value === 'static' ? 'static' : 'rotate';
    syncMapPoolContainer(container, rot, mapSelect.value as MapId);
    onChange?.();
  });
  mapSelect.addEventListener('change', () => {
    if (rotationSelect.value === 'static') {
      syncMapPoolContainer(container, 'static', mapSelect.value as MapId);
    }
    onChange?.();
  });
  container.addEventListener('change', (ev) => {
    const input = ev.target as HTMLInputElement | null;
    if (!input || input.type !== 'checkbox') return;
    const boxes = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    if (!boxes.some((b) => b.checked)) {
      input.checked = true;
    }
    onChange?.();
  });
}

bindMapPoolGuard(mpMapPoolEl, mpMapRotationSelect, mpMapSelect);
bindMapPoolGuard(pauseAdminPoolEl, pauseAdminRotation, pauseAdminMap, () => updatePauseAdminRestartHint());
bindMapPoolGuard(editRoomPoolEl, editRoomRotation, editRoomMap);

async function ensureLobbyAdminClient(): Promise<NetClient> {
  if (!lobbyAdminClient) {
    lobbyAdminClient = new NetClient({
      onRoomUpdated: (room) => {
        const idx = verifiedAdminRooms.findIndex((r) => r.code === room.code);
        if (idx >= 0) verifiedAdminRooms[idx] = room;
        else verifiedAdminRooms.push(room);
        if (editingLobbyRoomCode === room.code) {
          mpEditRoomOverlay.classList.remove('visible');
          editingLobbyRoomCode = null;
          editingLobbyRoomMapId = null;
          editRoomStatus.textContent = '';
        }
        renderMyAdminRooms();
        void refreshPublicRooms();
      },
      onRoomDeleted: (code) => {
        removeStoredAdminToken(code);
        verifiedAdminRooms = verifiedAdminRooms.filter((r) => r.code !== code);
        renderMyAdminRooms();
        void refreshPublicRooms();
      },
      onError: (_code, message) => {
        if (mpEditRoomOverlay.classList.contains('visible')) {
          editRoomStatus.textContent = message;
          editRoomStatus.className = 'mp-status error';
        } else {
          setMpStatus(message, true);
        }
      },
    });
  }
  const callsign = sanitizeCallsign(mpCallsignInput.value || 'Pilot');
  await lobbyAdminClient.connect(callsign);
  return lobbyAdminClient;
}

function renderMyAdminRooms(): void {
  if (verifiedAdminRooms.length === 0) {
    mpMyRoomsWrap.classList.add('hidden');
    mpMyRoomsListEl.replaceChildren();
    return;
  }
  mpMyRoomsWrap.classList.remove('hidden');
  const frag = document.createDocumentFragment();
  for (const r of verifiedAdminRooms) {
    const row = document.createElement('div');
    row.className = 'mp-room-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'mp-room-name';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'mp-room-title';
    titleSpan.textContent = r.name;

    const badgesWrap = document.createElement('span');
    badgesWrap.className = 'mp-room-badges';
    const entry = getStoredAdminEntry(r.code);
    const roleBadge = document.createElement('span');
    roleBadge.className = entry?.role === 'creator' ? 'admin-role-badge creator' : 'admin-role-badge';
    roleBadge.textContent = entry?.role === 'creator' ? 'CREATOR' : 'ADMIN';
    const mapBadge = document.createElement('span');
    mapBadge.className = 'mp-room-badge map';
    mapBadge.textContent = r.mapId ? getMapDefinition(r.mapId).name : 'Mistfall Valley';
    const modeBadge = document.createElement('span');
    modeBadge.className = 'mp-room-badge mode';
    modeBadge.textContent = r.mode ? MODE_META[r.mode].shortName : 'CTF';
    badgesWrap.append(roleBadge, mapBadge, modeBadge);
    if (r.privacy === 'private') {
      const privBadge = document.createElement('span');
      privBadge.className = 'mp-room-badge ff';
      privBadge.textContent = 'PRIVATE';
      badgesWrap.appendChild(privBadge);
    }
    if (r.mapRotation === 'static') {
      const rotBadge = document.createElement('span');
      rotBadge.className = 'mp-room-badge rot';
      rotBadge.textContent = 'STATIC';
      badgesWrap.appendChild(rotBadge);
    } else if (r.mapPool && r.mapPool.length > 0 && r.mapPool.length < MAP_ORDER.length) {
      const rotBadge = document.createElement('span');
      rotBadge.className = 'mp-room-badge rot';
      rotBadge.textContent = `${r.mapPool.length}-MAP`;
      badgesWrap.appendChild(rotBadge);
    }
    nameEl.append(titleSpan, badgesWrap);

    const codeEl = document.createElement('span');
    codeEl.className = 'mp-room-code';
    codeEl.textContent = r.code;

    const popEl = document.createElement('span');
    popEl.className = 'mp-room-pop';
    popEl.textContent = `${r.humanCount}/${r.maxHumans}`;

    const scoreEl = document.createElement('span');
    scoreEl.textContent = `${r.score.crimson_talon}-${r.score.azure_spire}`;

    const actionsWrap = document.createElement('span');
    actionsWrap.className = 'mp-room-actions';

    const rejoinBtn = document.createElement('button');
    rejoinBtn.type = 'button';
    rejoinBtn.className = 'mini-btn primary-mini';
    rejoinBtn.textContent = 'REJOIN';
    rejoinBtn.disabled = !assetsReady || mpBusy;
    rejoinBtn.addEventListener('click', () => {
      maybeAutoEnterFullscreen();
      void launchMultiplayerAction(() => {
        if (!netClient) throw new Error('Not connected');
        return netClient.joinRoom({ code: r.code });
      }, `Rejoining ${r.code}...`);
    });

    const inviteBtn = document.createElement('button');
    inviteBtn.type = 'button';
    inviteBtn.className = 'mini-btn';
    inviteBtn.textContent = 'INVITE';
    inviteBtn.addEventListener('click', () => triggerCopyInvite(inviteBtn, r.code, mpStatusEl));

    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'mini-btn';
    editBtn.textContent = 'EDIT';
    editBtn.addEventListener('click', () => openLobbyEditRoomModal(r));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'mini-btn danger-btn';
    delBtn.textContent = pendingLobbyDeleteCode === r.code ? 'CONFIRM?' : 'DELETE';
    delBtn.addEventListener('click', () => handleLobbyDeleteClick(r.code));

    actionsWrap.append(rejoinBtn, inviteBtn, editBtn, delBtn);
    row.append(nameEl, codeEl, popEl, scoreEl, actionsWrap);
    frag.appendChild(row);
  }
  mpMyRoomsListEl.replaceChildren(frag);
}

function handleLobbyDeleteClick(code: string): void {
  if (pendingLobbyDeleteCode !== code) {
    pendingLobbyDeleteCode = code;
    if (pendingLobbyDeleteTimer) clearTimeout(pendingLobbyDeleteTimer);
    pendingLobbyDeleteTimer = setTimeout(() => {
      pendingLobbyDeleteCode = null;
      renderMyAdminRooms();
      renderRoomList(lastFetchedPublicRooms);
    }, 5000);
    renderMyAdminRooms();
    renderRoomList(lastFetchedPublicRooms);
    return;
  }
  pendingLobbyDeleteCode = null;
  if (pendingLobbyDeleteTimer) {
    clearTimeout(pendingLobbyDeleteTimer);
    pendingLobbyDeleteTimer = null;
  }
  const tok = getStoredAdminToken(code);
  if (!tok) return;
  setMpStatus(`Deleting room ${code}...`, false);
  void ensureLobbyAdminClient()
    .then((client) => {
      client.deleteRoom(code, tok);
      setTimeout(() => {
        void refreshAdminRooms();
        void refreshPublicRooms();
      }, 350);
    })
    .catch((err) => {
      setMpStatus(err instanceof Error ? err.message : String(err), true);
    });
}

async function refreshAdminRooms(): Promise<void> {
  const stored = listStoredAdminEntries();
  if (stored.length === 0) {
    verifiedAdminRooms = [];
    renderMyAdminRooms();
    return;
  }
  try {
    const client = await ensureLobbyAdminClient();
    const res = await client.checkAdminRooms(
      stored.map((s) => ({ code: s.code, adminToken: s.token }))
    );
    verifiedAdminRooms = res.rooms;
    renderMyAdminRooms();
    renderRoomList(lastFetchedPublicRooms);
  } catch {
    // Offline server — keep existing state quietly
  }
}

function openLobbyEditRoomModal(room: RoomSummary): void {
  editingLobbyRoomCode = room.code;
  editingLobbyRoomMapId = (room.mapId ?? 'mistfall_valley') as MapId;
  mpEditRoomTitle.textContent = `EDIT ROOM [${room.code}]`;
  editRoomName.value = room.name;
  editRoomPrivacy.value = room.privacy;
  editRoomBackfill.checked = room.botBackfill;
  editRoomBackfillWrap.classList.toggle('hidden', room.privacy !== 'private');
  editRoomMap.value = room.mapId ?? 'mistfall_valley';
  editRoomMode.value = room.mode && room.mode !== 'time_trial' ? room.mode : 'ctf';
  editRoomTeamSize.value = String(room.teamSize ?? Math.max(1, Math.round(room.maxHumans / 2)));
  editRoomDiff.value = room.botDifficulty ?? 'veteran';
  editRoomScore.value = String(room.scoreLimit ?? 5);
  editRoomTime.value = String(Math.max(1, Math.round((room.timeLimitSec ?? 600) / 60)));
  const rot: MapRotationMode = room.mapRotation === 'static' ? 'static' : 'rotate';
  editRoomRotation.value = rot;
  editRoomFf.checked = Boolean(room.friendlyFire);
  syncMapPoolContainer(editRoomPoolEl, rot, (room.mapId ?? 'mistfall_valley') as MapId, room.mapPool);
  editRoomStatus.textContent = '';
  mpEditRoomOverlay.classList.add('visible');
}

editRoomPrivacy?.addEventListener('change', () => {
  const isPriv = editRoomPrivacy.value === 'private';
  editRoomBackfillWrap.classList.toggle('hidden', !isPriv);
  if (!isPriv) editRoomBackfill.checked = true;
});

editRoomCancelBtn?.addEventListener('click', () => {
  editingLobbyRoomCode = null;
  editingLobbyRoomMapId = null;
  mpEditRoomOverlay.classList.remove('visible');
});

editRoomSaveBtn?.addEventListener('click', () => {
  const code = editingLobbyRoomCode;
  if (!code) return;
  const tok = getStoredAdminToken(code);
  if (!tok) {
    editRoomStatus.textContent = 'Missing admin token for this room.';
    editRoomStatus.className = 'mp-status error';
    return;
  }
  const mapId = editRoomMap.value as MapId;
  const mapRotation: MapRotationMode = editRoomRotation.value === 'static' ? 'static' : 'rotate';
  const mapPool = mapRotation === 'static' ? [mapId] : readMapPoolFromContainer(editRoomPoolEl, mapId);
  const includeMapId = mapRotation === 'static' || mapId !== editingLobbyRoomMapId;
  const patch: RoomUpdatePatch = {
    name: sanitizeRoomName(editRoomName.value),
    privacy: editRoomPrivacy.value === 'private' ? 'private' : 'public',
    botBackfill: editRoomPrivacy.value === 'private' ? editRoomBackfill.checked : true,
    ...(includeMapId ? { mapId } : {}),
    mapRotation,
    mapPool,
    mode: editRoomMode.value as GameModeId,
    teamSize: Number(editRoomTeamSize.value) || 5,
    botDifficulty: editRoomDiff.value as BotDifficulty,
    scoreLimit: Number(editRoomScore.value) || 5,
    timeLimitSec: Math.max(60, Math.round((Number(editRoomTime.value) || 10) * 60)),
    friendlyFire: editRoomFf.checked,
  };
  editRoomStatus.textContent = 'Saving changes...';
  editRoomStatus.className = 'mp-status';
  void ensureLobbyAdminClient()
    .then((client) => {
      client.updateRoom(code, patch, tok);
    })
    .catch((err) => {
      editRoomStatus.textContent = err instanceof Error ? err.message : String(err);
      editRoomStatus.className = 'mp-status error';
    });
});

function updatePauseAdminRestartHint(): void {
  if (!engine || !engine.isRoomAdmin()) return;
  const room = engine.getRoomInfo();
  const cur = engine.getMatchSettings();
  if (!room) return;
  const nextPriv: RoomPrivacy = pauseAdminPrivacy.value === 'private' ? 'private' : 'public';
  const nextBackfill = nextPriv === 'private' ? pauseAdminBackfill.checked : true;
  const poolExcludesCurrent =
    pauseAdminRotation.value === 'rotate' &&
    !readMapPoolFromContainer(pauseAdminPoolEl, cur.mapId).includes(cur.mapId);
  const willRestart =
    pauseAdminMap.value !== cur.mapId ||
    poolExcludesCurrent ||
    pauseAdminMode.value !== cur.mode ||
    Number(pauseAdminTeamSize.value) !== cur.teamSize ||
    nextBackfill !== room.botBackfill;
  pauseAdminRestartHint.textContent = willRestart
    ? 'Map / mode / team size / bot backfill change will restart the match.'
    : 'Live changes apply immediately without restarting.';
  pauseAdminRestartHint.classList.toggle('restart-warn', willRestart);
}

function renderPauseAdminRoster(members: RoomMemberInfo[], myRole: RoomAdminRole | null): void {
  const myCid = engine?.getNetClientId() ?? '';
  const frag = document.createDocumentFragment();
  for (const m of members) {
    const row = document.createElement('div');
    row.className = 'pause-admin-roster-row';

    const left = document.createElement('span');
    left.className = 'pause-admin-roster-left';

    const teamTag = document.createElement('span');
    teamTag.className =
      m.team === 'crimson_talon'
        ? 'pause-admin-team-tag crimson'
        : m.team === 'azure_spire'
          ? 'pause-admin-team-tag azure'
          : 'pause-admin-team-tag';
    teamTag.textContent = m.team === 'crimson_talon' ? 'CT' : m.team === 'azure_spire' ? 'AS' : 'SPEC';

    const nameSpan = document.createElement('span');
    nameSpan.textContent = m.clientId === myCid ? `${m.callsign} (YOU)` : m.callsign;
    left.append(teamTag, nameSpan);

    if (m.adminRole) {
      const badge = document.createElement('span');
      badge.className = m.adminRole === 'creator' ? 'admin-role-badge creator' : 'admin-role-badge';
      badge.textContent = m.adminRole === 'creator' ? 'CREATOR' : 'ADMIN';
      left.appendChild(badge);
    }

    row.appendChild(left);

    if (myRole && m.adminRole !== 'creator') {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = m.adminRole === 'admin' ? 'mini-btn danger-btn' : 'mini-btn';
      toggleBtn.textContent = m.adminRole === 'admin' ? 'REVOKE' : 'MAKE ADMIN';
      toggleBtn.addEventListener('click', () => {
        engine?.setRoomMemberAdmin(m.clientId, m.adminRole !== 'admin');
      });
      row.appendChild(toggleBtn);
    }
    frag.appendChild(row);
  }
  if (members.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pause-admin-hint';
    empty.textContent = 'No connected players yet.';
    frag.appendChild(empty);
  }
  pauseAdminRosterEl.replaceChildren(frag);
}

function refreshPauseAdminPanel(): void {
  const isAdmin = Boolean(engine && engine.isRoomAdmin());
  pauseMpAdminPanel?.classList.toggle('hidden', !isAdmin);
  if (!isAdmin || !engine) return;
  const role = engine.getRoomAdminRole();
  const room = engine.getRoomInfo();
  const settings = engine.getMatchSettings();
  if (!room) return;

  pauseAdminRoleBadge.textContent = role === 'creator' ? 'CREATOR' : 'ADMIN';
  pauseAdminRoleBadge.className = role === 'creator' ? 'admin-role-badge creator' : 'admin-role-badge';
  pauseAdminBody.classList.toggle('hidden', pauseAdminCollapsed);
  pauseAdminToggleBtn.textContent = pauseAdminCollapsed ? 'EXPAND' : 'HIDE';

  pauseAdminName.value = room.name;
  pauseAdminPrivacy.value = room.privacy;
  pauseAdminBackfill.checked = room.botBackfill;
  pauseAdminBackfillWrap.classList.toggle('hidden', room.privacy !== 'private');
  pauseAdminMap.value = settings.mapId;
  pauseAdminMode.value = settings.mode === 'time_trial' ? 'ctf' : settings.mode;
  pauseAdminTeamSize.value = String(settings.teamSize);
  pauseAdminDiff.value = settings.botDifficulty;
  pauseAdminScore.value = String(settings.scoreLimit);
  pauseAdminTime.value = String(Math.max(1, Math.round(settings.timeLimitSec / 60)));
  const rot: MapRotationMode = room.mapRotation === 'static' ? 'static' : 'rotate';
  pauseAdminRotation.value = rot;
  pauseAdminFf.checked = Boolean(settings.friendlyFire);
  syncMapPoolContainer(pauseAdminPoolEl, rot, settings.mapId, room.mapPool);
  pauseAdminDeleteConfirm.classList.add('hidden');
  pauseAdminDeleteBtn.classList.remove('hidden');
  updatePauseAdminRestartHint();
  renderPauseAdminRoster(engine.getRoomMembers(), role);
}

pauseAdminToggleBtn?.addEventListener('click', () => {
  pauseAdminCollapsed = !pauseAdminCollapsed;
  pauseAdminBody.classList.toggle('hidden', pauseAdminCollapsed);
  pauseAdminToggleBtn.textContent = pauseAdminCollapsed ? 'EXPAND' : 'HIDE';
});

pauseAdminPrivacy?.addEventListener('change', () => {
  const isPriv = pauseAdminPrivacy.value === 'private';
  pauseAdminBackfillWrap.classList.toggle('hidden', !isPriv);
  if (!isPriv) pauseAdminBackfill.checked = true;
  updatePauseAdminRestartHint();
});

for (const el of [pauseAdminMode, pauseAdminTeamSize, pauseAdminBackfill]) {
  el?.addEventListener('change', updatePauseAdminRestartHint);
}

pauseAdminApplyBtn?.addEventListener('click', () => {
  if (!engine || !engine.isRoomAdmin()) return;
  const cur = engine.getMatchSettings();
  const mapId = pauseAdminMap.value as MapId;
  const mapRotation: MapRotationMode = pauseAdminRotation.value === 'static' ? 'static' : 'rotate';
  const mapPool = mapRotation === 'static' ? [mapId] : readMapPoolFromContainer(pauseAdminPoolEl, mapId);
  const includeMapId = mapRotation === 'static' || mapId !== cur.mapId;
  const patch: RoomUpdatePatch = {
    name: sanitizeRoomName(pauseAdminName.value),
    privacy: pauseAdminPrivacy.value === 'private' ? 'private' : 'public',
    botBackfill: pauseAdminPrivacy.value === 'private' ? pauseAdminBackfill.checked : true,
    ...(includeMapId ? { mapId } : {}),
    mapRotation,
    mapPool,
    mode: pauseAdminMode.value as GameModeId,
    teamSize: Number(pauseAdminTeamSize.value) || 5,
    botDifficulty: pauseAdminDiff.value as BotDifficulty,
    scoreLimit: Number(pauseAdminScore.value) || 5,
    timeLimitSec: Math.max(60, Math.round((Number(pauseAdminTime.value) || 10) * 60)),
    friendlyFire: pauseAdminFf.checked,
  };
  engine.updateRoomConfig(patch);
  pauseMpToast.textContent = 'Applying room changes...';
});

pauseAdminDeleteBtn?.addEventListener('click', () => {
  pauseAdminDeleteBtn.classList.add('hidden');
  pauseAdminDeleteConfirm.classList.remove('hidden');
});

pauseAdminDeleteNo?.addEventListener('click', () => {
  pauseAdminDeleteConfirm.classList.add('hidden');
  pauseAdminDeleteBtn.classList.remove('hidden');
});

pauseAdminDeleteYes?.addEventListener('click', () => {
  pauseAdminDeleteConfirm.classList.add('hidden');
  pauseAdminDeleteBtn.classList.remove('hidden');
  engine?.deleteCurrentRoom();
});

// Leaderboards & Ghost Rival State (STARCREST-168)
let activeLbSubtab: 'tt' | 'career' = 'tt';
let activeLbMapId: MapId = 'mistfall_valley';
let activeLbSort: CareerSortMetric = 'bluePlates';
let activeLbHasWr = false;
interface PendingCareerRecord {
  summaryPayload: MatchSummaryPayload;
  callsign: string;
  localId: string;
  isMp: boolean;
}
const matchCareerGuard = new MatchCareerSubmissionGuard<PendingCareerRecord>(generateMatchId());
let pendingMpCareerTimer: number | null = null;
let endBannerLockedByTt = false;

function clearPendingMpCareerTimer(): void {
  if (pendingMpCareerTimer !== null) {
    window.clearTimeout(pendingMpCareerTimer);
    pendingMpCareerTimer = null;
  }
}

function resetMatchCareerTracking(): void {
  clearPendingMpCareerTimer();
  matchCareerGuard.reset(generateMatchId());
  endBannerLockedByTt = false;
}

function commitCareerMatchRecord(matchIdToSubmit: string, rec: PendingCareerRecord): void {
  clearPendingMpCareerTimer();
  const { summaryPayload, callsign, localId, isMp } = rec;
  const myRow =
    summaryPayload.rows.find((r) => r.isPlayer) ??
    summaryPayload.rows.find((r) => r.id === localId);
  if (!myRow) return;
  const won =
    summaryPayload.mode === 'time_trial'
      ? summaryPayload.timeTrial?.medal !== 'none'
      : summaryPayload.winnerActorId
        ? summaryPayload.winnerActorId === myRow.id
        : summaryPayload.winnerTeam === myRow.team;
  const durationSec = Math.max(
    summaryPayload.mode === 'time_trial' ? 5 : 10,
    Math.min(3600, Number(summaryPayload.durationSec) || 10)
  );
  const peakSpeed = Math.max(
    Number(myRow.topSpeedMs) || 0,
    summaryPayload.timeTrial?.peakSpeedMs ?? 0
  );
  const safeMidair = Math.max(myRow.midairHits, myRow.bluePlates);
  recordLocalCareerMatchDelta(callsign, {
    won,
    kills: myRow.kills,
    deaths: myRow.deaths,
    caps: myRow.caps,
    flagReturns: myRow.flagReturns,
    bluePlates: myRow.bluePlates,
    midairHits: safeMidair,
    genKills: myRow.genKills,
    topSpeedMs: peakSpeed,
    score: myRow.score,
  });
  if (!endBannerLockedByTt && summaryPayload.mode !== 'time_trial') {
    setEndLeaderboardBanner('Syncing career stats to global leaderboard...', 'sync');
  }
  void submitCareerStats({
    matchId: matchIdToSubmit,
    callsign,
    mapId: summaryPayload.mapId,
    mode: summaryPayload.mode,
    source: isMp ? 'multiplayer' : 'solo',
    durationSec,
    won,
    kills: Math.min(120, Math.max(0, Math.round(myRow.kills))),
    deaths: Math.min(120, Math.max(0, Math.round(myRow.deaths))),
    caps: Math.min(25, Math.max(0, Math.round(myRow.caps))),
    flagReturns: Math.min(40, Math.max(0, Math.round(myRow.flagReturns))),
    bluePlates: Math.min(60, Math.max(0, Math.round(myRow.bluePlates))),
    midairHits: Math.min(120, Math.max(0, Math.round(safeMidair))),
    genKills: Math.min(20, Math.max(0, Math.round(myRow.genKills))),
    topSpeedMs: Math.min(140, Math.max(0, Math.round(peakSpeed * 100) / 100)),
    score: Math.min(5000, Math.max(0, Math.round(myRow.score))),
  }).then((res) => {
    if (!matchEnded || endBannerLockedByTt) return;
    if (res.ok) {
      const p = res.data.profile;
      setEndLeaderboardBanner(
        `CAREER SYNCED (#${p.rank} BP) • Blue Plates: ${p.bluePlates} • Caps: ${p.caps} • Kills: ${p.kills} • Top Speed: ${Math.round(p.topSpeedMs)} m/s`,
        'sync'
      );
    } else if (res.offline) {
      setEndLeaderboardBanner('Career stats saved locally (offline).', 'offline');
    }
  });
}

function flushPendingMpCareerFallback(expectedMatchId?: string): void {
  clearPendingMpCareerTimer();
  const pending = matchCareerGuard.flushPendingFallback(expectedMatchId);
  if (pending) {
    commitCareerMatchRecord(pending.matchId, pending.payload);
  }
}

function loadStoredGhostPref(): GhostSourceId {
  try {
    const raw = window.localStorage.getItem(GHOST_PREF_STORAGE_KEY);
    if (raw === 'wr' || raw === 'pb' || raw === 'gold_par') return raw;
  } catch {
    // ignore
  }
  return 'wr';
}

function saveStoredGhostPref(pref: GhostSourceId): void {
  try {
    window.localStorage.setItem(GHOST_PREF_STORAGE_KEY, pref);
  } catch {
    // ignore
  }
}

let currentGhostPref: GhostSourceId = loadStoredGhostPref();

function setLbStatus(text: string, isError = false): void {
  lbStatusEl.textContent = text;
  lbStatusEl.classList.toggle('error', isError);
}

function setLbBackendPill(backend: LeaderboardBackend | 'offline' | 'loading'): void {
  if (backend === 'd1') {
    lbBackendPillEl.textContent = 'GLOBAL D1';
    lbBackendPillEl.className = 'lb-backend-pill online';
  } else if (backend === 'local') {
    lbBackendPillEl.textContent = 'LOCAL SERVER';
    lbBackendPillEl.className = 'lb-backend-pill online';
  } else if (backend === 'offline') {
    lbBackendPillEl.textContent = 'OFFLINE / LOCAL';
    lbBackendPillEl.className = 'lb-backend-pill offline';
  } else {
    lbBackendPillEl.textContent = 'SYNCING...';
    lbBackendPillEl.className = 'lb-backend-pill';
  }
}

function getCurrentCallsign(): string {
  return sanitizeCallsign(mpCallsignInput.value || loadStoredCallsign());
}

function renderMyCareerChips(
  profile: {
    callsign: string;
    matchesPlayed: number;
    wins: number;
    kills: number;
    caps: number;
    bluePlates: number;
    topSpeedMs: number;
  } | null
): void {
  lbMyCallsignEl.textContent = profile?.callsign || getCurrentCallsign();
  const chips: Array<{ label: string; value: string; accent?: boolean }> = [
    { label: 'BLUE PLATES', value: String(profile?.bluePlates ?? 0), accent: true },
    { label: 'CTF CAPS', value: String(profile?.caps ?? 0) },
    { label: 'KILLS', value: String(profile?.kills ?? 0) },
    { label: 'WINS', value: String(profile?.wins ?? 0) },
    { label: 'TOP SPEED', value: `${Math.round(profile?.topSpeedMs ?? 0)} m/s` },
    { label: 'MATCHES', value: String(profile?.matchesPlayed ?? 0) },
  ];
  const frag = document.createDocumentFragment();
  for (const c of chips) {
    const chip = document.createElement('div');
    chip.className = c.accent ? 'lb-stat-chip accent' : 'lb-stat-chip';
    const val = document.createElement('span');
    val.className = 'lb-stat-chip-val';
    val.textContent = c.value;
    const lbl = document.createElement('span');
    lbl.className = 'lb-stat-chip-lbl';
    lbl.textContent = c.label;
    chip.append(val, lbl);
    frag.appendChild(chip);
  }
  lbMyChipsEl.replaceChildren(frag);
}

function makeRankBadge(rank: number): HTMLElement {
  const badge = document.createElement('span');
  const tier = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'std';
  badge.className = `lb-rank-badge ${tier}`;
  badge.textContent = `#${rank}`;
  return badge;
}

function renderTimeTrialTable(
  mapId: MapId,
  entries: TimeTrialLeaderboardEntry[],
  worldRecord: TimeTrialLeaderboardEntry | null,
  offlineNotice?: string
): void {
  const mapDef = getMapDefinition(mapId);
  const myId = getOrCreatePlayerIdentity().playerId;
  activeLbHasWr = Boolean(worldRecord);

  if (worldRecord) {
    lbWrEyebrowEl.textContent = `#1 WORLD RECORD • ${mapDef.name.toUpperCase()}`;
    lbWrMetaEl.textContent = `${worldRecord.callsign} — ${worldRecord.elapsedSec.toFixed(2)}s (${worldRecord.medal.toUpperCase()}) • Peak ${Math.round(worldRecord.peakSpeedMs)} m/s • Avg ${Math.round(worldRecord.avgSpeedMs)} m/s`;
    lbRaceWrBtn.textContent = 'RACE #1 GHOST';
    lbDownloadWrBtn.disabled = false;
  } else {
    lbWrEyebrowEl.textContent = `NO GLOBAL RECORD YET • ${mapDef.name.toUpperCase()}`;
    lbWrMetaEl.textContent = `Gold Par: ${mapDef.timeTrialParSec.gold.toFixed(2)}s • Silver: ${mapDef.timeTrialParSec.silver.toFixed(2)}s • Bronze: ${mapDef.timeTrialParSec.bronze.toFixed(2)}s`;
    lbRaceWrBtn.textContent = 'SET FIRST RECORD';
    lbDownloadWrBtn.disabled = true;
  }

  const frag = document.createDocumentFragment();
  const head = document.createElement('div');
  head.className = 'lb-row lb-head lb-tt-grid';
  for (const [label, cls] of [
    ['RANK', ''],
    ['PILOT', ''],
    ['TIME', ''],
    ['MEDAL', ''],
    ['PEAK', 'lb-col-peak'],
    ['AVG', 'lb-col-avg'],
  ] as const) {
    const s = document.createElement('span');
    if (cls) s.className = cls;
    s.textContent = label;
    head.appendChild(s);
  }
  frag.appendChild(head);

  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mp-room-empty';
    empty.textContent = offlineNotice
      ? `Offline mode — ${offlineNotice}. Local PB & Gold Par ghosts remain playable.`
      : `No global runs recorded on ${mapDef.name} yet — click SET FIRST RECORD to claim #1!`;
    frag.appendChild(empty);
  } else {
    for (const e of entries) {
      const row = document.createElement('div');
      row.className = e.playerId === myId ? 'lb-row lb-tt-grid me' : 'lb-row lb-tt-grid';

      const rankCell = document.createElement('span');
      rankCell.appendChild(makeRankBadge(e.rank));

      const pilotCell = document.createElement('span');
      pilotCell.className = 'lb-pilot';
      pilotCell.textContent = e.playerId === myId ? `${e.callsign} (YOU)` : e.callsign;

      const timeCell = document.createElement('span');
      timeCell.className = 'lb-mono lb-primary-val';
      timeCell.textContent = `${e.elapsedSec.toFixed(2)}s`;

      const medalCell = document.createElement('span');
      const medalPill = document.createElement('span');
      medalPill.className = `lb-medal ${e.medal}`;
      medalPill.textContent = e.medal === 'none' ? 'CLEAR' : e.medal.toUpperCase();
      medalCell.appendChild(medalPill);

      const peakCell = document.createElement('span');
      peakCell.className = 'lb-mono lb-col-peak';
      peakCell.textContent = `${Math.round(e.peakSpeedMs)} m/s`;

      const avgCell = document.createElement('span');
      avgCell.className = 'lb-mono lb-col-avg';
      avgCell.textContent = `${Math.round(e.avgSpeedMs)} m/s`;

      row.append(rankCell, pilotCell, timeCell, medalCell, peakCell, avgCell);
      frag.appendChild(row);
    }
  }

  lbTtTableEl.replaceChildren(frag);
}

function renderCareerTable(
  sort: CareerSortMetric,
  entries: CareerLeaderboardEntry[],
  offlineNotice?: string
): void {
  const myId = getOrCreatePlayerIdentity().playerId;
  const frag = document.createDocumentFragment();

  const head = document.createElement('div');
  head.className = 'lb-row lb-head lb-career-grid';
  const cols: Array<[string, string, CareerSortMetric | null]> = [
    ['RANK', '', null],
    ['PILOT', '', null],
    ['BP', '', 'bluePlates'],
    ['CAPS', '', 'caps'],
    ['KILLS', '', 'kills'],
    ['WINS', '', 'wins'],
    ['SPEED', 'lb-col-speed', 'topSpeedMs'],
    ['MATCHES', 'lb-col-matches', null],
  ];
  for (const [label, cls, metric] of cols) {
    const s = document.createElement('span');
    s.className = [cls, metric === sort ? 'lb-sort-active' : ''].filter(Boolean).join(' ');
    s.textContent = label;
    head.appendChild(s);
  }
  frag.appendChild(head);

  if (entries.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mp-room-empty';
    empty.textContent = offlineNotice
      ? `Offline mode — ${offlineNotice}. Your local career cache is shown above.`
      : 'No career matches recorded yet — complete a Solo or Multiplayer match to claim #1!';
    frag.appendChild(empty);
  } else {
    for (const e of entries) {
      const row = document.createElement('div');
      row.className = e.playerId === myId ? 'lb-row lb-career-grid me' : 'lb-row lb-career-grid';

      const rankCell = document.createElement('span');
      rankCell.appendChild(makeRankBadge(e.rank));

      const pilotCell = document.createElement('span');
      pilotCell.className = 'lb-pilot';
      pilotCell.textContent = e.playerId === myId ? `${e.callsign} (YOU)` : e.callsign;

      const mkNum = (val: string, metric: CareerSortMetric | null, extraCls = ''): HTMLElement => {
        const s = document.createElement('span');
        s.className = ['lb-mono', extraCls, metric === sort ? 'lb-primary-val' : '']
          .filter(Boolean)
          .join(' ');
        s.textContent = val;
        return s;
      };

      row.append(
        rankCell,
        pilotCell,
        mkNum(String(e.bluePlates), 'bluePlates'),
        mkNum(String(e.caps), 'caps'),
        mkNum(String(e.kills), 'kills'),
        mkNum(String(e.wins), 'wins'),
        mkNum(`${Math.round(e.topSpeedMs)} m/s`, 'topSpeedMs', 'lb-col-speed'),
        mkNum(String(e.matchesPlayed), null, 'lb-col-matches')
      );
      frag.appendChild(row);
    }
  }

  lbCareerTableEl.replaceChildren(frag);
}

async function prefetchWorldRecordGhostForMap(mapId: MapId): Promise<boolean> {
  const res = await fetchWorldRecordGhost(mapId);
  if (res.ok && res.data?.ghost) {
    engine?.setCachedWorldRecordGhost(mapId, res.data.ghost);
    updateSoloGhostHint();
    return true;
  }
  if (!res.ok && res.status === 404) {
    engine?.setCachedWorldRecordGhost(mapId, null);
    updateSoloGhostHint();
  }
  return false;
}

function updateSoloGhostHint(): void {
  const mapId = soloMapSelect.value as MapId;
  const wr = loadCachedWrGhost(mapId);
  if (currentGhostPref === 'wr') {
    soloGhostHintEl.textContent = wr
      ? `Cached WR #1: ${wr.holderCallsign ? `${wr.holderCallsign} • ` : ''}${wr.elapsedSec.toFixed(2)}s`
      : 'No WR cached yet — falls back to PB → Gold Par';
  } else if (currentGhostPref === 'pb') {
    soloGhostHintEl.textContent = 'Races your local Personal Best (or Gold Par if unset)';
  } else {
    const gold = getMapDefinition(mapId).timeTrialParSec.gold;
    soloGhostHintEl.textContent = `Races deterministic Gold Par ghost (${gold.toFixed(2)}s)`;
  }
}

async function refreshLeaderboardData(): Promise<void> {
  setLbStatus('');
  setLbBackendPill('loading');
  renderMyCareerChips(loadLocalCareerCache());

  const [meRes, viewRes] = await Promise.all([
    fetchMyLeaderboardProfile(),
    activeLbSubtab === 'tt'
      ? fetchTimeTrialLeaderboard(activeLbMapId, 25)
      : fetchCareerLeaderboard(activeLbSort, 25),
  ]);

  if (meRes.ok) {
    setLbBackendPill(meRes.data.backend);
    renderMyCareerChips(meRes.data.profile ?? loadLocalCareerCache());
  }

  if (activeLbSubtab === 'tt') {
    const ttRes = viewRes as Awaited<ReturnType<typeof fetchTimeTrialLeaderboard>>;
    if (ttRes.ok) {
      setLbBackendPill(ttRes.data.backend);
      renderTimeTrialTable(activeLbMapId, ttRes.data.entries, ttRes.data.worldRecord);
      setLbStatus(
        ttRes.data.totalEntries > 0
          ? `Showing top ${ttRes.data.entries.length} of ${ttRes.data.totalEntries} pilots on ${getMapDefinition(activeLbMapId).name}.`
          : ''
      );
    } else {
      setLbBackendPill('offline');
      renderTimeTrialTable(activeLbMapId, [], null, ttRes.error);
      setLbStatus(`Unable to reach leaderboard server (${ttRes.error}).`, false);
    }
  } else {
    const carRes = viewRes as Awaited<ReturnType<typeof fetchCareerLeaderboard>>;
    if (carRes.ok) {
      setLbBackendPill(carRes.data.backend);
      renderCareerTable(activeLbSort, carRes.data.entries);
      setLbStatus(
        carRes.data.totalPlayers > 0
          ? `Showing top ${carRes.data.entries.length} of ${carRes.data.totalPlayers} ranked pilots.`
          : ''
      );
    } else {
      setLbBackendPill('offline');
      renderCareerTable(activeLbSort, [], carRes.error);
      setLbStatus(`Unable to reach leaderboard server (${carRes.error}).`, false);
    }
  }
}

function setActiveLbSubtab(subtab: 'tt' | 'career'): void {
  activeLbSubtab = subtab;
  const isTt = subtab === 'tt';
  lbSubtabTtBtn.classList.toggle('active', isTt);
  lbSubtabTtBtn.setAttribute('aria-selected', String(isTt));
  lbSubtabCareerBtn.classList.toggle('active', !isTt);
  lbSubtabCareerBtn.setAttribute('aria-selected', String(!isTt));
  lbViewTtEl.classList.toggle('visible', isTt);
  lbViewCareerEl.classList.toggle('visible', !isTt);
  void refreshLeaderboardData();
}

function selectLbMap(mapId: MapId): void {
  activeLbMapId = mapId;
  for (const el of Array.from(lbTtMapTabsEl.querySelectorAll('.lb-chip'))) {
    el.classList.toggle('active', (el as HTMLElement).dataset.map === mapId);
  }
  if (panelLb.classList.contains('visible') && activeLbSubtab === 'tt') {
    void refreshLeaderboardData();
  }
}

function setEndLeaderboardBanner(text: string | null, tone: 'wr' | 'pb' | 'sync' | 'offline' = 'sync'): void {
  if (!text) {
    endLeaderboardBannerEl.textContent = '';
    endLeaderboardBannerEl.className = 'end-leaderboard-banner hidden';
    return;
  }
  endLeaderboardBannerEl.textContent = text;
  endLeaderboardBannerEl.className = `end-leaderboard-banner tone-${tone}`;
}

function setActiveTab(tab: 'solo' | 'mp' | 'lb'): void {
  const isSolo = tab === 'solo';
  const isMp = tab === 'mp';
  const isLb = tab === 'lb';
  tabSolo.classList.toggle('active', isSolo);
  tabSolo.setAttribute('aria-selected', String(isSolo));
  tabMp.classList.toggle('active', isMp);
  tabMp.setAttribute('aria-selected', String(isMp));
  tabLb.classList.toggle('active', isLb);
  tabLb.setAttribute('aria-selected', String(isLb));
  panelSolo.classList.toggle('visible', isSolo);
  panelMp.classList.toggle('visible', isMp);
  panelLb.classList.toggle('visible', isLb);
  if (isMp) {
    void refreshPublicRooms();
    void refreshAdminRooms();
    void refreshServerHealthForVoice();
  } else if (isLb) {
    void refreshLeaderboardData();
  }
  syncBrowserAutoRefresh();
}

function syncPrivacyUi(): void {
  const isPrivate = mpPrivacySelect.value === 'private';
  mpBotBackfillWrap.classList.toggle('hidden', !isPrivate);
  if (!isPrivate) {
    mpBotBackfillCheck.checked = true;
  }
}

function renderRoomList(rooms: RoomSummary[]): void {
  lastFetchedPublicRooms = rooms;
  const filtered =
    activeBrowserModeFilter === 'all'
      ? rooms
      : rooms.filter((r) => (r.mode ?? 'ctf') === activeBrowserModeFilter);
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'mp-room-empty';
    empty.textContent =
      rooms.length > 0 && activeBrowserModeFilter !== 'all'
        ? `No public ${MODE_META[activeBrowserModeFilter].shortName} rooms active — switch filter or CREATE ROOM.`
        : 'No public rooms active yet — click QUICK PLAY or CREATE ROOM.';
    mpRoomListEl.replaceChildren(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const r of filtered) {
    const row = document.createElement('div');
    row.className = 'mp-room-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'mp-room-name';
    const titleSpan = document.createElement('span');
    titleSpan.className = 'mp-room-title';
    titleSpan.textContent = r.name;
    const badgesWrap = document.createElement('span');
    badgesWrap.className = 'mp-room-badges';
    const mapBadge = document.createElement('span');
    mapBadge.className = 'mp-room-badge map';
    mapBadge.textContent = r.mapId ? getMapDefinition(r.mapId).name : 'Mistfall Valley';
    const modeBadge = document.createElement('span');
    modeBadge.className = 'mp-room-badge mode';
    modeBadge.textContent = r.mode ? MODE_META[r.mode].shortName : 'CTF';
    badgesWrap.append(mapBadge, modeBadge);
    if (r.mapRotation === 'static') {
      const rotBadge = document.createElement('span');
      rotBadge.className = 'mp-room-badge rot';
      rotBadge.textContent = 'STATIC';
      badgesWrap.appendChild(rotBadge);
    } else if (r.mapPool && r.mapPool.length > 0 && r.mapPool.length < MAP_ORDER.length) {
      const rotBadge = document.createElement('span');
      rotBadge.className = 'mp-room-badge rot';
      rotBadge.textContent = `${r.mapPool.length}-MAP`;
      badgesWrap.appendChild(rotBadge);
    }
    if (r.friendlyFire) {
      const ffBadge = document.createElement('span');
      ffBadge.className = 'mp-room-badge ff';
      ffBadge.textContent = 'FF';
      badgesWrap.appendChild(ffBadge);
    }
    nameEl.append(titleSpan, badgesWrap);

    const codeEl = document.createElement('span');
    codeEl.className = 'mp-room-code';
    codeEl.textContent = r.code;

    const popEl = document.createElement('span');
    popEl.className = 'mp-room-pop';
    const specCount = r.spectatorCount ?? 0;
    popEl.textContent = specCount > 0 ? `${r.humanCount}/${r.maxHumans} (+${specCount}S)` : `${r.humanCount}/${r.maxHumans}`;

    const scoreEl = document.createElement('span');
    scoreEl.textContent = `${r.score.crimson_talon}-${r.score.azure_spire}`;

    const actionsWrap = document.createElement('span');
    actionsWrap.className = 'mp-room-actions';

    const joinBtn = document.createElement('button');
    joinBtn.type = 'button';
    joinBtn.className = 'mini-btn';
    joinBtn.textContent = r.humanCount >= r.maxHumans ? 'FULL' : 'JOIN';
    joinBtn.disabled = !assetsReady || mpBusy || r.humanCount >= r.maxHumans;
    joinBtn.addEventListener('click', () => {
      maybeAutoEnterFullscreen();
      void launchMultiplayerAction(() => {
        if (!netClient) throw new Error('Not connected');
        return netClient.joinRoom({ code: r.code });
      }, `Joining ${r.code}...`);
    });

    const specBtn = document.createElement('button');
    specBtn.type = 'button';
    specBtn.className = 'mini-btn';
    specBtn.textContent = 'SPEC';
    specBtn.disabled = !assetsReady || mpBusy;
    specBtn.addEventListener('click', () => {
      maybeAutoEnterFullscreen();
      void launchMultiplayerAction(() => {
        if (!netClient) throw new Error('Not connected');
        return netClient.joinRoom({ code: r.code, spectator: true });
      }, `Spectating ${r.code}...`);
    });

    const inviteBtn = document.createElement('button');
    inviteBtn.type = 'button';
    inviteBtn.className = 'mini-btn';
    inviteBtn.textContent = 'INVITE';
    inviteBtn.addEventListener('click', () => triggerCopyInvite(inviteBtn, r.code, mpStatusEl));

    actionsWrap.append(joinBtn, specBtn, inviteBtn);
    if (getStoredAdminToken(r.code)) {
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'mini-btn';
      editBtn.textContent = 'EDIT';
      editBtn.addEventListener('click', () => openLobbyEditRoomModal(r));

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn danger-btn';
      delBtn.textContent = pendingLobbyDeleteCode === r.code ? 'CONFIRM?' : 'DEL';
      delBtn.addEventListener('click', () => handleLobbyDeleteClick(r.code));
      actionsWrap.append(editBtn, delBtn);
    }
    row.append(nameEl, codeEl, popEl, scoreEl, actionsWrap);
    frag.appendChild(row);
  }
  mpRoomListEl.replaceChildren(frag);
}

async function refreshPublicRooms(): Promise<void> {
  try {
    const res = await fetch('/api/rooms', { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      rooms?: RoomSummary[];
      totalHumans?: number;
      onlinePlayers?: number;
    };
    const roomList = Array.isArray(data.rooms) ? data.rooms : [];
    const computedHumans = roomList.reduce((acc, r) => acc + r.humanCount, 0);
    lastOnlineHumans =
      typeof data.totalHumans === 'number' && Number.isFinite(data.totalHumans)
        ? data.totalHumans
        : computedHumans;
    lastPublicRoomCount = roomList.length;
    updatePlayNowButtonLabel();
    renderRoomList(roomList);
  } catch {
    lastOnlineHumans = 0;
    lastPublicRoomCount = 0;
    updatePlayNowButtonLabel();
    const empty = document.createElement('div');
    empty.className = 'mp-room-empty';
    empty.textContent = 'Multiplayer server offline (run `npm run dev:mp` for local play).';
    mpRoomListEl.replaceChildren(empty);
  }
}

function formatTelemetryStrip(): string {
  if (!engine) return '';
  const rep = engine.getTelemetryReport();
  const p = rep.perf;
  const g = rep.gameplay;
  return `FPS ${p.fpsAvg.toFixed(0)} (p95 ${p.frameTimeMsP95.toFixed(1)}ms) • DC ${p.drawCallsAvg.toFixed(0)} • Peak ${g.peakSpeedMs.toFixed(0)} m/s • K/D ${g.kills}/${g.deaths} • Caps ${g.caps}`;
}

function triggerTelemetryExport(): void {
  if (!engine) return;
  const json = engine.exportTelemetry();
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `starcrest-telemetry-${Date.now()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  pauseMpToast.textContent = 'Telemetry JSON exported.';
}

function triggerTelemetryClear(): void {
  if (!engine) return;
  engine.clearTelemetry();
  pauseMpToast.textContent = 'Local telemetry history cleared.';
}

pauseExportTelBtn.addEventListener('click', triggerTelemetryExport);
endExportTelBtn.addEventListener('click', triggerTelemetryExport);
pauseClearTelBtn.addEventListener('click', triggerTelemetryClear);
endClearTelBtn.addEventListener('click', triggerTelemetryClear);

function updatePauseOverlayForMode(): void {
  pauseTelemetryStrip.textContent = formatTelemetryStrip();
  const isMp = engine?.getMode() === 'multiplayer';
  pauseEyebrow.textContent = isMp ? 'MULTIPLAYER LINK LIVE' : 'COMBAT LINK PAUSED';
  pauseOfflineActions.classList.toggle('hidden', isMp);
  pauseMpActions.classList.toggle('hidden', !isMp);
  pauseMpBar.classList.toggle('hidden', !isMp);
  pauseMpVoicePanel?.classList.toggle('hidden', !isMp);
  pauseMpToast.textContent = '';
  if (isMp) {
    refreshPauseVoicePanel();
  }

  const specLabel = engine?.isSpectating() ? 'REJOIN TEAM' : 'SPECTATE';
  soloSpectateToggleBtn.textContent = specLabel;
  mpSpectateToggleBtn.textContent = specLabel;
  if (isMp) {
    const room = engine?.getRoomInfo();
    const mapNm = room?.mapId ? getMapDefinition(room.mapId).name : 'Mistfall Valley';
    const modeNm = room?.mode ? MODE_META[room.mode].shortName : 'CTF';
    const rotTag =
      room?.mapRotation === 'static'
        ? ' • STATIC'
        : room?.mapPool && room.mapPool.length > 0 && room.mapPool.length < MAP_ORDER.length
          ? ` • ${room.mapPool.length}-MAP`
          : '';
    const ffTag = room?.friendlyFire ? ' • FF' : '';
    pauseMpRoomLabel.textContent = `ROOM ${room?.code ?? '----'}`;
    pauseMpModeLabel.textContent = `${mapNm} • ${modeNm}${rotTag}${ffTag}`;
  }
  refreshPauseAdminPanel();
}

function updateUrlRoomParam(code: string | null): void {
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('auto');
    url.searchParams.delete('spectate');
    if (code) {
      url.searchParams.set('room', code);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState({}, '', url.toString());
  } catch {
    // ignore history API failures
  }
}

async function launchMultiplayerAction(
  action: () => Promise<import('./net/client').RoomJoinedPayload>,
  statusText: string
): Promise<void> {
  if (!engine || !assetsReady || mpBusy) return;
  mpBusy = true;
  setMpControlsDisabled(true);
  setMpStatus(statusText);

  try {
    const callsign = sanitizeCallsign(mpCallsignInput.value);
    mpCallsignInput.value = callsign;
    saveCallsign(callsign);

    disconnectLobbyAdminClient();
    if (!netClient) {
      netClient = new NetClient();
    }
    netClient.setVoicePersona(currentVoicePersona);
    await netClient.connect(callsign);
    const joined = await action();

    started = true;
    matchEnded = false;
    resetMatchCareerTracking();
    startOverlay.classList.remove('visible');
    stopBrowserAutoRefresh();
    pauseOverlay.classList.remove('visible');
    endOverlay.classList.remove('visible');
    renderMapVoteOverlay(null);
    setMpStatus('');
    hideInviteCard(false);
    updateUrlRoomParam(joined.room.code);
    engine.startMultiplayer(netClient, joined);
    syncVoiceRelayPills(engine.isVoiceTurnRelayActive());
    updatePauseOverlayForMode();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setMpStatus(msg, true);
  } finally {
    mpBusy = false;
    setMpControlsDisabled(false);
  }
}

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

function syncQuality(val: GraphicsQuality, persist = true): void {
  currentQuality = val;
  startQuality.value = val;
  pauseQuality.value = val;
  if (persist) saveQuality(val);
  engine?.setQuality(val);
}

function updateGamepadStatusUi(status: GamepadStatus): void {
  const shortName = status.connected ? status.name.replace(/\s*\([^)]*$/, '').trim().slice(0, 24) || status.name.slice(0, 24) : '';
  const text = status.connected ? `GAMEPAD: ${shortName}` : 'GAMEPAD: NOT DETECTED';
  startGamepadStatus.textContent = text;
  pauseGamepadStatus.textContent = text;
  startGamepadStatus.classList.toggle('connected', status.connected);
  pauseGamepadStatus.classList.toggle('connected', status.connected);
}

function syncController(partial: Partial<ControllerSettings>, persist = true): void {
  currentController = sanitizeControllerSettings({ ...currentController, ...partial });
  startTouchMode.value = currentController.touchControlsMode;
  pauseTouchMode.value = currentController.touchControlsMode;

  const moveSensTxt = currentController.touchMoveSensitivity.toFixed(2);
  startTouchMoveSens.value = moveSensTxt;
  pauseTouchMoveSens.value = moveSensTxt;
  startTouchMoveSensVal.textContent = moveSensTxt;
  pauseTouchMoveSensVal.textContent = moveSensTxt;

  const sensTxt = currentController.touchSensitivity.toFixed(1);
  startCtrlSens.value = sensTxt;
  pauseCtrlSens.value = sensTxt;
  startCtrlSensVal.textContent = sensTxt;
  pauseCtrlSensVal.textContent = sensTxt;

  const dzTxt = currentController.gamepadDeadzone.toFixed(2);
  startCtrlDz.value = dzTxt;
  pauseCtrlDz.value = dzTxt;
  startCtrlDzVal.textContent = dzTxt;
  pauseCtrlDzVal.textContent = dzTxt;

  startInvertY.checked = currentController.invertY;
  pauseInvertY.checked = currentController.invertY;
  const invLbl = currentController.invertY ? 'ON' : 'OFF';
  startInvertYVal.textContent = invLbl;
  pauseInvertYVal.textContent = invLbl;

  startRumble.checked = currentController.rumbleEnabled;
  pauseRumble.checked = currentController.rumbleEnabled;
  const rumLbl = currentController.rumbleEnabled ? 'ON' : 'OFF';
  startRumbleVal.textContent = rumLbl;
  pauseRumbleVal.textContent = rumLbl;

  if (persist) saveControllerSettings(currentController);
  engine?.setControllerSettings(currentController);
}

function syncAudio(partial: Partial<AudioSettings>, persist = true): void {
  currentAudio = { ...currentAudio, ...partial };
  const mPct = String(Math.round(currentAudio.masterVolume * 100));
  const sPct = String(Math.round(currentAudio.sfxVolume * 100));
  const aPct = String(Math.round(currentAudio.ambientVolume * 100));
  const muPct = String(Math.round(currentAudio.musicVolume * 100));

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

  if (startMusic && pauseMusic) {
    startMusic.value = muPct;
    pauseMusic.value = muPct;
  }
  if (startMusicVal && pauseMusicVal) {
    startMusicVal.textContent = `${muPct}%`;
    pauseMusicVal.textContent = `${muPct}%`;
  }

  const vPct = String(Math.round((currentAudio.voiceVolume ?? 0.9) * 100));
  if (startVoice && pauseVoice) {
    startVoice.value = vPct;
    pauseVoice.value = vPct;
  }
  if (startVoiceVal && pauseVoiceVal) {
    startVoiceVal.textContent = `${vPct}%`;
    pauseVoiceVal.textContent = `${vPct}%`;
  }

  startSpatial.value = currentAudio.spatialMode;
  pauseSpatial.value = currentAudio.spatialMode;

  if (persist) saveAudioSettings(currentAudio);
  engine?.setAudioSettings(currentAudio);
}

let currentVoicePersona: VoicePersona = loadStoredVoicePersona();

function syncVoicePersona(next: VoicePersona, persist = true): void {
  currentVoicePersona = sanitizeVoicePersona(next);
  if (startVoicePersona) startVoicePersona.value = currentVoicePersona;
  if (pauseVoicePersona) pauseVoicePersona.value = currentVoicePersona;
  if (persist) saveVoicePersona(currentVoicePersona);
  engine?.setVoicePersona(currentVoicePersona);
  netClient?.setVoicePersona(currentVoicePersona);
}

syncVoicePersona(currentVoicePersona, false);

let currentVoiceSettings: VoiceSettings = loadStoredVoiceSettings();
let pauseVoicePollTimer: number | null = null;
let lastPauseVoiceRosterSig = '';

function formatMicStatePill(state: VoiceMicState, enabled: boolean, deafened: boolean): string {
  if (!enabled) return 'VOICE OFF';
  if (deafened) return 'DEAFENED';
  switch (state) {
    case 'ready': return 'MIC READY';
    case 'requesting': return 'REQUESTING...';
    case 'denied': return 'MIC DENIED';
    case 'no_device': return 'NO MIC';
    case 'insecure_context': return 'HTTPS REQ';
    case 'unsupported': return 'LISTEN ONLY';
    default: return 'LISTEN READY';
  }
}

function syncVoiceSettings(partial: Partial<VoiceSettings>, persist = true): void {
  currentVoiceSettings = sanitizeVoiceSettings({ ...currentVoiceSettings, ...partial });
  if (mpVoiceEnabled) mpVoiceEnabled.checked = currentVoiceSettings.enabled;
  if (pauseVoiceEnabled) pauseVoiceEnabled.checked = currentVoiceSettings.enabled;
  if (mpVoiceRadio) mpVoiceRadio.checked = currentVoiceSettings.radioFilter;
  if (pauseVoiceRadio) pauseVoiceRadio.checked = currentVoiceSettings.radioFilter;
  if (mpVoiceDeafen) mpVoiceDeafen.checked = currentVoiceSettings.deafened;
  if (pauseVoiceDeafen) pauseVoiceDeafen.checked = currentVoiceSettings.deafened;
  if (mpVoiceMode) mpVoiceMode.value = currentVoiceSettings.inputMode;
  if (pauseVoiceMode) pauseVoiceMode.value = currentVoiceSettings.inputMode;
  if (mpVoiceChannel) mpVoiceChannel.value = currentVoiceSettings.channel;
  if (pauseVoiceChannel) pauseVoiceChannel.value = currentVoiceSettings.channel;
  if (mpVoiceDevice) mpVoiceDevice.value = currentVoiceSettings.inputDeviceId;
  if (pauseVoiceDevice) pauseVoiceDevice.value = currentVoiceSettings.inputDeviceId;
  if (persist) saveVoiceSettings(currentVoiceSettings);
  engine?.setVoiceSettings(currentVoiceSettings);
  const state = engine?.getVoiceHudState()?.micState ?? 'idle';
  const pill = formatMicStatePill(state, currentVoiceSettings.enabled, currentVoiceSettings.deafened);
  if (mpVoiceMicStatus) mpVoiceMicStatus.textContent = pill;
  if (pauseVoiceMicStatus) pauseVoiceMicStatus.textContent = pill;
}

async function populateVoiceDevices(): Promise<void> {
  const devices = engine
    ? await engine.enumerateVoiceDevices()
    : typeof navigator !== 'undefined' && navigator.mediaDevices?.enumerateDevices
      ? (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'audioinput')
      : [];
  const selects = [mpVoiceDevice, pauseVoiceDevice].filter((s): s is HTMLSelectElement => Boolean(s));
  for (const sel of selects) {
    const frag = document.createDocumentFragment();
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = 'Default Microphone';
    frag.appendChild(defOpt);
    for (let i = 0; i < devices.length; i++) {
      const d = devices[i];
      if (!d.deviceId) continue;
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `Microphone ${i + 1}`;
      frag.appendChild(opt);
    }
    sel.replaceChildren(frag);
    sel.value = currentVoiceSettings.inputDeviceId;
  }
}

function refreshPauseVoicePanel(): void {
  if (!engine || engine.getMode() !== 'multiplayer') return;
  const vHud = engine.getVoiceHudState();
  if (!vHud) return;
  const pill = formatMicStatePill(vHud.micState, vHud.enabled, vHud.deafened);
  if (pauseVoiceMicStatus) pauseVoiceMicStatus.textContent = pill;
  if (mpVoiceMicStatus) mpVoiceMicStatus.textContent = pill;
  syncVoiceRelayPills(engine.isVoiceTurnRelayActive());
  if (pauseVoiceMeterFill) {
    const pct = Math.min(100, Math.max(0, Math.round(vHud.localLevel * 100)));
    pauseVoiceMeterFill.style.width = `${pct}%`;
    pauseVoiceMeterFill.classList.toggle('tx', vHud.transmitting);
  }
  if (!pauseVoiceRosterEl) return;
  let sig = '';
  for (let i = 0; i < vHud.roster.length; i++) {
    const r = vHud.roster[i];
    sig += `${r.clientId}:${r.callsign}:${r.team}:${r.speaking ? 1 : 0}:${r.mutedByLocal ? 1 : 0}:${r.connected ? 1 : 0};`;
  }
  if (sig === lastPauseVoiceRosterSig) return;
  lastPauseVoiceRosterSig = sig;

  const frag = document.createDocumentFragment();
  if (vHud.roster.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'pause-voice-empty';
    empty.textContent = 'No other human players in room.';
    frag.appendChild(empty);
  } else {
    for (let i = 0; i < vHud.roster.length; i++) {
      const r = vHud.roster[i];
      const row = document.createElement('div');
      row.className = `pause-voice-row ${r.team === 'crimson_talon' ? 'crimson' : r.team === 'azure_spire' ? 'azure' : 'spec'}`;
      const dot = document.createElement('span');
      dot.className = r.speaking ? 'voice-dot speaking' : r.connected ? 'voice-dot connected' : 'voice-dot';
      const nameEl = document.createElement('span');
      nameEl.className = 'pause-voice-name';
      nameEl.textContent = r.callsign;
      const chEl = document.createElement('span');
      chEl.className = 'pause-voice-ch';
      chEl.textContent = r.channel === 'proximity' ? 'PROX' : r.channel.toUpperCase();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = r.mutedByLocal ? 'mini-btn voice-mute-btn muted' : 'mini-btn voice-mute-btn';
      btn.textContent = r.mutedByLocal ? 'UNMUTE' : 'MUTE';
      btn.addEventListener('click', () => {
        engine?.togglePeerVoiceMute(r.clientId);
        lastPauseVoiceRosterSig = '';
        refreshPauseVoicePanel();
      });
      row.append(dot, nameEl, chEl, btn);
      frag.appendChild(row);
    }
  }
  pauseVoiceRosterEl.replaceChildren(frag);
}

function setPauseVoicePolling(active: boolean): void {
  if (pauseVoicePollTimer !== null) {
    window.clearInterval(pauseVoicePollTimer);
    pauseVoicePollTimer = null;
  }
  if (active && engine?.getMode() === 'multiplayer') {
    lastPauseVoiceRosterSig = '';
    refreshPauseVoicePanel();
    pauseVoicePollTimer = window.setInterval(refreshPauseVoicePanel, 120);
  }
}

let currentVisorEnabled = loadStoredVisor();
let currentKeybinds: KeybindMap = loadStoredKeybinds();
let listeningKeyAction: KeyAction | null = null;

function syncVisor(enabled: boolean, persist = true): void {
  currentVisorEnabled = Boolean(enabled);
  startVisor.checked = currentVisorEnabled;
  pauseVisor.checked = currentVisorEnabled;
  const lbl = currentVisorEnabled ? 'ON' : 'OFF';
  startVisorVal.textContent = lbl;
  pauseVisorVal.textContent = lbl;
  if (persist) saveVisor(currentVisorEnabled);
  engine?.setVisorEnabled(currentVisorEnabled);
}

function renderKeybindsDrawer(): void {
  const frag = document.createDocumentFragment();
  for (const action of KEYBIND_ORDER) {
    const row = document.createElement('div');
    row.className = 'keybind-row';
    const lbl = document.createElement('span');
    lbl.className = 'keybind-label';
    lbl.textContent = KEYBIND_LABELS[action];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = listeningKeyAction === action ? 'keybind-btn listening' : 'keybind-btn';
    btn.textContent =
      listeningKeyAction === action ? 'PRESS KEY...' : formatKeyCode(currentKeybinds[action]);
    btn.addEventListener('click', () => {
      listeningKeyAction = action;
      keybindsHintEl.textContent = `Press a key for "${KEYBIND_LABELS[action]}" (Esc cancels)...`;
      renderKeybindsDrawer();
    });
    row.append(lbl, btn);
    frag.appendChild(row);
  }
  keybindsListEl.replaceChildren(frag);
}

function openKeybindsModal(): void {
  listeningKeyAction = null;
  keybindsHintEl.textContent = 'Click any action binding, then press a new key (Esc cancels; conflicting keys swap automatically).';
  renderKeybindsDrawer();
  keybindsOverlay.classList.add('visible');
}

function closeKeybindsModal(): void {
  listeningKeyAction = null;
  keybindsOverlay.classList.remove('visible');
}

window.addEventListener('keydown', (e) => {
  if (!listeningKeyAction) {
    if (e.code === 'Escape' && keybindsOverlay.classList.contains('visible')) {
      e.preventDefault();
      e.stopPropagation();
      closeKeybindsModal();
    }
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  if (e.code === 'Escape') {
    listeningKeyAction = null;
    keybindsHintEl.textContent = 'Rebind cancelled.';
    renderKeybindsDrawer();
    return;
  }
  if (RESERVED_KEY_CODES.has(e.code)) {
    keybindsHintEl.textContent = `"${formatKeyCode(e.code)}" is reserved by the system — press another key (or Esc to cancel).`;
    return;
  }
  const next = rebindAction(currentKeybinds, listeningKeyAction, e.code);
  currentKeybinds = next;
  saveKeybinds(currentKeybinds);
  engine?.setKeybinds(currentKeybinds);
  keybindsHintEl.textContent = `Bound "${KEYBIND_LABELS[listeningKeyAction]}" to ${formatKeyCode(currentKeybinds[listeningKeyAction])}.`;
  listeningKeyAction = null;
  renderKeybindsDrawer();
}, true);

startKeybindsBtn.addEventListener('click', openKeybindsModal);
pauseKeybindsBtn.addEventListener('click', openKeybindsModal);
keybindsCloseBtn.addEventListener('click', closeKeybindsModal);
keybindsResetBtn.addEventListener('click', () => {
  currentKeybinds = { ...DEFAULT_KEYBINDS };
  saveKeybinds(currentKeybinds);
  engine?.setKeybinds(currentKeybinds);
  listeningKeyAction = null;
  keybindsHintEl.textContent = 'All keybinds restored to defaults.';
  renderKeybindsDrawer();
});

function readSoloMatchSettings(): MatchSettings {
  const mode = soloModeSelect.value as GameModeId;
  const mapId = soloMapSelect.value as MapId;
  const teamSize = Number(soloTeamSizeSelect.value) || 5;
  const botDifficulty = soloDiffSelect.value as BotDifficulty;
  const scoreLimit = Number(soloScoreLimitInput.value) || getModeDefaults(mode).scoreLimit;
  const timeLimitSec = Math.max(60, Math.round((Number(soloTimeMinInput.value) || 10) * 60));
  const friendlyFire = soloFfCheck.checked;
  return { mapId, mode, teamSize, botDifficulty, scoreLimit, timeLimitSec, friendlyFire };
}

function updateSoloSetupUi(): void {
  const mode = soloModeSelect.value as GameModeId;
  const isTrial = mode === 'time_trial';
  soloTeamSizeSelect.disabled = isTrial;
  soloDiffSelect.disabled = isTrial;
  soloFfCheck.disabled = isTrial;
  soloFfVal.textContent = soloFfCheck.checked ? 'ON' : 'OFF';
  soloGhostRow.classList.toggle('hidden', !isTrial);
  if (isTrial) {
    updateSoloGhostHint();
    void prefetchWorldRecordGhostForMap(soloMapSelect.value as MapId);
  }
  if (assetsReady) {
    const mapNm = getMapDefinition(soloMapSelect.value).name.toUpperCase();
    const modeTag = MODE_META[mode].shortName;
    playBtn.textContent = `DEPLOY TO ${mapNm} (${modeTag})`;
  }
}

soloModeSelect.addEventListener('change', () => {
  const defs = getModeDefaults(soloModeSelect.value as GameModeId);
  soloScoreLimitInput.value = String(defs.scoreLimit);
  soloTimeMinInput.value = String(Math.round(defs.timeLimitSec / 60));
  updateSoloSetupUi();
});
soloMapSelect.addEventListener('change', () => {
  updateSoloSetupUi();
  engine?.previewLobbyMap(soloMapSelect.value as MapId);
});
soloFfCheck.addEventListener('change', updateSoloSetupUi);
mpModeSelect.addEventListener('change', () => {
  const defs = getModeDefaults(mpModeSelect.value as GameModeId);
  mpScoreLimitInput.value = String(defs.scoreLimit);
  mpTimeMinInput.value = String(Math.round(defs.timeLimitSec / 60));
});
mpMapSelect.addEventListener('change', () => {
  engine?.previewLobbyMap(mpMapSelect.value as MapId);
});

function renderMatchSummaryOverlay(payload?: MatchSummaryPayload): void {
  if (!payload) {
    endAccoladesEl.replaceChildren();
    endStatsTableEl.replaceChildren();
    return;
  }

  // 1. Accolade Award Cards (DOM API / textContent only!)
  const accFrag = document.createDocumentFragment();
  if (payload.timeTrial) {
    const tt = payload.timeTrial;
    const card = document.createElement('div');
    card.className = 'accolade-card gold';
    const t = document.createElement('div');
    t.className = 'accolade-card-title';
    t.textContent = `MEDAL: ${tt.medal.toUpperCase()}`;
    const v = document.createElement('div');
    v.className = 'accolade-card-val';
    v.textContent = `${tt.elapsedSec.toFixed(2)}s${tt.personalBestSec ? ` (PB ${tt.personalBestSec.toFixed(2)}s)` : ''}`;
    const s = document.createElement('div');
    s.className = 'accolade-card-who';
    s.textContent = `Peak ${tt.peakSpeedMs.toFixed(1)} m/s • Avg ${tt.avgSpeedMs.toFixed(1)} m/s`;
    card.append(t, v, s);
    accFrag.appendChild(card);
  }
  for (const aw of payload.accolades) {
    const card = document.createElement('div');
    card.className = `accolade-card ${aw.winnerTeam === 'crimson_talon' ? 'crimson' : 'azure'}`;
    const titleEl = document.createElement('div');
    titleEl.className = 'accolade-card-title';
    titleEl.textContent = aw.title;
    const whoEl = document.createElement('div');
    whoEl.className = 'accolade-card-who';
    whoEl.textContent = aw.winnerName;
    const valEl = document.createElement('div');
    valEl.className = 'accolade-card-val';
    valEl.textContent = aw.valueText;
    card.append(titleEl, whoEl, valEl);
    accFrag.appendChild(card);
  }
  endAccoladesEl.replaceChildren(accFrag);

  // 2. Full Sorted Post-Match Stats Table
  const tblFrag = document.createDocumentFragment();
  const hdr = document.createElement('div');
  hdr.className = 'end-stat-row header';
  for (const col of ['PLAYER', 'TEAM', 'SCORE', 'K/D', 'CAPS', 'BP', 'TOP SPD']) {
    const sp = document.createElement('span');
    sp.textContent = col;
    hdr.appendChild(sp);
  }
  tblFrag.appendChild(hdr);

  for (const r of payload.rows.slice(0, 12)) {
    const row = document.createElement('div');
    row.className = `end-stat-row${r.isPlayer ? ' me' : ''}`;
    const cells = [
      r.name,
      r.team === 'crimson_talon' ? 'CT' : 'AS',
      String(r.score),
      `${r.kills}/${r.deaths}`,
      String(r.caps),
      String(r.bluePlates),
      `${r.topSpeedMs.toFixed(0)} m/s`,
    ];
    for (let i = 0; i < cells.length; i++) {
      const sp = document.createElement('span');
      if (i === 1) sp.className = r.team === 'crimson_talon' ? 'team-tag-ct' : 'team-tag-as';
      sp.textContent = cells[i];
      row.appendChild(sp);
    }
    tblFrag.appendChild(row);
  }
  endStatsTableEl.replaceChildren(tblFrag);
}

function syncLeadIndicator(enabled: boolean, persist = true): void {
  currentLeadIndicator = Boolean(enabled);
  startLeadCaret.checked = currentLeadIndicator;
  pauseLeadCaret.checked = currentLeadIndicator;
  const label = currentLeadIndicator ? 'ON' : 'OFF';
  startLeadCaretVal.textContent = label;
  pauseLeadCaretVal.textContent = label;
  if (persist) saveLeadIndicator(currentLeadIndicator);
  engine?.setLeadIndicatorEnabled(currentLeadIndicator);
}

// Initialize audio sliders, lead caret toggle, visor, and tabs immediately
syncQuality(currentQuality, false);
syncAudio(currentAudio, false);
syncVoiceSettings(currentVoiceSettings, false);
syncLeadIndicator(currentLeadIndicator, false);
syncVisor(currentVisorEnabled, false);
syncController(currentController, false);
syncPrivacyUi();
if (deepLinkRoomCode.length === 4) {
  setActiveTab('mp');
  void loadInvitePreview(deepLinkRoomCode);
} else {
  // Fetch initial public room counts & voice TURN config on landing so PLAY NOW populates immediately
  void refreshPublicRooms();
  void refreshServerHealthForVoice();
}

tabSolo.addEventListener('click', () => setActiveTab('solo'));
tabMp.addEventListener('click', () => setActiveTab('mp'));
tabLb.addEventListener('click', () => setActiveTab('lb'));

soloGhostModeSelect.value = currentGhostPref;
soloGhostModeSelect.addEventListener('change', () => {
  const val = soloGhostModeSelect.value as GhostSourceId;
  currentGhostPref = val === 'wr' || val === 'pb' || val === 'gold_par' ? val : 'wr';
  saveStoredGhostPref(currentGhostPref);
  engine?.setTimeTrialGhostPreference(currentGhostPref);
  updateSoloGhostHint();
});

lbRefreshBtn.addEventListener('click', () => {
  void refreshLeaderboardData();
});
lbSubtabTtBtn.addEventListener('click', () => setActiveLbSubtab('tt'));
lbSubtabCareerBtn.addEventListener('click', () => setActiveLbSubtab('career'));

lbTtMapTabsEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement | null)?.closest('.lb-chip') as HTMLButtonElement | null;
  if (!btn || !btn.dataset.map) return;
  selectLbMap(btn.dataset.map as MapId);
});

lbCareerSortTabsEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement | null)?.closest('.lb-chip') as HTMLButtonElement | null;
  if (!btn || !btn.dataset.sort) return;
  activeLbSort = btn.dataset.sort as CareerSortMetric;
  for (const el of Array.from(lbCareerSortTabsEl.querySelectorAll('.lb-chip'))) {
    el.classList.toggle('active', el === btn);
  }
  void refreshLeaderboardData();
});

lbDownloadWrBtn.addEventListener('click', () => {
  if (!activeLbHasWr) return;
  lbDownloadWrBtn.disabled = true;
  void fetchWorldRecordGhost(activeLbMapId).then((res) => {
    lbDownloadWrBtn.disabled = !activeLbHasWr;
    if (!res.ok || !res.data?.ghost) {
      setLbStatus(`Could not download ghost: ${res.ok ? 'Missing ghost data' : res.error}`, true);
      return;
    }
    downloadGhostRunJson(res.data.ghost, {
      callsign: res.data.callsign,
      rank: res.data.rank,
      elapsedSec: res.data.elapsedSec,
    });
    const prevText = lbDownloadWrBtn.textContent ?? 'DOWNLOAD GHOST JSON';
    lbDownloadWrBtn.textContent = 'DOWNLOADED ✓';
    lbDownloadWrBtn.classList.add('copied');
    setTimeout(() => {
      lbDownloadWrBtn.textContent = prevText;
      lbDownloadWrBtn.classList.remove('copied');
    }, 1800);
  });
});

lbRaceWrBtn.addEventListener('click', () => {
  if (!engine || !assetsReady) return;
  const targetMap = activeLbMapId;
  lbRaceWrBtn.disabled = true;
  const launchRace = () => {
    lbRaceWrBtn.disabled = false;
    soloMapSelect.value = targetMap;
    soloModeSelect.value = 'time_trial';
    currentGhostPref = 'wr';
    soloGhostModeSelect.value = 'wr';
    saveStoredGhostPref('wr');
    engine?.setTimeTrialGhostPreference('wr');
    const defs = getModeDefaults('time_trial');
    soloScoreLimitInput.value = String(defs.scoreLimit);
    soloTimeMinInput.value = String(Math.round(defs.timeLimitSec / 60));
    updateSoloSetupUi();
    disconnectLobbyAdminClient();
    maybeAutoEnterFullscreen();
    started = true;
    matchEnded = false;
    resetMatchCareerTracking();
    setEndLeaderboardBanner(null);
    startOverlay.classList.remove('visible');
    stopBrowserAutoRefresh();
    pauseOverlay.classList.remove('visible');
    endOverlay.classList.remove('visible');
    renderMapVoteOverlay(null);
    updateUrlRoomParam(null);
    engine?.startOffline(readSoloMatchSettings());
    updatePauseOverlayForMode();
  };

  if (activeLbHasWr) {
    setLbStatus(`Downloading #1 WR ghost for ${getMapDefinition(targetMap).name}...`);
    void prefetchWorldRecordGhostForMap(targetMap).finally(launchRace);
  } else {
    launchRace();
  }
});
mpPrivacySelect.addEventListener('change', syncPrivacyUi);
mpCallsignInput.addEventListener('change', () => {
  const clean = sanitizeCallsign(mpCallsignInput.value);
  mpCallsignInput.value = clean;
  saveCallsign(clean);
});
mpJoinCodeInput.addEventListener('input', () => {
  mpJoinCodeInput.value = sanitizeRoomCode(mpJoinCodeInput.value).slice(0, 4);
  syncJoinCopyButtonState();
});
mpJoinCopyBtn.addEventListener('click', () => {
  const code = sanitizeRoomCode(mpJoinCodeInput.value).slice(0, 4);
  if (code.length === 4) {
    triggerCopyInvite(mpJoinCopyBtn, code, mpStatusEl);
  }
});
mpRefreshBtn.addEventListener('click', () => {
  void refreshPublicRooms();
  void refreshAdminRooms();
  void refreshServerHealthForVoice(true);
});

mpInviteDismissBtn.addEventListener('click', () => {
  hideInviteCard(true);
});
mpInviteCopyBtn.addEventListener('click', () => {
  if (!activeInviteCode) return;
  triggerCopyInvite(mpInviteCopyBtn, activeInviteCode, mpStatusEl, {
    spectate: inviteParams.spectate,
  });
});
mpInviteJoinBtn.addEventListener('click', () => {
  if (!activeInviteCode) return;
  const code = activeInviteCode;
  maybeAutoEnterFullscreen();
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    return netClient.joinRoom({ code });
  }, `Joining invite room ${code}...`);
});
mpInviteSpectateBtn.addEventListener('click', () => {
  if (!activeInviteCode) return;
  const code = activeInviteCode;
  maybeAutoEnterFullscreen();
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    return netClient.joinRoom({ code, spectator: true });
  }, `Spectating invite room ${code}...`);
});

mpModeFiltersEl.addEventListener('click', (ev) => {
  const btn = (ev.target as HTMLElement | null)?.closest('.mp-filter-chip') as HTMLButtonElement | null;
  if (!btn) return;
  const raw = btn.dataset.mode ?? 'all';
  activeBrowserModeFilter = raw === 'all' ? 'all' : (raw as GameModeId);
  for (const el of Array.from(mpModeFiltersEl.querySelectorAll('.mp-filter-chip'))) {
    el.classList.toggle('active', el === btn);
  }
  updateQuickPlayButtonLabel();
  renderRoomList(lastFetchedPublicRooms);
});

lobbyPlayNowBtn.addEventListener('click', () => {
  maybeAutoEnterFullscreen();
  const preferredMode =
    panelMp.classList.contains('visible') && activeBrowserModeFilter !== 'all'
      ? activeBrowserModeFilter
      : undefined;
  if (!panelMp.classList.contains('visible')) {
    setActiveTab('mp');
  }
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    return netClient.joinRoom({ quickPlay: true, preferredMode });
  }, 'Finding best active room...');
});

mpQuickPlayBtn.addEventListener('click', () => {
  maybeAutoEnterFullscreen();
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    const preferredMode = activeBrowserModeFilter !== 'all' ? activeBrowserModeFilter : undefined;
    return netClient.joinRoom({ quickPlay: true, preferredMode });
  }, 'Connecting to Quick Play...');
});

window.addEventListener('keydown', (ev) => {
  if (!endOverlay.classList.contains('visible') || engine?.getMode() !== 'multiplayer') return;
  if (!activeMapVoteState || activeMapVoteState.candidates.length === 0) return;
  const target = ev.target as HTMLElement | null;
  if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
  let idx = -1;
  if (ev.code === 'Digit1' || ev.key === '1') idx = 0;
  else if (ev.code === 'Digit2' || ev.key === '2') idx = 1;
  else if (ev.code === 'Digit3' || ev.key === '3') idx = 2;
  if (idx >= 0 && idx < activeMapVoteState.candidates.length) {
    ev.preventDefault();
    engine.castMapVote(idx);
  }
});

mpCreateBtn.addEventListener('click', () => {
  maybeAutoEnterFullscreen();
  const privacy: RoomPrivacy = mpPrivacySelect.value === 'private' ? 'private' : 'public';
  const botBackfill = privacy === 'private' ? mpBotBackfillCheck.checked : true;
  const rawName = mpRoomNameInput.value.trim();
  const name = rawName ? sanitizeRoomName(rawName) : undefined;
  const mapId = mpMapSelect.value as MapId;
  const mapRotation: MapRotationMode = mpMapRotationSelect.value === 'static' ? 'static' : 'rotate';
  const mapPool = mapRotation === 'static' ? [mapId] : readMapPoolFromContainer(mpMapPoolEl, mapId);
  const mode = mpModeSelect.value as GameModeId;
  const teamSize = Number(mpTeamSizeSelect.value) || 5;
  const botDifficulty = mpDiffSelect.value as BotDifficulty;
  const scoreLimit = Number(mpScoreLimitInput.value) || getModeDefaults(mode).scoreLimit;
  const timeLimitSec = Math.max(60, Math.round((Number(mpTimeMinInput.value) || 10) * 60));
  const friendlyFire = mpFfCheck.checked;
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    return netClient.createRoom({
      name,
      privacy,
      botBackfill,
      mapId,
      mapRotation,
      mapPool,
      mode,
      teamSize,
      botDifficulty,
      scoreLimit,
      timeLimitSec,
      friendlyFire,
    });
  }, 'Creating room...');
});

const handleJoinByCode = (): void => {
  const code = sanitizeRoomCode(mpJoinCodeInput.value).slice(0, 4);
  mpJoinCodeInput.value = code;
  if (code.length < 4) {
    setMpStatus('Enter a 4-character room code.', true);
    return;
  }
  maybeAutoEnterFullscreen();
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    return netClient.joinRoom({ code });
  }, `Joining room ${code}...`);
};

mpJoinBtn.addEventListener('click', handleJoinByCode);
mpSpectateBtn.addEventListener('click', () => {
  const code = sanitizeRoomCode(mpJoinCodeInput.value).slice(0, 4);
  mpJoinCodeInput.value = code;
  if (code.length < 4) {
    setMpStatus('Enter a 4-character room code to spectate.', true);
    return;
  }
  maybeAutoEnterFullscreen();
  void launchMultiplayerAction(() => {
    if (!netClient) throw new Error('Not connected');
    return netClient.joinRoom({ code, spectator: true });
  }, `Spectating room ${code}...`);
});
mpJoinCodeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    handleJoinByCode();
  }
});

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
startLeadCaret.addEventListener('change', () => syncLeadIndicator(startLeadCaret.checked));
pauseLeadCaret.addEventListener('change', () => syncLeadIndicator(pauseLeadCaret.checked));
startVisor.addEventListener('change', () => syncVisor(startVisor.checked));
pauseVisor.addEventListener('change', () => syncVisor(pauseVisor.checked));

startOverlay.addEventListener('pointerdown', () => {
  if (startOverlay.classList.contains('visible')) {
    engine?.setMusicState('menu');
  }
});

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
startMusic?.addEventListener('input', () =>
  syncAudio({ musicVolume: Number(startMusic.value) / 100 })
);
pauseMusic?.addEventListener('input', () =>
  syncAudio({ musicVolume: Number(pauseMusic.value) / 100 })
);
startVoice?.addEventListener('input', () =>
  syncAudio({ voiceVolume: Number(startVoice.value) / 100 })
);
pauseVoice?.addEventListener('input', () =>
  syncAudio({ voiceVolume: Number(pauseVoice.value) / 100 })
);
startVoicePersona?.addEventListener('change', () =>
  syncVoicePersona(sanitizeVoicePersona(startVoicePersona.value))
);
pauseVoicePersona?.addEventListener('change', () =>
  syncVoicePersona(sanitizeVoicePersona(pauseVoicePersona.value))
);
startVoicePreviewBtn?.addEventListener('click', () => {
  void engine?.previewVoicePersona(currentVoicePersona, 'callout');
});
pauseVoicePreviewBtn?.addEventListener('click', () => {
  void engine?.previewVoicePersona(currentVoicePersona, 'callout');
});
startScreamPreviewBtn?.addEventListener('click', () => {
  void engine?.previewVoicePersona(currentVoicePersona, 'scream');
});
pauseScreamPreviewBtn?.addEventListener('click', () => {
  void engine?.previewVoicePersona(currentVoicePersona, 'scream');
});

mpVoiceEnabled?.addEventListener('change', () => syncVoiceSettings({ enabled: mpVoiceEnabled.checked }));
pauseVoiceEnabled?.addEventListener('change', () => syncVoiceSettings({ enabled: pauseVoiceEnabled.checked }));
mpVoiceRadio?.addEventListener('change', () => syncVoiceSettings({ radioFilter: mpVoiceRadio.checked }));
pauseVoiceRadio?.addEventListener('change', () => syncVoiceSettings({ radioFilter: pauseVoiceRadio.checked }));
mpVoiceDeafen?.addEventListener('change', () => syncVoiceSettings({ deafened: mpVoiceDeafen.checked }));
pauseVoiceDeafen?.addEventListener('change', () => syncVoiceSettings({ deafened: pauseVoiceDeafen.checked }));
mpVoiceMode?.addEventListener('change', () => syncVoiceSettings({ inputMode: mpVoiceMode.value as VoiceInputMode }));
pauseVoiceMode?.addEventListener('change', () => syncVoiceSettings({ inputMode: pauseVoiceMode.value as VoiceInputMode }));
mpVoiceChannel?.addEventListener('change', () => syncVoiceSettings({ channel: mpVoiceChannel.value as VoiceChannelMode }));
pauseVoiceChannel?.addEventListener('change', () => syncVoiceSettings({ channel: pauseVoiceChannel.value as VoiceChannelMode }));
mpVoiceDevice?.addEventListener('change', () => syncVoiceSettings({ inputDeviceId: mpVoiceDevice.value }));
pauseVoiceDevice?.addEventListener('change', () => syncVoiceSettings({ inputDeviceId: pauseVoiceDevice.value }));

const handleEnableMicClick = async (): Promise<void> => {
  if (!engine) return;
  const st = await engine.requestVoiceMic();
  const pill = formatMicStatePill(st, currentVoiceSettings.enabled, currentVoiceSettings.deafened);
  if (mpVoiceMicStatus) mpVoiceMicStatus.textContent = pill;
  if (pauseVoiceMicStatus) pauseVoiceMicStatus.textContent = pill;
  if (st === 'ready') {
    await populateVoiceDevices();
  }
};
mpVoiceEnableMicBtn?.addEventListener('click', () => void handleEnableMicClick());
pauseVoiceEnableMicBtn?.addEventListener('click', () => void handleEnableMicClick());
startSpatial.addEventListener('change', () =>
  syncAudio({ spatialMode: startSpatial.value as SpatialAudioMode })
);
pauseSpatial.addEventListener('change', () =>
  syncAudio({ spatialMode: pauseSpatial.value as SpatialAudioMode })
);

startTouchMode.addEventListener('change', () =>
  syncController({ touchControlsMode: startTouchMode.value as TouchControlsMode })
);
pauseTouchMode.addEventListener('change', () =>
  syncController({ touchControlsMode: pauseTouchMode.value as TouchControlsMode })
);
startTouchMoveSens.addEventListener('input', () => {
  syncController({ touchMoveSensitivity: Number(startTouchMoveSens.value) });
});
pauseTouchMoveSens.addEventListener('input', () => {
  syncController({ touchMoveSensitivity: Number(pauseTouchMoveSens.value) });
});
startCtrlSens.addEventListener('input', () => {
  const v = Number(startCtrlSens.value);
  syncController({ gamepadSensitivity: v, touchSensitivity: v });
});
pauseCtrlSens.addEventListener('input', () => {
  const v = Number(pauseCtrlSens.value);
  syncController({ gamepadSensitivity: v, touchSensitivity: v });
});
startCtrlDz.addEventListener('input', () =>
  syncController({ gamepadDeadzone: Number(startCtrlDz.value) })
);
pauseCtrlDz.addEventListener('input', () =>
  syncController({ gamepadDeadzone: Number(pauseCtrlDz.value) })
);
startInvertY.addEventListener('change', () =>
  syncController({ invertY: startInvertY.checked })
);
pauseInvertY.addEventListener('change', () =>
  syncController({ invertY: pauseInvertY.checked })
);
startRumble.addEventListener('change', () =>
  syncController({ rumbleEnabled: startRumble.checked })
);
pauseRumble.addEventListener('change', () =>
  syncController({ rumbleEnabled: pauseRumble.checked })
);

playBtn.addEventListener('click', () => {
  if (!engine) return;
  disconnectLobbyAdminClient();
  maybeAutoEnterFullscreen();
  started = true;
  matchEnded = false;
  resetMatchCareerTracking();
  setEndLeaderboardBanner(null);
  startOverlay.classList.remove('visible');
  stopBrowserAutoRefresh();
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  renderMapVoteOverlay(null);
  updateUrlRoomParam(null);
  engine.startOffline(readSoloMatchSettings());
  updatePauseOverlayForMode();
});

soloSpectateToggleBtn.addEventListener('click', () => {
  if (!engine) return;
  engine.setSpectatorMode(!engine.isSpectating());
  pauseOverlay.classList.remove('visible');
  engine.start();
});

soloLobbyBtn.addEventListener('click', () => {
  if (!engine) return;
  started = false;
  matchEnded = false;
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  startOverlay.classList.add('visible');
  engine.returnToLobby(soloMapSelect.value as MapId);
  updateSoloSetupUi();
});

mpSpectateToggleBtn.addEventListener('click', () => {
  if (!engine) return;
  engine.setSpectatorMode(!engine.isSpectating());
  pauseOverlay.classList.remove('visible');
  engine.start();
});

resumeBtn.addEventListener('click', () => {
  if (!engine) return;
  pauseOverlay.classList.remove('visible');
  engine.start();
});

mpResumeBtn.addEventListener('click', () => {
  if (!engine) return;
  pauseOverlay.classList.remove('visible');
  engine.start();
});

mpSwitchTeamBtn.addEventListener('click', () => {
  if (!engine) return;
  engine.switchTeam();
  pauseMpToast.textContent = 'Team switch requested...';
});

mpCopyInviteBtn.addEventListener('click', () => {
  const room = engine?.getRoomInfo();
  if (!room) return;
  triggerCopyInvite(mpCopyInviteBtn, room.code, pauseMpToast);
});

endCopyInviteBtn.addEventListener('click', () => {
  const room = engine?.getRoomInfo();
  if (!room) return;
  triggerCopyInvite(endCopyInviteBtn, room.code);
});

const handleLeaveMatch = (notice?: string): void => {
  if (!engine) return;
  flushPendingMpCareerFallback();
  started = false;
  matchEnded = false;
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  startOverlay.classList.add('visible');
  updateUrlRoomParam(null);
  engine.leaveMultiplayer();
  engine.returnToLobby(mpMapSelect.value as MapId);
  netClient = null;
  syncVoiceRelayPills(lobbyVoiceTurnConfigured);
  setActiveTab('mp');
  if (notice) {
    setMpStatus(notice, false);
  }
};

mpLeaveBtn.addEventListener('click', () => handleLeaveMatch());
endLeaveBtn.addEventListener('click', () => handleLeaveMatch());

restartBtn.addEventListener('click', () => {
  if (!engine) return;
  matchEnded = false;
  resetMatchCareerTracking();
  setEndLeaderboardBanner(null);
  pauseOverlay.classList.remove('visible');
  endOverlay.classList.remove('visible');
  engine.restart();
});

rematchBtn.addEventListener('click', () => {
  if (!engine) return;
  matchEnded = false;
  resetMatchCareerTracking();
  setEndLeaderboardBanner(null);
  endOverlay.classList.remove('visible');
  engine.restart();
});

endLeaderboardBtn.addEventListener('click', () => {
  if (!engine) return;
  const settings = engine.getMatchSettings();
  const isTrial = settings.mode === 'time_trial';
  const isMp = engine.getMode() === 'multiplayer';
  if (isMp) {
    handleLeaveMatch();
  } else {
    started = false;
    matchEnded = false;
    pauseOverlay.classList.remove('visible');
    endOverlay.classList.remove('visible');
    startOverlay.classList.add('visible');
    engine.returnToLobby(settings.mapId);
    updateSoloSetupUi();
  }
  if (isTrial) {
    selectLbMap(settings.mapId);
    activeLbSubtab = 'tt';
  } else {
    activeLbSubtab = 'career';
  }
  setActiveTab('lb');
  setActiveLbSubtab(activeLbSubtab);
});

const renderer = GameWorld.createRenderer(canvas);

void loadGameAssets(renderer, (pct) => {
  playBtn.textContent = `LOADING ASSETS ${pct}%...`;
}).then((assets) => {
  engine = new GameEngine(canvas, renderer, hudRoot, assets, {
    onPauseChange: (paused) => {
      if (!started || matchEnded) return;
      if (paused) updatePauseOverlayForMode();
      pauseOverlay.classList.toggle('visible', paused);
      setPauseVoicePolling(paused);
    },
    onMatchEnd: (winner, summary, rematchCountdownSec, payload, authoritative = true) => {
      matchEnded = true;
      setPauseVoicePolling(false);
      pauseOverlay.classList.remove('visible');
      endTitle.textContent = winner;
      endSummary.textContent = summary;
      renderMatchSummaryOverlay(payload ?? engine?.getMatchSummary());
      const isMp = engine?.getMode() === 'multiplayer';
      if (!isMp) renderMapVoteOverlay(null);
      rematchBtn.classList.toggle('hidden', isMp);
      rematchBtn.textContent =
        engine?.getMatchSettings().mode === 'time_trial' ? 'RUN AGAIN' : 'PLAY REMATCH';
      endCopyInviteBtn.classList.toggle('hidden', !isMp);
      endLeaveBtn.classList.toggle('hidden', !isMp);
      if (isMp && rematchCountdownSec !== undefined) {
        endSummary.textContent = `${summary}`;
      }
      endTelemetryStrip.textContent = formatTelemetryStrip();
      const summaryPayload = payload ?? engine?.getMatchSummary();
      if (summaryPayload && engine && !engine.isLocalSpectating()) {
        const decision = matchCareerGuard.onMatchEnd(
          {
            summaryPayload,
            callsign: getCurrentCallsign(),
            localId: engine.getLocalPlayerId(),
            isMp,
          },
          { isMp, authoritative: Boolean(authoritative && payload) }
        );
        if (decision.action === 'record') {
          commitCareerMatchRecord(decision.matchId, decision.payload);
        } else if (decision.action === 'defer') {
          if (!endBannerLockedByTt && summaryPayload.mode !== 'time_trial') {
            setEndLeaderboardBanner('Syncing career stats to global leaderboard...', 'sync');
          }
          clearPendingMpCareerTimer();
          const deferredMatchId = decision.matchId;
          pendingMpCareerTimer = window.setTimeout(() => {
            flushPendingMpCareerFallback(deferredMatchId);
          }, 2500);
        }
      }
      endOverlay.classList.add('visible');
    },
    onMatchCountdown: (_sec, summaryText) => {
      if (matchEnded) {
        endSummary.textContent = summaryText;
      }
    },
    onMatchResume: () => {
      matchEnded = false;
      resetMatchCareerTracking();
      setEndLeaderboardBanner(null);
      renderMapVoteOverlay(null);
      endOverlay.classList.remove('visible');
      pauseOverlay.classList.remove('visible');
    },
    onMapVoteState: (vote) => {
      renderMapVoteOverlay(vote);
    },
    onMultiplayerMatchRestarted: () => {
      matchEnded = false;
      resetMatchCareerTracking();
      setEndLeaderboardBanner(null);
      renderMapVoteOverlay(null);
      endOverlay.classList.remove('visible');
      pauseOverlay.classList.remove('visible');
      updatePauseOverlayForMode();
    },
    onNetError: (message) => {
      if (pauseOverlay.classList.contains('visible')) {
        pauseMpToast.textContent = message;
      }
    },
    onLeaveMultiplayer: () => {
      flushPendingMpCareerFallback();
      setPauseVoicePolling(false);
      started = false;
      matchEnded = false;
    },
    onGamepadStatusChange: (status) => {
      updateGamepadStatusUi(status);
    },
    onToggleFullscreen: () => {
      handleToggleFullscreen();
    },
    onRoomAdminChange: (role, members) => {
      const isAdmin = Boolean(engine && engine.isRoomAdmin());
      const wasHidden = pauseMpAdminPanel.classList.contains('hidden');
      pauseMpAdminPanel.classList.toggle('hidden', !isAdmin);
      if (!isAdmin) return;
      if (wasHidden) {
        refreshPauseAdminPanel();
      } else {
        pauseAdminRoleBadge.textContent = role === 'creator' ? 'CREATOR' : 'ADMIN';
        pauseAdminRoleBadge.className = role === 'creator' ? 'admin-role-badge creator' : 'admin-role-badge';
        renderPauseAdminRoster(members, role);
      }
    },
    onRoomUpdated: (room, restarted) => {
      updatePauseOverlayForMode();
      if (pauseOverlay.classList.contains('visible')) {
        pauseMpToast.textContent = restarted
          ? `Room ${room.code} updated & restarted.`
          : `Room ${room.code} settings saved.`;
      }
    },
    onRoomClosed: (code, reason) => {
      removeStoredAdminToken(code);
      handleLeaveMatch(reason || `Room [${code}] closed by admin.`);
    },
    onTimeTrialFinish: (result) => {
      const callsign = getCurrentCallsign();
      endBannerLockedByTt = true;
      setEndLeaderboardBanner('Verifying & uploading Time-Trial ghost run...', 'sync');
      void submitTimeTrialRun({
        callsign,
        mapId: result.mapId,
        elapsedSec: result.elapsedSec,
        peakSpeedMs: result.peakSpeedMs,
        avgSpeedMs: result.avgSpeedMs,
        splitTimes: result.splitTimes,
        ghost: result.ghost,
      }).then((res) => {
        if (res.ok) {
          const d = res.data;
          const mapNm = getMapDefinition(result.mapId).name;
          if (d.isNewWorldRecord) {
            engine?.setCachedWorldRecordGhost(result.mapId, {
              ...result.ghost,
              source: 'wr',
              holderCallsign: callsign,
            });
            setEndLeaderboardBanner(
              `NEW #1 WORLD RECORD • ${mapNm} • ${d.entry.elapsedSec.toFixed(2)}s (#1 of ${d.totalEntries})`,
              'wr'
            );
          } else if (d.isNewPersonalBest) {
            setEndLeaderboardBanner(
              `NEW PERSONAL BEST • Global Rank #${d.rank} of ${d.totalEntries} (${d.entry.elapsedSec.toFixed(2)}s)`,
              'pb'
            );
          } else {
            setEndLeaderboardBanner(
              `GLOBAL RANK #${d.rank} of ${d.totalEntries} • Global PB: ${d.entry.elapsedSec.toFixed(2)}s`,
              'sync'
            );
          }
        } else if (res.offline) {
          setEndLeaderboardBanner('Run & PB ghost saved locally (offline).', 'offline');
        } else {
          setEndLeaderboardBanner(`Local PB saved (${res.error}).`, 'offline');
        }
      });
    },
  });
  engine.setTimeTrialGhostPreference(currentGhostPref);
  engine.setSensitivity(currentSens);
  engine.setFov(currentFov);
  engine.setQuality(currentQuality);
  engine.setAudioSettings(currentAudio);
  engine.setVoiceSettings(currentVoiceSettings);
  engine.setVoicePersona(currentVoicePersona);
  void populateVoiceDevices();
  engine.setLeadIndicatorEnabled(currentLeadIndicator);
  engine.setVisorEnabled(currentVisorEnabled);
  engine.setKeybinds(currentKeybinds);
  engine.setControllerSettings(currentController);
  updateGamepadStatusUi(engine.getGamepadStatus());
  syncFullscreenUi(isFullscreenActive());

  assetsReady = true;
  playBtn.disabled = false;
  updateSoloSetupUi();
  updatePlayNowButtonLabel();
  setMpControlsDisabled(false);

  if (activeInviteCode && inviteParams.autoJoin) {
    const autoCode = activeInviteCode;
    setActiveTab('mp');
    void launchMultiplayerAction(() => {
      if (!netClient) throw new Error('Not connected');
      return netClient.joinRoom({
        code: autoCode,
        spectator: inviteParams.spectate,
      });
    }, inviteParams.spectate
      ? `Spectating invite room ${autoCode}...`
      : `Joining invite room ${autoCode}...`);
  }
});

window.addEventListener('beforeunload', () => {
  engine?.dispose();
});
