import type { Vec3 } from '../../shared/maps';
import type {
  Loadout,
  RoomDetail,
  RoomSummary,
  ServerInfoResponse,
  Team,
} from '../../shared/protocol';
import { WEAPONS } from '../../shared/weapons';
import type { WeaponSlot } from '../../shared/weapons';
import { HudView } from './hud';
import type { ChatDisplayMessage, HudUpdateState, KillFeedEntry } from './hud';
import { LobbyView, loadStoredLoadout, saveStoredLoadout } from './lobby';
import type { CreateRoomParams, JoinRoomParams } from './lobby';
import { ScoreboardMenuView } from './scoreboard';
import type { MatchEndInfo, TouchModePreference, UISettings } from './scoreboard';
import { TouchControlsOverlay } from './touchControls';
import { BuyMenuView } from './buyMenu';
import { DebugPanelView } from './debugPanel';
import type { BuyItemId, WeaponDebugOverride } from '../../shared/config';
import type { WeaponId } from '../../shared/weapons';

export type {
  ChatDisplayMessage,
  CreateRoomParams,
  HudUpdateState,
  JoinRoomParams,
  KillFeedEntry,
  MatchEndInfo,
  TouchModePreference,
  UISettings,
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
  onBuy?: (item: BuyItemId) => void;
  onDebugApply?: (weaponId: WeaponId, patch: WeaponDebugOverride) => void;
  onTouchInteractChange?: (active: boolean) => void;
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
  private readonly touchControls: TouchControlsOverlay;
  private readonly buyMenu: BuyMenuView;
  private readonly debugPanel: DebugPanelView;

  private callbacks: UICallbacks;
  private loadout: Loadout;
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
    });
    this.hud.setLoadout(this.loadout);

    this.touchControls = new TouchControlsOverlay(this.root, {
      onMove: (forward, right, walk) => this.callbacks.onTouchMove?.(forward, right, walk),
      onLookDelta: (dx, dy) => this.callbacks.onTouchLook?.(dx, dy),
      onFireChange: (firing) => this.callbacks.onTouchFireChange?.(firing),
      onJumpChange: (jumping) => this.callbacks.onTouchJumpChange?.(jumping),
      onCrouchToggle: () => this.callbacks.onTouchCrouchToggle?.(),
      onReload: () => this.callbacks.onTouchReload?.(),
      onScopeToggle: () => this.callbacks.onTouchScopeToggle?.(),
      onOpenMenu: () => this.openPauseMenu(),
      onToggleScoreboard: (visible) => this.setScoreboardVisible(visible),
      onOpenChat: () => this.openChatInput(),
      onInteractChange: (active) => this.callbacks.onTouchInteractChange?.(active),
    });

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
        onSelectLoadout: (nextLoadout) => {
          this.applyLoadout(nextLoadout, true);
        },
        onSelectTeam: (team) => {
          this.callbacks.onSelectTeam?.(team);
        },
        onLeaveRoom: () => {
          this.hud.setPauseMenuOpen(false);
          this.hud.setMatchEnded(false);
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
        onCloseScoreboard: () => {
          this.touchControls.setScoreboardActive(false);
          this.syncTouchOverlayBlocked();
        },
        onRestartMatch: () => this.callbacks.onRestartMatch?.(),
        onAppearanceChange: (settings) => this.hud.applyAppearance(settings),
      },
      this.loadout,
    );
    this.hud.applyAppearance(this.scoreboard.getSettings());

    this.buyMenu = new BuyMenuView(this.root, {
      onBuy: (item) => this.callbacks.onBuy?.(item),
      onClose: () => {
        this.closeBuyMenu();
        this.callbacks.onRequestPointerLock?.();
      },
    });

    this.debugPanel = new DebugPanelView(this.root, {
      onApply: (weaponId, patch) => this.callbacks.onDebugApply?.(weaponId, patch),
      onClose: () => {
        this.debugPanel.hide();
        this.syncTouchOverlayBlocked();
        this.callbacks.onRequestPointerLock?.();
      },
    });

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
      },
      this.loadout,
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
    this.buyMenu.hide();
    this.debugPanel.hide();
    this.touchControls.resetInputs();
    this.touchControls.setInGame(false);
    this.scoreboard.hideAll();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(false);
    this.hud.hide();
    this.hud.clearChat();
    this.lobby.show();
  }

  public showGame(): void {
    this.buyMenu.hide();
    this.debugPanel.hide();
    this.lobby.hide();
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

  public updateRooms(rooms: RoomSummary[]): void {
    this.lobby.updateRooms(rooms);
  }

  public setLocalPlayerId(id: string | null): void {
    this.hud.setLocalPlayerId(id);
    this.scoreboard.setLocalPlayerId(id);
  }

  public setRoomDetail(room: RoomDetail | null, selfId?: string): void {
    if (selfId) {
      this.hud.setLocalPlayerId(selfId);
    }
    this.hud.setMap(room ? room.mapId : null);
    this.scoreboard.setRoomDetail(room, selfId);
  }

  public updateHud(state: HudUpdateState): void {
    if (state.loadout) {
      this.loadout = { ...state.loadout };
    }
    this.hud.update({
      ...state,
      loadout: state.loadout ?? this.loadout,
    });
    this.scoreboard.updateLiveState(state.match, state.players, state.pingMs);

    const lp = state.localPlayer;
    if (lp) {
      this.touchControls.setAlive(lp.alive);
      const wep = WEAPONS[lp.weaponId];
      this.touchControls.setWeaponScopeState(Boolean(wep?.canScope), lp.alive && lp.scoped);
      this.buyMenu.update(lp.money ?? 0, lp.team, state.match?.bomb ?? null, lp);
    } else {
      this.touchControls.setAlive(false);
      this.buyMenu.update(0, 'ct', state.match?.bomb ?? null, null);
    }
  }

  public openBuyMenu(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.touchControls.resetInputs();
    this.hud.closeChatInput();
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.buyMenu.show();
    this.syncTouchOverlayBlocked();
  }

  public closeBuyMenu(): void {
    this.buyMenu.hide();
    this.syncTouchOverlayBlocked();
  }

  public isBuyMenuOpen(): boolean {
    return this.buyMenu.isOpen();
  }

  public toggleDebugPanel(): void {
    if (this.debugPanel.isOpen()) {
      this.debugPanel.hide();
    } else {
      this.touchControls.resetInputs();
      this.hud.closeChatInput();
      this.debugPanel.show();
    }
    this.syncTouchOverlayBlocked();
  }

  public closeDebugPanel(): void {
    this.debugPanel.hide();
    this.syncTouchOverlayBlocked();
  }

  public isDebugPanelOpen(): boolean {
    return this.debugPanel.isOpen();
  }

  public setDebugMode(mode: 'tdm' | 'ffa' | 'bomb'): void {
    this.debugPanel.setMode(mode);
  }

  public setSpectateBadge(text: string | null): void {
    this.hud.setSpectateBadge(text);
  }

  public applyAppearance(settings: UISettings): void {
    this.hud.applyAppearance(settings);
  }

  public pushKill(kill: KillFeedEntry): void {
    this.hud.pushKill(kill);
    if (kill.headshot) {
      this.scoreboard.recordHeadshot(kill.killerId);
    }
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

  public showMatchEnd(info: MatchEndInfo): void {
    this.touchControls.resetInputs();
    this.hud.closeChatInput();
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
    this.buyMenu.hide();
    this.hideMatchEnd();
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
      this.scoreboard.isMatchEndOpen()
    ) {
      return;
    }
    this.touchControls.resetInputs();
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

  public setPointerLocked(locked: boolean): void {
    this.hud.setPointerLocked(locked);
  }

  public setScoreboardVisible(visible: boolean): void {
    if (visible && (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen())) {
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
    this.hud.closeChatInput();
    this.scoreboard.setScoreboardVisible(false);
    this.touchControls.setScoreboardActive(false);
    this.scoreboard.openPauseMenu();
    this.hud.setPauseMenuOpen(true);
    this.syncTouchOverlayBlocked();
  }

  public openLoadoutMenu(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.touchControls.resetInputs();
    this.hud.closeChatInput();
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
    this.touchControls.dispose();
    this.buyMenu.dispose();
    this.debugPanel.dispose();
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
      this.buyMenu.isOpen() ||
      this.debugPanel.isOpen();
    this.touchControls.setOverlayBlocked(blocked);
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
