import {
  BASE_SPEED,
  BOMB_FUSE_TIME_SEC,
  WEAPONS,
  getEyePosition,
  getMap,
  getRightHorizontal,
  getSprayStepDelta,
  isInBuyZone,
  isSlotAllowedByPreset,
  type GameEvent,
  type MapDef,
  type MapId,
  type MatchState,
  type PlayerSnapshot,
  type RoomDetail,
  type ServerMessage,
  type Vec3,
  type WeaponId,
  type WeaponSlot,
} from '../shared/index';
import { AudioManager } from './audio';
import { ControlsManager } from './controls';
import { SceneManager, type ShotHitType } from './engine/sceneManager';
import { GyroAimController } from './gyro';
import { NetClient, lerpAngle, type InterpolatedPlayerState } from './net';
import { UIManager, type HudUpdateState } from './ui/uiManager';

const FIXED_SIM_DT = 1 / 60;
const MAX_SIM_STEPS_PER_FRAME = 4;
const SPAWN_PROTECTION_UI_MS = 1500;
const FOOTSTEP_DISTANCE_M = 2.15;
const DRY_FIRE_COOLDOWN_MS = 260;
const SPRAY_RESET_MS = 420;
const KILLCAM_DURATION_MS = 1400;

function distance3D(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

class MiniCSApp {
  private readonly ui: UIManager;
  private readonly scene: SceneManager;
  private readonly audio: AudioManager;
  private readonly controls: ControlsManager;
  private readonly gyro: GyroAimController;
  private readonly net: NetClient;

  private selfId: string | null = null;
  private currentRoom: RoomDetail | null = null;
  private currentMap: MapDef | null = null;
  private loadedMapId: MapId | null = null;
  private latestSnapshot: Extract<ServerMessage, { type: 'snapshot' }> | null = null;
  private latestMatch: MatchState | null = null;

  private simAccumulator = 0;
  private lastFrameMs = 0;
  private rafId: number | null = null;
  private infoRefreshTimer: number | null = null;
  private pendingFlashPopTimer: number | null = null;

  private prevAlive = false;
  private wasReloading = false;
  private reloadWeaponId: WeaponId | null = null;
  private reloadEndMs = 0;
  private reloadDurationMs = 0;
  private wasPlanting = false;
  private wasDefusing = false;
  private spawnProtectUntilMs = 0;
  private footstepDistAccum = 0;
  private recoilBloom = 0;
  private sprayShotIndex = 0;
  private lastShotTimeMs = 0;
  private lastDryFireMs = 0;
  private lastLocalInspectMs = 0;
  private nextC4BeepMs = 0;

  // Reusable per-frame scratch buffers to avoid hot-path allocations
  private readonly scratchLocalPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchCamPos: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly scratchListenerEye: Vec3 = { x: 0, y: 1.58, z: 0 };
  private readonly scratchBombPos: Vec3 = { x: 0, y: 0, z: 0 };
  private hudLocalPlayerBuf: PlayerSnapshot | null = null;
  private readonly radarPlayersPool: PlayerSnapshot[] = [];
  private readonly radarPlayersBuf: PlayerSnapshot[] = [];
  private readonly remotePlayerLookup = new Map<string, InterpolatedPlayerState>();
  private readonly hudUpdateStateBuf: HudUpdateState = {
    match: null,
    localPlayer: null,
    players: this.radarPlayersBuf,
    bomb: null,
    smokes: [],
    localPos: this.scratchCamPos,
    localYaw: 0,
    spread: 0,
    spawnProtected: false,
    pingMs: 0,
    dt: 0,
  };

  // Killcam state after local death
  private killcamUntilMs = 0;
  private killcamAttackerPos: Vec3 | null = null;
  private killcamYaw = 0;
  private killcamPitch = 0;

  private suppressAutoPauseOnUnlock = false;
  private matchEndedShown = false;
  private disposed = false;

  private readonly onFirstGesture = (): void => {
    this.audio.unlock();
  };

  private readonly onViewportClick = (): void => {
    this.audio.unlock();
    if (this.isLocallySpectating()) return;
    this.tryLockPointer();
  };

  private readonly onBeforeUnload = (): void => {
    this.dispose();
  };

  constructor(rootContainer: HTMLElement) {
    this.audio = new AudioManager();
    this.ui = new UIManager(rootContainer);
    const viewportEl = this.ui.getViewportElement();

    this.scene = new SceneManager(viewportEl);
    this.controls = new ControlsManager(viewportEl);
    this.net = new NetClient();

    // Sync persisted UI settings & touch mode to controls, gyro & audio
    const initialSettings = this.ui.getSettings();
    this.controls.setSensitivity(initialSettings.sensitivity);
    this.controls.setTouchMode(this.ui.isTouchMode());
    this.ui.setTouchCrouchState(this.controls.isTouchCrouched());
    this.audio.setMasterVolume(initialSettings.masterVolume);
    this.audio.setMuted(initialSettings.muted);

    this.gyro = new GyroAimController(
      (dx, dy) => {
        if (
          !this.currentRoom ||
          !this.controls.isTouchMode() ||
          this.ui.isAnyOverlayOpen() ||
          this.latestMatch?.phase !== 'playing'
        ) {
          return;
        }
        const localSnap = this.getLocalSnapshot();
        if (!localSnap?.alive) return;
        this.controls.addTouchLook(dx, dy);
      },
      { sensitivity: initialSettings.gyroSensitivity },
    );
    if (initialSettings.gyroEnabled && this.gyro.isSupported()) {
      void this.gyro.enable();
    }

    this.bindUICallbacks();
    this.bindControlsCallbacks();
    this.bindNetCallbacks();

    viewportEl.addEventListener('click', this.onViewportClick);
    window.addEventListener('pointerdown', this.onFirstGesture, { passive: true });
    window.addEventListener('touchstart', this.onFirstGesture, { passive: true });
    window.addEventListener('keydown', this.onFirstGesture, { passive: true });
    window.addEventListener('beforeunload', this.onBeforeUnload);

    this.ui.setConnected(false, '连接中...');
    this.refreshServerInfo();
    this.refreshStats();
    this.infoRefreshTimer = window.setInterval(() => {
      if (!this.currentRoom) {
        this.refreshServerInfo();
      }
    }, 15000);

    this.net.connect();
    this.startLoop();
  }

  private bindUICallbacks(): void {
    this.ui.setCallbacks({
      onNicknameChange: (name) => {
        if (this.net.isConnected()) {
          this.net.setName(name);
        }
      },
      onRefreshRooms: () => {
        this.net.listRooms();
        this.refreshServerInfo();
      },
      onRefreshStats: () => {
        this.refreshStats();
      },
      onCreateRoom: (params) => {
        this.audio.unlock();
        if (!this.net.isConnected()) {
          this.ui.showToast('尚未连接到服务器，请稍候重试', 'warning');
          return;
        }
        this.net.createRoom(params);
      },
      onJoinRoom: (params) => {
        this.audio.unlock();
        if (!this.net.isConnected()) {
          this.ui.showToast('尚未连接到服务器，请稍候重试', 'warning');
          return;
        }
        this.net.joinRoom(params.roomId, params.playerName, params.team);
      },
      onLeaveRoom: () => {
        this.suppressAutoPauseOnUnlock = true;
        this.controls.exitPointerLock();
        this.net.leaveRoom();
        this.exitRoomToLobby();
      },
      onSelectLoadout: (loadout) => {
        if (
          this.currentRoom &&
          this.currentRoom.mode !== 'defuse' &&
          this.currentRoom.mode !== 'gungame' &&
          this.net.isConnected()
        ) {
          this.net.selectLoadout(loadout);
          this.ui.showToast('装备配置已更新（保护期内或下次复活生效）', 'info', 2000);
        }
      },
      onBuyItem: (item) => {
        this.audio.unlock();
        if (this.currentRoom && this.net.isConnected()) {
          this.net.buyItem(item);
          this.audio.playBuy();
        }
      },
      onSelectTeam: (team) => {
        if (this.currentRoom && this.net.isConnected()) {
          this.clearKillcam();
          this.sprayShotIndex = 0;
          this.recoilBloom = 0;
          this.controls.resetTouchInputs();
          this.ui.resetTouchInputs();
          if (team === 'spec') {
            this.controls.setSpectating(true);
            if (this.ui.isRadioMenuOpen()) {
              this.ui.closeRadioMenu();
              this.controls.setRadioMenuOpen(false);
            }
            if (this.controls.isPointerLocked()) {
              this.suppressAutoPauseOnUnlock = true;
              this.controls.exitPointerLock();
            }
          }
          this.net.selectTeam(team);
          this.ui.closePauseMenu();
          this.syncOverlayState();
        }
      },
      onKickPlayer: (targetId) => {
        if (this.currentRoom && this.net.isConnected()) {
          this.net.kickPlayer(targetId);
        }
      },
      onUpdateRoomSettings: (settings) => {
        if (this.currentRoom && this.net.isConnected()) {
          this.net.updateRoomSettings(settings);
          this.ui.closePauseMenu();
          this.syncOverlayState();
          this.ui.showToast('房间设置已更新', 'info', 2000);
        }
      },
      onSendRadio: (code) => {
        this.audio.unlock();
        if (this.currentRoom && this.net.isConnected()) {
          this.net.sendRadio(code);
        }
        this.controls.setRadioMenuOpen(this.ui.isRadioMenuOpen());
      },
      onSpectateTarget: (target) => {
        this.clearKillcam();
        if (this.currentRoom && this.net.isConnected()) {
          this.net.spectateTarget(target);
        }
      },
      onSendChat: (text) => {
        const trimmed = text.trim();
        if (trimmed && this.currentRoom && this.net.isConnected()) {
          this.net.sendChat(trimmed);
        }
        this.syncOverlayState();
      },
      onOverlayStateChange: () => {
        this.syncOverlayState();
      },
      onRequestPointerLock: () => {
        this.audio.unlock();
        this.tryLockPointer();
      },
      onSensitivityChange: (sens) => {
        this.controls.setSensitivity(sens);
      },
      onVolumeChange: (vol) => {
        this.audio.setMasterVolume(vol);
      },
      onMuteChange: (muted) => {
        this.audio.setMuted(muted);
      },
      onGyroChange: (enabled, sensitivity) => {
        this.gyro.setSensitivity(sensitivity);
        if (enabled) {
          if (!this.gyro.isEnabled()) {
            void this.gyro.enable().then((ok) => {
              if (!ok && !this.disposed) {
                this.ui.showToast('当前设备不支持陀螺仪或未授予传感器权限', 'warning', 2800);
              }
            });
          }
        } else if (this.gyro.isEnabled()) {
          this.gyro.disable();
        }
      },
      onRestartMatch: () => {
        if (this.currentRoom && this.net.isConnected()) {
          this.net.restartMatch();
        }
      },
      onTouchModeChange: (enabled) => {
        if (enabled && this.controls.isPointerLocked()) {
          this.suppressAutoPauseOnUnlock = true;
        }
        this.controls.setTouchMode(enabled);
        if (!enabled) {
          this.ui.setTouchCrouchState(false);
        }
        this.syncOverlayState();
      },
      onTouchMove: (forward, right, walk) => {
        this.controls.setTouchMove(forward, right, walk);
      },
      onTouchLook: (dx, dy) => {
        this.controls.addTouchLook(dx, dy);
      },
      onTouchFireChange: (firing) => {
        if (firing) this.audio.unlock();
        this.controls.setTouchFire(firing);
      },
      onTouchJumpChange: (jumping) => {
        if (jumping) this.audio.unlock();
        this.controls.setTouchJump(jumping);
      },
      onTouchCrouchToggle: () => {
        this.audio.unlock();
        const crouched = this.controls.toggleTouchCrouch();
        this.ui.setTouchCrouchState(crouched);
      },
      onTouchReload: () => {
        this.audio.unlock();
        this.controls.triggerTouchReload();
      },
      onTouchScopeToggle: () => {
        this.audio.unlock();
        this.controls.toggleTouchScope();
      },
      onTouchUseChange: (using) => {
        if (using) this.audio.unlock();
        this.controls.setTouchUse(using);
      },
      onTouchInspect: () => {
        this.audio.unlock();
        this.controls.triggerTouchInspect();
      },
      onSelectSlot: (slot) => {
        this.audio.unlock();
        this.sprayShotIndex = 0;
        this.controls.triggerTouchSlot(slot);
      },
    });
  }

  private bindControlsCallbacks(): void {
    this.controls.setCallbacks({
      onPointerLockChange: (locked) => {
        this.ui.setPointerLocked(locked);
        if (locked) {
          this.audio.unlock();
          if (this.ui.isPauseMenuOpen()) {
            this.ui.closePauseMenu();
          }
          if (this.ui.isBuyMenuOpen()) {
            this.ui.closeBuyMenu();
          }
          if (this.ui.isChatInputOpen()) {
            this.ui.closeChatInput();
          }
          this.suppressAutoPauseOnUnlock = false;
        } else {
          if (this.ui.isRadioMenuOpen()) {
            this.suppressAutoPauseOnUnlock = false;
            this.ui.closeRadioMenu();
            this.controls.setRadioMenuOpen(false);
            this.syncOverlayState();
            return;
          }
          const shouldOpenPause =
            !this.suppressAutoPauseOnUnlock &&
            !this.controls.isTouchMode() &&
            this.currentRoom !== null &&
            !this.ui.isAnyOverlayOpen() &&
            this.latestMatch?.phase !== 'ended';
          this.suppressAutoPauseOnUnlock = false;
          if (shouldOpenPause) {
            this.ui.openPauseMenu();
          }
        }
        this.syncOverlayState();
      },
      onScoreboardToggle: (visible) => {
        this.ui.setScoreboardVisible(visible);
      },
      onToggleLoadout: () => {
        if (
          !this.currentRoom ||
          this.latestMatch?.phase === 'ended' ||
          this.ui.isTouchLayoutEditorOpen() ||
          this.ui.isChatInputOpen()
        ) {
          return false;
        }
        const localSnap = this.getLocalSnapshot();

        if (this.currentRoom.mode === 'defuse') {
          if (this.ui.isBuyMenuOpen()) {
            this.ui.closeBuyMenu();
            this.syncOverlayState();
            return false;
          }
          if (!localSnap || localSnap.team === 'spec' || !localSnap.alive) {
            this.ui.showToast('存活状态下才可打开购买商店', 'warning', 2000);
            return false;
          }
          if ((this.latestMatch?.buyTimeRemainingSec ?? 0) <= 0) {
            this.ui.showToast('本回合购买期已结束', 'warning', 2000);
            return false;
          }
          if (this.currentMap && (localSnap.team === 'ct' || localSnap.team === 't')) {
            const pos = this.net.predictor.isInitialized()
              ? this.net.predictor.getState()
              : localSnap;
            if (!isInBuyZone(this.currentMap, localSnap.team, pos)) {
              this.ui.showToast('请在出生点购买区内购买', 'warning', 2000);
              return false;
            }
          }
          if (this.ui.isPauseMenuOpen()) {
            this.ui.closePauseMenu();
          }
          if (this.ui.isRadioMenuOpen()) {
            this.ui.closeRadioMenu();
            this.controls.setRadioMenuOpen(false);
          }
          this.suppressAutoPauseOnUnlock = true;
          this.ui.openBuyMenu();
          this.syncOverlayState();
          return true;
        }

        if (this.ui.isPauseMenuOpen()) {
          this.ui.closePauseMenu();
          this.syncOverlayState();
          return false;
        }
        if (this.ui.isRadioMenuOpen()) {
          this.ui.closeRadioMenu();
          this.controls.setRadioMenuOpen(false);
        }
        this.suppressAutoPauseOnUnlock = true;
        this.ui.openLoadoutMenu();
        this.syncOverlayState();
        return true;
      },
      onOpenChat: () => {
        if (!this.currentRoom || this.latestMatch?.phase === 'ended') return;
        if (this.ui.isRadioMenuOpen()) {
          this.ui.closeRadioMenu();
          this.controls.setRadioMenuOpen(false);
        }
        this.suppressAutoPauseOnUnlock = true;
        this.ui.openChatInput();
        this.syncOverlayState();
      },
      onRadioToggle: () => {
        if (
          !this.currentRoom ||
          this.latestMatch?.phase === 'ended' ||
          this.isLocallySpectating()
        ) {
          return;
        }
        this.ui.toggleRadioMenu();
        this.controls.setRadioMenuOpen(this.ui.isRadioMenuOpen());
      },
      onRadioShortcut: (index) => {
        this.ui.selectRadioByIndex(index);
        this.controls.setRadioMenuOpen(this.ui.isRadioMenuOpen());
      },
      onSpectateStep: (dir) => {
        this.clearKillcam();
        if (this.currentRoom && this.net.isConnected()) {
          this.net.spectateTarget(dir);
        }
      },
      onInspectTriggered: () => {
        this.lastLocalInspectMs = performance.now();
        this.scene.triggerInspect();
      },
      onSlotSelected: () => {
        this.sprayShotIndex = 0;
      },
      onEscape: () => {
        if (this.ui.isTouchLayoutEditorOpen()) {
          this.ui.closeTouchLayoutEditor();
          this.syncOverlayState();
          return;
        }
        if (this.ui.isChatInputOpen()) {
          this.ui.closeChatInput();
          this.syncOverlayState();
          return;
        }
        if (this.ui.isBuyMenuOpen()) {
          this.ui.closeBuyMenu();
          this.syncOverlayState();
          return;
        }
        if (this.ui.isRadioMenuOpen()) {
          this.ui.closeRadioMenu();
          this.controls.setRadioMenuOpen(false);
          return;
        }
        if (this.ui.isPauseMenuOpen()) {
          this.ui.closePauseMenu();
          this.syncOverlayState();
          return;
        }
        if (this.currentRoom && this.latestMatch?.phase !== 'ended') {
          this.ui.openPauseMenu();
          this.syncOverlayState();
        }
      },
      onScopeChange: () => {
        this.audio.playScopeToggle();
      },
      onTouchCrouchChange: (crouched) => {
        this.ui.setTouchCrouchState(crouched);
      },
    });
  }

  private bindNetCallbacks(): void {
    this.net.setCallbacks({
      onConnect: () => {
        this.ui.setConnected(true, '已连接');
        const nickname = this.ui.getNickname();
        if (nickname) {
          this.net.setName(nickname);
        }
        this.net.listRooms();
        this.refreshServerInfo();
        this.refreshStats();
      },
      onDisconnect: () => {
        this.ui.setConnected(false, '连接断开，正在重连...');
        if (this.currentRoom) {
          this.exitRoomToLobby();
          this.ui.showToast('与服务器断开连接，已返回大厅', 'warning', 3200);
        }
      },
      onWelcome: (clientId) => {
        this.selfId = clientId;
        this.ui.setLocalPlayerId(clientId);
      },
      onError: (code, message) => {
        this.ui.showToast(message || `操作失败 (${code})`, 'error', 3200);
      },
      onRoomList: (rooms) => {
        this.ui.updateRooms(rooms);
      },
      onRoomJoined: (room, selfId) => {
        this.enterRoom(room, selfId);
      },
      onRoomUpdated: (room) => {
        const modeChanged = this.currentRoom !== null && this.currentRoom.mode !== room.mode;
        this.currentRoom = room;
        this.ensureMapLoaded(room.mapId, true);
        if (modeChanged && room.mode !== 'defuse' && this.ui.isBuyMenuOpen()) {
          this.ui.closeBuyMenu();
        }
        this.ui.setRoomDetail(room, this.selfId ?? undefined);
        this.syncOverlayState();
      },
      onRoomLeft: () => {
        this.exitRoomToLobby();
      },
      onMatchState: (match) => {
        this.latestMatch = match;
        this.ensureMapLoaded(match.mapId, true);
        if (match.phase === 'ended') {
          this.showMatchEndOverlay(match);
        } else if (match.phase === 'playing' && this.matchEndedShown) {
          this.matchEndedShown = false;
          this.ui.hideMatchEnd();
          this.syncOverlayState();
        }
      },
      onSnapshot: (msg) => {
        this.handleSnapshot(msg);
      },
      onGameEvent: (event) => {
        this.handleGameEvent(event);
      },
      onChat: (msg) => {
        this.ui.pushChat(msg);
      },
    });
  }

  private async refreshServerInfo(): Promise<void> {
    try {
      const info = await this.net.fetchServerInfo();
      if (!this.disposed) {
        this.ui.updateServerInfo(info);
      }
    } catch {
      // Ignore transient info fetch errors during server startup/reconnect
    }
  }

  private async refreshStats(): Promise<void> {
    try {
      const stats = await this.net.fetchStats(50);
      if (!this.disposed) {
        this.ui.updateStats(stats);
      }
    } catch {
      // Ignore transient stats fetch errors
    }
  }

  private resetReloadClock(): void {
    this.wasReloading = false;
    this.reloadWeaponId = null;
    this.reloadEndMs = 0;
    this.reloadDurationMs = 0;
  }

  private preloadCommonWeapons(): void {
    const loadout = this.ui.getLoadout();
    this.scene.preloadWeapons([loadout.primary, loadout.secondary, 'knife']);
  }

  private ensureMapLoaded(mapId: MapId, clearOnSwitch = false): void {
    if (this.loadedMapId === mapId && this.currentMap) return;
    if (clearOnSwitch && this.loadedMapId !== null) {
      this.scene.clearMatchEntities();
      this.net.predictor.clear();
      this.net.interpolator.clear();
      this.controls.resetTouchInputs();
      this.ui.resetMatchUI();
      this.clearKillcam();
      this.resetReloadClock();
      this.sprayShotIndex = 0;
      this.recoilBloom = 0;
      this.nextC4BeepMs = 0;
    }
    const map = getMap(mapId);
    this.currentMap = map;
    this.loadedMapId = mapId;
    this.scene.loadMap(map);
    this.preloadCommonWeapons();
  }

  private enterRoom(room: RoomDetail, selfId: string): void {
    this.selfId = selfId;
    this.currentRoom = room;
    this.latestSnapshot = null;
    this.latestMatch = null;
    this.prevAlive = false;
    this.resetReloadClock();
    this.wasPlanting = false;
    this.wasDefusing = false;
    this.recoilBloom = 0;
    this.sprayShotIndex = 0;
    this.footstepDistAccum = 0;
    this.nextC4BeepMs = 0;
    this.spawnProtectUntilMs = performance.now() + SPAWN_PROTECTION_UI_MS;
    this.matchEndedShown = false;
    this.clearKillcam();
    this.clearPendingFlashPop();

    this.ensureMapLoaded(room.mapId, false);
    this.preloadCommonWeapons();
    this.scene.clearMatchEntities();
    this.net.predictor.clear();
    this.net.interpolator.clear();

    this.controls.resetSequence();
    this.controls.setAvailableSlots([1, 2, 3, 4, 5, 6]);
    this.controls.setScoped(false);
    this.controls.setSpectating(false);
    this.controls.setRadioMenuOpen(false);
    this.controls.resetTouchInputs();
    this.controls.setTouchMode(this.ui.isTouchMode());
    this.controls.setGameplayActive(true);
    this.controls.setUiOverlayOpen(false);
    this.gyro.resetAnchor();

    this.ui.resetMatchUI();
    this.ui.setTouchCrouchState(false);
    this.ui.setRoomDetail(room, selfId);
    this.ui.showGame();
    this.ui.setPointerLocked(this.controls.isPointerLocked());

    // Push lobby-selected loadout on join only for modes that allow free loadout selection
    if (room.mode !== 'defuse' && room.mode !== 'gungame') {
      this.net.selectLoadout(this.ui.getLoadout());
    }
    const joinHint = this.ui.isTouchMode()
      ? `已进入「${room.name}」，横屏双指/多指触控已就绪`
      : `已进入「${room.name}」，点击画面锁定鼠标开战`;
    this.ui.showToast(joinHint, 'success', 2800);
  }

  private exitRoomToLobby(): void {
    this.clearPendingFlashPop();
    this.clearKillcam();
    this.resetReloadClock();
    this.currentRoom = null;
    this.latestSnapshot = null;
    this.latestMatch = null;
    this.prevAlive = false;
    this.wasPlanting = false;
    this.wasDefusing = false;
    this.recoilBloom = 0;
    this.sprayShotIndex = 0;
    this.footstepDistAccum = 0;
    this.spawnProtectUntilMs = 0;
    this.nextC4BeepMs = 0;
    this.matchEndedShown = false;
    this.radarPlayersBuf.length = 0;
    this.remotePlayerLookup.clear();

    this.net.predictor.clear();
    this.net.interpolator.clear();
    this.scene.clearMatchEntities();

    this.controls.setScoped(false);
    this.controls.setSpectating(false);
    this.controls.setRadioMenuOpen(false);
    this.controls.setAvailableSlots([1, 2, 3, 4, 5, 6]);
    this.controls.resetTouchInputs();
    this.controls.setGameplayActive(false);
    this.controls.setUiOverlayOpen(false);
    this.gyro.resetAnchor();

    this.ui.resetTouchInputs();
    this.ui.setTouchCrouchState(false);
    this.ui.setRoomDetail(null);
    this.ui.showLobby();

    if (this.net.isConnected()) {
      this.net.listRooms();
    }
    this.refreshServerInfo();
    this.refreshStats();
  }

  private syncOverlayState(): void {
    const overlayOpen =
      this.currentRoom === null ||
      this.ui.isAnyOverlayOpen() ||
      this.latestMatch?.phase === 'ended';
    this.controls.setUiOverlayOpen(overlayOpen);
    this.controls.setRadioMenuOpen(this.ui.isRadioMenuOpen());
  }

  private tryLockPointer(): void {
    if (this.controls.isTouchMode() || this.ui.isTouchMode()) return;
    if (!this.currentRoom || this.ui.isAnyOverlayOpen()) return;
    if (this.latestMatch?.phase === 'ended') return;
    if (this.isLocallySpectating()) return;
    this.syncOverlayState();
    this.controls.requestPointerLock();
  }

  private clearKillcam(): void {
    this.killcamUntilMs = 0;
    this.killcamAttackerPos = null;
  }

  private isLocallySpectating(): boolean {
    if (this.controls.isSpectating()) return true;
    const localSnap = this.getLocalSnapshot();
    if (!localSnap) return false;
    return (
      localSnap.team === 'spec' ||
      (!localSnap.alive && localSnap.spectatingTargetId !== null)
    );
  }

  private computeAvailableSlots(localSnap: PlayerSnapshot): WeaponSlot[] {
    const mode = this.latestMatch?.mode ?? this.currentRoom?.mode ?? 'tdm';
    if (mode === 'gungame') {
      return [localSnap.activeSlot];
    }

    const preset = this.latestMatch?.weaponPreset ?? this.currentRoom?.weaponPreset ?? 'all';
    const slots: WeaponSlot[] = [];

    if (mode === 'defuse') {
      if (localSnap.hasPrimary) slots.push(1);
      slots.push(2, 3);
      if (localSnap.hasHe) slots.push(4);
      if (localSnap.hasFlash) slots.push(5);
      if (localSnap.hasSmoke) slots.push(6);
      if (localSnap.hasC4) slots.push(7);
      return slots;
    }

    if (isSlotAllowedByPreset(preset, 1) && localSnap.hasPrimary) slots.push(1);
    if (isSlotAllowedByPreset(preset, 2)) slots.push(2);
    if (isSlotAllowedByPreset(preset, 3)) slots.push(3);
    if (isSlotAllowedByPreset(preset, 4) && localSnap.hasHe) slots.push(4);
    if (isSlotAllowedByPreset(preset, 5) && localSnap.hasFlash) slots.push(5);
    if (isSlotAllowedByPreset(preset, 6) && localSnap.hasSmoke) slots.push(6);
    return slots.length > 0 ? slots : [localSnap.activeSlot];
  }

  private getLocalSnapshot(): PlayerSnapshot | null {
    if (!this.latestSnapshot || !this.selfId) return null;
    return this.latestSnapshot.players.find((p) => p.id === this.selfId) ?? null;
  }

  private getLocalListenerEyePos(): Vec3 {
    const localSnap = this.getLocalSnapshot();
    if (this.net.predictor.isInitialized() && localSnap?.alive) {
      const simAlpha = clamp(this.simAccumulator / FIXED_SIM_DT, 0, 1);
      const pos = this.net.predictor.getInterpolatedPosition(simAlpha, this.scratchLocalPos);
      const eye = getEyePosition(pos, this.net.predictor.getStateRef().crouched);
      this.scratchListenerEye.x = eye.x;
      this.scratchListenerEye.y = eye.y;
      this.scratchListenerEye.z = eye.z;
      return this.scratchListenerEye;
    }
    if (localSnap?.spectatingTargetId) {
      const target = this.latestSnapshot?.players.find(
        (p) => p.id === localSnap.spectatingTargetId,
      );
      if (target) {
        const eye = getEyePosition(target, target.crouched);
        this.scratchListenerEye.x = eye.x;
        this.scratchListenerEye.y = eye.y;
        this.scratchListenerEye.z = eye.z;
        return this.scratchListenerEye;
      }
    }
    if (localSnap) {
      const eye = getEyePosition(localSnap, localSnap.crouched);
      this.scratchListenerEye.x = eye.x;
      this.scratchListenerEye.y = eye.y;
      this.scratchListenerEye.z = eye.z;
      return this.scratchListenerEye;
    }
    this.scratchListenerEye.x = 0;
    this.scratchListenerEye.y = 1.58;
    this.scratchListenerEye.z = 0;
    return this.scratchListenerEye;
  }

  private getLocalListenerYaw(): number {
    const localSnap = this.getLocalSnapshot();
    if (localSnap && (!localSnap.alive || localSnap.team === 'spec')) {
      if (this.killcamAttackerPos && performance.now() < this.killcamUntilMs) {
        return this.killcamYaw;
      }
      if (localSnap.spectatingTargetId) {
        const target = this.latestSnapshot?.players.find(
          (p) => p.id === localSnap.spectatingTargetId,
        );
        if (target) return target.yaw;
      }
    }
    return this.controls.getYaw();
  }

  /** Compute stereo pan in [-1, 1] (left negative, right positive) relative to listener yaw. */
  private computeStereoPan(sourcePos: Vec3, listenerPos?: Vec3, listenerYaw?: number): number {
    const pos = listenerPos ?? this.getLocalListenerEyePos();
    const dx = sourcePos.x - pos.x;
    const dz = sourcePos.z - pos.z;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 0.25) return 0;
    const yaw = listenerYaw ?? this.getLocalListenerYaw();
    const right = getRightHorizontal(yaw);
    const dot = (dx * right.x + dz * right.z) / horizDist;
    return clamp(dot, -1, 1);
  }

  private handleSnapshot(msg: Extract<ServerMessage, { type: 'snapshot' }>): void {
    if (!this.currentRoom) return;

    this.latestSnapshot = msg;
    this.latestMatch = msg.match;
    this.ensureMapLoaded(msg.match.mapId, true);

    if (msg.match.phase === 'ended' && !this.matchEndedShown) {
      this.showMatchEndOverlay(msg.match);
    } else if (msg.match.phase === 'playing' && this.matchEndedShown) {
      this.matchEndedShown = false;
      this.ui.hideMatchEnd();
      this.syncOverlayState();
    }

    // Close buy menu automatically once defuse buy phase ends
    if (
      this.ui.isBuyMenuOpen() &&
      (msg.match.mode !== 'defuse' || msg.match.buyTimeRemainingSec <= 0)
    ) {
      this.ui.closeBuyMenu();
      this.syncOverlayState();
    }

    // Play subtle C4 plant / defuse start cues on local action rising edges
    const bomb = msg.bomb;
    const isPlantingNow = Boolean(
      bomb && bomb.planterId === this.selfId && bomb.plantProgress > 0,
    );
    const isDefusingNow = Boolean(
      bomb && bomb.defuserId === this.selfId && bomb.defuseProgress > 0,
    );
    if (isPlantingNow && !this.wasPlanting) {
      this.audio.playC4PlantStart();
    }
    if (isDefusingNow && !this.wasDefusing) {
      this.audio.playC4DefuseStart();
    }
    this.wasPlanting = isPlantingNow;
    this.wasDefusing = isDefusingNow;

    const localSnap = this.getLocalSnapshot();
    if (!localSnap || !this.currentMap) return;

    const isSpectating =
      localSnap.team === 'spec' || (!localSnap.alive && localSnap.spectatingTargetId !== null);
    this.controls.setSpectating(isSpectating);
    if (isSpectating && this.ui.isRadioMenuOpen()) {
      this.ui.closeRadioMenu();
      this.controls.setRadioMenuOpen(false);
    }

    // Reset predictor and face spawn yaw on first spawn or death -> alive respawn
    if (!this.net.predictor.isInitialized() || (!this.prevAlive && localSnap.alive)) {
      this.net.predictor.reset(localSnap);
      this.controls.setLookAngles(localSnap.yaw, localSnap.pitch);
      this.controls.setScoped(false);
      this.controls.setTouchCrouch(false);
      this.recoilBloom = 0;
      this.sprayShotIndex = 0;
      this.clearKillcam();
      if (localSnap.alive && this.currentRoom.mode !== 'defuse') {
        this.spawnProtectUntilMs = performance.now() + SPAWN_PROTECTION_UI_MS;
      }
    } else if (localSnap.team !== 'spec') {
      this.net.predictor.reconcile(localSnap, this.currentMap);
    }

    // Local 60/120Hz smooth reload clock anchored on server rising edge with gentle >60ms drift correction
    if (localSnap.reloading) {
      const snapNowMs = performance.now();
      const serverEndMs = snapNowMs + localSnap.reloadRemainingSec * 1000;
      const isRisingOrWeaponChanged =
        !this.wasReloading || this.reloadWeaponId !== localSnap.weaponId;
      if (isRisingOrWeaponChanged) {
        this.sprayShotIndex = 0;
        this.reloadWeaponId = localSnap.weaponId;
        this.reloadDurationMs = Math.max(0.2, WEAPONS[localSnap.weaponId].reloadTimeSec) * 1000;
        this.reloadEndMs = serverEndMs;
        if (!this.wasReloading) {
          this.audio.playReload(localSnap.weaponId);
        }
      } else {
        const driftMs = serverEndMs - this.reloadEndMs;
        if (Math.abs(driftMs) > 60) {
          this.reloadEndMs += driftMs * 0.3;
        }
      }
    } else if (this.wasReloading || this.reloadEndMs !== 0) {
      this.reloadWeaponId = null;
      this.reloadEndMs = 0;
      this.reloadDurationMs = 0;
    }

    // Keep controller slot, available scroll slots & scope aligned with server (ignoring stale pre-ack snapshots)
    this.controls.setAvailableSlots(this.computeAvailableSlots(localSnap));
    const weaponDef = WEAPONS[localSnap.weaponId];
    this.controls.syncWeaponState(
      localSnap.activeSlot,
      weaponDef.canScope,
      localSnap.reloading,
      localSnap.scoped,
      localSnap.lastProcessedInputSeq,
    );

    if (!localSnap.alive) {
      this.spawnProtectUntilMs = 0;
      if (this.prevAlive) {
        this.controls.resetTouchInputs();
        this.ui.resetTouchInputs();
        if (this.ui.isBuyMenuOpen()) {
          this.ui.closeBuyMenu();
        }
      }
    }

    this.prevAlive = localSnap.alive;
    this.wasReloading = localSnap.reloading;
  }

  private handleGameEvent(event: GameEvent): void {
    if (!this.currentRoom) return;

    const listenerPos = this.getLocalListenerEyePos();
    const listenerYaw = this.getLocalListenerYaw();
    const localSnap = this.getLocalSnapshot();

    switch (event.kind) {
      case 'shot': {
        const isLocal = event.shooterId === this.selfId;
        const isPrimaryPellet = (event.pelletIndex ?? 0) === 0;
        const dist = isLocal ? 0 : distance3D(listenerPos, event.origin);
        if (isPrimaryPellet) {
          const pan = isLocal ? 0 : this.computeStereoPan(event.origin, listenerPos, listenerYaw);
          this.audio.playShot(event.weaponId, dist, pan);
        }

        let hitType: ShotHitType = 'none';
        if (event.hitPlayerId) {
          hitType = event.headshot ? 'head' : 'body';
        } else if (event.hitSurface) {
          hitType = 'world';
        }

        this.scene.spawnShotEffect(
          event.origin,
          event.endPoint,
          undefined,
          hitType,
          event.weaponId,
          isLocal,
        );

        if (!isPrimaryPellet) {
          break;
        }

        if (isLocal) {
          this.spawnProtectUntilMs = 0;
          this.scene.triggerLocalFire(event.weaponId);

          const w = WEAPONS[event.weaponId];
          if (w.kind === 'hitscan') {
            const nowMs = performance.now();
            if (nowMs - this.lastShotTimeMs > SPRAY_RESET_MS) {
              this.sprayShotIndex = 0;
            }
            const step = getSprayStepDelta(event.weaponId, this.sprayShotIndex);
            this.sprayShotIndex += 1;
            this.lastShotTimeMs = nowMs;

            this.recoilBloom = Math.min(0.085, this.recoilBloom + w.recoilPitch * 0.72);
            const pitchKick =
              step.pitchOffsetRad !== 0 ? step.pitchOffsetRad * 0.85 : w.recoilPitch * 0.28;
            const yawKick = step.yawOffsetRad * 0.85;
            this.controls.applyRecoilKick(pitchKick, yawKick);

            const shake =
              event.weaponId === 'awp'
                ? 0.42
                : event.weaponId === 'nova' || event.weaponId === 'xm1014'
                  ? 0.32
                  : event.weaponId === 'deagle'
                    ? 0.24
                    : event.weaponId === 'ak47'
                      ? 0.12
                      : 0.08;
            this.scene.addScreenShake(shake);
            if (w.canScope) {
              this.controls.setScoped(false);
            }
          }
        } else {
          this.scene.triggerRemoteMuzzleFlash(event.shooterId, event.weaponId);
          // Ping enemy gunshots on radar
          const shooterSnap = this.latestSnapshot?.players.find(
            (p) => p.id === event.shooterId,
          );
          const isTeamMode =
            this.currentRoom.mode === 'tdm' || this.currentRoom.mode === 'defuse';
          const isEnemy =
            !isTeamMode ||
            (shooterSnap &&
              localSnap &&
              localSnap.team !== 'spec' &&
              shooterSnap.team !== localSnap.team);
          if (isEnemy && event.weaponId !== 'knife') {
            this.ui.addRadarPing(event.origin, event.shooterId);
          }
        }
        break;
      }

      case 'hit': {
        if (event.attackerId === this.selfId && event.victimId !== this.selfId) {
          this.ui.showHitmarker(event.headshot);
          this.audio.playHitmarker(event.headshot);
        }
        if (event.victimId === this.selfId) {
          const attacker = this.latestSnapshot?.players.find(
            (p) => p.id === event.attackerId,
          );
          const attackerPos = attacker
            ? { x: attacker.x, y: attacker.y, z: attacker.z }
            : null;
          this.ui.showDamage(attackerPos, event.damage);
          this.audio.playHurt();
          this.scene.addScreenShake(clamp(0.14 + event.damage * 0.0045, 0.14, 0.58));
        } else {
          this.scene.triggerPlayerHitFlash(event.victimId);
        }
        break;
      }

      case 'kill': {
        this.ui.pushKill(event);
        if (event.killerId === this.selfId && event.victimId !== this.selfId) {
          this.audio.playKill(event.headshot);
          if (event.killerStreak >= 2) {
            this.ui.showMultiKill(event.killerStreak);
            this.audio.playMultiKill(event.killerStreak);
          }
        }
        if (event.victimId === this.selfId) {
          this.controls.setScoped(false);
          this.controls.resetTouchInputs();
          this.ui.resetTouchInputs();
          this.sprayShotIndex = 0;
          this.spawnProtectUntilMs = 0;
          if (event.killerId !== this.selfId && event.attackerPos) {
            this.killcamAttackerPos = { ...event.attackerPos };
            this.killcamUntilMs = performance.now() + KILLCAM_DURATION_MS;
            this.killcamYaw = this.controls.getYaw();
            this.killcamPitch = this.controls.getPitch();
          }
        }
        break;
      }

      case 'respawn': {
        if (event.playerId === this.selfId) {
          this.controls.setLookAngles(event.yaw, 0);
          this.controls.setScoped(false);
          this.controls.setTouchCrouch(false);
          this.recoilBloom = 0;
          this.sprayShotIndex = 0;
          this.resetReloadClock();
          this.clearKillcam();
          if (this.currentRoom.mode !== 'defuse') {
            this.spawnProtectUntilMs = performance.now() + SPAWN_PROTECTION_UI_MS;
          }
        }
        break;
      }

      case 'grenade_throw': {
        if (event.ownerId === this.selfId) {
          this.scene.triggerLocalFire(event.grenadeKind);
          this.audio.playGrenadeThrow();
          this.spawnProtectUntilMs = 0;
        } else if (distance3D(listenerPos, event.origin) < 16) {
          this.audio.playGrenadeThrow();
        }
        break;
      }

      case 'grenade_bounce': {
        const dist = distance3D(listenerPos, event.point);
        const pan = this.computeStereoPan(event.point, listenerPos, listenerYaw);
        this.audio.playGrenadeBounce(dist, pan);
        break;
      }

      case 'grenade_explode': {
        if (event.grenadeKind === 'smoke') {
          // Dedicated `smoke_deploy` event plays smoke deploy audio (avoid double trigger).
          break;
        }
        this.scene.spawnExplosion(event.point, event.grenadeKind);
        const dist = distance3D(listenerPos, event.point);
        const pan = this.computeStereoPan(event.point, listenerPos, listenerYaw);
        if (event.grenadeKind === 'he') {
          this.audio.playExplosion(dist, pan);
          if (dist < 18) {
            this.scene.addScreenShake(clamp((1 - dist / 18) * 0.9, 0.08, 0.9));
          }
        } else {
          // Defer unblinded pop briefly so a simultaneous flash_blind event owns the full pop + tinnitus
          this.clearPendingFlashPop();
          this.pendingFlashPopTimer = window.setTimeout(() => {
            this.pendingFlashPopTimer = null;
            this.audio.playFlashbang(0, dist, pan);
          }, 24);
        }
        break;
      }

      case 'smoke_deploy': {
        const dist = distance3D(listenerPos, event.point);
        const pan = this.computeStereoPan(event.point, listenerPos, listenerYaw);
        this.audio.playSmokeDeploy(dist, pan);
        break;
      }

      case 'flash_blind': {
        if (event.victimId === this.selfId) {
          this.clearPendingFlashPop();
          this.ui.triggerFlash(event.intensity, event.durationSec);
          this.audio.playFlashbang(event.intensity, 0, 0);
        }
        break;
      }

      case 'bomb_planted': {
        this.nextC4BeepMs = 0;
        this.audio.playC4Plant();
        this.ui.showToast(
          `C4 已安放在 ${event.site} 包点！(${Math.round(event.fuseSec)}s)`,
          'warning',
          3200,
        );
        break;
      }

      case 'bomb_defused': {
        this.nextC4BeepMs = 0;
        this.audio.playC4Defuse();
        this.ui.showToast(
          `${event.defuserName} 成功拆除 ${event.site} 点 C4！`,
          'success',
          3200,
        );
        break;
      }

      case 'bomb_exploded': {
        this.nextC4BeepMs = 0;
        this.scene.spawnC4Explosion(event.point);
        const dist = distance3D(listenerPos, event.point);
        const pan = this.computeStereoPan(event.point, listenerPos, listenerYaw);
        this.audio.playC4Explode(dist, pan);
        this.scene.addScreenShake(clamp((1 - dist / 40) * 1.35, 0.25, 1.35));
        this.ui.showToast(`${event.site} 包点 C4 已引爆！`, 'error', 3200);
        break;
      }

      case 'bomb_dropped': {
        if (event.dropperId === this.selfId || localSnap?.team === 't') {
          this.ui.showToast('C4 炸药包已掉落！', 'warning', 2200);
        }
        break;
      }

      case 'bomb_picked_up': {
        if (event.carrierId === this.selfId) {
          this.ui.showToast('你拾取了 C4 炸药包！', 'info', 2200);
        }
        break;
      }

      case 'round_start': {
        this.scene.clearMatchEntities();
        this.net.predictor.clear();
        this.controls.setScoped(false);
        this.controls.setTouchCrouch(false);
        this.controls.setRadioMenuOpen(false);
        this.controls.resetTouchInputs();
        this.ui.resetTouchInputs();
        this.sprayShotIndex = 0;
        this.recoilBloom = 0;
        this.nextC4BeepMs = 0;
        this.resetReloadClock();
        this.clearKillcam();
        this.ui.closeBuyMenu();
        this.ui.closeRadioMenu();
        this.syncOverlayState();
        this.ui.showToast(
          `第 ${event.roundNumber} 回合开始（按 B 打开商店，购买期 ${Math.round(event.buyTimeSec)}s）`,
          'info',
          2600,
        );
        break;
      }

      case 'round_end': {
        this.ui.closeBuyMenu();
        this.syncOverlayState();
        this.ui.showRoundBanner(event.winner, event.reason, event.roundNumber);
        break;
      }

      case 'radio': {
        // hud.pushRadioMessage already adds the radar beacon for this radio event
        this.ui.pushRadioMessage(event);
        this.audio.playRadio();
        break;
      }

      case 'gun_game_level_up': {
        if (event.playerId === this.selfId) {
          this.audio.playLevelUp();
          this.sprayShotIndex = 0;
          const nextName = WEAPONS[event.weaponId]?.name ?? event.weaponId;
          this.ui.showToast(
            `军备升级 Lv.${event.level}/${event.maxLevel} → ${nextName}`,
            'success',
            2400,
          );
        }
        break;
      }

      case 'inspect': {
        if (
          event.playerId === this.selfId &&
          performance.now() - this.lastLocalInspectMs > 300
        ) {
          this.scene.triggerInspect();
        }
        break;
      }

      case 'match_start': {
        this.ensureMapLoaded(event.mapId, false);
        this.scene.clearMatchEntities();
        this.matchEndedShown = false;
        this.sprayShotIndex = 0;
        this.recoilBloom = 0;
        this.nextC4BeepMs = 0;
        this.resetReloadClock();
        this.clearKillcam();
        this.ui.resetMatchUI();
        this.syncOverlayState();
        this.ui.showToast('新对局开始！', 'info', 2200);
        break;
      }

      case 'match_end': {
        this.showMatchEndOverlay({
          phase: 'ended',
          mode: this.currentRoom.mode,
          mapId: this.currentRoom.mapId,
          weaponPreset: this.latestMatch?.weaponPreset ?? this.currentRoom.weaponPreset,
          timeRemainingSec: 0,
          scoreLimit: this.currentRoom.scoreLimit,
          roundNumber: this.latestMatch?.roundNumber ?? 1,
          maxRounds: this.latestMatch?.maxRounds ?? 1,
          roundPhase: 'round_end',
          roundTimerSec: 0,
          buyTimeRemainingSec: 0,
          scores: this.latestMatch?.scores ?? { ct: 0, t: 0 },
          winner: event.winner,
          winnerPlayerId: event.winnerPlayerId,
          winnerPlayerName: event.winnerPlayerName,
        });
        this.refreshStats();
        break;
      }
    }
  }

  private showMatchEndOverlay(match: MatchState): void {
    if (this.matchEndedShown) return;
    this.matchEndedShown = true;
    this.suppressAutoPauseOnUnlock = true;
    this.controls.setScoped(false);
    this.controls.releaseAllInputs();
    this.controls.exitPointerLock();
    this.ui.resetTouchInputs();
    this.ui.showMatchEnd({
      winner: match.winner,
      winnerPlayerId: match.winnerPlayerId,
      winnerPlayerName: match.winnerPlayerName,
      mode: match.mode,
      scores: match.scores,
      nextMatchCountdownSec: 8,
    });
    this.syncOverlayState();
  }

  private clearPendingFlashPop(): void {
    if (this.pendingFlashPopTimer !== null) {
      window.clearTimeout(this.pendingFlashPopTimer);
      this.pendingFlashPopTimer = null;
    }
  }

  private stepFixedSimulation(localSnap: PlayerSnapshot | null): void {
    if (!this.currentRoom || !this.currentMap || !this.net.isConnected()) return;

    const packet = this.controls.sampleInput(FIXED_SIM_DT);
    const isPlaying = this.latestMatch?.phase === 'playing';
    const isAlive = Boolean(localSnap?.alive && localSnap.team !== 'spec');
    const canAct = isPlaying && isAlive;

    if (!canAct) {
      if (isPlaying && localSnap && localSnap.team !== 'spec') {
        this.net.sendInput({
          ...packet,
          forward: 0,
          right: 0,
          jump: false,
          crouch: false,
          walk: false,
          fire: false,
          scope: false,
          reload: false,
          switchSlot: 0,
          use: false,
          inspect: false,
        });
      }
      return;
    }

    const activeWeapon = WEAPONS[localSnap!.weaponId];
    const speedMult =
      packet.scope && activeWeapon.canScope && activeWeapon.scopeMoveSpeedMult !== undefined
        ? activeWeapon.scopeMoveSpeedMult
        : activeWeapon.moveSpeedMult;

    // Dry fire feedback when pulling trigger with completely empty weapon
    if (
      packet.fire &&
      activeWeapon.kind === 'hitscan' &&
      localSnap!.ammoInMag === 0 &&
      localSnap!.ammoReserve === 0 &&
      !localSnap!.reloading
    ) {
      const now = performance.now();
      if (now - this.lastDryFireMs >= DRY_FIRE_COOLDOWN_MS) {
        this.lastDryFireMs = now;
        this.audio.playDryFire();
      }
    }

    if (this.net.predictor.isInitialized()) {
      this.net.predictor.predictStep(packet, this.currentMap, speedMult);
    }

    this.net.sendInput(packet);
  }

  private startLoop(): void {
    this.lastFrameMs = performance.now();
    const tick = (nowMs: number) => {
      if (this.disposed) return;
      this.rafId = window.requestAnimationFrame(tick);

      const rawDt = (nowMs - this.lastFrameMs) / 1000;
      this.lastFrameMs = nowMs;
      const dt = clamp(rawDt, 0.001, 0.05);

      this.syncOverlayState();

      const localSnap = this.getLocalSnapshot();

      // Fixed 60Hz input sampling, prediction & network dispatch
      if (this.currentRoom && this.currentMap) {
        this.simAccumulator = Math.min(
          this.simAccumulator + dt,
          FIXED_SIM_DT * MAX_SIM_STEPS_PER_FRAME,
        );
        let steps = 0;
        while (this.simAccumulator >= FIXED_SIM_DT && steps < MAX_SIM_STEPS_PER_FRAME) {
          this.stepFixedSimulation(localSnap);
          this.simAccumulator -= FIXED_SIM_DT;
          steps++;
        }

        this.updateVisualsAndHud(dt, nowMs, localSnap);
      }
    };

    this.rafId = window.requestAnimationFrame(tick);
  }

  private updateVisualsAndHud(
    dt: number,
    nowMs: number,
    localSnap: PlayerSnapshot | null,
  ): void {
    if (!this.currentRoom) return;

    this.net.predictor.decayRenderError(dt);
    this.recoilBloom = Math.max(0, this.recoilBloom - dt * 0.14);

    const remotePlayers = this.net.getRemotePlayers(nowMs);
    const grenades = this.net.getInterpolatedGrenades(nowMs);
    const smokes = this.net.getLatestSmokes();
    const bomb = this.net.getLatestBomb();

    const camPos = this.scratchCamPos;
    camPos.x = 0;
    camPos.y = 0;
    camPos.z = 0;
    let camYaw = this.controls.getYaw();
    let camPitch = this.controls.getPitch();
    let crouched = false;
    let onGround = true;
    let horizSpeed = 0;
    let activeSpectateTargetId: string | null = null;
    let cameraScoped = false;
    let cameraScopeFov = 25;

    const isAliveLocal = Boolean(localSnap?.alive && localSnap.team !== 'spec');

    if (isAliveLocal && this.net.predictor.isInitialized()) {
      const simAlpha = clamp(this.simAccumulator / FIXED_SIM_DT, 0, 1);
      const interpPos = this.net.predictor.getInterpolatedPosition(simAlpha, this.scratchLocalPos);
      camPos.x = interpPos.x;
      camPos.y = interpPos.y;
      camPos.z = interpPos.z;
      const st = this.net.predictor.getStateRef();
      crouched = st.crouched;
      onGround = st.onGround;
      horizSpeed = Math.hypot(st.vx, st.vz);
    } else if (
      localSnap &&
      !isAliveLocal &&
      this.killcamAttackerPos &&
      nowMs < this.killcamUntilMs
    ) {
      // Brief killcam smoothly turns toward attacker position
      camPos.x = localSnap.x;
      camPos.y = localSnap.y;
      camPos.z = localSnap.z;
      crouched = true;
      const dx = this.killcamAttackerPos.x - camPos.x;
      const dz = this.killcamAttackerPos.z - camPos.z;
      const dy = this.killcamAttackerPos.y + 1.4 - (camPos.y + 1.0);
      const targetYaw = Math.atan2(-dx, -dz);
      const targetPitch = clamp(Math.atan2(dy, Math.max(0.1, Math.hypot(dx, dz))), -1.1, 1.1);
      const blend = 1 - Math.exp(-9 * dt);
      this.killcamYaw = lerpAngle(this.killcamYaw, targetYaw, blend);
      this.killcamPitch = this.killcamPitch + (targetPitch - this.killcamPitch) * blend;
      camYaw = this.killcamYaw;
      camPitch = this.killcamPitch;
    } else if (localSnap && !isAliveLocal && localSnap.spectatingTargetId) {
      // Smooth first-person spectating camera following living target
      let target: {
        id: string;
        x: number;
        y: number;
        z: number;
        yaw: number;
        pitch: number;
        crouched: boolean;
        alive: boolean;
        scoped: boolean;
        weaponId: WeaponId;
      } | null = null;
      for (let i = 0; i < remotePlayers.length; i++) {
        if (remotePlayers[i].id === localSnap.spectatingTargetId) {
          target = remotePlayers[i];
          break;
        }
      }
      if (!target && this.latestSnapshot) {
        const snapPlayers = this.latestSnapshot.players;
        for (let i = 0; i < snapPlayers.length; i++) {
          if (snapPlayers[i].id === localSnap.spectatingTargetId) {
            target = snapPlayers[i];
            break;
          }
        }
      }
      if (target) {
        activeSpectateTargetId = target.id;
        camPos.x = target.x;
        camPos.y = target.y;
        camPos.z = target.z;
        camYaw = target.yaw;
        camPitch = target.pitch;
        crouched = target.crouched;
        cameraScoped = Boolean(target.alive && target.scoped);
        cameraScopeFov = WEAPONS[target.weaponId]?.scopeFov ?? 25;
      } else {
        camPos.x = 0;
        camPos.y = 7.5;
        camPos.z = 12;
        camYaw = 0;
        camPitch = -0.45;
      }
    } else if (localSnap && localSnap.team === 'spec') {
      // Overview camera when spectating with no active living players
      camPos.x = 0;
      camPos.y = 7.5;
      camPos.z = 12;
      camYaw = 0;
      camPitch = -0.45;
    } else if (localSnap) {
      camPos.x = localSnap.x;
      camPos.y = localSnap.y;
      camPos.z = localSnap.z;
      camYaw = localSnap.yaw;
      camPitch = localSnap.pitch;
      crouched = localSnap.crouched;
      onGround = localSnap.onGround;
    }

    // Footstep sound when running on ground (silent while walking/crouching/scoped)
    if (isAliveLocal && onGround && !crouched && horizSpeed > 3.55) {
      this.footstepDistAccum += horizSpeed * dt;
      if (this.footstepDistAccum >= FOOTSTEP_DISTANCE_M) {
        this.footstepDistAccum -= FOOTSTEP_DISTANCE_M;
        this.audio.playFootstep(0, 0);
      }
    } else if (!onGround || horizSpeed < 1.0) {
      this.footstepDistAccum = Math.min(this.footstepDistAccum, FOOTSTEP_DISTANCE_M * 0.65);
    }

    // Accelerating C4 beep when bomb is planted
    if (bomb && bomb.state === 'planted') {
      const urgency = clamp(1 - bomb.fuseRemainingSec / BOMB_FUSE_TIME_SEC, 0, 1);
      const beepIntervalMs = 1000 - urgency * 860;
      if (nowMs >= this.nextC4BeepMs) {
        this.nextC4BeepMs = nowMs + beepIntervalMs;
        const listenerEye = getEyePosition(camPos, crouched);
        this.scratchBombPos.x = bomb.x;
        this.scratchBombPos.y = bomb.y;
        this.scratchBombPos.z = bomb.z;
        const dist = distance3D(listenerEye, this.scratchBombPos);
        const pan = this.computeStereoPan(this.scratchBombPos, listenerEye, camYaw);
        this.audio.playC4Beep(dist, urgency, pan);
      }
    } else {
      this.nextC4BeepMs = 0;
    }

    const activeWeaponId = localSnap?.weaponId ?? this.ui.getLoadout().primary;
    const weaponDef = WEAPONS[activeWeaponId];
    const isScoped = Boolean(
      isAliveLocal &&
        this.controls.isScoped() &&
        weaponDef.canScope &&
        !localSnap?.reloading,
    );
    if (isAliveLocal) {
      cameraScoped = isScoped;
      cameraScopeFov = weaponDef.scopeFov;
    }

    // Dynamic crosshair spread estimate
    let spread = weaponDef.baseSpread + this.recoilBloom;
    if (!onGround) {
      spread += weaponDef.airSpread;
    } else {
      spread += weaponDef.moveSpread * Math.min(1, horizSpeed / BASE_SPEED);
    }
    if (crouched) {
      spread *= weaponDef.crouchSpreadMult;
    }
    if (isScoped && weaponDef.scopeSpreadMult !== undefined) {
      spread *= weaponDef.scopeSpreadMult;
    }

    // Smooth 60/120Hz local reload progress & remaining timer
    let localReloadRemainingSec = 0;
    let reloadProgress = 0;
    if (localSnap?.reloading) {
      const durMs =
        this.reloadDurationMs > 0
          ? this.reloadDurationMs
          : Math.max(0.2, weaponDef.reloadTimeSec) * 1000;
      const remMs =
        this.reloadEndMs > 0
          ? Math.max(0, this.reloadEndMs - nowMs)
          : localSnap.reloadRemainingSec * 1000;
      localReloadRemainingSec = remMs / 1000;
      reloadProgress = clamp(1 - remMs / durMs, 0, 1);
    }

    // Update 3D camera, viewmodel, remote players (hide spectated target without rebuild), grenades, smokes, bomb & render
    this.scene.updateLocalCamera(
      camPos,
      camYaw,
      camPitch,
      crouched,
      cameraScoped,
      cameraScopeFov,
      dt,
    );

    this.scene.updateViewmodel(
      activeWeaponId,
      localSnap?.team === 't' ? 't' : localSnap?.team === 'ffa' ? 'ffa' : 'ct',
      horizSpeed,
      onGround,
      isScoped,
      Boolean(localSnap?.reloading),
      reloadProgress,
      isAliveLocal,
      dt,
    );

    this.scene.syncRemotePlayers(
      remotePlayers,
      localSnap?.team ?? 'ffa',
      this.currentRoom.mode,
      dt,
      activeSpectateTargetId,
    );
    this.scene.syncGrenades(grenades);
    this.scene.syncSmokes(smokes);
    this.scene.syncBomb(bomb);
    this.scene.render(dt);

    // Update HUD & live scoreboard with zero-allocation buffers and smoothly interpolated radar teammates
    const spawnProtected = Boolean(isAliveLocal && nowMs < this.spawnProtectUntilMs);
    let hudLocalPlayer: PlayerSnapshot | null = null;
    if (localSnap) {
      if (!this.hudLocalPlayerBuf) {
        this.hudLocalPlayerBuf = { ...localSnap };
      } else {
        Object.assign(this.hudLocalPlayerBuf, localSnap);
      }
      this.hudLocalPlayerBuf.scoped = isScoped;
      this.hudLocalPlayerBuf.reloadRemainingSec = localReloadRemainingSec;
      hudLocalPlayer = this.hudLocalPlayerBuf;
    }

    this.remotePlayerLookup.clear();
    for (let i = 0; i < remotePlayers.length; i++) {
      this.remotePlayerLookup.set(remotePlayers[i].id, remotePlayers[i]);
    }
    this.radarPlayersBuf.length = 0;
    const snapPlayers = this.latestSnapshot?.players;
    if (snapPlayers) {
      for (let i = 0; i < snapPlayers.length; i++) {
        const src = snapPlayers[i];
        let dst = this.radarPlayersPool[i];
        if (!dst) {
          dst = { ...src };
          this.radarPlayersPool[i] = dst;
        } else {
          Object.assign(dst, src);
        }
        if (src.id === this.selfId) {
          dst.x = camPos.x;
          dst.y = camPos.y;
          dst.z = camPos.z;
          dst.yaw = camYaw;
        } else {
          const interp = this.remotePlayerLookup.get(src.id);
          if (interp) {
            dst.x = interp.x;
            dst.y = interp.y;
            dst.z = interp.z;
            dst.yaw = interp.yaw;
          }
        }
        this.radarPlayersBuf.push(dst);
      }
    }

    this.hudUpdateStateBuf.match = this.latestMatch;
    this.hudUpdateStateBuf.localPlayer = hudLocalPlayer;
    this.hudUpdateStateBuf.players = this.radarPlayersBuf;
    this.hudUpdateStateBuf.bomb = bomb;
    this.hudUpdateStateBuf.smokes = smokes;
    this.hudUpdateStateBuf.localPos = camPos;
    this.hudUpdateStateBuf.localYaw = camYaw;
    this.hudUpdateStateBuf.spread = spread;
    this.hudUpdateStateBuf.spawnProtected = spawnProtected;
    this.hudUpdateStateBuf.pingMs = this.net.getRttMs();
    this.hudUpdateStateBuf.dt = dt;
    this.ui.updateHud(this.hudUpdateStateBuf);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.infoRefreshTimer !== null) {
      window.clearInterval(this.infoRefreshTimer);
      this.infoRefreshTimer = null;
    }
    this.clearPendingFlashPop();

    const viewportEl = this.ui.getViewportElement();
    viewportEl.removeEventListener('click', this.onViewportClick);
    window.removeEventListener('pointerdown', this.onFirstGesture);
    window.removeEventListener('touchstart', this.onFirstGesture);
    window.removeEventListener('keydown', this.onFirstGesture);
    window.removeEventListener('beforeunload', this.onBeforeUnload);

    this.gyro.dispose();
    this.net.dispose();
    this.controls.dispose();
    this.scene.dispose();
    this.audio.dispose();
    this.ui.dispose();
  }
}

const appRoot = document.getElementById('app');
if (appRoot) {
  new MiniCSApp(appRoot);
}
