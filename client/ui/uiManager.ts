import type { Vec3 } from '../../shared/maps';
import type {
  Loadout,
  RadioCode,
  RoomDetail,
  RoomSummary,
  RoundEndReason,
  ServerInfoResponse,
  StatsResponse,
  Team,
} from '../../shared/protocol';
import { WEAPONS } from '../../shared/weapons';
import type { BuyableItem, WeaponSlot } from '../../shared/weapons';
import { HudView } from './hud';
import type {
  ChatDisplayMessage,
  HudUpdateState,
  KillFeedEntry,
  RadioEventEntry,
} from './hud';
import { LobbyView, loadStoredLoadout, saveStoredLoadout } from './lobby';
import type { CreateRoomParams, JoinRoomParams } from './lobby';
import { ScoreboardMenuView } from './scoreboard';
import type {
  MatchEndInfo,
  TouchModePreference,
  UISettings,
  UpdateRoomSettingsParams,
} from './scoreboard';
import { TouchControlsOverlay } from './touchControls';
import { TouchLayoutEditorModal, TouchLayoutStore } from './touchEditor';
import type { TouchLayoutConfig } from './touchEditor';

export type {
  ChatDisplayMessage,
  CreateRoomParams,
  HudUpdateState,
  JoinRoomParams,
  KillFeedEntry,
  MatchEndInfo,
  RadioEventEntry,
  TouchLayoutConfig,
  TouchModePreference,
  UISettings,
  UpdateRoomSettingsParams,
};

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface UICallbacks {
  onNicknameChange?: (name: string) => void;
  onRefreshRooms?: () => void;
  onCreateRoom?: (params: CreateRoomParams) => void;
  onJoinRoom?: (params: JoinRoomParams) => void;
  onLeaveRoom?: () => void;
  onSelectLoadout?: (loadout: Loadout) => void;
  onSelectTeam?: (team: Team) => void;
  onSendChat?: (text: string) => void;
  onRequestPointerLock?: () => void;
  onSensitivityChange?: (sensitivity: number) => void;
  onVolumeChange?: (volume: number) => void;
  onMuteChange?: (muted: boolean) => void;
  onRestartMatch?: () => void;
  onSelectSlot?: (slot: WeaponSlot) => void;
  onTouchMove?: (forward: number, right: number, walk: boolean) => void;
  onTouchLook?: (dx: number, dy: number) => void;
  onTouchFireChange?: (firing: boolean) => void;
  onTouchJumpChange?: (jumping: boolean) => void;
  onTouchCrouchToggle?: () => void;
  onTouchReload?: () => void;
  onTouchScopeToggle?: () => void;
  onTouchModeChange?: (enabled: boolean) => void;
  // v2 callbacks
  onBuyItem?: (item: BuyableItem) => void;
  onKickPlayer?: (targetId: string) => void;
  onUpdateRoomSettings?: (settings: UpdateRoomSettingsParams) => void;
  onSendRadio?: (code: RadioCode) => void;
  onSpectateTarget?: (target: string | 'next' | 'prev' | null) => void;
  onTouchUseChange?: (using: boolean) => void;
  onTouchInspect?: () => void;
  onGyroChange?: (enabled: boolean, sensitivity: number) => void;
  onRefreshStats?: () => void;
  onOverlayStateChange?: () => void;
}

function isTouchQueryForced(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('touch') === '1';
  } catch {
    return false;
  }
}

function detectTouchHardware(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const maxPoints =
    typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || maxPoints;
}

export class UIManager {
  private readonly root: HTMLDivElement;
  private readonly viewportEl: HTMLDivElement;
  private readonly toastStackEl: HTMLDivElement;
  private readonly lobby: LobbyView;
  private readonly hud: HudView;
  private readonly scoreboard: ScoreboardMenuView;
  private readonly touchLayoutStore: TouchLayoutStore;
  private readonly touchControls: TouchControlsOverlay;
  private readonly touchEditor: TouchLayoutEditorModal;

  private callbacks: UICallbacks;
  private loadout: Loadout;
  private localPlayerId: string | null = null;
  private toastTimers: Set<number> = new Set();

  private touchModePref: TouchModePreference;
  private detectedRuntimeTouch = false;
  private effectiveTouchMode = false;

  private readonly onInGameTouchDetect = (): void => {
    if (this.lobby.isVisible()) return;
    if (this.touchModePref !== 'auto' || this.detectedRuntimeTouch) return;
    this.detectedRuntimeTouch = true;
    this.syncEffectiveTouchMode(true);
  };

  constructor(container: HTMLElement, callbacks: UICallbacks = {}) {
    this.callbacks = { ...callbacks };
    this.loadout = loadStoredLoadout();
    this.touchLayoutStore = new TouchLayoutStore();

    container.innerHTML = '';

    this.root = document.createElement('div');
    this.root.className = 'mc-root';

    // Dedicated full-viewport container for SceneManager's WebGLRenderer canvas
    this.viewportEl = document.createElement('div');
    this.viewportEl.className = 'viewport-container';
    this.viewportEl.dataset.testid = 'viewport-container';

    this.toastStackEl = document.createElement('div');
    this.toastStackEl.className = 'toast-stack';
    this.toastStackEl.dataset.testid = 'toast-stack';

    this.root.appendChild(this.viewportEl);

    this.hud = new HudView(this.root, {
      onSendChat: (text) => this.callbacks.onSendChat?.(text),
      onRequestPointerLock: () => this.callbacks.onRequestPointerLock?.(),
      onChatStateChange: () => this.syncTouchOverlayBlocked(),
      onSelectSlot: (slot) => this.callbacks.onSelectSlot?.(slot),
      onBuyItem: (item) => this.callbacks.onBuyItem?.(item),
      onBuyMenuStateChange: () => this.syncTouchOverlayBlocked(),
      onSendRadio: (code) => this.callbacks.onSendRadio?.(code),
      onRadioStateChange: () => this.syncTouchOverlayBlocked(),
      onSpectateTarget: (target) => this.callbacks.onSpectateTarget?.(target),
    });
    this.hud.setLoadout(this.loadout);

    this.touchControls = new TouchControlsOverlay(
      this.root,
      {
        onMove: (forward, right, walk) => this.callbacks.onTouchMove?.(forward, right, walk),
        onLookDelta: (dx, dy) => this.callbacks.onTouchLook?.(dx, dy),
        onFireChange: (firing) => this.callbacks.onTouchFireChange?.(firing),
        onJumpChange: (jumping) => this.callbacks.onTouchJumpChange?.(jumping),
        onCrouchToggle: () => this.callbacks.onTouchCrouchToggle?.(),
        onReload: () => this.callbacks.onTouchReload?.(),
        onScopeToggle: () => this.callbacks.onTouchScopeToggle?.(),
        onUseChange: (using) => this.callbacks.onTouchUseChange?.(using),
        onInspect: () => this.callbacks.onTouchInspect?.(),
        onToggleRadio: () => this.toggleRadioMenu(),
        onOpenBuyMenu: () => this.openBuyMenu(),
        onOpenMenu: () => this.openPauseMenu(),
        onToggleScoreboard: (visible) => this.setScoreboardVisible(visible),
        onOpenChat: () => this.openChatInput(),
      },
      this.touchLayoutStore,
    );

    this.scoreboard = new ScoreboardMenuView(
      this.root,
      {
        onResumeGame: () => {
          this.hud.setPauseMenuOpen(false);
          this.syncTouchOverlayBlocked();
          if (!this.effectiveTouchMode) {
            this.callbacks.onRequestPointerLock?.();
          }
        },
        onPauseMenuClosed: () => {
          this.hud.setPauseMenuOpen(false);
          this.syncTouchOverlayBlocked();
        },
        onSelectLoadout: (nextLoadout) => {
          this.applyLoadout(nextLoadout, true);
        },
        onSelectTeam: (team) => {
          if (team === 'spec') {
            this.hud.setSpectating(true);
          }
          this.callbacks.onSelectTeam?.(team);
        },
        onLeaveRoom: () => {
          this.hud.setPauseMenuOpen(false);
          this.hud.setMatchEnded(false);
          this.hud.closeBuyMenu();
          this.hud.closeRadioMenu();
          this.touchEditor.close();
          this.hud.setTouchEditorOpen(false);
          this.touchControls.resetInputs();
          this.callbacks.onLeaveRoom?.();
        },
        onSensitivityChange: (sens) => this.callbacks.onSensitivityChange?.(sens),
        onVolumeChange: (vol) => this.callbacks.onVolumeChange?.(vol),
        onMuteChange: (muted) => this.callbacks.onMuteChange?.(muted),
        onTouchModePreferenceChange: (pref) => {
          this.touchModePref = pref;
          this.syncEffectiveTouchMode(true);
        },
        onGyroChange: (enabled, sens) => this.callbacks.onGyroChange?.(enabled, sens),
        onOpenTouchEditor: () => this.openTouchLayoutEditor(),
        onKickPlayer: (targetId) => this.callbacks.onKickPlayer?.(targetId),
        onUpdateRoomSettings: (settings) => this.callbacks.onUpdateRoomSettings?.(settings),
        onCloseScoreboard: () => {
          this.touchControls.setScoreboardActive(false);
          this.syncTouchOverlayBlocked();
        },
        onRestartMatch: () => this.callbacks.onRestartMatch?.(),
      },
      this.loadout,
    );

    this.lobby = new LobbyView(
      this.root,
      {
        onNicknameChange: (name) => this.callbacks.onNicknameChange?.(name),
        onSelectLoadout: (nextLoadout) => {
          this.applyLoadout(nextLoadout, true);
        },
        onRefreshRooms: () => this.callbacks.onRefreshRooms?.(),
        onCreateRoom: (params) => this.callbacks.onCreateRoom?.(params),
        onJoinRoom: (params) => this.callbacks.onJoinRoom?.(params),
        onRefreshStats: () => this.callbacks.onRefreshStats?.(),
      },
      this.loadout,
    );

    this.touchEditor = new TouchLayoutEditorModal(
      this.root,
      {
        onSave: (config) => {
          this.touchControls.applyLayout(config);
          this.hud.setTouchEditorOpen(false);
          this.syncTouchOverlayBlocked();
          this.showToast('自定义触控按键布局已保存', 'success', 1800);
        },
        onCancel: () => {
          this.hud.setTouchEditorOpen(false);
          this.syncTouchOverlayBlocked();
        },
      },
      this.touchLayoutStore,
    );

    this.root.appendChild(this.toastStackEl);
    container.appendChild(this.root);

    this.touchModePref = this.scoreboard.getSettings().touchMode;
    this.syncEffectiveTouchMode(false);

    this.root.addEventListener('touchstart', this.onInGameTouchDetect, { passive: true });
    this.scoreboard.setLanUrlHint(this.lobby.getPrimaryLanUrl());
    this.showLobby();
  }

  public setCallbacks(callbacks: UICallbacks): void {
    this.callbacks = { ...callbacks };
  }

  public getViewportElement(): HTMLElement {
    return this.viewportEl;
  }

  public isTouchMode(): boolean {
    return this.effectiveTouchMode;
  }

  public getTouchModePreference(): TouchModePreference {
    return this.touchModePref;
  }

  public setTouchModePreference(pref: TouchModePreference): void {
    this.touchModePref = pref;
    this.scoreboard.setTouchModePreference(pref);
    this.syncEffectiveTouchMode(true);
  }

  public setTouchCrouchState(crouched: boolean): void {
    this.touchControls.setCrouchActive(crouched);
  }

  public resetTouchInputs(): void {
    this.touchControls.resetInputs();
  }

  public showLobby(): void {
    this.touchEditor.close();
    this.hud.setTouchEditorOpen(false);
    this.touchControls.resetInputs();
    this.touchControls.setInGame(false);
    this.scoreboard.hideAll();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(false);
    this.hud.hide();
    this.hud.clearChat();
    this.lobby.show();
    this.syncTouchOverlayBlocked();
  }

  public showGame(): void {
    this.lobby.hide();
    this.touchEditor.close();
    this.hud.setTouchEditorOpen(false);
    this.scoreboard.hideAll();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(false);
    this.hud.show();
    this.touchControls.setInGame(true);
    this.touchControls.setAlive(true);
    this.syncTouchOverlayBlocked();
  }

  public isLobbyVisible(): boolean {
    return this.lobby.isVisible();
  }

  public setConnected(connected: boolean, statusText?: string): void {
    this.lobby.setConnected(connected, statusText);
  }

  public updateServerInfo(info: ServerInfoResponse): void {
    this.lobby.updateServerInfo(info);
    this.scoreboard.setLanUrlHint(this.lobby.getPrimaryLanUrl());
  }

  public updateStats(stats: StatsResponse): void {
    this.lobby.updateStats(stats);
  }

  public updateRooms(rooms: RoomSummary[]): void {
    this.lobby.updateRooms(rooms);
  }

  public setLocalPlayerId(id: string | null): void {
    this.localPlayerId = id;
    this.hud.setLocalPlayerId(id);
    this.scoreboard.setLocalPlayerId(id);
  }

  public setRoomDetail(room: RoomDetail | null, selfId?: string): void {
    if (selfId) {
      this.localPlayerId = selfId;
      this.hud.setLocalPlayerId(selfId);
    }
    this.hud.setMap(room ? room.mapId : null);
    const effectiveId = selfId ?? this.localPlayerId;
    const selfPlayer =
      room && effectiveId ? room.players.find((p) => p.id === effectiveId) : undefined;
    this.hud.setRoomLoadout(selfPlayer ? selfPlayer.loadout : null);
    this.scoreboard.setRoomDetail(room, selfId);
  }

  public updateHud(state: HudUpdateState): void {
    if (
      state.loadout &&
      (state.loadout.primary !== this.loadout.primary ||
        state.loadout.secondary !== this.loadout.secondary)
    ) {
      this.loadout.primary = state.loadout.primary;
      this.loadout.secondary = state.loadout.secondary;
    }
    this.hud.update(state);
    this.scoreboard.updateLiveState(
      state.match,
      state.players,
      state.pingMs,
      state.bomb ?? null,
    );

    const lp = state.localPlayer;
    if (lp && lp.team !== 'spec') {
      this.touchControls.setAlive(lp.alive);
      const wep = WEAPONS[lp.weaponId];
      this.touchControls.setWeaponScopeState(Boolean(wep?.canScope), lp.alive && lp.scoped);
      this.touchControls.setBombActionContext(this.hud.getBombTouchAction());
      this.touchControls.setBuyAvailable(this.hud.isBuyAvailable());
    } else {
      this.touchControls.setAlive(false);
      this.touchControls.setBombActionContext(null);
      this.touchControls.setBuyAvailable(false);
    }
  }

  public pushKill(kill: KillFeedEntry): void {
    this.hud.pushKill(kill);
    if (kill.headshot) {
      this.scoreboard.recordHeadshot(kill.killerId);
    }
  }

  public showMultiKill(streak: number): void {
    this.hud.showMultiKill(streak);
  }

  public showRoundBanner(
    winner: 'ct' | 't' | 'draw',
    reason: RoundEndReason,
    roundNumber: number,
  ): void {
    this.hud.showRoundBanner(winner, reason, roundNumber);
  }

  public showHitmarker(headshot: boolean): void {
    this.hud.showHitmarker(headshot);
  }

  public showDamage(attackerPos?: Vec3 | null, damage?: number): void {
    this.hud.showDamage(attackerPos, damage);
  }

  public triggerFlash(intensity: number, durationSec: number): void {
    this.hud.triggerFlash(intensity, durationSec);
  }

  public addRadarPing(pos: Vec3, playerId?: string): void {
    this.hud.addRadarPing(pos, playerId);
  }

  public addRadarBeacon(pos: Vec3, team?: Team, label?: string): void {
    this.hud.addRadarBeacon(pos, team, label);
  }

  public pushRadioMessage(event: RadioEventEntry): void {
    this.hud.pushRadioMessage(event);
  }

  public showMatchEnd(info: MatchEndInfo): void {
    this.touchEditor.close();
    this.hud.setTouchEditorOpen(false);
    this.touchControls.resetInputs();
    this.hud.closeChatInput();
    this.hud.closeBuyMenu();
    this.hud.closeRadioMenu();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(true);
    this.scoreboard.showMatchEnd(info);
    this.syncTouchOverlayBlocked();
  }

  public hideMatchEnd(): void {
    this.scoreboard.hideMatchEnd();
    this.hud.setMatchEnded(false);
    this.syncTouchOverlayBlocked();
  }

  public resetMatchUI(): void {
    this.hideMatchEnd();
    this.hud.closeBuyMenu();
    this.hud.closeRadioMenu();
    this.hud.resetMatchEffects();
    this.scoreboard.resetMatchStats();
    this.touchControls.resetInputs();
    this.touchControls.setCrouchActive(false);
  }

  public pushChat(msg: ChatDisplayMessage): void {
    this.hud.pushChat(msg);
  }

  public openChatInput(): void {
    if (
      this.lobby.isVisible() ||
      this.scoreboard.isPauseMenuOpen() ||
      this.scoreboard.isMatchEndOpen() ||
      this.hud.isBuyMenuOpen() ||
      this.touchEditor.isOpen()
    ) {
      return;
    }
    this.touchControls.resetInputs();
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.hud.openChatInput();
    this.syncTouchOverlayBlocked();
  }

  public closeChatInput(): void {
    this.hud.closeChatInput();
    this.syncTouchOverlayBlocked();
  }

  public isChatInputOpen(): boolean {
    return this.hud.isChatInputOpen();
  }

  public openBuyMenu(): void {
    if (
      this.lobby.isVisible() ||
      this.scoreboard.isMatchEndOpen() ||
      this.touchEditor.isOpen()
    ) {
      return;
    }
    this.touchControls.resetInputs();
    this.hud.openBuyMenu();
    this.scoreboard.closePauseMenu();
    this.hud.setPauseMenuOpen(false);
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.syncTouchOverlayBlocked();
  }

  public closeBuyMenu(): void {
    this.hud.closeBuyMenu();
    this.syncTouchOverlayBlocked();
  }

  public isBuyMenuOpen(): boolean {
    return this.hud.isBuyMenuOpen();
  }

  public toggleRadioMenu(): void {
    if (
      this.lobby.isVisible() ||
      this.scoreboard.isPauseMenuOpen() ||
      this.scoreboard.isMatchEndOpen() ||
      this.hud.isBuyMenuOpen() ||
      this.hud.isChatInputOpen() ||
      this.touchEditor.isOpen()
    ) {
      return;
    }
    if (!this.hud.isRadioMenuOpen()) {
      this.scoreboard.setScoreboardVisible(false);
      this.touchControls.setScoreboardActive(false);
    }
    this.hud.toggleRadioMenu();
  }

  public closeRadioMenu(): void {
    this.hud.closeRadioMenu();
  }

  public isRadioMenuOpen(): boolean {
    return this.hud.isRadioMenuOpen();
  }

  public selectRadioByIndex(index: number): void {
    this.hud.selectRadioByIndex(index);
  }

  public openTouchLayoutEditor(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.touchControls.resetInputs();
    this.hud.setTouchEditorOpen(true);
    this.scoreboard.closePauseMenu();
    this.hud.setPauseMenuOpen(false);
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.hud.closeBuyMenu();
    this.hud.closeRadioMenu();
    this.hud.closeChatInput();
    this.touchEditor.open();
    this.syncTouchOverlayBlocked();
  }

  public closeTouchLayoutEditor(): void {
    this.touchEditor.close();
    this.hud.setTouchEditorOpen(false);
    this.syncTouchOverlayBlocked();
  }

  public isTouchLayoutEditorOpen(): boolean {
    return this.touchEditor.isOpen();
  }

  public isAnyOverlayOpen(): boolean {
    return (
      this.lobby.isVisible() ||
      this.scoreboard.isPauseMenuOpen() ||
      this.scoreboard.isMatchEndOpen() ||
      this.hud.isChatInputOpen() ||
      this.hud.isBuyMenuOpen() ||
      this.touchEditor.isOpen()
    );
  }

  public setPointerLocked(locked: boolean): void {
    this.hud.setPointerLocked(locked);
  }

  public setScoreboardVisible(visible: boolean): void {
    if (
      visible &&
      (this.lobby.isVisible() ||
        this.scoreboard.isMatchEndOpen() ||
        this.scoreboard.isPauseMenuOpen() ||
        this.hud.isBuyMenuOpen() ||
        this.hud.isChatInputOpen() ||
        this.hud.isRadioMenuOpen() ||
        this.touchEditor.isOpen())
    ) {
      return;
    }
    this.scoreboard.setScoreboardVisible(visible);
    this.touchControls.setScoreboardActive(visible);
    if (visible && this.effectiveTouchMode) {
      this.touchControls.resetInputs();
    }
    this.syncTouchOverlayBlocked();
  }

  public openPauseMenu(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.touchControls.resetInputs();
    this.touchEditor.close();
    this.hud.setTouchEditorOpen(false);
    this.hud.closeChatInput();
    this.hud.closeBuyMenu();
    this.hud.closeRadioMenu();
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.scoreboard.openPauseMenu();
    this.hud.setPauseMenuOpen(true);
    this.syncTouchOverlayBlocked();
  }

  public openLoadoutMenu(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.touchControls.resetInputs();
    this.touchEditor.close();
    this.hud.setTouchEditorOpen(false);
    this.hud.closeChatInput();
    this.hud.closeBuyMenu();
    this.hud.closeRadioMenu();
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.scoreboard.openLoadoutMenu();
    this.hud.setPauseMenuOpen(true);
    this.syncTouchOverlayBlocked();
  }

  public closePauseMenu(): void {
    this.scoreboard.closePauseMenu();
    this.hud.setPauseMenuOpen(false);
    this.syncTouchOverlayBlocked();
  }

  public isPauseMenuOpen(): boolean {
    return this.scoreboard.isPauseMenuOpen();
  }

  public getNickname(): string {
    return this.lobby.getNickname();
  }

  public getLoadout(): Loadout {
    return { ...this.loadout };
  }

  public setLoadout(loadout: Loadout): void {
    this.applyLoadout(loadout, false);
  }

  public getSettings(): UISettings {
    return this.scoreboard.getSettings();
  }

  public showToast(
    message: string,
    kind: ToastKind = 'info',
    durationMs = 2600,
  ): void {
    const item = document.createElement('div');
    item.className = `toast-item toast-${kind}`;
    item.textContent = message;
    this.toastStackEl.appendChild(item);

    const exitTimer = window.setTimeout(() => {
      this.toastTimers.delete(exitTimer);
      item.classList.add('toast-exit');
      const removeTimer = window.setTimeout(() => {
        this.toastTimers.delete(removeTimer);
        item.remove();
      }, 240);
      this.toastTimers.add(removeTimer);
    }, Math.max(600, durationMs));
    this.toastTimers.add(exitTimer);
  }

  public dispose(): void {
    this.root.removeEventListener('touchstart', this.onInGameTouchDetect);
    for (const timer of this.toastTimers) {
      window.clearTimeout(timer);
    }
    this.toastTimers.clear();
    this.touchEditor.dispose();
    this.touchControls.dispose();
    this.lobby.dispose();
    this.hud.dispose();
    this.scoreboard.dispose();
    this.root.remove();
  }

  private computeEffectiveTouchMode(): boolean {
    if (this.touchModePref === 'on') return true;
    if (this.touchModePref === 'off') return false;
    return isTouchQueryForced() || detectTouchHardware() || this.detectedRuntimeTouch;
  }

  private syncEffectiveTouchMode(notify: boolean): void {
    const next = this.computeEffectiveTouchMode();
    const changed = next !== this.effectiveTouchMode;
    this.effectiveTouchMode = next;

    this.root.classList.toggle('mc-touch-mode', next);
    this.lobby.setTouchMode(next);
    this.hud.setTouchMode(next);
    this.scoreboard.setTouchMode(next);
    this.touchControls.setTouchMode(next);
    this.syncTouchOverlayBlocked();

    if (notify && changed) {
      this.callbacks.onTouchModeChange?.(next);
    }
  }

  private syncTouchOverlayBlocked(): void {
    const blocked =
      this.lobby.isVisible() ||
      this.scoreboard.isPauseMenuOpen() ||
      this.scoreboard.isMatchEndOpen() ||
      this.hud.isChatInputOpen() ||
      this.hud.isBuyMenuOpen() ||
      this.touchEditor.isOpen();
    this.touchControls.setOverlayBlocked(blocked);
    this.callbacks.onOverlayStateChange?.();
  }

  private applyLoadout(nextLoadout: Loadout, emitCallback: boolean): void {
    this.loadout = { ...nextLoadout };
    saveStoredLoadout(this.loadout);
    this.lobby.setLoadout(this.loadout);
    this.hud.setLoadout(this.loadout);
    this.scoreboard.setLoadout(this.loadout);
    if (emitCallback) {
      this.callbacks.onSelectLoadout?.({ ...this.loadout });
    }
  }
}
