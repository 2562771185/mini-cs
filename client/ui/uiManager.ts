import type { Vec3 } from '../../shared/maps';
import type {
  Loadout,
  RoomDetail,
  RoomSummary,
  ServerInfoResponse,
  Team,
} from '../../shared/protocol';
import { HudView } from './hud';
import type { ChatDisplayMessage, HudUpdateState, KillFeedEntry } from './hud';
import { LobbyView, loadStoredLoadout, saveStoredLoadout } from './lobby';
import type { CreateRoomParams, JoinRoomParams } from './lobby';
import { ScoreboardMenuView } from './scoreboard';
import type { MatchEndInfo, UISettings } from './scoreboard';

export type {
  ChatDisplayMessage,
  CreateRoomParams,
  HudUpdateState,
  JoinRoomParams,
  KillFeedEntry,
  MatchEndInfo,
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
}

export class UIManager {
  private readonly root: HTMLDivElement;
  private readonly viewportEl: HTMLDivElement;
  private readonly toastStackEl: HTMLDivElement;
  private readonly lobby: LobbyView;
  private readonly hud: HudView;
  private readonly scoreboard: ScoreboardMenuView;

  private callbacks: UICallbacks;
  private loadout: Loadout;
  private toastTimers: Set<number> = new Set();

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
    });
    this.hud.setLoadout(this.loadout);

    this.scoreboard = new ScoreboardMenuView(
      this.root,
      {
        onResumeGame: () => {
          this.hud.setPauseMenuOpen(false);
          this.callbacks.onRequestPointerLock?.();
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
          this.callbacks.onLeaveRoom?.();
        },
        onSensitivityChange: (sens) => this.callbacks.onSensitivityChange?.(sens),
        onVolumeChange: (vol) => this.callbacks.onVolumeChange?.(vol),
        onMuteChange: (muted) => this.callbacks.onMuteChange?.(muted),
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
      },
      this.loadout,
    );

    this.root.appendChild(this.toastStackEl);
    container.appendChild(this.root);

    this.scoreboard.setLanUrlHint(this.lobby.getPrimaryLanUrl());
    this.showLobby();
  }

  public setCallbacks(callbacks: UICallbacks): void {
    this.callbacks = { ...callbacks };
  }

  public getViewportElement(): HTMLElement {
    return this.viewportEl;
  }

  public showLobby(): void {
    this.scoreboard.hideAll();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(false);
    this.hud.hide();
    this.hud.clearChat();
    this.lobby.show();
  }

  public showGame(): void {
    this.lobby.hide();
    this.scoreboard.hideAll();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(false);
    this.hud.show();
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
    this.hud.closeChatInput();
    this.hud.setPauseMenuOpen(false);
    this.hud.setMatchEnded(true);
    this.scoreboard.showMatchEnd(info);
  }

  public hideMatchEnd(): void {
    this.scoreboard.hideMatchEnd();
    this.hud.setMatchEnded(false);
  }

  public resetMatchUI(): void {
    this.hideMatchEnd();
    this.hud.resetMatchEffects();
    this.scoreboard.resetMatchStats();
  }

  public pushChat(msg: ChatDisplayMessage): void {
    this.hud.pushChat(msg);
  }

  public openChatInput(): void {
    if (this.lobby.isVisible() || this.scoreboard.isPauseMenuOpen() || this.scoreboard.isMatchEndOpen()) {
      return;
    }
    this.hud.openChatInput();
  }

  public closeChatInput(): void {
    this.hud.closeChatInput();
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
  }

  public openPauseMenu(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.hud.closeChatInput();
    this.scoreboard.setScoreboardVisible(false);
    this.scoreboard.openPauseMenu();
    this.hud.setPauseMenuOpen(true);
  }

  public openLoadoutMenu(): void {
    if (this.lobby.isVisible() || this.scoreboard.isMatchEndOpen()) return;
    this.hud.closeChatInput();
    this.scoreboard.setScoreboardVisible(false);
    this.scoreboard.openLoadoutMenu();
    this.hud.setPauseMenuOpen(true);
  }

  public closePauseMenu(): void {
    this.scoreboard.closePauseMenu();
    this.hud.setPauseMenuOpen(false);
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
    for (const timer of this.toastTimers) {
      window.clearTimeout(timer);
    }
    this.toastTimers.clear();
    this.lobby.dispose();
    this.hud.dispose();
    this.scoreboard.dispose();
    this.root.remove();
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
