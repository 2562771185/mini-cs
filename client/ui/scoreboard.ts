import type {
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
} from '../../shared/weapons';
import {
  createWeaponCardElement,
  formatMatchTime,
  getMapShortName,
  saveStoredLoadout,
} from './lobby';
import { HUD_CUSTOMIZATION_LIMITS, VISUAL_CONFIG } from '../../shared/config';

export type TouchModePreference = 'auto' | 'on' | 'off';

export interface UISettings {
  sensitivity: number;
  masterVolume: number;
  muted: boolean;
  touchMode: TouchModePreference;
  crosshairColor: string;
  crosshairSize: number;
  crosshairGap: number;
  hudScale: number;
  hudOpacity: number;
}

export function modeBadgeClass(mode: GameMode): string {
  if (mode === 'tdm') return 'mc-badge mc-badge-tdm';
  if (mode === 'bomb') return 'mc-badge mc-badge-bomb';
  return 'mc-badge mc-badge-ffa';
}

export function modeBadgeLabel(mode: GameMode): string {
  if (mode === 'tdm') return '团队死斗 TDM';
  if (mode === 'bomb') return '爆破模式 BOMB';
  return '个人混战 FFA';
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
  onSelectLoadout?: (loadout: Loadout) => void;
  onSelectTeam?: (team: Team) => void;
  onLeaveRoom?: () => void;
  onSensitivityChange?: (sensitivity: number) => void;
  onVolumeChange?: (volume: number) => void;
  onMuteChange?: (muted: boolean) => void;
  onTouchModePreferenceChange?: (pref: TouchModePreference) => void;
  onCloseScoreboard?: () => void;
  onRestartMatch?: () => void;
  onAppearanceChange?: (settings: UISettings) => void;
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
  money?: number;
}

const STORAGE_SENS_KEY = 'minics_sensitivity';
const STORAGE_VOL_KEY = 'minics_volume';
const STORAGE_MUTE_KEY = 'minics_muted';
const STORAGE_TOUCH_MODE_KEY = 'minics_touch_mode';
const STORAGE_APPEARANCE_KEY = 'minics_hud_appearance';

export function loadStoredSettings(): UISettings {
  let sensitivity = 1.0;
  let masterVolume = 0.7;
  let muted = false;
  let touchMode: TouchModePreference = 'auto';
  let crosshairColor: string = VISUAL_CONFIG.crosshair.color;
  let crosshairSize: number = VISUAL_CONFIG.crosshair.size;
  let crosshairGap: number = VISUAL_CONFIG.crosshair.gap;
  let hudScale: number = VISUAL_CONFIG.hud.scale;
  let hudOpacity: number = VISUAL_CONFIG.hud.opacity;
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
    const rawApp = localStorage.getItem(STORAGE_APPEARANCE_KEY);
    if (rawApp) {
      const app = JSON.parse(rawApp) as Partial<UISettings>;
      if (typeof app.crosshairColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(app.crosshairColor)) {
        crosshairColor = app.crosshairColor;
      }
      if (typeof app.crosshairSize === 'number' && Number.isFinite(app.crosshairSize)) {
        crosshairSize = app.crosshairSize;
      }
      if (typeof app.crosshairGap === 'number' && Number.isFinite(app.crosshairGap)) {
        crosshairGap = app.crosshairGap;
      }
      if (typeof app.hudScale === 'number' && Number.isFinite(app.hudScale)) {
        hudScale = app.hudScale;
      }
      if (typeof app.hudOpacity === 'number' && Number.isFinite(app.hudOpacity)) {
        hudOpacity = app.hudOpacity;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return {
    sensitivity,
    masterVolume,
    muted,
    touchMode,
    crosshairColor,
    crosshairSize,
    crosshairGap,
    hudScale,
    hudOpacity,
  };
}

function saveStoredSettings(settings: UISettings): void {
  try {
    localStorage.setItem(STORAGE_SENS_KEY, settings.sensitivity.toFixed(2));
    localStorage.setItem(STORAGE_VOL_KEY, settings.masterVolume.toFixed(2));
    localStorage.setItem(STORAGE_MUTE_KEY, String(settings.muted));
    localStorage.setItem(STORAGE_TOUCH_MODE_KEY, settings.touchMode);
    localStorage.setItem(
      STORAGE_APPEARANCE_KEY,
      JSON.stringify({
        crosshairColor: settings.crosshairColor,
        crosshairSize: settings.crosshairSize,
        crosshairGap: settings.crosshairGap,
        hudScale: settings.hudScale,
        hudOpacity: settings.hudOpacity,
      }),
    );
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

  // Pause / Loadout / Settings DOM
  private readonly pauseLayer: HTMLDivElement;
  private readonly pauseTitleEl: HTMLHeadingElement;
  private readonly loadoutSectionEl: HTMLDivElement;
  private readonly pausePrimaryGrid: HTMLDivElement;
  private readonly pauseSecondaryGrid: HTMLDivElement;
  private readonly teamSectionEl: HTMLDivElement;
  private readonly switchCtBtn: HTMLButtonElement;
  private readonly switchTBtn: HTMLButtonElement;
  private readonly sensSlider: HTMLInputElement;
  private readonly sensValEl: HTMLSpanElement;
  private readonly volSlider: HTMLInputElement;
  private readonly volValEl: HTMLSpanElement;
  private readonly muteToggleBtn: HTMLButtonElement;
  private readonly touchModeBtns: Map<TouchModePreference, HTMLButtonElement> = new Map();
  private readonly keyNoteEl: HTMLDivElement;
  private readonly footerHintEl: HTMLSpanElement;
  private touchMode = false;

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
    // 3. Pause / Loadout / Settings Menu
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

    // Left column: Loadout + Team Switch
    const leftCol = document.createElement('div');
    leftCol.style.display = 'flex';
    leftCol.style.flexDirection = 'column';
    leftCol.style.gap = '14px';

    this.loadoutSectionEl = document.createElement('div');
    this.loadoutSectionEl.className = 'pause-section';
    this.loadoutSectionEl.dataset.testid = 'pause-loadout-section';

    const loadoutTitle = document.createElement('h3');
    loadoutTitle.className = 'pause-section-title';
    loadoutTitle.innerHTML = '<span>装备切换 (Loadout)</span><span class="keycap">B</span>';

    const primaryLabel = document.createElement('div');
    primaryLabel.className = 'loadout-section-title';
    primaryLabel.textContent = '主武器';
    this.pausePrimaryGrid = document.createElement('div');
    this.pausePrimaryGrid.className = 'weapon-grid weapon-grid-3';

    const secondaryLabel = document.createElement('div');
    secondaryLabel.className = 'loadout-section-title';
    secondaryLabel.textContent = '副武器';
    this.pauseSecondaryGrid = document.createElement('div');
    this.pauseSecondaryGrid.className = 'weapon-grid weapon-grid-2';

    const applyNote = document.createElement('div');
    applyNote.className = 'loadout-apply-note';
    applyNote.textContent = '提示：装备改动将在出生保护期间立即生效，否则于下次复活时自动换装。';

    this.loadoutSectionEl.append(
      loadoutTitle,
      primaryLabel,
      this.pausePrimaryGrid,
      secondaryLabel,
      this.pauseSecondaryGrid,
      applyNote,
    );

    // TDM Team Switch Section
    this.teamSectionEl = document.createElement('div');
    this.teamSectionEl.className = 'pause-section';
    this.teamSectionEl.dataset.testid = 'pause-team-section';

    const teamTitle = document.createElement('h3');
    teamTitle.className = 'pause-section-title';
    teamTitle.textContent = '切换阵营 (TDM)';

    const teamRow = document.createElement('div');
    teamRow.className = 'team-switch-row';

    this.switchCtBtn = document.createElement('button');
    this.switchCtBtn.type = 'button';
    this.switchCtBtn.className = 'mc-btn mc-btn-ct';
    this.switchCtBtn.dataset.testid = 'switch-team-ct';
    this.switchCtBtn.textContent = '加入 CT 蓝方';
    this.switchCtBtn.addEventListener('click', () => {
      this.callbacks.onSelectTeam?.('ct');
      this.closePauseMenu();
      this.callbacks.onResumeGame?.();
    });

    this.switchTBtn = document.createElement('button');
    this.switchTBtn.type = 'button';
    this.switchTBtn.className = 'mc-btn mc-btn-t';
    this.switchTBtn.dataset.testid = 'switch-team-t';
    this.switchTBtn.textContent = '加入 T 橙方';
    this.switchTBtn.addEventListener('click', () => {
      this.callbacks.onSelectTeam?.('t');
      this.closePauseMenu();
      this.callbacks.onResumeGame?.();
    });

    teamRow.append(this.switchCtBtn, this.switchTBtn);
    this.teamSectionEl.append(teamTitle, teamRow);
    leftCol.append(this.loadoutSectionEl, this.teamSectionEl);

    // Right column: Controls & Audio Settings
    const rightCol = document.createElement('div');
    rightCol.className = 'pause-section';

    const settingsTitle = document.createElement('h3');
    settingsTitle.className = 'pause-section-title';
    settingsTitle.textContent = '控制与音频设置';

    // Mouse sensitivity (0.2 - 3.0)
    const sensRow = document.createElement('div');
    sensRow.className = 'setting-row';
    const sensHead = document.createElement('div');
    sensHead.className = 'setting-head';
    const sensLbl = document.createElement('label');
    sensLbl.htmlFor = 'mc-sens-slider';
    sensLbl.textContent = '鼠标灵敏度';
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

    // Controls quick reminder
    this.keyNoteEl = document.createElement('div');
    this.keyNoteEl.style.marginTop = 'auto';
    this.keyNoteEl.style.paddingTop = '10px';
    this.keyNoteEl.style.borderTop = '1px solid var(--border-subtle)';
    this.keyNoteEl.style.fontSize = '12px';
    this.keyNoteEl.style.color = 'var(--text-muted)';
    this.keyNoteEl.textContent =
      '快捷操作：WASD 移动 · Shift 静步 · Ctrl 蹲下 · R 换弹 · 1-5 切枪 · Tab 记分板 · T 聊天';

    // Crosshair & HUD appearance settings (Prompt 5)
    const appearanceSection = document.createElement('div');
    appearanceSection.className = 'setting-row appearance-settings';
    appearanceSection.dataset.testid = 'appearance-settings';
    const appearanceTitle = document.createElement('div');
    appearanceTitle.className = 'setting-head';
    const appearanceLbl = document.createElement('span');
    appearanceLbl.textContent = '准星与 HUD 外观';
    appearanceTitle.appendChild(appearanceLbl);
    appearanceSection.appendChild(appearanceTitle);

    const emitAppearance = (): void => {
      saveStoredSettings(this.settings);
      this.callbacks.onAppearanceChange?.(this.getSettings());
    };

    // Crosshair color
    const colorRow = document.createElement('div');
    colorRow.className = 'setting-head';
    const colorLbl = document.createElement('label');
    colorLbl.textContent = '准星颜色';
    const colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.value = this.settings.crosshairColor;
    colorInput.dataset.testid = 'crosshair-color';
    colorInput.addEventListener('input', () => {
      this.settings = { ...this.settings, crosshairColor: colorInput.value };
      emitAppearance();
    });
    colorRow.append(colorLbl, colorInput);
    appearanceSection.appendChild(colorRow);

    const makeRangeRow = (
      label: string,
      testId: string,
      min: number,
      max: number,
      step: number,
      getVal: () => number,
      setVal: (v: number) => void,
      format: (v: number) => string,
    ): void => {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const head = document.createElement('div');
      head.className = 'setting-head';
      const lbl = document.createElement('label');
      lbl.textContent = label;
      const valEl = document.createElement('span');
      valEl.className = 'setting-val tabular';
      valEl.textContent = format(getVal());
      head.append(lbl, valEl);
      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'mc-range';
      range.min = String(min);
      range.max = String(max);
      range.step = String(step);
      range.value = String(getVal());
      range.dataset.testid = testId;
      range.addEventListener('input', () => {
        const v = Math.max(min, Math.min(max, Number(range.value) || min));
        setVal(v);
        valEl.textContent = format(v);
        emitAppearance();
      });
      row.append(head, range);
      appearanceSection.appendChild(row);
    };

    makeRangeRow(
      '准星大小',
      'crosshair-size',
      HUD_CUSTOMIZATION_LIMITS.crosshairSize.min,
      HUD_CUSTOMIZATION_LIMITS.crosshairSize.max,
      HUD_CUSTOMIZATION_LIMITS.crosshairSize.step,
      () => this.settings.crosshairSize,
      (v) => {
        this.settings = { ...this.settings, crosshairSize: v };
      },
      (v) => `${v} px`,
    );
    makeRangeRow(
      '准星间隙',
      'crosshair-gap',
      HUD_CUSTOMIZATION_LIMITS.crosshairGap.min,
      HUD_CUSTOMIZATION_LIMITS.crosshairGap.max,
      HUD_CUSTOMIZATION_LIMITS.crosshairGap.step,
      () => this.settings.crosshairGap,
      (v) => {
        this.settings = { ...this.settings, crosshairGap: v };
      },
      (v) => `${v} px`,
    );
    makeRangeRow(
      'HUD 缩放',
      'hud-scale',
      HUD_CUSTOMIZATION_LIMITS.hudScale.min,
      HUD_CUSTOMIZATION_LIMITS.hudScale.max,
      HUD_CUSTOMIZATION_LIMITS.hudScale.step,
      () => this.settings.hudScale,
      (v) => {
        this.settings = { ...this.settings, hudScale: v };
      },
      (v) => `${Math.round(v * 100)}%`,
    );
    makeRangeRow(
      'HUD 透明度',
      'hud-opacity',
      HUD_CUSTOMIZATION_LIMITS.hudOpacity.min,
      HUD_CUSTOMIZATION_LIMITS.hudOpacity.max,
      HUD_CUSTOMIZATION_LIMITS.hudOpacity.step,
      () => this.settings.hudOpacity,
      (v) => {
        this.settings = { ...this.settings, hudOpacity: v };
      },
      (v) => `${Math.round(v * 100)}%`,
    );

    rightCol.append(settingsTitle, sensRow, volRow, muteRow, touchRow, appearanceSection, this.keyNoteEl);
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
      ? '触控说明：左下摇杆移动 · 右屏滑动瞄准 · 按住右开火拖动可边射边瞄 · 底部 1-5 栏点按切枪'
      : '快捷操作：WASD 移动 · Shift 静步 · Ctrl 蹲下 · R 换弹 · 1-5 切枪 · Tab 记分板 · T 聊天';
    this.footerHintEl.textContent = enabled
      ? '点击「继续对战」立即返回战场'
      : '按 ESC 或点击「继续对战」锁定鼠标';
  }

  private syncTouchModeButtons(): void {
    for (const [val, btn] of this.touchModeBtns.entries()) {
      btn.classList.toggle('active', this.settings.touchMode === val);
    }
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
  }

  public setLoadout(loadout: Loadout): void {
    this.loadout = { ...loadout };
    this.renderPauseLoadoutCards();
  }

  public setRoomDetail(room: RoomDetail | null, selfId?: string): void {
    const prevId = this.room?.id ?? null;
    this.room = room;
    if (selfId) this.localPlayerId = selfId;
    if (!room || room.id !== prevId) {
      this.headshotsByPlayer.clear();
    }
    if (room) {
      this.sbRoomNameEl.textContent = room.name;
      this.sbModeBadgeEl.className = modeBadgeClass(room.mode);
      this.sbModeBadgeEl.textContent = modeBadgeLabel(room.mode);
      this.sbMapBadgeEl.textContent = getMapShortName(room.mapId);
      this.teamSectionEl.classList.toggle('hidden', room.mode === 'ffa');
      this.updateTeamSwitchButtons();
      this.updateRestartButtonVisibility();
    }
    if (this.scoreboardVisible) this.renderScoreboardInto(this.sbBodyEl);
    if (this.matchEndOpen) this.renderScoreboardInto(this.endSbSlotEl);
  }

  public recordHeadshot(killerId: string): void {
    this.headshotsByPlayer.set(killerId, (this.headshotsByPlayer.get(killerId) ?? 0) + 1);
    if (this.scoreboardVisible) this.renderScoreboardInto(this.sbBodyEl);
    if (this.matchEndOpen) this.renderScoreboardInto(this.endSbSlotEl);
  }

  public resetMatchStats(): void {
    this.headshotsByPlayer.clear();
  }

  public updateLiveState(
    match: MatchState | null,
    players: readonly PlayerSnapshot[],
    localPingMs?: number,
  ): void {
    this.match = match;
    this.snapshots = players;
    if (typeof localPingMs === 'number' && Number.isFinite(localPingMs)) {
      this.localPingMs = localPingMs;
    }

    if (match) {
      this.sbTimerEl.textContent = formatMatchTime(match.timeRemainingSec);
      this.sbModeBadgeEl.className = modeBadgeClass(match.mode);
      this.sbModeBadgeEl.textContent = modeBadgeLabel(match.mode);
      this.sbMapBadgeEl.textContent = getMapShortName(match.mapId);
      this.teamSectionEl.classList.toggle('hidden', match.mode === 'ffa');
    }

    if (this.pauseOpen) {
      this.updateTeamSwitchButtons();
    }
    if (this.scoreboardVisible) {
      this.renderScoreboardInto(this.sbBodyEl);
    }
    if (this.matchEndOpen) {
      this.renderScoreboardInto(this.endSbSlotEl);
    }
  }

  public setScoreboardVisible(visible: boolean): void {
    this.scoreboardVisible = visible;
    this.sbLayer.classList.toggle('hidden', !visible);
    if (visible) {
      this.renderScoreboardInto(this.sbBodyEl);
    }
  }

  public openPauseMenu(): void {
    this.pauseOpen = true;
    this.pauseTitleEl.textContent = '战术菜单与设置';
    this.loadoutSectionEl.classList.remove('highlight-section');
    this.pauseLayer.classList.remove('hidden');
    this.renderPauseLoadoutCards();
    this.updateTeamSwitchButtons();
  }

  public openLoadoutMenu(): void {
    this.pauseOpen = true;
    this.pauseTitleEl.textContent = '装备配置 (Loadout)';
    this.loadoutSectionEl.classList.add('highlight-section');
    this.pauseLayer.classList.remove('hidden');
    this.renderPauseLoadoutCards();
    this.updateTeamSwitchButtons();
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
    if (mode === 'tdm' || mode === 'bomb') {
      if (info.winner === 'ct') {
        this.endWinnerEl.textContent = 'CT 蓝方胜利！';
        this.endWinnerEl.style.color = 'var(--ct)';
      } else if (info.winner === 't') {
        this.endWinnerEl.textContent = 'T 橙方胜利！';
        this.endWinnerEl.style.color = 'var(--t)';
      } else {
        this.endWinnerEl.textContent = '双方平局！';
      }
      this.endSubEl.textContent = `最终比分  CT ${scores.ct} : ${scores.t} T`;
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
    this.renderScoreboardInto(this.endSbSlotEl);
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
  }

  public dispose(): void {
    this.stopMatchEndTimer();
    this.sbLayer.remove();
    this.endLayer.remove();
    this.pauseLayer.remove();
  }

  private stopMatchEndTimer(): void {
    if (this.matchEndTimerId !== null) {
      window.clearInterval(this.matchEndTimerId);
      this.matchEndTimerId = null;
    }
  }

  private syncMuteButton(): void {
    this.muteToggleBtn.textContent = this.settings.muted ? '已静音' : '开启声音';
    this.muteToggleBtn.className = this.settings.muted
      ? 'mc-btn mc-btn-sm mc-btn-danger'
      : 'mc-btn mc-btn-sm mc-btn-primary';
  }

  private updateRestartButtonVisibility(): void {
    const isHost = Boolean(
      this.room && this.localPlayerId && this.room.hostId === this.localPlayerId,
    );
    const hasCb = typeof this.callbacks.onRestartMatch === 'function';
    this.endRestartBtn.classList.toggle('hidden', !(isHost && hasCb));
  }

  private updateTeamSwitchButtons(): void {
    const localSnap = this.snapshots.find((p) => p.id === this.localPlayerId);
    const localRoomPlayer = this.room?.players.find((p) => p.id === this.localPlayerId);
    const currentTeam = localSnap?.team ?? localRoomPlayer?.team ?? null;

    this.switchCtBtn.disabled = currentTeam === 'ct';
    this.switchCtBtn.textContent = currentTeam === 'ct' ? '当前阵营：CT 蓝方' : '加入 CT 蓝方';
    this.switchTBtn.disabled = currentTeam === 't';
    this.switchTBtn.textContent = currentTeam === 't' ? '当前阵营：T 橙方' : '加入 T 橙方';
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
          money: undefined,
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
        money: sp.money,
      });
    }

    const rows = Array.from(merged.values());
    rows.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.name.localeCompare(b.name));
    return rows;
  }

  private renderScoreboardInto(container: HTMLElement): void {
    container.innerHTML = '';
    const rows = this.collectScoreboardRows();
    const mode: GameMode = this.match?.mode ?? this.room?.mode ?? 'tdm';
    const scores = this.match?.scores ?? { ct: 0, t: 0 };

    if (mode === 'tdm' || mode === 'bomb') {
      const grid = document.createElement('div');
      grid.className = 'sb-tdm-grid';

      const ctRows = rows.filter((r) => r.team === 'ct');
      const tRows = rows.filter((r) => r.team === 't');
      const bombCols = mode === 'bomb';

      grid.append(
        this.buildTeamPanel('反恐精英 CT', 'team-ct', 'team-text-ct', scores.ct, ctRows, false, bombCols),
        this.buildTeamPanel('恐怖分子 T', 'team-t', 'team-text-t', scores.t, tRows, false, bombCols),
      );
      container.appendChild(grid);
    } else {
      const limitLabel = this.match?.scoreLimit ?? this.room?.scoreLimit ?? 25;
      const panel = this.buildTeamPanel(
        `个人混战排行榜 (目标 ${limitLabel} 击杀)`,
        'team-ffa',
        'team-text-ffa',
        rows[0]?.kills ?? 0,
        rows,
        true,
      );
      container.appendChild(panel);
    }
  }

  private buildTeamPanel(
    title: string,
    panelClass: string,
    accentClass: string,
    score: number,
    rows: ScoreboardRowData[],
    showRank: boolean,
    showBombCols = false,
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
    const colLabels = showBombCols
      ? ['玩家', '击杀 K', '死亡 D', 'K/D', '爆头 HS', '金钱', '状态', '延迟']
      : ['玩家', '击杀 K', '死亡 D', 'K/D', '爆头 HS', '延迟'];
    for (const label of colLabels) {
      const th = document.createElement('th');
      th.textContent = label;
      hrow.appendChild(th);
    }
    thead.appendChild(hrow);

    const tbody = document.createElement('tbody');
    if (rows.length === 0) {
      const emptyRow = document.createElement('tr');
      const emptyTd = document.createElement('td');
      emptyTd.colSpan = colLabels.length;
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

        if (row.isSelf) {
          const youTag = document.createElement('span');
          youTag.style.marginLeft = '6px';
          youTag.style.fontSize = '10px';
          youTag.style.color = 'var(--ct)';
          youTag.textContent = '(你)';
          tdName.appendChild(youTag);
        }
        if (!row.alive) {
          const deadTag = document.createElement('span');
          deadTag.style.marginLeft = '6px';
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

        if (showBombCols) {
          const tdMoney = document.createElement('td');
          tdMoney.className = 'tabular';
          tdMoney.textContent = `$${row.money ?? 0}`;
          tdMoney.style.color = '#8fe3a8';
          const tdAlive = document.createElement('td');
          tdAlive.textContent = row.alive ? '存活' : '阵亡';
          tdAlive.style.color = row.alive ? 'var(--success)' : 'var(--danger)';
          tr.append(tdName, tdK, tdD, tdKd, tdHs, tdMoney, tdAlive);
        } else {
          tr.append(tdName, tdK, tdD, tdKd, tdHs);
        }

        const tdPing = document.createElement('td');
        tdPing.className = 'tabular';
        tdPing.textContent = `${Math.max(0, Math.round(row.pingMs))} ms`;
        tdPing.style.color = pingColor(row.pingMs);

        tr.appendChild(tdPing);
        tbody.appendChild(tr);
      });
    }

    table.append(thead, tbody);
    panel.append(head, table);
    return panel;
  }
}
