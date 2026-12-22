import { MAP_LIST } from '../../shared/maps';
import type { MapId } from '../../shared/maps';
import type {
  BombSnapshot,
  GameMode,
  Loadout,
  MatchState,
  PlayerSnapshot,
  RoomDetail,
  Team,
} from '../../shared/protocol';
import {
  DEFAULT_LOADOUT,
  PRIMARY_WEAPONS,
  SECONDARY_WEAPONS,
  WEAPON_PRESET_LIST,
} from '../../shared/weapons';
import type { WeaponPreset } from '../../shared/weapons';
import {
  createWeaponCardElement,
  formatMatchTime,
  getMapShortName,
  getModeBadgeClass,
  getModeLabel,
  saveStoredLoadout,
} from './lobby';

export type TouchModePreference = 'auto' | 'on' | 'off';

export interface UISettings {
  sensitivity: number;
  masterVolume: number;
  muted: boolean;
  touchMode: TouchModePreference;
  gyroEnabled: boolean;
  gyroSensitivity: number;
}

export interface UpdateRoomSettingsParams {
  name?: string;
  mapId?: MapId;
  mode?: GameMode;
  weaponPreset?: WeaponPreset;
  scoreLimit?: number;
  timeLimitSec?: number;
}

export interface MatchEndInfo {
  winner: Team | 'draw' | null;
  winnerPlayerId: string | null;
  winnerPlayerName: string | null;
  mode?: GameMode;
  scores?: { ct: number; t: number };
  nextMatchCountdownSec?: number;
}

export interface ScoreboardCallbacks {
  onResumeGame?: () => void;
  onPauseMenuClosed?: () => void;
  onSelectLoadout?: (loadout: Loadout) => void;
  onSelectTeam?: (team: Team) => void;
  onLeaveRoom?: () => void;
  onSensitivityChange?: (sensitivity: number) => void;
  onVolumeChange?: (volume: number) => void;
  onMuteChange?: (muted: boolean) => void;
  onTouchModePreferenceChange?: (pref: TouchModePreference) => void;
  onGyroChange?: (enabled: boolean, sensitivity: number) => void;
  onOpenTouchEditor?: () => void;
  onKickPlayer?: (targetId: string) => void;
  onUpdateRoomSettings?: (settings: UpdateRoomSettingsParams) => void;
  onCloseScoreboard?: () => void;
  onRestartMatch?: () => void;
}

interface ScoreboardRowData {
  id: string;
  name: string;
  team: Team;
  kills: number;
  deaths: number;
  headshots: number;
  pingMs: number;
  alive: boolean;
  isSelf: boolean;
  isHost: boolean;
  gunGameLevel: number;
}

const STORAGE_SENS_KEY = 'minics_sensitivity';
const STORAGE_VOL_KEY = 'minics_volume';
const STORAGE_MUTE_KEY = 'minics_muted';
const STORAGE_TOUCH_MODE_KEY = 'minics_touch_mode';
const STORAGE_GYRO_ENABLED_KEY = 'minics_gyro_enabled';
const STORAGE_GYRO_SENS_KEY = 'minics_gyro_sensitivity';

export function loadStoredSettings(): UISettings {
  let sensitivity = 1.0;
  let masterVolume = 0.7;
  let muted = false;
  let touchMode: TouchModePreference = 'auto';
  let gyroEnabled = false;
  let gyroSensitivity = 1.0;
  try {
    const rawSens = localStorage.getItem(STORAGE_SENS_KEY);
    if (rawSens !== null && rawSens.trim() !== '') {
      const s = Number(rawSens);
      if (Number.isFinite(s) && s >= 0.2 && s <= 3.0) sensitivity = s;
    }
    const rawVol = localStorage.getItem(STORAGE_VOL_KEY);
    if (rawVol !== null && rawVol.trim() !== '') {
      const v = Number(rawVol);
      if (Number.isFinite(v) && v >= 0 && v <= 1) masterVolume = v;
    }
    const m = localStorage.getItem(STORAGE_MUTE_KEY);
    if (m === 'true') muted = true;
    const tm = localStorage.getItem(STORAGE_TOUCH_MODE_KEY);
    if (tm === 'auto' || tm === 'on' || tm === 'off') touchMode = tm;
    const ge = localStorage.getItem(STORAGE_GYRO_ENABLED_KEY);
    if (ge === 'true') gyroEnabled = true;
    const rawGyroSens = localStorage.getItem(STORAGE_GYRO_SENS_KEY);
    if (rawGyroSens !== null && rawGyroSens.trim() !== '') {
      const gs = Number(rawGyroSens);
      if (Number.isFinite(gs) && gs >= 0.2 && gs <= 3.0) gyroSensitivity = gs;
    }
  } catch {
    // Ignore storage errors
  }
  return { sensitivity, masterVolume, muted, touchMode, gyroEnabled, gyroSensitivity };
}

function saveStoredSettings(settings: UISettings): void {
  try {
    localStorage.setItem(STORAGE_SENS_KEY, settings.sensitivity.toFixed(2));
    localStorage.setItem(STORAGE_VOL_KEY, settings.masterVolume.toFixed(2));
    localStorage.setItem(STORAGE_MUTE_KEY, String(settings.muted));
    localStorage.setItem(STORAGE_TOUCH_MODE_KEY, settings.touchMode);
    localStorage.setItem(STORAGE_GYRO_ENABLED_KEY, String(settings.gyroEnabled));
    localStorage.setItem(STORAGE_GYRO_SENS_KEY, settings.gyroSensitivity.toFixed(2));
  } catch {
    // Ignore storage errors
  }
}

function formatKd(kills: number, deaths: number): string {
  if (deaths <= 0) return kills.toFixed(2);
  return (kills / deaths).toFixed(2);
}

function pingColor(pingMs: number): string {
  if (pingMs < 50) return 'var(--success)';
  if (pingMs < 120) return 'var(--warn)';
  return 'var(--danger)';
}

export class ScoreboardMenuView {
  private readonly callbacks: ScoreboardCallbacks;

  private room: RoomDetail | null = null;
  private match: MatchState | null = null;
  private bomb: BombSnapshot | null = null;
  private snapshots: readonly PlayerSnapshot[] = [];
  private localPlayerId: string | null = null;
  private localPingMs: number | null = null;
  private headshotsByPlayer: Map<string, number> = new Map();
  private loadout: Loadout = { ...DEFAULT_LOADOUT };
  private settings: UISettings;

  private scoreboardVisible = false;
  private pauseOpen = false;
  private matchEndOpen = false;
  private matchEndDeadlineMs = 0;
  private matchEndTimerId: number | null = null;
  private touchMode = false;

  // Dirty-check caches to prevent 60Hz hidden DOM writes & Tab-held table rebuilds
  private lastSbTimerText = '';
  private lastSbTimerArmed = false;
  private lastSbModeKey: GameMode | '' = '';
  private lastSbMapKey: MapId | '' = '';
  private lastLoadoutNoteMode: GameMode | '' = '';
  private lastTeamBtnKey = '';
  private lastSbBodySig = '';
  private lastEndBodySig = '';

  // Scoreboard DOM
  private readonly sbLayer: HTMLDivElement;
  private readonly sbRoomNameEl: HTMLHeadingElement;
  private readonly sbModeBadgeEl: HTMLSpanElement;
  private readonly sbMapBadgeEl: HTMLSpanElement;
  private readonly sbLanChipEl: HTMLSpanElement;
  private readonly sbTimerEl: HTMLSpanElement;
  private readonly sbCloseBtn: HTMLButtonElement;
  private readonly sbBodyEl: HTMLDivElement;

  // Match End DOM
  private readonly endLayer: HTMLDivElement;
  private readonly endWinnerEl: HTMLHeadingElement;
  private readonly endSubEl: HTMLDivElement;
  private readonly endSecEl: HTMLSpanElement;
  private readonly endSbSlotEl: HTMLDivElement;
  private readonly endRestartBtn: HTMLButtonElement;

  // Pause / Loadout / Settings / Host DOM
  private readonly pauseLayer: HTMLDivElement;
  private readonly pauseTitleEl: HTMLHeadingElement;
  private readonly loadoutSectionEl: HTMLDivElement;
  private readonly loadoutApplyNoteEl: HTMLDivElement;
  private readonly pausePrimaryGrid: HTMLDivElement;
  private readonly pauseSecondaryGrid: HTMLDivElement;
  private readonly teamSectionEl: HTMLDivElement;
  private readonly switchCtBtn: HTMLButtonElement;
  private readonly switchTBtn: HTMLButtonElement;
  private readonly switchFfaBtn: HTMLButtonElement;
  private readonly switchSpecBtn: HTMLButtonElement;
  private readonly hostSectionEl: HTMLDivElement;
  private readonly hostMapSelect: HTMLSelectElement;
  private readonly hostModeSelect: HTMLSelectElement;
  private readonly hostPresetSelect: HTMLSelectElement;
  private readonly sensSlider: HTMLInputElement;
  private readonly sensValEl: HTMLSpanElement;
  private readonly volSlider: HTMLInputElement;
  private readonly volValEl: HTMLSpanElement;
  private readonly muteToggleBtn: HTMLButtonElement;
  private readonly touchModeBtns: Map<TouchModePreference, HTMLButtonElement> = new Map();
  private readonly gyroToggleBtn: HTMLButtonElement;
  private readonly gyroSensSlider: HTMLInputElement;
  private readonly gyroSensValEl: HTMLSpanElement;
  private readonly keyNoteEl: HTMLDivElement;
  private readonly footerHintEl: HTMLSpanElement;

  constructor(
    parent: HTMLElement,
    callbacks: ScoreboardCallbacks,
    initialLoadout?: Loadout,
  ) {
    this.callbacks = callbacks;
    if (initialLoadout) this.loadout = { ...initialLoadout };
    this.settings = loadStoredSettings();

    // =========================================================================
    // 1. Tab Scoreboard Overlay
    // =========================================================================
    this.sbLayer = document.createElement('div');
    this.sbLayer.className = 'scoreboard-layer hidden';
    this.sbLayer.dataset.testid = 'scoreboard-overlay';

    const sbCard = document.createElement('div');
    sbCard.className = 'scoreboard-card';

    const sbHeader = document.createElement('div');
    sbHeader.className = 'scoreboard-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'sb-title-group';
    this.sbRoomNameEl = document.createElement('h2');
    this.sbRoomNameEl.className = 'sb-room-name';
    this.sbRoomNameEl.textContent = '对战房间';
    this.sbModeBadgeEl = document.createElement('span');
    this.sbModeBadgeEl.className = 'mc-badge mc-badge-tdm';
    this.sbModeBadgeEl.textContent = '团队死斗 TDM';
    this.sbMapBadgeEl = document.createElement('span');
    this.sbMapBadgeEl.className = 'mc-badge mc-badge-ct';
    this.sbMapBadgeEl.textContent = '迷你沙漠';
    titleGroup.append(this.sbRoomNameEl, this.sbModeBadgeEl, this.sbMapBadgeEl);

    const metaRight = document.createElement('div');
    metaRight.className = 'sb-meta-right';
    this.sbLanChipEl = document.createElement('span');
    this.sbLanChipEl.className = 'sb-lan-chip hidden';
    this.sbTimerEl = document.createElement('span');
    this.sbTimerEl.className = 'sb-timer tabular';
    this.sbTimerEl.textContent = '10:00';
    this.sbCloseBtn = document.createElement('button');
    this.sbCloseBtn.type = 'button';
    this.sbCloseBtn.className = 'mc-btn mc-btn-sm sb-close-btn hidden';
    this.sbCloseBtn.dataset.testid = 'scoreboard-close-btn';
    this.sbCloseBtn.textContent = '关闭';
    this.sbCloseBtn.addEventListener('click', () => {
      this.setScoreboardVisible(false);
      this.callbacks.onCloseScoreboard?.();
    });
    metaRight.append(this.sbLanChipEl, this.sbTimerEl, this.sbCloseBtn);

    sbHeader.append(titleGroup, metaRight);

    this.sbBodyEl = document.createElement('div');
    this.sbBodyEl.className = 'scoreboard-body';

    sbCard.append(sbHeader, this.sbBodyEl);
    this.sbLayer.appendChild(sbCard);
    this.sbLayer.addEventListener('click', (e) => {
      if (this.touchMode && e.target === this.sbLayer) {
        this.setScoreboardVisible(false);
        this.callbacks.onCloseScoreboard?.();
      }
    });

    // =========================================================================
    // 2. Match End Overlay
    // =========================================================================
    this.endLayer = document.createElement('div');
    this.endLayer.className = 'match-end-layer hidden';
    this.endLayer.dataset.testid = 'match-end-overlay';

    const endCard = document.createElement('div');
    endCard.className = 'match-end-card';

    const endHero = document.createElement('div');
    endHero.className = 'match-end-hero';

    const endTitleWrap = document.createElement('div');
    const endKicker = document.createElement('div');
    endKicker.className = 'match-end-kicker';
    endKicker.textContent = 'MATCH COMPLETE · 本局结束';
    this.endWinnerEl = document.createElement('h2');
    this.endWinnerEl.className = 'match-end-winner';
    this.endWinnerEl.textContent = '对局结束';
    this.endSubEl = document.createElement('div');
    this.endSubEl.style.fontSize = '13px';
    this.endSubEl.style.color = 'var(--text-secondary)';
    this.endSubEl.style.marginTop = '4px';
    endTitleWrap.append(endKicker, this.endWinnerEl, this.endSubEl);

    const endCountdownWrap = document.createElement('div');
    endCountdownWrap.className = 'match-end-countdown';
    const nextText = document.createElement('div');
    nextText.className = 'match-end-next-text';
    nextText.append('距离下一局开始还有 ');
    this.endSecEl = document.createElement('span');
    this.endSecEl.className = 'match-end-sec tabular';
    this.endSecEl.textContent = '8';
    nextText.append(this.endSecEl, ' 秒');
    endCountdownWrap.appendChild(nextText);

    endHero.append(endTitleWrap, endCountdownWrap);

    this.endSbSlotEl = document.createElement('div');
    this.endSbSlotEl.className = 'match-end-sb-slot';

    const endActions = document.createElement('div');
    endActions.className = 'match-end-actions';

    this.endRestartBtn = document.createElement('button');
    this.endRestartBtn.type = 'button';
    this.endRestartBtn.className = 'mc-btn mc-btn-primary hidden';
    this.endRestartBtn.dataset.testid = 'restart-match-btn';
    this.endRestartBtn.textContent = '立即再来一局';
    this.endRestartBtn.addEventListener('click', () => {
      this.callbacks.onRestartMatch?.();
    });

    const endLeaveBtn = document.createElement('button');
    endLeaveBtn.type = 'button';
    endLeaveBtn.className = 'mc-btn mc-btn-danger';
    endLeaveBtn.textContent = '离开房间返回大厅';
    endLeaveBtn.addEventListener('click', () => {
      this.hideMatchEnd();
      this.callbacks.onLeaveRoom?.();
    });

    endActions.append(this.endRestartBtn, endLeaveBtn);
    endCard.append(endHero, this.endSbSlotEl, endActions);
    this.endLayer.appendChild(endCard);

    // =========================================================================
    // 3. Pause / Loadout / Host / Settings Menu
    // =========================================================================
    this.pauseLayer = document.createElement('div');
    this.pauseLayer.className = 'pause-layer hidden';
    this.pauseLayer.dataset.testid = 'pause-menu';

    const pauseCard = document.createElement('div');
    pauseCard.className = 'pause-card';

    const pauseHeader = document.createElement('div');
    pauseHeader.className = 'pause-header';
    this.pauseTitleEl = document.createElement('h2');
    this.pauseTitleEl.className = 'pause-title';
    this.pauseTitleEl.textContent = '战术菜单与装备';

    const resumeTopBtn = document.createElement('button');
    resumeTopBtn.type = 'button';
    resumeTopBtn.className = 'mc-btn mc-btn-primary';
    resumeTopBtn.dataset.testid = 'resume-game-btn';
    resumeTopBtn.textContent = '继续对战';
    resumeTopBtn.addEventListener('click', () => {
      this.closePauseMenu();
      this.callbacks.onResumeGame?.();
    });
    pauseHeader.append(this.pauseTitleEl, resumeTopBtn);

    const pauseBody = document.createElement('div');
    pauseBody.className = 'pause-body';

    // Left column: Loadout + Team Switch + Host Controls
    const leftCol = document.createElement('div');
    leftCol.style.display = 'flex';
    leftCol.style.flexDirection = 'column';
    leftCol.style.gap = '10px';

    this.loadoutSectionEl = document.createElement('div');
    this.loadoutSectionEl.className = 'pause-section';
    this.loadoutSectionEl.dataset.testid = 'pause-loadout-section';

    const loadoutTitle = document.createElement('h3');
    loadoutTitle.className = 'pause-section-title';
    loadoutTitle.innerHTML = '<span>装备切换 (7 主 / 2 副)</span><span class="keycap">B</span>';

    const primaryLabel = document.createElement('div');
    primaryLabel.className = 'loadout-section-title';
    primaryLabel.textContent = '主武器';
    this.pausePrimaryGrid = document.createElement('div');
    this.pausePrimaryGrid.className = 'weapon-grid weapon-grid-2 weapon-grid-compact';

    const secondaryLabel = document.createElement('div');
    secondaryLabel.className = 'loadout-section-title';
    secondaryLabel.textContent = '副武器';
    this.pauseSecondaryGrid = document.createElement('div');
    this.pauseSecondaryGrid.className = 'weapon-grid weapon-grid-2 weapon-grid-compact';

    this.loadoutApplyNoteEl = document.createElement('div');
    this.loadoutApplyNoteEl.className = 'loadout-apply-note';
    this.loadoutApplyNoteEl.textContent =
      '提示：装备改动将在出生保护期间立即生效，否则于下次复活时自动换装。';

    this.loadoutSectionEl.append(
      loadoutTitle,
      primaryLabel,
      this.pausePrimaryGrid,
      secondaryLabel,
      this.pauseSecondaryGrid,
      this.loadoutApplyNoteEl,
    );

    // Team Switch Section (including Spectator!)
    this.teamSectionEl = document.createElement('div');
    this.teamSectionEl.className = 'pause-section';
    this.teamSectionEl.dataset.testid = 'pause-team-section';

    const teamTitle = document.createElement('h3');
    teamTitle.className = 'pause-section-title';
    teamTitle.textContent = '阵营与观战切换';

    const teamRow = document.createElement('div');
    teamRow.className = 'team-switch-row team-switch-row-3';

    this.switchCtBtn = document.createElement('button');
    this.switchCtBtn.type = 'button';
    this.switchCtBtn.className = 'mc-btn mc-btn-sm mc-btn-ct';
    this.switchCtBtn.dataset.testid = 'switch-team-ct';
    this.switchCtBtn.textContent = '加入 CT';
    this.switchCtBtn.addEventListener('click', () => {
      this.callbacks.onSelectTeam?.('ct');
      this.closePauseMenu();
      this.callbacks.onResumeGame?.();
    });

    this.switchTBtn = document.createElement('button');
    this.switchTBtn.type = 'button';
    this.switchTBtn.className = 'mc-btn mc-btn-sm mc-btn-t';
    this.switchTBtn.dataset.testid = 'switch-team-t';
    this.switchTBtn.textContent = '加入 T';
    this.switchTBtn.addEventListener('click', () => {
      this.callbacks.onSelectTeam?.('t');
      this.closePauseMenu();
      this.callbacks.onResumeGame?.();
    });

    this.switchFfaBtn = document.createElement('button');
    this.switchFfaBtn.type = 'button';
    this.switchFfaBtn.className = 'mc-btn mc-btn-sm mc-btn-ffa hidden';
    this.switchFfaBtn.dataset.testid = 'switch-team-ffa';
    this.switchFfaBtn.textContent = '加入对战';
    this.switchFfaBtn.addEventListener('click', () => {
      this.callbacks.onSelectTeam?.('ffa');
      this.closePauseMenu();
      this.callbacks.onResumeGame?.();
    });

    this.switchSpecBtn = document.createElement('button');
    this.switchSpecBtn.type = 'button';
    this.switchSpecBtn.className = 'mc-btn mc-btn-sm mc-btn-spec';
    this.switchSpecBtn.dataset.testid = 'switch-team-spec';
    this.switchSpecBtn.textContent = '进入观战';
    this.switchSpecBtn.addEventListener('click', () => {
      this.callbacks.onSelectTeam?.('spec');
      this.closePauseMenu();
      this.callbacks.onPauseMenuClosed?.();
    });

    teamRow.append(this.switchCtBtn, this.switchTBtn, this.switchFfaBtn, this.switchSpecBtn);
    this.teamSectionEl.append(teamTitle, teamRow);

    // Host Room Management Section (Host Only)
    this.hostSectionEl = document.createElement('div');
    this.hostSectionEl.className = 'pause-section host-controls-section hidden';
    this.hostSectionEl.dataset.testid = 'host-controls-section';

    const hostTitle = document.createElement('h3');
    hostTitle.className = 'pause-section-title';
    hostTitle.innerHTML = '<span>房主管理控制台</span><span class="mc-badge mc-badge-t">HOST</span>';

    const hostGrid = document.createElement('div');
    hostGrid.className = 'host-controls-grid';

    this.hostMapSelect = document.createElement('select');
    this.hostMapSelect.className = 'mc-select';
    this.hostMapSelect.dataset.testid = 'host-map-select';
    for (const m of MAP_LIST) {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = getMapShortName(m.id);
      this.hostMapSelect.appendChild(opt);
    }

    this.hostModeSelect = document.createElement('select');
    this.hostModeSelect.className = 'mc-select';
    this.hostModeSelect.dataset.testid = 'host-mode-select';
    const modeOpts: ReadonlyArray<{ value: GameMode; label: string }> = [
      { value: 'tdm', label: '团队死斗 TDM' },
      { value: 'ffa', label: '个人混战 FFA' },
      { value: 'defuse', label: '经典爆破 C4' },
      { value: 'gungame', label: '军备竞赛 GG' },
    ];
    for (const m of modeOpts) {
      const opt = document.createElement('option');
      opt.value = m.value;
      opt.textContent = m.label;
      this.hostModeSelect.appendChild(opt);
    }

    this.hostPresetSelect = document.createElement('select');
    this.hostPresetSelect.className = 'mc-select';
    this.hostPresetSelect.dataset.testid = 'host-preset-select';
    for (const p of WEAPON_PRESET_LIST) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.name;
      this.hostPresetSelect.appendChild(opt);
    }

    this.hostModeSelect.addEventListener('change', () => {
      const mode = this.hostModeSelect.value as GameMode;
      const allowPreset = mode === 'tdm' || mode === 'ffa';
      this.hostPresetSelect.disabled = !allowPreset;
      if (!allowPreset) this.hostPresetSelect.value = 'all';
    });

    hostGrid.append(this.hostMapSelect, this.hostModeSelect, this.hostPresetSelect);

    const hostActions = document.createElement('div');
    hostActions.style.display = 'flex';
    hostActions.style.gap = '8px';

    const applyHostBtn = document.createElement('button');
    applyHostBtn.type = 'button';
    applyHostBtn.className = 'mc-btn mc-btn-sm mc-btn-primary';
    applyHostBtn.dataset.testid = 'host-apply-settings-btn';
    applyHostBtn.textContent = '应用配置并切图';
    applyHostBtn.addEventListener('click', () => {
      const mode = this.hostModeSelect.value as GameMode;
      const mapId = this.hostMapSelect.value as MapId;
      const weaponPreset: WeaponPreset =
        mode === 'tdm' || mode === 'ffa'
          ? (this.hostPresetSelect.value as WeaponPreset)
          : 'all';
      this.callbacks.onUpdateRoomSettings?.({ mapId, mode, weaponPreset });
      this.closePauseMenu();
      this.callbacks.onPauseMenuClosed?.();
    });

    const restartHostBtn = document.createElement('button');
    restartHostBtn.type = 'button';
    restartHostBtn.className = 'mc-btn mc-btn-sm';
    restartHostBtn.dataset.testid = 'host-restart-btn';
    restartHostBtn.textContent = '立即重开本局';
    restartHostBtn.addEventListener('click', () => {
      this.callbacks.onRestartMatch?.();
      this.closePauseMenu();
      this.callbacks.onPauseMenuClosed?.();
    });

    hostActions.append(applyHostBtn, restartHostBtn);
    this.hostSectionEl.append(hostTitle, hostGrid, hostActions);

    leftCol.append(this.loadoutSectionEl, this.teamSectionEl, this.hostSectionEl);

    // Right column: Controls, Audio, Touch, Gyro & Layout Editor
    const rightCol = document.createElement('div');
    rightCol.className = 'pause-section';

    const settingsTitle = document.createElement('h3');
    settingsTitle.className = 'pause-section-title';
    settingsTitle.textContent = '控制、音频与触控设置';

    // Mouse / Touch sensitivity (0.2 - 3.0)
    const sensRow = document.createElement('div');
    sensRow.className = 'setting-row';
    const sensHead = document.createElement('div');
    sensHead.className = 'setting-head';
    const sensLbl = document.createElement('label');
    sensLbl.htmlFor = 'mc-sens-slider';
    sensLbl.textContent = '瞄准灵敏度';
    this.sensValEl = document.createElement('span');
    this.sensValEl.className = 'setting-val tabular';
    sensHead.append(sensLbl, this.sensValEl);

    this.sensSlider = document.createElement('input');
    this.sensSlider.id = 'mc-sens-slider';
    this.sensSlider.type = 'range';
    this.sensSlider.className = 'mc-range';
    this.sensSlider.min = '0.2';
    this.sensSlider.max = '3.0';
    this.sensSlider.step = '0.05';
    this.sensSlider.dataset.testid = 'sensitivity-slider';
    this.sensSlider.value = String(this.settings.sensitivity);
    this.sensValEl.textContent = this.settings.sensitivity.toFixed(2);
    this.sensSlider.addEventListener('input', () => {
      const val = Math.max(0.2, Math.min(3.0, Number(this.sensSlider.value) || 1.0));
      this.settings = { ...this.settings, sensitivity: val };
      this.sensValEl.textContent = val.toFixed(2);
      saveStoredSettings(this.settings);
      this.callbacks.onSensitivityChange?.(val);
    });
    sensRow.append(sensHead, this.sensSlider);

    // Master Volume (0% - 100%)
    const volRow = document.createElement('div');
    volRow.className = 'setting-row';
    const volHead = document.createElement('div');
    volHead.className = 'setting-head';
    const volLbl = document.createElement('label');
    volLbl.htmlFor = 'mc-vol-slider';
    volLbl.textContent = '主音量';
    this.volValEl = document.createElement('span');
    this.volValEl.className = 'setting-val tabular';
    volHead.append(volLbl, this.volValEl);

    this.volSlider = document.createElement('input');
    this.volSlider.id = 'mc-vol-slider';
    this.volSlider.type = 'range';
    this.volSlider.className = 'mc-range';
    this.volSlider.min = '0';
    this.volSlider.max = '100';
    this.volSlider.step = '1';
    this.volSlider.dataset.testid = 'volume-slider';
    const initialVolPct = Math.round(this.settings.masterVolume * 100);
    this.volSlider.value = String(initialVolPct);
    this.volValEl.textContent = `${initialVolPct}%`;
    this.volSlider.addEventListener('input', () => {
      const pct = Math.max(0, Math.min(100, Number(this.volSlider.value) || 0));
      const vol = pct / 100;
      this.settings = { ...this.settings, masterVolume: vol };
      this.volValEl.textContent = `${pct}%`;
      saveStoredSettings(this.settings);
      this.callbacks.onVolumeChange?.(vol);
    });
    volRow.append(volHead, this.volSlider);

    // Mute Toggle
    const muteRow = document.createElement('div');
    muteRow.className = 'mute-toggle-row';
    const muteLbl = document.createElement('span');
    muteLbl.textContent = '全部音效静音';
    this.muteToggleBtn = document.createElement('button');
    this.muteToggleBtn.type = 'button';
    this.muteToggleBtn.className = 'mc-btn mc-btn-sm';
    this.muteToggleBtn.dataset.testid = 'mute-toggle-btn';
    this.syncMuteButton();
    this.muteToggleBtn.addEventListener('click', () => {
      const muted = !this.settings.muted;
      this.settings = { ...this.settings, muted };
      this.syncMuteButton();
      saveStoredSettings(this.settings);
      this.callbacks.onMuteChange?.(muted);
    });
    muteRow.append(muteLbl, this.muteToggleBtn);

    // Touch Controls Mode Selector (Auto / On / Off)
    const touchRow = document.createElement('div');
    touchRow.className = 'setting-row';
    const touchHead = document.createElement('div');
    touchHead.className = 'setting-head';
    const touchLbl = document.createElement('span');
    touchLbl.textContent = '触控操作';
    touchHead.appendChild(touchLbl);

    const touchSeg = document.createElement('div');
    touchSeg.className = 'touch-mode-segmented';
    touchSeg.dataset.testid = 'touch-mode-selector';

    const touchOptions: ReadonlyArray<{ value: TouchModePreference; label: string }> = [
      { value: 'auto', label: '自动' },
      { value: 'on', label: '开启' },
      { value: 'off', label: '关闭' },
    ];
    for (const opt of touchOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'touch-seg-btn';
      btn.dataset.testid = `touch-mode-${opt.value}`;
      btn.textContent = opt.label;
      btn.addEventListener('click', () => {
        if (this.settings.touchMode === opt.value) return;
        this.settings = { ...this.settings, touchMode: opt.value };
        this.syncTouchModeButtons();
        saveStoredSettings(this.settings);
        this.callbacks.onTouchModePreferenceChange?.(opt.value);
      });
      this.touchModeBtns.set(opt.value, btn);
      touchSeg.appendChild(btn);
    }
    this.syncTouchModeButtons();
    touchRow.append(touchHead, touchSeg);

    // Gyroscope Aim Toggle + Sensitivity
    const gyroRow = document.createElement('div');
    gyroRow.className = 'mute-toggle-row';
    const gyroLbl = document.createElement('span');
    gyroLbl.textContent = '陀螺仪微调瞄准';
    this.gyroToggleBtn = document.createElement('button');
    this.gyroToggleBtn.type = 'button';
    this.gyroToggleBtn.className = 'mc-btn mc-btn-sm';
    this.gyroToggleBtn.dataset.testid = 'gyro-toggle';
    this.syncGyroButton();
    this.gyroToggleBtn.addEventListener('click', () => {
      const enabled = !this.settings.gyroEnabled;
      this.settings = { ...this.settings, gyroEnabled: enabled };
      this.syncGyroButton();
      saveStoredSettings(this.settings);
      this.callbacks.onGyroChange?.(enabled, this.settings.gyroSensitivity);
    });
    gyroRow.append(gyroLbl, this.gyroToggleBtn);

    const gyroSensRow = document.createElement('div');
    gyroSensRow.className = 'setting-row';
    const gyroHead = document.createElement('div');
    gyroHead.className = 'setting-head';
    const gyroSensLbl = document.createElement('label');
    gyroSensLbl.htmlFor = 'mc-gyro-sens-slider';
    gyroSensLbl.textContent = '陀螺仪灵敏度';
    this.gyroSensValEl = document.createElement('span');
    this.gyroSensValEl.className = 'setting-val tabular';
    gyroHead.append(gyroSensLbl, this.gyroSensValEl);

    this.gyroSensSlider = document.createElement('input');
    this.gyroSensSlider.id = 'mc-gyro-sens-slider';
    this.gyroSensSlider.type = 'range';
    this.gyroSensSlider.className = 'mc-range';
    this.gyroSensSlider.min = '0.2';
    this.gyroSensSlider.max = '3.0';
    this.gyroSensSlider.step = '0.05';
    this.gyroSensSlider.dataset.testid = 'gyro-sensitivity-slider';
    this.gyroSensSlider.value = String(this.settings.gyroSensitivity);
    this.gyroSensValEl.textContent = this.settings.gyroSensitivity.toFixed(2);
    this.gyroSensSlider.addEventListener('input', () => {
      const val = Math.max(0.2, Math.min(3.0, Number(this.gyroSensSlider.value) || 1.0));
      this.settings = { ...this.settings, gyroSensitivity: val };
      this.gyroSensValEl.textContent = val.toFixed(2);
      saveStoredSettings(this.settings);
      this.callbacks.onGyroChange?.(this.settings.gyroEnabled, val);
    });
    gyroSensRow.append(gyroHead, this.gyroSensSlider);

    // Customize Touch Layout Button
    const touchEditorBtn = document.createElement('button');
    touchEditorBtn.type = 'button';
    touchEditorBtn.className = 'mc-btn mc-btn-sm';
    touchEditorBtn.dataset.testid = 'touch-editor-btn';
    touchEditorBtn.textContent = '自定义触控按键布局';
    touchEditorBtn.addEventListener('click', () => {
      this.closePauseMenu();
      this.callbacks.onOpenTouchEditor?.();
    });

    // Controls quick reminder
    this.keyNoteEl = document.createElement('div');
    this.keyNoteEl.style.marginTop = 'auto';
    this.keyNoteEl.style.paddingTop = '8px';
    this.keyNoteEl.style.borderTop = '1px solid var(--border-subtle)';
    this.keyNoteEl.style.fontSize = '11px';
    this.keyNoteEl.style.color = 'var(--text-muted)';
    this.keyNoteEl.textContent =
      '快捷键：WASD 移动 · E 装拆包 · Z 无线电 · F 检视 · B 买枪/换装 · Tab 记分板';

    rightCol.append(
      settingsTitle,
      sensRow,
      volRow,
      muteRow,
      touchRow,
      gyroRow,
      gyroSensRow,
      touchEditorBtn,
      this.keyNoteEl,
    );
    pauseBody.append(leftCol, rightCol);

    // Footer
    const pauseFooter = document.createElement('div');
    pauseFooter.className = 'pause-footer';

    const leaveBtn = document.createElement('button');
    leaveBtn.type = 'button';
    leaveBtn.className = 'mc-btn mc-btn-danger';
    leaveBtn.dataset.testid = 'leave-room-btn';
    leaveBtn.textContent = '离开房间返回大厅';
    leaveBtn.addEventListener('click', () => {
      this.closePauseMenu();
      this.callbacks.onLeaveRoom?.();
    });

    this.footerHintEl = document.createElement('span');
    this.footerHintEl.style.fontSize = '12px';
    this.footerHintEl.style.color = 'var(--text-muted)';
    this.footerHintEl.textContent = '按 ESC 或点击「继续对战」锁定鼠标';

    pauseFooter.append(leaveBtn, this.footerHintEl);
    pauseCard.append(pauseHeader, pauseBody, pauseFooter);
    this.pauseLayer.appendChild(pauseCard);

    parent.append(this.sbLayer, this.endLayer, this.pauseLayer);
    this.renderPauseLoadoutCards();
  }

  public getSettings(): UISettings {
    return { ...this.settings };
  }

  public setTouchModePreference(pref: TouchModePreference): void {
    this.settings = { ...this.settings, touchMode: pref };
    this.syncTouchModeButtons();
    saveStoredSettings(this.settings);
  }

  public setTouchMode(enabled: boolean): void {
    this.touchMode = enabled;
    this.sbCloseBtn.classList.toggle('hidden', !enabled);
    this.keyNoteEl.textContent = enabled
      ? '触控说明：左摇杆移动 · 右开火拖动边射边瞄 · 底部 1-7 切枪 · 支持陀螺仪与自定义按键'
      : '快捷键：WASD 移动 · E 装拆包 · Z 无线电 · F 检视 · B 买枪/换装 · Tab 记分板';
    this.footerHintEl.textContent = enabled
      ? '点击「继续对战」立即返回战场'
      : '按 ESC 或点击「继续对战」锁定鼠标';
  }

  public setLanUrlHint(url: string): void {
    if (url) {
      this.sbLanChipEl.textContent = `LAN: ${url}`;
      this.sbLanChipEl.classList.remove('hidden');
    } else {
      this.sbLanChipEl.classList.add('hidden');
    }
  }

  public setLocalPlayerId(id: string | null): void {
    this.localPlayerId = id;
    this.syncHostControlsVisibility();
  }

  public setLoadout(loadout: Loadout): void {
    this.loadout = { ...loadout };
    this.renderPauseLoadoutCards();
  }

  public setRoomDetail(room: RoomDetail | null, selfId?: string): void {
    const prevId = this.room?.id ?? null;
    this.room = room;
    if (selfId) this.localPlayerId = selfId;
    this.lastSbBodySig = '';
    this.lastEndBodySig = '';
    this.lastTeamBtnKey = '';
    if (!room || room.id !== prevId) {
      this.headshotsByPlayer.clear();
      this.bomb = null;
      this.lastSbTimerText = '';
      this.lastSbTimerArmed = false;
      this.sbTimerEl.classList.remove('timer-c4-armed');
    }
    if (room) {
      if (this.sbRoomNameEl.textContent !== room.name) {
        this.sbRoomNameEl.textContent = room.name;
      }
      this.syncHeaderBadges(room.mode, room.mapId);
      this.syncHostControlsVisibility();
      this.syncPauseModeState();
      this.syncHostSelectorsFromRoom(room);
      this.updateTeamSwitchButtons();
      this.updateRestartButtonVisibility();
    }
    if (this.scoreboardVisible) {
      this.syncScoreboardHeader();
      this.syncScoreboardBody(this.sbBodyEl, false);
    }
    if (this.matchEndOpen) {
      this.syncScoreboardBody(this.endSbSlotEl, true);
    }
  }

  public recordHeadshot(killerId: string): void {
    this.headshotsByPlayer.set(killerId, (this.headshotsByPlayer.get(killerId) ?? 0) + 1);
    this.lastSbBodySig = '';
    this.lastEndBodySig = '';
    if (this.scoreboardVisible) this.syncScoreboardBody(this.sbBodyEl, false);
    if (this.matchEndOpen) this.syncScoreboardBody(this.endSbSlotEl, true);
  }

  public resetMatchStats(): void {
    this.headshotsByPlayer.clear();
    this.bomb = null;
    this.lastSbBodySig = '';
    this.lastEndBodySig = '';
    this.lastSbTimerText = '';
    this.lastSbTimerArmed = false;
    this.sbTimerEl.classList.remove('timer-c4-armed');
  }

  public updateLiveState(
    match: MatchState | null,
    players: readonly PlayerSnapshot[],
    localPingMs?: number,
    bomb?: BombSnapshot | null,
  ): void {
    this.match = match;
    this.snapshots = players;
    this.bomb = bomb ?? null;
    if (typeof localPingMs === 'number' && Number.isFinite(localPingMs)) {
      this.localPingMs = localPingMs;
    }

    // Zero DOM work during normal 60Hz gameplay when all overlays are closed
    if (!this.scoreboardVisible && !this.pauseOpen && !this.matchEndOpen) {
      return;
    }

    if (this.pauseOpen) {
      this.syncPauseModeState();
      this.updateTeamSwitchButtons();
    }
    if (this.scoreboardVisible) {
      this.syncScoreboardHeader();
      this.syncScoreboardBody(this.sbBodyEl, false);
    }
    if (this.matchEndOpen) {
      this.syncScoreboardBody(this.endSbSlotEl, true);
    }
  }

  public setScoreboardVisible(visible: boolean): void {
    this.scoreboardVisible = visible;
    this.sbLayer.classList.toggle('hidden', !visible);
    if (visible) {
      this.syncScoreboardHeader();
      this.syncScoreboardBody(this.sbBodyEl, false);
    }
  }

  public openPauseMenu(): void {
    this.pauseOpen = true;
    this.pauseTitleEl.textContent = '战术菜单与设置';
    this.loadoutSectionEl.classList.remove('highlight-section');
    this.syncPauseModeState();
    this.pauseLayer.classList.remove('hidden');
    this.renderPauseLoadoutCards();
    this.lastTeamBtnKey = '';
    this.updateTeamSwitchButtons();
    this.syncHostControlsVisibility();
    if (this.room) this.syncHostSelectorsFromRoom(this.room);
  }

  public openLoadoutMenu(): void {
    this.pauseOpen = true;
    const mode = this.match?.mode ?? this.room?.mode ?? 'tdm';
    const loadoutDisabled = mode === 'defuse' || mode === 'gungame';
    this.pauseTitleEl.textContent = loadoutDisabled ? '战术菜单与设置' : '装备配置 (Loadout)';
    this.loadoutSectionEl.classList.toggle('highlight-section', !loadoutDisabled);
    this.syncPauseModeState();
    this.pauseLayer.classList.remove('hidden');
    this.renderPauseLoadoutCards();
    this.lastTeamBtnKey = '';
    this.updateTeamSwitchButtons();
    this.syncHostControlsVisibility();
    if (this.room) this.syncHostSelectorsFromRoom(this.room);
  }

  public closePauseMenu(): void {
    this.pauseOpen = false;
    this.loadoutSectionEl.classList.remove('highlight-section');
    this.pauseLayer.classList.add('hidden');
  }

  public isPauseMenuOpen(): boolean {
    return this.pauseOpen;
  }

  public showMatchEnd(info: MatchEndInfo): void {
    this.matchEndOpen = true;
    this.closePauseMenu();
    this.setScoreboardVisible(false);

    const mode = info.mode ?? this.match?.mode ?? this.room?.mode ?? 'tdm';
    const scores = info.scores ?? this.match?.scores ?? { ct: 0, t: 0 };

    this.endWinnerEl.style.color = '#f3f7fc';
    if (mode === 'tdm' || mode === 'defuse') {
      if (info.winner === 'ct') {
        this.endWinnerEl.textContent = 'CT 蓝方胜利！';
        this.endWinnerEl.style.color = 'var(--ct)';
      } else if (info.winner === 't') {
        this.endWinnerEl.textContent = 'T 橙方胜利！';
        this.endWinnerEl.style.color = 'var(--t)';
      } else {
        this.endWinnerEl.textContent = '双方平局！';
      }
      this.endSubEl.textContent =
        mode === 'defuse'
          ? `最终回合比分  CT ${scores.ct} : ${scores.t} T`
          : `最终比分  CT ${scores.ct} : ${scores.t} T`;
    } else if (mode === 'gungame') {
      if (info.winnerPlayerName) {
        this.endWinnerEl.textContent = `军备竞赛冠军：${info.winnerPlayerName}`;
        this.endWinnerEl.style.color = 'var(--ffa)';
      } else {
        this.endWinnerEl.textContent = '军备竞赛结束';
      }
      this.endSubEl.textContent = this.room ? `${this.room.name} · 最终武器等级榜` : '最终榜单';
    } else {
      if (info.winnerPlayerName) {
        this.endWinnerEl.textContent = `个人混战冠军：${info.winnerPlayerName}`;
        this.endWinnerEl.style.color = 'var(--ffa)';
      } else {
        this.endWinnerEl.textContent = '本局个人混战结束';
      }
      this.endSubEl.textContent = this.room ? `${this.room.name} · 最终排行榜` : '最终排行榜';
    }

    const countdownSec = Math.max(1, Math.round(info.nextMatchCountdownSec ?? 8));
    this.matchEndDeadlineMs = performance.now() + countdownSec * 1000;
    this.endSecEl.textContent = String(countdownSec);

    this.stopMatchEndTimer();
    this.matchEndTimerId = window.setInterval(() => {
      const rem = Math.max(0, Math.ceil((this.matchEndDeadlineMs - performance.now()) / 1000));
      this.endSecEl.textContent = String(rem);
      if (rem <= 0) {
        this.stopMatchEndTimer();
      }
    }, 250);

    this.updateRestartButtonVisibility();
    this.lastEndBodySig = '';
    this.syncScoreboardBody(this.endSbSlotEl, true);
    this.endLayer.classList.remove('hidden');
  }

  public hideMatchEnd(): void {
    this.matchEndOpen = false;
    this.stopMatchEndTimer();
    this.endLayer.classList.add('hidden');
  }

  public isMatchEndOpen(): boolean {
    return this.matchEndOpen;
  }

  public hideAll(): void {
    this.setScoreboardVisible(false);
    this.closePauseMenu();
    this.hideMatchEnd();
    this.lastSbTimerText = '';
    this.lastSbTimerArmed = false;
    this.sbTimerEl.classList.remove('timer-c4-armed');
  }

  public dispose(): void {
    this.stopMatchEndTimer();
    this.sbLayer.remove();
    this.endLayer.remove();
    this.pauseLayer.remove();
  }

  private syncHeaderBadges(mode: GameMode, mapId: MapId): void {
    if (this.lastSbModeKey !== mode) {
      this.lastSbModeKey = mode;
      this.sbModeBadgeEl.className = getModeBadgeClass(mode);
      this.sbModeBadgeEl.textContent = getModeLabel(mode);
    }
    if (this.lastSbMapKey !== mapId) {
      this.lastSbMapKey = mapId;
      this.sbMapBadgeEl.textContent = getMapShortName(mapId);
    }
  }

  private syncScoreboardHeader(): void {
    const match = this.match;
    if (!match) return;

    let timerText: string;
    let armed: boolean;
    if (match.mode === 'defuse' && this.bomb?.state === 'planted') {
      timerText = `C4 ${formatMatchTime(this.bomb.fuseRemainingSec)}`;
      armed = true;
    } else {
      const displayTime =
        match.mode === 'defuse' ? match.roundTimerSec : match.timeRemainingSec;
      timerText = formatMatchTime(displayTime);
      armed = false;
    }

    if (this.lastSbTimerText !== timerText) {
      this.lastSbTimerText = timerText;
      this.sbTimerEl.textContent = timerText;
    }
    if (this.lastSbTimerArmed !== armed) {
      this.lastSbTimerArmed = armed;
      this.sbTimerEl.classList.toggle('timer-c4-armed', armed);
    }
    this.syncHeaderBadges(match.mode, match.mapId);
  }

  private syncPauseModeState(): void {
    this.syncLoadoutSectionVisibility();
    const mode = this.match?.mode ?? this.room?.mode;
    if (!mode || this.lastLoadoutNoteMode === mode) return;
    this.lastLoadoutNoteMode = mode;
    if (mode === 'defuse') {
      this.loadoutApplyNoteEl.textContent =
        '经典爆破模式请按 B 或点击顶部「商店」使用资金购买武器与护甲。';
    } else if (mode === 'gungame') {
      this.loadoutApplyNoteEl.textContent = '军备竞赛模式武器随击杀等级自动升级。';
    } else {
      this.loadoutApplyNoteEl.textContent =
        '提示：装备改动将在出生保护期间立即生效，否则于下次复活时自动换装。';
    }
  }

  private isLocalHost(): boolean {
    return Boolean(this.room && this.localPlayerId && this.room.hostId === this.localPlayerId);
  }

  private syncHostControlsVisibility(): void {
    this.hostSectionEl.classList.toggle('hidden', !this.isLocalHost());
  }

  private syncLoadoutSectionVisibility(): void {
    const mode = this.match?.mode ?? this.room?.mode ?? 'tdm';
    const disabled = mode === 'defuse' || mode === 'gungame';
    const isHidden = this.loadoutSectionEl.classList.contains('hidden');
    if (isHidden !== disabled) {
      this.loadoutSectionEl.classList.toggle('hidden', disabled);
    }
  }

  private syncHostSelectorsFromRoom(room: RoomDetail): void {
    this.hostMapSelect.value = room.mapId;
    this.hostModeSelect.value = room.mode;
    const allowPreset = room.mode === 'tdm' || room.mode === 'ffa';
    this.hostPresetSelect.disabled = !allowPreset;
    this.hostPresetSelect.value = allowPreset ? (room.weaponPreset ?? 'all') : 'all';
  }

  private syncTouchModeButtons(): void {
    for (const [val, btn] of this.touchModeBtns.entries()) {
      btn.classList.toggle('active', this.settings.touchMode === val);
    }
  }

  private syncMuteButton(): void {
    this.muteToggleBtn.textContent = this.settings.muted ? '已静音' : '开启声音';
    this.muteToggleBtn.className = this.settings.muted
      ? 'mc-btn mc-btn-sm mc-btn-danger'
      : 'mc-btn mc-btn-sm mc-btn-primary';
  }

  private syncGyroButton(): void {
    this.gyroToggleBtn.textContent = this.settings.gyroEnabled ? '已开启' : '未开启';
    this.gyroToggleBtn.className = this.settings.gyroEnabled
      ? 'mc-btn mc-btn-sm mc-btn-primary'
      : 'mc-btn mc-btn-sm';
  }

  private stopMatchEndTimer(): void {
    if (this.matchEndTimerId !== null) {
      window.clearInterval(this.matchEndTimerId);
      this.matchEndTimerId = null;
    }
  }

  private updateRestartButtonVisibility(): void {
    const hasCb = typeof this.callbacks.onRestartMatch === 'function';
    this.endRestartBtn.classList.toggle('hidden', !(this.isLocalHost() && hasCb));
  }

  private updateTeamSwitchButtons(): void {
    const mode = this.match?.mode ?? this.room?.mode ?? 'tdm';
    const isTeamMode = mode === 'tdm' || mode === 'defuse';
    const localSnap = this.snapshots.find((p) => p.id === this.localPlayerId);
    const localRoomPlayer = this.room?.players.find((p) => p.id === this.localPlayerId);
    const currentTeam = localSnap?.team ?? localRoomPlayer?.team ?? null;
    const key = `${isTeamMode ? '1' : '0'}:${currentTeam ?? ''}`;
    if (this.lastTeamBtnKey === key) return;
    this.lastTeamBtnKey = key;

    this.switchCtBtn.classList.toggle('hidden', !isTeamMode);
    this.switchTBtn.classList.toggle('hidden', !isTeamMode);
    this.switchFfaBtn.classList.toggle('hidden', isTeamMode);

    this.switchCtBtn.disabled = currentTeam === 'ct';
    this.switchCtBtn.textContent = currentTeam === 'ct' ? '当前：CT' : '加入 CT';
    this.switchTBtn.disabled = currentTeam === 't';
    this.switchTBtn.textContent = currentTeam === 't' ? '当前：T' : '加入 T';
    this.switchFfaBtn.disabled = currentTeam === 'ffa';
    this.switchFfaBtn.textContent = currentTeam === 'ffa' ? '当前：对战' : '加入对战';
    this.switchSpecBtn.disabled = currentTeam === 'spec';
    this.switchSpecBtn.textContent = currentTeam === 'spec' ? '当前：观战' : '进入观战';
  }

  private renderPauseLoadoutCards(): void {
    this.pausePrimaryGrid.innerHTML = '';
    for (const id of PRIMARY_WEAPONS) {
      const card = createWeaponCardElement(
        id,
        this.loadout.primary === id,
        `pause-loadout-primary-${id}`,
        () => {
          if (this.loadout.primary === id) return;
          this.loadout = { ...this.loadout, primary: id };
          saveStoredLoadout(this.loadout);
          this.renderPauseLoadoutCards();
          this.callbacks.onSelectLoadout?.({ ...this.loadout });
        },
      );
      this.pausePrimaryGrid.appendChild(card);
    }

    this.pauseSecondaryGrid.innerHTML = '';
    for (const id of SECONDARY_WEAPONS) {
      const card = createWeaponCardElement(
        id,
        this.loadout.secondary === id,
        `pause-loadout-secondary-${id}`,
        () => {
          if (this.loadout.secondary === id) return;
          this.loadout = { ...this.loadout, secondary: id };
          saveStoredLoadout(this.loadout);
          this.renderPauseLoadoutCards();
          this.callbacks.onSelectLoadout?.({ ...this.loadout });
        },
      );
      this.pauseSecondaryGrid.appendChild(card);
    }
  }

  private collectScoreboardRows(): ScoreboardRowData[] {
    const merged = new Map<string, ScoreboardRowData>();

    if (this.room) {
      for (const rp of this.room.players) {
        merged.set(rp.id, {
          id: rp.id,
          name: rp.name,
          team: rp.team,
          kills: rp.kills,
          deaths: rp.deaths,
          headshots: this.headshotsByPlayer.get(rp.id) ?? 0,
          pingMs: rp.pingMs,
          alive: true,
          isSelf: rp.id === this.localPlayerId,
          isHost: rp.isHost,
          gunGameLevel: 0,
        });
      }
    }

    for (const sp of this.snapshots) {
      const existing = merged.get(sp.id);
      const ping =
        sp.id === this.localPlayerId && this.localPingMs !== null
          ? this.localPingMs
          : (existing?.pingMs ?? 0);
      merged.set(sp.id, {
        id: sp.id,
        name: sp.name,
        team: sp.team,
        kills: sp.kills,
        deaths: sp.deaths,
        headshots: this.headshotsByPlayer.get(sp.id) ?? 0,
        pingMs: ping,
        alive: sp.alive,
        isSelf: sp.id === this.localPlayerId,
        isHost: existing?.isHost ?? (this.room?.hostId === sp.id),
        gunGameLevel: sp.gunGameLevel ?? 0,
      });
    }

    const mode = this.match?.mode ?? this.room?.mode ?? 'tdm';
    const rows = Array.from(merged.values());
    if (mode === 'gungame') {
      rows.sort(
        (a, b) =>
          b.gunGameLevel - a.gunGameLevel ||
          b.kills - a.kills ||
          a.deaths - b.deaths ||
          a.name.localeCompare(b.name),
      );
    } else {
      rows.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.name.localeCompare(b.name));
    }
    return rows;
  }

  private syncScoreboardBody(container: HTMLElement, isMatchEnd: boolean): void {
    const allRows = this.collectScoreboardRows();
    const mode: GameMode = this.match?.mode ?? this.room?.mode ?? 'tdm';
    const scores = this.match?.scores ?? { ct: 0, t: 0 };
    const scoreLimit = this.match?.scoreLimit ?? this.room?.scoreLimit ?? 25;
    const allowKick = this.isLocalHost() && !this.matchEndOpen;

    let sig = `${mode}|${scores.ct}:${scores.t}|${scoreLimit}|${allowKick ? 1 : 0}|${this.localPlayerId ?? ''}`;
    for (let i = 0; i < allRows.length; i++) {
      const r = allRows[i];
      sig += `;${r.id},${r.name},${r.team},${r.kills},${r.deaths},${r.headshots},${Math.max(0, Math.round(r.pingMs))},${r.alive ? 1 : 0},${r.isHost ? 1 : 0},${r.gunGameLevel}`;
    }

    if (isMatchEnd) {
      if (this.lastEndBodySig === sig) return;
      this.lastEndBodySig = sig;
    } else {
      if (this.lastSbBodySig === sig) return;
      this.lastSbBodySig = sig;
    }

    this.renderScoreboardInto(container, allRows, mode, scores, scoreLimit, allowKick);
  }

  private renderScoreboardInto(
    container: HTMLElement,
    allRows: ScoreboardRowData[],
    mode: GameMode,
    scores: { ct: number; t: number },
    limitLabel: number,
    allowKick: boolean,
  ): void {
    container.innerHTML = '';
    const specRows = allRows.filter((r) => r.team === 'spec');
    const combatRows = allRows.filter((r) => r.team !== 'spec');

    if (mode === 'tdm' || mode === 'defuse') {
      const grid = document.createElement('div');
      grid.className = 'sb-tdm-grid';

      const ctRows = combatRows.filter((r) => r.team === 'ct');
      const tRows = combatRows.filter((r) => r.team === 't');

      grid.append(
        this.buildTeamPanel('反恐精英 CT', 'team-ct', 'team-text-ct', scores.ct, ctRows, false, allowKick),
        this.buildTeamPanel('恐怖分子 T', 'team-t', 'team-text-t', scores.t, tRows, false, allowKick),
      );
      container.appendChild(grid);
    } else {
      const title =
        mode === 'gungame'
          ? `军备竞赛排行榜 (${limitLabel} 级武器通关)`
          : `个人混战排行榜 (目标 ${limitLabel} 击杀)`;
      const topMetric =
        mode === 'gungame'
          ? Math.max(1, combatRows[0]?.gunGameLevel || 1)
          : (combatRows[0]?.kills ?? 0);
      const panel = this.buildTeamPanel(
        title,
        'team-ffa',
        'team-text-ffa',
        topMetric,
        combatRows,
        true,
        allowKick,
      );
      container.appendChild(panel);
    }

    if (specRows.length > 0) {
      const specBar = document.createElement('div');
      specBar.className = 'sb-spectators-bar';
      const lbl = document.createElement('span');
      lbl.className = 'sb-spec-label';
      lbl.textContent = `观战席 (${specRows.length})：`;
      specBar.appendChild(lbl);
      for (const s of specRows) {
        const chip = document.createElement('span');
        chip.className = 'sb-spec-chip';
        chip.textContent = s.isSelf ? `${s.name} (你)` : s.name;
        if (allowKick && !s.isSelf) {
          const kBtn = document.createElement('button');
          kBtn.type = 'button';
          kBtn.className = 'sb-kick-btn';
          kBtn.dataset.testid = 'kick-player-btn';
          kBtn.textContent = '踢出';
          kBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            this.callbacks.onKickPlayer?.(s.id);
          });
          chip.appendChild(kBtn);
        }
        specBar.appendChild(chip);
      }
      container.appendChild(specBar);
    }
  }

  private buildTeamPanel(
    title: string,
    panelClass: string,
    accentClass: string,
    score: number,
    rows: ScoreboardRowData[],
    showRank: boolean,
    allowKick: boolean,
  ): HTMLDivElement {
    const panel = document.createElement('div');
    panel.className = `sb-team-panel ${panelClass}`;

    const head = document.createElement('div');
    head.className = 'sb-team-head';
    const nameEl = document.createElement('span');
    nameEl.className = `sb-team-name ${accentClass}`;
    nameEl.textContent = title;
    const scoreEl = document.createElement('span');
    scoreEl.className = `sb-team-score ${accentClass} tabular`;
    scoreEl.textContent = String(score);
    head.append(nameEl, scoreEl);

    const table = document.createElement('table');
    table.className = 'sb-table';
    const thead = document.createElement('thead');
    const hrow = document.createElement('tr');
    const cols = allowKick
      ? ['玩家', '击杀 K', '死亡 D', 'K/D', '爆头 HS', '延迟', '管理']
      : ['玩家', '击杀 K', '死亡 D', 'K/D', '爆头 HS', '延迟'];
    for (const label of cols) {
      const th = document.createElement('th');
      th.textContent = label;
      hrow.appendChild(th);
    }
    thead.appendChild(hrow);

    const tbody = document.createElement('tbody');
    if (rows.length === 0) {
      const emptyRow = document.createElement('tr');
      const emptyTd = document.createElement('td');
      emptyTd.colSpan = cols.length;
      emptyTd.className = 'sb-empty';
      emptyTd.textContent = '暂无玩家';
      emptyRow.appendChild(emptyTd);
      tbody.appendChild(emptyRow);
    } else {
      rows.forEach((row, idx) => {
        const tr = document.createElement('tr');
        if (row.isSelf) tr.classList.add('sb-row-self');
        if (!row.alive) tr.classList.add('sb-row-dead');

        const tdName = document.createElement('td');
        if (showRank) {
          const rankSpan = document.createElement('span');
          const rank = idx + 1;
          rankSpan.className = `sb-rank-pill${rank <= 3 ? ` sb-rank-${rank}` : ''}`;
          rankSpan.textContent = `#${rank}`;
          tdName.appendChild(rankSpan);
        }
        const nameText = document.createElement('span');
        nameText.textContent = row.name;
        tdName.appendChild(nameText);

        if (row.isHost) {
          const hostTag = document.createElement('span');
          hostTag.style.marginLeft = '5px';
          hostTag.style.fontSize = '10px';
          hostTag.style.color = 'var(--t)';
          hostTag.textContent = '[房主]';
          tdName.appendChild(hostTag);
        }
        if (row.isSelf) {
          const youTag = document.createElement('span');
          youTag.style.marginLeft = '5px';
          youTag.style.fontSize = '10px';
          youTag.style.color = 'var(--ct)';
          youTag.textContent = '(你)';
          tdName.appendChild(youTag);
        }
        if (!row.alive) {
          const deadTag = document.createElement('span');
          deadTag.style.marginLeft = '5px';
          deadTag.style.fontSize = '10px';
          deadTag.style.color = 'var(--danger)';
          deadTag.textContent = '✕';
          tdName.appendChild(deadTag);
        }

        const tdK = document.createElement('td');
        tdK.className = 'tabular';
        tdK.textContent = String(row.kills);

        const tdD = document.createElement('td');
        tdD.className = 'tabular';
        tdD.textContent = String(row.deaths);

        const tdKd = document.createElement('td');
        tdKd.className = 'tabular';
        tdKd.textContent = formatKd(row.kills, row.deaths);

        const tdHs = document.createElement('td');
        tdHs.className = 'tabular';
        tdHs.textContent = String(row.headshots);

        const tdPing = document.createElement('td');
        tdPing.className = 'tabular';
        tdPing.textContent = `${Math.max(0, Math.round(row.pingMs))} ms`;
        tdPing.style.color = pingColor(row.pingMs);

        tr.append(tdName, tdK, tdD, tdKd, tdHs, tdPing);

        if (allowKick) {
          const tdAct = document.createElement('td');
          if (!row.isSelf) {
            const kickBtn = document.createElement('button');
            kickBtn.type = 'button';
            kickBtn.className = 'sb-kick-btn';
            kickBtn.dataset.testid = 'kick-player-btn';
            kickBtn.textContent = '踢出';
            kickBtn.addEventListener('click', (e) => {
              e.stopPropagation();
              this.callbacks.onKickPlayer?.(row.id);
            });
            tdAct.appendChild(kickBtn);
          } else {
            tdAct.textContent = '-';
          }
          tr.appendChild(tdAct);
        }

        tbody.appendChild(tr);
      });
    }

    table.append(thead, tbody);
    panel.append(head, table);
    return panel;
  }
}
